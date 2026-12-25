import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";
import { USAGE_PERIODS } from "@/lib/db/helpers/usagePeriod.js";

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
      if (name !== "keyId" && name !== "period" && name !== "view") return json({ error: "Invalid usage filter" }, 400);
    }
    const period = params.get("period") ?? defaultPeriod;
    if (!USAGE_PERIODS.has(period) || (!allowAll && period === "all") || params.getAll("period").length > 1) {
      return json({ error: "Invalid period" }, 400);
    }
    const summary = params.has("view");
    if (summary && (!loadSummary || params.get("view") !== "summary" || params.getAll("view").length !== 1 || params.has("period"))) {
      return json({ error: "Invalid report view" }, 400);
    }

    const keyId = params.get("keyId");
    if (keyId !== null && (!keyId.trim() || params.getAll("keyId").length !== 1)) {
      return json({ error: "Invalid keyId" }, 400);
    }
    const report = summary ? await loadSummary(keyId) : await load(period, keyId);
    if (report === null) return json({ error: "Unknown keyId" }, 404);
    return json(report);
  } catch {
    return json({ error: "Failed to fetch usage stats" }, 500);
  }
}
