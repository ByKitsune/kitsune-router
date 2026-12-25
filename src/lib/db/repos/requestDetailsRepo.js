import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { readScopeRevision } from "../helpers/scopedCache.js";
import { REQUEST_DETAIL_QUERY_LIMITS } from "open-sse/config/logging.js";
import { reportedUsageCost } from "open-sse/translator/concerns/usage.js";
import { requestLogContext } from "open-sse/utils/requestLogContext.js";
import { isSensitiveLogKey } from "open-sse/utils/logSanitizer.js";
import { redactClientDiagnostic } from "open-sse/utils/clientErrors.js";
import { REQUEST_DETAIL_TOKEN_FIELDS, validDetailCount } from "@/shared/constants/requestDetailTokens.js";

const DEFAULT_MAX_RECORDS = 200;
const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_FLUSH_INTERVAL_MS = 5000;
const DEFAULT_MAX_JSON_SIZE = 5 * 1024;
const CONFIG_CACHE_TTL_MS = 5000;

let cachedConfig = null;
let cachedConfigTs = 0;
let configGeneration = 0;

export function invalidateObservabilityConfigCache() {
  cachedConfig = null;
  cachedConfigTs = 0;
  configGeneration++;
}

function explicitEnvFlag(env, name) {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return null;
  return raw.trim().toLowerCase() === "true";
}

function observabilityOverride(env) {
  const featureFlag = explicitEnvFlag(env, "OBSERVABILITY_ENABLED");
  if (featureFlag !== null) return { enabled: featureFlag, source: "OBSERVABILITY_ENABLED" };

  const requestLogsFlag = explicitEnvFlag(env, "ENABLE_REQUEST_LOGS");
  if (requestLogsFlag !== null) return { enabled: requestLogsFlag, source: "ENABLE_REQUEST_LOGS" };

  return null;
}

export function resolveObservabilityState(settings, env = process.env) {
  return observabilityOverride(env) ?? { enabled: settings?.enableObservability === true, source: "settings" };
}

export function resolveObservabilityEnabled(settings, env = process.env) {
  return resolveObservabilityState(settings, env).enabled;
}

async function getObservabilityConfig(db) {
  const revision = readScopeRevision(db, ["settings"]);
  const envKey = JSON.stringify([process.env.OBSERVABILITY_ENABLED, process.env.ENABLE_REQUEST_LOGS]);
  if (cachedConfig?.adapter === db && cachedConfig.revision === revision && cachedConfig.envKey === envKey && (Date.now() - cachedConfigTs) < CONFIG_CACHE_TTL_MS) return cachedConfig;
  const generation = configGeneration;
  let config;
  try {
    const { getSettings } = await import("./settingsRepo.js");
    const settings = await getSettings();
    config = {
      enabled: resolveObservabilityEnabled(settings),
      maxRecords: settings.observabilityMaxRecords || parseInt(process.env.OBSERVABILITY_MAX_RECORDS || String(DEFAULT_MAX_RECORDS), 10),
      batchSize: settings.observabilityBatchSize || parseInt(process.env.OBSERVABILITY_BATCH_SIZE || String(DEFAULT_BATCH_SIZE), 10),
      flushIntervalMs: settings.observabilityFlushIntervalMs || parseInt(process.env.OBSERVABILITY_FLUSH_INTERVAL_MS || String(DEFAULT_FLUSH_INTERVAL_MS), 10),
      maxJsonSize: (settings.observabilityMaxJsonSize || parseInt(process.env.OBSERVABILITY_MAX_JSON_SIZE || "5", 10)) * 1024,
    };
  } catch {
    config = {
      enabled: false,
      maxRecords: DEFAULT_MAX_RECORDS,
      batchSize: DEFAULT_BATCH_SIZE,
      flushIntervalMs: DEFAULT_FLUSH_INTERVAL_MS,
      maxJsonSize: DEFAULT_MAX_JSON_SIZE,
    };
  }
  // Do not publish settings read before a committed import.
  if (generation !== configGeneration || readScopeRevision(db, ["settings"]) !== revision) return getObservabilityConfig(db);
  const bounded = (value, fallback, min, max) => Number.isFinite(Number(value)) ? Math.max(min, Math.min(max, Math.floor(Number(value)))) : fallback;
  config.maxRecords = bounded(config.maxRecords, DEFAULT_MAX_RECORDS, 1, 100_000);
  config.batchSize = bounded(config.batchSize, DEFAULT_BATCH_SIZE, 1, 50);
  config.flushIntervalMs = bounded(config.flushIntervalMs, DEFAULT_FLUSH_INTERVAL_MS, 1, 60_000);
  config.maxJsonSize = bounded(config.maxJsonSize, DEFAULT_MAX_JSON_SIZE, 1024, 64 * 1024);
  cachedConfig = { ...config, adapter: db, revision, envKey };
  cachedConfigTs = Date.now();
  return cachedConfig;
}

const queues = globalThis[Symbol.for("kitsunerouter.db.detailQueues")] ||= new WeakMap();
const MAX_BUFFER_RECORDS = 1000;
const MAX_BUFFER_BYTES = 2 * 1024 * 1024;

function queueFor(db) {
  if (queues.has(db)) return queues.get(db);
  const queue = { items: [], bytes: 0, timer: null, flushAt: 0, retryAt: 0, pending: null, accepted: 0, written: 0, dropped: 0, retries: 0, closed: false };
  queues.set(db, queue);
  const close = db.close.bind(db);
  db.close = () => {
    queue.closed = true;
    if (queue.timer) clearTimeout(queue.timer);
    queue.timer = null;
    return close();
  };
  return queue;
}

function sanitizeHeaders(headers) {
  if (!headers || typeof headers !== "object") return {};
  return Object.fromEntries(Object.entries(headers).filter(([key]) => !isSensitiveLogKey(key)));
}

const detailCounters = [
  ...Object.values(REQUEST_DETAIL_TOKEN_FIELDS).flat(), "cache_creation_5m_tokens",
  "cache_creation_1h_tokens", "cache_write_tokens", "cache_write_30m_tokens", "cache_write_12h_tokens",
  "prompt_cache_hit_tokens", "prompt_cache_miss_tokens",
];

function tokenMetadata(value) {
  const out = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const field of detailCounters) {
    const count = value[field];
    if (count === undefined) continue;
    if (count === null || validDetailCount(count)) out[field] = count === null ? null : Number(count);
    else {
      // Keep the field present so a malformed primary value cannot promote
      // a stale secondary alias. Never store untrusted strings as counters.
      out[field] = null;
      out.usage_invalid = true;
    }
  }
  for (const field of ["estimated", "usage_invalid", "cache_write_invalid", "token_counts_missing", "token_counts_partial"]) {
    if (value[field] === true) out[field] = true;
  }
  for (const field of ["requestedServiceTier", "actualServiceTier", "serviceTierCostStatus"]) {
    const tier = value[field];
    if (tier === null || (typeof tier === "string" && /^[a-z_0-9-]{1,40}$/i.test(tier) && redactClientDiagnostic(tier) === tier)) {
      out[field] = tier;
    }
  }
  const cost = reportedUsageCost(value);
  if (cost !== undefined) out.cost = cost;
  return out;
}

function measurements(value, keys) {
  const out = {};
  if (value) for (const key of keys) {
    if (value[key] === null || Number.isFinite(value[key])) out[key] = value[key];
  }
  return out;
}

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

function routeMetadata(context) {
  if (typeof context?.requestId !== "string" || !REQUEST_ID.test(context.requestId) ||
    redactClientDiagnostic(context.requestId) !== context.requestId) return undefined;
  const result = { requestId: context.requestId };
  if (Number.isSafeInteger(context.attempt) && context.attempt > 0) result.attempt = context.attempt;
  if (Array.isArray(context.comboPath) && context.comboPath.length) {
    result.comboPath = context.comboPath.slice(0, 24).map(name =>
      typeof name === "string" && name.length <= 128 && redactClientDiagnostic(name) === name ? name : "[redacted]");
  }
  return result;
}

function projectDetail(detail, context = requestLogContext.getStore(), historical = false) {
  const text = value => typeof value === "string" ? redactClientDiagnostic(value.slice(0, 200)) : null;
  const timestamp = text(detail.timestamp) || (historical ? null : new Date().toISOString());
  const redact = value => value == null ? {} : { redacted: true };
  const tokens = tokenMetadata(detail.tokens);
  const latency = measurements(detail.latency, ["ttft", "total", "requestPrepareMs", "upstreamHeadersMs"]);
  if (!historical && context?.latency) Object.assign(latency, context.latency);
  return {
    id: text(detail.id) || (historical ? null : `${timestamp}-${Math.random().toString(36).slice(2, 10)}`),
    ...routeMetadata(context),
    ...(Number.isInteger(detail.httpStatus) && detail.httpStatus >= 100 && detail.httpStatus <= 599 && { httpStatus: detail.httpStatus }),
    ...(typeof detail.upstreamRequestId === "string" && REQUEST_ID.test(detail.upstreamRequestId)
      && text(detail.upstreamRequestId) === detail.upstreamRequestId && { upstreamRequestId: detail.upstreamRequestId }),
    timestamp, provider: text(detail.provider), model: text(detail.model), connectionId: text(detail.connectionId), status: text(detail.status),
    latency, tokens,
    request: redact(detail.request), providerRequest: redact(detail.providerRequest), providerResponse: redact(detail.providerResponse), response: redact(detail.response),
    ...(detail.pxpipe ? { pxpipe: {
      ...measurements(detail.pxpipe, ["tokensBeforeEst", "tokensAfterEst", "savedPct", "durationMs", "ratio"]),
      ...(typeof detail.pxpipe.applied === "boolean" ? { applied: detail.pxpipe.applied } : {}),
      ...(Number.isFinite(detail.pxpipe.imageCount) ? { imageCount: detail.pxpipe.imageCount } : {}),
      ...(typeof detail.pxpipe.reason === "string" && /^[a-z_]{1,60}$/.test(detail.pxpipe.reason) ? { reason: detail.pxpipe.reason } : {}),
    } } : {}),
  };
}

// Imports may predate metadata-only storage. Do not copy extra fields or
// synthesize an identity/timestamp for an incomplete historical record.
export function publicRequestDetail(detail) {
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) return {};
  return projectDetail(detail, detail, true);
}

export const __test__ = { sanitizeHeaders, projectDetail };

function scheduleDetailFlush(db, queue, delayMs) {
  if (queue.closed || queue.pending) return;
  const now = performance.now();
  const flushAt = Math.max(now + delayMs, queue.retryAt);
  if (queue.timer && queue.flushAt <= flushAt) return;
  if (queue.timer) clearTimeout(queue.timer);
  queue.flushAt = flushAt;
  queue.timer = setTimeout(() => {
    queue.timer = null;
    flushDetailBatch(db).catch(() => {});
  }, flushAt - now);
  queue.timer.unref?.();
}

async function flushDetailBatch(db) {
  const queue = queueFor(db);
  if (queue.pending) return queue.pending;
  if (!queue.items.length || queue.closed) return;
  queue.pending = (async () => {
    try {
      const config = await getObservabilityConfig(db);
      const items = [];
      let batchBytes = 0;
      for (const item of queue.items) {
        if (items.length >= 50 || (items.length && batchBytes + item.bytes > 256 * 1024)) break;
        items.push(item);
        batchBytes += item.bytes;
      }
      db.transaction(() => {
        for (const item of items) {
          const record = item.record;
          db.run(`INSERT INTO requestDetails(id, timestamp, provider, model, connectionId, status, data) VALUES(?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET timestamp = excluded.timestamp, provider = excluded.provider, model = excluded.model, connectionId = excluded.connectionId, status = excluded.status, data = excluded.data`,
            [record.id, record.timestamp, record.provider, record.model, record.connectionId, record.status, item.json]);
        }
        const count = db.get(`SELECT COUNT(*) AS c FROM requestDetails`)?.c || 0;
        if (count > config.maxRecords) db.run(`DELETE FROM requestDetails WHERE id IN (SELECT id FROM requestDetails ORDER BY timestamp ASC LIMIT ?)`, [count - config.maxRecords]);
      });
      queue.items.splice(0, items.length);
      queue.bytes -= batchBytes;
      queue.written += items.length;
      queue.retryAt = 0;
    } catch (error) {
      queue.retries++;
      queue.retryAt = performance.now() + 1000;
      throw error;
    }
  })();
  try { return await queue.pending; }
  finally {
    queue.pending = null;
    if (queue.items.length) scheduleDetailFlush(db, queue, 10);
  }
}

export async function saveRequestDetail(detail) {
  if (observabilityOverride(process.env)?.enabled === false) return { accepted: false, disabled: true };
  const db = await getAdapter();
  const config = await getObservabilityConfig(db);
  if (!config.enabled) return { accepted: false, disabled: true };
  const record = projectDetail(detail);
  const queue = queueFor(db);
  const json = stringifyJson(record);
  const bytes = Buffer.byteLength(json);
  if (queue.closed || bytes > config.maxJsonSize || queue.items.length >= MAX_BUFFER_RECORDS || queue.bytes + bytes > MAX_BUFFER_BYTES) {
    queue.dropped++;
    return { accepted: false, dropped: true };
  }
  queue.items.push({ record, json, bytes });
  queue.bytes += bytes;
  queue.accepted++;
  scheduleDetailFlush(db, queue, queue.items.length >= config.batchSize ? 0 : config.flushIntervalMs);
  return { accepted: true };
}

export async function getRequestDetailQueueMetrics() {
  const queue = queueFor(await getAdapter());
  return { depth: queue.items.length, bytes: queue.bytes, accepted: queue.accepted, written: queue.written, dropped: queue.dropped, retries: queue.retries };
}

export async function flushRequestDetails({ deadline = Date.now() + 5000 } = {}) {
  const db = await getAdapter();
  const queue = queueFor(db);
  if (queue.timer) { clearTimeout(queue.timer); queue.timer = null; }
  while (queue.items.length && Date.now() < deadline) {
    await flushDetailBatch(db);
    if (queue.items.length) await new Promise(resolve => setTimeout(resolve, 0));
  }
  return { ...(await getRequestDetailQueueMetrics()), drained: queue.items.length === 0 };
}

function invalidDetailFilter(message) {
  return Object.assign(new RangeError(message), { code: "INVALID_REQUEST_DETAIL_FILTER" });
}

export function normalizeRequestDetailFilter(filter = {}) {
  const integer = (value, fallback, name, max = Number.MAX_SAFE_INTEGER) => {
    const parsed = value == null ? fallback : typeof value === "number" ? value
      : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
      throw invalidDetailFilter(`${name} must be an integer between 1 and ${max}`);
    }
    return parsed;
  };
  const page = integer(filter.page, 1, "Page");
  const pageSize = integer(filter.pageSize, REQUEST_DETAIL_QUERY_LIMITS.defaultPageSize, "PageSize", REQUEST_DETAIL_QUERY_LIMITS.maxPageSize);
  if (!Number.isSafeInteger((page - 1) * pageSize)) throw invalidDetailFilter("Page offset exceeds the supported range");
  const normalized = { ...filter, page, pageSize };
  if (filter.requestId != null && (typeof filter.requestId !== "string" || !REQUEST_ID.test(filter.requestId))) {
    throw invalidDetailFilter("Invalid request ID");
  }
  normalized.nonZero = filter.nonZero === true || filter.nonZero === "1" || filter.nonZero === "true";
  for (const name of ["startDate", "endDate"]) {
    if (!filter[name]) continue;
    const date = new Date(filter[name]);
    if (!Number.isFinite(date.getTime())) throw invalidDetailFilter(`${name} must be a valid date`);
    normalized[name] = date.toISOString();
  }
  if (normalized.startDate && normalized.endDate && normalized.startDate > normalized.endDate) {
    throw invalidDetailFilter("startDate must be earlier than or equal to endDate");
  }
  return normalized;
}

// The field names below are constants, not query parameters. Use json_type
// for precedence: SQL coalesce would let a stale alias override explicit null.
const selectedCounters = Object.values(REQUEST_DETAIL_TOKEN_FIELDS).map(fields =>
  `CASE ${fields.map(field => `WHEN json_type(data, '$.tokens.${field}') IS NOT NULL THEN '${field}'`).join(" ")} END`);
const nonZeroCounter = `CASE WHEN json_valid(data) THEN EXISTS (
  SELECT 1 FROM json_each(data, '$.tokens') AS counter
  WHERE counter.key IN (${selectedCounters.join(", ")})
    AND (counter.type IN ('integer', 'real') OR
      (counter.type = 'text' AND trim(counter.value) NOT GLOB '*[^0-9]*'))
    AND CAST(counter.value AS NUMERIC) BETWEEN 1 AND 9007199254740991
    AND CAST(counter.value AS NUMERIC) = CAST(counter.value AS INTEGER)
) ELSE 0 END`;

export async function getRequestDetails(filter = {}) {
  filter = normalizeRequestDetailFilter(filter);
  const db = await getAdapter();
  const conds = [];
  const params = [];

  if (filter.provider) { conds.push("provider = ?"); params.push(filter.provider); }
  if (filter.model) { conds.push("model = ?"); params.push(filter.model); }
  if (filter.connectionId) { conds.push("connectionId = ?"); params.push(filter.connectionId); }
  if (filter.status) { conds.push("status = ?"); params.push(filter.status); }
  if (filter.requestId) {
    conds.push("CASE WHEN json_valid(data) THEN json_extract(data, '$.requestId') END = ?");
    params.push(filter.requestId);
  }
  if (filter.startDate) { conds.push("timestamp >= ?"); params.push(filter.startDate); }
  if (filter.endDate) { conds.push("timestamp <= ?"); params.push(filter.endDate); }
  const scope = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  // Count the selected scope and its metered subset in one pass. Avoid
  // parsing any JSON for an ordinary unfiltered count.
  const count = filter.nonZero ? `COUNT(*) FILTER (WHERE ${nonZeroCounter}) AS c, COUNT(*) AS beforeTokens` : "COUNT(*) AS c";
  const cntRow = db.get(`SELECT ${count} FROM requestDetails ${scope}`, params);
  const totalItems = cntRow.c;
  const where = filter.nonZero ? `${scope} ${scope ? "AND" : "WHERE"} ${nonZeroCounter}` : scope;

  const { page, pageSize } = filter;
  const totalPages = Math.ceil(totalItems / pageSize);
  const offset = (page - 1) * pageSize;

  const rows = db.all(
    `SELECT data FROM requestDetails ${where} ORDER BY timestamp DESC, rowid DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );
  const details = rows.map((r) => parseJson(r.data, {}));

  return {
    details,
    pagination: { page, pageSize, totalItems, totalPages, hasNext: page < totalPages, hasPrev: page > 1,
      ...(filter.nonZero && { beforeTokens: cntRow.beforeTokens }) },
  };
}

// Suggestions are a bounded projection of recorded IDs, not the live model
// catalog. An unavailable/retired model must remain findable in history.
export async function getRecordedModels(provider = "", contains = "") {
  const db = await getAdapter();
  const params = [];
  let where = "typeof(model) = 'text' AND length(model) BETWEEN 1 AND 200";
  if (provider) { where += " AND provider = ?"; params.push(provider); }
  if (contains) { where += " AND instr(model, ?) > 0"; params.push(contains); }
  const rows = db.all(`SELECT DISTINCT model FROM requestDetails WHERE ${where} ORDER BY model LIMIT 200`, params);
  return rows.flatMap(({ model }) => model.trim() && redactClientDiagnostic(model) === model ? [model] : []);
}

export async function getDistinctProviders() {
  const db = await getAdapter();
  const rows = db.all(`SELECT DISTINCT provider FROM requestDetails WHERE provider IS NOT NULL ORDER BY provider ASC`);
  return rows.map((r) => r.provider);
}

export async function getRequestDetailById(id) {
  const db = await getAdapter();
  const row = db.get(`SELECT data FROM requestDetails WHERE id = ?`, [id]);
  return row ? parseJson(row.data, null) : null;
}
