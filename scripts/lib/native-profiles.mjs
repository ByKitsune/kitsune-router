// The native launcher creates a new private DATA_DIR for each run. Never open
// the dashboard's singleton adapter or import existing data from this module.
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import registry from "../../open-sse/providers/registry/index.js";
import { normalizeProviderNodeBaseUrl } from "../../open-sse/utils/providerNodeUrl.js";
import { createBunSqliteAdapter } from "../../src/lib/db/adapters/bunSqliteAdapter.js";
import { MIGRATIONS, latestVersion } from "../../src/lib/db/migrations/index.js";
import { SCHEMA_VERSION } from "../../src/lib/db/schema.js";
import { getAppVersion } from "../../src/lib/db/version.js";
import { installNativeProfiles, nativeProfilesOnly } from "../../open-sse/services/nativeProfileGuard.js";

const catalog = new Map();
for (const entry of registry) {
  for (const name of [entry.id, entry.alias, ...(entry.aliases || [])]) {
    if (name) catalog.set(name, entry);
  }
}
const fixedFormats = new Map([
  ["openai", ["openai-compatible", "chat", "/chat/completions"]],
  ["openai-responses", ["openai-compatible", "responses", "/responses"]],
  ["claude", ["anthropic-compatible", null, "/messages"]],
  ["embedding", ["custom-embedding", null, "/embeddings"]],
]);

let visibleModels = [];
export function profileModels() {
  return visibleModels.slice();
}

class ProfileError extends Error {}
function requireValid(value, message = "Invalid or unsupported profile configuration") {
  if (!value) throw new ProfileError(message);
}
function record(value, fields) {
  requireValid(value && typeof value === "object" && !Array.isArray(value));
  if (fields) requireValid(Object.keys(value).every(key => fields.includes(key)),
    "Unexpected profile option. Use key_env for upstream credentials and gateway_key_env for the gateway.");
  return value;
}
function name(value) {
  requireValid(typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,256}$/.test(value) &&
    !Object.hasOwn(Object.prototype, value) && value !== "prototype", "Invalid or reserved profile identifier");
  return value;
}
function model(value) {
  requireValid(typeof value === "string" && value.trim() === value && value.length && value.length <= 1024 &&
    !/[\p{Cc}?#\\]/u.test(value) && !value.split("/").some(part => !part || part === "." || part === ".."),
  "Invalid model identifier");
  return value;
}
function secret(variable) {
  requireValid(typeof variable === "string" && /^[a-zA-Z0-9_]+$/.test(variable), "Invalid credential variable name");
  const value = process.env[variable];
  requireValid(typeof value === "string" && value.trim() === value && /^[ -~]+$/.test(value),
    "A required profile credential is missing or invalid");
  return value;
}

function endpoint(raw, suffix) {
  requireValid(typeof raw === "string" && /^https?:\/\//i.test(raw) && !/[{}?#\\\s]/.test(raw), "Invalid profile URL");
  const url = new URL(raw);
  const host = url.hostname.replace(/\.+$/, "");
  const local = host === "localhost" || host === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(host);
  requireValid(url.protocol === "https:" || local, "Use HTTPS or a loopback HTTP endpoint");
  requireValid(!url.username && !url.password && !raw.split("/")[2].includes("@"), "URL credentials are forbidden");
  requireValid(host !== "aicode.googleapis.com" && !/(^|-)cloudcode-pa(\.sandbox)?\.googleapis\.com$/.test(host),
    "Google Code Assist requires the separate OAuth adapter");
  const base = normalizeProviderNodeBaseUrl(url.href, suffix);
  requireValid(base && base + suffix === url.href && !base.endsWith(suffix), "Fixed URL must match its configured API path");
  return base;
}

const fallback = ["auto", "fill-first", "round-robin", "least-loaded", "session-sticky"];
const combo = ["fallback", "round-robin", "fusion"];
function strategy(input, choices) {
  requireValid(choices.includes(input), "Unsupported routing strategy");
  return input;
}
function sticky(input) {
  requireValid(Number.isSafeInteger(input) && input >= 1, "Invalid sticky routing limit");
  return input;
}
function routingSettings(input, prefixes, combos) {
  record(input, ["fallbackStrategy", "comboStrategy", "stickyRoundRobinLimit", "comboStickyRoundRobinLimit",
    "providerStrategies", "comboStrategies", "quotaAwareSelection"]);
  // Quota probes and background services are deliberately disabled for JSON profiles.
  requireValid(input.quotaAwareSelection === undefined || input.quotaAwareSelection === false);
  const settings = { requireApiKey: false, requireLogin: true, cloudEnabled: false, tunnelEnabled: false,
    quotaAwareSelection: false, enableObservability: false, providerStrategies: {}, comboStrategies: {} };
  if (input.fallbackStrategy !== undefined) settings.fallbackStrategy = strategy(input.fallbackStrategy, fallback);
  if (input.comboStrategy !== undefined) settings.comboStrategy = strategy(input.comboStrategy, combo);
  for (const key of ["stickyRoundRobinLimit", "comboStickyRoundRobinLimit"]) {
    if (input[key] !== undefined) settings[key] = sticky(input[key]);
  }
  for (const key of ["providerStrategies", "comboStrategies"]) {
    if (input[key] === undefined) continue;
    for (const [alias, value] of Object.entries(record(input[key]))) {
      const isCombo = key === "comboStrategies";
      const id = isCombo ? name(alias) : prefixes.get(name(alias));
      requireValid(isCombo ? combos.has(id) : id);
      record(value, ["fallbackStrategy", "stickyRoundRobinLimit"]);
      const rule = {};
      if (value.fallbackStrategy !== undefined) rule.fallbackStrategy = strategy(value.fallbackStrategy, isCombo ? combo : fallback);
      if (value.stickyRoundRobinLimit !== undefined) rule.stickyRoundRobinLimit = sticky(value.stickyRoundRobinLimit);
      settings[key][id] = rule;
    }
  }
  return settings;
}

function parseProfiles(config) {
  record(config, ["gateway_key_env", "connections", "aliases", "combos", "settings"]);
  const gatewayKey = secret(config.gateway_key_env === undefined ? "KITSUNE_GATEWAY_KEY" : config.gateway_key_env);
  requireValid(gatewayKey.length >= 16 && !gatewayKey.includes(" "), "Gateway key must be at least 16 non-space bytes");
  requireValid(Array.isArray(config.connections) && config.connections.length > 0, "Expected configured connections");
  const accounts = [], ids = new Set(), nodes = new Map(), prefixes = new Map(), visible = new Set();
  for (const row of config.connections) {
    record(row, ["id", "provider", "prefix", "url", "format", "key_env", "models", "priority", "isActive", "active"]);
    const id = name(row.id);
    requireValid(id !== "noauth" && !id.startsWith("noauth:") && !ids.has(id), "Duplicate or reserved connection id");
    ids.add(id);
    const entry = catalog.get(name(row.provider));
    const from = entry?.id || row.provider;
    requireValid(!["gemini-cli", "antigravity"].includes(from), "Google Code Assist requires the separate OAuth adapter");
    const prefix = row.prefix === undefined ? from : name(row.prefix);
    requireValid(!catalog.has(prefix) || catalog.get(prefix).id === from, "Reserved profile prefix");
    const key = row.key_env === undefined ? undefined : secret(row.key_env);
    requireValid(key !== gatewayKey, "Gateway and upstream keys must be different");
    const models = row.models === undefined ? [] : row.models;
    requireValid(Array.isArray(models) && models.every(model), "Expected model IDs");
    const priority = row.priority === undefined ? accounts.length + 1 : row.priority;
    requireValid(Number.isSafeInteger(priority) && priority >= 0);
    for (const prop of ["isActive", "active"]) requireValid(row[prop] === undefined || typeof row[prop] === "boolean");
    const active = row.isActive !== false && row.active !== false;
    let provider = from, service, nodeData = {};
    if (row.url !== undefined || row.format !== undefined) {
      const format = fixedFormats.get(row.format);
      requireValid(format, "Unsupported fixed endpoint format");
      const [type, apiType, suffix] = format;
      const nodePrefix = type + "-" + (apiType ? apiType + "-" : "");
      provider = from.startsWith(nodePrefix) ? from : nodePrefix + from;
      service = type === "custom-embedding" ? "embedding" : "llm";
      nodeData = { prefix, baseUrl: endpoint(row.url, suffix), ...(apiType && { apiType }) };
      const previous = nodes.get(provider);
      requireValid(!previous || (previous.data.prefix === prefix && previous.data.baseUrl === nodeData.baseUrl),
        "Conflicting fixed endpoints require distinct provider names");
      nodes.set(provider, { type, data: nodeData });
    } else {
      requireValid(entry && !entry.noAuth && (entry.category === "apikey" || entry.authType === "apikey"),
        "Expected an API key provider or explicit compatible URL and format");
      requireValid(key || from === "ollama-local", "Provider requires key_env");
    }
    for (const alias of [from, provider, prefix, entry?.alias, ...(entry?.aliases || [])]) {
      if (!alias) continue;
      requireValid(!prefixes.has(alias) || prefixes.get(alias) === provider, "Conflicting profile prefix");
      prefixes.set(alias, provider);
    }
    if (active) {
      const list = models.length ? models : (entry?.models || []).map(item => typeof item === "string" ? item : item.id);
      for (const item of list) if (item) visible.add(prefix + "/" + item);
    }
    const data = { apiKey: key, testStatus: "active", providerSpecificData: { ...nodeData, enabledModels: models } };
    accounts.push({ id, provider, service, models, active, priority, data });
  }
  const aliases = new Map(), combos = new Map();
  if (config.aliases !== undefined) for (const [id, route] of Object.entries(record(config.aliases))) aliases.set(name(id), route);
  if (config.combos !== undefined) {
    requireValid(Array.isArray(config.combos));
    for (const item of config.combos) {
      record(item, ["name", "models"]);
      const id = name(item.name);
      requireValid(!aliases.has(id) && !combos.has(id) && Array.isArray(item.models) && item.models.length && item.models.length <= 512);
      combos.set(id, item.models);
    }
  }
  // Resolve aliases to canonical provider IDs. Alias lookup in the JS router
  // does not perform a second node-prefix lookup.
  function route(value, path = new Set()) {
    requireValid(path.size < 24, "Excessive profile nesting");
    if (typeof value !== "string") {
      record(value, ["provider", "model"]);
      value = name(value.provider) + "/" + model(value.model);
    }
    const index = model(value).indexOf("/");
    if (index < 0) {
      requireValid(aliases.has(value) && !path.has(value), "Invalid or recursive alias");
      return route(aliases.get(value), path.add(value));
    }
    const provider = prefixes.get(value.slice(0, index));
    const target = value.slice(index + 1);
    requireValid(provider && accounts.some(a => a.active && a.provider === provider && (!a.models.length || a.models.includes(target))),
      "Route references an unavailable profile or model");
    return provider + "/" + target;
  }
  for (const [id, value] of aliases) aliases.set(id, route(value));
  const done = new Set();
  function validateCombo(id, stack = new Set()) {
    requireValid(stack.size < 24 && !stack.has(id), "Recursive or excessively nested combo");
    if (done.has(id)) return;
    stack.add(id);
    combos.set(id, combos.get(id).map(item => {
      if (combos.has(item)) validateCombo(item, stack);
      else if (!aliases.has(item)) return route(item);
      return item;
    }));
    stack.delete(id);
    done.add(id);
  }
  for (const id of combos.keys()) validateCombo(id);
  const settings = routingSettings(config.settings === undefined ? {} : config.settings, prefixes, combos);
  return { gatewayKey, accounts, nodes, prefixes, aliases, combos, settings, models: [...visible, ...aliases.keys(), ...combos.keys()] };
}

async function seed({ accounts, nodes, aliases, combos, settings }) {
  const dir = process.env.DATA_DIR;
  requireValid(dir && isAbsolute(dir) && !nativeProfilesOnly(), "Native profiles require a fresh isolated data directory");
  const info = lstatSync(dir);
  requireValid(info.isDirectory() && !readdirSync(dir).length &&
    (process.platform === "win32" || (info.uid === process.getuid() && !(info.mode & 0o077))),
  "Native profiles require an empty, owner-only data directory");
  const folder = join(dir, "db");
  mkdirSync(folder, { mode: 0o700 });
  const file = join(folder, "data.sqlite");
  closeSync(openSync(file, "wx", 0o600));
  const db = await createBunSqliteAdapter(file);
  const now = new Date().toISOString();
  try {
    db.transaction(() => {
      for (const migration of MIGRATIONS) migration.up(db);
      for (const [key, value] of Object.entries({
        backupSchemaVersion: SCHEMA_VERSION, schemaVersion: latestVersion(), appVersion: getAppVersion(),
      })) db.run("INSERT INTO _meta(key,value) VALUES(?,?)", [key, String(value)]);
      db.run("INSERT INTO settings VALUES(1,?)", [JSON.stringify(settings)]);
      for (const { id, provider, priority, active, data } of accounts) {
        db.run("INSERT INTO providerConnections(id,provider,authType,name,priority,isActive,data,createdAt,updatedAt) VALUES(?,?,'apikey',?,?,?,?,?,?)",
          [id, provider, id, priority, Number(active), JSON.stringify(data), now, now]);
      }
      for (const [id, { type, data }] of nodes) {
        db.run("INSERT INTO providerNodes VALUES(?,?,?,?,?,?)", [id, type, data.prefix, JSON.stringify(data), now, now]);
      }
      for (const [id, route] of aliases) db.run("INSERT INTO kv VALUES('modelAliases',?,?)", [id, JSON.stringify(route)]);
      for (const [id, models] of combos) db.run("INSERT INTO combos VALUES(?,?,NULL,?,?,?)", [id, id, JSON.stringify(models), now, now]);
    });
  } finally {
    db.close();
  }
}

export async function loadProfiles(profilePath) {
  try {
    const info = lstatSync(profilePath);
    requireValid(info.isFile() && info.size > 0 && info.size <= 4 * 1024 * 1024, "Expected a regular profile file up to 4 MiB");
    const data = parseProfiles(JSON.parse(readFileSync(profilePath, "utf8")));
    await seed(data);
    installNativeProfiles(data.accounts.filter(row => row.active), data.prefixes);
    visibleModels = data.models;
    return { gatewayKey: data.gatewayKey };
  } catch (error) {
    if (error instanceof ProfileError) throw error;
    throw new ProfileError("Could not read or initialize native profiles. Check JSON, paths and permissions.");
  }
}
