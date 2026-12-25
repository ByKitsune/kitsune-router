import { NextResponse } from "next/server";
import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";
import { pingModelByKind } from "./ping";
import { SERVICE_TIER_OPTIONS } from "open-sse/providers/serviceTiers.js";

const REQUEST_TIERS = new Set([...SERVICE_TIER_OPTIONS.map(option => option.value), "priority", "flex", "scale"]);

// POST /api/models/test - Ping a single model via internal completions or embeddings
export async function POST(request) {
  if (!(await hasValidCliToken(request) || await isAuthenticated(request))) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  try {
    request.signal.throwIfAborted();
    const body = await request.json().catch(() => null);
    request.signal.throwIfAborted();
    const { model, kind } = body || {};
    if (typeof model !== "string" || !model.trim()) return NextResponse.json({ error: "Model required" }, { status: 400 });
    const controls = { signal: request.signal };
    if (Object.hasOwn(body, "service_tier")) {
      if ((kind && kind !== "llm") || !REQUEST_TIERS.has(body.service_tier)) {
        return NextResponse.json({ ok: false, error: "Invalid processing tier for this model test" }, { status: 400 });
      }
      controls.service_tier = body.service_tier;
    }
    const result = await pingModelByKind(model, kind || "llm", undefined, controls);
    return NextResponse.json(result, { status: request.signal.aborted ? 499 : 200 });
  } catch {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    return NextResponse.json({ ok: false, error: "Model probe failed" }, { status: 500 });
  }
}
