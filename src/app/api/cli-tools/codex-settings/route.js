import { NextResponse } from "next/server";
import { isTrustedGatewayEndpoint } from "@/lib/cliTools/trustedGatewayEndpoint.js";
import { readExistingConfig } from "@/lib/cliTools/readExistingConfig";
import { exec } from "child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import os from "os";
import { parseTOML, stringifyTOML } from "confbox";
import { normalizeProviderNodeBaseUrl, normalizeV1BaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";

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

function hasCredential(provider) {
  if (!provider) return false;
  const auth = Object.entries(provider.http_headers || {}).find(([key]) => key.toLowerCase() === "authorization")?.[1];
  return Boolean((typeof auth === "string" && auth && !/^Bearer (?:sk_kitsunerouter|sk_9router)$/i.test(auth))
    || provider.env_key || provider.credential_file || provider.auth || provider.gateway_oauth
    || provider.experimental_bearer_token || Object.keys(provider.env_http_headers || {}).length);
}

// Keep the TOML field for existing dashboard readers, but only serialize fields
// the form displays. Other providers, MCP settings and authentication stay on disk.
function visibleSettings(parsed) {
  if (!parsed) return { config: null, hasKitsuneRouter: false, hasSavedCredential: false };
  const active = parsed.model_provider === "kitsunerouter";
  const provider = active ? parsed.model_providers?.kitsunerouter : null;
  const base = normalizeProviderNodeBaseUrl(provider?.base_url);
  const visible = { model_provider: active ? "kitsunerouter" : "other" };
  if (typeof parsed.model === "string") visible.model = parsed.model;
  if (typeof parsed.agents?.default_subagent_model === "string") {
    visible.agents = { default_subagent_model: parsed.agents.default_subagent_model };
  }
  if (base) visible.model_providers = { kitsunerouter: { base_url: base } };
  return { config: stringifyTOML(visible), hasKitsuneRouter: active, hasSavedCredential: Boolean(base && hasCredential(provider)) };
}

// Rename a private sibling into place so an existing permissive file never
// receives a new key under its old mode. Keep intentional config symlinks.
async function saveConfig(file, config, existing) {
  const destination = existing ? await fs.realpath(file) : file;
  const temp = path.join(path.dirname(destination), `.kitsune-codex-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temp, stringifyTOML(config), { mode: 0o600, flag: "wx" });
    if (existing) await fs.rename(temp, destination);
    else await fs.link(temp, destination);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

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

    const parsed = await readExistingConfig(configPath, parseTOML);

    return NextResponse.json({
      installed: true,
      ...visibleSettings(parsed),
      configPath,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.log("Error checking Codex settings:", error.code || error.name);
    return NextResponse.json({ error: "Failed to check codex settings" }, { status: 500 });
  }
}

// POST - Update Kitsune Router settings (merge with existing config)
export async function POST(request) {
  try {
    let { baseUrl, apiKey, model, subagentModel, preserveCredential } = await request.json();
    
    if (!baseUrl || typeof model !== "string" || !model.trim() || (apiKey != null && typeof apiKey !== "string")) {
      return NextResponse.json({ error: "baseUrl and model are required" }, { status: 400 });
    }

    apiKey = apiKey?.trim();
    const normalizedBaseUrl = normalizeV1BaseUrl(baseUrl);
    if (!normalizedBaseUrl) return NextResponse.json({ error: PROVIDER_NODE_URL_ERROR }, { status: 400 });

    const configPath = await getCodexConfigPath();

    // Ensure directory exists
    await fs.mkdir(path.dirname(configPath), { recursive: true, mode: 0o700 });

    // Read and parse existing config. A file that exists but cannot be read or
    // parsed must NOT be treated as empty: the merge below writes the result back,
    // so that would replace every provider, MCP server and policy the user had.
    const existingConfig = await readExistingConfig(configPath, (raw) => parsedToWritable(parseTOML(raw)));
    const parsed = existingConfig ?? {};
    const previous = parsed.model_providers?.kitsunerouter || {};
    const sameDestination = normalizeProviderNodeBaseUrl(previous.base_url) === normalizedBaseUrl;
    const reuse = sameDestination && hasCredential(previous) && (preserveCredential === true || !apiKey);
    if (preserveCredential === true && !reuse) {
      return NextResponse.json({ error: "The saved credential is unavailable for this gateway URL. Select a key and try again." }, { status: 409 });
    }

    if (!reuse && (!apiKey || apiKey === "sk_kitsunerouter" || apiKey === "sk_9router")) {
      if (!isTrustedGatewayEndpoint(normalizedBaseUrl)) {
        return NextResponse.json({ error: "Select an API key for this gateway endpoint." }, { status: 400 });
      }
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


    // The custom provider stores its gateway credential in its own headers.
    parsed.model = model;
    parsed.model_provider = "kitsunerouter";

    // Retry and timeout settings are independent of the destination and credentials.
    const transport = {};
    for (const key of ["request_max_retries", "stream_max_retries", "stream_idle_timeout_ms", "websocket_connect_timeout_ms"]) {
      if (previous[key] !== undefined) transport[key] = previous[key];
    }
    setNestedSection(parsed, "model_providers.kitsunerouter", {
      ...(reuse ? previous : { ...transport, http_headers: { Authorization: `Bearer ${apiKey}` } }),
      name: "Kitsune Router",
      base_url: normalizedBaseUrl,
      wire_api: "responses",
    });

    removeLegacySubagent(parsed);
    setNestedSection(parsed, "agents.default_subagent_model", subagentModel || model);

    // Write merged config
    await saveConfig(configPath, parsed, existingConfig !== null);

    return NextResponse.json({
      success: true,
      message: "Codex settings applied successfully!",
      configPath,
    });
  } catch (error) {
    console.log("Error updating Codex settings:", error.code || error.name);
    // Surface the one failure the user can act on — a config file of theirs that
    // cannot be parsed — and keep everything else generic.
    const refusedToClobber = String(error?.message || "").includes("refusing to overwrite it");
    return NextResponse.json(
      { error: refusedToClobber ? "The existing Codex config could not be parsed; refusing to overwrite it." : "Failed to update codex settings" },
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
    await saveConfig(configPath, parsed, true);

    return NextResponse.json({
      success: true,
      message: "Kitsune Router settings removed successfully",
    });
  } catch (error) {
    console.log("Error resetting Codex settings:", error.code || error.name);
    return NextResponse.json({ error: "Failed to reset codex settings" }, { status: 500 });
  }
}
