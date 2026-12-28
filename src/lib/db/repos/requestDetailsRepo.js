import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { readScopeRevision } from "../helpers/scopedCache.js";
import { REQUEST_DETAIL_QUERY_LIMITS } from "open-sse/config/logging.js";
import { detailCounterPaths, usageCountSql, usageTokenMetadata } from "../helpers/usageCounters.js";
import { CANONICAL_USAGE_TIMESTAMP_SQL, canonicalUsageTimestamp, isValidCivilUsageTimestamp } from "../helpers/usageTimestamp.js";
import { requestLogContext } from "open-sse/utils/requestLogContext.js";
import { isSensitiveLogKey } from "open-sse/utils/logSanitizer.js";
import { redactClientDiagnostic } from "open-sse/utils/clientErrors.js";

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

async function getObservabilityConfig(db, queue) {
  if (queue.closed) return null;
  const revision = readScopeRevision(db, ["settings"]);
  const envKey = JSON.stringify([process.env.OBSERVABILITY_ENABLED, process.env.ENABLE_REQUEST_LOGS]);
  if (cachedConfig?.adapter === db && cachedConfig.revision === revision && cachedConfig.envKey === envKey && (Date.now() - cachedConfigTs) < CONFIG_CACHE_TTL_MS) return cachedConfig;
  const generation = configGeneration;
  let config;
  try {
    const { getSettings } = await import("./settingsRepo.js");
    if (queue.closed) return null;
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
  // A direct close or a committed import can retire this read while the
  // settings module loads. Never read a revision from a retired adapter.
  if (queue.closed) return null;
  if (generation !== configGeneration || readScopeRevision(db, ["settings"]) !== revision) return getObservabilityConfig(db, queue);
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
  const queue = { items: [], streaming: new Map(), bytes: 0, timer: null, flushAt: 0, retryAt: 0,
    preparing: 0, pending: null, accepted: 0, written: 0, dropped: 0, retries: 0, closed: false };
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
  const timestamp = canonicalUsageTimestamp(detail.timestamp) ?? (historical ? null : text(detail.timestamp) || new Date().toISOString());
  const redact = value => value == null ? {} : { redacted: true };
  const tokens = usageTokenMetadata(detail.tokens);
  // The opening stream record contains a placeholder zero and elapsed setup
  // time, not a first-token measurement or the final duration.
  const latency = measurements(detail.latency, detail.status === "streaming"
    ? ["requestPrepareMs", "upstreamHeadersMs"] : ["ttft", "total", "requestPrepareMs", "upstreamHeadersMs"]);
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
      const config = await getObservabilityConfig(db, queue);
      if (queue.closed) return;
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
          // The two saves are independent async operations. A late opening
          // record must never put an already finalized stream back in flight.
          db.run(`INSERT INTO requestDetails(id, timestamp, provider, model, connectionId, status, data)
            VALUES(?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET timestamp = excluded.timestamp,
            provider = excluded.provider, model = excluded.model, connectionId = excluded.connectionId,
            status = excluded.status, data = excluded.data
            WHERE excluded.status IS NOT 'streaming' OR requestDetails.status = 'streaming'`,
            [record.id, record.timestamp, record.provider, record.model, record.connectionId, record.status, item.json]);
        }
        const count = db.get(`SELECT COUNT(*) AS c FROM requestDetails`)?.c || 0;
        if (count > config.maxRecords) db.run(`DELETE FROM requestDetails WHERE rowid IN (
          SELECT rowid FROM requestDetails ORDER BY timestamp ASC, rowid ASC LIMIT ?
        )`, [count - config.maxRecords]);
      });
      for (const item of items) {
        if (item.record.status === "streaming") queue.streaming.delete(item.record.id);
      }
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
  const queue = queueFor(db);
  // Callers do not wait for best-effort writes. Include the asynchronous
  // admission step in the drain, without retaining payloads in the queue.
  queue.preparing++;
  let config;
  try { config = await getObservabilityConfig(db, queue); }
  finally { queue.preparing--; }
  if (queue.closed) {
    queue.dropped++;
    return { accepted: false, dropped: true };
  }
  if (!config.enabled) return { accepted: false, disabled: true };
  const record = projectDetail(detail);
  const json = stringifyJson(record);
  const bytes = Buffer.byteLength(json);
  // Both phases share an ID. Replace a buffered opener in its existing
  // slot, even when all slots are occupied. Batch selection, SQL and removal
  // run synchronously, so a writer cannot replace an in-flight snapshot.
  const opener = queue.streaming.get(record.id);
  const nextBytes = queue.bytes + bytes - (opener?.bytes ?? 0);
  if (bytes > config.maxJsonSize || (!opener && queue.items.length >= MAX_BUFFER_RECORDS) || nextBytes > MAX_BUFFER_BYTES) {
    queue.dropped++;
    return { accepted: false, dropped: true };
  }
  if (opener) {
    opener.record = record;
    opener.json = json;
    opener.bytes = bytes;
    if (record.status !== "streaming") queue.streaming.delete(record.id);
  } else {
    const item = { record, json, bytes };
    queue.items.push(item);
    if (record.status === "streaming") queue.streaming.set(record.id, item);
    queue.accepted++;
  }
  queue.bytes = nextBytes;
  scheduleDetailFlush(db, queue, queue.items.length >= config.batchSize ? 0 : config.flushIntervalMs);
  return { accepted: true };
}

function detailQueueMetrics(queue) {
  return { depth: queue.items.length, bytes: queue.bytes, accepted: queue.accepted, written: queue.written, dropped: queue.dropped, retries: queue.retries };
}

export async function getRequestDetailQueueMetrics() {
  return detailQueueMetrics(queueFor(await getAdapter()));
}

export async function flushRequestDetails({ deadline = Date.now() + 5000 } = {}) {
  const db = await getAdapter();
  const queue = queueFor(db);
  while (!queue.closed && (queue.preparing || queue.items.length) && Date.now() < deadline) {
    if (queue.items.length) {
      if (queue.timer) { clearTimeout(queue.timer); queue.timer = null; }
      await flushDetailBatch(db);
    }
    if (queue.preparing || queue.items.length) await new Promise(resolve => setTimeout(resolve, 0));
  }
  return { ...detailQueueMetrics(queue), drained: !queue.preparing && !queue.items.length };
}

function invalidDetailFilter(message) {
  return Object.assign(new RangeError(message), { code: "INVALID_REQUEST_DETAIL_FILTER" });
}

export function normalizeRequestDetailFilter(filter = {}) {
  const integer = (value, fallback, name, max = Number.MAX_SAFE_INTEGER, min = 1) => {
    const parsed = value == null ? fallback : typeof value === "number" ? value
      : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
      throw invalidDetailFilter(`${name} must be an integer between ${min} and ${max}`);
    }
    return parsed;
  };
  const page = integer(filter.page, 1, "Page");
  const pageSize = integer(filter.pageSize, REQUEST_DETAIL_QUERY_LIMITS.defaultPageSize, "PageSize", REQUEST_DETAIL_QUERY_LIMITS.maxPageSize);
  if (!Number.isSafeInteger((page - 1) * pageSize)) throw invalidDetailFilter("Page offset exceeds the supported range");
  const normalized = { ...filter, page, pageSize };
  for (const name of ["provider", "model", "connectionId", "status"]) {
    const value = filter[name];
    if (value != null && (typeof value !== "string" || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value))) {
      throw invalidDetailFilter(`Invalid ${name} filter`);
    }
  }
  if (filter.httpStatus != null) {
    if (typeof filter.httpStatus === "string" && filter.httpStatus.length !== 3) throw invalidDetailFilter("Invalid HTTP status");
    normalized.httpStatus = integer(filter.httpStatus, null, "HTTP status", 599, 100);
  }
  if (filter.minLatencyMs != null) {
    normalized.minLatencyMs = integer(filter.minLatencyMs, null, "Minimum latency", Number.MAX_SAFE_INTEGER, 0);
  }
  if (filter.requestId != null && (typeof filter.requestId !== "string" || !REQUEST_ID.test(filter.requestId))) {
    throw invalidDetailFilter("Invalid request ID");
  }
  for (const flag of ["nonZero", "totals"]) {
    const value = filter[flag];
    if (value != null && ![true, false, "true", "false", 0, 1, "0", "1"].includes(value)) {
      throw invalidDetailFilter(`${flag} must be 0 or 1`);
    }
    normalized[flag] = value === true || value === 1 || value === "1" || value === "true";
  }
  for (const name of ["startDate", "endDate"]) {
    let value = filter[name];
    if (value == null) continue;
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      value += name === "startDate" ? "T00:00:00Z" : "T23:59:59.999Z";
    }
    // Preserve local clock filters for existing callers. JS date parsing on
    // its own also accepts overflow dates, integer strings and arbitrary prose.
    const date = canonicalUsageTimestamp(value)
      ?? (isValidCivilUsageTimestamp(value) ? new Date(value).toISOString() : null);
    if (!date) throw invalidDetailFilter(`${name} must be a valid date`);
    normalized[name] = date;
  }
  if (normalized.startDate && normalized.endDate && normalized.startDate > normalized.endDate) {
    throw invalidDetailFilter("startDate must be earlier than or equal to endDate");
  }
  return normalized;
}

// Keep page selection and aggregate measurements on exactly the same
// predicates. An unreported count is unknown, not a request with zero tokens.
const counterKinds = Object.keys(detailCounterPaths);
const measuredColumns = counterKinds.map(kind =>
  `CASE WHEN json_valid(data) THEN ${usageCountSql("data", detailCounterPaths[kind].map(field => `tokens.${field}`))} END AS n_${kind}`
).join(", ");
const nonZeroCounter = counterKinds.map(kind => `n_${kind} > 0`).join(" OR ");
const totalColumns = counterKinds.map(kind =>
  `TOTAL(n_${kind}) AS sum_${kind}, COUNT(*) - COUNT(n_${kind}) AS missing_${kind}`
).join(", ");
const timingKinds = ["ttft", "total"];
function timingMeasurement(kind) {
  const field = `data, '$.latency.${kind}'`;
  return `CASE WHEN status IS NOT 'streaming' AND json_valid(data) THEN CASE WHEN json_type(${field}) IN ('integer', 'real')
    AND json_extract(${field}) BETWEEN 0 AND 9007199254740991 THEN json_extract(${field}) END END`;
}
const timingColumns = timingKinds.map(kind => `${timingMeasurement(kind)} AS ms_${kind}`).join(", ");
const totalTimings = timingKinds.map(kind =>
  `COUNT(ms_${kind}) AS samples_${kind}, TOTAL(ms_${kind}) AS duration_${kind}`
).join(", ");

function detailTotals(row) {
  const tokens = {};
  for (const kind of counterKinds) {
    const knownTokens = row[`sum_${kind}`];
    const unknownRequests = row[`missing_${kind}`];
    tokens[kind] = { total: unknownRequests ? null : knownTokens, knownTokens, unknownRequests };
  }
  const latency = {};
  for (const kind of timingKinds) {
    const samples = row[`samples_${kind}`];
    const knownMs = row[`duration_${kind}`];
    latency[kind] = { samples, knownMs, meanMs: samples ? knownMs / samples : null };
  }
  return { requests: row.c, tokens, latency };
}

// Detail imports can predate canonical UTC writes. Only use a timestamp
// carrying a zone for instant comparisons, and reject rolled-over dates.
const detailInstant = `CASE WHEN ${CANONICAL_USAGE_TIMESTAMP_SQL} THEN timestamp
  WHEN timestamp GLOB '????-??-??[Tt ]??:??:??*'
  AND substr(timestamp, 1, 10) = date(substr(timestamp, 1, 10), '+0 days')
  AND substr(timestamp, 12, 2) < '24'
  AND (timestamp GLOB '*[Zz]' OR timestamp GLOB '*[+-]??:??' OR timestamp GLOB '*[+-]????')
  THEN strftime('%Y-%m-%dT%H:%M:%fZ', substr(timestamp, 1, 10) || 'T' ||
    CASE WHEN timestamp GLOB '*[+-]????' THEN substr(timestamp, 12, length(timestamp) - 13) || ':' || substr(timestamp, -2)
         ELSE substr(timestamp, 12) END, '+0 seconds') END`;

// Old databases can contain whole conversations. Keep those bytes in SQLite,
// even for visible rows. Preserve JSON types (notably null vs zero vs false)
// and pass only presence markers for the four potentially large bodies.
// The API still applies publicRequestDetail to validate nested measurements.
const metadataColumns = `detail.provider, detail.model, detail.connectionId, detail.status,
  CASE WHEN json_valid(detail.data) THEN json_object(
    ${["id", "timestamp", "requestId", "upstreamRequestId", "attempt", "comboPath", "httpStatus", "tokens", "latency", "pxpipe"]
      .map(key => `'${key}', detail.data -> '$.${key}'`).join(", ")},
    ${["request", "providerRequest", "providerResponse", "response"]
      .map(key => `'${key}', CASE WHEN json_type(detail.data, '$.${key}') <> 'null' THEN 1 END`).join(", ")}
    ) END AS data`;

function readMetadata(row) {
  const detail = parseJson(row.data, {});
  // These are the same physical fields used to select the page. Incomplete
  // historical JSON must not cause the client to reject every matching row.
  detail.provider = row.provider;
  detail.model = row.model;
  detail.connectionId = row.connectionId;
  detail.status = row.status;
  return detail;
}

export async function getRequestDetails(filter = {}) {
  filter = normalizeRequestDetailFilter(filter);
  const db = await getAdapter();
  const conds = [];
  const params = [];

  if (filter.provider) { conds.push("provider = ?"); params.push(filter.provider); }
  if (filter.model) { conds.push("model = ?"); params.push(filter.model); }
  if (filter.connectionId) { conds.push("connectionId = ?"); params.push(filter.connectionId); }
  if (filter.status) { conds.push("status = ?"); params.push(filter.status); }
  if (filter.httpStatus != null) {
    conds.push("CASE WHEN json_valid(data) THEN json_type(data, '$.httpStatus') IN ('integer', 'real') AND json_extract(data, '$.httpStatus') = ? END");
    params.push(filter.httpStatus);
  }
  if (filter.minLatencyMs != null) {
    conds.push(`${timingMeasurement("total")} >= ?`);
    params.push(filter.minLatencyMs);
  }
  if (filter.requestId) {
    conds.push("CASE WHEN json_valid(data) THEN json_extract(data, '$.requestId') END = ?");
    params.push(filter.requestId);
  }
  // Use the timestamp index to bound candidates, allowing one adjacent
  // calendar day for rows originally recorded with an explicit offset.
  if (filter.startDate) {
    conds.push(`timestamp >= date(?, '-1 day') AND ${detailInstant} >= ?`);
    params.push(filter.startDate, filter.startDate);
  }
  if (filter.endDate) {
    conds.push(`timestamp < COALESCE(date(?, '+2 days'), '9999-12-31Z') AND ${detailInstant} <= ?`);
    params.push(filter.endDate, filter.endDate);
  }
  const scope = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const { page, pageSize, nonZero, totals } = filter;
  // One statement pins counts, measurements and rows to one snapshot. With
  // totals, evaluate each counter once, not again for COUNT, TOTAL and each
  // pass of the non-zero predicate. Never spool data blobs in the CTE.
  // Compare historical offsets as instants even without a date filter.
  const rows = db.all(`WITH scoped AS ${totals ? "" : "NOT "}MATERIALIZED (
      SELECT rowid AS seq, ${detailInstant} AS atTime
        ${nonZero || totals ? `, ${measuredColumns}` : ""}${totals ? `, ${timingColumns}` : ""}
        FROM requestDetails ${scope}
    ), filtered AS NOT MATERIALIZED (
      SELECT * FROM scoped ${nonZero ? `WHERE ${nonZeroCounter}` : ""}
    ), counted AS (
      SELECT COUNT(*) AS c${nonZero ? ", (SELECT COUNT(*) FROM scoped) AS beforeTokens" : ""}
        ${totals ? `, ${totalColumns}, ${totalTimings}` : ""} FROM filtered
    ), visible AS (
      SELECT seq, atTime FROM filtered ORDER BY atTime DESC, seq DESC LIMIT ? OFFSET ?
    )
    SELECT counted.*, visible.seq, ${filter.metadataOnly ? metadataColumns : "detail.data"} FROM counted LEFT JOIN visible ON 1
      LEFT JOIN requestDetails detail ON detail.rowid = visible.seq
      ORDER BY visible.atTime DESC, visible.seq DESC`,
    [...params, pageSize, (page - 1) * pageSize]);
  const cntRow = rows[0];
  const totalItems = cntRow.c;
  const totalPages = Math.ceil(totalItems / pageSize);
  const details = cntRow.seq === null ? [] : rows.map(filter.metadataOnly ? readMetadata : row => parseJson(row.data, {}));
  const queue = queues.get(db);
  return {
    details,
    // This worker's queue is not part of the committed database snapshot.
    // No pending record, identifier or filter-specific attribution escapes.
    ...(queue && (queue.items.length || queue.dropped) && {
      localQueue: { pending: queue.items.length, dropped: queue.dropped, retrying: queue.retryAt > 0 },
    }),
    ...(totals && { totals: detailTotals(cntRow) }),
    pagination: { page, pageSize, totalItems, totalPages, hasNext: page < totalPages, hasPrev: page > 1,
      ...(filter.nonZero && { beforeTokens: cntRow.beforeTokens }) },
  };
}

function safeSuggestion(value) {
  return typeof value === "string" && value.trim() && value.length <= 200 && !/[\u0000-\u001f\u007f]/.test(value)
    && redactClientDiagnostic(value) === value;
}

// Suggest only active accounts present in this provider's history. An old
// account ID remains searchable by hand or from its row. Do not load the
// credentials JSON, e-mail column or any other account settings.
export async function getRecordedAccounts(provider = "", contains = "") {
  const db = await getAdapter();
  const params = [];
  const where = ["c.isActive = 1", "length(c.id) BETWEEN 1 AND 200", "length(c.provider) BETWEEN 1 AND 200"];
  if (provider) { where.push("c.provider = ?"); params.push(provider); }
  if (contains) { where.push("instr(c.id, ?) > 0"); params.push(contains); }
  const rows = db.all(`SELECT c.id, c.provider, CASE WHEN length(c.name) <= 200 THEN c.name END AS name
    FROM providerConnections c WHERE ${where.join(" AND ")}
      AND EXISTS (SELECT 1 FROM requestDetails d WHERE d.connectionId = c.id AND d.provider = c.provider)
    ORDER BY c.provider, c.id LIMIT 200`, params);
  const accounts = [];
  for (const { id, provider, name } of rows) {
    if (!safeSuggestion(id) || !safeSuggestion(provider) || id.includes("@")) continue;
    accounts.push({ id, provider, name: safeSuggestion(name) && !name.includes("@") ? name : null });
  }
  return accounts;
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
  return rows.flatMap(({ model }) => safeSuggestion(model) ? [model] : []);
}

export async function getDistinctProviders() {
  const db = await getAdapter();
  const rows = db.all(`SELECT DISTINCT provider FROM requestDetails WHERE provider IS NOT NULL ORDER BY provider ASC`);
  return rows.flatMap(({ provider }) => safeSuggestion(provider) ? [provider] : []);
}

export async function getRequestDetailById(id) {
  const db = await getAdapter();
  const row = db.get(`SELECT data FROM requestDetails WHERE id = ?`, [id]);
  return row ? parseJson(row.data, null) : null;
}
