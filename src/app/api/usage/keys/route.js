import { getKeyUsage, getKeyUsageSummary } from "@/lib/db/index.js";
import { usageReport } from "../usageQuery.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  return usageReport(request, async (period, keyId, range) => {
    const keys = await getKeyUsage(period, keyId, range);
    if (keyId !== null && !keys.length) return null;
    return range ? { period: "custom", startDate: range.startDate, endDate: range.endDate, keys } : { period, keys };
  }, {
    async loadSummary(keyId) {
      const keys = await getKeyUsageSummary(keyId);
      return keyId !== null && !keys.length ? null : { view: "summary", keys };
    },
  });
}
