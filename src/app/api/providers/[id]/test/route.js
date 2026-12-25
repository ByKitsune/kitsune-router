import { officialAgentResponse } from "open-sse/services/antigravityAccess.js";
import { NextResponse } from "next/server";
import { testSingleConnection } from "./testUtils.js";
import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";

async function requireAuth(request) {
  if (await hasValidCliToken(request) || await isAuthenticated(request)) return true;
  return false;
}

// POST /api/providers/[id]/test - Test connection
export async function POST(request, { params }) {
  if (!(await requireAuth(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const { id } = await params;
    const result = await testSingleConnection(id, { request });
    if (request.signal?.aborted) return new Response(null, { status: 499 });
    if (result.code === "official_agent_required") return officialAgentResponse();

    if (result.error === "Connection not found") {
      return NextResponse.json({ error: "Connection not found" }, { status: 404 });
    }

    return NextResponse.json({ refreshed: false, ...result });
  } catch {
    if (request.signal?.aborted) return new Response(null, { status: 499 });
    return NextResponse.json({ valid: false, error: "Connection test failed" }, { status: 500 });
  }
}
