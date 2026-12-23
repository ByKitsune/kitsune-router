import fs from "node:fs";
import path from "node:path";
import { LEGACY_FILES, DB_DIR, DATA_FILE } from "./paths.js";
import { TABLES, buildCreateTableSql, SCHEMA_VERSION } from "./schema.js";
import { MIGRATIONS, latestVersion } from "./migrations/index.js";
import { getMetaSync, setMetaSync } from "./helpers/metaStore.js";
import { publishBackup, backupFile, backupDatabase, pruneOldBackups } from "./backup.js";
import { getAppVersion } from "./version.js";
import { stringifyJson } from "./helpers/jsonCol.js";
import { assertDatabaseIntegrity } from "./integrity.js";
import durableUsageMigration from "./migrations/002-durable-usage.js";
import { migrateUsageDay, usageKeyResolver } from "./migrations/005-usage-key-identity.js";
import { preserveLegacyBrandSettings } from "./helpers/brandSettings.js";
import { canonicalUsageTimestamp } from "./helpers/usageTimestamp.js";

// Marker file: prevents re-importing legacy JSON when user wipes data.sqlite.
const MIGRATED_MARKER = path.join(DB_DIR, ".migrated-from-json");

// Track per-adapter so reusing same adapter skips re-run, but new adapter (after reset) re-runs.
const _migratedAdapters = new WeakSet();

// Thrown when row-count assertion fails. Outer transaction rolls back,
// legacy db.json kept intact, marker not written → next boot retries.
export class MigrationAborted extends Error {
  constructor(message, droppedRows) {
    super(message);
    this.name = "MigrationAborted";
    this.droppedRows = droppedRows;
  }
}

// Insert rows one-by-one, collect failures, then assert COUNT(*) matches input length.
function importWithAssertion(adapter, tableName, rows, insertFn, rowMeta) {
  const dropped = [];
  for (const row of rows) {
    try { insertFn(row); }
    catch (err) { dropped.push({ ...rowMeta(row), reason: err.message }); }
  }
  const inserted = adapter.get(`SELECT COUNT(*) as c FROM ${tableName}`)?.c ?? 0;
  if (inserted !== rows.length) {
    console.warn(`[DB][migrate] ${tableName} row-count mismatch: expected ${rows.length}, got ${inserted}. Dropped:`, dropped);
    throw new MigrationAborted(`${tableName} row-count mismatch: expected ${rows.length}, got ${inserted}`, dropped);
  }
}

function readLegacyJson(snapshot, source) {
  const bytes = fs.readFileSync(snapshot);
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new TypeError();
    return data;
  } catch {
    // JSON.parse diagnostics can quote credential-bearing input. Keep the
    // original file and refuse all schema/import stamps with a fixed message.
    throw Object.assign(new Error(`[DB] Invalid legacy JSON object: ${source}. Preserve and repair this file before retrying migration.`), { code: "DB_LEGACY_INVALID_JSON" });
  }
}

function isFreshDb(adapter, hasMeta) {
  // Some old SQLite installations have application tables but no metadata.
  // Their database remains authoritative over any retained legacy JSON.
  return (!hasMeta || !adapter.get("SELECT 1 AS found FROM _meta LIMIT 1")) &&
    !adapter.get("SELECT 1 AS found FROM main.sqlite_schema WHERE type='table' AND name <> '_meta' AND name NOT GLOB 'sqlite_*' LIMIT 1");
}

function readSchemaState(adapter) {
  const hasMeta = !!adapter.get("SELECT 1 AS found FROM main.sqlite_schema WHERE type='table' AND name='_meta'");
  const appVersion = hasMeta ? getMetaSync(adapter, "appVersion", null) : null;
  const schemaVersion = hasMeta ? (Number.parseInt(getMetaSync(adapter, "backupSchemaVersion", "0"), 10) || 0) : 0;
  const migrationVersion = hasMeta ? (Number.parseInt(getMetaSync(adapter, "schemaVersion", "0"), 10) || 0) : 0;
  if (schemaVersion > SCHEMA_VERSION || migrationVersion > latestVersion()) {
    throw Object.assign(new Error("[DB] This database schema requires a newer Kitsune Router release. To roll back, use the verified pre-upgrade backup."), { code: "DB_SCHEMA_TOO_NEW" });
  }
  return { hasMeta, appVersion, schemaVersion, migrationVersion };
}

function shouldRecordAppVersion(running, previous) {
  if (!previous) return true;
  const release = /^(\d+)\.(\d+)\.(\d+)(?:-([^+]+))?(?:\+.+)?$/;
  const runningParts = release.exec(running);
  const previousParts = release.exec(previous);
  if (!runningParts || !previousParts) return false;
  for (let index = 1; index <= 3; index++) {
    const difference = Number(runningParts[index]) - Number(previousParts[index]);
    if (difference) return difference > 0;
  }
  return !runningParts[4] && !!previousParts[4];
}

// ─── Versioned migrations runner (skip-version safe) ─────────────────────
function runVersionedMigrations(adapter) {
  // Bootstrap _meta first so we can read schemaVersion
  adapter.exec(buildCreateTableSql("_meta", TABLES._meta));

  const current = parseInt(getMetaSync(adapter, "schemaVersion", "0"), 10) || 0;
  const pending = MIGRATIONS.filter((m) => m.version > current);
  for (const m of pending) {
    adapter.transaction(() => {
      m.up(adapter);
      setMetaSync(adapter, "schemaVersion", m.version);
    });
  }
  return pending;
}

function incompatibleSchema(problem) {
  return Object.assign(new Error(`[DB] Incompatible SQLite schema: ${problem}. Preserve the original database for review.`), {
    code: "DB_SCHEMA_INCOMPATIBLE",
  });
}

// A current ledger alone cannot prove that every migration committed on an
// older release. Plan repairs before the backup and recheck under the write lock.
function planSchemaRepair(adapter) {
  const objects = new Map(adapter.all("SELECT name, type FROM main.sqlite_schema WHERE type IN ('table', 'index', 'view')")
    .map(({ name, type }) => [name.toLowerCase(), type]));
  const repairs = [];
  for (const [tableName, def] of Object.entries(TABLES)) {
    const type = objects.get(tableName.toLowerCase());
    if (type && type !== "table") throw incompatibleSchema(`${tableName} is not a table`);
    if (!type) {
      repairs.push(buildCreateTableSql(tableName, def));
    } else {
      const existing = adapter.all(`PRAGMA main.table_info(${tableName})`);
      const columns = new Set(existing.map(row => row.name.toLowerCase()));
      const primaryKey = def.primaryKey
        ? def.primaryKey.match(/\w+(?=[,)])/g).map(name => name.toLowerCase())
        : Object.keys(def.columns).filter(name => /\bPRIMARY KEY\b/i.test(def.columns[name])).map(name => name.toLowerCase());
      const actualKey = existing.filter(row => row.pk).sort((a, b) => a.pk - b.pk).map(row => row.name.toLowerCase());
      if (primaryKey.join(",") !== actualKey.join(",")) throw incompatibleSchema(`${tableName} has a different primary key`);
      for (const [name, definition] of Object.entries(def.columns)) {
        if (columns.has(name.toLowerCase())) continue;
        // An absent required value or unique identity cannot be inferred.
        if (/\bUNIQUE\b|\bNOT NULL\b/i.test(definition) && !/\bDEFAULT\b/i.test(definition)) {
          throw incompatibleSchema(`${tableName}.${name} is required but missing`);
        }
        repairs.push(`ALTER TABLE ${tableName} ADD COLUMN ${name} ${definition}`);
      }
    }
    for (const sql of def.indexes || []) {
      const name = /^CREATE (?:UNIQUE )?INDEX IF NOT EXISTS (\w+)/i.exec(sql)?.[1];
      if (!name) throw new Error("Invalid declarative SQLite index");
      if (!objects.has(name.toLowerCase())) repairs.push(sql);
    }
  }
  return repairs;
}

function legacyActive(value) {
  return value === false || value === 0 || value === "0" ? 0 : 1;
}

function assertLegacyKeyPolicy(adapter, legacyKeys) {
  const columns = new Set(adapter.all("PRAGMA main.table_info(apiKeys)").map(row => row.name.toLowerCase()));
  const storedPolicies = [];
  if (columns.has("accessrestricted")) storedPolicies.push("accessRestricted = 1");
  if (columns.has("tokenlimit")) storedPolicies.push("tokenLimit > 0");
  const storedRestrictedKey = storedPolicies.length && adapter.get(`SELECT 1 FROM apiKeys
    WHERE (${storedPolicies.join(" OR ")})${columns.has("isactive") ? " AND isActive = 1" : ""} LIMIT 1`);
  const legacyRestrictedKey = Array.isArray(legacyKeys) && legacyKeys.some(key =>
    legacyActive(key?.isActive) && (key?.access?.restricted === true ||
      key?.accessRestricted === true || key?.accessRestricted === 1 || Number(key?.tokenLimit) > 0));
  if (storedRestrictedKey || legacyRestrictedKey) {
    throw Object.assign(new Error("[DB] An active legacy API key has a model restriction or token limit unsupported by this release. Preserve the original database and retire that key in the old installation before upgrading."), {
      code: "DB_LEGACY_KEY_POLICY_UNSUPPORTED",
    });
  }
}

// ─── Legacy JSON import (one-time) ───────────────────────────────────────
function importLegacyMain(adapter, data) {
  if (!data || typeof data !== "object") return;

  if (data.settings) {
    adapter.run(`INSERT INTO settings(id, data) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`, [stringifyJson(data.settings)]);
  }

  importWithAssertion(adapter, "providerConnections", data.providerConnections || [], (c) => {
    const { id, provider, authType, name, email, priority, isActive, createdAt, updatedAt, ...rest } = c;
    adapter.run(
      `INSERT OR REPLACE INTO providerConnections(id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, provider, authType || "oauth", name || null, email || null, priority ?? null, legacyActive(isActive), stringifyJson(rest), createdAt || new Date().toISOString(), updatedAt || new Date().toISOString()]
    );
  }, (c) => ({ id: c.id ?? null, provider: c.provider ?? null, name: c.name ?? null }));

  importWithAssertion(adapter, "providerNodes", data.providerNodes || [], (n) => {
    const { id, type, name, createdAt, updatedAt, ...rest } = n;
    adapter.run(
      `INSERT OR REPLACE INTO providerNodes(id, type, name, data, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?)`,
      [id, type || null, name || null, stringifyJson(rest), createdAt || new Date().toISOString(), updatedAt || new Date().toISOString()]
    );
  }, (n) => ({ id: n.id ?? null, type: n.type ?? null, name: n.name ?? null }));

  importWithAssertion(adapter, "proxyPools", data.proxyPools || [], (p) => {
    const { id, isActive, testStatus, createdAt, updatedAt, ...rest } = p;
    adapter.run(
      `INSERT OR REPLACE INTO proxyPools(id, isActive, testStatus, data, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?)`,
      [id, legacyActive(isActive), testStatus || "unknown", stringifyJson(rest), createdAt || new Date().toISOString(), updatedAt || new Date().toISOString()]
    );
  }, (p) => ({ id: p.id ?? null }));

  importWithAssertion(adapter, "apiKeys", data.apiKeys || [], (k) => {
    adapter.run(
      `INSERT OR REPLACE INTO apiKeys(id, key, name, machineId, isActive, createdAt) VALUES(?, ?, ?, ?, ?, ?)`,
      [k.id, k.key, k.name || null, k.machineId || null, legacyActive(k.isActive), k.createdAt || new Date().toISOString()]
    );
  }, (k) => ({ id: k.id ?? null, name: k.name ?? null }));

  importWithAssertion(adapter, "combos", data.combos || [], (c) => {
    adapter.run(
      `INSERT OR REPLACE INTO combos(id, name, kind, models, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?)`,
      [c.id, c.name, c.kind || null, stringifyJson(c.models || []), c.createdAt || new Date().toISOString(), c.updatedAt || new Date().toISOString()]
    );
  }, (c) => ({ id: c.id ?? null, name: c.name ?? null }));

  for (const [alias, model] of Object.entries(data.modelAliases || {})) {
    adapter.run(`INSERT OR REPLACE INTO kv(scope, key, value) VALUES('modelAliases', ?, ?)`, [alias, stringifyJson(model)]);
  }
  for (const m of data.customModels || []) {
    const k = `${m.providerAlias}|${m.id}|${m.type || "llm"}`;
    adapter.run(`INSERT OR REPLACE INTO kv(scope, key, value) VALUES('customModels', ?, ?)`, [k, stringifyJson(m)]);
  }
  for (const [tool, mappings] of Object.entries(data.mitmAlias || {})) {
    adapter.run(`INSERT OR REPLACE INTO kv(scope, key, value) VALUES('mitmAlias', ?, ?)`, [tool, stringifyJson(mappings || {})]);
  }
  for (const [provider, models] of Object.entries(data.pricing || {})) {
    adapter.run(`INSERT OR REPLACE INTO kv(scope, key, value) VALUES('pricing', ?, ?)`, [provider, stringifyJson(models || {})]);
  }
}

function importLegacyUsage(adapter, data) {
  if (!data || typeof data !== "object") return;
  const resolve = usageKeyResolver(adapter);
  for (const e of data.history || []) {
    const key = resolve(e.apiKey);
    const t = e.tokens || {};
    const originalTimestamp = e.timestamp ?? "";
    const canonical = canonicalUsageTimestamp(originalTimestamp);
    const meta = e.meta && typeof e.meta === "object" && !Array.isArray(e.meta) ? { ...e.meta } : {};
    delete meta.apiKey;
    for (const key of ["inputCost", "cachedCost", "outputCost"]) if (Object.hasOwn(e, key)) meta[key] = e[key];
    if (Object.hasOwn(e, "quote") && !Object.hasOwn(meta, "quote")) meta.quote = e.quote;
    adapter.run(
      `INSERT INTO usageHistory(timestamp, sourceTimestamp, provider, model, connectionId, apiKey, apiKeyId, apiKeyDigest, endpoint, promptTokens, completionTokens, cost, status, tokens, meta) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        canonical ?? originalTimestamp,
        canonical !== null && canonical !== originalTimestamp ? originalTimestamp : null,
        e.provider || null, e.model || null, e.connectionId || null, key.apiKeyMasked, key.apiKeyId, key.apiKeyDigest, e.endpoint || null,
        t.prompt_tokens ?? t.input_tokens ?? 0,
        t.completion_tokens ?? t.output_tokens ?? 0,
        e.cost ?? null,
        e.status || "ok",
        stringifyJson(t),
        stringifyJson(meta),
      ]
    );
  }
  for (const [dateKey, day] of Object.entries(data.dailySummary || {})) {
    migrateUsageDay(day, resolve);
    adapter.run(`INSERT OR REPLACE INTO usageDaily(dateKey, data) VALUES(?, ?)`, [dateKey, stringifyJson(day)]);
  }
  if (typeof data.totalRequestsLifetime === "number") {
    setMetaSync(adapter, "totalRequestsLifetime", data.totalRequestsLifetime);
  }
}

function importLegacyDisabled(adapter, data) {
  if (!data || typeof data.disabled !== "object") return;
  for (const [provider, ids] of Object.entries(data.disabled)) {
    adapter.run(`INSERT OR REPLACE INTO kv(scope, key, value) VALUES('disabledModels', ?, ?)`, [provider, stringifyJson(ids || [])]);
  }
}

function importLegacyDetails(adapter, data) {
  if (!data || !Array.isArray(data.records)) return;
  for (const r of data.records) {
    adapter.run(
      `INSERT OR REPLACE INTO requestDetails(id, timestamp, provider, model, connectionId, status, data) VALUES(?, ?, ?, ?, ?, ?, ?)`,
      [r.id, r.timestamp || new Date().toISOString(), r.provider || null, r.model || null, r.connectionId || null, r.status || null, stringifyJson(r)]
    );
  }
}

// ─── Main entry ──────────────────────────────────────────────────────────
export async function runMigrationOnce(adapter) {
  if (_migratedAdapters.has(adapter)) return;

  // Fail closed before any schema mutation or backup pruning. Recovery is
  // deliberately manual so startup never replaces newer data with a backup.
  assertDatabaseIntegrity(adapter, DATA_FILE);

  const sourceVersion = adapter.get("PRAGMA main.data_version").data_version;
  const prepared = readSchemaState(adapter);
  const fresh = isFreshDb(adapter, prepared.hasMeta);
  const { schemaVersion: storedSchemaVer, migrationVersion: storedMigrationVer } = prepared;
  const schemaChanging = !fresh && (storedSchemaVer < SCHEMA_VERSION || storedMigrationVer < latestVersion() ||
    planSchemaRepair(adapter).length > 0);
  const appVersion = getAppVersion();
  let backupDir;
  let legacy;
  const t0 = Date.now();

  if (fresh && !fs.existsSync(MIGRATED_MARKER)) {
    const sources = Object.entries(LEGACY_FILES).filter(([, file]) => fs.lstatSync(file, { throwIfNoEntry: false }));
    if (sources.length) {
      legacy = {};
      backupDir = publishBackup("migrate-from-json", stage => sources.map(([key, file]) => {
        const snapshot = backupFile(file, stage);
        if (!snapshot) throw new Error("Legacy backup source changed during import");
        legacy[key] = readLegacyJson(snapshot, file);
        return snapshot;
      }));
    }
  }

  if (schemaChanging) {
    try {
      backupDir = publishBackup(`schema-${storedSchemaVer}-to-${SCHEMA_VERSION}`, stage => [backupDatabase(adapter, stage)]);
      console.log(`[DB][migrate] pre-schema backup ${storedSchemaVer} → ${SCHEMA_VERSION}: ${backupDir}`);
    } catch (cause) {
      if (cause.code === "DB_BACKUP_PERMISSIONS") throw cause;
      throw Object.assign(new Error(`[DB] Pre-schema backup failed: ${cause.message}. Repair the backup destination and retry startup.`, { cause }), { code: "DB_SCHEMA_BACKUP_FAILED" });
    }
  }

  const initialize = () => {
    // Recheck support while holding the write lock. A different version may
    // have upgraded the very same file since the preflight reads or snapshot.
    const locked = readSchemaState(adapter);
    const schemaChanged = locked.schemaVersion !== storedSchemaVer || locked.migrationVersion !== storedMigrationVer;
    const preparingMigration = fresh || schemaChanging;
    const repairs = planSchemaRepair(adapter);
    assertLegacyKeyPolicy(adapter, legacy?.main?.apiKeys);
    if (schemaChanged || (!preparingMigration && repairs.length > 0) ||
        (preparingMigration && adapter.get("PRAGMA main.data_version").data_version !== sourceVersion)) {
      const peerCompleted = preparingMigration && locked.appVersion === appVersion &&
        locked.schemaVersion === SCHEMA_VERSION && locked.migrationVersion === latestVersion() &&
        repairs.length === 0 && (!legacy || getMetaSync(adapter, "migratedAt", null));
      if (peerCompleted) return null;
      throw Object.assign(new Error("[DB] The database changed during migration preparation. Retry startup after other writers stop."), { code: "DB_MIGRATION_SOURCE_CHANGED" });
    }
    // Materialize known columns before any dependent index or versioned repair.
    for (const sql of repairs) adapter.exec(sql);
    const appliedMigrations = runVersionedMigrations(adapter);
    if (!appliedMigrations.includes(durableUsageMigration)) durableUsageMigration.up(adapter);
    setMetaSync(adapter, "backupSchemaVersion", SCHEMA_VERSION);
    if (legacy) {
      importLegacyMain(adapter, legacy.main);
      importLegacyUsage(adapter, legacy.usage);
      importLegacyDisabled(adapter, legacy.disabled);
      importLegacyDetails(adapter, legacy.details);
      setMetaSync(adapter, "migratedAt", new Date().toISOString());
    }
    preserveLegacyBrandSettings(adapter, {
      legacyInstallation: !!legacy || /^0\./.test(locked.appVersion ?? ""),
    });
    if (shouldRecordAppVersion(appVersion, locked.appVersion)) setMetaSync(adapter, "appVersion", appVersion);
    return appliedMigrations;
  };
  // Schema changes and their stamps commit together for both fresh and
  // established databases. Failed initialization can be retried after repair.
  const synchronous = (fresh || schemaChanging) ? adapter.get("PRAGMA main.synchronous").synchronous : null;
  const strengthenCommit = synchronous !== null && synchronous < 2;
  if (strengthenCommit) adapter.exec("PRAGMA main.synchronous = FULL");
  let appliedMigrations;
  try {
    appliedMigrations = adapter.transaction(initialize);
  } catch (error) {
    if (error instanceof MigrationAborted) console.error(`[DB][migrate] aborted: ${error.message} | legacy JSON kept | backup: ${backupDir}`);
    throw error;
  } finally {
    if (strengthenCommit) adapter.exec(`PRAGMA main.synchronous = ${synchronous}`);
  }

  if (appliedMigrations === null) {
    _migratedAdapters.add(adapter);
    return;
  }
  for (const migration of appliedMigrations) console.log(`[DB][migrate] applied #${migration.version} ${migration.name}`);
  if (legacy) {
    try { fs.writeFileSync(MIGRATED_MARKER, new Date().toISOString(), { flag: "wx", mode: 0o600 }); } catch {}
    console.log(`[DB][migrate] JSON → SQLite in ${Date.now() - t0}ms | legacy JSON kept at DATA_DIR | backup: ${backupDir}`);
  }
  pruneOldBackups();
  _migratedAdapters.add(adapter);
}
