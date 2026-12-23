import { supportsQuotaCaps } from "@/shared/utils/quotaCaps.js";
import { nativeProfilesOnly, nativeProfileAllows } from "open-sse/services/nativeProfileGuard.js";
import { leastBusyAccounts } from "./accountLoad.js";
import { getProviderConnections, getProviderConnectionById, validateApiKey, updateProviderConnection, getSettings, getProxyPools } from "@/lib/localDb";
import { createHash } from "node:crypto";
import { getDbImportGeneration } from "@/lib/db/helpers/importGeneration.js";
import { getAdapter } from "@/lib/db/driver.js";
import { readScopeRevision } from "@/lib/db/helpers/scopedCache.js";
import { resolveConnectionProxyConfig, pickProxyPoolId } from "@/lib/network/connectionProxy";
import { formatRetryAfter, checkFallbackError, classifyAvailabilityError, isRequestValidationError, createModelLockReader, getModelLockIdentity, buildModelLockUpdate, needsOperatorReauth, isAccountStateDenial, isGoogleMonthlyAllowanceDenial } from "open-sse/services/accountFallback.js";
import { MAX_RATE_LIMIT_COOLDOWN_MS, TRANSIENT_COOLDOWN_MS, GOOGLE_MONTHLY_ALLOWANCE_COOLDOWN_MS, CODEX_ENTITLEMENT_DENIAL_MS, CODEX_ENTITLEMENT_DENIAL_TEXT, CODEX_SUBSCRIPTION_SHARING_QUOTA_CODE, OPENCODE_QUOTA_CODES, OPENCODE_QUOTA_PROVIDERS } from "open-sse/config/errorConfig.js";
import { resolveProviderId, FREE_PROVIDERS } from "@/shared/constants/providers.js";
import { safeAccountLabel, redactAccountName } from "@/shared/utils/accountRedaction.js";
import { setBounded, CACHE_LIMITS } from "open-sse/utils/boundedCache.js";
import { getAntigravityModelQuota, getAntigravityQuotaCache } from "./antigravityQuota.js";
import { getClaudeUsage } from "open-sse/services/usage/claude.js";
import { getGlmUsage } from "open-sse/services/usage/glm.js";
import { getOllamaUsage } from "open-sse/services/usage/ollama.js";
import { CLAUDE_ACCESS, savedClaudeAccessRestriction } from "open-sse/services/claudeAccountPolicy.js";
import { recordClaudeAccessFailure } from "./claudeConnectionState.js";
import { getCodexUsage } from "open-sse/services/usage/codex.js";
import {
  createQuotaSnapshotCache,
  evaluateQuotaCaps,
  normalizeQuotasToSnapshot,
  sortConnectionsByRemaining,
  DEFAULT_QUOTA_CACHE_TTL_MS,
  DEFAULT_STALE_OK_MS,
} from "./quotaAwareSelection.js";
import * as log from "../utils/logger.js";
import { getModelUpstreamId, PROVIDER_ID_TO_ALIAS } from "open-sse/config/providerModels.js";
import { stripThinkingSuffix } from "open-sse/translator/concerns/thinkingUnified.js";
import { codexDatabaseScope, codexCredentialIdentity, codexEntitlementKey, codexContextMatches } from "./codexEntitlementScope.js";
import { getCodexQuotaRecoveryTargets, markRecoverableCodexQuota, recoverCodexQuotaLocks } from "./codexQuotaRecovery.js";
export { captureCodexEntitlementContext } from "./codexEntitlementScope.js";

// Per-provider mutexes to prevent race conditions without cross-provider serialization (#3629)
// Previously a single global Promise chain serialized ALL providers, causing TTFT degradation
// when Claude + Codex + OpenAI requests arrived concurrently.
// Keep live tails until their final queued owner releases. Cache eviction would
// permit a second selection for the same provider while its first one runs.
const providerMutexes = globalThis[Symbol.for("kitsunerouter.providerSelectors.v1")] ??= new Map(); // providerId -> Promise
function queueProviderSelection(providerId) {
  const previous = providerMutexes.get(providerId);
  let complete;
  const tail = new Promise(resolve => { complete = resolve; });
  providerMutexes.set(providerId, tail);
  let acquired = !previous;
  const finish = () => {
    complete();
    if (providerMutexes.get(providerId) === tail) providerMutexes.delete(providerId);
  };
  return {
    async acquire(signal) {
      if (acquired || signal?.aborted) return !signal?.aborted;
      if (!signal) {
        await previous;
        acquired = true;
        return true;
      }
      let onAbort;
      const aborted = new Promise(resolve => { onAbort = () => resolve(false); });
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        if (!signal.aborted) acquired = await Promise.race([previous.then(() => true), aborted]);
        return acquired && !signal.aborted;
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    },
    release() {
      // An aborted waiter can return immediately. Its queued successor still
      // waits for the earlier owner to finish, even if this waiter skipped it.
      if (acquired) finish();
      else void previous.then(finish);
    },
  };
}

const quotaSnapshotCaches = new Map();
let quotaSnapshotGeneration = getDbImportGeneration();

// The caller's exclusion Set is the request lifetime. Snapshot eligible pool
// IDs once so configuration changes cannot extend retries or enable direct
// egress mid-request. Weak keys retain neither completed requests nor accounts.
const noAuthProxyPlans = new WeakMap();
const NO_AUTH_PROXY_PREFIX = "noauth:";

// Canonical entitlement failures can inspect every initial Codex account, even
// past the generic three-account breaker. New account IDs must not extend an
// in-flight request indefinitely. Re-read current rows so deactivation, locks,
// refreshed credentials and import fences still take effect on every attempt.
const codexRequestPools = new WeakMap();

function restrictCodexRequestPool(connections, excludeSet) {
  let initialIds = codexRequestPools.get(excludeSet);
  if (!initialIds) {
    initialIds = new Set(connections.map(connection => connection.id));
    codexRequestPools.set(excludeSet, initialIds);
  }
  return connections.filter(connection => initialIds.has(connection.id));
}

function noAuthProxyConnectionId(providerId, poolId) {
  return `${NO_AUTH_PROXY_PREFIX}${providerId}:${poolId}`;
}

// Process-local routing hints, never credential health. Hash the complete scope
// so neither token material nor unbounded caller model strings remain in keys.
const codexEntitlementDenials = globalThis[Symbol.for("kitsunerouter.codex-entitlement-denials.v2")] ??= new Map();
function isCodexEntitlementDenial(provider, status, errorText, model) {
  if (resolveProviderId(provider) !== "codex" || Number(status) !== 400
    || classifyAvailabilityError(status, errorText).kind) return false;
  let source = errorText;
  if (typeof source === "string" && source.length <= 8192 && /^\s*\{/.test(source)) {
    try { source = JSON.parse(source); } catch { /* plain diagnostic */ }
  }
  if (source?.error && typeof source.error === "object") source = source.error;
  const message = typeof source === "string" ? source : source?.message ?? source?.detail;
  if (typeof message !== "string" || message.length > 8192 || typeof model !== "string") return false;
  // chatCore's formatProviderError adds exactly this status prefix. Accept
  // that known wrapper without searching arbitrary quoted diagnostics.
  const canonical = message.trim().replace(/^\[400\]: /, "");
  const match = /^The (['"`])([^'"`\r\n]{1,256})\1 model is (.+?)\.?$/i.exec(canonical);
  const wireModel = stripThinkingSuffix(getModelUpstreamId(PROVIDER_ID_TO_ALIAS.codex, stripThinkingSuffix(model)));
  return !!match && match[2] === wireModel && match[3].toLowerCase() === CODEX_ENTITLEMENT_DENIAL_TEXT;
}

async function isCodexEntitlementDenied(connection, model, scope, now = Date.now()) {
  if (scope.generation !== getDbImportGeneration()) return false;
  const key = codexEntitlementKey(connection, model, scope);
  const entry = codexEntitlementDenials.get(key);
  if (!entry) return false;
  if (entry.expiresAt <= now) { codexEntitlementDenials.delete(key); return false; }
  // Persistent import revisions also catch imports committed by another worker.
  const latest = await getProviderConnectionById(connection.id);
  if (scope.generation !== getDbImportGeneration() || !latest
    || resolveProviderId(latest.provider) !== "codex"
    || codexCredentialIdentity(latest) !== codexCredentialIdentity(connection)
    || (latest._writeFence?.importRevision ?? null) !== entry.importRevision) {
    // Another attempt may have replaced this entry while the row was read.
    if (codexEntitlementDenials.get(key) === entry) codexEntitlementDenials.delete(key);
    return false;
  }
  return true;
}

/** Test seam: forget every remembered Codex entitlement denial. */
export function clearCodexEntitlementDenials() {
  codexEntitlementDenials.clear();
}

function syncQuotaSnapshotGeneration() {
  const generation = getDbImportGeneration();
  if (generation !== quotaSnapshotGeneration) {
    quotaSnapshotCaches.clear();
    quotaSnapshotGeneration = generation;
  }
  return generation;
}

function getQuotaCache(ttlMs, provider, connection, proxy, proxyOptions, observations) {
  const key = createHash("sha256").update(JSON.stringify([
    codexDatabaseScope, syncQuotaSnapshotGeneration(), provider, connection.id,
    codexCredentialIdentity(connection), connection.projectId,
    connection.providerSpecificData, proxy.proxyPoolId ?? null, proxyOptions, ttlMs,
  ])).digest("hex");
  // A large pool can cycle through the bounded cache while a selector waits.
  // Keep its own witness if no newer cache for this exact scope exists.
  let cache = quotaSnapshotCaches.get(key) ?? observations?.get(key)?.cache;
  if (!cache) cache = createQuotaSnapshotCache({ ttlMs, getGeneration: getDbImportGeneration });
  // Each inner cache owns one digest, not an unbounded set of retired tokens or
  // policy generations. Only bounded, hashed scopes remain after requests end.
  setBounded(quotaSnapshotCaches, key, cache, CACHE_LIMITS.usageCache);
  return { key, cache };
}

/** Resource gauges only: never expose credential, proxy or account cache keys. */
export function getProviderSelectionCacheMetrics() {
  syncQuotaSnapshotGeneration();
  return { activeProviders: providerMutexes.size, quotaScopes: quotaSnapshotCaches.size };
}

// Quota is advisory and must not consume the inference request's whole budget.
const QUOTA_SELECTION_BUDGET_MS = 1500;
const QUOTA_PROBE_CONCURRENCY = 4;
const USAGE_FETCHERS = {
  claude: getClaudeUsage,
  codex: getCodexUsage,
  glm: (token, proxyOptions, _opts, connection) => getGlmUsage(connection.apiKey || token, "glm", proxyOptions),
  "glm-cn": (token, proxyOptions, _opts, connection) => getGlmUsage(connection.apiKey || token, "glm-cn", proxyOptions),
  ollama: (token, proxyOptions, _opts, connection) => getOllamaUsage(connection.apiKey || token, connection.providerSpecificData || null, proxyOptions),
};

// Timing out a waiter does not stop a transport that ignores AbortSignal
// (notably GLM/Ollama). Keep ownership until the actual operation settles,
// independently of snapshot eviction. A late reply cannot publish headroom.
const activeQuotaProbes = new Map();
function fetchQuotaUsage(provider, { key, connection, proxyOptions }, strict) {
  const active = activeQuotaProbes.get(key);
  if (active) return active;
  if (activeQuotaProbes.size >= CACHE_LIMITS.usageCache) throw new Error("Quota probe capacity exceeded");

  const deadline = performance.now() + QUOTA_SELECTION_BUDGET_MS;
  const signal = AbortSignal.timeout(QUOTA_SELECTION_BUDGET_MS);
  signal.throwIfAborted();
  const options = strict ? { force: true, strict: true, signal } : { force: false, signal };
  if (strict && provider === "codex") {
    const data = connection.providerSpecificData;
    options.accountId = data?.workspaceId || data?.chatgptAccountId || data?.accountId;
  }
  const request = USAGE_FETCHERS[provider](connection.accessToken, proxyOptions, options, connection);
  const work = Promise.resolve(request).finally(() => activeQuotaProbes.delete(key));
  const { promise, reject } = Promise.withResolvers();
  const onAbort = () => reject(signal.reason);
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  const result = Promise.race([work, promise]).then(usage => {
    signal.throwIfAborted();
    // JSON parsing or a busy event loop can postpone the timeout callback.
    if (performance.now() >= deadline) throw new Error("Quota probe timed out");
    return usage;
  }).finally(() => signal.removeEventListener("abort", onAbort));
  activeQuotaProbes.set(key, result);
  return result;
}

function getQuotaTtl(settings, provider) {
  if (!Object.hasOwn(USAGE_FETCHERS, provider) || settings.quotaAwareSelection === false) return null;
  const providers = Array.isArray(settings.quotaAwareProviders) ? settings.quotaAwareProviders : ["claude", "codex", "glm", "glm-cn", "ollama"];
  if (!providers.includes(provider)) return null;
  const configured = Number(settings.quotaCacheTtlMs);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_QUOTA_CACHE_TTL_MS;
}

const hasCaps = (provider, connection) => supportsQuotaCaps(provider) && connection.quotaCaps != null;

const canProbeQuota = (provider, connection) => connection.accessToken || (!supportsQuotaCaps(provider) && connection.apiKey);

async function getConnectionQuotaCache(ttlMs, provider, connection, observations) {
  // A zero-TTL scope coalesces overlapping probes but cannot reuse a
  // previous selection's observation or a stale fallback on failure.
  if (hasCaps(provider, connection)) ttlMs = 0;
  const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
  const proxyOptions = {
    connectionProxyEnabled: proxy.connectionProxyEnabled === true,
    connectionProxyUrl: proxy.connectionProxyUrl || "",
    connectionNoProxy: proxy.connectionNoProxy || "",
    vercelRelayUrl: proxy.vercelRelayUrl || "",
    strictProxy: proxy.strictProxy === true,
  };
  return { ...getQuotaCache(ttlMs, provider, connection, proxy, proxyOptions, observations), proxy, proxyOptions };
}

async function primeQuotaSnapshots(provider, targets, callerSignal, observations, ttlMs, generation) {
  const deadline = performance.now() + QUOTA_SELECTION_BUDGET_MS;
  const budget = AbortSignal.timeout(QUOTA_SELECTION_BUDGET_MS);
  const waitSignal = callerSignal ? AbortSignal.any([budget, callerSignal]) : budget;
  const mayWait = () => !waitSignal.aborted && performance.now() < deadline && generation === getDbImportGeneration();
  let claudeAccessFailure = null;
  let nextConnection = 0;
  const probe = async () => {
    while (nextConnection < targets.length && mayWait()) {
      const target = targets[nextConnection++];
      const { cache, key, connection, pending } = target;
      const strict = hasCaps(provider, connection);
      const snapshot = await (pending ?? cache.getOrFetch(key, async () => {
        const usage = await fetchQuotaUsage(provider, target, strict);
        const reason = provider === "claude" && usage?.claudeAccessFailure;
        if (reason && reason !== CLAUDE_ACCESS.refused) {
          const latest = await getProviderConnectionById(connection.id);
          // Do not attach an old denial to a replacement account or transport,
          // even if an operator retained the same OAuth tokens.
          const current = latest?.provider === provider && await getConnectionQuotaCache(ttlMs, provider, latest);
          if (generation !== getDbImportGeneration() || current?.key !== key) {
            throw new Error("Observed credential was superseded");
          }
          claudeAccessFailure ??= reason;
          await recordClaudeAccessFailure(connection.id, reason, latest._writeFence);
          return { claudeAccessFailure: reason };
        }
        if (!usage?.quotas) throw new Error("Quota observation unavailable");
        return { usage };
      }));
      if (strict && snapshot?.usage && !snapshot.stale && mayWait()) observations.set(key, { cache, snapshot });
      claudeAccessFailure ??= snapshot?.claudeAccessFailure ?? null;
    }
  };

  let stopWaiting;
  const stopped = new Promise(resolve => { stopWaiting = resolve; });
  waitSignal.addEventListener("abort", stopWaiting, { once: true });
  try {
    if (!waitSignal.aborted) {
      const workers = Array.from({ length: Math.min(QUOTA_PROBE_CONCURRENCY, targets.length) }, probe);
      await Promise.race([Promise.allSettled(workers), stopped]);
    }
  } finally {
    waitSignal.removeEventListener("abort", stopWaiting);
  }
  return generation === getDbImportGeneration() ? claudeAccessFailure : null;
}

const GITHUB_MONTHLY_USAGE_LIMIT = "you've reached your additional usage limit for your plan";

function githubMonthlyResetMs(status, errorText, provider) {
  if (resolveProviderId(provider) !== "github" || ![402, 429, 503].includes(Number(status))) return null;
  const message = typeof errorText === "object" ? errorText?.message : errorText;
  if (!String(message || "").toLowerCase().includes(GITHUB_MONTHLY_USAGE_LIMIT)) return null;
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
}

export function describeProviderError(errorText) {
  const clamp = (value) => String(value).replace(/\s+/g, " ").trim().slice(0, 100);
  if (typeof errorText === "string") return errorText.slice(0, 100);
  if (!errorText || typeof errorText !== "object") return "Provider error";

  const code = typeof errorText.code === "string" ? errorText.code
    : typeof errorText.cause?.code === "string" ? errorText.cause.code
      : null;
  if (errorText instanceof Error) {
    const message = errorText.message ? clamp(errorText.message) : errorText.name || "Provider error";
    return code && !message.includes(code) ? clamp(`${message} (${code})`) : message;
  }

  for (const candidate of [errorText.error?.message, errorText.message, typeof errorText.error === "string" ? errorText.error : null, errorText.detail, errorText.reason]) {
    if (typeof candidate === "string" && candidate.trim()) {
      return code && !candidate.includes(code) ? clamp(`${candidate} (${code})`) : clamp(candidate);
    }
  }
  return code ? clamp(`Provider error (${code})`) : "Provider error";
}

/**
 * Get provider credentials from localDb
 * Filters out unavailable accounts and returns the selected account based on strategy
 * @param {string} provider - Provider name
 * @param {Set<string>|string|null} excludeConnectionIds - Connection ID(s) to exclude (for retry with next account)
 * @param {string|null} model - Model name for per-model rate limit filtering
 * @param {object} options - Set surfaceClaudeAccessFailure to receive a typed denial instead of null
 */
export function getProviderCredentials(provider, excludeConnectionIds = null, model = null, options = {}) {
  // A fallback must release its previous account before joining the queue.
  options?.accountLoad?.release();
  // Normalize to Set for consistent handling
  const excludeSet = excludeConnectionIds instanceof Set
    ? excludeConnectionIds
    : (excludeConnectionIds ? new Set([excludeConnectionIds]) : new Set());
  return selectProviderCredentials(provider, excludeSet, model, options, true);
}

async function selectProviderCredentials(provider, excludeSet, model, options, mayRecoverCodexQuota) {
  const preferredConnectionId = options?.preferredConnectionId || null;
  const retryConnectionId = options?.retryConnectionId || null;
  const providerId = resolveProviderId(provider);
  if (options?.signal?.aborted) return null;

  let mutex = queueProviderSelection(providerId);

  try {
    if (!await mutex.acquire(options?.signal)) return null;

    // Inject a virtual connection for no-auth free providers (with optional proxy pool from settings)
    if (FREE_PROVIDERS[providerId]?.noAuth) {
      if (nativeProfilesOnly()) return null;
      let plans = noAuthProxyPlans.get(excludeSet);
      if (!plans) {
        plans = new Map();
        noAuthProxyPlans.set(excludeSet, plans);
      }
      let plan = plans.get(providerId);
      let activePools;
      if (!plan) {
        const settings = await getSettings();
        const override = (settings.providerStrategies || {})[providerId] || {};
        const strategy = override.rotateStrategy || "none";
        if (!["none", "round-robin", "random"].includes(strategy)) return null;
        const poolId = String(override.proxyPoolId || "").trim();
        const proxyRequired = strategy !== "none" || (!!poolId && poolId !== "__none__");
        activePools = proxyRequired ? await getProxyPools({ isActive: true }) : [];
        plan = {
          strategy,
          proxyRequired,
          poolIds: strategy === "none" ? (proxyRequired ? [poolId] : []) : activePools
            .filter(p => p.isActive === true && typeof p.proxyUrl === "string" && p.proxyUrl.trim())
            .map(p => p.id),
        };
        plans.set(providerId, plan);
      }

      let resolvedProxy;
      let connectionId = "noauth";
      if (plan.proxyRequired) {
        activePools ??= await getProxyPools({ isActive: true });
        const activeIds = new Set(activePools
          .filter(p => p.isActive === true && typeof p.proxyUrl === "string" && p.proxyUrl.trim())
          .map(p => p.id));
        const poolIds = plan.poolIds.filter(id => activeIds.has(id) && !excludeSet.has(noAuthProxyConnectionId(providerId, id)));
        while (poolIds.length > 0) {
          const pickedId = pickProxyPoolId(poolIds, plan.strategy, providerId);
          // A failed pool must reach fallback, never the transport's implicit
          // direct retry. Direct egress requires an explicit no-pool plan.
          const proxy = await resolveConnectionProxyConfig({ proxyPoolId: pickedId, strictProxy: true });
          if ((proxy.connectionProxyEnabled && proxy.connectionProxyUrl) || proxy.vercelRelayUrl) {
            resolvedProxy = proxy;
            connectionId = noAuthProxyConnectionId(providerId, pickedId);
            break;
          }
          // A pool may be removed/disabled between listing and resolution.
          poolIds.splice(poolIds.indexOf(pickedId), 1);
        }
        if (!resolvedProxy) return null;
      } else {
        if (excludeSet.has(connectionId)) return null;
        resolvedProxy = await resolveConnectionProxyConfig({});
      }
      return {
        id: "noauth",
        connectionId,
        connectionName: "Public",
        isActive: true,
        accessToken: "public",
        providerSpecificData: {
          connectionProxyEnabled: resolvedProxy.connectionProxyEnabled,
          connectionProxyUrl: resolvedProxy.connectionProxyUrl,
          connectionNoProxy: resolvedProxy.connectionNoProxy,
          connectionProxyPoolId: resolvedProxy.proxyPoolId || null,
          vercelRelayUrl: resolvedProxy.vercelRelayUrl || "",
          strictProxy: resolvedProxy.strictProxy === true,
        },
      };
    }

    const healthDb = options?.healthFence === true ? await getAdapter() : null;
    let codexScope, healthRevision;
    const readConnections = async () => {
      codexScope = providerId === "codex" ? Object.freeze({ database: codexDatabaseScope, generation: getDbImportGeneration() }) : null;
      let rows;
      do {
        healthRevision = healthDb ? readScopeRevision(healthDb, ["connectionImport"]) : null;
        rows = await getProviderConnections({ provider: providerId, isActive: true });
      } while (healthDb && readScopeRevision(healthDb, ["connectionImport"]) !== healthRevision && !options?.signal?.aborted);
      if (nativeProfilesOnly()) {
        rows = rows.filter(row => nativeProfileAllows(providerId, row.id, model, options?.service));
      }
      if (providerId === "claude") return rows.filter(connection => !savedClaudeAccessRestriction(connection));
      return codexScope ? restrictCodexRequestPool(rows, excludeSet) : rows;
    };
    const readModelLock = createModelLockReader(providerId, model);
    const quotaGeneration = getDbImportGeneration();
    let connections = await readConnections();
    let selectionSettings;
    let quotaScopes;
    const observations = new Map();
    if (connections.length && Object.hasOwn(USAGE_FETCHERS, providerId)) {
      selectionSettings = await getSettings();
      const ttlMs = getQuotaTtl(selectionSettings, providerId);
      const candidates = connections.filter(conn =>
        (ttlMs !== null || hasCaps(providerId, conn)) && canProbeQuota(providerId, conn) && !excludeSet.has(conn.id) && !readModelLock(conn));
      quotaScopes = new Map();
      const targets = [];
      for (const connection of candidates) {
        if (options?.signal?.aborted) return null;
        const scope = await getConnectionQuotaCache(ttlMs, providerId, connection);
        quotaScopes.set(connection.id, scope);
        const snapshot = scope.cache.get(scope.key);
        const age = snapshot && Date.now() - snapshot.fetchedAt;
        if (hasCaps(providerId, connection) || !snapshot || age < 0 || age >= ttlMs) {
          // Join at discovery, not after the first four workers finish: an
          // overlapping zero-TTL probe may already have settled by then.
          targets.push({ ...scope, connection, pending: scope.cache.getInFlight(scope.key) });
        } else if (snapshot.claudeAccessFailure) {
          return options?.surfaceClaudeAccessFailure === true ? { claudeAccessFailure: snapshot.claudeAccessFailure } : null;
        }
      }
      if (targets.length && !options?.signal?.aborted) {
        // Snapshot selector state under the canonical mutex, then release it
        // for upstream I/O. Re-read eligibility and rotation state on return.
        mutex.release();
        mutex = null;
        const claudeAccessFailure = await primeQuotaSnapshots(providerId, targets, options?.signal, observations, ttlMs, quotaGeneration);
        if (options?.signal?.aborted) return null;
        if (claudeAccessFailure) return options?.surfaceClaudeAccessFailure === true ? { claudeAccessFailure } : null;
        mutex = queueProviderSelection(providerId);
        if (!await mutex.acquire(options?.signal)) return null;
        connections = await readConnections();
        selectionSettings = undefined;
        quotaScopes = undefined;
      }
    }
    if (options?.signal?.aborted) return null;
    log.debug("AUTH", `${provider} | total connections: ${connections.length}, excludeIds: ${excludeSet.size > 0 ? [...excludeSet].join(",") : "none"}, model: ${model || "any"}`);

    if (connections.length === 0) {
      log.warn("AUTH", `No credentials for ${provider}`);
      return null;
    }

    // Antigravity quota cache is lazy: only populated after that account returns 409/429.
    const isAntigravity = providerId === "antigravity";
    const antigravityQuotaCache = isAntigravity && model ? getAntigravityQuotaCache() : null;

    // Eligibility and retry metadata describe the same instant. An expiry
    // during this synchronous pass must not turn a cooldown into no credentials.
    const selectionTime = Date.now();
    const blocked = [];
    const availableConnections = connections.filter(c => {
      const excluded = excludeSet.has(c.id);
      const lockUntil = readModelLock(c, selectionTime);
      const quota = antigravityQuotaCache ? getAntigravityModelQuota(antigravityQuotaCache.get(c.id), model, selectionTime) : null;
      const quotaUntil = quota?.remainingPercentage === 0 ? Date.parse(quota.resetAt) : 0;
      const until = Math.max(lockUntil ? Date.parse(lockUntil) : 0, quotaUntil);
      if (until) blocked.push({ connection: c, until, quota: quotaUntil > 0 });
      if (excluded || lockUntil) {
        log.debug("AUTH", `  → ${c.id?.slice(0, 8)} | ${excluded ? "excluded" : ""} ${lockUntil ? `modelLocked(${model}) until ${lockUntil}` : ""}`);
      } else if (quotaUntil) {
        const account = c.id?.slice(0, 8) || "unknown";
        log.info("AG_QUOTA", `${account} | CACHE_BLOCK ${model} — skip upstream until ${quota.resetAt}`);
      }
      return !excluded && !until;
    });
    log.debug("AUTH", `${provider} | available: ${availableConnections.length}/${connections.length}`);

    const recoverIfExhausted = async unavailable => {
      if (!mayRecoverCodexQuota || providerId !== "codex") return unavailable;
      const targets = getCodexQuotaRecoveryTargets(connections, model, excludeSet);
      if (!targets.length) return unavailable;
      const ttlMs = getQuotaTtl(selectionSettings ?? await getSettings(), providerId);
      if (ttlMs === null || options?.signal?.aborted) return unavailable;

      mutex.release();
      mutex = null;
      const recovered = await recoverCodexQuotaLocks(targets, options?.signal, async (connection, recoveryAccountId, signal) => {
        const scope = await getConnectionQuotaCache(ttlMs, providerId, connection);
        signal.throwIfAborted();
        const usage = await getCodexUsage(connection.accessToken, scope.proxyOptions, { recoveryAccountId, signal });
        return { scope, usage };
      });
      if (options?.signal?.aborted) return null;
      if (!recovered.length) return unavailable;
      for (const item of recovered) {
        item.scope.cache.set(item.scope.key, { usage: item.usage, fetchedAt: Date.now() });
      }
      return selectProviderCredentials(provider, excludeSet, model, options, false);
    };

    if (availableConnections.length === 0) {
      // Each account must outlast every applicable lock/quota window; across
      // accounts the first truly selectable one determines the retry deadline.
      if (blocked.length) {
        blocked.sort((a, b) => a.until - b.until);
        const earliest = new Date(blocked[0].until).toISOString();
        const earliestConn = blocked[0].connection;
        log.warn("AUTH", `${provider} | accounts locked for ${model || "all"} (${formatRetryAfter(earliest)})`);
        return await recoverIfExhausted({
          allRateLimited: true,
          retryAfter: earliest,
          retryAfterHuman: formatRetryAfter(earliest),
          lastError: earliestConn.lastError || null,
          lastErrorCode: blocked.every(({ connection, quota }) =>
            quota || classifyAvailabilityError(connection.errorCode, connection.lastError).kind === "quota") ? 429 : 503,
        });
      }
      log.warn("AUTH", `${provider} | all ${connections.length} accounts unavailable`);
      return null;
    }

    const settings = selectionSettings ?? await getSettings();
    const ttlMs = getQuotaTtl(settings, providerId);

    let selectable = availableConnections;
    const quotaBlockedResets = [];
    let unknownCaps = false;
    if (ttlMs !== null || availableConnections.some(conn => hasCaps(providerId, conn))) {
      if (!quotaScopes) {
        // Resolve current transport scopes before evaluating any evidence;
        // awaiting a later proxy lookup can let a newer probe supersede it.
        quotaScopes = new Map();
        for (const conn of availableConnections) {
          if ((ttlMs === null && !hasCaps(providerId, conn)) || !canProbeQuota(providerId, conn)) continue;
          const scope = await getConnectionQuotaCache(ttlMs, providerId, conn, observations);
          if (options?.signal?.aborted) return null;
          quotaScopes.set(conn.id, scope);
        }
      }
      const annotated = [];
      const now = Date.now();
      for (const conn of availableConnections) {
        const strict = hasCaps(providerId, conn);
        if (!strict && ttlMs === null) {
          annotated.push(conn);
          continue;
        }
        const scope = quotaScopes.get(conn.id);
        let snapshot = strict ? observations.get(scope?.key)?.snapshot : scope?.cache.get(scope.key);
        if (strict) {
          let result = evaluateQuotaCaps(providerId, conn.quotaCaps, snapshot?.usage, model, now);
          if (!result.blocked) {
            // Another selector can finish a recheck while this one is still
            // waiting for other accounts. New evidence can veto, never supply,
            // this caller's missing, late or failed observation.
            const latest = scope.cache.get(scope.key);
            if (latest !== snapshot) {
              snapshot = latest;
              result = evaluateQuotaCaps(providerId, conn.quotaCaps, latest?.usage, model, now);
            }
          }
          if (result.blocked) {
            if (result.resetAt) quotaBlockedResets.push(result.resetAt);
            if (result.unknown) unknownCaps = true;
            log.info("AUTH", result.unknown ? "Quota cap could not be verified" : "Quota cap reached");
            continue;
          }
        }
        const snap = snapshot && now >= snapshot.fetchedAt && now - snapshot.fetchedAt < Math.max(ttlMs, DEFAULT_STALE_OK_MS)
          ? normalizeQuotasToSnapshot(providerId, snapshot.usage, model, now) : null;
        if (snap?.blockingExhausted) {
          if (snap.blockingResetAt) quotaBlockedResets.push(snap.blockingResetAt);
          log.info(
            "AUTH",
            `${provider} | skip ${conn.id?.slice(0, 8)} — blocking quota exhausted`,
          );
          continue;
        }
        annotated.push({ ...conn, _quotaSnapshot: snap });
      }
      if (annotated.length > 0) {
        selectable = ttlMs === null ? annotated : sortConnectionsByRemaining(annotated);
        log.debug(
          "AUTH",
          `${provider} | quota-aware order: ${selectable.map((c) => c.id?.slice(0, 8)).join(",")}`,
        );
      } else {
        // All blocking-exhausted — surface retry metadata when resetAt is known.
        selectable = [];
      }
    }

    if (selectable.length === 0) {
      const earliest = quotaBlockedResets.filter(value => typeof value === "string" && Date.parse(value) > Date.now()).sort((a, b) => Date.parse(a) - Date.parse(b))[0] || null;
      log.warn("AUTH", `${provider} | all accounts blocked by quota-aware filter${earliest ? ` (${formatRetryAfter(earliest)})` : ""}`);
      return await recoverIfExhausted({
        allRateLimited: true,
        retryAfter: unknownCaps ? null : earliest,
        retryAfterHuman: !unknownCaps && earliest ? formatRetryAfter(earliest) : "",
        lastError: unknownCaps ? "quota observation unavailable" : "blocking quota exhausted",
        lastErrorCode: unknownCaps ? 503 : 429,
      });
    }

    // Prefer non-denied accounts among the genuinely eligible pool. Hints must
    // not manufacture quota exhaustion by hiding the only selectable account.
    const retryConnection = selectable.find(connection => connection.id === retryConnectionId);
    if (!retryConnection && codexScope && model && codexEntitlementDenials.size > 0) {
      const preferred = [];
      for (const connection of selectable) {
        if (!await isCodexEntitlementDenied(connection, model, codexScope)) preferred.push(connection);
      }
      if (preferred.length > 0 && preferred.length < selectable.length) selectable = preferred;
    }

    if (options?.signal?.aborted) return null;
    // Per-provider strategy overrides global setting
    const providerOverride = (settings.providerStrategies || {})[providerId] || {};
    const strategy = providerOverride.fallbackStrategy || settings.fallbackStrategy || "auto";

    let connection = retryConnection;
    // Pin to preferred connection if specified and available
    if (!connection && preferredConnectionId) {
      connection = selectable.find((c) => c.id === preferredConnectionId);
      if (connection) {
        log.info("AUTH", `${provider} | pinned to ${connection.id?.slice(0, 8)} (${redactAccountName(connection.name, connection.id)})`);
      }
    }
    // An unset strategy keeps serial priority/quota order. During a burst,
    // prefer fewer active calls before applying any round-robin stickiness.
    if (!connection && ["auto", "least-loaded", "round-robin"].includes(strategy)) {
      selectable = leastBusyAccounts(providerId, selectable, strategy === "least-loaded");
    }
    // Session-sticky (9router #4297): stable-hash the conversation session to
    // one account so multi-turn prompt caches survive. No session key (or a
    // single account) degrades to fill-first. Excluded/locked accounts are
    // already filtered out of `selectable`, so a dead account is skipped and
    // the session re-hashes onto the survivors.
    if (connection) {
      // skip strategy
    } else if (strategy === "session-sticky") {
      const sessionKey = options?.sessionKey || preferredConnectionId || "";
      let idx = 0;
      if (sessionKey && selectable.length > 1) {
        let hash = 5381;
        for (let i = 0; i < sessionKey.length; i++) {
          hash = ((hash << 5) + hash + sessionKey.charCodeAt(i)) >>> 0;
        }
        idx = hash % selectable.length;
      }
      connection = selectable[idx];
      await updateProviderConnection(connection.id, {
        lastUsedAt: new Date().toISOString(),
      });
      log.debug("AUTH", `${providerId} | session-sticky → ${connection.id?.slice(0, 8)} (key ${sessionKey ? "set" : "empty"})`);
    } else if (strategy === "round-robin") {
      const stickyLimit = providerOverride.stickyRoundRobinLimit || settings.stickyRoundRobinLimit || 3;

      // Sort by lastUsed (most recent first) to find current candidate
      const byRecency = [...selectable].sort((a, b) => {
        if (!a.lastUsedAt && !b.lastUsedAt) return (a.priority || 999) - (b.priority || 999);
        if (!a.lastUsedAt) return 1;
        if (!b.lastUsedAt) return -1;
        return new Date(b.lastUsedAt) - new Date(a.lastUsedAt);
      });

      const current = byRecency[0];
      const currentCount = current?.consecutiveUseCount || 0;

      if (current && current.lastUsedAt && currentCount < stickyLimit) {
        // Stay with current account
        connection = current;
        // Update lastUsedAt and increment count (await to ensure persistence)
        await updateProviderConnection(connection.id, {
          lastUsedAt: new Date().toISOString(),
          consecutiveUseCount: (connection.consecutiveUseCount || 0) + 1
        });
      } else {
        // Pick the least recently used (excluding current if possible)
        const sortedByOldest = [...selectable].sort((a, b) => {
          if (!a.lastUsedAt && !b.lastUsedAt) return (a.priority || 999) - (b.priority || 999);
          if (!a.lastUsedAt) return -1;
          if (!b.lastUsedAt) return 1;
          return new Date(a.lastUsedAt) - new Date(b.lastUsedAt);
        });

        connection = sortedByOldest[0];

        // Update lastUsedAt and reset count to 1 (await to ensure persistence)
        await updateProviderConnection(connection.id, {
          lastUsedAt: new Date().toISOString(),
          consecutiveUseCount: 1
        });
      }
    } else {
      // Default: fill-first (quota-aware reorder when enabled; else DB priority)
      connection = selectable[0];
    }

    // All candidates are read-only. Give the caller only its own selected row
    // and nested metadata, isolated from SQLite's shared snapshot.
    connection = structuredClone(connection);
    const resolvedProxy = quotaScopes?.get(connection.id)?.proxy ?? await resolveConnectionProxyConfig(connection.providerSpecificData || {});

    const selected = {
      authType: connection.authType,
      apiKey: connection.apiKey,
      accessToken: connection.accessToken,
      refreshToken: connection.refreshToken,
      idToken: connection.idToken,
      expiresAt: connection.expiresAt,
      expiresIn: connection.expiresIn,
      lastRefreshAt: connection.lastRefreshAt,
      projectId: connection.projectId,
      connectionName: connection.displayName || connection.name || connection.email || connection.id,
      copilotToken: connection.providerSpecificData?.copilotToken,
      providerSpecificData: {
        ...(connection.providerSpecificData || {}),
        connectionProxyEnabled: resolvedProxy.connectionProxyEnabled,
        connectionProxyUrl: resolvedProxy.connectionProxyUrl,
        connectionNoProxy: resolvedProxy.connectionNoProxy,
        connectionProxyPoolId: resolvedProxy.proxyPoolId || null,
        vercelRelayUrl: resolvedProxy.vercelRelayUrl || "",
        strictProxy: resolvedProxy.strictProxy === true,
      },
      connectionId: connection.id,
      // Include current status for optimization check
      testStatus: connection.testStatus,
      lastError: connection.lastError,
      // Pass full connection for clearAccountError to read modelLock_* keys
      _connection: connection
    };
    if (codexScope) Object.defineProperty(selected, "_codexEntitlementScope", { value: codexScope });
    if (healthDb) Object.defineProperty(selected, "_healthWriteFence", { value: { importRevision: healthRevision, connection } });
    if (options?.signal?.aborted) return null;
    // Reserve inside the provider lock, before the next waiter can select.
    options?.accountLoad?.reserve(providerId, connection.id, options.signal, strategy === "least-loaded");
    return selected;
  } finally {
    mutex?.release();
  }
}

/**
 * Mark account+model as unavailable — locks modelLock_${model} in DB.
 * All errors (429, 401, 5xx, etc.) lock per model, not per account.
 * @param {string} connectionId
 * @param {number} status - HTTP status code from upstream
 * @param {string} errorText
 * @param {string|null} provider
 * @param {string|null} model - The specific model that triggered the error
 * @returns {{ shouldFallback: boolean, cooldownMs: number, entitlementDenial?: boolean }}
 */
export async function markAccountUnavailable(connectionId, status, errorText, provider = null, model = null, resetsAtMs = null, entitlementContext = null) {
  if (!connectionId || connectionId === "noauth") return { shouldFallback: false, cooldownMs: 0 };
  if (isRequestValidationError(status, errorText)) return { shouldFallback: false, cooldownMs: 0 };
  if (connectionId.startsWith(NO_AUTH_PROXY_PREFIX)) {
    // Virtual routes have no account health to persist. Only generic transient
    // server/transport failures may try another configured pool. Never rotate
    // around auth, quota, billing, model restrictions or client cancellation.
    const providerId = resolveProviderId(provider);
    if (!FREE_PROVIDERS[providerId]?.noAuth || !connectionId.startsWith(`${NO_AUTH_PROXY_PREFIX}${providerId}:`)
      || ![500, 502, 503, 504].includes(Number(status)) || resetsAtMs
      || errorText?.name === "AbortError" || errorText?.code === "ABORT_ERR") {
      return { shouldFallback: false, cooldownMs: 0 };
    }
    const decision = checkFallbackError(Number(status), errorText instanceof Error ? errorText.message : errorText);
    return {
      shouldFallback: decision.shouldFallback && decision.cooldownMs === TRANSIENT_COOLDOWN_MS
        && !decision.terminal && !decision.newBackoffLevel && !decision.resetsAtMs,
      cooldownMs: 0,
    };
  }
  const connections = await getProviderConnections({ provider: resolveProviderId(provider) === "codex" ? "codex" : provider });
  const conn = connections.find(c => c.id === connectionId);
  const backoffLevel = conn?.backoffLevel || 0;
  const openCodeProvider = OPENCODE_QUOTA_PROVIDERS.has(resolveProviderId(provider));
  const openCodeThrottle = openCodeProvider && Number(status) === 429;
  const workspaceQuota = openCodeThrottle &&
    [OPENCODE_QUOTA_CODES.go, OPENCODE_QUOTA_CODES.workspaceBudget].includes(errorText?.code);
  const codexSharingQuota = resolveProviderId(provider) === "codex" && Number(status) === 429 &&
    errorText?.code === CODEX_SUBSCRIPTION_SHARING_QUOTA_CODE;
  const sharingCredential = codexSharingQuota && entitlementContext ? await getProviderConnectionById(connectionId) : null;
  if (codexSharingQuota && entitlementContext && !codexContextMatches(entitlementContext, sharingCredential)) {
    return { shouldFallback: true, cooldownMs: 0 };
  }

  if (isCodexEntitlementDenial(provider, status, errorText, model)) {
    // Legacy callers still get zero-cooldown fallback, but cannot attribute a
    // late response to whichever credentials happen to occupy this ID now.
    if (entitlementContext && entitlementContext.connectionId === connectionId) {
      const latest = await getProviderConnectionById(connectionId);
      if (codexContextMatches(entitlementContext, latest)) {
        setBounded(codexEntitlementDenials, codexEntitlementKey(latest, model, entitlementContext),
          { expiresAt: Date.now() + CODEX_ENTITLEMENT_DENIAL_MS, importRevision: entitlementContext.importRevision }, CACHE_LIMITS.codexEntitlementDenials);
      }
    }
    return { shouldFallback: true, cooldownMs: 0, entitlementDenial: true };
  }

  // GitHub premium-request exhaustion is account-wide until the next UTC month.
  const githubResetAtMs = githubMonthlyResetMs(status, errorText, provider);

  // Account-state denials fail every model on the credential identically;
  // lock the whole connection, not one model at a time.
  const accountStateDenial = isAccountStateDenial(status, errorText);

  // Google AI Ultra monthly allowance: one account-wide pool, no reset time
  // in the 429 body. Credential-wide lock on a bounded daily re-probe
  // cadence (or the caller's parsed reset when one exists) instead of
  // per-model 5-minute backoff (router-for-me/CLIProxyAPI#9104).
  const googleMonthlyAllowance = isGoogleMonthlyAllowanceDenial(status, errorText) &&
    ["antigravity", "gemini-cli", "gemini"].includes(resolveProviderId(provider));
  const googleMonthlyResetAtMs = googleMonthlyAllowance
    ? (resetsAtMs && resetsAtMs > Date.now() ? resetsAtMs : Date.now() + GOOGLE_MONTHLY_ALLOWANCE_COOLDOWN_MS)
    : null;

  // Provider-specific precise cooldown (e.g. codex usage_limit_reached resets_at) overrides backoff
  let shouldFallback, cooldownMs, newBackoffLevel;
  if (githubResetAtMs) {
    shouldFallback = true;
    cooldownMs = githubResetAtMs - Date.now();
    newBackoffLevel = 0;
  } else if (googleMonthlyResetAtMs) {
    shouldFallback = true;
    cooldownMs = googleMonthlyResetAtMs - Date.now();
    newBackoffLevel = 0;
  } else if (resetsAtMs && resetsAtMs > Date.now()) {
    shouldFallback = true;
    const now = Date.now();
    const providerId = resolveProviderId(provider);
    // OpenCode and Antigravity can report exact resets beyond the generic cap.
    cooldownMs = openCodeProvider || providerId === "antigravity"
      ? resetsAtMs - now
      : Math.min(resetsAtMs - now, MAX_RATE_LIMIT_COOLDOWN_MS);
    // Documented counters from the official Messages endpoint describe
    // exhausted windows, even when a generic retry hint is shorter.
    const anthropicReset = errorText?.anthropicResetAtMs;
    if ((providerId === "anthropic" || providerId === "claude") && Number(status) === 429 &&
        Number.isFinite(anthropicReset) && anthropicReset <= resetsAtMs) {
      cooldownMs = Math.max(cooldownMs, anthropicReset - now);
    }
    newBackoffLevel = 0;
  } else {
    ({ shouldFallback, cooldownMs, newBackoffLevel } = checkFallbackError(status, errorText, backoffLevel));
  }
  if (!shouldFallback) return { shouldFallback: false, cooldownMs: 0 };

  // Zero-cooldown fallback (model-scoped permanent errors, e.g. unentitled
  // slug or retired id): route to the next model/account without touching
  // connection health state — the credential itself is fine.
  if (!cooldownMs) return { shouldFallback: !openCodeThrottle, cooldownMs: 0 };

  const reason = describeProviderError(errorText);
  const lockUpdate = buildModelLockUpdate(githubResetAtMs || googleMonthlyResetAtMs || accountStateDenial || workspaceQuota || codexSharingQuota ? null : model, cooldownMs);

  // A revoked/invalidated OAuth credential cannot be healed by a refresh, so
  // the operator must re-auth. Surface that distinctly instead of the generic
  // "unavailable", which the dashboard renders as a temporary cooldown and
  // which is why a dead account could sit in the pool for hours unnoticed.
  const needsReauth = needsOperatorReauth(status, errorText);

  const recovery = resolveProviderId(provider) === "codex"
    ? await markRecoverableCodexQuota(connectionId, model, status, errorText, resetsAtMs, lockUpdate, entitlementContext) : {};
  if (!recovery) return { shouldFallback: true, cooldownMs: 0 };
  const update = {
    ...lockUpdate,
    ...recovery.patch,
    testStatus: needsReauth ? "needs_reauth" : "unavailable",
    lastError: reason,
    errorCode: status,
    lastErrorAt: new Date().toISOString(),
    backoffLevel: newBackoffLevel ?? backoffLevel
  };
  try {
    if (recovery.expected || sharingCredential?._writeFence) {
      await updateProviderConnection(connectionId, update, { expected: recovery.expected || sharingCredential._writeFence, expectedValues: recovery.expectedValues });
    } else {
      await updateProviderConnection(connectionId, update);
    }
  } catch (error) {
    if (error.code !== "STALE_CONNECTION_WRITE" || !(recovery.expected || sharingCredential?._writeFence)) throw error;
    return { shouldFallback: true, cooldownMs: 0 };
  }

  const lockKey = Object.keys(lockUpdate)[0];
  // Never log the raw identity: connection labels are usually the account email.
  const connName = safeAccountLabel(conn);
  log.warn("AUTH", `${connName} locked ${lockKey} for ${Math.round(cooldownMs / 1000)}s [${status}]${needsReauth ? " · NEEDS RE-AUTH" : ""}`);

  if (provider && status && reason) {
    console.error(`❌ ${provider} [${status}]: ${reason}`);
  }

  // The upstream may scope a throttle to a model, workspace or product. Another
  // key on the same route is not evidence of an independent allowance.
  return { shouldFallback: !openCodeThrottle, cooldownMs };
}

/**
 * Clear account error status on successful request.
 * - Clears modelLock_${model} (the model that just succeeded)
 * - Lazy-cleans any other expired modelLock_* keys
 * - Resets error state only if no active locks remain
 * @param {string} connectionId
 * @param {object} currentConnection - credentials object (has _connection) or raw connection
 * @param {string|null} model - model that succeeded
 */
export async function clearAccountError(connectionId, currentConnection, model = null, entitlementContext = null, { preserveNewerHealth = false } = {}) {
  if (!connectionId || connectionId === "noauth" || connectionId.startsWith(NO_AUTH_PROXY_PREFIX)) return;
  let entitlementFence;
  // Only a success from this same Codex account/import revision proves the
  // remembered denial obsolete. Other providers and stale callbacks cannot.
  if (entitlementContext) {
    if (entitlementContext.connectionId !== connectionId) return;
    const latest = await getProviderConnectionById(connectionId);
    if (!codexContextMatches(entitlementContext, latest)) return;
    entitlementFence = latest._writeFence;
    if (model && codexEntitlementDenials.size > 0) {
      const key = codexEntitlementKey(latest, model, entitlementContext);
      if (codexEntitlementDenials.get(key)?.importRevision === entitlementContext.importRevision) {
        codexEntitlementDenials.delete(key);
      }
    }
  }
  const conn = currentConnection._connection || currentConnection;
  const now = Date.now();
  const allLockKeys = Object.keys(conn).filter(k => k.startsWith("modelLock_"));

  if (!conn.testStatus && !conn.lastError && allLockKeys.length === 0) return;

  // Keys to clear: current model's lock + all expired locks
  const keysToClear = allLockKeys.filter(k => {
    if (model && getModelLockIdentity(conn.provider || currentConnection.provider, k.slice("modelLock_".length)) === getModelLockIdentity(conn.provider || currentConnection.provider, model)) return true; // equivalent succeeded route
    if (model && k === "modelLock___all") return true;    // account-level lock
    const expiry = conn[k];
    return expiry && new Date(expiry).getTime() <= now;   // expired
  });

  if (keysToClear.length === 0 && conn.testStatus !== "unavailable" && !conn.lastError) return;

  // Check if any active locks remain after clearing
  const remainingActiveLocks = allLockKeys.filter(k => {
    if (keysToClear.includes(k)) return false;
    const expiry = conn[k];
    return expiry && new Date(expiry).getTime() > now;
  });

  const clearObj = Object.fromEntries(keysToClear.map(k => [k, null]));

  // Only reset error state if no active locks remain
  if (remainingActiveLocks.length === 0) {
    Object.assign(clearObj, {
      testStatus: "active",
      lastError: null,
      errorCode: null,
      lastErrorAt: null,
      backoffLevel: 0
    });
  }

  try {
    if (preserveNewerHealth) {
      // A long-running stream may finish after a different request or an
      // operator adds a newer cooldown. Compare the entire observed lock set
      // and health fields inside the write transaction before resetting them.
      const fields = ["provider", "isActive", "testStatus", "lastError", "errorCode", "lastErrorAt", "rateLimitedUntil", "backoffLevel"];
      const updated = await updateProviderConnection(connectionId, clearObj, {
        expected: entitlementFence ?? currentConnection._healthWriteFence,
        expectedValues: Object.fromEntries(fields.map(key => [key, conn[key]])),
        expectedModelLocks: Object.fromEntries(allLockKeys.map(key => [key, conn[key]])),
      });
      return Boolean(updated);
    }
    await updateProviderConnection(connectionId, clearObj, entitlementContext ? { expected: entitlementFence } : undefined);
  } catch (error) {
    // The transaction fence also covers an import/re-auth committed after the
    // row read above. A stale accounting callback must not fail a valid answer.
    if ((!entitlementContext && !preserveNewerHealth) || error?.code !== "STALE_CONNECTION_WRITE") throw error;
    if (preserveNewerHealth) return false;
  }
}

/**
 * Extract API key from request headers
 */
export function extractApiKey(request) {
  // Check Authorization header first
  const authHeader = request.headers.get("Authorization");
  if (authHeader?.startsWith("Bearer ")) {
    return authHeader.slice(7);
  }

  // Check Anthropic x-api-key header
  const xApiKey = request.headers.get("x-api-key");
  if (xApiKey) {
    return xApiKey;
  }

  return null;
}

/**
 * Validate API key (optional - for local use can skip)
 */
export async function isValidApiKey(apiKey) {
  if (!apiKey) return false;
  return await validateApiKey(apiKey);
}
