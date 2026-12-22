import { createHash, randomUUID } from "node:crypto";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { initializeOutbox, hasAcceptedUsage, queueOutboxAcceptance, admitUsage, projectOutboxBatch, scheduleOutbox, usageOutboxMetrics } from "../helpers/usageOutbox.js";
import { readScopeRevision } from "../helpers/scopedCache.js";
import { EventEmitter } from "events";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { hardenEmitter } from "../../schedulerLifecycle.mjs";
import { addNullableCost, mergeCostCoverage } from "../../../shared/utils/cost.js";
import { canonicalizeUsage } from "../../../../open-sse/utils/usageTracking.js";
import { PRICING_RATE_FIELDS } from "../../../../open-sse/config/pricingConfig.js";
import { canonicalUsageTimestamp, isValidCivilUsageTimestamp, CANONICAL_USAGE_TIMESTAMP_SQL } from "../helpers/usageTimestamp.js";
import { USAGE_PERIODS, usagePeriodStart } from "../helpers/usagePeriod.js";
import { dailyPricingBatch, hasReportedAmount, isUsd, measuredPricingTokens, revalueCandidate } from "../helpers/usageRepricing.js";

function maskApiKey(key) {
  if (!key || typeof key !== "string") return null;
  if (key.length === 1) return "***";
  if (key.length <= 8) return key.charAt(0) + "***";
  return key.slice(0, 8) + "***";
}

/**
 * A stable, non-secret identity for one API key, used to bucket usage stats.
 *
 * The mask cannot serve: keys are minted as sk-{machineId}-{keyId}-{crc}, so
 * every key on one install shares its first 8 characters and maskApiKey()
 * folds all of them onto a single bucket (#3640). The key itself cannot serve
 * either: these bucket names are returned to the dashboard, which is what
 * AUDIT-002 forbids. The key's own id satisfies both; a deleted or unregistered
 * key falls back to a digest, so it still gets its own bucket without the
 * secret ever reaching the response.
 */
function apiKeyIdentity(apiKey, keyInfo) {
  if (!apiKey || typeof apiKey !== "string") return "local-no-key";
  if (keyInfo?.id) return keyInfo.id;
  return "anon-" + createHash("sha256").update(apiKey).digest("hex").slice(0, 12);
}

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
const PERIOD_MS = { "24h": 86400000, "7d": 604800000, "30d": 2592000000, "60d": 5184000000 };
const USAGE_LABEL_SCOPES = ["connections", "apiKeys", "nodes"];
const COMPONENT_COST_FIELDS = ["inputCost", "cachedCost", "outputCost"];
const PRICING_RECOVERY_BATCH_SIZE = 128;
const acceptedQuoteTimestamp = Symbol.for("kitsunerouter.usage.acceptedQuoteTimestamp");
const pricingRecoveries = globalThis[Symbol.for("kitsunerouter.db.pricingRecoveries")] ||= new WeakMap();
const committedUsageWatches = globalThis[Symbol.for("kitsunerouter.db.committedUsageWatches")] ||= new WeakMap();
const pendingStatsReads = globalThis[Symbol.for("kitsunerouter.db.pendingStatsReads")] ||= new WeakMap();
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
  // A cost-only change leaves request counts unchanged. Watch its revision
  // too, including when another process shares the database.
  return db.get(`SELECT COALESCE((SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'), '0')
    || ':' || COALESCE((SELECT value FROM _meta WHERE key = 'usagePricingRevision'), '0') AS revision`)?.revision ?? "0:0";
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

function readCostComponents(meta) {
  const data = parseJson(meta, {}) || {};
  return { inputCost: data.inputCost, cachedCost: data.cachedCost, outputCost: data.outputCost };
}

function requestCostCoverage(values) {
  return Object.fromEntries(["totalCost", ...COMPONENT_COST_FIELDS].map((field) => {
    const cost = field === "totalCost" ? values.cost : values[field];
    // A row NULL is exactly one unpriced request. Missing legacy component
    // metadata cannot establish coverage, so do not infer it from today's rates.
    return [field, Number.isFinite(cost) ? { knownCost: cost, unknownRequests: 0 }
      : cost === null ? { knownCost: 0, unknownRequests: 1 }
      : { knownCost: null, unknownRequests: null }];
  }));
}

function addDailyCostCoverage(target, values) {
  // Seed existing legacy summaries BEFORE changing their numeric fields. An
  // old NULL summary has an unreconstructable subtotal/count, unlike a raw row.
  if (!target.costCoverage) mergeCostCoverage(target, target);
  mergeCostCoverage(target, values);
}

function addToCounter(target, key, values) {
  if (!target[key]) target[key] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, inputCost: 0, cachedCost: 0, outputCost: 0 };
  addDailyCostCoverage(target[key], values);
  target[key].requests += values.requests || 1;
  target[key].promptTokens += values.promptTokens || 0;
  target[key].completionTokens += values.completionTokens || 0;
  target[key].cachedTokens += values.cachedTokens || 0;
  target[key].cost = addNullableCost(target[key].cost, values.cost);
  addCostComponents(target[key], values);
  if (values.meta) Object.assign(target[key], values.meta);
}

function legacyCachedTokens(tokens) {
  return tokens?.cached_tokens ?? tokens?.cache_read_input_tokens ?? tokens?.prompt_cache_hit_tokens;
}

function nestedCachedTokens(tokens) {
  const promptCached = tokens?.prompt_tokens_details?.cached_tokens;
  return promptCached === undefined ? tokens?.input_tokens_details?.cached_tokens : promptCached;
}

function validCachedTokenCount(raw) {
  const count = typeof raw === "string" && raw.trim() ? Number(raw) : raw;
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

function reportedCachedTokens(tokens) {
  return validCachedTokenCount(legacyCachedTokens(tokens) ?? nestedCachedTokens(tokens)) ?? 0;
}

function dailyUsageKeys(entry) {
  const provider = entry.provider || "unknown";
  const apiKey = typeof entry.apiKey === "string" && entry.apiKey || "local-no-key";
  const keys = {
    byModel: entry.provider ? `${entry.model}|${entry.provider}` : entry.model,
    byApiKey: `${apiKey}|${entry.model}|${provider}`,
    byEndpoint: `${entry.endpoint || "Unknown"}|${entry.model}|${provider}`,
  };
  if (entry.provider) keys.byProvider = entry.provider;
  if (entry.connectionId) keys.byAccount = accountUsageKey(entry.connectionId, entry.model, entry.provider);
  return keys;
}

function aggregateEntryToDay(day, entry, cachedTokens = reportedCachedTokens(entry.tokens)) {
  const promptTokens = entry.tokens?.prompt_tokens ?? entry.tokens?.input_tokens ?? 0;
  const completionTokens = entry.tokens?.completion_tokens ?? entry.tokens?.output_tokens ?? 0;
  const { cost, inputCost, cachedCost, outputCost } = entry;
  const vals = { promptTokens, completionTokens, cachedTokens, cost, inputCost, cachedCost, outputCost, costCoverage: requestCostCoverage(entry) };

  addDailyCostCoverage(day, vals);
  day.requests = (day.requests || 0) + 1;
  day.promptTokens = (day.promptTokens || 0) + promptTokens;
  day.completionTokens = (day.completionTokens || 0) + completionTokens;
  day.cachedTokens = (day.cachedTokens || 0) + cachedTokens;
  day.cost = addNullableCost(day.cost, cost);
  addCostComponents(day, vals);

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

  addToCounter(day.byApiKey, keys.byApiKey, { ...vals, meta: { rawModel: entry.model, provider: entry.provider, apiKey: entry.apiKey || null } });

  const endpoint = entry.endpoint || "Unknown";
  addToCounter(day.byEndpoint, keys.byEndpoint, { ...vals, meta: { endpoint, rawModel: entry.model, provider: entry.provider } });
}

export function invalidateUsageConnectionCache() {
  connCache.map = {};
  connCache.ts = 0;
}

async function getConnectionMapCached() {
  const db = await getAdapter();
  const revision = readScopeRevision(db, ["connections", "connectionImport"]);
  if (connCache.revision === revision && Date.now() - connCache.ts < CONN_CACHE_TTL_MS) return connCache.map;
  const pendingMap = connCache.map;
  try {
    const { getProviderConnections } = await import("./connectionsRepo.js");
    const all = await getProviderConnections();
    // An import may have replaced the connections while the read was pending.
    if (connCache.map !== pendingMap || readScopeRevision(db, ["connections", "connectionImport"]) !== revision) return getConnectionMapCached();
    const map = {};
    for (const c of all) map[c.id] = c.name || c.email || c.id;
    connCache.map = map;
    connCache.ts = Date.now();
    connCache.revision = revision;
  } catch {}
  return connCache.map;
}

function readRecentUsage(db, apiKey = null) {
  // The outbox commits each attempt once. The row identity distinguishes equal
  // requests, including rows committed by another process or recovered at startup.
  // For a selected key, rank IDs in the covering key/time index before
  // loading the 20 payloads. Replay can commit older timestamps last.
  const tail = apiKey === null ? "ORDER BY id DESC LIMIT ?" : `WHERE id IN (
      SELECT id FROM usageHistory WHERE apiKey = ? ORDER BY id DESC LIMIT ?
    ) ORDER BY id DESC`;
  const rows = db.all(`SELECT id, timestamp, provider, model, endpoint, status, promptTokens, completionTokens,
      cost, tokens, meta, ttftMs, totalMs FROM usageHistory ${tail}`,
    apiKey === null ? [RECENT_USAGE_LIMIT] : [apiKey, RECENT_USAGE_LIMIT]);
  return rows.map(row => {
    const tokens = parseJson(row.tokens, {}) || {};
    return {
      id: Number(row.id), timestamp: row.timestamp, model: row.model, provider: row.provider || "",
      endpoint: row.endpoint, status: row.status || "ok",
      promptTokens: tokens.prompt_tokens ?? tokens.input_tokens ?? row.promptTokens ?? 0,
      completionTokens: tokens.completion_tokens ?? tokens.output_tokens ?? row.completionTokens ?? 0,
      cachedTokens: reportedCachedTokens(tokens),
      ttftMs: row.ttftMs, totalMs: row.totalMs,
      cost: row.cost, ...readCostComponents(row.meta),
    };
  });
}

async function calculateCost(provider, model, tokens, timestamp) {
  if (tokens?.token_counts_missing === true || tokens?.token_counts_partial === true) {
    return {
      cost: null, pricing: null,
      breakdown: { inputCost: null, cachedCost: null, cacheCreationCost: null, outputCost: null, reasoningCost: null, totalCost: null },
    };
  }
  const legacyCached = legacyCachedTokens(tokens);
  const nestedCached = legacyCached == null ? nestedCachedTokens(tokens) : undefined;
  const cachedCount = nestedCached === undefined ? undefined : validCachedTokenCount(nestedCached);
  try {
    const [{ getPricingForModel }, { calculateCostBreakdown }] = await Promise.all([
      import("./pricingRepo.js"), import("open-sse/providers/pricing.js"),
    ]);
    const pricing = provider && model ? await getPricingForModel(provider, model, { timestamp, recordProvenance: true }) : null;

    // Keep pricing math centralized, including unknown and unused tariffs.
    // The pricing calculator reads flat cache counters. A supplied malformed
    // nested value must reach its invalid-counter path, not its missing default.
    const pricingTokens = cachedCount === undefined ? tokens : { ...tokens, cached_tokens: cachedCount ?? Number.NaN };
    const breakdown = calculateCostBreakdown(pricingTokens, pricing);
    return { cost: breakdown.totalCost, breakdown, pricing: structuredClone(pricing) };
  } catch (e) {
    console.error("Error calculating cost:", e);
    // A failed calculation cannot establish a used component's price. Zero
    // usage is still free, and unused components do not acquire unknown costs.
    const input = tokens?.prompt_tokens ?? tokens?.input_tokens ?? 0;
    const cached = cachedCount === undefined ? legacyCached ?? 0 : cachedCount;
    const creation = tokens?.cache_creation_input_tokens ?? tokens?.cache_creation_tokens
      ?? (tokens?.cache_creation_5m_tokens ?? 0) + (tokens?.cache_creation_1h_tokens ?? 0);
    const output = tokens?.completion_tokens ?? tokens?.output_tokens ?? 0;
    const reasoning = tokens?.reasoning_tokens ?? 0;
    const breakdown = {
      inputCost: cached === null || input > cached + creation ? null : 0,
      cachedCost: cached === null || cached > 0 ? null : 0,
      cacheCreationCost: creation > 0 ? null : 0,
      outputCost: output > reasoning ? null : 0,
      reasoningCost: reasoning > 0 ? null : 0,
      totalCost: tokens?.usage_invalid === true || tokens?.cache_write_invalid === true || cached === null || input > 0 || output > 0 || cached > 0 || creation > 0 || reasoning > 0 || tokens?.total_tokens > 0 ? null : 0,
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

export async function getActiveRequests() {
  const activeRequests = [];
  const connectionMap = await getConnectionMapCached();

  for (const [connectionId, models] of Object.entries(pendingRequests.byAccount)) {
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

  const recentRequests = readRecentUsage(await getAdapter());
  const errorProvider = (Date.now() - lastErrorProvider.ts < 10000) ? lastErrorProvider.provider : "";
  return { activeRequests, recentRequests, errorProvider };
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
    db.run(`INSERT INTO usageDaily(dateKey, data) VALUES(?, ?) ON CONFLICT(dateKey) DO UPDATE SET data = excluded.data`, [dateKey, stringifyJson(day)]);
  }
  if (requests) {
    db.run(`INSERT INTO _meta(key, value) VALUES('totalRequestsLifetime', ?) ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + excluded.value`, [String(requests)]);
  }
  return result;
}

function recordProjectedUsage(db, entry, days) {
  const tokens = entry.tokens || {};
  const projectedCachedTokens = reportedCachedTokens(tokens);
  const canonical = canonicalUsageTimestamp(entry.timestamp);
  const timestamp = canonical ?? entry.timestamp ?? "";
  const sourceTimestamp = entry.sourceTimestamp ?? (canonical !== null && canonical !== entry.timestamp ? entry.timestamp : null);
  const inserted = db.run(
    `INSERT INTO usageHistory(eventId, timestamp, sourceTimestamp, provider, model, connectionId, apiKey, endpoint, promptTokens, completionTokens, cost, status, tokens, meta, ttftMs, totalMs) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(eventId) DO NOTHING`,
    [entry.eventId, timestamp, sourceTimestamp, entry.provider, entry.model, entry.connectionId, entry.apiKey, entry.endpoint,
      tokens.prompt_tokens ?? tokens.input_tokens ?? 0, tokens.completion_tokens ?? tokens.output_tokens ?? 0,
      entry.cost, entry.status, stringifyJson(tokens), stringifyJson({ inputCost: entry.inputCost, cachedCost: entry.cachedCost, outputCost: entry.outputCost, quote: entry.quote, dateKey: entry.dateKey, canonicalTokens: entry.canonicalTokens, projectedCachedTokens }),
      Number.isFinite(entry.latency?.ttft) && entry.latency.ttft > 0 ? Math.round(entry.latency.ttft) : null,
      Number.isFinite(entry.latency?.total) && entry.latency.total > 0 ? Math.round(entry.latency.total) : null]);
  // The unique event index also covers replay from an older writer. Only
  // check history on the exceptional path so an ignored insert cannot be
  // mistaken for a duplicate and silently removed from the durable queue.
  if (!inserted.changes) {
    if (db.get("SELECT 1 FROM usageHistory WHERE eventId = ?", [entry.eventId])) return false;
    throw new Error("Usage history insert was ignored");
  }
  const dateKey = entry.dateKey || (canonical !== null ? getLocalDateKey(timestamp) : null);
  if (dateKey !== null) {
    let day = days.get(dateKey);
    if (day === undefined) {
      const row = db.get(`SELECT data FROM usageDaily WHERE dateKey = ?`, [dateKey]);
      day = row ? parseJson(row.data, {}) : {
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
        const rows = db.all(`SELECT id, timestamp, sourceTimestamp, provider, model, connectionId, apiKey, endpoint, cost, tokens, meta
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
    const query = `SELECT id, timestamp, sourceTimestamp, provider, model, connectionId, apiKey, endpoint, cost, tokens, meta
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
    eventId: entry.eventId, timestamp: entry.timestamp || new Date().toISOString(), provider: entry.provider || null, model: entry.model || null,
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
    snapshot = { ...submitted, eventId, dateKey: timestamp !== null ? getLocalDateKey(submitted.timestamp) : null, canonicalTokens };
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

function backfillUsageEndpoint(db, eventId, endpoint) {
  let row = db.get(`SELECT * FROM usageHistory WHERE eventId = ?`, [eventId]);
  if (!row || row.endpoint || !endpoint) return row;
  db.transaction(() => {
    row = db.get(`SELECT * FROM usageHistory WHERE eventId = ?`, [eventId]);
    if (!row || row.endpoint) return;
    db.run(`UPDATE usageHistory SET endpoint = ? WHERE eventId = ? AND endpoint IS NULL`, [endpoint, eventId]);
    const meta = parseJson(row.meta, {});
    const dateKey = meta?.dateKey || (canonicalUsageTimestamp(row.timestamp) !== null ? getLocalDateKey(row.timestamp) : null);
    if (dateKey === null) return;
    const daily = db.get(`SELECT data FROM usageDaily WHERE dateKey = ?`, [dateKey]);
    if (!daily) return;
    const day = parseJson(daily.data, {});
    const oldKey = `Unknown|${row.model}|${row.provider || "unknown"}`;
    const nextKey = `${endpoint}|${row.model}|${row.provider || "unknown"}`;
    const old = day.byEndpoint?.[oldKey];
    if (old) {
      const entry = { ...row, tokens: parseJson(row.tokens, {}), ...readCostComponents(row.meta) };
      // Move the contribution already included in this daily summary. Older
      // rows did not add nested cache counts, although live history can read them.
      const cachedTokens = meta?.projectedCachedTokens ?? validCachedTokenCount(legacyCachedTokens(entry.tokens)) ?? 0;
      const one = { byEndpoint: {} };
      aggregateEntryToDay(one, { ...entry, endpoint: "Unknown" }, cachedTokens);
      const values = one.byEndpoint[oldKey];
      for (const field of ["requests", "promptTokens", "completionTokens", "cachedTokens", "cost", ...COMPONENT_COST_FIELDS]) {
        if (Number.isFinite(old[field]) && Number.isFinite(values[field])) old[field] -= values[field];
      }
      for (const [field, coverage] of Object.entries(values.costCoverage || {})) {
        if (old.costCoverage?.[field]) {
          old.costCoverage[field].knownCost -= coverage.knownCost || 0;
          old.costCoverage[field].unknownRequests -= coverage.unknownRequests || 0;
        }
      }
      if (old.requests <= 0) delete day.byEndpoint[oldKey];
      else if (old.costCoverage) {
        for (const [field, coverage] of Object.entries(old.costCoverage)) {
          if (coverage.unknownRequests === 0 && coverage.knownCost !== null) old[field === "totalCost" ? "cost" : field] = coverage.knownCost;
        }
      }
      const target = {};
      aggregateEntryToDay(target, { ...entry, endpoint }, cachedTokens);
      const next = target.byEndpoint[nextKey];
      addToCounter(day.byEndpoint, nextKey, { ...next, costCoverage: next.costCoverage, meta: { endpoint, rawModel: row.model, provider: row.provider } });
      db.run(`UPDATE usageDaily SET data = ? WHERE dateKey = ?`, [stringifyJson(day), dateKey]);
    }
  });
  return { ...row, endpoint };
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

function loadDaysInRange(adapter, maxDays, today = new Date()) {
  if (maxDays == null) {
    return adapter.all(`SELECT dateKey, data FROM usageDaily`);
  }
  const cutoff = new Date(today.getFullYear(), today.getMonth(), today.getDate() - maxDays + 1);
  const cutoffKey = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, "0")}-${String(cutoff.getDate()).padStart(2, "0")}`;
  return adapter.all(`SELECT dateKey, data FROM usageDaily WHERE dateKey >= ?`, [cutoffKey]);
}

// Retained history is the only source preserving key, endpoint and account
// together. A single aggregate pass avoids one history scan per configured key.
export async function getKeyUsage(period = "7d", keyId = null) {
  const now = new Date();
  const dateStart = usagePeriodStart(period, now);
  const db = await getAdapter();
  const params = dateStart ? [dateStart, now.toISOString()] : [now.toISOString()];
  // Restrict the aggregate itself. Filtering only the outer LEFT JOIN
  // materializes totals for every other key, even for a missing ID.
  const scope = keyId === null ? "" : " AND apiKey = (SELECT key FROM apiKeys WHERE id = ?)";
  if (keyId !== null) params.push(keyId, keyId);
  return db.all(
    `WITH totals AS (
       SELECT apiKey, COUNT(*) AS requests,
              TOTAL(promptTokens) AS promptTokens, TOTAL(completionTokens) AS completionTokens,
              CASE WHEN COUNT(cost) = COUNT(*) THEN TOTAL(cost) END AS cost,
              MAX(timestamp) AS lastUsed
       FROM usageHistory
       WHERE ${dateStart ? "timestamp >= ? AND " : ""}timestamp <= ? AND ${CANONICAL_USAGE_TIMESTAMP_SQL}
         AND apiKey IS NOT NULL AND apiKey <> ''${scope}
       GROUP BY apiKey
     )
     SELECT k.id AS keyId, k.name AS keyName, COALESCE(t.requests, 0) AS requests,
            COALESCE(t.promptTokens, 0) AS promptTokens, COALESCE(t.completionTokens, 0) AS completionTokens,
            CASE WHEN t.requests IS NULL THEN 0 ELSE t.cost END AS cost, t.lastUsed
     FROM apiKeys AS k LEFT JOIN totals AS t ON t.apiKey = k.key
     ${keyId === null ? "" : "WHERE k.id = ?"}
     ORDER BY k.createdAt, k.id`,
    params
  );
}

function readUsageLatency(db, dateStart, nowIso, apiKey = null) {
  try {
    const where = `${dateStart ? "WHERE timestamp >= ? AND timestamp <= ?" : "WHERE timestamp <= ?"} AND ${CANONICAL_USAGE_TIMESTAMP_SQL}${apiKey === null ? "" : " AND apiKey = ?"}`;
    const params = dateStart ? [dateStart, nowIso] : [nowIso];
    if (apiKey !== null) params.push(apiKey);
    // Ties share a histogram entry. Rank offsets stay identical to ORDER BY
    // with floor(n * fraction), including the upper median for an even sample.
    const row = db.get(
      `WITH histogram AS (
         SELECT ttftMs, COUNT(*) AS samples FROM usageHistory
         ${where} AND ttftMs IS NOT NULL GROUP BY ttftMs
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

function readUsageStatsSnapshot(db, { now, tenMinutesAgo, dateStart, useDailySummary, maxDays, keyId }) {
  const nowIso = now.toISOString();
  return db.readTransaction(() => {
    // Resolve and apply the key inside one read transaction, including the
    // recent window and latency histogram. A deleted key must never fall back
    // to an unscoped request, even across concurrent dashboard updates.
    const selected = keyId === null ? null : db.get("SELECT id, key, name FROM apiKeys WHERE id = ?", [keyId]);
    if (keyId !== null && !selected?.key) return null;
    const apiKey = selected?.key ?? null;
    const scope = apiKey === null ? "" : " AND apiKey = ?";
    const bindings = apiKey === null ? [] : [apiKey];
    const snapshot = {
      selected,
      recentRequests: readRecentUsage(db, apiKey),
      recent10: db.all(
        `SELECT substr(timestamp, 1, 16) AS minute, COUNT(*) AS requests,
                TOTAL(promptTokens) AS promptTokens, TOTAL(completionTokens) AS completionTokens,
                CASE WHEN COUNT(*) = COUNT(cost) THEN TOTAL(cost) END AS cost
           FROM usageHistory WHERE timestamp >= ? AND timestamp <= ? AND ${CANONICAL_USAGE_TIMESTAMP_SQL}${scope}
           GROUP BY minute`,
        [tenMinutesAgo.toISOString(), nowIso, ...bindings]
      ),
      latency: readUsageLatency(db, dateStart, nowIso, apiKey),
    };
    if (useDailySummary) {
      const cutoff = new Date(maxDays ? now.getTime() - maxDays * 86400000 : 0).toISOString();
      const params = [cutoff, nowIso];
      const where = `WHERE timestamp >= ? AND timestamp <= ? AND ${CANONICAL_USAGE_TIMESTAMP_SQL}`;
      snapshot.days = loadDaysInRange(db, maxDays, now);
      snapshot.lastUsed = db.all(
        `SELECT model, provider, connectionId, apiKey, endpoint, MAX(timestamp) AS lastUsed
           FROM usageHistory ${where} GROUP BY model, provider, connectionId, apiKey, endpoint`, params
      );
    } else {
      snapshot.history = db.all(
        `SELECT timestamp, provider, model, connectionId, apiKey, endpoint, promptTokens, completionTokens, cost, tokens, meta
           FROM usageHistory WHERE ${dateStart ? "timestamp >= ? AND " : ""}timestamp <= ? AND ${CANONICAL_USAGE_TIMESTAMP_SQL}${scope}`,
        dateStart ? [dateStart, nowIso, ...bindings] : [nowIso, ...bindings]
      );
    }
    return snapshot;
  });
}

export async function getUsageStats(period = "all", keyId = null) {
  if (!USAGE_PERIODS.has(period)) throw new RangeError("Invalid usage period");
  const db = await getAdapter();
  let pending = pendingStatsReads.get(db);
  if (!pending) {
    pending = new Map();
    pendingStatsReads.set(db, pending);
  }
  const revision = readScopeRevision(db, USAGE_LABEL_SCOPES);
  const requestKey = JSON.stringify([period, keyId]);
  const active = pending.get(requestKey);
  if (active?.revision === revision) return active.read;
  const release = () => {
    if (pending.get(requestKey)?.read === read) pending.delete(requestKey);
  };
  const read = calculateUsageStats(period, db, release, keyId).finally(release);
  pending.set(requestKey, { revision, read });
  return read;
}

async function calculateUsageStats(period, db, release, keyId) {
  const [{ getProviderConnections }, { getApiKeys }, { getProviderNodes }] = await Promise.all([
    import("./connectionsRepo.js"),
    import("./apiKeysRepo.js"),
    import("./nodesRepo.js"),
  ]);

  let allConnections = [];
  try { allConnections = await getProviderConnections(); } catch {}
  const connectionMap = {};
  for (const c of allConnections) connectionMap[c.id] = c.name || c.email || c.id;

  const providerNodeNameMap = {};
  try {
    const nodes = await getProviderNodes();
    for (const n of nodes) if (n.id && n.name) providerNodeNameMap[n.id] = n.name;
  } catch {}

  let allApiKeys = [];
  if (keyId === null) {
    try { allApiKeys = await getApiKeys(); } catch {}
  }
  const apiKeyMap = Object.create(null);
  for (const k of allApiKeys) apiKeyMap[k.key] = { name: k.name, id: k.id, createdAt: k.createdAt };

  const now = new Date();
  const currentMinuteStart = Math.floor(now.getTime() / 60000) * 60000;
  const tenMinutesAgo = new Date(currentMinuteStart - 9 * 60 * 1000);
  const useDailySummary = keyId === null && period !== "24h" && period !== "today";
  const maxDays = { "7d": 7, "30d": 30, "60d": 60 }[period] ?? null;
  const dateStart = usagePeriodStart(period, now);
  // Concurrent SSE subscribers can share pre-query work. Release the entry
  // before the snapshot so later callers get their own committed read.
  release();
  const snapshot = readUsageStatsSnapshot(db, { now, tenMinutesAgo, dateStart, useDailySummary, maxDays, keyId });
  if (!snapshot) return null;
  if (snapshot.selected) {
    const { key, name, id } = snapshot.selected;
    apiKeyMap[key] = { name, id };
  }
  // Pending and error indicators are global rather than attributed per key.
  const pending = keyId === null ? pendingRequests : { byModel: {}, byAccount: {} };

  const stats = {
    totalRequests: 0,
    totalPromptTokens: 0, totalCompletionTokens: 0, totalCachedTokens: 0, totalCost: 0,
    costCoverage: requestCostCoverage({ cost: 0, inputCost: 0, cachedCost: 0, outputCost: 0 }),
    byProvider: {}, byModel: {}, byAccount: {}, byApiKey: {}, byEndpoint: {},
    last10Minutes: [],
    pending,
    activeRequests: [],
    recentRequests: snapshot.recentRequests,
    errorProvider: keyId === null && (Date.now() - lastErrorProvider.ts < 10000) ? lastErrorProvider.provider : "",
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
    stats.last10Minutes.push(minuteRows.get(minute) ?? { requests: 0, promptTokens: 0, completionTokens: 0, cost: 0 });
  }

  if (useDailySummary) {
    for (const dr of snapshot.days) {
      const dateKey = dr.dateKey;
      const day = parseJson(dr.data, {});
      mergeCostCoverage(stats, day);
      stats.totalPromptTokens += day.promptTokens || 0;
      stats.totalCompletionTokens += day.completionTokens || 0;
      stats.totalCachedTokens += day.cachedTokens || 0;
      stats.totalCost = addNullableCost(stats.totalCost, day.cost);
      stats.totalRequests += day.requests ?? Object.values(day.byProvider || {}).reduce((sum, p) => sum + (p.requests || 0), 0);
      addCostComponents(stats, day);

      for (const [prov, p] of Object.entries(day.byProvider || {})) {
        if (!stats.byProvider[prov]) stats.byProvider[prov] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
        mergeCostCoverage(stats.byProvider[prov], p);
        stats.byProvider[prov].requests += p.requests || 0;
        stats.byProvider[prov].promptTokens += p.promptTokens || 0;
        stats.byProvider[prov].completionTokens += p.completionTokens || 0;
        stats.byProvider[prov].cachedTokens += p.cachedTokens || 0;
        stats.byProvider[prov].cost = addNullableCost(stats.byProvider[prov].cost, p.cost);
        addCostComponents(stats.byProvider[prov], p);
      }

      for (const [mk, m] of Object.entries(day.byModel || {})) {
        const rawModel = m.rawModel || mk.split("|")[0];
        const provider = m.provider || mk.split("|")[1] || "";
        const statsKey = provider ? `${rawModel} (${provider})` : rawModel;
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        if (!stats.byModel[statsKey]) {
          stats.byModel[statsKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, lastUsed: dateKey };
        }
        mergeCostCoverage(stats.byModel[statsKey], m);
        stats.byModel[statsKey].requests += m.requests || 0;
        stats.byModel[statsKey].promptTokens += m.promptTokens || 0;
        stats.byModel[statsKey].completionTokens += m.completionTokens || 0;
        stats.byModel[statsKey].cachedTokens += m.cachedTokens || 0;
        stats.byModel[statsKey].cost = addNullableCost(stats.byModel[statsKey].cost, m.cost);
        addCostComponents(stats.byModel[statsKey], m);
        if (dateKey > (stats.byModel[statsKey].lastUsed || "")) stats.byModel[statsKey].lastUsed = dateKey;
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
            ...(modelAllocationUnknown ? { modelAllocationUnknown: true } : {}),
          };
        }
        mergeCostCoverage(stats.byAccount[accountKey], a);
        stats.byAccount[accountKey].requests += a.requests || 0;
        stats.byAccount[accountKey].promptTokens += a.promptTokens || 0;
        stats.byAccount[accountKey].completionTokens += a.completionTokens || 0;
        stats.byAccount[accountKey].cachedTokens += a.cachedTokens || 0;
        stats.byAccount[accountKey].cost = addNullableCost(stats.byAccount[accountKey].cost, a.cost);
        addCostComponents(stats.byAccount[accountKey], a);
        if (dateKey > (stats.byAccount[accountKey].lastUsed || "")) stats.byAccount[accountKey].lastUsed = dateKey;
      }

      for (const [, ak] of Object.entries(day.byApiKey || {})) {
        const rawModel = ak.rawModel || "";
        const provider = ak.provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        const apiKeyVal = ak.apiKey;
        const keyInfo = apiKeyVal ? apiKeyMap[apiKeyVal] : null;
        const apiKeyMasked = maskApiKey(apiKeyVal);
        const keyName = keyInfo?.name || apiKeyMasked || "Local (No API Key)";
        const apiKeyKey = apiKeyMasked || "local-no-key";
        // The stored daily bucket is named by the raw key (aggregateEntryToDay
        // writes `${apiKey}|${model}|${provider}`). Re-derive the response
        // bucket so the secret stays in storage and never leaves in the payload.
        const akKey = `${apiKeyIdentity(apiKeyVal, keyInfo)}|${rawModel}|${provider || "unknown"}`;
        if (!stats.byApiKey[akKey]) {
          stats.byApiKey[akKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, apiKeyMasked, keyName, keyId: keyInfo?.id, apiKeyKey, lastUsed: dateKey };
        }
        mergeCostCoverage(stats.byApiKey[akKey], ak);
        stats.byApiKey[akKey].requests += ak.requests || 0;
        stats.byApiKey[akKey].promptTokens += ak.promptTokens || 0;
        stats.byApiKey[akKey].completionTokens += ak.completionTokens || 0;
        stats.byApiKey[akKey].cachedTokens += ak.cachedTokens || 0;
        stats.byApiKey[akKey].cost = addNullableCost(stats.byApiKey[akKey].cost, ak.cost);
        addCostComponents(stats.byApiKey[akKey], ak);
        if (dateKey > (stats.byApiKey[akKey].lastUsed || "")) stats.byApiKey[akKey].lastUsed = dateKey;
      }

      for (const [epKey, ep] of Object.entries(day.byEndpoint || {})) {
        const endpoint = ep.endpoint || epKey.split("|")[0] || "Unknown";
        const rawModel = ep.rawModel || "";
        const provider = ep.provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        if (!stats.byEndpoint[epKey]) {
          stats.byEndpoint[epKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, endpoint, rawModel, provider: providerDisplayName, lastUsed: dateKey };
        }
        mergeCostCoverage(stats.byEndpoint[epKey], ep);
        stats.byEndpoint[epKey].requests += ep.requests || 0;
        stats.byEndpoint[epKey].promptTokens += ep.promptTokens || 0;
        stats.byEndpoint[epKey].completionTokens += ep.completionTokens || 0;
        stats.byEndpoint[epKey].cachedTokens += ep.cachedTokens || 0;
        stats.byEndpoint[epKey].cost = addNullableCost(stats.byEndpoint[epKey].cost, ep.cost);
        addCostComponents(stats.byEndpoint[epKey], ep);
        if (dateKey > (stats.byEndpoint[epKey].lastUsed || "")) stats.byEndpoint[epKey].lastUsed = dateKey;
      }
    }

    // The maximum of the per-combination maxima gives each dimension's
    // precise last-used value while scanning the requested range only once.
    for (const r of snapshot.lastUsed) {
      const modelKey = r.provider ? `${r.model} (${r.provider})` : r.model;
      const accountKey = r.connectionId == null ? null : accountUsageKey(r.connectionId, r.model, r.provider);
      const apiKey = apiKeyIdentity(r.apiKey, apiKeyMap[r.apiKey]);
      const apiKeyKey = `${apiKey}|${r.model}|${r.provider || "unknown"}`;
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
    stats.totalRequests = snapshot.history.length;
    for (const r of snapshot.history) {
      const tokens = parseJson(r.tokens, {}) || {};
      const promptTokens = tokens.prompt_tokens ?? tokens.input_tokens ?? r.promptTokens ?? 0;
      const completionTokens = tokens.completion_tokens ?? tokens.output_tokens ?? r.completionTokens ?? 0;
      const cachedTokens = reportedCachedTokens(tokens);
      const entryCost = r.cost;
      const components = readCostComponents(r.meta);
      const recordedCosts = { costCoverage: requestCostCoverage({ cost: entryCost, ...components }) };
      const providerDisplayName = providerNodeNameMap[r.provider] || r.provider;

      mergeCostCoverage(stats, recordedCosts);
      stats.totalPromptTokens += promptTokens;
      stats.totalCompletionTokens += completionTokens;
      stats.totalCachedTokens += cachedTokens;
      stats.totalCost = addNullableCost(stats.totalCost, entryCost);
      addCostComponents(stats, components);

      if (!stats.byProvider[r.provider]) stats.byProvider[r.provider] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
      mergeCostCoverage(stats.byProvider[r.provider], recordedCosts);
      stats.byProvider[r.provider].requests++;
      stats.byProvider[r.provider].promptTokens += promptTokens;
      stats.byProvider[r.provider].completionTokens += completionTokens;
      stats.byProvider[r.provider].cachedTokens += cachedTokens;
      stats.byProvider[r.provider].cost = addNullableCost(stats.byProvider[r.provider].cost, entryCost);
      addCostComponents(stats.byProvider[r.provider], components);

      const modelKey = r.provider ? `${r.model} (${r.provider})` : r.model;
      if (!stats.byModel[modelKey]) {
        stats.byModel[modelKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, lastUsed: r.timestamp };
      }
      mergeCostCoverage(stats.byModel[modelKey], recordedCosts);
      stats.byModel[modelKey].requests++;
      stats.byModel[modelKey].promptTokens += promptTokens;
      stats.byModel[modelKey].completionTokens += completionTokens;
      stats.byModel[modelKey].cachedTokens += cachedTokens;
      stats.byModel[modelKey].cost = addNullableCost(stats.byModel[modelKey].cost, entryCost);
      addCostComponents(stats.byModel[modelKey], components);
      if (r.timestamp > stats.byModel[modelKey].lastUsed) stats.byModel[modelKey].lastUsed = r.timestamp;

      if (r.connectionId) {
        const accountName = connectionMap[r.connectionId] || `Account ${r.connectionId.slice(0, 8)}...`;
        const accountKey = accountUsageKey(r.connectionId, r.model, r.provider);
        if (!stats.byAccount[accountKey]) {
          stats.byAccount[accountKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, connectionId: r.connectionId, accountName, lastUsed: r.timestamp };
        }
        mergeCostCoverage(stats.byAccount[accountKey], recordedCosts);
        stats.byAccount[accountKey].requests++;
        stats.byAccount[accountKey].promptTokens += promptTokens;
        stats.byAccount[accountKey].completionTokens += completionTokens;
        stats.byAccount[accountKey].cachedTokens += cachedTokens;
        stats.byAccount[accountKey].cost = addNullableCost(stats.byAccount[accountKey].cost, entryCost);
        addCostComponents(stats.byAccount[accountKey], components);
        if (r.timestamp > stats.byAccount[accountKey].lastUsed) stats.byAccount[accountKey].lastUsed = r.timestamp;
      }

      if (r.apiKey && typeof r.apiKey === "string") {
        const keyInfo = apiKeyMap[r.apiKey];
        const apiKeyMasked = maskApiKey(r.apiKey);
        const keyName = keyInfo?.name || apiKeyMasked;
        // Not the mask: every key on one install shares its first 8 characters,
        // so masking folded them all onto one bucket and the first key seen
        // absorbed the rest of the install's requests, tokens and cost (#3640).
        const akKey = `${apiKeyIdentity(r.apiKey, keyInfo)}|${r.model}|${r.provider || "unknown"}`;
        if (!stats.byApiKey[akKey]) {
          stats.byApiKey[akKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, apiKeyMasked, keyName, keyId: keyInfo?.id, apiKeyKey: apiKeyMasked, lastUsed: r.timestamp };
        }
        const ake = stats.byApiKey[akKey];
        mergeCostCoverage(ake, recordedCosts);
        ake.requests++; ake.promptTokens += promptTokens; ake.completionTokens += completionTokens; ake.cachedTokens += cachedTokens;
        ake.cost = addNullableCost(ake.cost, entryCost);
        addCostComponents(ake, components);
        if (r.timestamp > ake.lastUsed) ake.lastUsed = r.timestamp;
      } else {
        const akKey = `local-no-key|${r.model}|${r.provider || "unknown"}`;
        if (!stats.byApiKey[akKey]) {
          stats.byApiKey[akKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, apiKeyMasked: null, keyName: "Local (No API Key)", apiKeyKey: "local-no-key", lastUsed: r.timestamp };
        }
        const ake = stats.byApiKey[akKey];
        mergeCostCoverage(ake, recordedCosts);
        ake.requests++; ake.promptTokens += promptTokens; ake.completionTokens += completionTokens; ake.cachedTokens += cachedTokens;
        ake.cost = addNullableCost(ake.cost, entryCost);
        addCostComponents(ake, components);
        if (r.timestamp > ake.lastUsed) ake.lastUsed = r.timestamp;
      }

      const endpoint = r.endpoint || "Unknown";
      const epKey = `${endpoint}|${r.model}|${r.provider || "unknown"}`;
      if (!stats.byEndpoint[epKey]) {
        stats.byEndpoint[epKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, endpoint, rawModel: r.model, provider: providerDisplayName, lastUsed: r.timestamp };
      }
      const epe = stats.byEndpoint[epKey];
      mergeCostCoverage(epe, recordedCosts);
      epe.requests++; epe.promptTokens += promptTokens; epe.completionTokens += completionTokens; epe.cachedTokens += cachedTokens;
      epe.cost = addNullableCost(epe.cost, entryCost);
      addCostComponents(epe, components);
      if (r.timestamp > epe.lastUsed) epe.lastUsed = r.timestamp;
    }
  }

  return stats;
}

function fillHourlyChart(db, buckets, startTime, now) {
  const params = [];
  // Disjoint indexed ranges let SQLite return just one total per chart bucket.
  // A final bound one millisecond past now includes an event at the exact clock
  // time, while all intermediate upper bounds belong to the following bucket.
  const sql = buckets.map((_, index) => {
    const start = startTime + index * HOUR_MS;
    const end = index === buckets.length - 1 ? now + 1 : Math.min(start + HOUR_MS, now + 1);
    params.push(new Date(start).toISOString(), new Date(end).toISOString());
    return `SELECT ${index} AS bucket, TOTAL(promptTokens) + TOTAL(completionTokens) AS tokens,
                   CASE WHEN COUNT(*) = COUNT(cost) THEN TOTAL(cost) END AS cost
            FROM usageHistory WHERE timestamp >= ? AND timestamp < ? AND ${CANONICAL_USAGE_TIMESTAMP_SQL}`;
  }).join(" UNION ALL ");
  for (const { bucket, tokens, cost } of db.all(sql, params)) {
    buckets[bucket].tokens = tokens;
    buckets[bucket].cost = cost;
  }
  return buckets;
}

export async function getChartData(period = "7d") {
  const db = await getAdapter();
  const now = Date.now();

  if (period === "today") {
    const startOfDay = new Date(now);
    startOfDay.setHours(0, 0, 0, 0);
    const nextDay = new Date(now);
    nextDay.setDate(nextDay.getDate() + 1);
    nextDay.setHours(0, 0, 0, 0);
    const startTime = startOfDay.getTime();
    const endTime = nextDay.getTime();
    const bucketCount = Math.ceil((endTime - startTime) / HOUR_MS);
    const timeFormat = { hour: "2-digit", minute: "2-digit", hour12: false };
    const formatter = new Intl.DateTimeFormat("en-US", timeFormat);
    const times = Array.from({ length: bucketCount }, (_, i) => startTime + i * HOUR_MS);
    const labels = times.map(time => formatter.format(time));
    const repeatedLabels = new Set(labels.filter((label, i) => labels.indexOf(label) !== i));
    const buckets = labels.map((label, i) => ({
      label: repeatedLabels.has(label)
        ? new Date(times[i]).toLocaleTimeString("en-US", { ...timeFormat, timeZoneName: "shortOffset" })
        : label,
      tokens: 0,
      cost: 0,
    }));

    // Future hours have not happened: returning their zero buckets made the
    // chart spline invent a decay curve from the partial current hour into
    // the future (decolua/9router#6093). Truncate to the current hour.
    const elapsedBuckets = Math.min(buckets.length, Math.floor((now - startTime) / HOUR_MS) + 1);
    return fillHourlyChart(db, buckets.slice(0, elapsedBuckets), startTime, now);
  }

  if (period === "24h") {
    const bucketCount = 24;
    const formatter = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
    const startTime = now - bucketCount * HOUR_MS;
    const buckets = Array.from({ length: bucketCount }, (_, i) => ({ label: formatter.format(startTime + i * HOUR_MS), tokens: 0, cost: 0 }));
    return fillHourlyChart(db, buckets, startTime, now);
  }

  const bucketCount = period === "7d" ? 7 : period === "30d" ? 30 : 60;
  const today = new Date();
  const labelFn = (d) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });

  // Build map of dateKey → day data
  const dayRows = loadDaysInRange(db, bucketCount);
  const dayMap = {};
  for (const r of dayRows) dayMap[r.dateKey] = parseJson(r.data, {});

  return Array.from({ length: bucketCount }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() - (bucketCount - 1 - i));
    const dateKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const dayData = dayMap[dateKey];
    return {
      label: labelFn(d),
      tokens: dayData ? (dayData.promptTokens || 0) + (dayData.completionTokens || 0) : 0,
      cost: dayData ? addNullableCost(0, dayData.cost) : 0,
    };
  });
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

    const connMap = {};
    try {
      const { getProviderConnections } = await import("./connectionsRepo.js");
      const connections = await getProviderConnections();
      for (const c of connections) connMap[c.id] = c.name || c.email || "";
    } catch {}

    return rows.map((r) => {
      const ts = formatLogDate(new Date(r.timestamp));
      const p = r.provider?.toUpperCase() || "-";
      const m = r.model || "-";
      const account = connMap[r.connectionId] || (r.connectionId ? r.connectionId.slice(0, 8) : "-");
      const tk = r.tokens ? parseJson(r.tokens, {}) : {};
      const sent = r.promptTokens ?? tk.prompt_tokens ?? "-";
      const received = r.completionTokens ?? tk.completion_tokens ?? "-";
      return `${ts} | ${m} | ${p} | ${account} | ${sent} | ${received} | ${r.status || "-"}`;
    });
  } catch (e) {
    console.error("[usageRepo] getRecentLogs failed:", e.message);
    return [];
  }
}
