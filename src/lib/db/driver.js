import { assertNoDataDirRelocation, ensureBackupDirs, ensurePrivateDbFile, DATA_FILE } from "./paths.js";
import { asDatabaseCorruptionError } from "./integrity.js";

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
  if (code.startsWith("SQLITE_") || code === "ERR_SQLITE_ERROR") throw error;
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

// Pure-Bun runtime: bun:sqlite is the only supported driver. There is no
// fallback engine; a missing/unusable built-in driver is a hard startup
// failure rather than a silent switch to a different SQLite implementation.
async function initAdapter() {
  assertNoDataDirRelocation();
  ensureBackupDirs();
  if (!process.versions.bun) {
    throw new Error("[DB] Kitsune Router requires the Bun runtime (>=1.4.4): bun:sqlite is the only supported SQLite driver");
  }
  const adapter = await openBunSqlite();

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
