import { assertNoDataDirRelocation, ensureBackupDirs, ensurePrivateDbFile, DATA_FILE } from "./paths.js";
import { asDatabaseCorruptionError } from "./integrity.js";
import { assertNoSqlJsOwner } from "./helpers/engineOwnership.js";

// Use global to survive Next.js dev hot-reload (module state resets on reload)
if (!global._dbAdapter) global._dbAdapter = { instance: null, initPromise: null, logged: false };
const state = global._dbAdapter;

function stopOnCorruption(error) {
  const corruption = asDatabaseCorruptionError(error, DATA_FILE);
  if (corruption) throw corruption;
}

function stopOnNativeOpenError(error) {
  stopOnCorruption(error);
  // The driver loaded, but SQLite could not open or configure this database.
  // Switching engines cannot resolve problems like lock contention or disk I/O.
  const code = String(error?.code ?? "");
  if (code.startsWith("SQLITE_") || code === "ERR_SQLITE_ERROR" || code === "SQLJS_EXCLUSIVE_OWNER") throw error;
}

const sqliteFileOptions = {
  prepareFile() {
    // Both adapters invoke this with their engine reservation already held.
    // If relocation reserved the source first, do not open the main image.
    assertNoDataDirRelocation();
    try { ensurePrivateDbFile(); }
    catch (cause) {
      throw Object.assign(new Error(cause.message, { cause }), { code: "SQLITE_FILE_PREPARATION_FAILED" });
    }
  },
};

async function openBunSqlite() {
  try {
    const { createBunSqliteAdapter } = await import("./adapters/bunSqliteAdapter.js");
    return await createBunSqliteAdapter(DATA_FILE, sqliteFileOptions);
  } catch (e) {
    stopOnNativeOpenError(e);
    throw Object.assign(new Error("Built-in bun:sqlite is required when the gateway runs on Bun", { cause: e }), {
      code: "BUN_SQLITE_UNAVAILABLE",
    });
  }
}

async function tryBetterSqlite() {
  try {
    const { createBetterSqliteAdapter } = await import("./adapters/betterSqliteAdapter.js");
    return createBetterSqliteAdapter(DATA_FILE, sqliteFileOptions);
  } catch (e) {
    stopOnNativeOpenError(e);
    console.warn(`[DB] better-sqlite3 unavailable: ${e.message}`);
    return null;
  }
}

async function tryNodeSqlite() {
  // Built-in since Node 22.5.0.
  const [maj, min] = process.versions.node.split(".").map(Number);
  if (maj < 22 || (maj === 22 && min < 5)) return null;
  try {
    const { createNodeSqliteAdapter } = await import("./adapters/nodeSqliteAdapter.js");
    return await createNodeSqliteAdapter(DATA_FILE, sqliteFileOptions);
  } catch (e) {
    stopOnNativeOpenError(e);
    console.warn(`[DB] node:sqlite unavailable: ${e.message}`);
    return null;
  }
}

async function trySqlJs() {
  try {
    if (process.env.KITSUNE_ROUTER_SQLJS_SINGLE_PROCESS !== "true") {
      throw Object.assign(new Error("sql.js requires KITSUNE_ROUTER_SQLJS_SINGLE_PROCESS=true and exclusive single-process DATA_DIR ownership; use a native SQLite driver for workers"), { code: "SQLJS_SINGLE_PROCESS_REQUIRED" });
    }
    const { createSqlJsAdapter } = await import("./adapters/sqljsAdapter.js");
    return await createSqlJsAdapter(DATA_FILE, sqliteFileOptions);
  } catch (e) {
    if (["SQLJS_SINGLE_PROCESS_REQUIRED", "SQLJS_NATIVE_OWNER", "SQLJS_WAL_RECOVERY_REQUIRED"].includes(e.code)) throw e;
    stopOnNativeOpenError(e);
    console.warn(`[DB] sql.js unavailable: ${e.message}`);
    return null;
  }
}

async function initAdapter() {
  assertNoDataDirRelocation();
  ensureBackupDirs();
  assertNoSqlJsOwner(DATA_FILE);
  const adapter = process.versions.bun
    ? await openBunSqlite()
    : await tryBetterSqlite() ?? await tryNodeSqlite() ?? await trySqlJs();
  if (!adapter) throw new Error("[DB] No SQLite driver available on Node");

  if (!state.logged) {
    console.log(`[DB] Driver: ${adapter.driver} | file: ${DATA_FILE}`);
    state.logged = true;
  }

  try {
    const { runMigrationOnce } = await import("./migrate.js");
    await runMigrationOnce(adapter);
    const { migrateLegacyCatalogPricing } = await import("./helpers/catalogPricingImport.js");
    try { migrateLegacyCatalogPricing(adapter); }
    catch { console.warn("[modelCatalog] Legacy pricing import could not complete. Original observations were retained for a later startup."); }
    const { initializeUsagePersistence } = await import("./repos/usageRepo.js");
    initializeUsagePersistence(adapter);
    return adapter;
  } catch (error) {
    adapter.close();
    throw error;
  }
}

export async function getAdapter() {
  // A close may yield while draining a driver's durable writes. Do not hand
  // that same, already-closing handle to a new request or open a second writer.
  if (state.closePromise) await state.closePromise;
  if (state.instance) return state.instance;
  if (!state.initPromise) {
    const pending = initAdapter().then((a) => { state.instance = a; return a; }).catch(error => {
      // Retain single-flight while initializing, but allow an operator to repair
      // a failed migration/permission prerequisite and retry in this process.
      if (state.initPromise === pending) state.initPromise = null;
      throw error;
    });
    state.initPromise = pending;
  }
  return state.initPromise;
}

export { configureDbLifecycle } from "./helpers/adapterLifecycle.js";

export async function closeDb() {
  if (state.closePromise) return state.closePromise;
  const closing = (async () => {
    const adapter = state.instance || (state.initPromise ? await state.initPromise : null);
    if (!adapter) return;
    adapter.checkpoint?.();
    adapter.flushDurable?.();
    await adapter.close();
    state.instance = null;
    state.initPromise = null;
  })();
  state.closePromise = closing;
  try { await closing; }
  finally { if (state.closePromise === closing) state.closePromise = null; }
}

export function getAdapterSync() {
  if (!state.instance) throw new Error("[DB] adapter not initialized — await getAdapter() first");
  return state.instance;
}
