import { NextResponse } from "next/server";
import { getSettings } from "@/lib/localDb";
import { requiresDashboardLogin } from "@/dashboardGuard";

const NO_STORE = { headers: { "Cache-Control": "no-store" } };

export async function GET(request) {
  try {
    const settings = await getSettings();
    const requireLogin = requiresDashboardLogin(request, settings);
    const tunnelDashboardAccess = settings.tunnelDashboardAccess === true;
    const tunnelUrl = settings.tunnelUrl || "";
    const tailscaleUrl = settings.tailscaleUrl || "";
    return NextResponse.json({ requireLogin, tunnelDashboardAccess, tunnelUrl, tailscaleUrl }, NO_STORE);
  } catch {
    return NextResponse.json({ requireLogin: true }, NO_STORE);
  }
}
