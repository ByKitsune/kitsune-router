// Client databases already belong to another application. Open them read-only
// without applying the gateway's pragmas, ownership markers or migrations.
export async function openReadOnlySqlite(filePath) {
  const { Database } = await import("bun:sqlite");
  return new Database(filePath, { readonly: true, create: false });
}
