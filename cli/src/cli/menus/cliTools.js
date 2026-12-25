const api = require("../api/client");
const { pause, confirm } = require("../utils/input");
const { showStatus } = require("../utils/display");
const { selectModelFromList } = require("../utils/modelSelector");
const { showMenuWithBack } = require("../utils/menuHelper");
const { getEndpoint } = require("../utils/endpoint");
const { endpointLabel, terminalText } = require("../utils/format");

const COLORS = {
  reset: "\x1b[0m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m"
};

const CLAUDE_MODEL_TYPES = [
  { name: "Sonnet", envKey: "ANTHROPIC_DEFAULT_SONNET_MODEL" },
  { name: "Opus", envKey: "ANTHROPIC_DEFAULT_OPUS_MODEL" },
  { name: "Haiku", envKey: "ANTHROPIC_DEFAULT_HAIKU_MODEL" },
];

// The CLI is packaged separately from the dashboard. Only pass an active
// literal gateway credential, never a template or a paused key.
function usableKey({ key, isActive }) {
  return isActive === true && typeof key === "string" && /^[a-z0-9+./_:@=-]{1,4096}$/i.test(key) &&
    !/^(?:sk_(?:9|zen|kitsune[-_]?)router|your[-_](?:api[-_])?key(?:[-_]here)?|sk-\.{3}|undefined|null)$/i.test(key);
}

async function setupTarget(port) {
  const [target, result] = await Promise.all([getEndpoint(port), api.getApiKeys()]);
  const apiKey = result.success && result.data.keys.find(usableKey)?.key;
  if (target.error || !apiKey) {
    showStatus(target.error || result.error || "No active gateway key. Create one in API Keys first.", "error");
    await pause();
    return null;
  }
  const useTunnel = target.tunnelEnabled && await confirm(
    "Use the managed public tunnel instead of the local endpoint? The tool will send its gateway key through the tunnel."
  );
  return { endpoint: target.tunnelEnabled && !useTunnel ? target.local : target.endpoint, apiKey };
}

async function loadToolSettings(tool) {
  const result = await api.getCliToolSettings(tool);
  if (result.success) return result.data;
  showStatus(`Cannot load tool settings: ${result.error}`, "error");
  await pause();
  return null;
}

// ─── Claude Code ──────────────────────────────────────────────────────────────

function buildClaudeHeader(data) {
  if (!data.installed) return `Status:   ${COLORS.red}Claude Code not installed${COLORS.reset}`;
  if (!data.hasKitsuneRouter) return `Status:   ${COLORS.red}Not configured for Kitsune Router${COLORS.reset}`;
  const currentUrl = data.settings?.env?.ANTHROPIC_BASE_URL;
  return [
    `Status:   ${COLORS.green}✓ Configured${COLORS.reset}`,
    `Endpoint: ${COLORS.cyan}${endpointLabel(currentUrl)}${COLORS.reset}`,
    `API Key:  ${data.hasAuthToken ? "Configured" : "Not configured"}`,
  ].join("\n");
}

// Only change the gateway. Existing model choices belong to this profile;
// absent tiers must not be populated with guesses about the server catalog.
async function claudeQuickSetup(port) {
  const target = await setupTarget(port);
  if (!target) return;
  const env = { ANTHROPIC_BASE_URL: target.endpoint, ANTHROPIC_AUTH_TOKEN: target.apiKey, API_TIMEOUT_MS: "600000" };
  const result = await api.applyCliToolSettings("claude", { env });
  showStatus(result.success ? "Quick Setup completed!" : `Failed: ${result.error}`, result.success ? "success" : "error");
  await pause();
}

function currentClaudeModel(data, modelType) {
  return terminalText(data.settings?.env?.[modelType.envKey]) || "Not set";
}

async function claudeSelectModel(modelType, port, data) {
  const current = currentClaudeModel(data, modelType);
  const selected = await selectModelFromList(`Select ${modelType.name} Model`, current, { excludeCombos: true });
  if (!selected) return;

  const env = { [modelType.envKey]: selected };
  if (!data.settings?.env?.ANTHROPIC_BASE_URL) {
    const target = await setupTarget(port);
    if (!target) return;
    env.ANTHROPIC_BASE_URL = target.endpoint;
    env.API_TIMEOUT_MS = "600000";
    env.ANTHROPIC_AUTH_TOKEN = target.apiKey;
  }

  const result = await api.applyCliToolSettings("claude", { env });
  showStatus(result.success ? `${modelType.name} model saved!` : `Failed: ${result.error}`, result.success ? "success" : "error");
  await pause();
}

/**
 * Reset Claude Code settings
 */
async function claudeReset() {
  const result = await api.resetCliToolSettings("claude");
  showStatus(result.success ? "Settings reset successfully!" : `Failed: ${result.error}`, result.success ? "success" : "error");
  await pause();
}

/**
 * Claude Code submenu
 * @param {number} port
 * @param {Array<string>} breadcrumb
 */
async function showClaudeCodeMenu(port, breadcrumb = []) {
  await showMenuWithBack({
    title: "🔧 Claude Code Settings",
    breadcrumb,
    headerContent: buildClaudeHeader,
    refresh: () => loadToolSettings("claude"),
    items: [
      {
        label: "⚡ Quick Setup (recommended)",
        action: async () => { await claudeQuickSetup(port); return true; }
      },
      ...CLAUDE_MODEL_TYPES.map(type => ({
        label: data => `${type.name} → ${currentClaudeModel(data, type)}`,
        action: async data => { await claudeSelectModel(type, port, data); return true; }
      })),
      {
        label: "Reset to Default",
        action: async () => { await claudeReset(); return true; }
      }
    ]
  });
}

// ─── Codex CLI ────────────────────────────────────────────────────────────────

/**
 * Build header showing current Codex config status
 * @returns {string}
 */
function buildCodexHeader({ installed, hasKitsuneRouter, config }) {
  if (!installed) return `Status:   ${COLORS.red}✗ Codex CLI not installed${COLORS.reset}`;

  if (!hasKitsuneRouter) {
    return [
      `Status:   ${COLORS.red}✗ Not configured${COLORS.reset}`,
      `${COLORS.dim}Run "Quick Setup" to configure${COLORS.reset}`
    ].join("\n");
  }

  // Parse base_url and model from raw TOML string
  const baseUrlMatch = typeof config === "string" && config.match(/^base_url\s*=\s*"([^"]+)"/m);
  const modelMatch = typeof config === "string" && config.match(/^model\s*=\s*"([^"]+)"/m);
  const baseUrl = baseUrlMatch ? baseUrlMatch[1] : "";
  const model = modelMatch ? modelMatch[1] : "";

  const lines = [`Status:   ${COLORS.green}✓ Configured${COLORS.reset}`];
  if (baseUrl) lines.push(`Endpoint: ${COLORS.cyan}${endpointLabel(baseUrl)}${COLORS.reset}`);
  if (model)   lines.push(`Model:    ${COLORS.dim}${terminalText(model)}${COLORS.reset}`);
  return lines.join("\n");
}

/**
 * Quick setup for Codex CLI
 * @param {number} port
 */
async function codexQuickSetup(port) {
  const target = await setupTarget(port);
  if (!target) return;
  const { endpoint, apiKey } = target;

  // Get model selection
  const model = await selectModelFromList("Select Codex Model", "", { excludeCombos: true });
  if (!model) return;

  const result = await api.applyCliToolSettings("codex", { baseUrl: endpoint, apiKey, model });
  showStatus(result.success ? "Codex setup completed!" : `Failed: ${result.error}`, result.success ? "success" : "error");
  await pause();
}

/**
 * Reset Codex CLI settings
 */
async function codexReset() {
  const result = await api.resetCliToolSettings("codex");
  showStatus(result.success ? "Codex settings reset!" : `Failed: ${result.error}`, result.success ? "success" : "error");
  await pause();
}

/**
 * Codex CLI submenu
 * @param {number} port
 * @param {Array<string>} breadcrumb
 */
async function showCodexMenu(port, breadcrumb = []) {
  await showMenuWithBack({
    title: "🤖 Codex CLI Settings",
    breadcrumb,
    headerContent: buildCodexHeader,
    refresh: () => loadToolSettings("codex"),
    items: [
      {
        label: "⚡ Quick Setup",
        action: async () => { await codexQuickSetup(port); return true; }
      },
      {
        label: "Reset to Default",
        action: async () => { await codexReset(); return true; }
      }
    ]
  });
}

// ─── Factory Droid ────────────────────────────────────────────────────────────

/**
 * Build header showing current Droid config status
 * @returns {string}
 */
function buildDroidHeader({ installed, hasKitsuneRouter, settings }) {
  if (!installed) return `Status:   ${COLORS.red}✗ Factory Droid not installed${COLORS.reset}`;

  if (!hasKitsuneRouter) {
    return [
      `Status:   ${COLORS.red}✗ Not configured${COLORS.reset}`,
      `${COLORS.dim}Run "Quick Setup" to configure${COLORS.reset}`
    ].join("\n");
  }

  // Extract Kitsune Router custom model config
  const custom = Array.isArray(settings?.customModels) && settings.customModels.find(m => m?.id === "custom:Kitsune Router-0");
  const lines = [`Status:   ${COLORS.green}✓ Configured${COLORS.reset}`];
  if (custom?.baseUrl) lines.push(`Endpoint: ${COLORS.cyan}${endpointLabel(custom.baseUrl)}${COLORS.reset}`);
  if (custom?.model)   lines.push(`Model:    ${COLORS.dim}${terminalText(custom.model)}${COLORS.reset}`);
  return lines.join("\n");
}

/**
 * Quick setup for Factory Droid
 * @param {number} port
 */
async function droidQuickSetup(port) {
  const target = await setupTarget(port);
  if (!target) return;
  const { endpoint, apiKey } = target;

  const model = await selectModelFromList("Select Droid Model", "", { excludeCombos: true });
  if (!model) return;

  const result = await api.applyCliToolSettings("droid", { baseUrl: endpoint, apiKey, model });
  showStatus(result.success ? "Factory Droid setup completed!" : `Failed: ${result.error}`, result.success ? "success" : "error");
  await pause();
}

/**
 * Reset Factory Droid settings
 */
async function droidReset() {
  const result = await api.resetCliToolSettings("droid");
  showStatus(result.success ? "Factory Droid settings reset!" : `Failed: ${result.error}`, result.success ? "success" : "error");
  await pause();
}

/**
 * Factory Droid submenu
 * @param {number} port
 * @param {Array<string>} breadcrumb
 */
async function showDroidMenu(port, breadcrumb = []) {
  await showMenuWithBack({
    title: "🤖 Factory Droid Settings",
    breadcrumb,
    headerContent: buildDroidHeader,
    refresh: () => loadToolSettings("droid"),
    items: [
      {
        label: "⚡ Quick Setup",
        action: async () => { await droidQuickSetup(port); return true; }
      },
      {
        label: "Reset to Default",
        action: async () => { await droidReset(); return true; }
      }
    ]
  });
}

// ─── Open Claw ────────────────────────────────────────────────────────────────

/**
 * Build header showing current OpenClaw config status
 * @returns {string}
 */
function buildOpenClawHeader({ installed, hasKitsuneRouter, settings }) {
  if (!installed) return `Status:   ${COLORS.red}✗ Open Claw not installed${COLORS.reset}`;

  if (!hasKitsuneRouter) {
    return [
      `Status:   ${COLORS.red}✗ Not configured${COLORS.reset}`,
      `${COLORS.dim}Run "Quick Setup" to configure${COLORS.reset}`
    ].join("\n");
  }

  // Extract Kitsune Router provider config
  const provider = settings?.models?.providers?.["kitsunerouter"];
  const configured = settings?.agents?.defaults?.model;
  const primary = terminalText(typeof configured === "string" ? configured : configured?.primary);
  const model = primary.startsWith("kitsunerouter/") ? primary.replace("kitsunerouter/", "") : (provider?.models?.[0]?.id || "");
  const lines = [`Status:   ${COLORS.green}✓ Configured${COLORS.reset}`];
  if (provider?.baseUrl) lines.push(`Endpoint: ${COLORS.cyan}${endpointLabel(provider.baseUrl)}${COLORS.reset}`);
  if (model)             lines.push(`Model:    ${COLORS.dim}${terminalText(model)}${COLORS.reset}`);
  return lines.join("\n");
}

/**
 * Quick setup for Open Claw
 * @param {number} port
 */
async function openClawQuickSetup(port) {
  const target = await setupTarget(port);
  if (!target) return;
  const { endpoint, apiKey } = target;

  const model = await selectModelFromList("Select OpenClaw Model", "", { excludeCombos: true });
  if (!model) return;

  const result = await api.applyCliToolSettings("openclaw", { baseUrl: endpoint, apiKey, model });
  showStatus(result.success ? "Open Claw setup completed!" : `Failed: ${result.error}`, result.success ? "success" : "error");
  await pause();
}

/**
 * Reset Open Claw settings
 */
async function openClawReset() {
  const result = await api.resetCliToolSettings("openclaw");
  showStatus(result.success ? "Open Claw settings reset!" : `Failed: ${result.error}`, result.success ? "success" : "error");
  await pause();
}

/**
 * Open Claw submenu
 * @param {number} port
 * @param {Array<string>} breadcrumb
 */
async function showOpenClawMenu(port, breadcrumb = []) {
  await showMenuWithBack({
    title: "🦞 Open Claw Settings",
    breadcrumb,
    headerContent: buildOpenClawHeader,
    refresh: () => loadToolSettings("openclaw"),
    items: [
      {
        label: "⚡ Quick Setup",
        action: async () => { await openClawQuickSetup(port); return true; }
      },
      {
        label: "Reset to Default",
        action: async () => { await openClawReset(); return true; }
      }
    ]
  });
}

// ─── OpenCode CLI ─────────────────────────────────────────────────────────────

function buildOpenCodeHeader({ installed, hasKitsuneRouter, opencode }) {
  if (!installed) return `Status:   ${COLORS.red}✗ OpenCode CLI not installed${COLORS.reset}`;

  if (!hasKitsuneRouter) {
    return [
      `Status:   ${COLORS.red}✗ Not configured${COLORS.reset}`,
      `${COLORS.dim}Run "Quick Setup" to configure${COLORS.reset}`
    ].join("\n");
  }

  const lines = [`Status:   ${COLORS.green}✓ Configured${COLORS.reset}`];
  if (opencode?.baseURL) lines.push(`Endpoint: ${COLORS.cyan}${endpointLabel(opencode.baseURL)}${COLORS.reset}`);
  if (opencode?.activeModel) lines.push(`Active:   ${COLORS.dim}${terminalText(opencode.activeModel)}${COLORS.reset}`);
  if (Array.isArray(opencode?.models) && opencode.models.length > 0) {
    lines.push(`Models:   ${COLORS.dim}${opencode.models.map(terminalText).join(", ")}${COLORS.reset}`);
  }
  return lines.join("\n");
}

async function openCodeQuickSetup(port) {
  const target = await setupTarget(port);
  if (!target) return;
  const { endpoint, apiKey } = target;

  // Pick first model (also becomes active model by default)
  const firstModel = await selectModelFromList("Select Active Model (OpenCode)", "", { excludeCombos: true });
  if (!firstModel) return;

  const models = [firstModel];

  // Optionally add more models
  while (true) {
    const more = await confirm(`Add another model? (current: ${models.length})`);
    if (!more) break;
    const next = await selectModelFromList(`Add Model #${models.length + 1}`, models.join(", "), { excludeCombos: true });
    if (!next) break;
    if (!models.includes(next)) models.push(next);
  }

  // Optional subagent model
  let subagentModel = firstModel;
  const wantSubagent = await confirm(`Set a different subagent model? (default: ${firstModel})`);
  if (wantSubagent) {
    const picked = await selectModelFromList("Select Subagent Model", firstModel, { excludeCombos: true });
    if (picked) subagentModel = picked;
  }

  const result = await api.applyCliToolSettings("opencode", {
    baseUrl: endpoint,
    apiKey,
    models,
    activeModel: firstModel,
    subagentModel,
  });
  showStatus(result.success ? "OpenCode setup completed!" : `Failed: ${result.error}`, result.success ? "success" : "error");
  await pause();
}

async function openCodeReset() {
  const result = await api.resetCliToolSettings("opencode");
  showStatus(result.success ? "OpenCode settings reset!" : `Failed: ${result.error}`, result.success ? "success" : "error");
  await pause();
}

async function showOpenCodeMenu(port, breadcrumb = []) {
  await showMenuWithBack({
    title: "💻 OpenCode CLI Settings",
    breadcrumb,
    headerContent: buildOpenCodeHeader,
    refresh: () => loadToolSettings("opencode"),
    items: [
      { label: "⚡ Quick Setup", action: async () => { await openCodeQuickSetup(port); return true; } },
      { label: "Reset to Default", action: async () => { await openCodeReset(); return true; } }
    ]
  });
}

// ─── Hermes Agent ─────────────────────────────────────────────────────────────

function buildHermesHeader({ installed, hasKitsuneRouter, settings }) {
  if (!installed) return `Status:   ${COLORS.red}✗ Hermes Agent not installed${COLORS.reset}`;

  if (!hasKitsuneRouter) {
    return [
      `Status:   ${COLORS.red}✗ Not configured${COLORS.reset}`,
      `${COLORS.dim}Run "Quick Setup" to configure${COLORS.reset}`
    ].join("\n");
  }

  const model = settings?.model || {};
  const lines = [`Status:   ${COLORS.green}✓ Configured${COLORS.reset}`];
  if (model.base_url) lines.push(`Endpoint: ${COLORS.cyan}${endpointLabel(model.base_url)}${COLORS.reset}`);
  if (model.default)  lines.push(`Model:    ${COLORS.dim}${terminalText(model.default)}${COLORS.reset}`);
  return lines.join("\n");
}

async function hermesQuickSetup(port) {
  const target = await setupTarget(port);
  if (!target) return;
  const { endpoint, apiKey } = target;

  const model = await selectModelFromList("Select Hermes Model", "", { excludeCombos: true });
  if (!model) return;

  const result = await api.applyCliToolSettings("hermes", { baseUrl: endpoint, apiKey, model });
  showStatus(result.success ? "Hermes setup completed!" : `Failed: ${result.error}`, result.success ? "success" : "error");
  await pause();
}

async function hermesReset() {
  const result = await api.resetCliToolSettings("hermes");
  showStatus(result.success ? "Hermes settings reset!" : `Failed: ${result.error}`, result.success ? "success" : "error");
  await pause();
}

async function showHermesMenu(port, breadcrumb = []) {
  await showMenuWithBack({
    title: "⚡ Hermes Agent Settings",
    breadcrumb,
    headerContent: buildHermesHeader,
    refresh: () => loadToolSettings("hermes"),
    items: [
      { label: "⚡ Quick Setup", action: async () => { await hermesQuickSetup(port); return true; } },
      { label: "Reset to Default", action: async () => { await hermesReset(); return true; } }
    ]
  });
}

// ─── Main CLI Tools Menu ──────────────────────────────────────────────────────

/**
 * Main CLI Tools menu
 * @param {number} port
 * @param {Array<string>} breadcrumb
 */
async function showCliToolsMenu(port, breadcrumb = []) {
  const { label, error } = await getEndpoint(port);
  await showMenuWithBack({
    title: "🔧 CLI Tools",
    breadcrumb,
    headerContent: `Configure CLI tools to use Kitsune Router\nEndpoint: ${error || label}`,
    items: [
      {
        label: "Claude Code",
        action: async () => { await showClaudeCodeMenu(port, [...breadcrumb, "Claude Code"]); return true; }
      },
      {
        label: "Codex CLI",
        action: async () => { await showCodexMenu(port, [...breadcrumb, "Codex CLI"]); return true; }
      },
      {
        label: "Factory Droid",
        action: async () => { await showDroidMenu(port, [...breadcrumb, "Factory Droid"]); return true; }
      },
      {
        label: "Open Claw",
        action: async () => { await showOpenClawMenu(port, [...breadcrumb, "Open Claw"]); return true; }
      },
      {
        label: "OpenCode",
        action: async () => { await showOpenCodeMenu(port, [...breadcrumb, "OpenCode"]); return true; }
      },
      {
        label: "Hermes",
        action: async () => { await showHermesMenu(port, [...breadcrumb, "Hermes"]); return true; }
      }
    ]
  });
}

module.exports = { showCliToolsMenu };
