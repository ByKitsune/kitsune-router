import { NextResponse } from "next/server";
import { readExistingConfig } from "@/lib/cliTools/readExistingConfig";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import os from "os";
import { parseTOML, stringifyTOML } from "confbox";
import { normalizeV1BaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";

export const dynamic = "force-dynamic";

const execAsync = promisify(exec);

async function getCodexConfigPath() {
  if (!process.env.CODEX_HOME) return path.join(os.homedir(), ".codex", "config.toml");
  const dir = await fs.realpath(process.env.CODEX_HOME);
  if (!(await fs.stat(dir)).isDirectory()) throw new Error("CODEX_HOME must point to a directory");
  return path.join(dir, "config.toml");
}

// Flatten confbox-parsed TOML into a writable object, preserving nested tables
const parsedToWritable = (obj) => obj ?? {};

// Set a nested key from a flat dotted path, creating intermediate objects as needed
const setNestedSection = (obj, dottedKey, value) => {
  const keys = dottedKey.split(".");
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    if (cur[keys[i]] == null || typeof cur[keys[i]] !== "object") {
      cur[keys[i]] = {};
    }
    cur = cur[keys[i]];
  }
  cur[keys[keys.length - 1]] = value;
};

// Delete a nested key from a flat dotted path
const deleteNestedSection = (obj, dottedKey) => {
  const keys = dottedKey.split(".");
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    cur = cur?.[keys[i]];
    if (cur == null) return;
  }
  delete cur[keys[keys.length - 1]];
};

// Old gateway versions wrote exactly { model: "..." } here. Modern Codex
// accepts named role definitions at this same path, so preserve real roles.
function removeLegacySubagent(parsed) {
  const role = parsed.agents?.subagent;
  if (typeof role?.model === "string" && Object.keys(role).length === 1) {
    delete parsed.agents.subagent;
  }
}

// Check if codex CLI is installed (via which/where or config file exists)
const checkCodexInstalled = async (configPath) => {
  try {
    const isWindows = os.platform() === "win32";
    const command = isWindows ? "where codex" : "which codex";
    const env = isWindows
      ? { ...process.env, PATH: `${process.env.APPDATA}\\npm;${process.env.PATH}` }
      : process.env;
    await execAsync(command, { windowsHide: true, env });
    return true;
  } catch {
    try {
      await fs.access(configPath);
      return true;
    } catch {
      return false;
    }
  }
};

// Read current config.toml
const readConfig = async (configPath) => {
  try {
    const content = await fs.readFile(configPath, "utf-8");
    return content;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};

// Check if config has Kitsune Router settings
const hasKitsuneRouterConfig = (config) => {
  if (!config) return false;
  try {
    return parseTOML(config)?.model_provider === "kitsunerouter";
  } catch {
    return false;
  }
};

// GET - Check codex CLI and read current settings
export async function GET() {
  try {
    const configPath = await getCodexConfigPath();
    const isInstalled = await checkCodexInstalled(configPath);
    
    if (!isInstalled) {
      return NextResponse.json({
        installed: false,
        config: null,
        message: "Codex CLI is not installed",
      });
    }

    const config = await readConfig(configPath);

    return NextResponse.json({
      installed: true,
      config,
      hasKitsuneRouter: hasKitsuneRouterConfig(config),
      configPath,
    });
  } catch (error) {
    console.log("Error checking codex settings:", error);
    return NextResponse.json({ error: "Failed to check codex settings" }, { status: 500 });
  }
}

// POST - Update Kitsune Router settings (merge with existing config)
export async function POST(request) {
  try {
    let { baseUrl, apiKey, model, subagentModel } = await request.json();
    
    if (!baseUrl || !model) {
      return NextResponse.json({ error: "baseUrl and model are required" }, { status: 400 });
    }

    const normalizedBaseUrl = normalizeV1BaseUrl(baseUrl);
    if (!normalizedBaseUrl) return NextResponse.json({ error: PROVIDER_NODE_URL_ERROR }, { status: 400 });

    if (!apiKey || apiKey === "sk_kitsunerouter" || apiKey === "sk_9router") {
      try {
        const { getApiKeys } = await import("@/lib/db/repos/apiKeysRepo.js");
        const keys = await getApiKeys();
        const active = keys?.filter(k => k.isActive);
        if (active?.length > 0) {
          apiKey = active[0].key;
        } else {
          apiKey = apiKey || "sk_kitsunerouter";
        }
      } catch {
        apiKey = apiKey || "sk_kitsunerouter";
      }
    }
    const configPath = await getCodexConfigPath();

    // Ensure directory exists
    await fs.mkdir(path.dirname(configPath), { recursive: true, mode: 0o700 });

    // Read and parse existing config. A file that exists but cannot be read or
    // parsed must NOT be treated as empty: the merge below writes the result back,
    // so that would replace every provider, MCP server and policy the user had.
    const existingConfig = await readExistingConfig(configPath, (raw) => parsedToWritable(parseTOML(raw)));
    const parsed = existingConfig ?? {};

    // The custom provider stores its gateway credential in its own headers.
    parsed.model = model;
    parsed.model_provider = "kitsunerouter";

    // Retry and timeout settings are independent of the destination and credentials.
    const previous = parsed.model_providers?.kitsunerouter || {};
    const transport = {};
    for (const key of ["request_max_retries", "stream_max_retries", "stream_idle_timeout_ms", "websocket_connect_timeout_ms"]) {
      if (previous[key] !== undefined) transport[key] = previous[key];
    }
    setNestedSection(parsed, "model_providers.kitsunerouter", {
      ...transport,
      name: "Kitsune Router",
      base_url: normalizedBaseUrl,
      wire_api: "responses",
      http_headers: { Authorization: `Bearer ${apiKey}` },
    });

    removeLegacySubagent(parsed);
    setNestedSection(parsed, "agents.default_subagent_model", subagentModel || model);

    // Write merged config
    const configContent = stringifyTOML(parsed);
    await fs.writeFile(configPath, configContent, { mode: 0o600 });

    return NextResponse.json({
      success: true,
      message: "Codex settings applied successfully!",
      configPath,
    });
  } catch (error) {
    console.log("Error updating codex settings:", error);
    // Surface the one failure the user can act on — a config file of theirs that
    // cannot be parsed — and keep everything else generic.
    const refusedToClobber = String(error?.message || "").includes("refusing to overwrite it");
    return NextResponse.json(
      { error: refusedToClobber ? error.message : "Failed to update codex settings" },
      { status: 500 }
    );
  }
}

// DELETE - Remove Kitsune Router settings only (keep other settings)
export async function DELETE() {
  try {
    const configPath = await getCodexConfigPath();

    // Read and parse existing config
    let parsed = {};
    try {
      const existingConfig = await fs.readFile(configPath, "utf-8");
      parsed = parsedToWritable(parseTOML(existingConfig));
    } catch (error) {
      if (error.code === "ENOENT") {
        return NextResponse.json({
          success: true,
          message: "No config file to reset",
        });
      }
      throw error;
    }

    // Remove Kitsune Router related root fields only if they point to kitsunerouter
    if (parsed.model_provider === "kitsunerouter") {
      removeLegacySubagent(parsed);
      deleteNestedSection(parsed, "agents.default_subagent_model");
      delete parsed.model;
      delete parsed.model_provider;
    }

    // Remove kitsunerouter provider section
    deleteNestedSection(parsed, "model_providers.kitsunerouter");

    // Auth for this integration lives entirely in its provider table.
    const configContent = stringifyTOML(parsed);
    await fs.writeFile(configPath, configContent, { mode: 0o600 });

    return NextResponse.json({
      success: true,
      message: "Kitsune Router settings removed successfully",
    });
  } catch (error) {
    console.log("Error resetting codex settings:", error);
    return NextResponse.json({ error: "Failed to reset codex settings" }, { status: 500 });
  }
}
