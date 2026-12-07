import { NextResponse } from "next/server";
import { hasValidCliToken, hasValidToken } from "@/dashboardGuard";
import { exportDb, validateApiKey } from "@/lib/localDb";
import { verifyDashboardPassword } from "./dashboardSession.js";

export function databaseBackupResponse(body, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function extractApiKey(request) {
  const authorization = request.headers.get("Authorization");
  if (authorization?.startsWith("Bearer ")) return authorization.slice(7);
  return request.headers.get("x-api-key") || request.headers.get("x-goog-api-key") ||
    request.nextUrl.searchParams?.get("key");
}

export async function authorizeDatabaseBackup(request, password) {
  if (!(await hasValidToken(request))) return false;
  // The CLI token substitutes for the inference key in local tooling.
  if (!(await hasValidCliToken(request))) {
    const key = extractApiKey(request);
    if (!key || !(await validateApiKey(key))) return false;
  }
  return verifyDashboardPassword(password);
}

export async function exportDatabaseBackup(request, password) {
  try {
    if (!(await authorizeDatabaseBackup(request, password))) {
      return databaseBackupResponse({ error: "Unauthorized: valid auth and password required" }, 401);
    }
    return databaseBackupResponse(await exportDb());
  } catch (error) {
    console.log("Error exporting database:", error);
    return databaseBackupResponse({ error: "Failed to export database" }, 500);
  }
}
