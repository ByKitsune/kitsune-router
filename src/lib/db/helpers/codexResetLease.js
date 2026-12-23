import { createHash, randomUUID } from "node:crypto";
import { setMetaSync } from "./metaStore.js";

// _meta is local to this installation and survives configuration imports. Keep
// connection and workspace keys separate so aliases cannot claim the same reset.
const prefix = "codexResetLease:v1:";
const key = (scope, id) => prefix + scope + ":" + createHash("sha256").update(id).digest("hex");

export function acquireCodexResetLease(db, connection, accountId, expiresAt) {
  const row = key("connection", connection.id);
  const account = accountId ? key("account", accountId) : key("token", connection.accessToken);
  // The leading integer lets SQLite check expiry without parsing unrelated metadata.
  const owner = `${expiresAt}:${randomUUID()}`;
  const acquired = db.transaction(() => {
    const now = Date.now();
    if (now >= expiresAt || db.get(`SELECT 1 FROM _meta WHERE key IN (?, ?)
      AND NOT (CAST(value AS INTEGER) BETWEEN 1 AND ?) LIMIT 1`, [row, account, now])) return false;

    // Bound both the keys examined and the deletes. A stale target not in this
    // sweep is replaced directly below, under the same BEGIN IMMEDIATE lock.
    db.run(`DELETE FROM _meta WHERE key IN (SELECT key FROM _meta WHERE key GLOB ? LIMIT 16)
      AND CAST(value AS INTEGER) BETWEEN 1 AND ?`, [prefix + "*", now]);
    setMetaSync(db, row, owner);
    setMetaSync(db, account, owner);
    return true;
  });
  if (!acquired) return null;

  return {
    isCurrent() {
      return db.get("SELECT COUNT(*) AS owned FROM _meta WHERE key IN (?, ?) AND value = ?",
        [row, account, owner]).owned === 2 && Date.now() < expiresAt;
    },
    release() {
      // A delayed completion must never erase a successor's lease.
      db.run("DELETE FROM _meta WHERE key IN (?, ?) AND value = ?", [row, account, owner]);
    },
  };
}
