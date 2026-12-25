import { getChartData } from "@/lib/usageDb";
import { usageReport } from "../usageQuery.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  return usageReport(request, getChartData, { allowAll: false });
}
