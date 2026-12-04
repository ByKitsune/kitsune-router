// Bun runtime adapter backed by the built-in SQLite driver.
// Loaded only when process.versions.bun is present.
import { setTimeout as delay } from "node:timers/promises";
import { PRAGMA_SQL } from "../schema.js";
import { registerAdapterShutdown } from "../helpers/adapterLifecycle.js";
import { createStatementCache } from "../helpers/statementCache.js";
import { openManagedNativeDatabase } from "../helpers/engineOwnership.js";

const CHECKPOINT_INTERVAL_MS = 60 * 1000;
const WAL_STARTUP_RETRY_MS = 1000;

async function configureDatabase(database, filePath) {
  const deadline = performance.now() + WAL_STARTUP_RETRY_MS;
  let backoff = 10;
  for (;;) {
    try {
      database.exec(PRAGMA_SQL);
      if (filePath !== ":memory:" && database.query("PRAGMA journal_mode").get()?.journal_mode !== "wal") {
        throw Object.assign(new Error("SQLite database did not enter WAL mode"), { code: "SQLITE_WAL_REQUIRED" });
      }
      return;
    } catch (error) {
      const remaining = deadline - performance.now();
      if (error.code !== "SQLITE_BUSY" || remaining <= 0) throw error;
      // Simultaneous Bun opens can race the first WAL transition. Retry only
      // the idempotent startup settings while retaining this handle's owner.
      await delay(Math.min(backoff, remaining));
      if (performance.now() >= deadline) throw error;
      backoff = Math.min(backoff * 2, 100);
    }
  }
}

export async function createBunSqliteAdapter(filePath, { prepareFile } = {}) {
  // Dynamic import — only resolves under Bun runtime
  const { Database } = await import("bun:sqlite");
  const { db, close: closeDatabase } = openManagedNativeDatabase(filePath, {
    prepareFile,
    open: () => new Database(filePath, { create: true }),
    closeDatabase: database => database.close(true),
  });
  try { await configureDatabase(db, filePath); }
  catch (error) { closeDatabase(); throw error; }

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
    closeDatabase();
  }
  const releaseShutdown = registerAdapterShutdown(gracefulClose);

  // The modes and nested savepoints are per connection. Bun accepts the
  // repository callback as an argument to the same prepared wrapper.
  const executeTransaction = db.transaction(fn => {
    const result = fn();
    if (result && typeof result.then === "function") {
      throw new TypeError("Transaction function cannot return a promise");
    }
    return result;
  });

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
    transaction(fn) { return executeTransaction.immediate(fn); },
    readTransaction(fn) { return executeTransaction.deferred(fn); },
    checkpoint,
    close() {
      gracefulClose();
      releaseShutdown();
    },
    raw: db,
  };
}
