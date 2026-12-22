import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { bumpScopeRevisions, invalidateCommittedScopes } from "../helpers/cacheRevisions.js";
import { createDisabledModelMatcher, disabledModelProviderKeys } from "../../../shared/utils/disabledModels.js";

const SCOPE = "disabledModels";

export async function getDisabledModels() {
  const db = await getAdapter();
  const rows = db.all(`SELECT key, value FROM kv WHERE scope = ?`, [SCOPE]);
  return Object.fromEntries(rows.map(row => [row.key, parseJson(row.value, [])]));
}

export async function getDisabledByProvider(providerAlias, additionalKeys = []) {
  const db = await getAdapter();
  if (additionalKeys.length) {
    const keys = [providerAlias, ...additionalKeys];
    const placeholders = keys.map(() => "?").join(", ");
    const rows = db.all(`SELECT value FROM kv WHERE scope = ? AND key IN (${placeholders})`, [SCOPE, ...keys]);
    return rows.flatMap(row => parseJson(row.value, []) || []);
  }
  const row = db.get(`SELECT value FROM kv WHERE scope = ? AND key = ?`, [SCOPE, providerAlias]);
  return row ? (parseJson(row.value, []) || []) : [];
}

// Atomic read-merge-write inside a transaction (no JS yield mid-transaction).
export async function disableModels(providerAlias, ids) {
  if (!providerAlias || !Array.isArray(ids)) return;
  const db = await getAdapter();
  db.transaction(() => {
    const row = db.get(`SELECT value FROM kv WHERE scope = ? AND key = ?`, [SCOPE, providerAlias]);
    const current = row ? (parseJson(row.value, []) || []) : [];
    const merged = [...new Set([...current, ...ids])];
    db.run(
      `INSERT INTO kv(scope, key, value) VALUES(?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
      [SCOPE, providerAlias, stringifyJson(merged)]
    );
    bumpScopeRevisions(db, [SCOPE]);
  });
  invalidateCommittedScopes(db, [SCOPE]);
}

export async function enableModels(providerAlias, ids, additionalKeys = []) {
  if (!providerAlias) return;
  const db = await getAdapter();
  const keys = disabledModelProviderKeys(providerAlias, ...additionalKeys);
  // Removing the wildcard restores the previous per-model restrictions.
  // An empty id list is still the explicit enable-all operation.
  const remove = Array.isArray(ids) && ids.length ? createDisabledModelMatcher(providerAlias, ids, { wildcard: false }) : null;
  db.transaction(() => {
    for (const key of keys) {
      const row = db.get(`SELECT value FROM kv WHERE scope = ? AND key = ?`, [SCOPE, key]);
      if (!row) continue;
      const current = parseJson(row.value, []) || [];
      const next = remove ? current.filter(id => !remove(id)) : [];
      if (next.length === 0) {
        db.run(`DELETE FROM kv WHERE scope = ? AND key = ?`, [SCOPE, key]);
      } else if (next.length !== current.length) {
        db.run(
          `UPDATE kv SET value = ? WHERE scope = ? AND key = ?`,
          [stringifyJson(next), SCOPE, key]
        );
      }
    }
    bumpScopeRevisions(db, [SCOPE]);
  });
  invalidateCommittedScopes(db, [SCOPE]);
}
