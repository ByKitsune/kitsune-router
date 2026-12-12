import { NextResponse } from "next/server";
import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";
import { USAGE_PERIODS } from "@/lib/db/helpers/usagePeriod.js";
import { getCurrentUsagePricing } from "@/lib/db/repos/currentUsagePricingRepo.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const headers = { "Cache-Control": "private, no-store" };
  if (!(await hasValidCliToken(request) || await isAuthenticated(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
  }
  const period = new URL(request.url).searchParams.get("period") || "7d";
  if (!USAGE_PERIODS.has(period)) {
    return NextResponse.json({ error: "Invalid period" }, { status: 400, headers });
  }
  try {
    return NextResponse.json(await getCurrentUsagePricing(period, { signal: request.signal }), { headers });
  } catch {
    const aborted = request.signal?.aborted;
    return NextResponse.json({ error: aborted ? "Request cancelled" : "Failed to estimate usage at current prices" },
      { status: aborted ? 499 : 500, headers });
  }
}
