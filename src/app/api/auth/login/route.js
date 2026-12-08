import { NextResponse } from "next/server";
import { adminErrorMessage } from "@/shared/utils/adminError.js";
import { getSettings } from "@/lib/localDb";
import { cookies } from "next/headers";
import { getDashboardSessionEpoch, setDashboardAuthCookie, usesDefaultPassword, verifyDashboardPassword } from "@/lib/auth/dashboardSession";
import { isOidcConfigured } from "@/lib/auth/oidc";
import { isSamlConfigured } from "@/lib/auth/saml.js";
import { checkLock, recordFail, recordSuccess, getClientIp } from "@/lib/auth/loginLimiter";
import { isDashboardLocalRequest, isDashboardTunnelBlocked } from "@/dashboardGuard";
import { resolveDashboardAuthMode } from "@/shared/utils/dashboardAuthMode.js";

const RESET_HINT = "Forgot password? Reset to default via Kitsune Router CLI → Settings → Reset Password to Default.";
const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

export async function POST(request) {
  try {
    const ip = getClientIp(request);
    const lock = checkLock(ip);
    if (lock.locked) {
      return NextResponse.json(
        { error: `Too many failed attempts. Try again in ${lock.retryAfter}s. ${RESET_HINT}`, retryAfter: lock.retryAfter, resetHint: RESET_HINT },
        { status: 429, headers: { "Retry-After": String(lock.retryAfter) } }
      );
    }

    const epoch = await getDashboardSessionEpoch();
    const settings = await getSettings();
    if (isDashboardTunnelBlocked(request, settings)) {
      return NextResponse.json({ error: "Dashboard access via tunnel is disabled" }, { status: 403 });
    }

    const { authMode, activeSsoType } = resolveDashboardAuthMode(settings);
    if (authMode !== "both") {
      if (activeSsoType === "saml" && isSamlConfigured(settings)) {
        return NextResponse.json({ error: "Password login is disabled. Use SAML SSO sign in." }, { status: 403 });
      }
      if (activeSsoType === "oidc" && isOidcConfigured(settings)) {
        return NextResponse.json({ error: "Password login is disabled. Use OIDC sign in." }, { status: 403 });
      }
    }

    const { password } = await request.json();
    if (await verifyDashboardPassword(password, settings)) {
      const mustChangePassword = usesDefaultPassword(settings) && !isDashboardLocalRequest(request);
      if (mustChangePassword) {
        return NextResponse.json(
          { success: false, error: "Default password must be changed before remote access. Change it from the local machine (or set INITIAL_PASSWORD).", mustChangePassword },
          { status: 403, headers: NO_STORE_HEADERS }
        );
      }

      recordSuccess(ip);
      const cookieStore = await cookies();
      await setDashboardAuthCookie(cookieStore, request, {}, epoch);

      return NextResponse.json({ success: true, mustChangePassword: false }, { headers: NO_STORE_HEADERS });
    }

    const { remainingBeforeLock } = recordFail(ip);
    const postLock = checkLock(ip);
    if (postLock.locked) {
      return NextResponse.json(
        { error: `Too many failed attempts. Try again in ${postLock.retryAfter}s. ${RESET_HINT}`, retryAfter: postLock.retryAfter, resetHint: RESET_HINT },
        { status: 429, headers: { "Retry-After": String(postLock.retryAfter) } }
      );
    }
    return NextResponse.json(
      { error: `Invalid password. ${remainingBeforeLock} attempt(s) left before lockout.`, remainingBeforeLock },
      { status: 401 }
    );
  } catch (error) {
    return NextResponse.json({ error: adminErrorMessage(error, "Login failed") }, { status: 500 });
  }
}
