// Deep health probe.
//
// Previously this endpoint returned a constant `{ ok: true }`, which made it
// useless as a health signal: the tunnel watchdog reads it, so it reported
// "healthy" even while the database was unreachable or accounts were locked in
// cooldown. An operator could not tell a working gateway from a broken one.
//
// Security: this endpoint can be reachable on public deployments, including
// through reverse proxies or tunnels, so it must never expose account emails,
// token material, API keys, provider ids or prompt content. It reports COUNTS
// and booleans only. Per-connection diagnostics stay in the authenticated
// dashboard API.
import { NextResponse } from "next/server";
import { getProviderConnectionHealth } from "@/lib/db/repos/connectionsRepo.js";
import { APP_CONFIG } from "@/shared/constants/config.js";
import { corsHeaders } from "@/shared/utils/cors.js";

const startedAt = Date.now();

async function checkDatabase() {
  const t0 = Date.now();
  try {
    // The scoped summary reads the committed SQLite revision on every probe.
    const accounts = await getProviderConnectionHealth();
    return { ok: true, latencyMs: Date.now() - t0, ...accounts };
  } catch {
    return { ok: false, latencyMs: Date.now() - t0 };
  }
}

export async function GET() {
  const db = await checkDatabase();

  const body = {
    ok: db.ok,
    status: db.ok ? "ready" : "degraded",
    version: APP_CONFIG.version,
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    checks: {
      database: db.ok,
      ...(db.ok ? { accounts: db.accounts } : {}),
    },
    accounts: {
      locked: db.locked ?? 0,
      needsReauth: db.needsReauth ?? 0,
    },
    latency: { databaseMs: db.latencyMs },
    timestamp: new Date().toISOString(),
  };

  return NextResponse.json(body, {
    status: db.ok ? 200 : 503,
    headers: corsHeaders({ "Cache-Control": "no-store" }),
  });
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}
