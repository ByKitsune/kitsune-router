import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";
import { USAGE_PERIODS, usageDateRange } from "@/lib/db/helpers/usagePeriod.js";

const FILTERS = new Set(["keyId", "period", "view", "startDate", "endDate"]);

// Authenticate before parsing the query or looking up a key. A misspelled
// filter must not silently turn a single-key request into a global report.
export async function usageReport(request, load, { loadSummary, defaultPeriod = "7d", allowAll = true } = {}) {
  const json = (data, status = 200) => Response.json(data, {
    status, headers: { "Cache-Control": "private, no-store" },
  });
  try {
    if (!(await hasValidCliToken(request) || await isAuthenticated(request))) {
      return json({ error: "Unauthorized" }, 401);
    }
    const params = new URL(request.url).searchParams;
    for (const name of params.keys()) {
      if (!FILTERS.has(name) || params.getAll(name).length !== 1) return json({ error: "Invalid usage filter" }, 400);
    }
    const period = params.get("period") ?? defaultPeriod;
    if (!USAGE_PERIODS.has(period) || (!allowAll && period === "all")) {
      return json({ error: "Invalid period" }, 400);
    }
    const summary = params.has("view");
    if (summary && (!loadSummary || params.get("view") !== "summary" || params.has("period"))) {
      return json({ error: "Invalid report view" }, 400);
    }
    let range = null;
    if (params.has("startDate") || params.has("endDate")) {
      if (!summary && !params.has("period")) range = usageDateRange(params.get("startDate"), params.get("endDate"));
      if (!range) return json({ error: "Use startDate and endDate (YYYY-MM-DD) alone for up to 60 calendar days through today" }, 400);
    }

    const keyId = params.get("keyId");
    if (keyId !== null && !keyId.trim()) {
      return json({ error: "Invalid keyId" }, 400);
    }
    const report = summary ? await loadSummary(keyId) : await load(period, keyId, range);
    if (report === null) return json({ error: "Unknown keyId" }, 404);
    return json(report);
  } catch {
    return json({ error: "Failed to fetch usage stats" }, 500);
  }
}
