import { randomUUID } from "node:crypto";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { initializeOutbox, hasAcceptedUsage, queueOutboxAcceptance, admitUsage, projectOutboxBatch, scheduleOutbox, usageOutboxMetrics } from "../helpers/usageOutbox.js";
import { readScopeRevision } from "../helpers/scopedCache.js";
import { EventEmitter } from "events";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { hardenEmitter } from "../../schedulerLifecycle.mjs";
import { addNullableCost, mergeCostCoverage } from "../../../shared/utils/cost.js";
import { canonicalizeUsage } from "../../../../open-sse/utils/usageTracking.js";
import { isMediaPricingUnavailable, PRICING_RATE_FIELDS } from "../../../../open-sse/config/pricingConfig.js";
import { canonicalUsageTimestamp, isValidCivilUsageTimestamp, CANONICAL_USAGE_TIMESTAMP_SQL } from "../helpers/usageTimestamp.js";
import { USAGE_CALENDAR_DAYS, USAGE_PERIODS, usagePeriodStart } from "../helpers/usagePeriod.js";
import { dailyPricingBatch, hasReportedAmount, isUsd, measuredPricingTokens, revalueCandidate } from "../helpers/usageRepricing.js";
import { maskApiKey, resolveUsageKey, usageKeyBucket } from "../helpers/usageKey.js";
import { usageCount, usageCountSql, usageTokenMetadata } from "../helpers/usageCounters.js";

// Account labels are editable and need not be unique. Keep the immutable
// connection and exact routed model/provider in both durable and live buckets.
function accountUsageKey(connectionId, model, provider) {
  return JSON.stringify([connectionId, model ?? null, provider ?? null]);
}

const PENDING_TIMEOUT_MS = 60 * 1000;
const PENDING_ATTEMPT_IDLE_MS = 15 * 60 * 1000;
const RECENT_USAGE_LIMIT = 20;
const CONN_CACHE_TTL_MS = 30 * 1000;
const HOUR_MS = 3600000;
const USAGE_LABEL_SCOPES = ["connections", "apiKeys", "nodes"];
const COMPONENT_COST_FIELDS = ["inputCost", "cachedCost", "outputCost"];
const PRICING_RECOVERY_BATCH_SIZE = 128;
const acceptedQuoteTimestamp = Symbol.for("kitsunerouter.usage.acceptedQuoteTimestamp");
const pricingRecoveries = globalThis[Symbol.for("kitsunerouter.db.pricingRecoveries")] ||= new WeakMap();
const committedUsageWatches = globalThis[Symbol.for("kitsunerouter.db.committedUsageWatches")] ||= new WeakMap();
const pendingStatsReads = globalThis[Symbol.for("kitsunerouter.db.pendingStatsReads")] ||= new WeakMap();
const pendingActivityReads = globalThis[Symbol.for("kitsunerouter.db.pendingActivityReads")] ||= new WeakMap();
const COMMITTED_USAGE_POLL_MS = 1000;
const COMMITTED_USAGE_DEBOUNCE_MS = 250;

// In-memory state shared across Next.js modules
if (!global._pendingRequests) global._pendingRequests = { byModel: {}, byAccount: {} };
if (!global._lastErrorProvider) global._lastErrorProvider = { provider: "", ts: 0 };
if (!global._statsEmitter) {
  global._statsEmitter = new EventEmitter();
  // Harden with a throttled warning: the previous cap-only setup silently grew
  // to the cap during long uptime, with no signal until node began emitting
  // MaxListenersExceededWarning on every emit. A listener count >= 40 on a
  // dashboard-only emitter is always a leak.
  hardenEmitter(global._statsEmitter, { name: "statsEmitter", cap: 50, warnAt: 40 });
}
if (!global._pendingTimers) global._pendingTimers = {};
if (!global._connectionMapCache) global._connectionMapCache = { map: {}, ts: 0 };
if (!global._statsEmitTimers) global._statsEmitTimers = { pending: null, update: null };
// Only terminal HTTP failure counts, never request payloads or identities. At
// most 200 status buckets (400..599), independent of usage/log retention. Shared
// across Next.js modules and hot reloads, but intentionally reset on restart.
if (!global._requestFailureCounts) global._requestFailureCounts = Object.create(null);

const pendingRequests = global._pendingRequests;
const pendingBucketKey = Symbol.for("kitsunerouter.db.pendingRequestBuckets");
if (!pendingRequests[pendingBucketKey]) Object.defineProperty(pendingRequests, pendingBucketKey, { value: new Map() });
const pendingBuckets = pendingRequests[pendingBucketKey];
const lastErrorProvider = global._lastErrorProvider;
const pendingTimers = global._pendingTimers;
const connCache = global._connectionMapCache;
const statsEmitTimers = global._statsEmitTimers;
const requestFailureCounts = global._requestFailureCounts;

export const statsEmitter = global._statsEmitter;

function committedUsageCount(db) {
  // An endpoint correction, new estimate or key removal can change a report
  // without incrementing the lifetime count, even from a sibling worker.
  return db.get(`SELECT COALESCE((SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'), '0')
    || ':' || COALESCE((SELECT value FROM _meta WHERE key = 'usagePricingRevision'), '0')
    || ':' || COALESCE((SELECT value FROM _meta WHERE key = 'usageEndpointRevision'), '0')
    || ':' || COALESCE((SELECT value FROM _meta WHERE key = 'cacheRevision:apiKeys'), '0') AS revision`).revision;
}

function scheduleStatsEvent(event, delayMs = 150, db) {
  const key = event === "update" ? "update" : "pending";
  if (statsEmitTimers[key]) return;
  statsEmitTimers[key] = setTimeout(() => {
    statsEmitTimers[key] = null;
    const watch = committedUsageWatches.get(db);
    if (watch) {
      // This notification already covers commits visible before it is emitted.
      // Advance the baseline so the next poll does not report them again.
      try { watch.count = committedUsageCount(db); } catch { /* retry on the next poll */ }
    }
    statsEmitter.emit(event);
  }, delayMs);
  statsEmitTimers[key]?.unref?.();
}

export async function watchCommittedUsage() {
  const db = await getAdapter();
  let watch = committedUsageWatches.get(db);
  if (!watch) {
    const outbox = initializeUsagePersistence(db);
    watch = { count: committedUsageCount(db), subscribers: 0, timer: null };
    // Projection increments the lifetime count in the same transaction as
    // history and daily totals. An accepted outbox event alone stays invisible.
    watch.timer = setInterval(() => {
      if (outbox.closed) {
        clearInterval(watch.timer);
        committedUsageWatches.delete(db);
        return;
      }
      try {
        const count = committedUsageCount(db);
        if (count === watch.count) return;
        watch.count = count;
        scheduleStatsEvent("update", COMMITTED_USAGE_DEBOUNCE_MS, db);
      } catch { /* retain the previous count and retry on the next poll */ }
    }, COMMITTED_USAGE_POLL_MS);
    watch.timer.unref?.();
    committedUsageWatches.set(db, watch);
  }
  watch.subscribers++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--watch.subscribers > 0) return;
    clearInterval(watch.timer);
    committedUsageWatches.delete(db);
  };
}

function getLocalDateKey(timestamp) {
  const d = timestamp ? new Date(timestamp) : new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function addCostComponents(target, values) {
  for (const field of COMPONENT_COST_FIELDS) {
    if (values[field] !== undefined) target[field] = addNullableCost(target[field], values[field]);
  }
}

function recordedCost(value) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function readCostComponents(meta) {
  const data = parseJson(meta, {}) || {};
  const amounts = {};
  for (const field of COMPONENT_COST_FIELDS) amounts[field] = data[field] === undefined ? undefined : recordedCost(data[field]);
  return amounts;
}

function measuredCoverage(cost) {
  // A row NULL is exactly one unpriced request. Missing legacy component
  // metadata cannot establish coverage, so do not infer it from today's rates.
  return Number.isFinite(cost) ? { knownCost: cost, unknownRequests: 0 }
    : cost === null ? { knownCost: 0, unknownRequests: 1 }
    : { knownCost: null, unknownRequests: null };
}

function requestCostCoverage(values) {
  return {
    totalCost: measuredCoverage(values.cost),
    inputCost: measuredCoverage(values.inputCost),
    cachedCost: measuredCoverage(values.cachedCost),
    outputCost: measuredCoverage(values.outputCost),
  };
}

function addDailyCostCoverage(target, values) {
  // Seed existing legacy summaries BEFORE changing their numeric fields. An
  // old NULL summary has an unreconstructable subtotal/count, unlike a raw row.
  if (!target.costCoverage) mergeCostCoverage(target, target);
  mergeCostCoverage(target, values);
}

// Numeric rollups predate partial reports. Keep their known counters
// additive and record only the missing dimensions and any unsplit remainder.
// An endpoint backfill can then remove the last unknown without losing the
// other requests' measured counts, even after their history was pruned.
const COVERAGE_FIELDS = ["prompt", "completion", "cached", "total", "remainder"];

function mergeTokenCoverage(target, source, direction = 1) {
  if (!source.tokenCoverage) return;
  const coverage = target.tokenCoverage ||= {};
  for (const key of COVERAGE_FIELDS) {
    coverage[key] = (coverage[key] ?? 0) + direction * source.tokenCoverage[key];
  }
}

function totalTokensOf(bucket) {
  if (bucket.tokenCoverage?.total) return null;
  if (bucket.totalTokens !== undefined) return bucket.totalTokens;
  if (bucket.promptTokens === null || bucket.completionTokens === null) return null;
  return (bucket.promptTokens ?? 0) + (bucket.completionTokens ?? 0) + (bucket.tokenCoverage?.remainder ?? 0);
}

function addProjectedMeasures(target, values) {
  addDailyCostCoverage(target, values);
  mergeTokenCoverage(target, values);
  target.requests = (target.requests ?? 0) + 1;
  target.promptTokens = addNullableCost(target.promptTokens, values.promptTokens);
  target.completionTokens = addNullableCost(target.completionTokens, values.completionTokens);
  target.cachedTokens = addNullableCost(target.cachedTokens, values.cachedTokens);
  // Some retained summaries store an independent total, even when a split is
  // unknown. Keep that total additive without reconstructing pruned requests.
  if (Number.isFinite(target.totalTokens)) target.totalTokens += totalTokensOf(values) ?? 0;
  target.cost = addNullableCost(target.cost, values.cost);
  addCostComponents(target, values);
}

function addToCounter(target, key, values) {
  // JSON-loaded summaries have Object.prototype. Imported provider and
  // model names are data, not inherited counters or prototype setters.
  if (!Object.hasOwn(target, key) || !target[key]) {
    Object.defineProperty(target, key, { enumerable: true, writable: true, configurable: true,
      value: { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, inputCost: 0, cachedCost: 0, outputCost: 0 },
    });
  }
  addProjectedMeasures(target[key], values);
  if (values.meta) Object.assign(target[key], values.meta);
}

function legacyCachedTokens(tokens) {
  if (tokens?.cached_tokens !== undefined) return tokens.cached_tokens;
  if (tokens?.cache_read_input_tokens !== undefined) return tokens.cache_read_input_tokens;
  return tokens?.prompt_cache_hit_tokens;
}

function nestedCachedTokens(tokens) {
  const promptCached = tokens?.prompt_tokens_details?.cached_tokens;
  return promptCached === undefined ? tokens?.input_tokens_details?.cached_tokens : promptCached;
}

function reportedCachedTokens(tokens, fallback = 0) {
  const raw = legacyCachedTokens(tokens);
  return usageCount(raw === undefined ? nestedCachedTokens(tokens) : raw) ?? fallback;
}

function dailyUsageKeys(entry) {
  const provider = entry.provider || "unknown";
  const keys = {
    byModel: entry.provider ? `${entry.model}|${entry.provider}` : entry.model,
    byApiKey: usageKeyBucket(entry, entry.model, provider),
    byEndpoint: `${entry.endpoint || "Unknown"}|${entry.model}|${provider}`,
  };
  if (entry.provider) keys.byProvider = entry.provider;
  if (entry.connectionId) keys.byAccount = accountUsageKey(entry.connectionId, entry.model, entry.provider);
  return keys;
}

function projectedMeasures(entry, cachedTokens) {
  const tokens = entry.tokens || {};
  const counts = recordedTokens(tokens, entry);
  const promptTokens = counts.promptTokens ?? 0;
  const completionTokens = counts.completionTokens ?? 0;
  const { cost, inputCost, cachedCost, outputCost } = entry;
  const vals = { promptTokens, completionTokens, cachedTokens, cost, inputCost, cachedCost, outputCost, costCoverage: requestCostCoverage(entry) };
  if (counts.promptTokens === null || counts.completionTokens === null || counts.cachedTokens === null || counts.totalTokens !== promptTokens + completionTokens) {
    vals.tokenCoverage = {
      prompt: Number(counts.promptTokens === null), completion: Number(counts.completionTokens === null),
      cached: Number(counts.cachedTokens === null), total: Number(counts.totalTokens === null),
      remainder: counts.totalTokens === null ? 0 : counts.totalTokens - promptTokens - completionTokens,
    };
  }
  return vals;
}

function aggregateEntryToDay(day, entry, cachedTokens = reportedCachedTokens(entry.tokens)) {
  const vals = projectedMeasures(entry, cachedTokens);
  day.requests ??= dailyRequests(day);
  addProjectedMeasures(day, vals);

  day.byProvider ||= {};
  day.byModel ||= {};
  day.byAccount ||= {};
  day.byApiKey ||= {};
  day.byEndpoint ||= {};

  const keys = dailyUsageKeys(entry);
  if (entry.provider) addToCounter(day.byProvider, keys.byProvider, vals);

  addToCounter(day.byModel, keys.byModel, { ...vals, meta: { rawModel: entry.model, provider: entry.provider } });

  if (entry.connectionId) {
    addToCounter(day.byAccount, keys.byAccount, { ...vals, meta: { connectionId: entry.connectionId, rawModel: entry.model, provider: entry.provider } });
  }

  addToCounter(day.byApiKey, keys.byApiKey, { ...vals, meta: {
    rawModel: entry.model, provider: entry.provider, apiKeyId: entry.apiKeyId,
    apiKeyDigest: entry.apiKeyDigest, apiKeyMasked: entry.apiKeyMasked,
  } });

  const endpoint = entry.endpoint || "Unknown";
  addToCounter(day.byEndpoint, keys.byEndpoint, { ...vals, meta: { endpoint, rawModel: entry.model, provider: entry.provider } });
}

export function invalidateUsageConnectionCache() {
  connCache.map = {};
  connCache.ts = 0;
}

function readConnectionLabels(db) {
  const map = Object.create(null);
  for (const c of db.all("SELECT id, name, email FROM providerConnections")) map[c.id] = c.name || c.email || c.id;
  return map;
}

function getConnectionMapCached(db) {
  const revision = readScopeRevision(db, ["connections", "connectionImport"]);
  if (connCache.db === db && connCache.revision === revision && Date.now() - connCache.ts < CONN_CACHE_TTL_MS) return connCache.map;
  connCache.map = readConnectionLabels(db);
  connCache.ts = Date.now();
  connCache.revision = revision;
  connCache.db = db;
  return connCache.map;
}

// The legacy integer columns default absent measurements to zero. For a
// marked incomplete report only explicit JSON counters are evidence. In all
// other cases retain the existing inclusive-input convention and aliases.
function recordedTokens(tokens, row) {
  const incomplete = tokens.token_counts_partial === true || tokens.token_counts_missing === true;
  const promptTokens = usageCount(tokens.prompt_tokens !== undefined ? tokens.prompt_tokens
    : tokens.input_tokens !== undefined ? tokens.input_tokens : incomplete ? null : row.promptTokens ?? 0);
  const completionTokens = usageCount(tokens.completion_tokens !== undefined ? tokens.completion_tokens
    : tokens.output_tokens !== undefined ? tokens.output_tokens : incomplete ? null : row.completionTokens ?? 0);
  const cachedTokens = reportedCachedTokens(tokens, incomplete ? null : 0);
  const totalTokens = incomplete ? usageCount(tokens.total_tokens)
    : promptTokens === null || completionTokens === null ? null : promptTokens + completionTokens;
  return { promptTokens, completionTokens, cachedTokens, totalTokens };
}

function readRecentUsage(db, keyId = null, nowIso = new Date().toISOString(), since = null) {
  // The outbox commits each attempt once. The row identity distinguishes equal
  // requests, including rows committed by another process or recovered at startup.
  // For a selected key, rank IDs in the covering key/time index before
  // loading the 20 payloads. Replay can commit older timestamps last.
  // The global tail should walk rowids backwards and stop, not scan and sort
  // the entire timestamp index after applying the upper bound.
  const eligible = `${since ? "timestamp >= ? AND " : ""}timestamp <= ? AND ${CANONICAL_USAGE_TIMESTAMP_SQL}`;
  const tail = keyId === null && !since ? `NOT INDEXED WHERE ${eligible} ORDER BY id DESC LIMIT ?` : `WHERE id IN (
      SELECT id FROM usageHistory WHERE ${keyId === null ? "" : "apiKeyId = ? AND "}${eligible} ORDER BY id DESC LIMIT ?
    ) ORDER BY id DESC`;
  const params = keyId === null ? [] : [keyId];
  if (since) params.push(since);
  params.push(nowIso, RECENT_USAGE_LIMIT);
  const rows = db.all(`SELECT id, timestamp, provider, model, endpoint, status, promptTokens, completionTokens,
      cost, tokens, meta, ttftMs, totalMs, apiKeyId AS keyId, apiKeyDigest IS NOT NULL AS unregistered,
      (SELECT name FROM apiKeys WHERE apiKeys.id = usageHistory.apiKeyId) AS keyName
    FROM usageHistory ${tail}`, params);
  return rows.map(row => {
    const tokens = parseJson(row.tokens, {}) || {};
    return {
      id: Number(row.id), timestamp: row.timestamp, model: row.model, provider: row.provider || "",
      endpoint: row.endpoint, status: row.status || "ok",
      ...recordedTokens(tokens, row),
      tokenDetails: usageTokenMetadata(tokens),
      keyType: row.keyId ? "configured" : row.unregistered ? "unregistered" : "local",
      ttftMs: usageCount(row.ttftMs), totalMs: usageCount(row.totalMs),
      cost: recordedCost(row.cost), ...readCostComponents(row.meta),
      ...(row.keyId ? { keyId: row.keyId, keyName: row.keyName } : {}),
      ...(Number.isFinite(tokens.cost) && tokens.cost >= 0 ? { reportedCost: tokens.cost } : {}),
      ...(tokens.estimated === true ? { estimated: true } : {}),
    };
  });
}

async function calculateCost(provider, model, tokens, timestamp) {
  if (tokens?.token_counts_missing === true || tokens?.token_counts_partial === true || isMediaPricingUnavailable(tokens)) {
    return {
      cost: null, pricing: null,
      breakdown: { inputCost: null, cachedCost: null, cacheCreationCost: null, outputCost: null, reasoningCost: null, totalCost: null },
    };
  }
  const inputKey = tokens.prompt_tokens === undefined ? "input_tokens" : "prompt_tokens";
  const outputKey = tokens.completion_tokens === undefined ? "output_tokens" : "completion_tokens";
  const input = tokens[inputKey] === undefined ? undefined : usageCount(tokens[inputKey]);
  const output = tokens[outputKey] === undefined ? undefined : usageCount(tokens[outputKey]);
  const legacyCached = legacyCachedTokens(tokens);
  const nestedCached = legacyCached === undefined ? nestedCachedTokens(tokens) : undefined;
  const cachedCount = legacyCached === null ? null : nestedCached === undefined ? undefined : usageCount(nestedCached);
  try {
    const [{ getPricingForModel }, { calculateCostBreakdown }] = await Promise.all([
      import("./pricingRepo.js"), import("open-sse/providers/pricing.js"),
    ]);
    const pricing = provider && model ? await getPricingForModel(provider, model, { timestamp, recordProvenance: true }) : null;

    // A malformed leg is explicitly unknown, not absent. Let the calculator
    // price independent components without changing the stored receipt.
    let pricingTokens = tokens;
    if (input !== tokens[inputKey] || output !== tokens[outputKey] || cachedCount !== undefined) {
      pricingTokens = { ...tokens, [inputKey]: input, [outputKey]: output };
      if (cachedCount !== undefined) pricingTokens.cached_tokens = cachedCount;
    }
    const breakdown = calculateCostBreakdown(pricingTokens, pricing);
    return { cost: breakdown.totalCost, breakdown, pricing: structuredClone(pricing) };
  } catch (e) {
    console.error("Error calculating cost:", e);
    // A failed calculation cannot establish a used component's price. Zero
    // usage is still free, and unused components do not acquire unknown costs.
    const cached = cachedCount === undefined ? legacyCached ?? 0 : cachedCount;
    const creation = tokens?.cache_creation_input_tokens ?? tokens?.cache_creation_tokens
      ?? (tokens?.cache_creation_5m_tokens ?? 0) + (tokens?.cache_creation_1h_tokens ?? 0);
    const reasoning = tokens?.reasoning_tokens ?? 0;
    const breakdown = {
      inputCost: input === null || cached === null || input > cached + creation ? null : 0,
      cachedCost: cached === null || cached > 0 ? null : 0,
      cacheCreationCost: creation > 0 ? null : 0,
      outputCost: output === null || output > reasoning ? null : 0,
      reasoningCost: reasoning > 0 ? null : 0,
      totalCost: tokens?.usage_invalid === true || tokens?.cache_write_invalid === true || input === null || output === null ||
        cached === null || input > 0 || output > 0 || cached > 0 || creation > 0 || reasoning > 0 || tokens?.total_tokens > 0 ? null : 0,
    };
    return { cost: breakdown.totalCost, breakdown };
  }
}

function changePendingCounter(record, key, delta) {
  const previous = Object.hasOwn(record, key) ? record[key] : 0;
  const count = Math.max(0, previous + delta);
  if (count > 0) {
    // Imported IDs are data, including names such as __proto__/constructor.
    Object.defineProperty(record, key, { value: count, writable: true, enumerable: true, configurable: true });
  } else delete record[key];
}

function changePendingBucket(bucket, delta) {
  changePendingCounter(pendingRequests.byModel, bucket.modelKey, delta);
  if (!bucket.connectionId) return;
  if (!Object.hasOwn(pendingRequests.byAccount, bucket.connectionId)) {
    Object.defineProperty(pendingRequests.byAccount, bucket.connectionId, { value: Object.create(null), writable: true, enumerable: true, configurable: true });
  }
  const account = pendingRequests.byAccount[bucket.connectionId];
  changePendingCounter(account, bucket.modelKey, delta);
  if (!Object.keys(account).length) delete pendingRequests.byAccount[bucket.connectionId];
}

// A chat attempt owns its counter. A late abort, EOF or timer cannot retire a
// sibling on the same connection. Only the aggregate is visible in /api/usage.
function startPendingAttempt(modelKey, provider, connectionId) {
  const bucket = { modelKey, connectionId };
  changePendingBucket(bucket, 1);
  scheduleStatsEvent("pending");
  let lastActivity = Date.now();
  let timer;
  const finish = (failed = false) => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    changePendingBucket(bucket, -1);
    if (failed && provider) {
      lastErrorProvider.provider = provider.toLowerCase();
      lastErrorProvider.ts = Date.now();
    }
    scheduleStatsEvent("pending");
  };
  // Refresh a timestamp per chunk, not a timer per token. A watchdog is only
  // rescheduled when it actually wakes up during a long-running stream.
  const checkIdle = () => {
    if (!timer) return;
    const remaining = PENDING_ATTEMPT_IDLE_MS - (Date.now() - lastActivity);
    if (remaining <= 0) { finish(); return; }
    timer = setTimeout(checkIdle, remaining);
    timer.unref?.();
  };
  timer = setTimeout(checkIdle, PENDING_ATTEMPT_IDLE_MS);
  timer.unref?.();
  return { finish, touch: () => { lastActivity = Date.now(); } };
}

export function trackPendingRequest(model, provider, connectionId, started, error = false) {
  const modelKey = provider ? `${model} (${provider})` : model;
  if (started?.owned) return startPendingAttempt(modelKey, provider, connectionId);
  // Preserve the short, tuple-based watchdog for old boolean callers.
  const timerKey = JSON.stringify([connectionId || null, modelKey]);
  let bucket = pendingBuckets.get(timerKey);
  if (started) {
    if (!bucket) { bucket = { modelKey, connectionId, count: 0 }; pendingBuckets.set(timerKey, bucket); }
    bucket.count++;
    changePendingBucket(bucket, 1);
    clearTimeout(pendingTimers[timerKey]);
    // The public API has no per-attempt ID: keep the tuple watchdog alive while
    // siblings remain, and only remove this tuple's share on expiry.
    const timer = setTimeout(() => {
      if (pendingTimers[timerKey] !== timer) return;
      delete pendingTimers[timerKey];
      pendingBuckets.delete(timerKey);
      changePendingBucket(bucket, -bucket.count);
      scheduleStatsEvent("pending");
    }, PENDING_TIMEOUT_MS);
    pendingTimers[timerKey] = timer;
    timer.unref?.();
  } else if (bucket) {
    bucket.count--;
    changePendingBucket(bucket, -1);
    if (bucket.count === 0) {
      clearTimeout(pendingTimers[timerKey]);
      delete pendingTimers[timerKey];
      pendingBuckets.delete(timerKey);
    }
  }

  if (!started && error && provider) {
    lastErrorProvider.provider = provider.toLowerCase();
    lastErrorProvider.ts = Date.now();
  }

  // [PENDING] console line removed; lifecycle is visible via "▶" and "📊 done" lines
  scheduleStatsEvent("pending");
}

function hasUsageKey(db, keyId) {
  return Boolean(db.get("SELECT 1 FROM apiKeys WHERE id = ?", [keyId]));
}

export async function hasConfiguredUsageKey(keyId) {
  return hasUsageKey(await getAdapter(), keyId);
}

export async function getActiveRequests(keyId = null) {
  const db = await getAdapter();
  // One read per scope and notification wave, not one recent-history query
  // per tab. A later commit must always see a fresh tail.
  let pending = pendingActivityReads.get(db);
  if (!pending) {
    pending = new Map();
    pendingActivityReads.set(db, pending);
  }
  let read = pending.get(keyId);
  if (!read) {
    read = Promise.resolve().then(() => {
      pending.delete(keyId);
      return db.readTransaction(() => readActivity(db, keyId));
    });
    pending.set(keyId, read);
  }
  return read;
}

function readActivity(db, keyId) {
  if (keyId !== null) {
    if (!hasUsageKey(db, keyId)) return null;
    return { activeRequests: [], recentRequests: readRecentUsage(db, keyId), errorProvider: "", pending: { byModel: {}, byAccount: {} } };
  }
  const activeRequests = [];
  const accounts = Object.entries(pendingRequests.byAccount);
  const connectionMap = accounts.length ? getConnectionMapCached(db) : null;

  for (const [connectionId, models] of accounts) {
    for (const [modelKey, count] of Object.entries(models)) {
      if (count > 0) {
        const accountName = connectionMap[connectionId] || `Account ${connectionId.slice(0, 8)}...`;
        const match = modelKey.match(/^(.*) \((.*)\)$/);
        activeRequests.push({
          model: match ? match[1] : modelKey,
          provider: match ? match[2] : "unknown",
          account: accountName, count,
        });
      }
    }
  }

  const recentRequests = readRecentUsage(db);
  const errorProvider = (Date.now() - lastErrorProvider.ts < 10000) ? lastErrorProvider.provider : "";
  return { activeRequests, recentRequests, errorProvider, pending: pendingRequests };
}

export function initializeUsagePersistence(db) {
  return initializeOutbox(db, projectUsageTransaction, () => scheduleStatsEvent("update", COMMITTED_USAGE_DEBOUNCE_MS, db));
}

function projectUsageTransaction(db, project) {
  const days = new Map();
  let requests = 0;
  const result = project(entry => {
    if (recordProjectedUsage(db, entry, days)) { requests++; return true; }
    return false;
  });
  for (const [dateKey, day] of days) {
    const saved = db.run(`INSERT INTO usageDaily(dateKey, data) VALUES(?, ?) ON CONFLICT(dateKey) DO UPDATE SET data = excluded.data`, [dateKey, stringifyJson(day)]);
    if (saved.changes !== 1) throw new Error("Daily usage update was ignored");
  }
  if (requests) {
    const counted = db.run(`INSERT INTO _meta(key, value) VALUES('totalRequestsLifetime', ?) ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + excluded.value`, [String(requests)]);
    if (counted.changes !== 1) throw new Error("Lifetime usage update was ignored");
  }
  return result;
}

function recordedDay(data) {
  const day = parseJson(data);
  if (!day || typeof day !== "object" || Array.isArray(day)) throw new Error("Invalid recorded daily usage");
  return day;
}

function recordProjectedUsage(db, entry, days) {
  const tokens = entry.tokens || {};
  const projectedCachedTokens = reportedCachedTokens(tokens);
  const canonical = canonicalUsageTimestamp(entry.timestamp);
  const timestamp = canonical ?? entry.timestamp ?? "";
  const dateKey = canonical === null ? null : entry.dateKey || getLocalDateKey(timestamp);
  const sourceTimestamp = entry.sourceTimestamp ?? (canonical !== null && canonical !== entry.timestamp ? entry.timestamp : null);
  const inserted = db.run(
    `INSERT INTO usageHistory(eventId, timestamp, sourceTimestamp, provider, model, connectionId, apiKey, apiKeyId, apiKeyDigest, endpoint, promptTokens, completionTokens, cost, status, tokens, meta, ttftMs, totalMs) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(eventId) DO NOTHING`,
    [entry.eventId, timestamp, sourceTimestamp, entry.provider, entry.model, entry.connectionId,
      entry.apiKeyMasked ?? null, entry.apiKeyId ?? null, entry.apiKeyDigest ?? null, entry.endpoint,
      usageCount(tokens.prompt_tokens !== undefined ? tokens.prompt_tokens : tokens.input_tokens) ?? 0,
      usageCount(tokens.completion_tokens !== undefined ? tokens.completion_tokens : tokens.output_tokens) ?? 0,
      entry.cost, entry.status, stringifyJson(tokens), stringifyJson({ inputCost: entry.inputCost, cachedCost: entry.cachedCost, outputCost: entry.outputCost, quote: entry.quote, dateKey, canonicalTokens: entry.canonicalTokens, projectedCachedTokens }),
      Number.isFinite(entry.latency?.ttft) && entry.latency.ttft >= 0 ? Math.round(entry.latency.ttft) : null,
      Number.isFinite(entry.latency?.total) && entry.latency.total >= 0 ? Math.round(entry.latency.total) : null]);
  // The unique event index also covers replay from an older writer. Only
  // check history on the exceptional path so an ignored insert cannot be
  // mistaken for a duplicate and silently removed from the durable queue.
  if (!inserted.changes) {
    if (db.get("SELECT 1 FROM usageHistory WHERE eventId = ?", [entry.eventId])) return false;
    throw new Error("Usage history insert was ignored");
  }
  if (dateKey !== null) {
    let day = days.get(dateKey);
    if (day === undefined) {
      const row = db.get(`SELECT data FROM usageDaily WHERE dateKey = ?`, [dateKey]);
      day = row ? recordedDay(row.data) : {
        requests: 0, promptTokens: 0, completionTokens: 0, cost: 0,
        costCoverage: requestCostCoverage({ cost: 0, inputCost: 0, cachedCost: 0, outputCost: 0 }),
        byProvider: {}, byModel: {}, byAccount: {}, byApiKey: {}, byEndpoint: {},
      };
      days.set(dateKey, day);
    }
    aggregateEntryToDay(day, entry, projectedCachedTokens);
  }
  return true;
}

function agreesWithRecordedCosts(recorded, next) {
  return Object.entries(next).every(([field, amount]) => {
    const previous = recorded?.[field];
    return !Number.isFinite(previous) || Math.abs(amount - previous) <= 8 * Number.EPSILON * Math.max(amount, previous);
  });
}

function bumpUsagePricingRevision(db) {
  db.run(`INSERT INTO _meta(key, value) VALUES('usagePricingRevision', '1')
    ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1`);
}

function hasUnknownRate(quote) {
  return quote?.tier === null || PRICING_RATE_FIELDS.some(field => quote?.[field] === null || quote?.tier?.[field] === null);
}

function protectsRecordedTariff(quote) {
  if (!quote) return false;
  const kind = quote.provenance?.kind;
  if (kind === "operator-override" || quote.provenance?.overriddenFields?.length) return true;
  if (["built-in-estimate", "models-dev-catalog-estimate", "published-provider-tariff"].includes(kind)) return false;
  // Older usage quotes did not always record override provenance. An explicit
  // unknown can be the operator's chosen rate, including on a pricing tier.
  return hasUnknownRate(quote) || quote.service_tiers === null
    || Object.values(quote.service_tiers || {}).some(tier => tier === null || hasUnknownRate(tier));
}

function recoverUsageRow(db, row, days, resolveTariff, calculateBreakdown) {
  const timestamp = canonicalUsageTimestamp(row.timestamp);
  if (!timestamp || (row.sourceTimestamp && canonicalUsageTimestamp(row.sourceTimestamp) !== timestamp)) return false;
  const meta = row.meta == null ? {} : parseJson(row.meta);
  if (!meta || typeof meta !== "object" || Array.isArray(meta) || !isUsd(meta) || !isUsd(meta.quote)
    || !isUsd(meta.quote?.pricing) || protectsRecordedTariff(meta.quote?.pricing)) return false;
  const pricing = resolveTariff(row.provider, row.model, timestamp);
  if (!pricing || !isUsd(pricing)) return false;
  const rawTokens = parseJson(row.tokens, null);
  if (hasReportedAmount(rawTokens) || !isUsd(rawTokens)) return false;
  const tokens = measuredPricingTokens(rawTokens);
  if (!(tokens?.total_tokens > 0)) return false;
  const breakdown = calculateBreakdown(tokens, pricing);
  if (!Number.isFinite(breakdown.totalCost) || !agreesWithRecordedCosts(meta.quote?.breakdown, breakdown)) return false;
  const components = {
    inputCost: breakdown.inputCost + breakdown.cacheCreationCost,
    cachedCost: breakdown.cachedCost,
    outputCost: breakdown.outputCost + breakdown.reasoningCost,
  };
  if (!agreesWithRecordedCosts(meta, components)) return false;

  const before = { cost: row.cost, ...readCostComponents(row.meta) };
  if (!days.patch(row, meta.dateKey, before, { cost: breakdown.totalCost, ...components }, dailyUsageKeys)) return false;

  const recoveredQuote = { timestamp, pricing, breakdown };
  const update = db.run("UPDATE usageHistory SET cost = ?, meta = ? WHERE id = ? AND cost IS NULL",
    [breakdown.totalCost, stringifyJson({ ...meta, ...components, recoveredQuote }), row.id]);
  if (update.changes !== 1) throw new Error("Usage history changed during recovery");
  return true;
}

async function recoverUsagePricing(db, signal) {
  signal?.throwIfAborted();
  const [resolveTariff, { calculateCostBreakdown }] = await Promise.all([
    import("./pricingRepo.js").then(module => module.createHistoricalPricingResolver()),
    import("open-sse/providers/pricing.js"),
  ]);
  signal?.throwIfAborted();
  const maximum = db.get("SELECT MAX(id) AS id FROM usageHistory")?.id ?? 0;
  let afterId = 0;
  let checked = 0;
  let recovered = 0;
  try {
    while (afterId < maximum) {
      signal?.throwIfAborted();
      const result = db.transaction(() => {
        const rows = db.all(`SELECT id, timestamp, sourceTimestamp, provider, model, connectionId, apiKeyId, apiKeyDigest, endpoint, cost, tokens, meta
          FROM usageHistory WHERE id > ? AND id <= ? AND cost IS NULL ORDER BY id LIMIT ?`,
        [afterId, maximum, PRICING_RECOVERY_BATCH_SIZE]);
        const days = dailyPricingBatch(db);
        const changes = rows.filter(row => recoverUsageRow(db, row, days, resolveTariff, calculateCostBreakdown)).length;
        days.flush();
        if (changes) bumpUsagePricingRevision(db);
        return { checked: rows.length, recovered: changes, lastId: rows.at(-1)?.id };
      });
      checked += result.checked;
      recovered += result.recovered;
      if (result.checked < PRICING_RECOVERY_BATCH_SIZE) break;
      afterId = result.lastId;
      await yieldToEventLoop();
    }
    return { checked, recovered };
  } finally {
    if (recovered) scheduleStatsEvent("update", 150, db);
  }
}

export function recoverUnpricedUsage(signal) {
  return queueUsagePricing(signal, db => recoverUsagePricing(db, signal));
}

async function queueUsagePricing(signal, run) {
  signal?.throwIfAborted();
  const db = await getAdapter();
  const previous = pricingRecoveries.get(db);
  // A sync can publish newer evidence while deploy recovery is scanning old
  // rows. Queue its pass so those rows are checked against the new evidence.
  const pending = (previous?.catch(() => {}) ?? Promise.resolve()).then(() => run(db));
  pricingRecoveries.set(db, pending);
  try {
    return await pending;
  } finally {
    if (pricingRecoveries.get(db) === pending) pricingRecoveries.delete(db);
  }
}

// Explicit current-rate valuation. Automatic recovery above only uses dated
// evidence applicable at request time and never replaces an existing amount.
export async function repriceUsage({
  period = "all", mode = "missing", dryRun = true, includeApiReferences = false, signal, now = new Date(),
} = {}) {
  if (!["missing", "refresh"].includes(mode) || typeof dryRun !== "boolean" || typeof includeApiReferences !== "boolean") {
    throw new TypeError("Invalid usage repricing options");
  }
  const from = usagePeriodStart(period, now) ?? "";
  const pricedAt = now.toISOString();
  return queueUsagePricing(signal, async db => {
    signal?.throwIfAborted();
    const revision = readScopeRevision(db, ["pricing", "connectionImport"]);
    const [resolveQuote, { calculateCostBreakdown }] = await Promise.all([
      import("./pricingRepo.js").then(module => module.createCurrentUsagePricingResolver(pricedAt, {
        includeApiReferences, recordProvenance: true,
      })),
      import("open-sse/providers/pricing.js"),
    ]);
    const result = {
      period, mode, dryRun, includeApiReferences, pricedAt, currency: "USD",
      checked: 0, eligible: 0, updated: 0, recovered: 0, refreshed: 0, skipped: 0, apiReferences: 0,
      previousKnownCost: 0, estimatedCost: 0,
      skippedByReason: { protected: 0, invalidUsage: 0, unavailable: 0, unchanged: 0, unsafeAggregate: 0 },
    };
    const maxId = db.get("SELECT MAX(id) AS id FROM usageHistory")?.id ?? 0;
    const query = `SELECT id, timestamp, sourceTimestamp, provider, model, connectionId, apiKeyId, apiKeyDigest, endpoint, cost, tokens, meta
      FROM usageHistory WHERE timestamp >= ? AND timestamp <= ? AND id <= ? AND (timestamp, id) > (?, ?)
      AND ${CANONICAL_USAGE_TIMESTAMP_SQL} ${mode === "missing" ? "AND cost IS NULL" : ""}
      ORDER BY timestamp, id LIMIT ?`;
    const transaction = dryRun ? db.readTransaction.bind(db) : db.transaction.bind(db);
    const quotes = new Map();
    const resolve = (provider, model) => {
      const key = JSON.stringify([provider, model]);
      if (!quotes.has(key)) {
        if (quotes.size >= 1024) quotes.clear();
        quotes.set(key, resolveQuote(provider, model));
      }
      return quotes.get(key);
    };
    let afterTimestamp = from;
    let afterId = 0;
    try {
      for (;;) {
        signal?.throwIfAborted();
        const page = transaction(() => {
          // Never cross an operator tariff edit or database import while
          // yielding the SQLite writer lock between batches.
          if (readScopeRevision(db, ["pricing", "connectionImport"]) !== revision) {
            throw new Error("Pricing or database changed during repricing. Rerun with a fresh preview.");
          }
          const rows = db.all(query, [afterTimestamp, pricedAt, maxId, afterTimestamp, afterId, PRICING_RECOVERY_BATCH_SIZE]);
          const days = dailyPricingBatch(db);
          let changes = 0;
          for (const row of rows) {
            const candidate = revalueCandidate(row, resolve, calculateCostBreakdown, pricedAt);
            result.checked++;
            const { cost, before, after, meta, dateKey } = candidate;
            if (candidate.reason || !days.patch(row, dateKey, before, after, dailyUsageKeys)) {
              result.skipped++;
              result.skippedByReason[candidate.reason || "unsafeAggregate"]++;
              continue;
            }
            result.eligible++;
            if (row.cost === null) result.recovered++;
            else result.refreshed++;
            if (candidate.apiReference) result.apiReferences++;
            result.previousKnownCost += row.cost ?? 0;
            result.estimatedCost += cost;
            if (!dryRun) {
              const update = db.run("UPDATE usageHistory SET cost = ?, meta = ? WHERE id = ? AND cost IS ?", [cost, meta, row.id, row.cost]);
              if (update.changes !== 1) throw new Error("Usage history changed during repricing");
              changes++;
            }
          }
          if (changes) {
            days.flush();
            bumpUsagePricingRevision(db);
          }
          return { changes, count: rows.length, last: rows.at(-1) };
        });
        result.updated += page.changes;
        if (page.count < PRICING_RECOVERY_BATCH_SIZE) break;
        afterTimestamp = page.last.timestamp;
        afterId = page.last.id;
        await yieldToEventLoop(undefined, { signal });
      }
      return result;
    } finally {
      if (result.updated) scheduleStatsEvent("update", 150, db);
    }
  });
}

export async function enqueueRequestUsage(entry) {
  if (!entry || typeof entry !== "object") throw new TypeError("Usage entry is required");
  // Only the isolated Bun profile launcher may install a dedicated usage
  // ledger. Capture it before the first await, including during shutdown.
  const ledger = globalThis[Symbol.for("kitsunerouter.nativeUsageLedger.v1")];
  const submitted = structuredClone({
    eventId: entry.eventId, timestamp: entry.timestamp ?? new Date().toISOString(), provider: entry.provider || null, model: entry.model || null,
    connectionId: entry.connectionId || null, apiKey: entry.apiKey || null, endpoint: entry.endpoint || null,
    status: entry.status || "ok", tokens: entry.tokens || {}, latency: entry.latency || null,
  });
  if (Buffer.byteLength(JSON.stringify(submitted)) > 128 * 1024) {
    throw Object.assign(new Error("Usage input exceeds accounting record limit"), { code: "USAGE_EVENT_TOO_LARGE" });
  }
  const db = await getAdapter();
  const state = initializeUsagePersistence(db);
  let eventId = submitted.eventId || state.identities.get(entry);
  if (!eventId) { eventId = randomUUID(); state.identities.set(entry, eventId); }
  if (typeof eventId !== "string" || !eventId || eventId.length > 200) throw new TypeError("Invalid usage eventId");
  const originalTimestamp = submitted.timestamp;
  const timestamp = canonicalUsageTimestamp(originalTimestamp);
  if (timestamp === null && !isValidCivilUsageTimestamp(originalTimestamp)) throw new TypeError("Invalid usage timestamp");
  // Date filters and the timestamp index compare ISO strings. Accepted offsets
  // must represent the same UTC instant as Z timestamps, retaining milliseconds.
  submitted.timestamp = timestamp ?? originalTimestamp;
  if (timestamp !== null && typeof originalTimestamp === "string" && originalTimestamp !== timestamp) submitted.sourceTimestamp = originalTimestamp;
  try {
    if (!entry.eventId) Object.defineProperty(entry, "eventId", { value: eventId, configurable: true });
    if (!entry.timestamp) entry.timestamp = submitted.timestamp;
  } catch {}
  const pending = state.admissions.get(eventId);
  if (pending) return pending;
  let snapshot = state.snapshots.get(entry);
  if (!snapshot || snapshot.eventId !== eventId) {
    const canonicalTokens = submitted.tokens?.token_counts_missing === true && submitted.tokens.cost === undefined
      ? { token_counts_missing: true }
      : canonicalizeUsage(submitted.tokens);
    if (submitted.tokens.audio_pricing_unavailable === true && canonicalTokens) canonicalTokens.audio_pricing_unavailable = true;
    if (submitted.tokens.video_pricing_unavailable === true && canonicalTokens) canonicalTokens.video_pricing_unavailable = true;
    // A direct producer may report an aggregate or charge without a split.
    // Retain its raw fields, but carry the evidence already established by
    // canonicalization to both the quote and all downstream projections.
    if (canonicalTokens?.token_counts_missing) submitted.tokens.token_counts_missing = true;
    if (canonicalTokens?.token_counts_partial && submitted.tokens.total_tokens !== undefined) submitted.tokens.token_counts_partial = true;
    // Freeze the identity before pricing or queueing can yield to a key
    // rotation/import. Keep the caller's credential out of the retry snapshot.
    if (submitted.apiKey != null) {
      if (!ledger) Object.assign(submitted, resolveUsageKey(db, submitted.apiKey));
      submitted.apiKey = null;
    }
    snapshot = submitted;
    snapshot.eventId = eventId;
    snapshot.dateKey = timestamp !== null ? getLocalDateKey(submitted.timestamp) : null;
    snapshot.canonicalTokens = canonicalTokens;
    // The accounting quote retains the literal accepted timestamp as provenance,
    // while its record/index uses UTC. Keep this bookkeeping off the payload.
    Object.defineProperty(snapshot, acceptedQuoteTimestamp, { value: originalTimestamp });
  }
  // Count the complete input snapshot (including canonical tokens or a frozen
  // retry quote) while it waits. Only the active pricing group can expand it.
  const bytes = Buffer.byteLength(JSON.stringify(snapshot));
  const operation = admitUsage(state, eventId, bytes, async () => {
    if (!ledger && hasAcceptedUsage(db, eventId)) { state.duplicates++; return { eventId, accepted: true, duplicate: true }; }
    if (!Object.hasOwn(snapshot, "quote")) {
      const { cost, breakdown, pricing } = await calculateCost(snapshot.provider, snapshot.model, snapshot.tokens, snapshot.timestamp);
      snapshot.cost = cost;
      snapshot.inputCost = addNullableCost(breakdown.inputCost, breakdown.cacheCreationCost);
      snapshot.cachedCost = breakdown.cachedCost;
      snapshot.outputCost = addNullableCost(breakdown.outputCost, breakdown.reasoningCost);
      snapshot.quote = { provider: snapshot.provider, model: snapshot.model, timestamp: snapshot[acceptedQuoteTimestamp] ?? snapshot.timestamp, pricing: pricing ?? null, breakdown };
    }
    // The native ledger commits a sanitized history row and its aggregate
    // together. Never queue a second copy in the temporary profile database.
    if (ledger) return ledger(snapshot);
    return queueOutboxAcceptance(db, snapshot);
  });
  // Preserve a frozen quote if a write fails and this caller retries. Once
  // the receipt is durable the database owns the identity and quote.
  state.snapshots.set(entry, snapshot);
  const receipt = await operation;
  if (state.snapshots.get(entry) === snapshot) state.snapshots.delete(entry);
  return receipt;
}

function subtractProjectedMeasures(bucket, values) {
  if (bucket.tokenCoverage) mergeTokenCoverage(bucket, values, -1);
  if (Number.isFinite(bucket.totalTokens)) bucket.totalTokens -= totalTokensOf(values) ?? 0;
  bucket.requests--;
  for (const field of ["promptTokens", "completionTokens", "cachedTokens", "cost", ...COMPONENT_COST_FIELDS]) {
    if (Number.isFinite(bucket[field]) && Number.isFinite(values[field])) bucket[field] -= values[field];
  }
  for (const [field, coverage] of Object.entries(values.costCoverage)) {
    const retained = bucket.costCoverage?.[field];
    if (!retained || retained.knownCost === null || retained.unknownRequests === null) continue;
    retained.knownCost = Math.max(0, retained.knownCost - (coverage.knownCost ?? 0));
    retained.unknownRequests -= coverage.unknownRequests ?? 0;
    if (retained.unknownRequests === 0) bucket[field === "totalCost" ? "cost" : field] = retained.knownCost;
  }
}

function backfillUsageEndpoint(db, eventId, endpoint) {
  let row = db.get(`SELECT * FROM usageHistory WHERE eventId = ?`, [eventId]);
  if (!row || row.endpoint || !endpoint) return row;
  db.transaction(() => {
    row = db.get(`SELECT * FROM usageHistory WHERE eventId = ?`, [eventId]);
    if (!row || row.endpoint) return;
    const moved = db.run(`UPDATE usageHistory SET endpoint = ? WHERE eventId = ? AND (endpoint IS NULL OR endpoint = '')`, [endpoint, eventId]);
    if (moved.changes !== 1) throw new Error("Usage endpoint update was ignored");
    row.endpoint = endpoint;
    db.run(`INSERT INTO _meta(key, value) VALUES('usageEndpointRevision', '1')
      ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1`);
    const meta = parseJson(row.meta, {});
    const dateKey = meta?.dateKey || (canonicalUsageTimestamp(row.timestamp) !== null ? getLocalDateKey(row.timestamp) : null);
    if (dateKey === null) return;
    const daily = db.get(`SELECT data FROM usageDaily WHERE dateKey = ?`, [dateKey]);
    if (!daily) return;
    const day = recordedDay(daily.data);
    const oldKey = `Unknown|${row.model}|${row.provider || "unknown"}`;
    const nextKey = `${endpoint}|${row.model}|${row.provider || "unknown"}`;
    const old = day.byEndpoint?.[oldKey];
    if (old) {
      const entry = { ...row, tokens: parseJson(row.tokens, {}), ...readCostComponents(row.meta) };
      // Move the contribution already included in this daily summary. Older
      // rows did not add nested cache counts, although live history can read them.
      const cachedTokens = meta?.projectedCachedTokens ?? usageCount(legacyCachedTokens(entry.tokens)) ?? 0;
      const values = projectedMeasures(entry, cachedTokens);
      subtractProjectedMeasures(old, values);
      if (old.requests <= 0) delete day.byEndpoint[oldKey];
      addToCounter(day.byEndpoint, nextKey, { ...values, meta: { endpoint, rawModel: row.model, provider: row.provider } });
      const saved = db.run(`UPDATE usageDaily SET data = ? WHERE dateKey = ?`, [stringifyJson(day), dateKey]);
      if (saved.changes !== 1) throw new Error("Daily usage endpoint update was ignored");
    }
  });
  scheduleStatsEvent("update", COMMITTED_USAGE_DEBOUNCE_MS, db);
  return row;
}

export async function saveRequestUsage(entry) {
  const accepted = await enqueueRequestUsage(entry);
  if (accepted.projected) return accepted;
  const db = await getAdapter();
  const deadline = Date.now() + 35_000;
  let row;
  do {
    projectOutboxBatch(db, { eventId: accepted.eventId, force: true });
    row = backfillUsageEndpoint(db, accepted.eventId, entry.endpoint);
    if (row) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  } while (Date.now() < deadline);
  if (!row) throw Object.assign(new Error("Usage accepted but projection did not become visible before deadline"), { code: "USAGE_PROJECTION_PENDING", eventId: accepted.eventId });
  try {
    entry._persistedUsageId = Number(row.id);
    entry._endpointPersisted = Boolean(row.endpoint);
    entry.cost = row.cost;
    Object.assign(entry, readCostComponents(row.meta));
  } catch {}
  return { ...accepted, projected: true, id: Number(row.id) };
}

export async function getUsageQueueMetrics() {
  const db = await getAdapter();
  initializeUsagePersistence(db);
  return usageOutboxMetrics(db);
}

export async function flushUsageQueue({ deadline = Date.now() + 5000, stop = false } = {}) {
  const db = await getAdapter();
  const state = initializeUsagePersistence(db);
  if (stop) state.stopped = true;
  if (state.timer) { clearTimeout(state.timer); state.timer = null; }
  try {
    while (Date.now() < deadline) {
      let processed = 0;
      try { processed = projectOutboxBatch(db, { force: true }); }
      catch { state.errors++; }
      if (!state.admissions.size && !db.get("SELECT 1 AS pending FROM usageOutbox LIMIT 1")) {
        const metrics = usageOutboxMetrics(db);
        if (!metrics.depth) return { ...metrics, drained: true };
      }
      // Keep draining while progress is possible. Yield to other I/O without
      // imposing one timer tick on every committed writer batch.
      if (processed) await yieldToEventLoop();
      else await new Promise(resolve => setTimeout(resolve, 5));
    }
    return { ...usageOutboxMetrics(db), drained: false };
  } finally {
    // Another worker may accept usage after an idle or timed-out flush.
    if (!stop) scheduleOutbox(db);
  }
}

export async function getUsageHistory(filter = {}) {
  const db = await getAdapter();
  const conds = [];
  const params = [];

  if (filter.provider) { conds.push("provider = ?"); params.push(filter.provider); }
  if (filter.model) { conds.push("model = ?"); params.push(filter.model); }
  if (filter.startDate) { conds.push("timestamp >= ?"); params.push(new Date(filter.startDate).toISOString()); }
  if (filter.endDate) { conds.push("timestamp <= ?"); params.push(new Date(filter.endDate).toISOString()); }
  if (filter.startDate || filter.endDate) conds.push(CANONICAL_USAGE_TIMESTAMP_SQL);
  if (Number.isSafeInteger(filter.afterId) && filter.afterId > 0) { conds.push("id > ?"); params.push(filter.afterId); }

  // Optional cursor paging (afterId + limit, capped) keeps full-history
  // scans bounded for large deployments (cheaper-inference/OmniRoute#22825
  // analog). Omitting both preserves the legacy unbounded read.
  const limit = Number.isSafeInteger(filter.limit) && filter.limit > 0 ? Math.min(filter.limit, 10000) : null;
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const sql = `SELECT id, timestamp, provider, model, connectionId, apiKey, endpoint, cost, status, tokens, meta FROM usageHistory ${where} ORDER BY id ASC${limit ? " LIMIT ?" : ""}`;
  const rows = db.all(sql, limit ? [...params, limit] : params);

  return rows.map((r) => ({
    id: r.id,
    timestamp: r.timestamp, provider: r.provider, model: r.model,
    connectionId: r.connectionId, apiKeyMasked: maskApiKey(r.apiKey), endpoint: r.endpoint,
    cost: r.cost, status: r.status, tokens: parseJson(r.tokens, {}),
    ...readCostComponents(r.meta),
  }));
}

// Load daily reports and any *future* attempts already projected into the
// open day in the same SQLite snapshot. Do not replace older rollup-only days
// with a history scan or mutate their persisted amounts.
function readCalendarWindow(db, dateStart, now) {
  const today = getLocalDateKey(now);
  const first = dateStart ? getLocalDateKey(dateStart) : "";
  const days = db.all(`SELECT dateKey, data FROM usageDaily
    WHERE dateKey BETWEEN ? AND ? AND dateKey = date(dateKey, '+0 days') ORDER BY dateKey`, [first, today]);
  if (days.at(-1)?.dateKey !== today) return days;
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  days.at(-1).future = db.all(`SELECT provider, model, connectionId, apiKeyId, apiKeyDigest, endpoint, cost, tokens, meta
      FROM usageHistory WHERE timestamp > ? AND timestamp < ? AND ${CANONICAL_USAGE_TIMESTAMP_SQL}`,
    [now.toISOString(), tomorrow.toISOString()]);
  return days;
}

function calendarTotals(record) {
  const day = recordedDay(record.data);
  for (const row of record.future || []) {
    const meta = parseJson(row.meta, {});
    // Only subtract rows with a recorded projection into this exact day.
    if (meta?.dateKey !== record.dateKey) continue;
    const tokens = parseJson(row.tokens, {}) || {};
    const values = projectedMeasures({ ...row, tokens, inputCost: meta.inputCost, cachedCost: meta.cachedCost, outputCost: meta.outputCost },
      meta.projectedCachedTokens ?? usageCount(legacyCachedTokens(tokens)) ?? 0);
    subtractProjectedMeasures(day, values);
    for (const [axis, key] of Object.entries(dailyUsageKeys(row))) {
      if (!day[axis] || !Object.hasOwn(day[axis], key)) continue;
      const group = day[axis][key];
      subtractProjectedMeasures(group, values);
      if (!group.requests) delete day[axis][key];
    }
  }
  return day;
}

// Match recordedTokens for minute, key and chart queries. Older imports can
// have stale/default integer columns even when the original JSON is intact.
const INCOMPLETE_SQL = `CASE WHEN instr(tokens, '"token_counts_') AND json_valid(tokens)
  THEN json_type(tokens, '$.token_counts_partial') = 'true' OR json_type(tokens, '$.token_counts_missing') = 'true' END`;
function splitCountSql(primary, native, stored) {
  const fallback = `CASE WHEN timestamp IS NOT NULL AND COALESCE(${stored}, 0) BETWEEN 0 AND 9007199254740991
    AND COALESCE(${stored}, 0) = CAST(COALESCE(${stored}, 0) AS INTEGER) THEN COALESCE(${stored}, 0) END`;
  return `CASE WHEN json_valid(tokens)
    THEN ${usageCountSql("tokens", [primary, native], `CASE WHEN ${INCOMPLETE_SQL} THEN NULL ELSE ${fallback} END`)}
    ELSE ${fallback} END`;
}
const PROMPT_SQL = splitCountSql("prompt_tokens", "input_tokens", "promptTokens");
const COMPLETION_SQL = splitCountSql("completion_tokens", "output_tokens", "completionTokens");
const TOTAL_SQL = `CASE WHEN ${INCOMPLETE_SQL} THEN ${usageCountSql("tokens", ["total_tokens"])} ELSE (${PROMPT_SQL}) + (${COMPLETION_SQL}) END`;
const COST_SQL = `CASE WHEN cost BETWEEN 0 AND ${Number.MAX_VALUE} THEN cost END`;

// COUNT(timestamp) excludes the unmatched side of a configured-key LEFT JOIN.
// An empty window is zero; an unknown contribution makes just that sum null.
function completeSum(column, filter = "") {
  return `CASE WHEN COUNT(timestamp)${filter} = COUNT(${column})${filter} THEN TOTAL(${column})${filter} END`;
}

function windowMeasures(prefix, boundary) {
  const filter = boundary ? ` FILTER (WHERE timestamp >= ${boundary})` : "";
  return `COUNT(timestamp)${filter} AS ${prefix}Requests,
    ${completeSum(PROMPT_SQL, filter)} AS ${prefix}Prompt,
    ${completeSum(COMPLETION_SQL, filter)} AS ${prefix}Completion,
    ${completeSum(TOTAL_SQL, filter)} AS ${prefix}Total,
    TOTAL(${COST_SQL})${filter} AS ${prefix}KnownCost,
    COUNT(timestamp)${filter} - COUNT(${COST_SQL})${filter} AS ${prefix}Unknown`;
}

function keyWindow(row, prefix) {
  const knownCost = row[`${prefix}KnownCost`];
  const unknownRequests = row[`${prefix}Unknown`];
  return {
    requests: row[`${prefix}Requests`], promptTokens: row[`${prefix}Prompt`],
    completionTokens: row[`${prefix}Completion`], totalTokens: row[`${prefix}Total`],
    cost: unknownRequests ? null : knownCost, costCoverage: { totalCost: { knownCost, unknownRequests } },
  };
}

// One indexed query across the configured keys. All requested windows share
// the same statement snapshot, without reading credentials or grouping names.
function readKeyWindows(db, keyId, start, now, summary) {
  const params = summary
    ? [usagePeriodStart("today", now), usagePeriodStart("30d", now), now.toISOString()]
    : start ? [start, now.toISOString()] : [now.toISOString()];
  if (keyId !== null) params.push(keyId);
  return db.all(`SELECT k.id AS keyId, k.name AS keyName, MAX(timestamp) AS lastUsed,
      ${windowMeasures("period")}
      ${summary ? `, ${windowMeasures("today", "?1")}, ${windowMeasures("month", "?2")}` : ""}
    FROM apiKeys k LEFT JOIN usageHistory ON apiKeyId = k.id
      AND ${start ? "timestamp >= ? AND " : ""}timestamp <= ? AND ${CANONICAL_USAGE_TIMESTAMP_SQL}
    ${keyId === null ? "" : "WHERE k.id = ?"}
    GROUP BY k.id ORDER BY k.createdAt, k.id`, params);
}

export async function getKeyUsage(period = "7d", keyId = null, range = null) {
  const db = await getAdapter();
  const now = range?.end ?? new Date();
  return readKeyWindows(db, keyId, range?.start ?? usagePeriodStart(period, now), now, false).map(row => ({
    keyId: row.keyId, keyName: row.keyName, lastUsed: row.lastUsed, ...keyWindow(row, "period"),
  }));
}

export async function getKeyUsageSummary(keyId = null) {
  const db = await getAdapter();
  return readKeyWindows(db, keyId, null, new Date(), true).map(row => ({
    keyId: row.keyId, keyName: row.keyName, lastUsed: row.lastUsed,
    today: keyWindow(row, "today"), "30d": keyWindow(row, "month"), all: keyWindow(row, "period"),
  }));
}

function readUsageLatency(db, dateStart, nowIso, keyId = null) {
  try {
    const where = `${dateStart ? "WHERE timestamp >= ? AND timestamp <= ?" : "WHERE timestamp <= ?"} AND ${CANONICAL_USAGE_TIMESTAMP_SQL}${keyId === null ? "" : " AND apiKeyId = ?"}`;
    const params = dateStart ? [dateStart, nowIso] : [nowIso];
    if (keyId !== null) params.push(keyId);
    // Ties share a histogram entry. Rank offsets stay identical to ORDER BY
    // with floor(n * fraction), including the upper median for an even sample.
    const row = db.get(
      `WITH histogram AS (
         SELECT ttftMs, COUNT(*) AS samples FROM usageHistory
         ${where} AND ttftMs BETWEEN 0 AND 9007199254740991 GROUP BY ttftMs
       ), ranked AS (
         SELECT ttftMs, samples, SUM(samples) OVER (ORDER BY ttftMs) AS cumulative,
                SUM(samples) OVER () AS population
         FROM histogram
       )
       SELECT SUM(samples) AS n, MIN(ttftMs) AS min, MAX(ttftMs) AS max,
              TOTAL(ttftMs * 1.0 * samples) / SUM(samples) AS mean,
              MIN(CASE WHEN cumulative > CAST(population * 0.5 AS INTEGER) THEN ttftMs END) AS median,
              MIN(CASE WHEN cumulative > CAST(population * 0.9 AS INTEGER) THEN ttftMs END) AS p90
       FROM ranked`,
      params
    );
    if (!row?.n) return undefined;
    return {
      samples: row.n,
      ttftMinMs: row.min,
      ttftMeanMs: Math.round(row.mean),
      ttftMedianMs: row.median,
      ttftP90Ms: row.p90,
      ttftMaxMs: row.max,
    };
  } catch {
    // Latency measurements are optional in a usage response.
    return undefined;
  }
}

function readUsageStatsSnapshot(db, { now, tenMinutesAgo, dateStart, useDailySummary, keyId, range }) {
  const nowIso = now.toISOString();
  return db.readTransaction(() => {
    // Resolve and apply the key inside one read transaction, including the
    // recent window and latency histogram. A deleted key must never fall back
    // to an unscoped request, even across concurrent dashboard updates.
    const bindings = keyId === null ? [] : [keyId];
    const keys = db.all(`SELECT id, name FROM apiKeys${keyId === null ? "" : " WHERE id = ?"}`, bindings);
    if (keyId !== null && !keys.length) return null;
    const scope = keyId === null ? "" : " AND apiKeyId = ?";
    // Never read secrets, provider JSON or rotation state for display labels.
    const snapshot = {
      keys,
      connectionMap: readConnectionLabels(db),
      nodes: db.all("SELECT id, name FROM providerNodes WHERE name IS NOT NULL"),
      recentRequests: readRecentUsage(db, keyId, nowIso, range?.start),
      recent10: db.all(
        `SELECT substr(timestamp, 1, 16) AS minute, COUNT(*) AS requests,
                ${completeSum(PROMPT_SQL)} AS promptTokens, ${completeSum(COMPLETION_SQL)} AS completionTokens,
                ${completeSum(TOTAL_SQL)} AS totalTokens, ${completeSum(COST_SQL)} AS cost
           FROM usageHistory WHERE timestamp >= ? AND timestamp <= ? AND ${CANONICAL_USAGE_TIMESTAMP_SQL}${scope}
           GROUP BY minute`,
        [tenMinutesAgo.toISOString(), nowIso, ...bindings]
      ),
      latency: readUsageLatency(db, dateStart, nowIso, keyId),
    };
    if (useDailySummary) {
      const params = [dateStart ?? "", nowIso];
      const where = `WHERE timestamp >= ? AND timestamp <= ? AND ${CANONICAL_USAGE_TIMESTAMP_SQL}`;
      snapshot.days = readCalendarWindow(db, dateStart, now);
      snapshot.lastUsed = db.all(
        `SELECT model, provider, connectionId, apiKeyId, apiKeyDigest, endpoint, MAX(timestamp) AS lastUsed
           FROM usageHistory ${where} GROUP BY model, provider, connectionId, apiKeyId, apiKeyDigest, endpoint`, params
      );
    } else {
      snapshot.history = db.all(
        `SELECT timestamp, provider, model, connectionId, apiKey AS apiKeyMasked, apiKeyId, apiKeyDigest, endpoint, promptTokens, completionTokens, cost, tokens, meta
           FROM usageHistory WHERE ${dateStart ? "timestamp >= ? AND " : ""}timestamp <= ? AND ${CANONICAL_USAGE_TIMESTAMP_SQL}${scope}`,
        dateStart ? [dateStart, nowIso, ...bindings] : [nowIso, ...bindings]
      );
    }
    return snapshot;
  });
}

export async function getUsageStats(period = "all", keyId = null, range = null) {
  if (!USAGE_PERIODS.has(period)) throw new RangeError("Invalid usage period");
  const db = await getAdapter();
  let pending = pendingStatsReads.get(db);
  if (!pending) {
    pending = new Map();
    pendingStatsReads.set(db, pending);
  }
  const revision = readScopeRevision(db, USAGE_LABEL_SCOPES);
  const requestKey = JSON.stringify([period, keyId, range?.start, range?.end]);
  const active = pending.get(requestKey);
  if (active?.revision === revision) return active.read;
  // Coalesce same-turn readers only until the snapshot starts. A later
  // commit must never be hidden behind a previously completed report.
  const read = Promise.resolve().then(() => {
    if (pending.get(requestKey)?.read === read) pending.delete(requestKey);
    return calculateUsageStats(period, db, keyId, range);
  });
  pending.set(requestKey, { revision, read });
  return read;
}

function keyBreakdown(groups, entry, names, rawModel, provider, displayName, lastUsed) {
  const key = usageKeyBucket(entry, rawModel, provider);
  if (groups[key]) return groups[key];
  const apiKeyMasked = maskApiKey(entry.apiKeyMasked);
  const keyId = entry.apiKeyId || undefined;
  const keyName = (keyId && names[keyId]) || apiKeyMasked || "Local (No API Key)";
  const group = {
    requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0,
    rawModel, provider: displayName, apiKeyMasked, keyName, keyId, apiKeyKey: apiKeyMasked || "local-no-key", lastUsed,
  };
  if (entry.apiKeyDigest) group.keyGroupId = `anon-${entry.apiKeyDigest}`;
  groups[key] = group;
  return group;
}

// Use the same null semantics for live history and every retained breakdown.
// In particular a sum of known parts is not the price of a mixed legacy row.
function addReportMeasures(target, values, lastUsed) {
  const coverage = values.tokenCoverage;
  target.requests += values.requests ?? 0;
  target.promptTokens = addNullableCost(target.promptTokens, coverage?.prompt ? null : values.promptTokens);
  target.completionTokens = addNullableCost(target.completionTokens, coverage?.completion ? null : values.completionTokens);
  target.cachedTokens = addNullableCost(target.cachedTokens, coverage?.cached ? null : values.cachedTokens);
  target.totalTokens = addNullableCost(target.totalTokens, totalTokensOf(values));
  mergeCostCoverage(target, values);
  target.cost = target.costCoverage.totalCost.unknownRequests === 0 ? addNullableCost(target.cost, values.cost) : null;
  for (const field of COMPONENT_COST_FIELDS) {
    if (target[field] === undefined && values[field] === undefined) continue;
    target[field] = target.costCoverage[field].unknownRequests === 0 ? addNullableCost(target[field], values[field]) : null;
  }
  if (lastUsed && (!target.lastUsed || lastUsed > target.lastUsed)) target.lastUsed = lastUsed;
}

function dailyRequests(day) {
  return day.requests ?? Object.values(day.byProvider || {}).reduce((sum, p) => sum + (p.requests || 0), 0);
}

function calculateUsageStats(period, db, keyId, range) {
  const now = range?.end ?? new Date();
  const currentMinuteStart = Math.floor(now.getTime() / 60000) * 60000;
  const tenMinutesAgo = new Date(Math.max(currentMinuteStart - 9 * 60 * 1000, range ? Date.parse(range.start) : -Infinity));
  const useDailySummary = keyId === null && period !== "24h" && period !== "today";
  const dateStart = range?.start ?? usagePeriodStart(period, now);
  const snapshot = readUsageStatsSnapshot(db, { now, tenMinutesAgo, dateStart, useDailySummary, keyId, range });
  if (!snapshot) return null;
  const { connectionMap } = snapshot;
  const providerNodeNameMap = Object.create(null);
  const apiKeyMap = Object.create(null);
  for (const node of snapshot.nodes) providerNodeNameMap[node.id] = node.name;
  for (const key of snapshot.keys) apiKeyMap[key.id] = key.name;
  // Pending and error indicators belong to the live global view only.
  const live = keyId === null && !range;
  const pending = live ? pendingRequests : { byModel: {}, byAccount: {} };

  const totals = {
    requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, totalTokens: 0, cost: 0,
    costCoverage: requestCostCoverage({ cost: 0, inputCost: 0, cachedCost: 0, outputCost: 0 }),
  };
  const stats = {
    byProvider: Object.create(null), byModel: Object.create(null), byAccount: Object.create(null),
    byApiKey: Object.create(null), byEndpoint: Object.create(null),
    last10Minutes: [],
    pending,
    activeRequests: [],
    recentRequests: snapshot.recentRequests,
    errorProvider: live && (Date.now() - lastErrorProvider.ts < 10000) ? lastErrorProvider.provider : "",
  };
  if (snapshot.latency) stats.latency = snapshot.latency;

  // Active requests
  for (const [connectionId, models] of Object.entries(pending.byAccount)) {
    for (const [modelKey, count] of Object.entries(models)) {
      if (count > 0) {
        const accountName = connectionMap[connectionId] || `Account ${connectionId.slice(0, 8)}...`;
        const match = modelKey.match(/^(.*) \((.*)\)$/);
        stats.activeRequests.push({
          model: match ? match[1] : modelKey,
          provider: match ? match[2] : "unknown",
          account: accountName, count,
        });
      }
    }
  }

  const minuteRows = new Map(snapshot.recent10.map(({ minute, ...totals }) => [minute, totals]));
  for (let i = 0; i < 10; i++) {
    const minute = new Date(currentMinuteStart - (9 - i) * 60000).toISOString().slice(0, 16);
    stats.last10Minutes.push(minuteRows.get(minute) ?? { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, cost: 0 });
  }

  if (useDailySummary) {
    for (const dr of snapshot.days) {
      const dateKey = dr.dateKey;
      const day = calendarTotals(dr);
      day.requests = dailyRequests(day);
      addReportMeasures(totals, day);

      for (const [prov, p] of Object.entries(day.byProvider || {})) {
        addReportMeasures(stats.byProvider[prov] ||= { requests: 0 }, p);
      }

      for (const [mk, m] of Object.entries(day.byModel || {})) {
        const rawModel = m.rawModel || mk.split("|")[0];
        const provider = m.provider || mk.split("|")[1] || "";
        const statsKey = provider ? `${rawModel} (${provider})` : rawModel;
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        if (!stats.byModel[statsKey]) {
          stats.byModel[statsKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, lastUsed: dateKey };
        }
        addReportMeasures(stats.byModel[statsKey], m, dateKey);
      }

      for (const [storedAccountKey, a] of Object.entries(day.byAccount || {})) {
        // Legacy bare-ID buckets folded all account models into one total,
        // leaving only the last model's name. Keep their recorded money but
        // never present that overwritten name as a known per-model allocation.
        const connId = a.connectionId || storedAccountKey;
        const modelAllocationUnknown = storedAccountKey !== accountUsageKey(connId, a.rawModel, a.provider);
        const accountName = connectionMap[connId] || `Account ${connId.slice(0, 8)}...`;
        const rawModel = modelAllocationUnknown ? "" : a.rawModel || "";
        const provider = a.provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        const accountKey = modelAllocationUnknown ? JSON.stringify(["legacy-account", connId, provider, null]) : accountUsageKey(connId, rawModel, provider);
        if (!stats.byAccount[accountKey]) {
          stats.byAccount[accountKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, connectionId: connId, accountName, lastUsed: dateKey,
            ...(provider !== providerDisplayName && { rawProvider: provider }),
            ...(modelAllocationUnknown ? { modelAllocationUnknown: true } : {}),
          };
        }
        addReportMeasures(stats.byAccount[accountKey], a, dateKey);
      }

      for (const ak of Object.values(day.byApiKey || {})) {
        const rawModel = ak.rawModel || "";
        const provider = ak.provider || "";
        const group = keyBreakdown(stats.byApiKey, ak, apiKeyMap, rawModel, provider, providerNodeNameMap[provider] || provider, dateKey);
        addReportMeasures(group, ak, dateKey);
      }

      for (const [epKey, ep] of Object.entries(day.byEndpoint || {})) {
        const endpoint = ep.endpoint || epKey.split("|")[0] || "Unknown";
        const rawModel = ep.rawModel || "";
        const provider = ep.provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        if (!stats.byEndpoint[epKey]) {
          stats.byEndpoint[epKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, endpoint, rawModel, provider: providerDisplayName, lastUsed: dateKey };
        }
        addReportMeasures(stats.byEndpoint[epKey], ep, dateKey);
      }
    }

    // The maximum of the per-combination maxima gives each dimension's
    // precise last-used value while scanning the requested range only once.
    for (const r of snapshot.lastUsed) {
      const modelKey = r.provider ? `${r.model} (${r.provider})` : r.model;
      const accountKey = r.connectionId == null ? null : accountUsageKey(r.connectionId, r.model, r.provider);
      const apiKeyKey = usageKeyBucket(r, r.model, r.provider);
      const endpointKey = `${r.endpoint || "Unknown"}|${r.model}|${r.provider || "unknown"}`;
      let requestDateKey;
      for (const bucket of [stats.byModel[modelKey], accountKey == null ? null : stats.byAccount[accountKey],
        stats.byApiKey[apiKeyKey], stats.byEndpoint[endpointKey]]) {
        if (!bucket) continue;
        if (bucket.lastUsed.length === 10) {
          // A legacy or rollup-only last-used date is a local calendar day.
          // Compare on that calendar before replacing it with a UTC instant.
          requestDateKey ??= getLocalDateKey(r.lastUsed);
          if (requestDateKey < bucket.lastUsed) continue;
        } else if (r.lastUsed <= bucket.lastUsed) continue;
        bucket.lastUsed = r.lastUsed;
      }
    }
  } else {
    // This snapshot accepts only canonical UTC timestamps. Lexical order is
    // chronological, avoiding two Date allocations per dimension per row.
    for (const r of snapshot.history) {
      const tokens = parseJson(r.tokens, {}) || {};
      const measures = { requests: 1, ...recordedTokens(tokens, r), cost: recordedCost(r.cost), ...readCostComponents(r.meta) };
      measures.costCoverage = requestCostCoverage(measures);
      const provider = providerNodeNameMap[r.provider] || r.provider;
      addReportMeasures(totals, measures);
      if (r.provider) addReportMeasures(stats.byProvider[r.provider] ||= { requests: 0 }, measures);

      const modelKey = r.provider ? `${r.model} (${r.provider})` : r.model;
      addReportMeasures(stats.byModel[modelKey] ||= { requests: 0, rawModel: r.model, provider }, measures, r.timestamp);

      if (r.connectionId) {
        const accountKey = accountUsageKey(r.connectionId, r.model, r.provider);
        addReportMeasures(stats.byAccount[accountKey] ||= {
          requests: 0, rawModel: r.model, provider, connectionId: r.connectionId,
          ...(r.provider !== provider && { rawProvider: r.provider }),
          accountName: connectionMap[r.connectionId] || `Account ${r.connectionId.slice(0, 8)}...`,
        }, measures, r.timestamp);
      }

      const key = keyBreakdown(stats.byApiKey, r, apiKeyMap, r.model, r.provider, provider, r.timestamp);
      addReportMeasures(key, measures, r.timestamp);

      const endpoint = r.endpoint || "Unknown";
      const epKey = `${endpoint}|${r.model}|${r.provider || "unknown"}`;
      addReportMeasures(stats.byEndpoint[epKey] ||= { requests: 0, rawModel: r.model, provider, endpoint }, measures, r.timestamp);
    }
  }

  stats.totalRequests = totals.requests;
  stats.totalPromptTokens = totals.promptTokens;
  stats.totalCompletionTokens = totals.completionTokens;
  stats.totalCachedTokens = totals.cachedTokens;
  stats.totalTokens = totals.totalTokens;
  stats.totalCost = totals.cost;
  stats.costCoverage = totals.costCoverage;
  for (const field of COMPONENT_COST_FIELDS) if (totals[field] !== undefined) stats[field] = totals[field];
  return stats;
}

function historyChart(db, starts, now, keyId) {
  // Disjoint indexed ranges: no date conversion of the indexed timestamp and
  // no duplicate boundary events. The last range includes the exact clock time.
  const params = starts.map(time => new Date(time).toISOString());
  params.push(new Date(now + 1).toISOString());
  if (keyId !== null) params.push(keyId);
  const windows = starts.map((_, i) => `(${i}, ?${i + 1}, ?${i + 2})`).join(", ");
  return db.all(`WITH windows(bucket, lo, hi) AS (VALUES ${windows})
    SELECT COUNT(timestamp) AS requests, ${completeSum(TOTAL_SQL)} AS tokens, ${completeSum(COST_SQL)} AS cost
    FROM windows LEFT JOIN usageHistory ON timestamp >= lo AND timestamp < hi AND ${CANONICAL_USAGE_TIMESTAMP_SQL}
      ${keyId === null ? "" : "AND apiKeyId = ?"}
    GROUP BY bucket ORDER BY bucket`, params);
}

export async function getChartData(period = "7d", keyId = null, range = null) {
  const db = await getAdapter();
  const now = range?.end ?? new Date();
  const start = range?.start ?? usagePeriodStart(period, now);
  if (start === null) throw new RangeError("Invalid chart period");
  const first = Date.parse(start);
  const days = range?.days ?? USAGE_CALENDAR_DAYS[period];
  const count = days ?? (period === "24h" ? 24 : Math.floor((now.getTime() - first) / HOUR_MS) + 1);
  // Calendar days are not necessarily 24 hours long. The rolling 24h view,
  // in contrast, always consists of 24 elapsed hours.
  const starts = Array.from({ length: count }, (_, i) => days
    ? new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1 + i).getTime()
    : first + i * HOUR_MS);
  const formatter = new Intl.DateTimeFormat("en-US", days
    ? { month: "short", day: "numeric" } : { hour: "2-digit", minute: "2-digit", hour12: false });
  const labels = starts.map(time => formatter.format(time));
  if (!days) {
    const repeated = new Set(labels.filter((label, i) => labels.indexOf(label) !== i));
    if (repeated.size) {
      const zoned = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hour12: false, timeZoneName: "shortOffset" });
      for (let i = 0; i < labels.length; i++) if (repeated.has(labels[i])) labels[i] = zoned.format(starts[i]);
    }
  }

  if (days && keyId === null) {
    const records = db.readTransaction(() => readCalendarWindow(db, start, now));
    // The rows and buckets are both in local calendar order. Release each
    // parsed breakdown rather than retaining up to 60 of them for a chart.
    let cursor = 0;
    return starts.map((time, i) => {
      const label = labels[i];
      const record = records[cursor];
      if (record?.dateKey !== getLocalDateKey(time)) return { label, requests: 0, tokens: 0, cost: 0 };
      cursor++;
      const day = calendarTotals(record);
      const coverage = day.costCoverage?.totalCost;
      const cost = coverage && coverage.unknownRequests !== 0 ? null : recordedCost(day.cost);
      return { label, requests: dailyRequests(day), tokens: totalTokensOf(day), cost };
    });
  }

  const rows = keyId === null ? historyChart(db, starts, now.getTime(), keyId) : db.readTransaction(() => {
    if (!hasUsageKey(db, keyId)) return null;
    return historyChart(db, starts, now.getTime(), keyId);
  });
  if (rows === null) return null;
  for (let i = 0; i < rows.length; i++) rows[i].label = labels[i];
  return rows;
}

function formatLogDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getDate())}-${pad(date.getMonth() + 1)}-${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

// Usage-backed UI logs remain strings derived from usageHistory. A FAILED log
// event is separate: zero-token failures must not become billable usage rows.
// One terminal event per routed attempt, not one per client request (fallback
// can emit multiple attempts). Early failures that never log are not inferred.
export async function appendRequestLog(entry) {
  const status = typeof entry?.status === "string" ? /^FAILED ([45]\d{2})$/.exec(entry.status)?.[1] : null;
  if (status) requestFailureCounts[status] = (requestFailureCounts[status] || 0) + 1;
}

export function getRequestFailureCounts() {
  return { ...requestFailureCounts };
}

export async function getRecentLogs(limit = 200) {
  try {
    const db = await getAdapter();
    const rows = db.all(
      `SELECT timestamp, provider, model, connectionId, promptTokens, completionTokens, status, tokens FROM usageHistory ORDER BY id DESC LIMIT ?`,
      [limit],
    );
    if (!rows.length) return [];

    const connMap = getConnectionMapCached(db);

    return rows.map((r) => {
      const ts = formatLogDate(new Date(r.timestamp));
      const p = r.provider?.toUpperCase() || "-";
      const m = r.model || "-";
      const label = connMap[r.connectionId];
      const account = label && label !== r.connectionId ? label : r.connectionId?.slice(0, 8) || "-";
      const counts = recordedTokens(parseJson(r.tokens, {}) || {}, r);
      const sent = counts.promptTokens ?? "-";
      const received = counts.completionTokens ?? "-";
      return `${ts} | ${m} | ${p} | ${account} | ${sent} | ${received} | ${r.status || "-"}`;
    });
  } catch (e) {
    console.error("[usageRepo] getRecentLogs failed:", e.message);
    return [];
  }
}
