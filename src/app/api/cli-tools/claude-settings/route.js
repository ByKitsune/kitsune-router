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

// Get claude settings path based on OS
const getClaudeSettingsPath = () => {
  const homeDir = os.homedir();
  return path.join(homeDir, ".claude", "settings.json");
};

// Claude Code CLI reads mcpServers from ~/.claude.json (NOT settings.json).
const getClaudeJsonPath = () => path.join(os.homedir(), ".claude.json");

const readClaudeJson = async () => {
  try {
    const content = await fs.readFile(getClaudeJsonPath(), "utf-8");
    return JSON.parse(content.replace(/,(\s*[}\]])/g, "$1"));
  } catch {
    return null;
  }
};

const writeClaudeJsonMcp = async (mcpServers) => {
  const filePath = getClaudeJsonPath();
  let data = {};
  try {
    data = JSON.parse(await fs.readFile(filePath, "utf-8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (mcpServers && Object.keys(mcpServers).length > 0) {
    data.mcpServers = { ...(data.mcpServers || {}), ...mcpServers };
  } else if (data.mcpServers) {
    delete data.mcpServers.exa;
    if (Object.keys(data.mcpServers).length === 0) delete data.mcpServers;
  }
  await fs.writeFile(filePath, JSON.stringify(data, null, 2));
};


// Check if claude CLI is installed (via which/where or config file exists)
const checkClaudeInstalled = async () => {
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
      await fs.access(getClaudeSettingsPath());
      return true;
    } catch {
      return false;
    }
  }
};

// Read current settings
const readSettings = async () => {
  try {
    const settingsPath = getClaudeSettingsPath();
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
    const isInstalled = await checkClaudeInstalled();
    
    if (!isInstalled) {
      return NextResponse.json({
        installed: false,
        settings: null,
        message: "Claude CLI is not installed",
      });
    }

    const settings = await readSettings();
    const env = settings?.env || {};
    const safeBaseUrl = normalizeProviderNodeBaseUrl(env.ANTHROPIC_BASE_URL);
    const publicEnv = Object.fromEntries(STATUS_MODEL_KEYS
      .filter((key) => typeof env[key] === "string").map((key) => [key, env[key]]));
    if (safeBaseUrl) publicEnv.ANTHROPIC_BASE_URL = safeBaseUrl;
    const claudeJson = await readClaudeJson();

    return NextResponse.json({
      installed: true,
      settings: settings ? { env: publicEnv } : null,
      hasKitsuneRouter: Boolean(safeBaseUrl),
      hasAuthToken: Boolean(env.ANTHROPIC_AUTH_TOKEN),
      exaMcpEnabled: !!claudeJson?.mcpServers?.exa,
      settingsPath: getClaudeSettingsPath(),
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

    const settingsPath = getClaudeSettingsPath();
    const claudeDir = path.dirname(settingsPath);

    // Ensure .claude directory exists
    await fs.mkdir(claudeDir, { recursive: true });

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

    // Exa MCP toggle — write to ~/.claude.json (CLI reads mcpServers from here).
    if (EXA_PLUGIN && typeof exaMcpEnabled === "boolean") {
      await writeClaudeJsonMcp(exaMcpEnabled ? { exa: buildExaMcpEntry() } : null);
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
    const settingsPath = getClaudeSettingsPath();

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

    // Remove injected MCP servers (Exa) from ~/.claude.json
    await writeClaudeJsonMcp(null);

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
