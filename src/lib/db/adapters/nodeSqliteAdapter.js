// Built-in node:sqlite adapter — available in Node >= 22.5.0.
// No native build, no npm install. API mirrors betterSqliteAdapter.
import { PRAGMA_SQL } from "../schema.js";
import { registerAdapterShutdown } from "../helpers/adapterLifecycle.js";
import { createStatementCache } from "../helpers/statementCache.js";

const CHECKPOINT_INTERVAL_MS = 60 * 1000;

export async function createNodeSqliteAdapter(filePath) {
  // Dynamic import — fails on Node < 22.5 → driver.js falls back to sql.js
  const sqlite = await import("node:sqlite");
  const Database = sqlite.DatabaseSync;
  const db = new Database(filePath);

  try {
    db.exec(PRAGMA_SQL);
  } catch (error) {
    try { db.close(); } catch {}
    throw error;
  }

  const stmtCache = createStatementCache(db);
  let transactionDepth = 0;
  function prepare(sql) {
    return stmtCache.prepare(sql);
  }

  // Periodic WAL checkpoint to keep -wal/-shm small
  const checkpointTimer = setInterval(() => {
    try { db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch {}
  }, CHECKPOINT_INTERVAL_MS);
  if (typeof checkpointTimer.unref === "function") checkpointTimer.unref();

  function gracefulClose() {
    try { db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch {}
    try { stmtCache.clear(); } catch {}
    try { db.close(); } catch {}
  }
  const releaseShutdown = registerAdapterShutdown(() => { clearInterval(checkpointTimer); gracefulClose(); });

  return {
    driver: "node:sqlite",
    run(sql, params = []) {
      const r = prepare(sql).run(...params);
      return { changes: Number(r.changes ?? 0), lastInsertRowid: Number(r.lastInsertRowid ?? 0) };
    },
    get(sql, params = []) {
      return prepare(sql).get(...params);
    },
    all(sql, params = []) {
      return prepare(sql).all(...params);
    },
    exec(sql) { return db.exec(sql); },
    transaction(fn) {
      const nested = transactionDepth > 0;
      const sp = `sp_${Math.random().toString(36).slice(2)}`;
      db.exec(nested ? `SAVEPOINT ${sp}` : "BEGIN IMMEDIATE");
      transactionDepth++;
      try {
        const result = fn();
        if (result && typeof result.then === "function") {
          throw new TypeError("Transaction function cannot return a promise");
        }
        db.exec(nested ? `RELEASE ${sp}` : "COMMIT");
        return result;
      } catch (error) {
        try { if (nested) { db.exec(`ROLLBACK TO ${sp}`); db.exec(`RELEASE ${sp}`); } else db.exec("ROLLBACK"); } catch {}
        throw error;
      } finally { transactionDepth--; }
    },
    checkpoint() { try { db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch {} },
    close() {
      releaseShutdown();
      clearInterval(checkpointTimer);
      gracefulClose();
    },
    raw: db,
  };
}
