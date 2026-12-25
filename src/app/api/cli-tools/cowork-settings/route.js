import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import os from "os";
import crypto from "crypto";
import { DEFAULT_PLUGINS, LOCAL_STDIO_PLUGINS } from "@/shared/constants/coworkPlugins";
import { normalizeProviderNodeBaseUrl, normalizeV1BaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import { CliConfigError, configError, isRecord, readConfigFile, readSettingsRequest, serializeConfig, writeConfigFiles } from "@/lib/cliTools/configFiles.js";
import { editJsonConfig, parseJsonConfig } from "@/lib/cliTools/jsonConfig.js";
import { defaultGatewayKey, selectedKey, usableKey } from "@/lib/cliTools/gatewayKey.js";
import { isTrustedGatewayEndpoint } from "@/lib/cliTools/trustedGatewayEndpoint.js";
import { UPDATER_CONFIG } from "@/shared/constants/config";
import { getConsistentMachineId } from "@/shared/utils/machineId";
import { canAccessLocalOnlyRoute } from "@/dashboardGuard";

const APP_PORT = UPDATER_CONFIG.appPort;
const CLI_TOKEN_HEADER = "x-kitsune-router-cli-token";
const CLI_TOKEN_SALT = "zen-cli-auth";
const LOCAL_MCP_PREFIX = `http://localhost:${APP_PORT}/api/mcp/`;

let cachedCliToken = null;
const getCliToken = async () => {
  if (!cachedCliToken) cachedCliToken = await getConsistentMachineId(CLI_TOKEN_SALT);
  return cachedCliToken;
};

// Inject CLI token header into entries pointing at our local /api/mcp/ bridge.
const injectAuthHeaders = async (entries) => {
  for (const e of entries) {
    if (typeof e?.url === "string" && e.url.startsWith(LOCAL_MCP_PREFIX)) {
      e.headers = { ...(e.headers || {}), [CLI_TOKEN_HEADER]: await getCliToken() };
    }
  }
  return entries;
};

const PROVIDER = "gateway";
const PROFILE_NAME = "Kitsune Router";
const validText = value => typeof value === "string" && value.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);

const getCandidateRoots = () => {
  if (os.platform() === "darwin") {
    const base = path.join(os.homedir(), "Library", "Application Support");
    return [path.join(base, "Claude-3p"), path.join(base, "Claude")];
  }
  if (os.platform() === "win32") {
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const roaming = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return [
      path.join(localApp, "Claude-3p"),
      path.join(roaming, "Claude-3p"),
      path.join(localApp, "Claude"),
      path.join(roaming, "Claude"),
    ];
  }
  return [
    path.join(os.homedir(), ".config", "Claude-3p"),
    path.join(os.homedir(), ".config", "Claude"),
  ];
};

const getAppInstallPaths = () => {
  if (os.platform() === "darwin") {
    return ["/Applications/Claude.app", path.join(os.homedir(), "Applications", "Claude.app")];
  }
  if (os.platform() === "win32") {
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const programFiles = process.env["ProgramFiles"] || "C:\\Program Files";
    return [
      path.join(localApp, "AnthropicClaude"),
      path.join(programFiles, "Claude"),
      path.join(programFiles, "AnthropicClaude"),
    ];
  }
  return [];
};

const get1pRoot = () => {
  if (os.platform() === "darwin") return path.join(os.homedir(), "Library", "Application Support", "Claude");
  if (os.platform() === "win32") {
    const roaming = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(roaming, "Claude");
  }
  return path.join(os.homedir(), ".config", "Claude");
};

const get1pConfigPath = () => path.join(get1pRoot(), "claude_desktop_config.json");

const checkInstalled = async () => {
  for (const dir of [...getCandidateRoots(), ...getAppInstallPaths()]) {
    try { await fs.access(dir); return true; } catch { /* try next */ }
  }
  return false;
};

async function readDocument(file) {
  const snapshot = await readConfigFile(file);
  return { snapshot, document: parseJsonConfig(snapshot) };
}

function coworkError(error, fallback) {
  // A host-selected profile ID can appear in filenames in parser/IO errors.
  if (error instanceof CliConfigError && error.message.includes(".json")) {
    return configError(new CliConfigError("Cannot safely read or update the Cowork profile. Check its JSON, permissions and location, then retry.", error.status), fallback);
  }
  return configError(error, fallback);
}

function validateMeta(meta) {
  if (!meta) return;
  const { appliedId, entries } = meta;
  if (entries !== undefined && (!Array.isArray(entries) || !entries.every(isRecord))) {
    throw new CliConfigError("Invalid Cowork profile list; refusing to overwrite it.");
  }
  if (appliedId == null && !entries?.length) return;
  // Never resolve a host-provided ID as a path, the metadata file itself,
  // a Windows device name or an alternate data stream.
  if (typeof appliedId !== "string" || !/^[a-z0-9_-]{1,128}$/i.test(appliedId)
      || /^(?:_meta|con|prn|aux|nul|com\d|lpt\d)$/i.test(appliedId)
      || (entries?.length && entries.filter(entry => entry.id === appliedId).length !== 1)) {
    throw new CliConfigError("Select a valid active profile in Claude Desktop before editing Cowork.", 409);
  }
}

const modelName = model => typeof model === "string" ? model : model?.name;

// Read and write the same active profile. An empty higher-priority directory
// must not shadow an existing configLibrary in the alternate app data root.
async function readProfile(create = false) {
  const candidates = [];
  for (const root of getCandidateRoots()) {
    const candidate = await readDocument(path.join(root, "configLibrary", "_meta.json"));
    candidates.push(candidate);
    if (candidate.document.config) break;
  }
  const metadata = candidates.at(-1).document.config ? candidates.at(-1) : candidates[0];
  const guards = candidates.filter(item => item !== metadata).map(item => [item.snapshot]);
  const meta = metadata.document.config;
  validateMeta(meta);
  const appliedId = meta?.appliedId || (create ? crypto.randomUUID() : null);
  if (!appliedId) return { config: null, managed: false };
  const profile = await readDocument(path.join(path.dirname(metadata.snapshot.file), `${appliedId}.json`));
  const config = profile.document.config;
  if (!meta?.appliedId && config) throw new CliConfigError("Cowork profile already exists. Retry with a fresh profile.", 409);
  const { inferenceModels = [], managedMcpServers = [] } = config || {};
  if (!Array.isArray(inferenceModels) || inferenceModels.some(model => !validText(modelName(model)))
      || new Set(inferenceModels.map(modelName)).size !== inferenceModels.length
      || !Array.isArray(managedMcpServers) || managedMcpServers.some(server => !isRecord(server) || !validText(server.name))
      || new Set(managedMcpServers.map(server => server.name)).size !== managedMcpServers.length
      || (config?.inferenceGatewayApiKey != null && typeof config.inferenceGatewayApiKey !== "string")
      || (config?.inferenceGatewayBaseUrl != null && typeof config.inferenceGatewayBaseUrl !== "string")) {
    throw new CliConfigError("Invalid Cowork model or plugin settings; refusing to overwrite them.");
  }
  const named = meta?.entries?.some(entry => entry.id === appliedId && entry.name === PROFILE_NAME);
  const managed = config?.inferenceProvider === PROVIDER && (named || isTrustedGatewayEndpoint(config.inferenceGatewayBaseUrl));
  const metaEntry = meta?.appliedId ? [metadata.snapshot] : [metadata.snapshot, editJsonConfig(metadata.document, {
    ...meta, appliedId, entries: [{ id: appliedId, name: PROFILE_NAME }],
  })];
  return { config, managed, profile, guards, metaEntry };
}

const localBridge = name => `${LOCAL_MCP_PREFIX}${name}/sse`;
const localPlugin = name => LOCAL_STDIO_PLUGINS.some(plugin => plugin.name === name);
const isBridge = server => localPlugin(server.name) && server.url === localBridge(server.name);
const preset = server => DEFAULT_PLUGINS.find(plugin => plugin.name === server.name && plugin.url === server.url);

// Refer to saved entries by name. The original URL can embed credentials in
// its query or path, and arbitrary command, environment and header data must
// stay on the host even when an unrelated model is edited.
function listPlugins(servers) {
  const plugins = [];
  const customPlugins = [];
  const localPlugins = [];
  for (const server of servers) {
    if (isBridge(server)) localPlugins.push(server.name);
    else if (typeof server.url === "string") {
      const saved = { name: server.name, saved: true };
      if (server.custom) customPlugins.push({ ...saved, custom: true });
      else plugins.push({ ...saved, oauth: server.oauth === true, toolNames: preset(server)?.toolNames || [] });
    }
  }
  return { plugins, localPlugins, customPlugins };
}

async function mergePlugins(existing, { plugins, localPlugins, customPlugins, removedPlugins }) {
  if (plugins === undefined && localPlugins === undefined && customPlugins === undefined) return existing;
  const saved = new Map((existing || []).map(server => [server.name, server]));
  const result = new Map(saved);
  const selected = new Set();
  const invalid = () => { throw new CliConfigError("Choose valid, distinct Cowork plugins and HTTP(S) endpoints.", 400); };
  for (const group of [plugins, localPlugins, customPlugins, removedPlugins]) if (group !== undefined && !Array.isArray(group)) invalid();
  const removed = new Set(removedPlugins);
  const reserve = name => {
    if (!validText(name) || selected.has(name) || removed.has(name)) invalid();
    selected.add(name);
  };
  // The form controls URL-based entries only. Never replace a command or a
  // plugin group the caller didn't submit, or synthesize approval policies.
  for (const server of saved.values()) {
    const group = isBridge(server) ? localPlugins : server.custom ? customPlugins : plugins;
    // An entry added by another editor since the form was loaded isn't a
    // removal. Without a removal list, only generated entries can be cleared.
    const canRemove = removedPlugins ? removed.has(server.name) : isBridge(server) || preset(server) || server.custom;
    if (canRemove && group !== undefined && typeof server.url === "string") result.delete(server.name);
  }
  const local = [];
  function add(plugin, custom = false) {
    if (!isRecord(plugin)) invalid();
    const { name, url } = plugin;
    reserve(name);
    const previous = saved.get(name);
    if (plugin.saved === true) {
      if (!previous || typeof previous.url !== "string" || Boolean(previous.custom) !== custom || isBridge(previous)) {
        throw new CliConfigError("The saved Cowork plugin list changed. Reload and try again.", 409);
      }
      result.set(name, previous);
      return;
    }
    if (!normalizeProviderNodeBaseUrl(url) || (plugin.transport && !["http", "sse", "streamable-http"].includes(plugin.transport))) invalid();
    if (previous && previous.url !== url) {
      throw new CliConfigError("A Cowork plugin already uses this name at another endpoint. Choose a distinct name.", 409);
    }
    const entry = previous || { name, url, transport: plugin.transport || (custom || /\/sse\b/i.test(url) ? "sse" : "http") };
    if (!previous && custom) entry.custom = true;
    if (!previous && plugin.oauth === true) entry.oauth = true;
    if (!previous && custom) local.push(entry);
    result.set(name, entry);
  }
  for (const plugin of plugins || []) add(plugin);
  for (const name of localPlugins || []) {
    if (!localPlugin(name)) invalid();
    reserve(name);
    const previous = saved.get(name);
    if (previous && !isBridge(previous)) invalid();
    const entry = { ...previous, name, url: localBridge(name), transport: "sse" };
    local.push(entry);
    result.set(name, entry);
  }
  for (const plugin of customPlugins || []) add(plugin, true);
  await injectAuthHeaders(local);
  return [...result.values()];
}

export async function GET(request) {
  if (!(await canAccessLocalOnlyRoute(request))) {
    return NextResponse.json({ error: "Local only: CLI token required" }, { status: 403 });
  }
  try {
    const headers = { "Cache-Control": "no-store" };
    if (!await checkInstalled()) {
      return NextResponse.json({ installed: false, config: null, message: "Claude Desktop (Cowork mode) not detected" }, { headers });
    }
    const { config, managed } = await readProfile();
    const gateway = config?.inferenceProvider === PROVIDER;
    const baseUrl = gateway ? normalizeProviderNodeBaseUrl(config.inferenceGatewayBaseUrl) : null;
    const models = gateway ? (config.inferenceModels || []).map(modelName) : [];
    const provider = gateway ? PROVIDER : config?.inferenceProvider ? "other" : null;
    return NextResponse.json({
      installed: true,
      config: config ? {
        inferenceProvider: provider, inferenceGatewayBaseUrl: baseUrl,
        inferenceModels: models.map(name => ({ name })),
      } : null,
      hasKitsuneRouter: Boolean(managed),
      hasSavedCredential: Boolean(baseUrl && usableKey(config.inferenceGatewayApiKey)),
      cowork: { baseUrl, models, provider, ...listPlugins(config?.managedMcpServers || []) },
      defaultPlugins: DEFAULT_PLUGINS,
      localStdioPlugins: LOCAL_STDIO_PLUGINS.map(({ name, title, description, extensionUrl }) => ({ name, title, description, extensionUrl })),
    }, { headers });
  } catch (error) {
    return coworkError(error, "Failed to read Cowork settings.");
  }
}

export async function POST(request) {
  if (!(await canAccessLocalOnlyRoute(request))) {
    return NextResponse.json({ error: "Local only: CLI token required" }, { status: 403 });
  }
  try {
    const body = await readSettingsRequest(request);
    const endpoint = normalizeV1BaseUrl(body.baseUrl);
    if (!endpoint) throw new CliConfigError(PROVIDER_NODE_URL_ERROR, 400);
    const explicit = selectedKey(body.apiKey);
    if (!Array.isArray(body.models) || !body.models.length || !body.models.every(validText)) {
      throw new CliConfigError("Select at least one valid Cowork model.", 400);
    }
    const desktopPath = get1pConfigPath();
    const bootstrapped = await serializeConfig(desktopPath, async () => {
      const { config, managed, profile, guards, metaEntry } = await readProfile(true);
      const desktop = await readDocument(desktopPath);
      const same = config?.inferenceProvider === PROVIDER && normalizeProviderNodeBaseUrl(config.inferenceGatewayBaseUrl) === endpoint;
      if ((config?.inferenceProvider != null && config.inferenceProvider !== PROVIDER)
          || (!same && !managed && (config?.inferenceGatewayBaseUrl || config?.inferenceGatewayApiKey || config?.inferenceModels?.length))) {
        throw new CliConfigError("The active Cowork profile belongs to another provider. Choose a separate profile in Claude Desktop.", 409);
      }
      if (!same && (Object.keys(config || {}).some(key => key.startsWith("inferenceGateway") && !["inferenceGatewayBaseUrl", "inferenceGatewayApiKey"].includes(key))
          || config?.inferenceModels?.some(model => isRecord(model) && Object.keys(model).some(key => /header|auth|credential|token|secret|key/i.test(key))))) {
        throw new CliConfigError("Cowork has custom gateway settings. Review them before changing endpoints.", 409);
      }
      const reuse = same && usableKey(config.inferenceGatewayApiKey);
      if (body.preserveCredential === true && !reuse) {
        throw new CliConfigError("The saved Cowork key is no longer available for this gateway. Select a key and retry.", 409);
      }
      const key = explicit || (reuse ? config.inferenceGatewayApiKey.trim() : await defaultGatewayKey(endpoint));
      const existing = new Map((config?.inferenceModels || []).map(model => [modelName(model), model]));
      const models = new Set(body.models.map(value => value.trim()));
      const updated = {
        ...config, inferenceProvider: PROVIDER, inferenceGatewayBaseUrl: endpoint, inferenceGatewayApiKey: key,
        inferenceModels: Array.from(models, name => existing.get(name) || { name }),
      };
      const servers = await mergePlugins(config?.managedMcpServers, body);
      if (servers?.length) updated.managedMcpServers = servers;
      else delete updated.managedMcpServers;
      const bootstrap = desktop.document.config?.deploymentMode !== "3p";
      const desktopEntry = bootstrap ? [desktop.snapshot, editJsonConfig(desktop.document, {
        ...desktop.document.config, deploymentMode: "3p",
      })] : [desktop.snapshot];
      await writeConfigFiles([...guards, [profile.snapshot, editJsonConfig(profile.document, updated)], metaEntry, desktopEntry]);
      return bootstrap;
    });
    return NextResponse.json({
      success: true, bootstrapped,
      message: "Cowork settings applied. Quit and reopen Claude Desktop to load them.",
    });
  } catch (error) {
    return coworkError(error, "Failed to apply Cowork settings.");
  }
}

export async function DELETE(request) {
  if (!(await canAccessLocalOnlyRoute(request))) {
    return NextResponse.json({ error: "Local only: CLI token required" }, { status: 403 });
  }
  try {
    await serializeConfig(get1pConfigPath(), async () => {
      const { config, managed, profile, guards, metaEntry } = await readProfile();
      if (!managed) return;
      const updated = { ...config };
      delete updated.inferenceProvider;
      delete updated.inferenceGatewayBaseUrl;
      delete updated.inferenceGatewayApiKey;
      delete updated.inferenceModels;
      if (updated.managedMcpServers) {
        updated.managedMcpServers = updated.managedMcpServers.filter(server => !isBridge(server) || !server.headers?.[CLI_TOKEN_HEADER]);
        if (!updated.managedMcpServers.length) delete updated.managedMcpServers;
      }
      await writeConfigFiles([...guards, metaEntry, [profile.snapshot, editJsonConfig(profile.document, updated)]]);
    });
    return NextResponse.json({ success: true, message: "Kitsune Router settings removed from Cowork." });
  } catch (error) {
    return coworkError(error, "Failed to reset Cowork settings.");
  }
}
