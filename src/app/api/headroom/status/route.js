import { NextResponse } from "next/server";
import { getSettings } from "@/lib/localDb";
import { DEFAULT_HEADROOM_URL, getHeadroomStatus } from "@/lib/headroom/detect";
import { getManagedPid } from "@/lib/headroom/process";
import { canAccessLocalOnlyRoute, isLocalRequest } from "@/dashboardGuard";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const settings = await getSettings();
    const url = settings.headroomUrl || DEFAULT_HEADROOM_URL;
    const [status, canManage] = await Promise.all([
      getHeadroomStatus(url, { trustedLocal: isLocalRequest(request), signal: request.signal }),
      canAccessLocalOnlyRoute(request),
    ]);
    // The UI needs availability, not local paths, PIDs or URL credentials.
    return NextResponse.json({
      installed: status.installed, running: status.running, python: !!status.python,
      localUrl: status.localUrl, canManage, canStart: canManage && status.canStart, managed: !!getManagedPid(url),
      managedProfile: status.managedProfile, version: status.version, extras: status.extras,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Headroom status is unavailable" }, { status: 500 });
  }
}
