// Offline interoperability with reviewed gateway snapshots. Never upgrade in place.
// Never bootstrap the JS store, migrations or a worker for these commands.
import { Database, constants } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync, realpathSync, rmSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SCHEMA_VERSION, TABLES } from "../../src/lib/db/schema.js";
import { MIGRATIONS, latestVersion } from "../../src/lib/db/migrations/index.js";
import { nativeProfileAllows, nativeProfileProvider, nativeProfilesOnly } from "../../open-sse/services/nativeProfileGuard.js";

const KRS2 = 0x4b525332;
const tableNames = Object.keys(TABLES);
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const nonempty = v => typeof v === "string" && v.length > 0;
class SnapshotError extends Error {}
function check(condition, message = "Invalid native accounting record, projection cancelled") {
  if (!condition) throw new SnapshotError(message);
}

// SQLite errors and JSON parse failures can include snippets of sensitive data.
function sanitized(run) {
  try {
    return run();
  } catch (err) {
    if (err instanceof SnapshotError) throw err;
    throw new SnapshotError("SQLite operation failed. Check the offline database, schema and permissions.");
  }
}

const stat = path => lstatSync(path, { throwIfNoEntry: false });
function stopped(file) {
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    check(!stat(file + suffix), "Use a stopped, checkpointed database without WAL, SHM or journal files");
  }
}
function source(path, writing = false) {
  const file = !writing && stat(path)?.isDirectory() ? join(path, "db/data.sqlite") : path;
  const info = stat(file);
  check(info?.isFile() && info.nlink === 1, "Expected an existing, regular, unlinked SQLite database");
  if (writing && process.platform !== "win32") {
    check(!(info.mode & 0o077) && info.uid === process.getuid(), "Database must be owner-only");
  }
  stopped(file);
  return { file: realpathSync(file), info };
}

function meta(db, key) {
  return db.query("SELECT value FROM _meta WHERE key=?").get(key)?.value;
}

function verify(db) {
  check(db.query("PRAGMA quick_check(1)").get().quick_check === "ok", "Database integrity check failed");
  const tables = new Set(db.query("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table'").all().map(row => row.name));
  check(tableNames.every(name => tables.has(name)), "Incomplete database schema");
  // The native projector only writes unkeyed usage. Accept exact reviewed
  // schema/ledger pairs, never a partial upgrade or an unknown future pair.
  const version = meta(db, "backupSchemaVersion");
  const ledger = meta(db, "schemaVersion");
  check((["6", "7"].includes(version) && ledger === "4") || (version === "8" && ledger === "5"), "Unsupported database schema");
  if (version === "8") {
    const fields = new Set(db.query("PRAGMA table_info(usageHistory)").all().map(column => column.name));
    check(fields.has("apiKeyId") && fields.has("apiKeyDigest"), "Incomplete usage key schema");
  }
  check(db.query("SELECT 1 FROM pragma_index_list('usageHistory') WHERE name='idx_uh_event' AND [unique]=1 AND partial=0").get()
    && db.query("SELECT count(*)=1 AND min(name)='eventId' AS ok FROM pragma_index_info('idx_uh_event')").get().ok,
  "Missing usage event uniqueness constraint");
  for (const [key, filter] of [["accessRestricted", "accessRestricted=1"], ["tokenLimit", "tokenLimit>0"]]) {
    if (db.query("SELECT 1 FROM pragma_table_info('apiKeys') WHERE name=? COLLATE NOCASE").get(key)) {
      check(!db.query("SELECT 1 FROM apiKeys WHERE isActive=1 AND " + filter + " LIMIT 1").get(), "Unsupported legacy API key restrictions");
    }
  }
}

export function withSnapshot(path, callback) {
  return sanitized(() => {
    const { file, info } = source(path);
    const uri = pathToFileURL(file).href + "?immutable=1&mode=ro";
    const db = new Database(uri, constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI | constants.SQLITE_OPEN_NOFOLLOW);
    try {
      db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF");
      verify(db);
      const result = callback(db);
      stopped(file);
      const after = stat(file);
      check(after?.dev === info.dev && after.ino === info.ino && after.ctimeMs === info.ctimeMs, "Snapshot changed while reading");
      return result;
    } finally {
      db.close();
    }
  });
}

function summary(db, readOnly = true) {
  const settings = JSON.parse(db.query("SELECT data FROM settings WHERE id=1").get()?.data ?? "{}");
  check(object(settings), "Invalid settings JSON");
  const tables = Object.fromEntries(tableNames.map(name => [name, db.query("SELECT count(*) AS n FROM " + name).get().n]));
  return { readOnly, backupSchemaVersion: Number(meta(db, "backupSchemaVersion")), schemaVersion: Number(meta(db, "schemaVersion")), tables,
    requireApiKey: process.env.REQUIRE_API_KEY === "true" || settings.requireApiKey !== false };
}

function writable(file, run) {
  const db = new Database(file, constants.SQLITE_OPEN_READWRITE | constants.SQLITE_OPEN_NOFOLLOW);
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON");
    return db.transaction(() => {
      verify(db);
      return run(db);
    }).immediate();
  } finally {
    db.close();
  }
}

function copySnapshot(path, destination) {
  const dest = resolve(destination);
  check(!stat(dest), "Destination must be a new file");
  stopped(dest);
  const dir = mkdtempSync(join(dirname(dest), ".kitsune-copy-"));
  const temp = join(dir, "snapshot.sqlite");
  try {
    closeSync(openSync(temp, "wx", 0o600));
    withSnapshot(path, db => {
      // VACUUM INTO requires query_only off. The source remains immutable and read-only.
      db.exec("PRAGMA query_only=OFF");
      db.query("VACUUM main INTO ?").run(temp);
    });
    const result = writable(temp, db => {
      db.run("DELETE FROM _meta WHERE key='nativeUsageStore'");
      db.exec("PRAGMA application_id=" + KRS2);
      check(meta(db, "nativeUsageStore") === undefined, "Snapshot retained native ownership");
      return summary(db, false);
    });
    source(temp, true);
    const fd = openSync(temp, "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
    stopped(dest);
    linkSync(temp, dest); // Atomic publish without replacing a racing destination.
    return result;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function nativeOwner(db) {
  check(db.query("PRAGMA application_id").get().application_id === KRS2, "Refusing to write a non-Rust database");
  const id = meta(db, "nativeUsageStore");
  return meta(db, "appVersion") === undefined && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ? id : null;
}

const costs = ["cost", "inputCost", "cachedCost", "outputCost"];
const groups = ["byProvider", "byModel", "byAccount", "byApiKey", "byEndpoint"];
const tokens = { promptTokens: "prompt_tokens", completionTokens: "completion_tokens", cachedTokens: "cached_tokens" };
const coverage = name => name === "cost" ? "totalCost" : name;
function counter() {
  const costCoverage = {};
  for (const name of costs) costCoverage[coverage(name)] = { knownCost: 0, unknownRequests: 0 };
  return { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0,
    cost: 0, inputCost: 0, outputCost: 0, cachedCost: 0, costCoverage };
}

function add(target, field, amount, integer = true) {
  const valid = integer ? Number.isSafeInteger : Number.isFinite;
  check(valid(target[field]) && target[field] >= 0 && valid(amount) && amount >= 0 && valid(target[field] + amount));
  target[field] += amount;
}

function aggregate(day, event) {
  function update(row) {
    check(object(row) && object(row.costCoverage));
    add(row, "requests", 1);
    for (const [field, token] of Object.entries(tokens)) add(row, field, event.tokens[token] ?? 0);
    // Compatibility columns retain their numeric subtotals. Match dashboard
    // coverage so a partial report cannot turn an unknown dimension into 0.
    const t = event.tokens;
    if (!event.rustStore && (t.token_counts_partial || t.token_counts_missing)) {
      const coverage = row.tokenCoverage ??= { prompt: 0, completion: 0, cached: 0, total: 0, remainder: 0 };
      if (t.prompt_tokens == null) add(coverage, "prompt", 1);
      if (t.completion_tokens == null) add(coverage, "completion", 1);
      if (t.cached_tokens == null) add(coverage, "cached", 1);
      if (t.total_tokens == null) add(coverage, "total", 1);
      else {
        const remainder = coverage.remainder + t.total_tokens - (t.prompt_tokens ?? 0) - (t.completion_tokens ?? 0);
        check(Number.isSafeInteger(coverage.remainder) && Number.isSafeInteger(remainder));
        coverage.remainder = remainder;
      }
    }
    for (const field of costs) {
      const tracked = row.costCoverage[coverage(field)];
      check(object(tracked));
      if (event[field] == null) {
        add(tracked, "unknownRequests", 1);
        row[field] = null;
      } else {
        add(tracked, "knownCost", event[field], false);
        if (row[field] !== null) add(row, field, event[field], false);
      }
    }
  }
  const { provider, model, connectionId } = event;
  const endpoint = nonempty(event.endpoint) ? event.endpoint : "Unknown";
  const key = model + "|" + provider;
  function group(name, id, extra) {
    const values = day[name];
    check(object(values));
    if (!Object.hasOwn(values, id)) Object.defineProperty(values, id, { value: counter(), enumerable: true });
    update(values[id]);
    if (name !== "byProvider") Object.assign(values[id], { provider, rawModel: model }, extra);
  }
  update(day);
  group("byProvider", provider);
  group("byModel", key);
  if (nonempty(connectionId)) group("byAccount", JSON.stringify([connectionId, model, provider]), { connectionId });
  group("byApiKey", "local-no-key|" + key, { apiKey: null });
  group("byEndpoint", endpoint + "|" + key, { endpoint });
}

function loadDay(db, key) {
  const row = db.query("SELECT data FROM usageDaily WHERE dateKey=?").get(key);
  const marker = meta(db, "nativeUsageDay:" + key);
  if (!row && marker === undefined) return { ...counter(), ...Object.fromEntries(groups.map(name => [name, {}])) };
  const day = row && JSON.parse(row.data);
  check(object(day) && Number.isSafeInteger(day.requests) && marker === String(day.requests), "Refusing to alter unowned or modified daily summary");
  return day;
}

function history(db, event) {
  const { inputCost = null, cachedCost = null, outputCost = null, quote = null,
    canonicalTokens = null, dateKey, tokens: t } = event;
  const meta = { inputCost, cachedCost, outputCost, quote, dateKey, canonicalTokens, projectedCachedTokens: t.cached_tokens ?? 0 };
  const latency = ms => Number.isFinite(ms) && ms > 0 ? Math.round(ms) : null;
  const { changes } = db.query(
    "INSERT INTO usageHistory(eventId,timestamp,sourceTimestamp,provider,model,connectionId,apiKey,endpoint," +
    "promptTokens,completionTokens,cost,status,tokens,meta,ttftMs,totalMs) VALUES(?,?,?,?,?,?,NULL,?,?,?,?,?,?,?,?,?) " +
    "ON CONFLICT(eventId) DO NOTHING"
  ).run(event.eventId, event.timestamp, event.sourceTimestamp ?? null, event.provider, event.model, event.connectionId ?? null,
    event.endpoint ?? null, t.prompt_tokens ?? 0, t.completion_tokens ?? 0, event.cost ?? null, event.status ?? null,
    JSON.stringify(t), JSON.stringify(meta), latency(event.latency?.ttft), latency(event.latency?.total));
  check(changes === 1 || db.query("SELECT 1 FROM usageHistory WHERE eventId=?").get(event.eventId));
  return changes === 1;
}

function writeDays(db, days, projected) {
  for (const key of [...days.keys()].sort()) {
    const day = days.get(key);
    db.query("INSERT INTO usageDaily(dateKey,data) VALUES(?,?) ON CONFLICT(dateKey) DO UPDATE SET data=excluded.data").run(key, JSON.stringify(day));
    db.query("INSERT INTO _meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run("nativeUsageDay:" + key, String(day.requests));
  }
  if (projected) db.query("INSERT INTO _meta(key,value) VALUES('totalRequestsLifetime',?) ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+excluded.value").run(projected);
}

// Only the Rust projector's unleased events are eligible. JS v1 leases and
// imported records remain entirely outside this accounting transaction.
function projectUsage(path, limit) {
  check(Number.isInteger(limit) && limit >= 1 && limit <= 256, "Projection limit must be 1..256");
  const { file, info } = source(path, true);
  const owner = withSnapshot(file, nativeOwner);
  if (!owner) return { projected: 0 };
  const current = source(file, true).info;
  check(info.dev === current.dev && info.ino === current.ino && info.ctimeMs === current.ctimeMs, "Database changed");
  return writable(file, db => {
    check(nativeOwner(db) === owner, "Database owner changed");
    const rows = db.query(
      "SELECT eventId,payload FROM usageOutbox WHERE attempts=0 AND nextAttemptAt=0 AND leaseOwner IS NULL AND leaseUntil=0 " +
      "AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.rustStore')=? ELSE 0 END ORDER BY acceptedAt,rowid LIMIT ?"
    ).all(owner, limit);
    const days = new Map();
    let projected = 0;
    for (const { eventId, payload } of rows) {
      const event = JSON.parse(payload);
      check(nonempty(eventId) && event.eventId === eventId && event.rustStore === owner && event.apiKey == null
        && object(event.tokens) && nonempty(event.provider) && nonempty(event.model) && nonempty(event.timestamp));
      if (history(db, event)) {
        const key = event.dateKey;
        check(/^\d{4}-\d{2}-\d{2}$/.test(key) && new Date(key + "T00:00:00Z").toISOString().slice(0, 10) === key);
        if (!days.has(key)) days.set(key, loadDay(db, key));
        aggregate(days.get(key), event);
        projected++;
      }
      check(db.query("DELETE FROM usageOutbox WHERE eventId=?").run(eventId).changes === 1);
    }
    writeDays(db, days, projected);
    return { projected };
  });
}

export async function databaseCommand(command, args) {
  return sanitized(() => {
    const paths = [];
    let limit;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (command === "project-usage" && (arg === "--limit" || arg.startsWith("--limit="))) {
        const value = arg === "--limit" ? args[++i] : arg.slice(8);
        check(limit === undefined && /^\d+$/.test(value), "Invalid projection limit");
        limit = Number(value);
      } else {
        check(nonempty(arg) && !arg.startsWith("-"), "Expected database path");
        paths.push(arg);
      }
    }
    if (command === "inspect" && paths.length === 1) return withSnapshot(paths[0], summary);
    if (command === "copy-snapshot" && paths.length === 2) return copySnapshot(...paths);
    if (command === "project-usage" && paths.length === 1) return projectUsage(paths[0], limit ?? 128);
    throw new SnapshotError("Invalid database command arguments");
  });
}

// Native profiles always keep credentials, request details and configuration
// in their own ephemeral DATA_DIR. The optional durable file is usage-only.
const ledgerKey = Symbol.for("kitsunerouter.nativeUsageLedger.v1");
const ledgerTables = new Set(["_meta", "usageHistory", "usageDaily", "usageOutbox"]);

function ledgerOwner(db) {
  const owner = nativeOwner(db);
  check(owner, "Expected a native usage ledger with original ownership");
  for (const name of tableNames) {
    if (!ledgerTables.has(name)) check(!db.query("SELECT 1 FROM " + name + " LIMIT 1").get(), "Refusing a database containing non-usage records");
  }
  const keyFields = meta(db, "backupSchemaVersion") === "8" ? " OR apiKeyId IS NOT NULL OR apiKeyDigest IS NOT NULL" : "";
  check(!db.query(`SELECT 1 FROM usageHistory WHERE apiKey IS NOT NULL${keyFields} LIMIT 1`).get(), "Refusing a credential-bearing history");
  check(!db.query("SELECT 1 FROM usageOutbox LIMIT 1").get(), "Project pending native events before starting the ledger");
  return owner;
}

function createLedger(db) {
  // Apply the ordinary schema only on an exclusively-created empty file.
  // Existing files are never upgraded or granted ownership by this command.
  const fresh = {
    exec: sql => db.exec(sql),
    all: (sql, params = []) => db.query(sql).all(...params),
  };
  for (const migration of MIGRATIONS) migration.up(fresh);
  db.exec("PRAGMA application_id=" + KRS2);
  for (const [key, value] of Object.entries({ nativeUsageStore: randomUUID(), backupSchemaVersion: SCHEMA_VERSION, schemaVersion: latestVersion() })) {
    db.query("INSERT INTO _meta(key,value) VALUES(?,?)").run(key, String(value));
  }
}

function openLedger(path) {
  const target = resolve(path);
  const fresh = !stat(target);
  stopped(target);
  if (fresh) closeSync(openSync(target, "wx", 0o600));
  const { file, info } = source(target, true);
  const expected = fresh ? null : withSnapshot(file, ledgerOwner);
  const db = new Database(file, constants.SQLITE_OPEN_READWRITE | constants.SQLITE_OPEN_NOFOLLOW);
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA busy_timeout=0; PRAGMA foreign_keys=ON");
    const after = stat(target);
    check(after.dev === info.dev && after.ino === info.ino && after.ctimeMs === info.ctimeMs, "Ledger changed while opening");
    const owner = db.transaction(() => {
      if (fresh) {
        check(!db.query("SELECT 1 FROM sqlite_schema LIMIT 1").get());
        createLedger(db);
      }
      verify(db);
      const id = ledgerOwner(db);
      check(fresh || id === expected, "Ledger owner changed");
      return id;
    }).immediate();
    check(db.query("PRAGMA journal_mode=WAL").get().journal_mode === "wal", "Expected WAL support");
    return { db, owner };
  } catch (error) {
    db.close();
    throw error;
  }
}

const tokenFields = [
  "prompt_tokens", "completion_tokens", "total_tokens", "cached_tokens", "reasoning_tokens",
  "cache_creation_input_tokens", "cache_creation_5m_tokens", "cache_creation_1h_tokens", "cache_write_tokens",
  "cache_write_30m_tokens", "cache_write_12h_tokens", "tool_use_prompt_token_count",
];
const qualityFlags = ["usage_invalid", "cache_write_invalid", "token_counts_missing", "token_counts_partial"];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const staticEndpoint = /^\/(?:api\/)?v1(?:beta)?\/(?:chat\/completions|messages|responses(?:\/compact)?|embeddings|images\/(?:generations|edits)|audio\/(?:transcriptions|speech)|videos|search|fetch)$/;
const amount = n => Number.isFinite(n) && n >= 0 ? n : null;

// A recorded-audio meter is not a text tariff. Retain only known numeric
// dimensions; never copy the native usage object, transcript or voice metadata.
function copyAudioMeasurements(target, raw) {
  target.audio_pricing_unavailable = true;
  for (const key of ["cost", "character_cost", "audio_duration_seconds", "usage_seconds"]) {
    const value = amount(raw[key]);
    if (value !== null) target[key] = value;
  }
  for (const key of ["characters", "processed_characters", "usage_characters", "usage_voice_count", "audio_duration_ms", "audio_channels"]) {
    if (Number.isSafeInteger(raw[key]) && raw[key] >= 0) target[key] = raw[key];
  }
  for (const key of ["prompt_tokens_details", "completion_tokens_details"]) {
    for (const metric of ["audio_tokens", "text_tokens"]) {
      const n = raw[key]?.[metric];
      if (Number.isSafeInteger(n) && n >= 0) (target[key] ??= {})[metric] = n;
    }
  }
}

function safeLedgerEvent(snapshot, allowed) {
  const { provider, connectionId, eventId, timestamp, dateKey } = snapshot;
  check(typeof timestamp === "string" && new Date(timestamp).toISOString() === timestamp && /^\d{4}-\d{2}-\d{2}$/.test(dateKey));
  const known = nativeProfileProvider(provider);
  const model = allowed.get(known)?.has(snapshot.model) ? snapshot.model : "unlisted";
  const account = known && ["llm", "embedding"].some(service => nativeProfileAllows(known, connectionId, snapshot.model, service));
  const endpoint = typeof snapshot.endpoint === "string" ? snapshot.endpoint.split(/[?#]/, 1)[0] : "";
  const t = {};
  for (const key of tokenFields) {
    const n = snapshot.canonicalTokens?.[key];
    if (Number.isSafeInteger(n) && n >= 0) t[key] = n;
    else if (n !== undefined) t.usage_invalid = true;
  }
  const reported = amount(snapshot.canonicalTokens?.cost);
  if (reported !== null) t.cost = reported;
  for (const key of [...qualityFlags, "estimated"]) {
    if (snapshot.canonicalTokens?.[key] === true || snapshot.tokens?.[key] === true) t[key] = true;
  }
  if (snapshot.tokens?.audio_pricing_unavailable === true && /^\/(?:api\/)?v1\/audio\/(?:speech|transcriptions)$/.test(endpoint)) {
    copyAudioMeasurements(t, snapshot.tokens);
  }
  const event = {
    eventId: uuid.test(eventId) ? eventId : createHash("sha256").update(eventId).digest("hex"),
    timestamp, dateKey, provider: known || "unknown", model, connectionId: account ? connectionId : null,
    endpoint: staticEndpoint.test(endpoint) ? endpoint : null, apiKey: null,
    status: ["ok", "success", "error", "aborted"].includes(snapshot.status) ? snapshot.status : "unknown",
    tokens: t, canonicalTokens: t, latency: { ttft: amount(snapshot.latency?.ttft), total: amount(snapshot.latency?.total) },
  };
  const reliable = !qualityFlags.some(key => t[key]);
  for (const field of costs) event[field] = reliable ? amount(snapshot[field]) : null;
  return event;
}

// Install only after profile validation. Each pending promise resolves after
// COMMIT, including on the final synchronous drain. Existing admission limits
// and event IDs are shared with the dashboard usage API.
export function installLedger(path, { models = [] } = {}) {
  check(nativeProfilesOnly() && !globalThis[ledgerKey], "A ledger requires a fresh native profile process");
  const allowed = new Map();
  for (const model of models) {
    const slash = model.indexOf("/");
    if (slash < 1) continue;
    const provider = nativeProfileProvider(model.slice(0, slash));
    if (!provider) continue;
    if (!allowed.has(provider)) allowed.set(provider, new Set());
    allowed.get(provider).add(model.slice(slash + 1));
  }
  const { db, owner } = sanitized(() => openLedger(path));
  let pending = [];
  let timer;
  let closed = false;
  const commit = db.transaction(batch => {
    check(nativeOwner(db) === owner, "Ledger owner changed");
    const days = new Map();
    let inserted = 0;
    const receipts = batch.map(({ event, eventId }) => {
      const added = history(db, event);
      if (added) {
        if (!days.has(event.dateKey)) days.set(event.dateKey, loadDay(db, event.dateKey));
        aggregate(days.get(event.dateKey), event);
        inserted++;
      }
      const { id } = db.query("SELECT id FROM usageHistory WHERE eventId=?").get(event.eventId);
      return { id, eventId, accepted: true, projected: true, duplicate: !added };
    });
    writeDays(db, days, inserted);
    return receipts;
  });
  function flush() {
    if (timer) clearImmediate(timer);
    timer = undefined;
    const batch = pending;
    pending = [];
    if (!batch.length) return;
    try {
      const receipts = sanitized(() => commit.immediate(batch));
      batch.forEach(({ resolve }, i) => resolve(receipts[i]));
    } catch (error) {
      for (const job of batch) job.reject(error);
    }
  }
  globalThis[ledgerKey] = snapshot => new Promise((resolve, reject) => {
    check(!closed, "Usage ledger is closed");
    const event = sanitized(() => safeLedgerEvent(snapshot, allowed));
    pending.push({ event, eventId: snapshot.eventId, resolve, reject });
    if (pending.length >= 64) flush();
    else timer ??= setImmediate(flush);
  });
  return () => {
    if (closed) return;
    closed = true;
    delete globalThis[ledgerKey];
    flush();
    db.close();
  };
}
