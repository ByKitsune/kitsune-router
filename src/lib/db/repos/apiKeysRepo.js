import { v4 as uuidv4 } from "uuid";
import { getAdapter, getAdapterSync } from "../driver.js";
import { getScopedCache } from "../helpers/scopedCache.js";
import { bumpScopeRevisions } from "../helpers/cacheRevisions.js";

function rowToKey(row) {
  if (!row) return null;
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    machineId: row.machineId,
    isActive: row.isActive === 1 || row.isActive === true,
    createdAt: row.createdAt,
  };
}

function keyCache(db) {
  return getScopedCache(db, "apiKeys", { maxEntries: 512, maxBytes: 256 * 1024, ttlMs: 30_000 });
}

export function invalidateApiKeyCache() {
  try { keyCache(getAdapterSync()).invalidate(); } catch {}
}

export async function getApiKeys() {
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM apiKeys ORDER BY createdAt ASC`);
  return rows.map(rowToKey);
}

export async function getApiKeyById(id) {
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]);
  return rowToKey(row);
}

export async function createApiKey(name, machineId, { onlyIfEmpty = false } = {}) {
  if (!machineId) throw new Error("machineId is required");
  const db = await getAdapter();
  const { generateApiKeyWithMachine } = await import("@/shared/utils/apiKey");
  const created = db.transaction(() => {
    // Several first-run tabs or workers may all have read an empty list.
    // A paused key also counts: never grant a replacement behind its owner's back.
    if (onlyIfEmpty && db.get("SELECT 1 FROM apiKeys LIMIT 1")) return null;
    const { key } = generateApiKeyWithMachine(machineId);
    const id = uuidv4();
    const createdAt = new Date().toISOString();
    db.run(`INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt) VALUES(?, ?, ?, ?, 1, ?)`,
      [id, key, name, machineId, createdAt]);
    bumpScopeRevisions(db, ["apiKeys"]);
    return { id, name, key, machineId, isActive: true, createdAt };
  });
  if (created) invalidateApiKeyCache();
  return created;
}

export async function updateApiKey(id, data) {
  const db = await getAdapter();
  let result = null;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]);
    if (!row) return;
    const merged = { ...rowToKey(row), ...data, id };
    db.run(`UPDATE apiKeys SET key = ?, name = ?, machineId = ?, isActive = ? WHERE id = ?`,
      [merged.key, merged.name, merged.machineId, merged.isActive ? 1 : 0, id]);
    bumpScopeRevisions(db, ["apiKeys"]);
    result = merged;
  });
  if (result) invalidateApiKeyCache();
  return result;
}

export async function deleteApiKey(id) {
  const db = await getAdapter();
  let removed = false;
  db.transaction(() => {
    removed = (db.run(`DELETE FROM apiKeys WHERE id = ?`, [id])?.changes ?? 0) > 0;
    if (removed) bumpScopeRevisions(db, ["apiKeys"]);
  });
  if (removed) invalidateApiKeyCache();
  return removed;
}

export async function validateApiKey(key) {
  if (typeof key !== "string" || !key || key.length > 4096) return false;
  const db = await getAdapter();
  return keyCache(db).get(["apiKeys", "validate-active", key], ["apiKeys"], () => {
    const row = db.get(`SELECT isActive FROM apiKeys WHERE key = ?`, [key]);
    return !!(row && (row.isActive === 1 || row.isActive === true));
  }, { retain: value => value === true });
}
