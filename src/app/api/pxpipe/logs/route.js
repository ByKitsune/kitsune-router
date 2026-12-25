import { getInstallLogTail } from "@/lib/pxpipe/install.js";
import { getPxpipeStats } from "@/lib/pxpipe/events.js";
import { activityLimit, pxpipeResponse } from "../response.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  return pxpipeResponse(async () => {
    const [installLog, stats] = await Promise.all([
      getInstallLogTail(),
      getPxpipeStats({ recentLimit: activityLimit(request) }),
    ]);
    return { installLog, events: stats.recent };
  });
}
