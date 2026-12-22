import { NextResponse } from "next/server";
import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";
import { USAGE_PERIODS } from "@/lib/db/helpers/usagePeriod.js";
import { getCurrentUsagePricing } from "@/lib/db/repos/currentUsagePricingRepo.js";
import { updateSettings } from "@/lib/db/repos/settingsRepo.js";
import { repriceUsage } from "@/lib/db/repos/usageRepo.js";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const previewLifetime = 15 * 60_000;
const fields = new Set(["period", "mode", "dryRun", "includeApiReferences", "confirm", "pricedAt"]);

function error(message, status = 400) {
  return NextResponse.json({ error: message }, { status, headers });
}

async function allowed(request) {
  return await hasValidCliToken(request) || await isAuthenticated(request);
}

export async function GET(request) {
  if (!await allowed(request)) return error("Unauthorized", 401);
  const period = new URL(request.url).searchParams.get("period") || "7d";
  if (!USAGE_PERIODS.has(period)) return error("Invalid period");
  try {
    return NextResponse.json(await getCurrentUsagePricing(period, { signal: request.signal }), { headers });
  } catch {
    return request.signal?.aborted ? error("Request cancelled", 499) : error("Failed to estimate usage at current prices", 500);
  }
}

async function mutate(request, action) {
  if (!await allowed(request)) return error("Unauthorized", 401);
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return error("Cross-origin request denied", 403);
  const origin = request.headers.get("origin");
  if (origin && !site) {
    try {
      if (new URL(origin).host !== (request.headers.get("host") || new URL(request.url).host)) return error("Invalid origin", 403);
    } catch {
      return error("Invalid origin", 403);
    }
  }
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return error("Expected JSON", 415);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return error("Invalid request");
  try {
    return await action(body);
  } catch {
    return request.signal?.aborted ? error("Request cancelled", 499) : error("Pricing update failed. Preview again before retrying.", 500);
  }
}

export async function PATCH(request) {
  return mutate(request, async body => {
    if (Object.keys(body).length !== 1 || typeof body.subscriptionApiEstimates !== "boolean") return error("Expected subscriptionApiEstimates");
    const { subscriptionApiEstimates } = await updateSettings({ subscriptionApiEstimates: body.subscriptionApiEstimates });
    return NextResponse.json({ subscriptionApiEstimates }, { headers });
  });
}

export async function POST(request) {
  return mutate(request, async body => {
    const { period, mode = "missing", includeApiReferences = false, dryRun = true, pricedAt, confirm } = body;
    if (Object.keys(body).some(key => !fields.has(key)) || !USAGE_PERIODS.has(period) || !["missing", "refresh"].includes(mode)
      || typeof includeApiReferences !== "boolean" || typeof dryRun !== "boolean") return error("Invalid repricing options");
    // Keep a preview's upper timestamp and pricing date when applying it.
    // Later requests must not silently enter a confirmed historical update.
    const now = new Date();
    if (dryRun) {
      if (confirm !== undefined || pricedAt !== undefined) return error("Invalid preview options");
    } else {
      if (confirm !== true || typeof pricedAt !== "string" || !Number.isFinite(Date.parse(pricedAt))) return error("Preview and confirm first");
      const elapsed = now.getTime() - Date.parse(pricedAt);
      if (elapsed < 0 || elapsed > previewLifetime) return error("Expired preview", 409);
      now.setTime(Date.parse(pricedAt));
    }
    const result = await repriceUsage({ period, mode, dryRun, includeApiReferences, now, signal: request.signal });
    return NextResponse.json(result, { headers });
  });
}
