import { databaseBackupResponse, exportDatabaseBackup } from "@/lib/auth/databaseBackup.js";

export async function POST(request) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return databaseBackupResponse({ error: "JSON request required" }, 415);
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body.password !== "string") {
    return databaseBackupResponse({ error: "Dashboard password required" }, 400);
  }
  return exportDatabaseBackup(request, body.password);
}
