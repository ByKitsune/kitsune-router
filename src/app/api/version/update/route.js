import { NextResponse } from "next/server";
import { canAccessLocalOnlyRoute } from "@/dashboardGuard";
import { requestAppUpdate } from "@/lib/appUpdater";

export async function POST(request) {
  if (process.env.NODE_ENV !== "production") {
    return NextResponse.json(
      { success: false, message: "Updates require a production Kitsune Router CLI installation" },
      { status: 403 }
    );
  }

  // In addition to the dashboard's always-protected gate, package changes
  // require the same trusted local peer or CLI token as other host operations.
  if (!await canAccessLocalOnlyRoute(request)) {
    return NextResponse.json({ success: false, message: "Local access required" }, { status: 403 });
  }
  const status = await requestAppUpdate(request.signal);
  if (!status) {
    return NextResponse.json(
      { success: false, message: "Automatic update unavailable. Use the manual update procedure." },
      { status: 503 }
    );
  }
  return NextResponse.json(
    { success: true, message: "Update accepted, waiting for shutdown.", ...status },
    { status: 202, headers: { "Cache-Control": "no-store" } }
  );
}
