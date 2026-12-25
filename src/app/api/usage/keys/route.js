import { getKeyUsage, getKeyUsageSummary } from "@/lib/db/index.js";
import { usageReport } from "../usageQuery.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  return usageReport(request, async (period, keyId) => {
    const keys = await getKeyUsage(period, keyId);
    return keyId !== null && !keys.length ? null : { period, keys };
  }, {
    async loadSummary(keyId) {
      const keys = await getKeyUsageSummary(keyId);
      return keyId !== null && !keys.length ? null : { view: "summary", keys };
    },
  });
}
