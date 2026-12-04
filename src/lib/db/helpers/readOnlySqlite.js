import { loadBetterSqlite } from "./optionalNativeSqlite.js";

// Client databases already belong to another application. Open them read-only
// without applying the gateway's pragmas, ownership markers or migrations.
export async function openReadOnlySqlite(filePath) {
  if (process.versions.bun) {
    const { Database } = await import("bun:sqlite");
    return new Database(filePath, { readonly: true, create: false });
  }
  try {
    const Database = loadBetterSqlite();
    return new Database(filePath, { readonly: true, fileMustExist: true });
  } catch {
    const { DatabaseSync } = await import("node:sqlite");
    return new DatabaseSync(filePath, { readOnly: true });
  }
}
