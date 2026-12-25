import { getUsageStats } from "@/lib/usageDb";
import { usageReport } from "../usageQuery.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  return usageReport(request, getUsageStats, { defaultPeriod: "all" });
}
