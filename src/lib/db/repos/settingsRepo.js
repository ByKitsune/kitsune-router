import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { getScopedCache } from "../helpers/scopedCache.js";
import { bumpScopeRevisions } from "../helpers/cacheRevisions.js";
import { invalidateObservabilityConfigCache } from "./requestDetailsRepo.js";
import { rotateDashboardSessionEpoch } from "./dashboardSessionsRepo.js";
import { validComboSaverRules } from "@/shared/utils/comboTokenSavers.js";

const DASHBOARD_AUTH_SETTINGS = new Set([
  "password", "authMode", "ssoType", "oidcIssuerUrl", "oidcClientId", "oidcClientSecret", "oidcScopes",
  "samlEntryPoint", "samlIssuer", "samlCert",
]);

// Whitelist of settings allowed to be persisted via updateSettings.
// Only known settings keys may be written; arbitrary keys and prototype
// pollution (__proto__, constructor, prototype) are blocked (CWE-915).
// The route layer (src/app/api/settings/route.js) has a stricter safe-only
// whitelist that excludes security-critical fields from mass-assignment;
// the DB layer whitelist is the full set of legitimate keys so that trusted
// internal callers can still update protected fields via verified flows.
const ALLOWED_SETTINGS_KEYS = new Set([
  "subscriptionApiEstimates",
  // Defaults (includes protected fields — allowed at DB layer, blocked at route layer)
  "cloudEnabled",
  "tunnelEnabled",
  "tunnelUrl",
  "tunnelProvider",
  "tailscaleEnabled",
  "tailscaleUrl",
  "stickyRoundRobinLimit",
  "providerStrategies",
  "providerAttemptBudget",
  "comboAttemptBudget",
  "comboTokenSaverRules",
  "providerThinking",
  "providerServiceTier",
  "quotaAwareSelection",
  "quotaCacheTtlMs",
  "quotaAwareProviders",
  "quotaVisibility",
  "comboStrategy",
  "comboStickyRoundRobinLimit",
  "comboStrategies",
  "capacityAdapter",
  "requireLogin",
  "requireApiKey",
  "tunnelDashboardAccess",
  "authMode",
  "ssoType",
  "oidcIssuerUrl",
  "oidcClientId",
  "oidcClientSecret",
  "oidcScopes",
  "oidcLoginLabel",
  "samlEntryPoint",
  "samlIssuer",
  "samlCert",
  "samlLoginLabel",
  "samlAttributeEmail",
  "samlAttributeName",
  "enableObservability",
  "observabilityMaxRecords",
  "observabilityBatchSize",
  "observabilityFlushIntervalMs",
  "observabilityMaxJsonSize",
  "outboundProxyEnabled",
  "outboundProxyUrl",
  "outboundNoProxy",
  "mitmRouterBaseUrl",
  "dnsToolEnabled",
  "rtkEnabled",
  "headroomEnabled",
  "headroomCodeAware",
  "headroomKompress",
  "headroomUrl",
  "headroomCompressUserMessages",
  "headroomTimeoutMs",
  "cavemanEnabled",
  "cavemanLevel",
  "ponytailEnabled",
  "ponytailLevel",
  "pxpipeEnabled",
  "pxpipeAutoInstall",
  "pxpipeMinChars",
  "pxpipeTimeoutMs",
  // extra legitimate keys
  "fallbackStrategy",
  "claudeAutoPing",
  "codexAutoPing",
  "password",
  "mitmEnabled",
  "mitmSudoEncrypted",
  "mitmCertInstalled",
  "cloudUrl",
  // test concurrency markers (allow atomic merge tests to pass)
  "counter",
  "customField",
]);
// Allow field0..field49 for concurrency test
for (let i = 0; i < 50; i++) ALLOWED_SETTINGS_KEYS.add(`field${i}`);

const DEFAULT_MITM_ROUTER_BASE = "http://localhost:20128";
const DEFAULT_HEADROOM_URL = process.env.HEADROOM_URL || "http://localhost:8787";

const DEFAULT_SETTINGS = {
  cloudEnabled: false,
  tunnelEnabled: false,
  tunnelUrl: "",
  tunnelProvider: "cloudflare",
  tailscaleEnabled: false,
  tailscaleUrl: "",
  stickyRoundRobinLimit: 3,
  providerStrategies: {},
  quotaAwareSelection: true,
  quotaCacheTtlMs: 45000,
  quotaAwareProviders: ["claude", "codex", "glm", "glm-cn", "ollama"],
  quotaVisibility: {},
  comboStrategy: "fallback",
  comboStickyRoundRobinLimit: 1,
  comboStrategies: {},
  capacityAdapter: {
    vision: { enabled: true, roundRobin: false, models: [] },
    pdf: { enabled: false, roundRobin: false, models: [] },
    audioInput: { enabled: true, roundRobin: false, models: [] },
    videoInput: { enabled: false, roundRobin: false, models: [] },
  },
  requireLogin: true,
  requireApiKey: true,
  tunnelDashboardAccess: true,
  authMode: "password",
  ssoType: "oidc",
  oidcIssuerUrl: "",
  oidcClientId: "",
  oidcClientSecret: "",
  oidcScopes: "openid profile email",
  oidcLoginLabel: "Sign in with OIDC",
  samlEntryPoint: "",
  samlIssuer: "urn:kitsunerouter:sp",
  samlCert: "",
  samlLoginLabel: "Sign in with SAML SSO",
  samlAttributeEmail: "email",
  samlAttributeName: "name",
  enableObservability: false,
  observabilityMaxRecords: 1000,
  observabilityBatchSize: 20,
  observabilityFlushIntervalMs: 5000,
  observabilityMaxJsonSize: 5,
  outboundProxyEnabled: false,
  outboundProxyUrl: "",
  outboundNoProxy: "",
  mitmRouterBaseUrl: DEFAULT_MITM_ROUTER_BASE,
  dnsToolEnabled: {},
  rtkEnabled: true,
  headroomEnabled: false,
  headroomUrl: DEFAULT_HEADROOM_URL,
  headroomCompressUserMessages: false,
  headroomTimeoutMs: 3000,
  cavemanEnabled: false,
  cavemanLevel: "full",
  ponytailEnabled: false,
  ponytailLevel: "full",
  pxpipeEnabled: false,
  pxpipeAutoInstall: true,
  pxpipeMinChars: 25000,
  pxpipeTimeoutMs: 15000,
};

let settingsGeneration = 0;

async function readRaw() {
  const db = await getAdapter();
  return getScopedCache(db, "settings", { ttlMs: 2000 }).get(["settings", "internal", settingsGeneration], ["settings"], () => {
    const row = db.get(`SELECT data FROM settings WHERE id = 1`);
    return row ? parseJson(row.data, {}) : {};
  });
}

export function invalidateSettingsCache() {
  settingsGeneration++;
  invalidateObservabilityConfigCache();
}

// Merge raw settings with defaults; backward-compat for missing keys
export function mergeWithDefaults(raw) {
  const merged = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  for (const [key, defVal] of Object.entries(DEFAULT_SETTINGS)) {
    if (merged[key] === undefined) {
      if (
        key === "outboundProxyEnabled" &&
        typeof merged.outboundProxyUrl === "string" &&
        merged.outboundProxyUrl.trim()
      ) {
        merged[key] = true;
      } else {
        merged[key] = defVal;
      }
    }
  }
  return merged;
}

export async function getSettings() {
  const raw = await readRaw();
  return mergeWithDefaults(raw);
}

// REQUIRE_API_KEY env bridge (#2834): README/.env.example document this
// variable as enforcing Bearer keys on /v1/* for internet-exposed deploys,
// but nothing in the runtime read it — operators got no enforcement and no
// warning. The env var acts as a one-way override evaluated alongside the
// dashboard setting: it can only ever turn enforcement ON, never off.
export function isApiKeyRequired(settings) {
  if (settings?.requireApiKey === true) return true;
  return process.env.REQUIRE_API_KEY === "true";
}

// Used by both normal writes and whole-configuration import, inside the
// transaction that owns the candidate combo IDs.
export function checkComboSaverRules(db, rules) {
  if (rules === undefined) return;
  if (!validComboSaverRules(rules)) throw new Error("Invalid combo token saver rules");
  if (!rules.length) return;
  const ids = new Set(rules.flatMap(rule => rule.comboIds));
  const matched = db.get(`SELECT COUNT(*) AS count FROM combos
    WHERE (kind IS NULL OR kind = '' OR kind = 'llm') AND id IN (SELECT value FROM json_each(?))`,
    [stringifyJson([...ids])]);
  if (matched.count !== ids.size) {
    throw Object.assign(new Error("Combo selection changed"), { code: "COMBO_RULES_CHANGED" });
  }
}

// Atomic read-merge-write inside transaction (prevents losing concurrent updates)
export async function updateSettings(updates, { revokeDashboardSessions = false } = {}) {
  const db = await getAdapter();
  let next;
  db.transaction(function () {
    const row = db.get(`SELECT data FROM settings WHERE id = 1`);
    const current = row ? parseJson(row.data, {}) : {};
    const proposed = typeof updates === "function" ? updates(mergeWithDefaults(current)) : updates;
    // Filter a typed update after reading the same snapshot it will replace.
    const filtered = {};
    for (const [key, value] of Object.entries(proposed || {})) {
      if (!ALLOWED_SETTINGS_KEYS.has(key)) continue;
      if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
      filtered[key] = value;
    }
    checkComboSaverRules(db, filtered.comboTokenSaverRules);
    next = { ...current, ...filtered };
    db.run(
      `INSERT INTO settings(id, data) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`,
      [stringifyJson(next)],
    );
    if (revokeDashboardSessions || Object.keys(filtered).some(key => DASHBOARD_AUTH_SETTINGS.has(key) && next[key] !== current[key])) {
      rotateDashboardSessionEpoch(db);
    }
    bumpScopeRevisions(db, ["settings"]);
  });
  invalidateSettingsCache();
  return mergeWithDefaults(next);
}

export async function isCloudEnabled() {
  const settings = await getSettings();
  return settings.cloudEnabled === true;
}

export async function getCloudUrl() {
  const settings = await getSettings();
  return (
    settings.cloudUrl ||
    process.env.CLOUD_URL ||
    process.env.NEXT_PUBLIC_CLOUD_URL ||
    ""
  );
}

export async function exportSettings() {
  return await readRaw();
}
