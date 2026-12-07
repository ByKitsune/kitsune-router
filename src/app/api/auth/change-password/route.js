import { NextResponse } from "next/server";
import { getSettings, updateSettings } from "@/lib/localDb";
import bcrypt from "bcryptjs";
import { clearDashboardAuthCookie, verifyDashboardPassword } from "@/lib/auth/dashboardSession";
import { hasValidCliToken, hasValidToken, isDashboardLocalRequest } from "@/dashboardGuard";

const headers = { "Cache-Control": "no-store" };

function response(body, status = 200) {
  return NextResponse.json(body, { status, headers });
}

export async function POST(request) {
  try {
    if (["cross-site", "same-site"].includes(request.headers.get("sec-fetch-site"))) {
      return response({ error: "Use the dashboard origin to change the password" }, 403);
    }
    const settings = await getSettings();
    const hasJwt = await hasValidToken(request);
    const hasCli = await hasValidCliToken(request);
    const localSetup = !hasJwt && !hasCli && settings.requireLogin === false && isDashboardLocalRequest(request);
    if (!hasJwt && !hasCli && !localSetup) return response({ error: "Unauthorized" }, 401);

    const body = await request.json().catch(() => null);
    const { currentPassword, newPassword } = body || {};
    if (typeof newPassword !== "string" || newPassword.length < 6 || Buffer.byteLength(newPassword) > 72) {
      return response({ error: "New password must be at least 6 characters and at most 72 UTF-8 bytes" }, 400);
    }

    if (!(await verifyDashboardPassword(currentPassword, settings))) return response({ error: "Invalid current password" }, 401);
    const hashedPassword = await bcrypt.hash(newPassword, 10);
    let changed = false;
    await updateSettings(current => {
      changed = current.password === settings.password && (!localSetup || current.requireLogin === false);
      return changed ? { password: hashedPassword } : {};
    });
    if (!changed) return response({ error: "Dashboard credentials changed. Try again." }, 409);
    const result = response({ success: true, signInAgain: hasJwt });
    if (hasJwt) clearDashboardAuthCookie(result.cookies);
    return result;
  } catch {
    return response({ error: "Failed to update password" }, 500);
  }
}
