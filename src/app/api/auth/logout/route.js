import { NextResponse } from "next/server";
import { clearDashboardAuthCookie, revokeDashboardAuthToken } from "@/lib/auth/dashboardSession";

export async function POST(request) {
  const headers = { "Cache-Control": "no-store" };
  try {
    await revokeDashboardAuthToken(request.cookies.get("auth_token")?.value);
  } catch {
    return NextResponse.json({ error: "Failed to sign out. Try again." }, { status: 503, headers });
  }
  const response = NextResponse.json({ success: true }, { headers });
  const cookieStore = response.cookies;
  clearDashboardAuthCookie(cookieStore);
  cookieStore.delete("oidc_state");
  cookieStore.delete("oidc_nonce");
  cookieStore.delete("oidc_code_verifier");
  return response;
}
