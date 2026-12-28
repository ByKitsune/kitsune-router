const { networkInterfaces } = require("node:os");
const { isIPv4 } = require("node:net");
const { resolveDataDirectory } = require("../../../hooks/dataDirectory");
const { createInstallationIdentity } = require("../../../hooks/installationIdentity");

// Default configuration
const DEFAULT_CONFIG = {
  host: "localhost",
  port: 20128,
  protocol: "http:",
};

const CLI_TOKEN_HEADER = "x-kitsune-router-cli-token";
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const DEVICE_ERRORS = new Set([
  "authorization_pending", "slow_down", "access_denied", "expired_token", "invalid_grant",
  "invalid_client", "invalid_request", "authorization_failed",
]);
let config = { ...DEFAULT_CONFIG };
let identity;

/**
 * Configure API client
 * @param {Object} options - Configuration options
 * @param {string} options.host - API host
 * @param {number} options.port - API port
 * @param {string} options.protocol - Protocol (http: or https:)
 */
function configure(options = {}) {
  config = { ...config, ...options };
}

// The launcher passes the address it actually bound, not the --host name.
// Do not look up arbitrary DNS names or send installation credentials off-host.
function getLocalOrigin(port = config.port) {
  const { protocol } = config;
  if (port !== config.port) return null;
  const host = config.host === "localhost" ? "127.0.0.1" : config.host;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !["http:", "https:"].includes(protocol)) return null;
  if (typeof host !== "string") return null;
  const ipv4 = host.startsWith("::ffff:") ? host.slice(7) : host;
  if (host !== "::1" && !(ipv4.startsWith("127.") && isIPv4(ipv4)) &&
      !Object.values(networkInterfaces()).some(entries => entries?.some(entry => entry.address === host))) return null;
  return `${protocol}//${host.includes(":") ? `[${host}]` : host}:${port}`;
}

// IDs are single path segments, not routes or query strings.
function route([before, after], id) {
  if (typeof id !== "string" || !id || id === "." || id === ".." || /[/\\?#%\p{Cc}\p{Cs}]/u.test(id)) return null;
  return before + encodeURIComponent(id) + after;
}

function failure(error, statusCode) {
  return statusCode === undefined ? { success: false, error } : { success: false, error, statusCode };
}

// Never put an exception, response text, Location or arbitrary server error
// into the terminal. Even a JSON parser exception can include credential bytes.
function httpFailure(status) {
  if (status >= 300 && status < 400) return failure(`HTTP ${status}: Unexpected redirect. Check the server address.`, status);
  if (status === 401) return failure("HTTP 401: Authentication failed. Check the local installation.", status);
  if (status === 403) return failure("HTTP 403: Access denied.", status);
  if (status === 409) return failure("HTTP 409: Conflict. Reload and check your changes.", status);
  return failure(`HTTP ${status}`, status);
}

function isJsonType(type) {
  if (type === null) return true; // Older installations may omit the media type.
  const [mime, ...params] = type.split(";");
  if (!/^application\/(?:[\w!#$&^.+-]+\+)?json$/i.test(mime.trim()) || type.includes(",")) return false;
  return params.every(param => !/^\s*charset\b/i.test(param) || /^\s*charset\s*=\s*(?:"utf-?8"|utf-?8)\s*$/i.test(param));
}

async function readResult(response, validate) {
  const { status, headers } = response;
  if (!response.ok) return httpFailure(status);
  if (status === 206) return failure("Network error: partial response", status);
  if (status === 204 || status === 205) {
    return validate ? failure("Missing response data", status) : { success: true, data: {}, statusCode: status };
  }

  const type = headers.get("content-type");
  const encoding = headers.get("content-encoding");
  if (!isJsonType(type) || (encoding && encoding.toLowerCase() !== "identity")) {
    return failure("Expected a JSON response from the local API", status);
  }
  const length = headers.get("content-length");
  const tooLarge = () => failure("API response exceeds the size limit", status);
  if (Number(length) > MAX_RESPONSE_BYTES) return tooLarge();

  let bytes = 0;
  let text = "";
  if (response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (!done) {
          bytes += value.byteLength;
          if (bytes > MAX_RESPONSE_BYTES) return tooLarge();
        }
        try {
          text += decoder.decode(value, { stream: !done });
        } catch {
          return failure("Failed to parse response: invalid UTF-8", status);
        }
        if (done) break;
      }
    } finally {
      reader.releaseLock();
    }
  }
  if (length !== null && bytes !== Number(length)) return failure("Network error: incomplete response", status);
  if (!bytes) return failure("Empty API response", status);

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return failure("Failed to parse response: invalid JSON", status);
  }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length === 0) {
    return failure("Invalid API response", status);
  }
  if (data.error || data.success === false || data.valid === false) {
    if (DEVICE_ERRORS.has(data.error)) {
      const result = failure(data.error, status);
      if (data.error === "authorization_pending" || data.error === "slow_down") result.pending = true;
      return result;
    }
    return failure(data.inconclusive ? "Verification inconclusive" : "The API rejected the request", status);
  }
  if (validate && !validate(data)) return failure("Invalid API response", status);
  return { success: true, data, statusCode: status };
}

async function makeRequest(method, path, body = null, { signal, validate, timeoutMs = REQUEST_TIMEOUT_MS, comboRevision } = {}) {
  if (signal?.aborted) return failure("Request cancelled");
  if (!path) return failure("Invalid API identifier");
  const origin = getLocalOrigin();
  if (!origin) return failure("Local CLI authentication requires a local server address.");
  let cliToken;
  try {
    identity ??= createInstallationIdentity(resolveDataDirectory());
    cliToken = identity.getCliToken();
  } catch {
    return failure("Could not initialize local CLI authentication. Check the installation data directory.");
  }

  let payload;
  try {
    if (body !== null) payload = JSON.stringify(body);
  } catch {
    return failure("Could not encode the request");
  }
  // Cover connection, headers and the entire stream, including trickles
  // that never go idle. Never replay a mutation after an ambiguous close.
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const deadline = setTimeout(cancel, timeoutMs);
  signal?.addEventListener("abort", cancel, { once: true });
  let response;
  try {
    response = await fetch(origin + path, {
      method, body: payload, signal: controller.signal, redirect: "manual",
      proxy: false, decompress: false, verbose: false, keepalive: method === "GET",
      headers: {
        "Content-Type": "application/json", Accept: "application/json",
        "Accept-Encoding": "identity", [CLI_TOKEN_HEADER]: cliToken,
        ...(comboRevision != null && { "x-kitsune-router-combo-updated-at": encodeURIComponent(comboRevision) }),
      },
    });
    const result = await readResult(response, validate);
    controller.signal.throwIfAborted();
    // This also closes a rejected stream that has not reached EOF.
    if (!result.success) controller.abort();
    return result;
  } catch {
    if (signal?.aborted) return failure("Request cancelled");
    if (controller.signal.aborted) return failure("Request timeout");
    return failure("Network error: could not read a complete response", response?.status);
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener("abort", cancel);
  }
}

function list(field) {
  return data => Array.isArray(data[field]) && data[field].every(item => item && typeof item === "object" && !Array.isArray(item));
}

function validLoginLink(value) {
  if (typeof value !== "string" || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password;
}

// ============================================================================
// PROVIDERS API
// ============================================================================

/**
 * Get all providers
 * @returns {Promise<Object>} { success, data: { connections } }
 */
async function getProviders({ signal, timeoutMs } = {}) {
  return makeRequest("GET", "/api/providers", null, { signal, timeoutMs, validate: list("connections") });
}

/**
 * Get provider by ID
 * @param {string} id - Provider ID
 * @returns {Promise<Object>} { success, data: { connection } }
 */
async function getProviderById(id) {
  return makeRequest("GET", route`/api/providers/${id}`);
}

/**
 * Test provider connection
 * @param {string} id - Provider ID
 * @returns {Promise<Object>} { success, data: { valid, error } }
 */
async function testProvider(id) {
  return makeRequest("POST", route`/api/providers/${id}/test`, null, { validate: data => data.valid === true });
}

/**
 * Delete provider
 * @param {string} id - Provider ID
 * @returns {Promise<Object>} { success, data: { message } }
 */
async function deleteProvider(id) {
  return makeRequest("DELETE", route`/api/providers/${id}`);
}

/**
 * Get provider models
 * @param {string} id - Provider ID
 * @returns {Promise<Object>} { success, data: { provider, connectionId, models } }
 */
async function getProviderModels(id) {
  return makeRequest("GET", route`/api/providers/${id}/models`);
}

// ============================================================================
// OAUTH API
// ============================================================================

/**
 * Get OAuth authorization URL
 * @param {string} provider - Provider ID
 * @returns {Promise<Object>} { success, data: { authUrl, codeVerifier, state, redirectUri } }
 */
async function getOAuthAuthUrl(provider) {
  // Codex requires fixed port 1455 and path /auth/callback
  const redirectUri = provider === "codex"
    ? "http://localhost:1455/auth/callback"
    : `http://localhost:${config.port}/callback`;
  const path = route`/api/oauth/${provider}/authorize`;
  return makeRequest("GET", path && `${path}?redirect_uri=${encodeURIComponent(redirectUri)}`, null, {
    validate: data => data.redirectUri === redirectUri && validLoginLink(data.authUrl),
  });
}

/**
 * Exchange OAuth authorization code for token
 * @param {string} provider - Provider ID
 * @param {Object} data - { code, redirectUri, codeVerifier, state }
 * @returns {Promise<Object>} { success, data }
 */
async function exchangeOAuthCode(provider, data) {
  return makeRequest("POST", route`/api/oauth/${provider}/exchange`, data, { validate: result => result.success === true });
}

/**
 * Get OAuth device code
 * @param {string} provider - Provider ID
 * @returns {Promise<Object>} { success, data: { device_code, user_code, verification_uri, verification_uri_complete, codeVerifier, extraData } }
 */
async function getOAuthDeviceCode(provider) {
  return makeRequest("GET", route`/api/oauth/${provider}/device-code`, null, {
    validate: data => typeof data.device_code === "string" && !!data.device_code &&
      validLoginLink(data.verification_uri_complete || data.verification_uri) &&
      (data.user_code == null || (typeof data.user_code === "string" && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(data.user_code))),
  });
}

/**
 * Poll OAuth token using device code
 * @param {string} provider - Provider ID
 * @param {Object} data - { deviceCode, codeVerifier, extraData }
 * @returns {Promise<Object>} { success, data: { pending } }
 */
async function pollOAuthToken(provider, data) {
  return makeRequest("POST", route`/api/oauth/${provider}/poll`, data, { validate: result => result.success === true });
}

/**
 * Create API key provider connection
 * @param {Object} data - { provider, name, apiKey }
 * @returns {Promise<Object>} { success, data }
 */
async function createApiKeyProvider(data) {
  return makeRequest("POST", "/api/providers", data);
}

/**
 * Update provider connection
 * @param {string} id - Connection ID
 * @param {Object} data - { name, priority, defaultModel, isActive }
 * @returns {Promise<Object>} { success, data: { connection } }
 */
async function updateConnection(id, data) {
  return makeRequest("PUT", route`/api/providers/${id}`, data);
}

// ============================================================================
// API KEYS API
// ============================================================================

/**
 * Get all API keys
 * @returns {Promise<Object>} { success, data: { keys } }
 */
async function getApiKeys() {
  return makeRequest("GET", "/api/keys", null, { validate: list("keys") });
}

/**
 * Create new API key
 * @param {string} name - Key name
 * @returns {Promise<Object>} { success, data: { key, name, id, machineId } }
 */
async function createApiKey(name) {
  return makeRequest("POST", "/api/keys", { name }, { validate: data => typeof data.key === "string" && !!data.key });
}

/**
 * Delete API key
 * @param {string} id - Key ID
 * @returns {Promise<Object>} { success, data: { success } }
 */
async function deleteApiKey(id) {
  return makeRequest("DELETE", route`/api/keys/${id}`);
}

// ============================================================================
// COMBOS API
// ============================================================================

/**
 * Get all combos
 * @returns {Promise<Object>} { success, data: { combos } }
 */
async function getCombos() {
  return makeRequest("GET", "/api/combos", null, { validate: list("combos") });
}

/**
 * Get combo by ID
 * @param {string} id - Combo ID
 * @returns {Promise<Object>} { success, data: combo }
 */
async function getComboById(id) {
  return makeRequest("GET", route`/api/combos/${id}`);
}

/**
 * Create new combo
 * @param {Object} data - Combo data { name, models }
 * @returns {Promise<Object>} { success, data: combo }
 */
async function createCombo(data) {
  return makeRequest("POST", "/api/combos", data);
}

/**
 * Update combo
 * @param {string} id - Combo ID
 * @param {Object} data - Update data { name?, models? }
 * @returns {Promise<Object>} { success, data: combo }
 */
async function updateCombo(id, data, updatedAt) {
  return makeRequest("PUT", route`/api/combos/${id}`, data, { comboRevision: updatedAt, validate: result => String(result.id) === id });
}

/**
 * Delete combo
 * @param {string} id - Combo ID
 * @returns {Promise<Object>} { success, data: { success } }
 */
async function deleteCombo(id, updatedAt) {
  return makeRequest("DELETE", route`/api/combos/${id}`, null, { comboRevision: updatedAt, validate: data => data.success === true });
}

// ============================================================================
// CLI TOOLS API
// ============================================================================

/**
 * Get CLI tool settings
 * @param {string} tool - Tool name: claude | codex | droid | openclaw
 * @returns {Promise<Object>} { success, data: { installed, hasKitsuneRouter, ... } }
 */
async function getCliToolSettings(tool) {
  return makeRequest("GET", route`/api/cli-tools/${tool}-settings`, null, { validate: data => typeof data.installed === "boolean" });
}

/**
 * Apply CLI tool settings (POST)
 * @param {string} tool - Tool name: claude | codex | droid | openclaw
 * @param {Object} body - Payload depends on tool
 * @returns {Promise<Object>} { success, data }
 */
async function applyCliToolSettings(tool, body) {
  return makeRequest("POST", route`/api/cli-tools/${tool}-settings`, body);
}

/**
 * Reset CLI tool settings (DELETE)
 * @param {string} tool - Tool name: claude | codex | droid | openclaw
 * @returns {Promise<Object>} { success, data }
 */
async function resetCliToolSettings(tool) {
  return makeRequest("DELETE", route`/api/cli-tools/${tool}-settings`);
}

// ============================================================================
// SETTINGS API
// ============================================================================

/**
 * Get settings
 * @returns {Promise<Object>} { success, data: settings }
 */
async function getSettings() {
  return makeRequest("GET", "/api/settings", null, {
    validate: data => typeof data.rtkEnabled === "boolean" && typeof data.headroomEnabled === "boolean",
  });
}

/**
 * Update settings
 * @param {Object} data - Settings data
 * @returns {Promise<Object>} { success, data: settings }
 */
async function updateSettings(data) {
  return makeRequest("PATCH", "/api/settings", data);
}

/**
 * Restore the installation's initial password (clears stored hash server-side)
 * @returns {Promise<Object>} { success }
 */
async function resetPassword() {
  return makeRequest("POST", "/api/auth/reset-password", null, { validate: data => data.success === true });
}

// ============================================================================
// MODELS API
// ============================================================================

/**
 * Get all models (internal API)
 * @returns {Promise<Object>} { success, data: { models } }
 */
async function getModels() {
  return makeRequest("GET", "/api/models", null, { validate: list("models") });
}

/**
 * Get available models from active providers + combos (OpenAI compatible)
 * @returns {Promise<Object>} { success, data: { object, data: [...models] } }
 */
async function getAvailableModels() {
  return makeRequest("GET", "/v1/models", null, { validate: list("data") });
}

// ============================================================================
// PROVIDER NODES API (custom providers)
// ============================================================================

async function getProviderNodes() {
  return makeRequest("GET", "/api/provider-nodes", null, { validate: list("nodes") });
}

async function createProviderNode(data) {
  return makeRequest("POST", "/api/provider-nodes", data);
}

async function updateProviderNode(id, data) {
  return makeRequest("PATCH", route`/api/provider-nodes/${id}`, data, { validate: result => result.node?.id === id });
}

async function deleteProviderNode(id, updatedAt) {
  const path = route`/api/provider-nodes/${id}`;
  if (!path || updatedAt != null && (typeof updatedAt !== "string" || !updatedAt.trim() || /[\p{Cc}\p{Cs}]/u.test(updatedAt))) {
    return failure("Invalid provider node or version");
  }
  const target = updatedAt ? path + "?updatedAt=" + encodeURIComponent(updatedAt) : path;
  return makeRequest("DELETE", target, null, { validate: data => data.success === true });
}

async function validateProviderNode(data) {
  return makeRequest("POST", "/api/provider-nodes/validate", data);
}

// ============================================================================
// TUNNEL API
// ============================================================================

/**
 * Get tunnel status
 * @returns {Promise<Object>} { success, data: { tunnel, tailscale, download } }
 */
async function getTunnelStatus() {
  return makeRequest("GET", "/api/tunnel/status", null, { validate: data => typeof data.tunnel?.enabled === "boolean" });
}

/**
 * Enable tunnel
 * @returns {Promise<Object>} { success, data: { tunnelUrl, shortId } }
 */
async function enableTunnel() {
  // The server can perform a one-minute health check plus DNS warm-up.
  return makeRequest("POST", "/api/tunnel/enable", null, { timeoutMs: 90_000, validate: data => data.success === true });
}

/**
 * Disable tunnel
 * @returns {Promise<Object>} { success, data: { success } }
 */
async function disableTunnel() {
  return makeRequest("POST", "/api/tunnel/disable");
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  configure,
  getLocalOrigin,
  
  // Providers
  getProviders,
  getProviderById,
  testProvider,
  deleteProvider,
  getProviderModels,
  
  // Connection aliases
  testConnection: testProvider,
  deleteConnection: deleteProvider,
  updateConnection,
  
  // OAuth
  getOAuthAuthUrl,
  exchangeOAuthCode,
  getOAuthDeviceCode,
  pollOAuthToken,
  createApiKeyProvider,
  
  // API Keys
  getApiKeys,
  createApiKey,
  deleteApiKey,
  
  // Combos
  getCombos,
  getComboById,
  createCombo,
  updateCombo,
  deleteCombo,
  
  // CLI Tools
  getCliToolSettings,
  applyCliToolSettings,
  resetCliToolSettings,

  // Settings
  getSettings,
  updateSettings,
  resetPassword,
  
  // Tunnel
  getTunnelStatus,
  enableTunnel,
  disableTunnel,
  
  // Models
  getModels,
  getAvailableModels,

  // Provider Nodes (custom providers)
  getProviderNodes,
  createProviderNode,
  updateProviderNode,
  deleteProviderNode,
  validateProviderNode,
};
