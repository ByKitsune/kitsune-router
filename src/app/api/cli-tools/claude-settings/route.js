import { NextResponse } from "next/server";
import path from "node:path";
import os from "node:os";
import { isDeepStrictEqual } from "node:util";
import { normalizeClaudeCodeBaseUrl, normalizeProviderNodeBaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import { CliConfigError, configDirectory, configError, hasCliBinary, isRecord, readConfigFile, readSettingsRequest, serializeConfig, writeConfigFiles } from "@/lib/cliTools/configFiles.js";
import { editJsonConfig, parseJsonConfig } from "@/lib/cliTools/jsonConfig.js";
import { defaultGatewayKey, selectedKey, usableKey } from "@/lib/cliTools/gatewayKey.js";
import { isTrustedGatewayEndpoint } from "@/lib/cliTools/trustedGatewayEndpoint.js";
import { CLI_TOOLS } from "@/shared/constants/cliTools.js";
import { DEFAULT_PLUGINS } from "@/shared/constants/coworkPlugins";

const STATUS_MODEL_KEYS = [
  ...CLI_TOOLS.claude.defaultModels.map(({ envKey }) => envKey),
  CLI_TOOLS.claude.envVars.model,
  "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
];
const MANAGED_KEYS = new Set([...STATUS_MODEL_KEYS, "API_TIMEOUT_MS", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN"]);
// Remember an explicitly applied custom gateway without marking every foreign
// Claude endpoint as ours, or exposing the token outside the Claude profile.
const ENDPOINT_MARKER = "KITSUNE_ROUTER_CLAUDE_ENDPOINT";
const EXA_PLUGIN = DEFAULT_PLUGINS.find((p) => p.name === "exa");
const EXA_CONFIG = EXA_PLUGIN && { type: EXA_PLUGIN.transport, url: EXA_PLUGIN.url };

function getClaudeConfigPaths() {
  const home = os.homedir();
  const dir = configDirectory("CLAUDE_CONFIG_DIR", path.join(home, ".claude"));
  return {
    settingsPath: path.join(dir, "settings.json"),
    configPath: path.join(process.env.CLAUDE_CONFIG_DIR ? dir : home, ".claude.json"),
  };
}

async function readDocument(file, section) {
  const snapshot = await readConfigFile(file);
  const document = parseJsonConfig(snapshot);
  if (document.config && Object.hasOwn(document.config, section) && !isRecord(document.config[section])) {
    throw new CliConfigError(`Invalid ${section} in ${path.basename(file)}; refusing to overwrite it.`);
  }
  return { snapshot, document };
}

function ownedEndpoint(env) {
  const base = normalizeProviderNodeBaseUrl(env?.ANTHROPIC_BASE_URL);
  return Boolean(base && (isTrustedGatewayEndpoint(base) || env[ENDPOINT_MARKER] === base));
}

async function prepareExaUpdate(file, enabled) {
  const { snapshot, document } = await readDocument(file, "mcpServers");
  const existing = document.config?.mcpServers;
  const servers = { ...existing };
  if (enabled) {
    // A custom Exa command, headers or transport belong to the user.
    if (Object.hasOwn(servers, "exa")) return [snapshot];
    servers.exa = EXA_CONFIG;
  } else {
    if (!isDeepStrictEqual(servers.exa, EXA_CONFIG)) return [snapshot];
    delete servers.exa;
  }
  const config = { ...document.config, mcpServers: servers };
  if (!Object.keys(servers).length) delete config.mcpServers;
  return [snapshot, editJsonConfig(document, config)];
}

export async function GET() {
  try {
    const { settingsPath, configPath } = getClaudeConfigPaths();
    const { document: { config: settings } } = await readDocument(settingsPath, "env");
    const headers = { "Cache-Control": "no-store" };
    if (!settings && !hasCliBinary("claude")) {
      return NextResponse.json({ installed: false, settings: null, message: "Claude CLI is not installed" }, { headers });
    }
    const env = settings?.env || {};
    const safeBaseUrl = normalizeProviderNodeBaseUrl(env.ANTHROPIC_BASE_URL);
    const publicEnv = Object.fromEntries(STATUS_MODEL_KEYS
      .filter(key => typeof env[key] === "string").map(key => [key, env[key]]));
    if (safeBaseUrl) publicEnv.ANTHROPIC_BASE_URL = safeBaseUrl;
    const { document: { config } } = await readDocument(configPath, "mcpServers");
    return NextResponse.json({
      installed: true,
      settings: settings ? { env: publicEnv } : null,
      hasKitsuneRouter: ownedEndpoint(env),
      hasAuthToken: usableKey(env.ANTHROPIC_AUTH_TOKEN),
      exaMcpEnabled: Boolean(config?.mcpServers?.exa),
      settingsPath,
    }, { headers });
  } catch (error) {
    return configError(error, "Failed to check Claude settings");
  }
}

async function mergeEnv(saved, changes, autoCompactWindow) {
  const env = { ...saved, ...changes };
  if (Object.hasOwn(changes, "ANTHROPIC_BASE_URL")) {
    const endpoint = normalizeClaudeCodeBaseUrl(changes.ANTHROPIC_BASE_URL);
    if (!endpoint) throw new CliConfigError(PROVIDER_NODE_URL_ERROR, 400);
    const previous = saved.ANTHROPIC_BASE_URL || "https://api.anthropic.com";
    const sameEndpoint = normalizeProviderNodeBaseUrl(previous) === endpoint || normalizeClaudeCodeBaseUrl(previous) === endpoint;
    if (!sameEndpoint && (saved.ANTHROPIC_API_KEY || saved.ANTHROPIC_CUSTOM_HEADERS)) {
      throw new CliConfigError("Claude settings contain an API key or custom headers for the previous endpoint. Use a separate Claude profile for this gateway.", 409);
    }
    const explicit = selectedKey(changes.ANTHROPIC_AUTH_TOKEN);
    env.ANTHROPIC_BASE_URL = endpoint;
    env.ANTHROPIC_AUTH_TOKEN = explicit || (sameEndpoint && usableKey(saved.ANTHROPIC_AUTH_TOKEN)
      ? saved.ANTHROPIC_AUTH_TOKEN : await defaultGatewayKey(endpoint));
    if (isTrustedGatewayEndpoint(endpoint)) delete env[ENDPOINT_MARKER];
    else if (explicit) env[ENDPOINT_MARKER] = endpoint;
  } else if (Object.hasOwn(changes, "ANTHROPIC_AUTH_TOKEN")) {
    throw new CliConfigError("Choose a Claude endpoint when setting an API key.", 400);
  }
  if (autoCompactWindow != null && autoCompactWindow !== "") {
    if (!["number", "string"].includes(typeof autoCompactWindow) || !/^[1-9]\d*$/.test(String(autoCompactWindow))) {
      throw new CliConfigError("Invalid auto-compact window.", 400);
    }
    env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(autoCompactWindow);
  } else if (autoCompactWindow !== undefined) {
    delete env.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
  }
  return env;
}

export async function POST(request) {
  try {
    const { env, exaMcpEnabled, autoCompactWindow } = await readSettingsRequest(request);
    // The CLI can edit a model independently, but this endpoint must not set
    // arbitrary executable, loader, shell or authentication environment values.
    if (!isRecord(env) || Object.entries(env).some(([key, value]) => {
      if (key === "ANTHROPIC_AUTH_TOKEN" && value === null) return false;
      return !MANAGED_KEYS.has(key) || typeof value !== "string" || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
    })) {
      throw new CliConfigError("Invalid Claude environment settings.", 400);
    }
    const { settingsPath, configPath } = getClaudeConfigPaths();
    await serializeConfig(settingsPath, async () => {
      const { snapshot, document } = await readDocument(settingsPath, "env");
      const settings = {
        ...document.config,
        hasCompletedOnboarding: true,
        env: await mergeEnv(document.config?.env || {}, env, autoCompactWindow),
      };
      const entries = [[snapshot, editJsonConfig(document, settings)]];
      if (EXA_CONFIG && typeof exaMcpEnabled === "boolean") entries.push(await prepareExaUpdate(configPath, exaMcpEnabled));
      await writeConfigFiles(entries);
    });
    return NextResponse.json({ success: true, message: "Settings updated successfully" });
  } catch (error) {
    return configError(error, "Failed to update Claude settings");
  }
}

export async function DELETE() {
  try {
    const { settingsPath, configPath } = getClaudeConfigPaths();
    await serializeConfig(settingsPath, async () => {
      const { snapshot, document } = await readDocument(settingsPath, "env");
      if (!ownedEndpoint(document.config?.env)) return;
      const settings = { ...document.config, env: { ...document.config.env } };
      for (const key of MANAGED_KEYS) delete settings.env[key];
      delete settings.env[ENDPOINT_MARKER];
      if (Object.keys(settings.env).length === 0) delete settings.env;
      const entries = [[snapshot, editJsonConfig(document, settings)]];
      if (EXA_CONFIG) entries.push(await prepareExaUpdate(configPath, false));
      await writeConfigFiles(entries);
    });
    return NextResponse.json({ success: true, message: "Settings reset successfully" });
  } catch (error) {
    return configError(error, "Failed to reset Claude settings");
  }
}
