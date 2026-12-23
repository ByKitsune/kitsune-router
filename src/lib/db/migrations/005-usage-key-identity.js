import { addNullableCost, mergeCostCoverage } from "../../../shared/utils/cost.js";
import { resolveUsageKey, usageKeyBucket } from "../helpers/usageKey.js";

function invalidRecord() {
  // JSON syntax diagnostics may quote the credential. Abort the upgrade and
  // leave the original records and the ledger intact for recovery.
  throw Object.assign(new Error("[DB] Invalid usage record during API key migration. Preserve the database and repair the record before retrying."), { code: "DB_USAGE_KEY_MIGRATION_FAILED" });
}

function parseRecord(value) {
  let record;
  try { record = JSON.parse(value); } catch { invalidRecord(); }
  if (!record || typeof record !== "object" || Array.isArray(record)) invalidRecord();
  return record;
}

// Bound credential retention to this upgrade or JSON import, never a shared
// cache. Repeated keys across history, summaries and receipts reuse one seek.
export function usageKeyResolver(db) {
  const keys = new Map();
  return key => {
    let fields = keys.get(key);
    if (!fields) {
      fields = resolveUsageKey(db, key);
      if (keys.size >= 512) keys.clear();
      keys.set(key, fields);
    }
    return fields;
  };
}

function mergeBuckets(target, source) {
  if (!target.costCoverage) mergeCostCoverage(target, target);
  mergeCostCoverage(target, source);
  for (const field of ["requests", "promptTokens", "completionTokens", "cachedTokens"]) {
    if (source[field] != null) target[field] = (target[field] ?? 0) + source[field];
  }
  for (const field of ["cost", "inputCost", "cachedCost", "outputCost"]) {
    if (source[field] !== undefined) target[field] = addNullableCost(target[field], source[field]);
  }
}

// Keep rollup-only days: retained history can be shorter than usageDaily.
// Some older exports put the credential only in the composite property name.
export function migrateUsageDay(day, resolve) {
  if (!day || typeof day !== "object" || Array.isArray(day)) invalidRecord();
  let changed = false;
  if (day.apiKey != null) { delete day.apiKey; changed = true; }
  for (const axis of ["byProvider", "byModel", "byAccount", "byEndpoint"]) {
    for (const group of Object.values(day[axis] || {})) {
      if (group?.apiKey != null) { delete group.apiKey; changed = true; }
    }
  }
  if (!day.byApiKey) return changed;
  if (typeof day.byApiKey !== "object" || Array.isArray(day.byApiKey)) invalidRecord();
  const groups = Object.create(null);
  for (const [stored, group] of Object.entries(day.byApiKey)) {
    if (!group || typeof group !== "object" || Array.isArray(group)) invalidRecord();
    const local = group.apiKey == null && (stored === "local-no-key" || stored.startsWith("local-no-key|"));
    if (!local && (group.apiKey != null || (!group.apiKeyId && !group.apiKeyDigest))) {
      const suffix = `|${group.rawModel}|${group.provider || "unknown"}`;
      const key = group.apiKey || (stored.endsWith(suffix) ? stored.slice(0, -suffix.length) : stored.split("|", 1)[0]);
      Object.assign(group, resolve(key));
      delete group.apiKey;
      changed = true;
    }
    const bucket = local ? stored : usageKeyBucket(group, group.rawModel, group.provider);
    if (groups[bucket]) mergeBuckets(groups[bucket], group);
    else groups[bucket] = group;
    if (bucket !== stored) changed = true;
  }
  if (changed) day.byApiKey = groups;
  return changed;
}

// Finish each SELECT before changing the same table. Page by rowid, not
// OFFSET: rows stop matching as soon as their identity has been converted.
function migrateRows(db, query, pageSize, visit) {
  let after = null;
  for (;;) {
    const rows = db.all(`${query}${after == null ? "" : " AND rowid > ?"} ORDER BY rowid LIMIT ?`,
      after == null ? [pageSize] : [after, pageSize]);
    for (const row of rows) visit(row);
    if (rows.length < pageSize) return;
    after = rows.at(-1).cursor;
  }
}

function update(db, sql, values) {
  if (db.run(sql, values).changes !== 1) invalidRecord();
}

export default {
  version: 5,
  name: "usage-key-identity",
  up(db) {
    // The declarative schema has already installed the ID/time index.
    db.exec("DROP INDEX IF EXISTS idx_uh_key_ts");
    const resolve = usageKeyResolver(db);
    migrateRows(db, `SELECT id AS cursor, apiKey FROM usageHistory
      WHERE apiKey IS NOT NULL AND apiKeyId IS NULL AND apiKeyDigest IS NULL`, 500, row => {
      const key = resolve(row.apiKey);
      update(db, "UPDATE usageHistory SET apiKey = ?, apiKeyId = ?, apiKeyDigest = ? WHERE id = ?",
        [key.apiKeyMasked, key.apiKeyId, key.apiKeyDigest, row.cursor]);
    });
    // Legacy JSON import used to copy arbitrary top-level metadata. Do not
    // reserialize native counters or frozen quotes that need no redaction.
    db.exec(`UPDATE usageHistory SET meta = json_remove(meta, '$.apiKey')
      WHERE instr(meta, '"apiKey"') AND CASE WHEN json_valid(meta) THEN json_type(meta, '$.apiKey') IS NOT NULL END`);
    migrateRows(db, "SELECT rowid AS cursor, data FROM usageDaily WHERE 1", 1, row => {
      const day = parseRecord(row.data);
      if (migrateUsageDay(day, resolve)) update(db, "UPDATE usageDaily SET data = ? WHERE rowid = ?", [JSON.stringify(day), row.cursor]);
    });
    let resized = false;
    migrateRows(db, "SELECT rowid AS cursor, payload FROM usageOutbox WHERE 1", 16, row => {
      const event = parseRecord(row.payload);
      if (event.apiKey == null) return;
      Object.assign(event, resolve(event.apiKey));
      delete event.apiKey;
      const payload = JSON.stringify(event);
      update(db, "UPDATE usageOutbox SET payload = ?, bytes = ? WHERE rowid = ?", [payload, Buffer.byteLength(payload), row.cursor]);
      resized = true;
    });
    // The regular counters are maintained by INSERT/DELETE triggers only.
    if (resized) db.exec("UPDATE _meta SET value = (SELECT COALESCE(SUM(bytes), 0) FROM usageOutbox) WHERE key = 'usageOutboxBytes'");
  },
};
