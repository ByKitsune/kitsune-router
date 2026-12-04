import { X509Certificate } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getSettings, updateSettings } from "@/lib/localDb";
import { getDashboardAuthSession, usesDefaultPassword, verifyDashboardPassword } from "@/lib/auth/dashboardSession";
import { isOidcConfigured, normalizeOidcIssuerUrl } from "@/lib/auth/oidc";
import { formatX509Certificate, isSamlConfigured } from "@/lib/auth/saml.js";
import { isDashboardLocalRequest, isDashboardTunnelBlocked } from "@/dashboardGuard";

const NO_STORE = { "Cache-Control": "no-store" };
const REAUTH_WINDOW_SECONDS = 15 * 60;

function response(body, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

class SsoSettingsError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function field(body, name, maxLength = 1024) {
  const value = body[name] ?? "";
  if (typeof value !== "string" || value.length > maxLength) throw new SsoSettingsError("Invalid SSO settings fields");
  return value.trim();
}

function appIssuer(value) {
  try { return normalizeOidcIssuerUrl(value); }
  catch { return ""; }
}

function oidcSettings(body, current, enabled) {
  const issuerDraft = field(body, "oidcIssuerUrl");
  const issuer = appIssuer(issuerDraft);
  const client = field(body, "oidcClientId");
  if (issuerDraft && !issuer) throw new SsoSettingsError("Enter a valid OIDC issuer URL");
  const sameClient = issuer === appIssuer(current.oidcIssuerUrl) && client === String(current.oidcClientId ?? "").trim();
  const savedSecret = sameClient && typeof current.oidcClientSecret === "string" ? current.oidcClientSecret.trim() : "";
  const secret = field(body, "oidcClientSecret", 8192) || savedSecret;
  if (enabled && (!issuer || !client || !secret)) {
    throw new SsoSettingsError("Issuer URL, client ID, and client secret are required to enable OIDC.");
  }
  return {
    oidcIssuerUrl: issuer,
    oidcClientId: client,
    oidcClientSecret: secret,
    oidcScopes: field(body, "oidcScopes") || "openid profile email",
    oidcLoginLabel: field(body, "oidcLoginLabel", 128) || "Sign in with OIDC",
  };
}

function samlSettings(body, enabled) {
  const entryPoint = field(body, "samlEntryPoint");
  const certificate = formatX509Certificate(field(body, "samlCert", 32768));
  if (entryPoint) {
    let url;
    try { url = new URL(entryPoint); } catch { /* Report the allowed URL shape below. */ }
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) {
      throw new SsoSettingsError("Enter a valid SAML sign-in URL");
    }
  }
  if (enabled && (!entryPoint || !certificate)) {
    throw new SsoSettingsError("SAML sign-in URL and certificate are required to enable SAML.");
  }
  if (certificate) {
    try { new X509Certificate(certificate); }
    catch { throw new SsoSettingsError("Enter a valid SAML certificate"); }
  }
  return {
    samlEntryPoint: entryPoint,
    samlCert: certificate,
    samlIssuer: field(body, "samlIssuer") || "urn:kitsunerouter:sp",
    samlLoginLabel: field(body, "samlLoginLabel", 128) || "Sign in with SAML SSO",
    samlAttributeEmail: field(body, "samlAttributeEmail") || "email",
    samlAttributeName: field(body, "samlAttributeName") || "name",
  };
}

export async function PATCH(request) {
  try {
    if (["cross-site", "same-site"].includes(request.headers.get("sec-fetch-site"))) {
      return response({ error: "Use the dashboard origin to change sign-in settings" }, 403);
    }
    const settings = await getSettings();
    if (isDashboardTunnelBlocked(request, settings)) return response({ error: "Dashboard access via tunnel is disabled" }, 403);
    const cookieStore = await cookies();
    const session = await getDashboardAuthSession(cookieStore.get("auth_token")?.value);
    const age = Math.floor(Date.now() / 1000) - session?.iat;
    const recentSession = session?.authenticated === true && Number.isSafeInteger(age) && age >= 0 && age <= REAUTH_WINDOW_SECONDS;
    const localBootstrap = !recentSession && settings.requireLogin === false && isDashboardLocalRequest(request);
    if (!recentSession && !localBootstrap) return response({ error: "Sign in again before changing sign-in settings" }, 403);

    const body = await request.json().catch(() => null);
    if (!body || !["password", "sso", "both"].includes(body.authMode) || !["oidc", "saml"].includes(body.ssoType)) {
      return response({ error: "Invalid sign-in mode" }, 400);
    }
    if (localBootstrap && !(await verifyDashboardPassword(body.currentPassword, settings))) {
      return response({ error: "Current password required" }, 403);
    }

    const changed = await updateSettings(current => {
      if (isDashboardTunnelBlocked(request, current)
          || (localBootstrap && (current.requireLogin !== false || current.password !== settings.password))) {
        throw new SsoSettingsError("Sign-in settings changed. Please try again.", 409);
      }
      const enabled = body.authMode !== "password";
      const config = body.ssoType === "oidc" ? oidcSettings(body, current, enabled) : samlSettings(body, enabled);
      return { ...config, ssoType: body.ssoType, authMode: body.authMode };
    });
    return response({
      authMode: changed.authMode,
      ssoType: changed.ssoType,
      oidcConfigured: isOidcConfigured(changed),
      samlConfigured: isSamlConfigured(changed),
      usesDefaultPassword: usesDefaultPassword(changed),
    });
  } catch (error) {
    if (error instanceof SsoSettingsError) return response({ error: error.message }, error.status);
    return response({ error: "Failed to save sign-in settings" }, 500);
  }
}
