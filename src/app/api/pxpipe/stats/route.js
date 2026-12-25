import { getPxpipeStats } from "@/lib/pxpipe/events.js";
import { activityLimit, pxpipeResponse } from "../response.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  return pxpipeResponse(() => getPxpipeStats({ recentLimit: activityLimit(request) }));
}
