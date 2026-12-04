// Built-in node:sqlite adapter — available in Node >= 22.5.0.
// No native build, no npm install. API mirrors betterSqliteAdapter.
import { PRAGMA_SQL } from "../schema.js";
import { registerAdapterShutdown } from "../helpers/adapterLifecycle.js";
import { createStatementCache } from "../helpers/statementCache.js";
import { openManagedNativeDatabase } from "../helpers/engineOwnership.js";

const CHECKPOINT_INTERVAL_MS = 60 * 1000;

export async function createNodeSqliteAdapter(filePath, { prepareFile } = {}) {
  // Dynamic import — fails on Node < 22.5 → driver.js falls back to sql.js
  const sqlite = await import("node:sqlite");
  const Database = sqlite.DatabaseSync;
  const { db, close: closeDatabase } = openManagedNativeDatabase(filePath, {
    prepareFile, open: () => new Database(filePath), initialize: database => database.exec(PRAGMA_SQL),
  });

  const stmtCache = createStatementCache(db);
  let transactionDepth = 0;
  function prepare(sql) {
    return stmtCache.prepare(sql);
  }

  function checkpoint() {
    try { db.exec("PRAGMA wal_checkpoint(PASSIVE)"); } catch {}
  }
  const checkpointTimer = setInterval(checkpoint, CHECKPOINT_INTERVAL_MS);
  if (typeof checkpointTimer.unref === "function") checkpointTimer.unref();

  function gracefulClose() {
    clearInterval(checkpointTimer);
    try { stmtCache.clear(); } catch {}
    closeDatabase();
  }
  const releaseShutdown = registerAdapterShutdown(gracefulClose);

  function runTransaction(fn, begin) {
    const nested = transactionDepth > 0;
    const sp = `sp_${Math.random().toString(36).slice(2)}`;
    db.exec(nested ? `SAVEPOINT ${sp}` : begin);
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
  }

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
    transaction(fn) { return runTransaction(fn, "BEGIN IMMEDIATE"); },
    readTransaction(fn) { return runTransaction(fn, "BEGIN DEFERRED"); },
    checkpoint,
    close() {
      gracefulClose();
      releaseShutdown();
    },
    raw: db,
  };
}
