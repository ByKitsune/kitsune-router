// Bun runtime adapter backed by the built-in SQLite driver.
// Loaded only when process.versions.bun is present.
import { PRAGMA_SQL } from "../schema.js";
import { registerAdapterShutdown } from "../helpers/adapterLifecycle.js";
import { createStatementCache } from "../helpers/statementCache.js";

const CHECKPOINT_INTERVAL_MS = 60 * 1000;

export async function createBunSqliteAdapter(filePath) {
  // Dynamic import — only resolves under Bun runtime
  const { Database } = await import("bun:sqlite");
  const db = new Database(filePath, { create: true });
  try {
    db.exec(PRAGMA_SQL);
  } catch (error) {
    try { db.close(); } catch {}
    throw error;
  }

  const stmtCache = createStatementCache(db);
  function prepare(sql, params) {
    const statement = stmtCache.prepare(sql);
    // Bun treats an omitted set of positional bindings as NULLs. Keep the
    // native adapter contract so a malformed write fails before executing.
    if (params.length === 0 && statement.paramsCount > 0) throw new RangeError("Too few parameter values were provided");
    return statement;
  }

  function checkpoint() {
    // PASSIVE checkpoints available frames without waiting for an active reader
    // or writer on the gateway thread. SQLite can reuse the space on later writes.
    try { db.exec("PRAGMA wal_checkpoint(PASSIVE)"); } catch {}
  }
  const checkpointTimer = setInterval(checkpoint, CHECKPOINT_INTERVAL_MS);
  if (typeof checkpointTimer.unref === "function") checkpointTimer.unref();

  function gracefulClose() {
    clearInterval(checkpointTimer);
    try { stmtCache.clear(); } catch {}
    try { db.close(); } catch {}
  }
  const releaseShutdown = registerAdapterShutdown(gracefulClose);

  return {
    driver: "bun:sqlite",
    run(sql, params = []) {
      const r = prepare(sql, params).run(...params);
      return { changes: Number(r.changes ?? 0), lastInsertRowid: Number(r.lastInsertRowid ?? 0) };
    },
    get(sql, params = []) {
      return prepare(sql, params).get(...params) ?? undefined;
    },
    all(sql, params = []) {
      return prepare(sql, params).all(...params);
    },
    exec(sql) { return db.exec(sql); },
    transaction(fn) {
      return db.transaction(() => {
        const result = fn();
        if (result && typeof result.then === "function") {
          throw new TypeError("Transaction function cannot return a promise");
        }
        return result;
      }).immediate();
    },
    checkpoint,
    close() {
      releaseShutdown();
      gracefulClose();
    },
    raw: db,
  };
}
