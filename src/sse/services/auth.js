import { supportsQuotaCaps } from "@/shared/utils/quotaCaps.js";
import { admissionModel, hasAccountModelAllowlist, isConnectionModelEnabled, routableAccount } from "@/shared/utils/enabledModels.js";
import { nativeProfilesOnly, nativeProfileAllows } from "open-sse/services/nativeProfileGuard.js";
import { chooseRoundRobin, chooseStickyAccount, leastBusyAccounts } from "./accountLoad.js";
import { CODEX_USAGE_LIMIT_CODE, codexQuotaCode } from "open-sse/utils/codexQuota.js";
import { CLAUDE_SHARED_QUOTA } from "open-sse/utils/anthropicRateLimits.js";
import { getProviderConnections, getProviderConnectionById, validateApiKey, updateProviderConnection, getSettings, getProxyPools } from "@/lib/localDb";
import { createHash } from "node:crypto";
import { getDbImportGeneration } from "@/lib/db/helpers/importGeneration.js";
import { capComputedCooldown } from "open-sse/config/runtimeConfig.js";
import { resolveConnectionProxyConfig, pickProxyPoolId } from "@/lib/network/connectionProxy";
import { formatRetryAfter, checkFallbackError, classifyAvailabilityError, isRequestValidationError, createModelLockReader, getModelLockIdentity, MODEL_LOCK_ALL, buildModelLockUpdate, needsOperatorReauth, isAccountStateDenial, isGoogleMonthlyAllowanceDenial } from "open-sse/services/accountFallback.js";
import { EXHAUSTED_QUOTA, MAX_RATE_LIMIT_COOLDOWN_MS, TRANSIENT_COOLDOWN_MS, GOOGLE_MONTHLY_ALLOWANCE_COOLDOWN_MS, CODEX_ENTITLEMENT_DENIAL_MS, CODEX_ENTITLEMENT_DENIAL_TEXT, CODEX_SUBSCRIPTION_SHARING_QUOTA_CODE, OPENCODE_QUOTA_CODES, OPENCODE_QUOTA_PROVIDERS } from "open-sse/config/errorConfig.js";
import { resolveProviderId, FREE_PROVIDERS } from "@/shared/constants/providers.js";
import { safeAccountLabel, redactAccountName } from "@/shared/utils/accountRedaction.js";
import { setBounded, CACHE_LIMITS } from "open-sse/utils/boundedCache.js";
import { redactClientDiagnostic } from "open-sse/utils/clientErrors.js";
import { getAntigravityModelQuota, getAntigravityQuotaCache } from "./antigravityQuota.js";
import { getClaudeUsage } from "open-sse/services/usage/claude.js";
import { getGlmUsage } from "open-sse/services/usage/glm.js";
import { getOllamaUsage } from "open-sse/services/usage/ollama.js";
import { CLAUDE_ACCESS } from "open-sse/services/claudeAccountPolicy.js";
import { recordClaudeAccessFailure } from "./claudeConnectionState.js";
import { getCodexUsage } from "open-sse/services/usage/codex.js";
import {
  accountDeadline,
  accountTierError,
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
import { getCodexQuotaRecoveryTargets, hasCodexUsageLimit, markRecoverableCodexQuota, recoverCodexQuotaLocks } from "./codexQuotaRecovery.js";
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

function getQuotaCache(ttlMs, provider, connection, proxy, proxyOptions, observations, importRevision, lookupOnly) {
  const key = createHash("sha256").update(JSON.stringify([
    codexDatabaseScope, syncQuotaSnapshotGeneration(), importRevision, provider, connection.id,
    codexCredentialIdentity(connection), connection.projectId,
    connection.providerSpecificData, proxy.proxyPoolId ?? null, proxyOptions, ttlMs,
  ])).digest("hex");
  // A large pool can cycle through the bounded cache while a selector waits.
  // Keep its own witness if no newer cache for this exact scope exists.
  let cache = quotaSnapshotCaches.get(key) ?? observations?.get(key)?.cache;
  if (lookupOnly) return { key, cache };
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
  glm: (token, proxyOptions, opts, connection) => getGlmUsage(connection.apiKey || token, "glm", proxyOptions, opts),
  "glm-cn": (token, proxyOptions, opts, connection) => getGlmUsage(connection.apiKey || token, "glm-cn", proxyOptions, opts),
  ollama: (token, proxyOptions, opts, connection) => getOllamaUsage(connection.apiKey || token, connection.providerSpecificData || null, proxyOptions, opts),
};

// Timing out a waiter does not stop a transport that ignores AbortSignal
// or its deadline. Keep ownership until the actual operation settles,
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
  if (provider === "codex") {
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

async function getConnectionQuotaCache(ttlMs, provider, connection, observations, importRevision, lookupOnly = false) {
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
  return { ...getQuotaCache(ttlMs, provider, connection, proxy, proxyOptions, observations, importRevision, lookupOnly),
    proxy, proxyOptions, ttlMs, importRevision };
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
          const current = latest?.provider === provider && (target.importRevision == null
            || target.importRevision === latest._writeFence?.importRevision)
            && await getConnectionQuotaCache(ttlMs, provider, latest, null, target.importRevision);
          if (generation !== getDbImportGeneration() || current?.key !== key) {
            throw new Error("Observed credential was superseded");
          }
          claudeAccessFailure ??= reason;
          // The quota read belongs to all waiters, never to just the first HTTP request.
          await recordClaudeAccessFailure(connection.id, reason, latest._writeFence && { ...latest._writeFence, signal: budget });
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

function allowsRoute(connection, provider, model) {
  return !hasAccountModelAllowlist(provider) || isConnectionModelEnabled(connection, provider, model);
}

// A normal success should not write SQLite just to order another in-flight
// attempt. Keep bounded process-local high-water marks, not pending requests,
// tokens or caller model strings. An evicted witness cannot authorize a write.
const outcomes = globalThis[Symbol.for("kitsunerouter.accountOutcomes.v1")] ??= { next: 0, scopes: new Map() };
const HEALTH_FIELDS = ["provider", "isActive", "testStatus", "lastError", "errorCode", "lastErrorAt", "rateLimitedUntil", "backoffLevel"];
const healthDigest = (row, patch) => createHash("sha256").update(JSON.stringify(
  HEALTH_FIELDS.map(key => patch && Object.hasOwn(patch, key) ? patch[key] : row[key]),
)).digest("hex");

const scopeKey = identity => createHash("sha256").update(JSON.stringify(identity)).digest("hex");
const accountScopeKey = (snapshot, row) => scopeKey([codexDatabaseScope, snapshot.importRevision, row.provider, row.id, row.credentialEpoch]);
const routeScopeKey = (accountKey, provider, model) => scopeKey([accountKey, getModelLockIdentity(provider, model)]);

function outcomeScope(key) {
  const scope = outcomes.scopes.get(key) || { key, last: 0, success: 0, failure: 0 };
  setBounded(outcomes.scopes, key, scope, CACHE_LIMITS.usageCache * 2);
  return scope;
}

function startAccountAttempt(snapshot, connection, model, target, quotaScope, signal, selectedPolicy) {
  const { provider, id } = connection;
  const generation = getDbImportGeneration();
  const order = ++outcomes.next;
  const account = outcomeScope(accountScopeKey(snapshot, connection));
  const observedWriter = account.writer;
  const route = outcomeScope(routeScopeKey(account.key, provider, model));
  const current = (whole = false) => !signal?.aborted && generation === getDbImportGeneration()
    && outcomes.scopes.get(account.key) === account && outcomes.scopes.get(route.key) === route
    && order >= route.last && order >= account.last && (!whole || order >= account.success);
  return {
    ...snapshot, connection, original: connection, model, target, quotaScope, signal, current,
    record(kind, until, cause) {
      if (!current(kind === "account")) return false;
      route.last = order;
      route.until = until;
      route.cause = cause;
      if (kind === "account") {
        account.last = order;
        account.until = until;
        account.cause = cause;
      }
      if (kind === "success") account.success = Math.max(account.success, order);
      else if (until) account.failure = Math.max(account.failure, order);
      return true;
    },
    priorFailure(whole, until) {
      const scope = whole ? account : route;
      return scope.last < order && scope.until === until;
    },
    newerFailure: () => account.failure > order,
    // Only our own intervening health writes can explain changed fields.
    // A matching message alone is not evidence that a diagnosis is ours.
    recognizes(row) {
      return account.writer && account.writer !== observedWriter && account.writer === healthDigest(row);
    },
    wrote(current, patch) {
      account.writer = healthDigest(current, patch);
      return patch;
    },
    async live() {
      if (!current()) return false;
      if (connection.providerSpecificData?.proxyPoolId
        && !sameProxy(await resolveConnectionProxyConfig(connection.providerSpecificData), selectedPolicy)) return false;
      if (snapshot.isCurrent()) return current();
      const latest = await getProviderConnectionById(id);
      return current() && latest?._writeFence?.importRevision === this.importRevision
        && latest.credentialEpoch === this.connection.credentialEpoch && latest.provider === provider
        && routableAccount(latest) && allowsRoute(latest, provider, target)
        && CREDENTIAL_FIELDS.every(field => latest[field] === this.connection[field])
        && JSON.stringify(latest.providerSpecificData) === JSON.stringify(this.connection.providerSpecificData);
    },
  };
}

const PROXY_FIELDS = ["connectionProxyEnabled", "connectionProxyUrl", "connectionNoProxy", "vercelRelayUrl", "strictProxy"];
const CREDENTIAL_FIELDS = ["authType", "apiKey", "accessToken", "refreshToken", "idToken", "projectId"];

function sameProxy(proxy, selected) {
  return (proxy.proxyPoolId || null) === selected.connectionProxyPoolId
    && PROXY_FIELDS.every(field => (proxy[field] ?? "") === (selected[field] ?? ""));
}

// Proactive refresh, project verification and reactive OAuth retries can all
// outlive admission. Re-read changed state, while retaining the original
// observed health and order. Never adopt a new network policy mid-attempt.
export async function revalidateAccountAdmission(selected, credentials, model) {
  const fence = selected._healthWriteFence;
  if (!fence) return true;
  const { original, target, quotaScope } = fence;
  const { id, provider, providerSpecificData: policy } = original;
  if (fence.signal?.aborted) return false;
  if (policy?.proxyPoolId) {
    // Resolve the selected pool first: a lock or deactivation committed
    // during that await must participate in the final row check below.
    const proxy = await resolveConnectionProxyConfig(policy);
    if (!sameProxy(proxy, selected.providerSpecificData)) return false;
  }
  const latest = fence.isCurrent() ? original : await getProviderConnectionById(id);
  if (fence.signal?.aborted || !latest || !routableAccount(latest)
    || latest.provider !== provider || latest.credentialEpoch !== original.credentialEpoch
    || (latest !== original && latest._writeFence?.importRevision !== fence.importRevision)
    || CREDENTIAL_FIELDS.some(field => latest[field] !== credentials[field])
    || !allowsRoute(latest, provider, target)) return false;

  if (latest !== original) {
    if (JSON.stringify(latest.quotaCaps) !== JSON.stringify(original.quotaCaps)) return false;
    for (const field of ["workspaceId", "chatgptAccountId", "accountId", "baseUrl", "proxyPoolId"]) {
      if (latest.providerSpecificData?.[field] !== policy?.[field]) return false;
    }
    // Refresh may persist the already resolved fields. A third policy
    // belongs to a subsequent selection, never to this in-flight request.
    if (PROXY_FIELDS.some(field => latest.providerSpecificData?.[field] !== policy?.[field]
      && latest.providerSpecificData?.[field] !== selected.providerSpecificData[field])) return false;
  }

  const now = Date.now();
  const route = fence.model ?? model;
  if (fence.signal?.aborted || accountDeadline(latest, now) || createModelLockReader(provider, route)(latest, now)
    || (target && target !== route && createModelLockReader(provider, target)(latest, now))) return false;
  if (provider === "antigravity"
    && getAntigravityModelQuota(getAntigravityQuotaCache().get(id), target, now, latest, fence.importRevision)?.remainingPercentage === 0) return false;
  if (quotaScope) {
    const cache = quotaSnapshotCaches.get(quotaScope.key) ?? quotaScope.cache;
    const snapshot = cache.get(quotaScope.key);
    const age = now - snapshot?.fetchedAt;
    const usable = age >= 0 && age < Math.max(quotaScope.ttlMs, DEFAULT_STALE_OK_MS);
    if (hasCaps(provider, latest) && (!usable || latest.accessToken !== original.accessToken
      || evaluateQuotaCaps(provider, latest.quotaCaps, snapshot?.usage, target, now).blocked)) return false;
    if (usable && snapshot?.usage && normalizeQuotasToSnapshot(provider, snapshot.usage, target, now).blockingExhausted) return false;
  }
  fence.connection = latest;
  return true;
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
  const clamp = value => redactClientDiagnostic(value).replace(/\s+/g, " ").slice(0, 100) || "Provider error";
  if (typeof errorText === "string") return clamp(errorText);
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

// lastError/errorCode describe the whole row, not necessarily this lock.
// A simultaneous failure on another model can own the visible diagnosis.
// Only a matching attempt witness or fenced receipt can establish a usage reset.
function lockCause(snapshot, connection, model, lockUntil) {
  if (snapshot.importRevision != null) {
    const account = accountScopeKey(snapshot, connection);
    const key = connection[MODEL_LOCK_ALL] === lockUntil ? account : routeScopeKey(account, connection.provider, model);
    const witness = outcomes.scopes.get(key);
    if (witness?.until === lockUntil && witness.cause) {
      // Replacing a lock with the same timestamp still invalidates its
      // recovery evidence in SQLite. Never transfer the old usage verdict.
      const { evidenceKey, nonce } = witness.cause;
      if (!witness.cause.usageLimit || (evidenceKey ? connection[evidenceKey]?.nonce === nonce
        : outcomes.scopes.get(account)?.writer === healthDigest(connection))) return witness.cause;
    }
    if (key !== account && hasCodexUsageLimit(connection, model, lockUntil, snapshot.importRevision)) {
      return { kind: "quota", usageLimit: true };
    }
  }
  return classifyAvailabilityError(connection.errorCode, connection.lastError);
}

function describeCooldowns(blocked, snapshot, provider, model, lockModel, tierRequest) {
  let quota = false;
  let capacity = false;
  let allQuota = true;
  let allUsageLimits = true;
  let canAwaitOpening = true;
  let earliest;
  let tierError;
  let eligible = false;
  for (const entry of blocked) {
    const { connection, until, lockUntil } = entry;
    // Eligibility on dispatch stays with the core. Do not advertise an
    // earlier recovery from a locked seat that cannot serve the selected tier.
    const denied = accountTierError(provider, model, tierRequest, connection);
    if (denied) {
      tierError ??= denied;
      continue;
    }
    eligible = true;
    if (until && (!earliest || until < earliest.until)) earliest = entry;
    const cause = lockUntil && Date.parse(lockUntil) === until
      ? lockCause(snapshot, connection, lockModel, lockUntil) : null;
    const kind = entry.unknown || (connection.pausedUntil && new Date(connection.pausedUntil).getTime() === until)
      ? null : cause ? cause.kind : "quota";
    quota ||= kind === "quota";
    capacity ||= kind === "capacity";
    allQuota &&= kind === "quota";
    canAwaitOpening &&= until > 0 && (kind === "quota" || kind === "capacity");
    allUsageLimits &&= cause?.usageLimit === true;
  }
  if (!eligible) return tierError ? { serviceTierError: tierError } : null;
  const retryAfter = earliest ? new Date(earliest.until).toISOString() : null;
  return {
    allRateLimited: true,
    retryAfter,
    retryAfterHuman: retryAfter ? formatRetryAfter(retryAfter) : "",
    lastError: earliest?.connection.lastError || null,
    lastErrorCode: allQuota ? 429 : 503,
    ...(quota && capacity && { mixedCooldown: true }),
    ...(canAwaitOpening && earliest && { canAwaitOpening: true }),
    ...(allQuota && allUsageLimits && earliest && { usageLimitResetMs: earliest.until }),
  };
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
      if (nativeProfilesOnly() || options?.probeOnly) return null;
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

    const target = admissionModel(providerId, model, options?.thinkingIntent);
    // Search has a capability-specific lock in addition to the grounding
    // model's eligibility. Chat uses the actual tier selected by the registry.
    const lockModel = options?.lockModel ?? target;
    const snapshot = {};
    let codexScope;
    const readConnections = async () => {
      codexScope = providerId === "codex" ? Object.freeze({ database: codexDatabaseScope, generation: getDbImportGeneration() }) : null;
      const rows = await getProviderConnections({ provider: providerId, isActive: true }, snapshot);
      const profilesOnly = nativeProfilesOnly();
      const eligible = rows.filter(row => routableAccount(row)
        && (!options?.requiredConnectionId || row.id === options.requiredConnectionId)
        && (!options?.probeOnly || !hasCaps(providerId, row))
        && (!profilesOnly || (nativeProfileAllows(providerId, row.id, model, options?.service)
          && (target === model || nativeProfileAllows(providerId, row.id, target, options?.service))))
        && allowsRoute(row, providerId, target));
      return codexScope ? restrictCodexRequestPool(eligible, excludeSet) : eligible;
    };
    const readLock = createModelLockReader(providerId, lockModel);
    const readTargetLock = target && target !== lockModel ? createModelLockReader(providerId, target) : null;
    const readModelLock = (connection, now) => {
      const scoped = readLock(connection, now);
      const resolved = readTargetLock?.(connection, now);
      return resolved && (!scoped || resolved > scoped) ? resolved : scoped;
    };
    const quotaGeneration = getDbImportGeneration();
    let connections = await readConnections();
    let selectionSettings;
    let quotaScopes;
    const observations = new Map();
    if (connections.length && Object.hasOwn(USAGE_FETCHERS, providerId)) {
      selectionSettings = await getSettings();
      const ttlMs = getQuotaTtl(selectionSettings, providerId);
      const now = Date.now();
      const candidates = connections.filter(conn =>
        (ttlMs !== null || hasCaps(providerId, conn)) && canProbeQuota(providerId, conn) && !excludeSet.has(conn.id)
        && !accountDeadline(conn, now) && !readModelLock(conn, now));
      quotaScopes = new Map();
      const targets = [];
      for (const connection of candidates) {
        if (options?.signal?.aborted) return null;
        const scope = await getConnectionQuotaCache(ttlMs, providerId, connection, observations, snapshot.importRevision);
        quotaScopes.set(connection.id, scope);
        const cached = scope.cache.get(scope.key);
        const age = cached && Date.now() - cached.fetchedAt;
        if (hasCaps(providerId, connection) || !cached || age < 0 || age >= ttlMs) {
          // Join at discovery, not after the first four workers finish: an
          // overlapping zero-TTL probe may already have settled by then.
          targets.push({ ...scope, connection, pending: scope.cache.getInFlight(scope.key) });
        } else if (cached.claudeAccessFailure) {
          return options?.surfaceClaudeAccessFailure === true ? { claudeAccessFailure: cached.claudeAccessFailure } : null;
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
      const quota = antigravityQuotaCache ? getAntigravityModelQuota(antigravityQuotaCache.get(c.id), target, selectionTime, c, snapshot.importRevision) : null;
      const quotaUntil = quota?.remainingPercentage === 0 ? Date.parse(quota.resetAt) : 0;
      const accountUntil = accountDeadline(c, selectionTime);
      const until = Math.max(lockUntil ? Date.parse(lockUntil) : 0, quotaUntil, accountUntil);
      if (until) blocked.push({ connection: c, until, lockUntil });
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
        const scope = await getConnectionQuotaCache(ttlMs, providerId, connection, null, connection._writeFence?.importRevision);
        signal.throwIfAborted();
        const usage = await getCodexUsage(connection.accessToken, scope.proxyOptions, { recoveryAccountId, signal, force: true });
        if (scope.proxy.proxyPoolId) {
          signal.throwIfAborted();
          const current = await getConnectionQuotaCache(ttlMs, providerId, connection, null, scope.importRevision);
          if (current.key !== scope.key) return { scope, usage: null };
        }
        return { scope, usage };
      });
      if (options?.signal?.aborted) return null;
      if (!recovered.length && (!snapshot.isCurrent || snapshot.isCurrent())) return unavailable;
      for (const item of recovered) {
        item.scope.cache.set(item.scope.key, { usage: item.usage, fetchedAt: Date.now() });
      }
      return selectProviderCredentials(provider, excludeSet, model, options, false);
    };

    const settings = selectionSettings ?? (availableConnections.length || Object.hasOwn(USAGE_FETCHERS, providerId) ? await getSettings() : null);
    const ttlMs = getQuotaTtl(settings, providerId);
    const lockedCount = blocked.length;
    const providerOverride = settings?.providerStrategies?.[providerId];
    const strategy = providerOverride?.fallbackStrategy || settings?.fallbackStrategy || "auto";
    const sessionKey = strategy === "session-sticky" && (options?.sessionKey || preferredConnectionId);
    let selectable = availableConnections;
    if (availableConnections.length && (ttlMs !== null || availableConnections.some(conn => hasCaps(providerId, conn)))) {
      if (!quotaScopes) {
        // Resolve current transport scopes before evaluating any evidence;
        // awaiting a later proxy lookup can let a newer probe supersede it.
        quotaScopes = new Map();
        for (const conn of availableConnections) {
          if ((ttlMs === null && !hasCaps(providerId, conn)) || !canProbeQuota(providerId, conn)) continue;
          const scope = await getConnectionQuotaCache(ttlMs, providerId, conn, observations, snapshot.importRevision);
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
            blocked.push({ connection: conn, until: result.resetAt ? Date.parse(result.resetAt) : 0, unknown: result.unknown });
            log.info("AUTH", result.unknown ? "Quota cap could not be verified" : "Quota cap reached");
            continue;
          }
        }
        const snap = snapshot && now >= snapshot.fetchedAt && now - snapshot.fetchedAt < Math.max(ttlMs, DEFAULT_STALE_OK_MS)
          ? normalizeQuotasToSnapshot(providerId, snapshot.usage, model, now) : null;
        if (snap?.blockingExhausted) {
          blocked.push({ connection: conn, until: snap.blockingResetAt ? Date.parse(snap.blockingResetAt) : 0 });
          log.info(
            "AUTH",
            `${provider} | skip ${conn.id?.slice(0, 8)} — blocking quota exhausted`,
          );
          continue;
        }
        annotated.push({ ...conn, _quotaSnapshot: snap });
      }
      if (annotated.length > 0) {
        selectable = ttlMs === null || sessionKey ? annotated : sortConnectionsByRemaining(annotated);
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
      // A pause/lock can arrive after a longer measured exhaustion. Consult
      // only an existing observation with the same grant and proxy. Never
      // probe a locked account here, or use previous headroom for admission.
      if (quotaSnapshotCaches.size && Object.hasOwn(USAGE_FETCHERS, providerId)) {
        for (let i = 0; i < lockedCount; i++) {
          const entry = blocked[i];
          const conn = entry.connection;
          const strict = hasCaps(providerId, conn);
          if ((!strict && ttlMs === null) || !canProbeQuota(providerId, conn)) continue;
          const scope = await getConnectionQuotaCache(ttlMs, providerId, conn, observations, snapshot.importRevision, true);
          if (options?.signal?.aborted) return null;
          const cached = scope.cache?.get(scope.key);
          const age = selectionTime - cached?.fetchedAt;
          if (!cached?.usage || !(age >= 0 && age < Math.max(ttlMs, DEFAULT_STALE_OK_MS))) continue;
          const cap = strict && evaluateQuotaCaps(providerId, conn.quotaCaps, cached.usage, model, selectionTime);
          const reset = cap?.blocked ? cap.resetAt : normalizeQuotasToSnapshot(providerId, cached.usage, model, selectionTime).blockingResetAt;
          if (reset) entry.until = Math.max(entry.until, Date.parse(reset));
        }
      }
      const unavailable = describeCooldowns(blocked, snapshot, providerId, model, lockModel, options?.tierRequest);
      if (!unavailable?.allRateLimited) return unavailable;
      log.warn("AUTH", `${provider} | accounts blocked for ${model || "all"} (${unavailable.retryAfterHuman || "no known deadline"})`);
      return await recoverIfExhausted(unavailable);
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
    if (connection) {
      // An eligible retry or explicit pin precedes every balancing strategy.
    } else if (strategy === "session-sticky") {
      connection = chooseStickyAccount(selectable, sessionKey);
      await updateProviderConnection(connection.id, {
        lastUsedAt: new Date().toISOString(),
      });
      log.debug("AUTH", `${providerId} | session-sticky → ${connection.id?.slice(0, 8)} (key ${sessionKey ? "set" : "empty"})`);
    } else if (strategy === "round-robin") {
      const stickyLimit = providerOverride?.stickyRoundRobinLimit || settings.stickyRoundRobinLimit || 3;

      const selection = chooseRoundRobin(providerId, selectable, stickyLimit);
      connection = selection.connection;
      await updateProviderConnection(connection.id, {
        lastUsedAt: selection.lastUsedAt, consecutiveUseCount: selection.consecutiveUseCount,
      });
    } else {
      // Default: fill-first (quota-aware reorder when enabled; else DB priority)
      connection = selectable[0];
    }

    // All candidates are read-only. Give the caller only its own selected row
    // and nested metadata, isolated from SQLite's shared snapshot.
    const observed = connection;
    connection = structuredClone(connection);
    const quotaScope = quotaScopes?.get(connection.id);
    const resolvedProxy = quotaScope?.proxy ?? await resolveConnectionProxyConfig(connection.providerSpecificData || {});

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
    if (options?.signal?.aborted) return null;
    if (snapshot.importRevision != null) Object.defineProperty(selected, "_healthWriteFence", {
      value: startAccountAttempt(snapshot, observed, lockModel, target, quotaScope, options?.signal, selected.providerSpecificData),
    });
    // Reserve inside the provider lock, before the next waiter can select.
    options?.accountLoad?.reserve(providerId, connection.id, options.signal, strategy === "least-loaded");
    return selected;
  } finally {
    mutex?.release();
  }
}

// Called synchronously inside the SQLite write transaction. Time and text
// alone cannot distinguish two failures arriving in the same millisecond.
function resolveFailure(current, patch, fence, lockKey, lockUpdate, whole, model, cause) {
  if (!routableAccount(current) || !fence.current(whole)) return null;
  const now = Date.now();
  const until = patch[lockKey];
  const prior = current[lockKey];
  const previousAttempt = prior && fence.priorFailure(whole, prior);
  if (accountDeadline(current, now)
    || (new Date(prior).getTime() > now && (!previousAttempt || Date.parse(prior) >= Date.parse(until)))
    || (!previousAttempt && createModelLockReader(current.provider, whole ? null : model)(current, now))) return null;

  const changed = HEALTH_FIELDS.some(key => current[key] !== fence.original[key]);
  const external = changed && !fence.recognizes(current);
  if (external && !Object.keys(current).some(key => key !== lockKey
    && key.startsWith("modelLock_") && new Date(current[key]).getTime() > now)) return null;
  if (!fence.record(whole ? "account" : "model", until, cause)) return null;
  if (patch.testStatus !== "needs_reauth" && (fence.newerFailure() || external)) return lockUpdate;
  return fence.wrote(current, patch);
}

/**
 * Apply a model cooldown, or a credential-wide gate for an explicit account denial.
 * @param {string} connectionId
 * @param {number} status - HTTP status code from upstream
 * @param {string} errorText
 * @param {string|null} provider
 * @param {string|null} model - The specific model that triggered the error
 * @returns {{ shouldFallback: boolean, cooldownMs: number, entitlementDenial?: boolean }}
 */
export async function markAccountUnavailable(connectionId, status, errorText, provider = null, model = null, resetsAtMs = null, entitlementContext = null, healthFence = null) {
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
  const providerId = resolveProviderId(provider);
  const observed = healthFence ?? {};
  const conn = healthFence?.connection ?? (await getProviderConnections({ provider: providerId }, observed)).find(c => c.id === connectionId);
  const backoffLevel = conn?.backoffLevel || 0;
  const openCodeProvider = OPENCODE_QUOTA_PROVIDERS.has(providerId);
  const openCodeThrottle = openCodeProvider && Number(status) === 429;
  const stale = { shouldFallback: !openCodeThrottle, cooldownMs: 0 };
  if (healthFence?.signal?.aborted) return { shouldFallback: false, cooldownMs: 0 };
  if (healthFence?.model) model = healthFence.model;
  const stalePolicy = healthFence?.original.providerSpecificData?.proxyPoolId && !await healthFence.live();
  const workspaceQuota = openCodeThrottle &&
    [OPENCODE_QUOTA_CODES.go, OPENCODE_QUOTA_CODES.workspaceBudget].includes(errorText?.code);
  const codexSharingQuota = resolveProviderId(provider) === "codex" && Number(status) === 429 &&
    errorText?.code === CODEX_SUBSCRIPTION_SHARING_QUOTA_CODE;
  const codexLimit = providerId === "codex" && Number(status) === 429 && codexQuotaCode(errorText) === CODEX_USAGE_LIMIT_CODE;
  const sharingCredential = codexSharingQuota && entitlementContext ? await getProviderConnectionById(connectionId) : null;
  if (codexSharingQuota && entitlementContext && !codexContextMatches(entitlementContext, sharingCredential)) {
    return { shouldFallback: true, cooldownMs: 0 };
  }

  if (isCodexEntitlementDenial(provider, status, errorText, model)) {
    // Legacy callers still get zero-cooldown fallback, but cannot attribute a
    // late response to whichever credentials happen to occupy this ID now.
    if (!stalePolicy && entitlementContext && entitlementContext.connectionId === connectionId) {
      const latest = await getProviderConnectionById(connectionId);
      if (codexContextMatches(entitlementContext, latest) && routableAccount(latest)
        && (!healthFence || (latest.credentialEpoch === conn.credentialEpoch && healthFence.record("hint")))) {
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
  const now = Date.now();
  if (githubResetAtMs) {
    shouldFallback = true;
    cooldownMs = githubResetAtMs - now;
    newBackoffLevel = 0;
  } else if (googleMonthlyResetAtMs) {
    shouldFallback = true;
    cooldownMs = googleMonthlyResetAtMs - now;
    newBackoffLevel = 0;
  } else if (Number.isFinite(resetsAtMs) && resetsAtMs <= 8.64e15 && resetsAtMs > now) {
    shouldFallback = true;
    // A confirmed Codex weekly allowance can outlast a temporary rate limit.
    // Larger or malformed intervals must not turn into a persistent lock.
    const weekly = codexLimit && resetsAtMs - now <= 8 * 24 * 60 * 60_000;
    cooldownMs = weekly || openCodeProvider || providerId === "antigravity"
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
    const decision = checkFallbackError(status, errorText, backoffLevel);
    ({ shouldFallback, cooldownMs, newBackoffLevel } = decision);
    // Apply the operator ceiling to the calculated ladder and ordinary 5xx
    // only. Never shorten explicit reset dates or an access/billing decision.
    if (!decision.terminal && !decision.resetsAtMs && (Number(status) === 429 || Number(status) >= 500) &&
        (newBackoffLevel || cooldownMs === TRANSIENT_COOLDOWN_MS) && classifyAvailabilityError(status, errorText).kind !== "billing") {
      cooldownMs = capComputedCooldown(cooldownMs);
    }
  }
  if (!shouldFallback) return { shouldFallback: false, cooldownMs: 0 };

  // Zero-cooldown fallback (model-scoped permanent errors, e.g. unentitled
  // slug or retired id): route to the next model/account without touching
  // connection health state — the credential itself is fine.
  if (!cooldownMs) return stale;
  if (healthFence && (stalePolicy || conn.id !== connectionId || conn.provider !== providerId || !healthFence.current())) return stale;
  if ((conn && !routableAccount(conn)) || (!conn && observed.importRevision != null)) return stale;

  const reason = describeProviderError(errorText);
  const sharedClaudeWindow = providerId === "claude" && Number(status) === 429 &&
    errorText?.[CLAUDE_SHARED_QUOTA] > now && errorText[CLAUDE_SHARED_QUOTA] <= now + cooldownMs;
  const whole = !model || !!(githubResetAtMs || googleMonthlyResetAtMs || accountStateDenial || workspaceQuota ||
    codexSharingQuota || sharedClaudeWindow);
  const lockUpdate = buildModelLockUpdate(whole ? null : model, cooldownMs, now);
  const lockKey = Object.keys(lockUpdate)[0];
  const cause = healthFence && {
    kind: classifyAvailabilityError(status, errorText).kind,
    usageLimit: Number(status) === 429 && resetsAtMs === now + cooldownMs && (codexLimit ||
      (providerId === "openai" && errorText?.code === "insufficient_quota") ||
      (errorText?.[EXHAUSTED_QUOTA] === true && cooldownMs < MAX_RATE_LIMIT_COOLDOWN_MS)),
  };

  // A revoked/invalidated OAuth credential cannot be healed by a refresh, so
  // the operator must re-auth. Surface that distinctly instead of the generic
  // "unavailable", which the dashboard renders as a temporary cooldown and
  // which is why a dead account could sit in the pool for hours unnoticed.
  const needsReauth = needsOperatorReauth(status, errorText);

  const recovery = resolveProviderId(provider) === "codex"
    ? await markRecoverableCodexQuota(connectionId, model, status, errorText, resetsAtMs, lockUpdate, entitlementContext) : {};
  if (!recovery) return { shouldFallback: true, cooldownMs: 0 };
  if (cause?.usageLimit && recovery.patch) {
    const [evidenceKey] = Object.keys(recovery.patch);
    cause.evidenceKey = evidenceKey;
    cause.nonce = recovery.patch[evidenceKey].nonce;
  }
  const update = {
    ...lockUpdate,
    ...recovery.patch,
    testStatus: needsReauth ? "needs_reauth" : "unavailable",
    lastError: reason,
    errorCode: status,
    lastErrorAt: new Date().toISOString(),
    backoffLevel: newBackoffLevel ?? backoffLevel
  };
  const expected = healthFence ?? recovery.expected ?? sharingCredential?._writeFence
    ?? (observed.importRevision != null ? { importRevision: observed.importRevision, connection: conn } : null);
  try {
    if (expected) {
      const updated = await updateProviderConnection(connectionId, update, {
        expected, expectedValues: recovery.expectedValues,
        resolveHealth: (current, patch) => {
          if (healthFence) return resolveFailure(current, patch, healthFence, lockKey,
            recovery.patch ? { ...lockUpdate, ...recovery.patch } : lockUpdate, whole, model, cause);
          if (!routableAccount(current) || accountDeadline(current, Date.now())
            || createModelLockReader(providerId, whole ? null : model)(current)) return null;
          return patch;
        },
      });
      if (!updated) return stale;
    } else {
      await updateProviderConnection(connectionId, update);
    }
  } catch (error) {
    if (error.code !== "STALE_CONNECTION_WRITE" || !expected) throw error;
    return stale;
  }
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
 * - Reclaim expired cooldowns from the admitted snapshot only.
 * - A live model or account lock is never disproved by an overlapping success.
 * @param {string} connectionId
 * @param {object} currentConnection - credentials object (has _connection) or raw connection
 * @param {string|null} model - model that succeeded
 */
export async function clearAccountError(connectionId, currentConnection, model = null, entitlementContext = null, { preserveNewerHealth = false } = {}) {
  if (!connectionId || connectionId === "noauth" || connectionId.startsWith(NO_AUTH_PROXY_PREFIX)) return;
  const healthFence = currentConnection._healthWriteFence;
  if (healthFence) {
    if (healthFence.connection.id !== connectionId) return false;
    if ((healthFence.original.providerSpecificData?.proxyPoolId || healthFence.original.provider === "antigravity")
      && !await healthFence.live()) return false;
    if (!healthFence.record("success")) return false;
  }
  let entitlementFence;
  // Only a success from this same Codex account/import revision proves the
  // remembered denial obsolete. Other providers and stale callbacks cannot.
  if (entitlementContext) {
    if (entitlementContext.connectionId !== connectionId) return false;
    const latest = await getProviderConnectionById(connectionId);
    if (!codexContextMatches(entitlementContext, latest) || !routableAccount(latest)
      || (healthFence && (!healthFence.current() || latest.credentialEpoch !== healthFence.connection.credentialEpoch))) return false;
    entitlementFence = latest._writeFence;
    if (model && codexEntitlementDenials.size > 0) {
      const key = codexEntitlementKey(latest, model, entitlementContext);
      if (codexEntitlementDenials.get(key)?.importRevision === entitlementContext.importRevision) {
        codexEntitlementDenials.delete(key);
      }
    }
  }
  const conn = healthFence?.original ?? currentConnection._connection ?? currentConnection;
  if (!routableAccount(conn)) return false;
  const now = Date.now();
  const allLockKeys = Object.keys(conn).filter(key => key.startsWith("modelLock_"));
  const clearObj = {};
  let blocked = !!accountDeadline(conn, now);
  for (const key of allLockKeys) {
    if (!conn[key]) continue;
    const until = new Date(conn[key]).getTime();
    if (until <= now) clearObj[key] = null;
    else if (until > now) blocked = true;
  }
  if (!blocked && (conn.testStatus === "unavailable" || conn.lastError || Object.keys(clearObj).length)) {
    Object.assign(clearObj, {
      testStatus: "active",
      lastError: null,
      errorCode: null,
      lastErrorAt: null,
      rateLimitedUntil: null,
      backoffLevel: 0
    });
  }

  if (!Object.keys(clearObj).length) return;

  try {
    const updated = await updateProviderConnection(connectionId, clearObj, {
      expected: healthFence ?? entitlementFence ?? currentConnection._writeFence,
      expectedValues: Object.fromEntries(HEALTH_FIELDS.map(key => [key, conn[key]])),
      expectedModelLocks: Object.fromEntries(allLockKeys.map(key => [key, conn[key]])),
      resolveHealth: healthFence ? (current, patch) => {
        if (!healthFence.current()) return null;
        return patch.testStatus === "active" ? healthFence.wrote(current, patch) : patch;
      } : null,
    });
    if (healthFence || preserveNewerHealth) return Boolean(updated);
  } catch (error) {
    // A stale health observation must not fail an otherwise valid answer.
    if (error?.code !== "STALE_CONNECTION_WRITE") throw error;
    return false;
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
