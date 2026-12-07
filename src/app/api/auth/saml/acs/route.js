import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getSettings } from "@/lib/localDb";
import {
  discardSamlRequest,
  getSamlBaseUrl,
  isSamlLoginEnabled,
  matchesSamlLoginSettings,
  pickSamlDisplayName,
  pickSamlEmail,
  validateSamlResponse,
} from "@/lib/auth/saml.js";
import { getDashboardSessionEpoch, setDashboardAuthCookie } from "@/lib/auth/dashboardSession";
import { checkLock, recordFail, recordSuccess, getClientIp } from "@/lib/auth/loginLimiter";
import { isDashboardTunnelBlocked } from "@/dashboardGuard";

export async function POST(request) {
  const epoch = await getDashboardSessionEpoch();
  const settings = await getSettings();
  const origin = getSamlBaseUrl(request, settings);
  const ip = getClientIp(request);
  const cookieStore = await cookies();
  const storedRequestId = cookieStore.get("saml_state")?.value || "";
  // Every callback attempt clears browser state, even when rate limited.
  cookieStore.delete("saml_state");

  const lock = checkLock(ip);
  if (lock.locked) {
    discardSamlRequest(request, storedRequestId, settings);
    return NextResponse.redirect(
      new URL(
        `/login?error=${encodeURIComponent(`Too many failed attempts. Try again in ${lock.retryAfter}s.`)}`,
        origin
      )
    );
  }

  try {
    if (!isSamlLoginEnabled(settings) || isDashboardTunnelBlocked(request, settings)) {
      return NextResponse.redirect(new URL("/login?error=saml_not_configured", origin));
    }
    if (!storedRequestId) {
      recordFail(ip);
      return NextResponse.redirect(new URL("/login?error=saml_missing_state", origin));
    }
    const formData = await request.formData();
    const SAMLResponse = formData.get("SAMLResponse");

    if (!SAMLResponse) {
      recordFail(ip);
      return NextResponse.redirect(new URL("/login?error=saml_missing_response", origin));
    }

    const profile = await validateSamlResponse(request, { SAMLResponse }, storedRequestId, settings);
    const latest = await getSettings();
    if (!matchesSamlLoginSettings(request, settings, latest) || isDashboardTunnelBlocked(request, latest)) {
      return NextResponse.redirect(new URL("/login?error=saml_not_configured", origin));
    }

    const samlEmail = pickSamlEmail(profile, latest) || null;
    const samlName = pickSamlDisplayName(profile, latest) || "SAML user";

    recordSuccess(ip);

    await setDashboardAuthCookie(cookieStore, request, {
      saml: true,
      samlEmail,
      samlName,
    }, epoch);

    return NextResponse.redirect(new URL("/dashboard", origin));
  } catch (error) {
    recordFail(ip);
    return NextResponse.redirect(
      new URL(`/login?error=${encodeURIComponent(error.message || "saml_acs_failed")}`, origin)
    );
  } finally {
    discardSamlRequest(request, storedRequestId, settings);
  }
}
