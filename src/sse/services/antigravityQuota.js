import { requiresOfficialAgent } from "open-sse/services/antigravityAccess.js";
import { createHash } from "node:crypto";
import { setBounded, CACHE_LIMITS } from "open-sse/utils/boundedCache.js";
/**
 * Antigravity live quota cache — in-memory, refreshed on demand.
 * Used by auth.js pre-filter to skip accounts with exhausted model quota.
 * Also triggered by 409/429 error handler to sync exact resetAt from upstream.
 */

import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { getDbImportGeneration } from "@/lib/db/helpers/importGeneration.js";
import { getAntigravityUsage } from "open-sse/services/usage/google.js";
import { googleProjectBinding, isGoogleAccountPolicyReason } from "open-sse/services/googleEligibility.js";
import { googleGrantFailure, waitForGoogleMetadata } from "open-sse/services/googleMetadata.js";
import { parseQuotaTimestamp } from "open-sse/utils/quotaTimestamp.js";
import { blockGoogleAccess } from "open-sse/services/projectId.js";
import { createRefreshOperation, waitForRefresh } from "open-sse/services/tokenRefresh/dedup.js";
import { recordProviderAccessFailure } from "@/sse/services/providerAccessState.js";
import { PROVIDER_MODELS } from "open-sse/providers/index.js";
import * as log from "../utils/logger.js";

// In-memory cache: connectionId → { [modelId]: { remainingPercentage, resetAt } }
const quotaCache = new Map();
// Keep observation provenance outside the upstream-shaped data. A replaced
// account may use the same row ID, but must never inherit the old strikes.
const quotaOwners = new WeakMap();
const digest = fields => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
function publish(quotas, owner) {
  quotaOwners.set(quotas, owner);
  setBounded(quotaCache, owner.connectionId, quotas, CACHE_LIMITS.usageCache);
}

function sameOwner(owner, connection, importRevision) {
  return !owner || !connection || ((owner.importRevision == null || owner.importRevision === importRevision)
    && (owner.registration == null || owner.registration === connection.credentialEpoch)
    && (owner.projectId == null || owner.projectId === googleProjectBinding(connection))
    && ((!connection.accessToken && importRevision == null) || owner.credential === digest([connection.id, connection.accessToken])));
}
// Track last refresh per connection to avoid hammering
const lastRefreshAt = new Map();
// In-flight refresh promises — dedup concurrent 409/429 bursts
const inflightRefresh = new Map();

const MIN_REFRESH_INTERVAL_MS = 30_000; // 30s between refreshes per connection

// Registry aliases share quota only when their complete upstream target (tier
// included) is identical. The native Argon base id intentionally has no preset.
const quotaModelAliases = new Map();
const aliasesByTarget = new Map();
for (const model of PROVIDER_MODELS.ag || []) {
  const target = model.upstreamModelId || model.id;
  if (!aliasesByTarget.has(target)) aliasesByTarget.set(target, new Set());
  aliasesByTarget.get(target).add(model.id);
}
for (const [target, aliases] of aliasesByTarget) {
  const keys = [...aliases];
  if (!aliases.has(target)) keys.push(target);
  const upstreamId = target.replace(/\([^()]+\)\s*$/, "").trim();
  if (!aliases.has(upstreamId) && upstreamId !== target) keys.push(upstreamId);
  quotaModelAliases.set(target, keys);
  for (const alias of aliases) quotaModelAliases.set(alias, keys);
}

const familyQuotaKeys = {
  argon: ["argon_session", "argon_weekly"],
  gemini: ["gemini_session", "gemini_weekly"],
  claude_gpt: ["claude_gpt_session", "claude_gpt_weekly"],
};

function getQuotaModelKeys(model) {
  if (typeof model !== "string") return null;
  const unprefixed = model.slice(model.indexOf("/") + 1).trim();
  const clean = unprefixed.replace(/\([^()]+\)\s*$/, "").trim();
  if (!clean) return null;
  const keys = quotaModelAliases.get(unprefixed) || quotaModelAliases.get(clean) || [clean];
  return keys.includes(model) ? keys : [...keys, model];
}

/** Resolve exact model/tier and independent family limits; any exhaustion wins. */
export function getAntigravityModelQuota(quotas, model, now = Date.now(), connection = null, importRevision = null) {
  if (!quotas || typeof quotas !== "object") return null;
  const owner = quotaOwners.get(quotas);
  if (!sameOwner(owner, connection, importRevision)) return null;
  const modelKeys = getQuotaModelKeys(model);
  if (!modelKeys) return null;
  const clean = modelKeys[0];
  const candidates = modelKeys.map(key => quotas[key]);
  const family = /argon/i.test(clean) ? "argon"
    : /^(?:claude|gpt)(?:-|$)/i.test(clean) ? "claude_gpt"
      : /^gemini(?:-|$)/i.test(clean) && !/image/i.test(clean) ? "gemini" : null;
  for (const key of familyQuotaKeys[family] || []) candidates.push(quotas[key]);

  let constrained = null;
  let exhausted = null;
  let latestReset = now;
  for (const candidate of candidates) {
    const remaining = candidate?.remainingPercentage;
    if (typeof remaining !== "number" || !Number.isFinite(remaining) || remaining < 0 || remaining > 100) continue;
    const reset = remaining === 0 ? parseQuotaTimestamp(candidate.resetAt) : null;
    // A stale/missing deadline cannot explain a fresh 429 or suppress strikes.
    if (remaining === 0 && (!Number.isFinite(reset) || reset <= now)) continue;
    if (!constrained || remaining < constrained.remainingPercentage) constrained = candidate;
    if (remaining === 0 && reset > latestReset) {
      exhausted = candidate;
      latestReset = reset;
    }
  }
  // Overlay synthetic blocks instead of overwriting an observed zero. Even
  // a shorter or exactly equal provider reset must survive a strike clear.
  if (owner) {
    const block = strikeBlocks.get(`${owner.connectionId}|${clean}`);
    if (block?.credential === owner.credential && block.until > latestReset) {
      return { remainingPercentage: 0, resetAt: new Date(block.until).toISOString() };
    }
  }
  return exhausted || constrained;
}

// ─────────────────────────────────────────────────────────────────────────────
// Strike-based circuit breaker — WHY and HOW (superset of upstream #3681)
// ─────────────────────────────────────────────────────────────────────────────
// Google's quota API (fetchAvailableModels / GetManagedQuotas) can report
// remaining quota (e.g. 60–90%) while the *generation* endpoints still
// return 429 with a reset hint. This happens with sprint/weekly dual-pool
// mismatch: quota endpoint reads one pool, generation reads another. Trusting
// `remainingPercentage > 0` as healthy caused 429 retry-storms across the
// whole multi-account pool (every 429 refreshed quota → still optimistic →
// retry next account → also 429 → loop forever).
//
// Design (more robust than upstream's first iteration 62c45b60):
// - Count every qualifying 429/409 whose quota reading is either optimistic
//   (remaining > 0) OR unavailable (quota API 403 / error / null). After
//   STRIKE_THRESHOLD within a FIXED window anchored at the FIRST strike,
//   synthesize a 15-minute 0% cache-block for that exact connection+model pair.
// - Read upstream quotas and synthetic deadlines independently so successful
//   attempts can clear strikes without removing a genuine exhaustion window.
// - Fixed window (anchored at first strike) vs sliding window: prevents
//   slow-drip poisoning — three 429s over 90s (45s gaps) must NOT trip, only
//   three inside 60s of the first one. Upstream proved sliding window (lastTime)
//   false-fired on intermittent flaps.
//
// TTL / memory handling (beyond upstream):
// - Both Maps store only recently rejected pairs, with TTL pruning and a
//   hard size limit even during a burst of distinct model IDs.
// - Race: Node is single-threaded, but concurrent async 429 paths can interleave
//   via `await refreshAntigravityQuota`. The strike counter is updated synchronously
//   (no await between read and write) so increments are atomic within the event
//   loop tick; inflightRefresh dedup ensures quota fetch races don't double-count
//   wall time.
//
const STRIKE_WINDOW_MS = 60_000; // fixed window anchored at first strike
const STRIKE_THRESHOLD = 3;
const STRIKE_BLOCK_MS = 15 * 60_000;
const strikeCounts = new Map(); // "connectionId|model" → { credential digest, count, windowStart }
const strikeBlocks = new Map(); // "connectionId|model" → { credential digest, until }
let generation = 0;
let importGeneration = getDbImportGeneration();

export function invalidateAntigravityQuotaCache() {
  quotaCache.clear();
  lastRefreshAt.clear();
  for (const operation of inflightRefresh.values()) operation.controller.abort();
  inflightRefresh.clear();
  strikeCounts.clear();
  strikeBlocks.clear();
  generation++;
  importGeneration = getDbImportGeneration();
}

function getQuotaGeneration() {
  if (importGeneration !== getDbImportGeneration()) invalidateAntigravityQuotaCache();
  return generation;
}

/** Prune expired blocks + stale windows. Cheap O(n) where n = blocked pairs (usually <10). */
function pruneExpiredStrikeBlocks(now = Date.now()) {
  for (const [key, block] of strikeBlocks) {
    if (block.until <= now) strikeBlocks.delete(key);
  }
  for (const [key, entry] of strikeCounts) {
    if (now - entry.windowStart > STRIKE_WINDOW_MS) strikeCounts.delete(key);
  }
}

/** A later strike cannot be cleared by the success of an older attempt. */
export function clearAntigravityStrikes(connectionId, model, healthFence = null) {
  getQuotaGeneration();
  if (healthFence && (!healthFence.current() || connectionId !== healthFence.connection.id)) return;
  const keys = getQuotaModelKeys(healthFence?.target || model);
  if (!connectionId || !keys) return;
  const key = `${connectionId}|${keys[0]}`;
  const credential = healthFence && digest([connectionId, healthFence.connection.accessToken]);
  if (!credential || strikeCounts.get(key)?.credential === credential) strikeCounts.delete(key);
  if (!credential || strikeBlocks.get(key)?.credential === credential) strikeBlocks.delete(key);
}

function discardAccountQuota(connectionId) {
  quotaCache.delete(connectionId);
  const prefix = `${connectionId}|`;
  for (const key of strikeCounts.keys()) if (key.startsWith(prefix)) strikeCounts.delete(key);
  for (const key of strikeBlocks.keys()) if (key.startsWith(prefix)) strikeBlocks.delete(key);
}

/** Introspection for diagnostics / tests — returns shallow copy, not live Map. */
export function getAntigravityStrikeInfo() {
  getQuotaGeneration();
  pruneExpiredStrikeBlocks();
  return {
    counts: new Map(Array.from(strikeCounts, ([key, { count, windowStart }]) => [key, { count, windowStart }])),
    blocks: new Map(Array.from(strikeBlocks, ([key, { until }]) => [key, until])),
  };
}

/**
 * Get the quota cache (read-only reference for auth.js pre-filter).
 */
export function getAntigravityQuotaCache() {
  getQuotaGeneration();
  return quotaCache;
}

/**
 * Refresh quota for a single antigravity connection from upstream API.
 * Updates in-memory cache only. Cache expiry is the upstream model resetAt.
 * @returns {object|null} quotas map or null on failure
 */
export async function refreshAntigravityQuota(connectionId, accessToken, providerSpecificData, healthFence = null) {
  const observation = await refreshObservation(connectionId, accessToken, providerSpecificData, healthFence);
  return observation?.quotas ?? null;
}

function ownsObservation(owner) {
  return owner.version === getQuotaGeneration() && lastRefreshAt.get(owner.connectionId) === owner
    && !requiresOfficialAgent("antigravity");
}

// A provider or pool reread may itself be asynchronous. An obsolete reader
// must not hold a shared quota probe open for a still-current subscriber.
async function liveFence(fence, signal = fence.signal) {
  if (signal?.aborted) return false;
  try {
    return await waitForGoogleMetadata(fence.live(), signal) && !signal?.aborted;
  } catch (error) {
    if (signal?.aborted) return false;
    throw error;
  }
}

// Carry the exact observation through strike accounting. Looking it up again
// by ID alone can charge an old failure to a replacement using the same token.
async function refreshObservation(connectionId, accessToken, providerSpecificData, healthFence) {
  if (requiresOfficialAgent("antigravity")) return null;
  const version = getQuotaGeneration();
  const account = healthFence?.connection;
  if (healthFence && (account.id !== connectionId || account.accessToken !== accessToken
    || !await liveFence(healthFence) || version !== getQuotaGeneration()
    || requiresOfficialAgent("antigravity") || googleGrantFailure(account))) return null;
  const projectId = googleProjectBinding(account, providerSpecificData);
  if (projectId === undefined) return null;
  const now = Date.now();
  const importRevision = healthFence?.importRevision;
  const credential = digest([connectionId, accessToken]);
  const registration = account?.credentialEpoch;
  const key = digest([credential, importRevision, registration, projectId, providerSpecificData]);
  const inflight = inflightRefresh.get(key);
  if (inflight && !inflight.controller.signal.aborted && ownsObservation(inflight.owner)) return observeQuota(inflight, healthFence);

  const previous = lastRefreshAt.get(connectionId);
  if (previous?.key === key && now >= previous.at && now < previous.retryAt) {
    log.debug("AG_QUOTA", `${connectionId.slice(0, 8)} | skip refresh (${Math.round((now - previous.at) / 1000)}s ago)`);
    return { owner: previous, quotas: quotaCache.get(connectionId), denial: previous.denial };
  }
  if (previous && previous.key !== key) inflightRefresh.get(previous.key)?.controller.abort();
  if (inflightRefresh.size >= CACHE_LIMITS.usageCache) return null;

  const priorOwner = previous || quotaOwners.get(quotaCache.get(connectionId));
  if (priorOwner && (priorOwner.credential !== credential || priorOwner.importRevision !== importRevision
    || priorOwner.registration !== registration || priorOwner.projectId !== projectId)) {
    discardAccountQuota(connectionId);
  }
  // Record failed probes too. The exact owner token also fences a late
  // response from an older transport or a replaced credential.
  const owner = { connectionId, credential, importRevision, registration, projectId, key, at: now, retryAt: now + MIN_REFRESH_INTERVAL_MS, version };
  setBounded(lastRefreshAt, connectionId, owner, CACHE_LIMITS.usageCache);
  // The selected credentials contain projected pool fields; they must not
  // become a legacy fallback when the operator disables that pool.
  const data = providerSpecificData ? { ...providerSpecificData } : providerSpecificData;
  const policy = healthFence ? healthFence.original.providerSpecificData : data;
  const operation = createRefreshOperation(async signal => {
    const proxyCfg = await resolveConnectionProxyConfig(policy || {});
    const isCurrent = async () => {
      if (signal.aborted || !ownsObservation(owner)) return false;
      for (const reader of operation.readers) {
        if (!reader.fence || (await liveFence(reader.fence, reader.signal) && operation.readers.has(reader))) {
          return !signal.aborted && ownsObservation(owner);
        }
      }
      return false;
    };
    if (!await isCurrent()) return null;
    const proxyOptions = {
      connectionProxyEnabled: proxyCfg.connectionProxyEnabled === true,
      connectionProxyUrl: proxyCfg.connectionProxyUrl || "",
      connectionNoProxy: proxyCfg.connectionNoProxy || "",
      vercelRelayUrl: proxyCfg.vercelRelayUrl || "",
      strictProxy: proxyCfg.strictProxy === true,
    };
    return getAntigravityUsage(accessToken, data, proxyOptions, {
      connectionId, projectId, signal, deferRestriction: !!healthFence, googleAccount: account,
      isCurrent: healthFence ? isCurrent : undefined,
    });
  });
  operation.owner = owner;
  operation.readers = new Set();
  inflightRefresh.set(key, operation);
  operation.controller.signal.addEventListener("abort", () => {
    if (inflightRefresh.get(key) === operation) inflightRefresh.delete(key);
    if (lastRefreshAt.get(connectionId) === owner) lastRefreshAt.delete(connectionId);
  }, { once: true });
  return observeQuota(operation, healthFence);
}

// Only the I/O is shared. A cancelled or obsolete caller cannot cancel a
// surviving peer's read or lend its stale write fence to that peer.
async function observeQuota(operation, healthFence) {
  const { owner } = operation;
  const { connectionId, key } = owner;
  const shared = operation.controller.signal;
  const signal = healthFence?.signal ? AbortSignal.any([shared, healthFence.signal]) : shared;
  const reader = { fence: healthFence, signal };
  operation.readers.add(reader);
  try {
    const usage = await waitForRefresh(operation, signal);
    if ((healthFence && !await liveFence(healthFence, signal)) || signal.aborted || !ownsObservation(owner)) return null;
    if (usage?.accountPolicyDenied === true && isGoogleAccountPolicyReason(usage.policyReason)) {
      const { policyReason } = usage;
      const denial = { accountPolicyDenied: true, policyReason, httpStatus: 403, shouldFallback: false };
      if (healthFence) {
        // If the persistence owner leaves before it can commit, a surviving
        // subscriber can still present its own live registration fence.
        let recording = operation.recording;
        if (recording && !await waitForGoogleMetadata(recording.result, signal) && recording.signal?.aborted) {
          if (!await liveFence(healthFence, signal) || !ownsObservation(owner)) return null;
          if (operation.recording === recording) operation.recording = null;
        }
        recording = operation.recording ??= {
          signal: healthFence.signal, result: recordProviderAccessFailure(connectionId, policyReason, healthFence),
        };
        const saved = await waitForGoogleMetadata(recording.result, signal);
        if (signal.aborted || !ownsObservation(owner)) return null;
        if (!saved) return { owner, denial };
        if (!owner.denial) blockGoogleAccess(connectionId, healthFence.connection.accessToken, "antigravity", null, { committed: true, policyReason });
      }
      owner.denial = denial;
      return { owner, denial };
    }
    if (operation.published) return operation.published;
    // A quota endpoint's own Retry-After throttles observations only. It
    // cannot set a generation/model quota or extend a synthetic strike block.
    if (!usage?.quotas || usage.message) {
      if (Number.isFinite(usage?.resetsAtMs)) owner.retryAt = Math.max(owner.retryAt, usage.resetsAtMs);
      return { owner };
    }

    const now = Date.now();
    pruneExpiredStrikeBlocks(now);
    // Missing windows can mean denied optional summary access or an unknown
    // fraction. Keep the last known reading; its real reset still bounds blocks.
    const quotas = { ...quotaCache.get(connectionId) };
    for (const [modelId, quota] of Object.entries(usage.quotas)) {
      const known = quotas[modelId];
      if (known?.remainingPercentage === 0 && parseQuotaTimestamp(known.resetAt) > now) {
        const reset = parseQuotaTimestamp(quota.resetAt);
        if ((reset != null && reset <= now) || (quota.remainingPercentage === 0 && !reset)) continue;
      }
      quotas[modelId] = quota;
    }
    publish(quotas, owner);
    operation.published = { owner, quotas };
    return operation.published;
  } catch {
    if (signal.aborted || !ownsObservation(owner)) return null;
    log.warn("AG_QUOTA", `${connectionId.slice(0, 8)} | quota refresh failed`);
    return { owner };
  } finally {
    operation.readers.delete(reader);
    if (!operation.readers.size && inflightRefresh.get(key) === operation) inflightRefresh.delete(key);
  }
}

/**
 * Handle Antigravity 409/429 — refresh RAM cache and return model resetAt when exhausted.
 * Called from chat handler error path.
 * @param {string} connectionId - provider connection id (maps to RAM cache key)
 * @param {number} status - upstream HTTP status (409 or 429)
 * @param {string} model - model id that 429ed
 * @param {string} accessToken - OAuth access token for quota refresh
 * @param {object} providerSpecificData - per-connection proxy / metadata
 * @returns {number|null|object} Reset time, no known reset, or a terminal account-policy refusal.
 */
export async function handleAntigravityQuotaError(connectionId, status, model, accessToken, providerSpecificData, healthFence = null) {
  if (requiresOfficialAgent("antigravity")) return null;
  const version = getQuotaGeneration();
  model = healthFence?.target || model;
  const modelKeys = getQuotaModelKeys(model);
  if (!connectionId || !modelKeys) {
    log.warn("AG_QUOTA", `${String(connectionId).slice(0, 8)} | ${status} on ${model} — missing id/model, skipping quota handling`);
    return null;
  }
  log.info("AG_QUOTA", `${connectionId.slice(0, 8)} | ${status} on ${model} — refreshing quota (strike-aware)`);

  // Throttle applies to error paths too: one quota request per account/30s.
  // The first 409/429 populates cache; concurrent or repeated errors reuse it.
  // Race: inflightRefresh dedups concurrent bursts, so multiple 429s arriving
  // within the same tick share one upstream call and don't amplify the storm.
  const observed = await refreshObservation(connectionId, accessToken, providerSpecificData, healthFence);
  if (!observed || !ownsObservation(observed.owner) || version !== getQuotaGeneration() || healthFence?.signal?.aborted) return null;
  if (observed.denial) return { ...observed.denial };
  const { owner, quotas } = observed;
  if (healthFence && (!await liveFence(healthFence) || !ownsObservation(owner) || !healthFence.record("quota"))) return null;
  const quota = getAntigravityModelQuota(quotas || quotaCache.get(connectionId), model);
  const key = `${connectionId}|${modelKeys[0]}`;

  // Strike breaker: count every 429 whose quota reading is either optimistic
  // (remaining > 0) or unavailable (quota API 403/error). 3 within the window
  // => the pair is unhealthy regardless of what the API claims; block 15m.
  // 409 counts too by design: Antigravity signals pool exhaustion with 409 as
  // well (see #3561 — "skip exhausted account/model quota before upstream
  // retry" was motivated by 409/429 pairs), and poisoning by transient 409s
  // requires 3 of them inside 60 seconds on the same pair.
  if (!quota || quota.remainingPercentage > 0) {
    if (modelKeys[0].length > 256) return null;
    const now = Date.now();
    pruneExpiredStrikeBlocks(now);
    const existing = strikeCounts.get(key);
    const windowStillOpen = existing?.credential === owner.credential && now >= existing.windowStart && now - existing.windowStart <= STRIKE_WINDOW_MS;
    const windowStart = windowStillOpen ? existing.windowStart : now;
    const count = windowStillOpen ? existing.count + 1 : 1;
    setBounded(strikeCounts, key, { credential: owner.credential, count, windowStart }, CACHE_LIMITS.usageCache);
    const remainingInWindow = Math.max(0, STRIKE_WINDOW_MS - (now - windowStart));
    const reading = quota ? `${Math.round(quota.remainingPercentage)}%` : "unknown";
    const resetAtStr = quota?.resetAt || "n/a";
    if (count >= STRIKE_THRESHOLD) {
      strikeCounts.delete(key);
      const blockedUntil = now + STRIKE_BLOCK_MS;
      const blockedUntilIso = new Date(blockedUntil).toISOString();
      log.warn(
        "AG_QUOTA",
        `${connectionId.slice(0, 8)} | STRIKE_${status} ${model} — ${count}x ${status} (quota ${reading}, resetAt ${resetAtStr}) within ${Math.round((now - windowStart)/1000)}s; CACHE_BLOCK 15m until ${blockedUntilIso} (strike window ${STRIKE_WINDOW_MS/1000}s, block ${STRIKE_BLOCK_MS/60000}m)`
      );
      // Even a failed observation needs a holder for the synthetic overlay.
      if (!quotaCache.has(connectionId)) publish({}, owner);
      setBounded(strikeBlocks, key, { credential: owner.credential, until: blockedUntil }, CACHE_LIMITS.usageCache);
      return blockedUntil;
    }
    log.info(
      "AG_QUOTA",
      `${connectionId.slice(0, 8)} | optimistic quota ${reading} (resetAt ${resetAtStr}) — strike ${count}/${STRIKE_THRESHOLD} for ${model}, window ${Math.round(remainingInWindow/1000)}s remaining; not yet blocking`
    );
    return null;
  }

  // Healthy-but-exhausted reading: clear strikes and use the exact resetAt.
  // This is the "honest 0%": quota API correctly says exhausted. The resetAt
  // is authoritative — trust it, and reset strike state since the 0% explains
  // the 429 (no need for circuit breaker).
  strikeCounts.delete(key);
  // Also opportunistically prune any expired blocks for this connection so
  // successful 0% doesn't leave stale TTL entries for other models.
  pruneExpiredStrikeBlocks();
  if (!quota.resetAt) {
    log.warn("AG_QUOTA", `${connectionId.slice(0, 8)} | UPSTREAM_${status} ${model} — quota 0% but no resetAt, not blocking`);
    return null;
  }

  const resetMs = parseQuotaTimestamp(quota.resetAt);
  if (resetMs == null || resetMs <= Date.now()) {
    log.warn("AG_QUOTA", `${connectionId.slice(0, 8)} | UPSTREAM_${status} ${model} — resetAt ${quota.resetAt} already passed or invalid, not blocking`);
    return null;
  }

  const delaySec = Math.round((resetMs - Date.now()) / 1000);
  log.warn("AG_QUOTA", `${connectionId.slice(0, 8)} | UPSTREAM_${status} ${model} — quota exhausted (0%, remaining ${quota.remainingPercentage}%); CACHE_BLOCK until ${quota.resetAt} (~${delaySec}s)`);
  return resetMs;
}
