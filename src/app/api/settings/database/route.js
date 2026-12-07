import { getProviderConnections, getSettings, importDb } from "@/lib/localDb";
import { applyOutboundProxyEnv } from "@/lib/network/outboundProxy";
import { authorizeDatabaseBackup, databaseBackupResponse, exportDatabaseBackup } from "@/lib/auth/databaseBackup.js";
import { releaseConnection } from "@/sse/services/tokenRefresh";
import { setCachedPassword } from "@/mitm/manager";

export function GET(request) {
  return exportDatabaseBackup(request, request.headers.get("x-kitsune-router-password"));
}

export async function POST(request) {
  try {
    const { password, ...payload } = await request.json();
    if (!(await authorizeDatabaseBackup(request, password))) {
      return databaseBackupResponse({ error: "Unauthorized: valid auth and password required" }, 401);
    }
    const previousConnections = await getProviderConnections();
    try {
      await importDb(payload);
    } catch (error) {
      if (error.code === "DB_IMPORT_SYNC_FAILED") {
        setCachedPassword(null);
        for (const connection of previousConnections) releaseConnection(connection.id);
      }
      throw error;
    }
    setCachedPassword(null);
    for (const connection of previousConnections) releaseConnection(connection.id);

    // Ensure proxy settings take effect immediately after a DB import.
    try {
      const settings = await getSettings();
      applyOutboundProxyEnv(settings);
    } catch (err) {
      console.warn("[Settings][DatabaseImport] Failed to re-apply outbound proxy env:", err);
    }

    return databaseBackupResponse({ success: true });
  } catch (error) {
    console.log("Error importing database:", error);
    return databaseBackupResponse(
      { error: error?.message || "Failed to import database" },
      error?.code === "DB_IMPORT_SYNC_FAILED" ? 500 : 400
    );
  }
}
