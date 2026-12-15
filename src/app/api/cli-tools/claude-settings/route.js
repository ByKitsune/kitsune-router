"use server";

import { NextResponse } from "next/server";
import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import os from "os";
import { normalizeClaudeCodeBaseUrl, normalizeProviderNodeBaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import { isTrustedGatewayEndpoint } from "@/lib/cliTools/trustedGatewayEndpoint.js";
import { CLI_TOOLS } from "@/shared/constants/cliTools.js";
import { DEFAULT_PLUGINS } from "@/shared/constants/coworkPlugins";

const execAsync = promisify(exec);
const STATUS_MODEL_KEYS = [
  ...CLI_TOOLS.claude.defaultModels.map(({ envKey }) => envKey),
  CLI_TOOLS.claude.envVars.model,
  "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
];

// Exa MCP def — reuse from coworkPlugins (DRY).
const EXA_PLUGIN = DEFAULT_PLUGINS.find((p) => p.name === "exa");
const buildExaMcpEntry = () => ({
  type: EXA_PLUGIN.transport,
  url: EXA_PLUGIN.url,
});

function getClaudeConfigPaths() {
  const homeDir = os.homedir();
  const configuredDir = process.env.CLAUDE_CONFIG_DIR;
  const profileDir = configuredDir ? path.resolve(configuredDir) : path.join(homeDir, ".claude");
  return {
    settingsPath: path.join(profileDir, "settings.json"),
    // Personal MCP servers live in .claude.json alongside a custom profile.
    configPath: path.join(configuredDir ? profileDir : homeDir, ".claude.json"),
  };
}

const readClaudeJson = async (configPath) => {
  try {
    const content = await fs.readFile(configPath, "utf-8");
    return JSON.parse(content.replace(/,(\s*[}\]])/g, "$1"));
  } catch {
    return null;
  }
};

const writeClaudeJsonMcp = async (configPath, mcpServers) => {
  let data = {};
  try {
    data = JSON.parse(await fs.readFile(configPath, "utf-8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (mcpServers) {
    data.mcpServers = { ...(data.mcpServers || {}), ...mcpServers };
  } else {
    if (!Object.hasOwn(data.mcpServers || {}, "exa")) return;
    delete data.mcpServers.exa;
    if (Object.keys(data.mcpServers).length === 0) delete data.mcpServers;
  }
  await fs.writeFile(configPath, JSON.stringify(data, null, 2), { mode: 0o600 });
};


// Check if claude CLI is installed (via which/where or config file exists)
const checkClaudeInstalled = async (settingsPath) => {
  try {
    const isWindows = os.platform() === "win32";
    const command = isWindows ? "where claude" : "which claude";
    const env = isWindows
      ? { ...process.env, PATH: `${process.env.APPDATA}\\npm;${process.env.PATH}` }
      : process.env;
    await execAsync(command, { windowsHide: true, env });
    return true;
  } catch {
    try {
      await fs.access(settingsPath);
      return true;
    } catch {
      return false;
    }
  }
};

// Read current settings
const readSettings = async (settingsPath) => {
  try {
    const content = await fs.readFile(settingsPath, "utf-8");
    // Tolerate JSONC (trailing commas) and treat unparseable files as "no config"
    // rather than throwing a 500 that the UI misreads as "tool not installed".
    const stripped = content.replace(/,(\s*[}\]])/g, "$1");
    return JSON.parse(stripped);
  } catch (error) {
    return null;
  }
};

// GET - Check claude CLI and read current settings
export async function GET() {
  try {
    const { settingsPath, configPath } = getClaudeConfigPaths();
    const isInstalled = await checkClaudeInstalled(settingsPath);
    
    if (!isInstalled) {
      return NextResponse.json({
        installed: false,
        settings: null,
        message: "Claude CLI is not installed",
      });
    }

    const settings = await readSettings(settingsPath);
    const env = settings?.env || {};
    const safeBaseUrl = normalizeProviderNodeBaseUrl(env.ANTHROPIC_BASE_URL);
    const publicEnv = Object.fromEntries(STATUS_MODEL_KEYS
      .filter((key) => typeof env[key] === "string").map((key) => [key, env[key]]));
    if (safeBaseUrl) publicEnv.ANTHROPIC_BASE_URL = safeBaseUrl;
    const claudeJson = await readClaudeJson(configPath);

    return NextResponse.json({
      installed: true,
      settings: settings ? { env: publicEnv } : null,
      // Any ANTHROPIC_BASE_URL is not necessarily this gateway: trusting mere
      // presence made disconnect/reconnect act on a foreign provider's keys
      // (cheaper-inference/OmniRoute#22815). Match the trusted-endpoint rule
      // the POST handler already uses.
      hasKitsuneRouter: isTrustedGatewayEndpoint(safeBaseUrl),
      hasAuthToken: Boolean(env.ANTHROPIC_AUTH_TOKEN),
      exaMcpEnabled: !!claudeJson?.mcpServers?.exa,
      settingsPath,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.log("Error checking claude settings:", error.code || error.name);
    return NextResponse.json(
      { error: "Failed to check claude settings" },
      { status: 500 }
    );
  }
}

// POST - Backup old fields and write new settings
export async function POST(request) {
  try {
    const { env, exaMcpEnabled, autoCompactWindow } = await request.json();
    
    if (!env || typeof env !== "object" || Array.isArray(env)) {
      return NextResponse.json(
        { error: "Invalid settings format" },
        { status: 400 }
      );
    }

    const hasEndpoint = Object.hasOwn(env, "ANTHROPIC_BASE_URL");
    if (hasEndpoint) {
      const endpoint = normalizeClaudeCodeBaseUrl(env.ANTHROPIC_BASE_URL);
      if (!endpoint) return NextResponse.json({ error: PROVIDER_NODE_URL_ERROR }, { status: 400 });
      env.ANTHROPIC_BASE_URL = endpoint;
    }

    const { settingsPath, configPath } = getClaudeConfigPaths();
    await fs.mkdir(path.dirname(settingsPath), { recursive: true, mode: 0o700 });

    // Read current settings
    let currentSettings = {};
    try {
      const content = await fs.readFile(settingsPath, "utf-8");
      currentSettings = JSON.parse(content);
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }
    }

    if (hasEndpoint) {
      const saved = currentSettings.env || {};
      const previous = saved.ANTHROPIC_BASE_URL || "https://api.anthropic.com";
      const sameEndpoint = normalizeProviderNodeBaseUrl(previous) === env.ANTHROPIC_BASE_URL ||
        normalizeClaudeCodeBaseUrl(previous) === env.ANTHROPIC_BASE_URL;
      if (!sameEndpoint && (saved.ANTHROPIC_API_KEY || saved.ANTHROPIC_CUSTOM_HEADERS)) {
        return NextResponse.json({ error: "Claude settings contain an API key or custom headers for the previous endpoint. Use a separate Claude profile for this gateway." }, { status: 409 });
      }
      const token = typeof env.ANTHROPIC_AUTH_TOKEN === "string" ? env.ANTHROPIC_AUTH_TOKEN.trim() : "";
      if (token && token !== "sk_kitsunerouter" && token !== "sk_9router") {
        env.ANTHROPIC_AUTH_TOKEN = token;
      } else if (sameEndpoint && saved.ANTHROPIC_AUTH_TOKEN) {
        delete env.ANTHROPIC_AUTH_TOKEN;
      } else if (isTrustedGatewayEndpoint(env.ANTHROPIC_BASE_URL)) {
        const { getApiKeys } = await import("@/lib/db/repos/apiKeysRepo.js");
        env.ANTHROPIC_AUTH_TOKEN = (await getApiKeys()).find((key) => key.isActive)?.key || "sk_kitsunerouter";
      } else {
        return NextResponse.json({ error: "Select a gateway token for this Claude endpoint." }, { status: 400 });
      }
    }

    // Merge new env with existing settings
    const newSettings = {
      ...currentSettings,
      hasCompletedOnboarding: true,
      env: {
        ...(currentSettings.env || {}),
        ...env,
      },
    };

    // CLAUDE_CODE_AUTO_COMPACT_WINDOW — the token threshold that triggers
    // auto-compact. Only set when a concrete value is chosen; "Default" removes
    // the key so Claude Code derives the window from the model.
    if (autoCompactWindow) {
      newSettings.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(autoCompactWindow);
    } else if (autoCompactWindow !== undefined) {
      delete newSettings.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
    }

    // Write new settings
    await fs.writeFile(settingsPath, JSON.stringify(newSettings, null, 2), { mode: 0o600 });

    // Keep the MCP entry in the same Claude profile as the edited settings.
    if (EXA_PLUGIN && typeof exaMcpEnabled === "boolean") {
      await writeClaudeJsonMcp(configPath, exaMcpEnabled ? { exa: buildExaMcpEntry() } : null);
    }

    return NextResponse.json({
      success: true,
      message: "Settings updated successfully",
    });
  } catch (error) {
    console.log("Error updating claude settings:", error.code || error.name);
    return NextResponse.json(
      { error: "Failed to update claude settings" },
      { status: 500 }
    );
  }
}

// Fields to remove when resetting
const RESET_ENV_KEYS = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  ...CLI_TOOLS.claude.defaultModels.map(({ envKey }) => envKey),
  "API_TIMEOUT_MS",
  "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
];

// DELETE - Reset settings (remove env fields)
export async function DELETE() {
  try {
    const { settingsPath, configPath } = getClaudeConfigPaths();

    // Read current settings
    let currentSettings = {};
    try {
      const content = await fs.readFile(settingsPath, "utf-8");
      currentSettings = JSON.parse(content);
    } catch (error) {
      if (error.code === "ENOENT") {
        return NextResponse.json({
          success: true,
          message: "No settings file to reset",
        });
      }
      throw error;
    }

    // Remove specified env fields
    if (currentSettings.env) {
      RESET_ENV_KEYS.forEach((key) => {
        delete currentSettings.env[key];
      });
      
      // Clean up empty env object
      if (Object.keys(currentSettings.env).length === 0) {
        delete currentSettings.env;
      }
    }

    // Remove the injected MCP entry from the current profile only.
    await writeClaudeJsonMcp(configPath, null);

    // Write updated settings
    await fs.writeFile(settingsPath, JSON.stringify(currentSettings, null, 2));

    return NextResponse.json({
      success: true,
      message: "Settings reset successfully",
    });
  } catch (error) {
    console.log("Error resetting claude settings:", error.code || error.name);
    return NextResponse.json(
      { error: "Failed to reset claude settings" },
      { status: 500 }
    );
  }
}
