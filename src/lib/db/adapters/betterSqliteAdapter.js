import { loadBetterSqlite } from "../helpers/optionalNativeSqlite.js";
import { PRAGMA_SQL } from "../schema.js";
import { registerAdapterShutdown } from "../helpers/adapterLifecycle.js";
import { createStatementCache } from "../helpers/statementCache.js";
import { openManagedNativeDatabase } from "../helpers/engineOwnership.js";

// Periodically copy available WAL pages without waiting on readers.
const CHECKPOINT_INTERVAL_MS = 60 * 1000;

export function createBetterSqliteAdapter(filePath, { prepareFile } = {}) {
  const Database = loadBetterSqlite();
  const { db, close: closeDatabase } = openManagedNativeDatabase(filePath, {
    prepareFile, open: () => new Database(filePath), initialize: database => database.exec(PRAGMA_SQL),
  });
  // Schema is created/synced by migrate.js after adapter init

  const stmtCache = createStatementCache(db);

  function prepare(sql) {
    return stmtCache.prepare(sql);
  }

  function checkpoint() {
    try { db.pragma("wal_checkpoint(PASSIVE)"); } catch {}
  }
  const checkpointTimer = setInterval(checkpoint, CHECKPOINT_INTERVAL_MS);
  if (typeof checkpointTimer.unref === "function") checkpointTimer.unref();

  function gracefulClose() {
    clearInterval(checkpointTimer);
    try { stmtCache.clear(); } catch {}
    closeDatabase();
  }

  const releaseShutdown = registerAdapterShutdown(gracefulClose);

  return {
    driver: "better-sqlite3",
    run(sql, params = []) { return prepare(sql).run(...params); },
    get(sql, params = []) { return prepare(sql).get(...params); },
    all(sql, params = []) { return prepare(sql).all(...params); },
    exec(sql) { return db.exec(sql); },
    transaction(fn) { return db.transaction(fn).immediate(); },
    readTransaction(fn) { return db.transaction(fn).deferred(); },
    checkpoint,
    close() {
      gracefulClose();
      releaseShutdown();
    },
    raw: db,
  };
}
