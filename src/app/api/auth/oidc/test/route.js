import { NextResponse } from "next/server";
import { adminErrorMessage } from "@/shared/utils/adminError.js";
import { getSettings } from "@/lib/localDb";
import { fetchOidcDiscovery, getPublicOrigin, normalizeOidcIssuerUrl, OidcRequestError, probeOidcClientSecret } from "@/lib/auth/oidc";
import { isAuthenticated } from "@/dashboardGuard";

export async function POST(request) {
  try {
    const settings = await getSettings();
    if (!(await isAuthenticated(request, settings))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json().catch(() => {
      throw new OidcRequestError("Invalid JSON request body");
    });
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new OidcRequestError("OIDC test request body must be an object");
    }
    const issuerUrl = normalizeOidcIssuerUrl(String(body.issuerUrl || settings.oidcIssuerUrl || ""));
    const clientId = String(body.clientId || settings.oidcClientId || "").trim();
    const scopes = String(body.scopes || settings.oidcScopes || "openid profile email").trim() || "openid profile email";
    // Stored credentials belong only to the configured issuer/client pair. Draft
    // providers must supply their own secret, otherwise test discovery only.
    const sameConfiguredClient = issuerUrl === normalizeOidcIssuerUrl(String(settings.oidcIssuerUrl || "")) &&
      clientId === String(settings.oidcClientId || "").trim();
    const clientSecret = String(
      Object.prototype.hasOwnProperty.call(body, "clientSecret")
        ? body.clientSecret || ""
        : sameConfiguredClient ? settings.oidcClientSecret || "" : ""
    ).trim();

    if (!issuerUrl) {
      return NextResponse.json({ error: "Issuer URL is required" }, { status: 400 });
    }
    if (!clientId) {
      return NextResponse.json({ error: "Client ID is required" }, { status: 400 });
    }

    const discovery = await fetchOidcDiscovery(issuerUrl);
    const redirectUri = `${getPublicOrigin(request)}/api/auth/oidc/callback`;
    const secretProbe = await probeOidcClientSecret({
      tokenEndpoint: discovery.token_endpoint,
      clientId,
      clientSecret,
      redirectUri,
    });

    if (secretProbe.tested && secretProbe.valid === false) {
      return NextResponse.json({
        ok: false,
        discoveryOk: true,
        clientSecretTested: true,
        clientSecretValid: false,
        issuerUrl,
        clientId,
        scopes,
        redirectUri,
        authorizationEndpoint: discovery.authorization_endpoint || "",
        tokenEndpoint: discovery.token_endpoint || "",
        jwksUri: discovery.jwks_uri || "",
        error: `Discovery loaded, but the client secret is not valid: ${secretProbe.message}`,
      });
    }

    return NextResponse.json({
      ok: true,
      discoveryOk: true,
      clientSecretTested: secretProbe.tested,
      clientSecretValid: secretProbe.valid,
      issuerUrl,
      clientId,
      scopes,
      redirectUri,
      authorizationEndpoint: discovery.authorization_endpoint || "",
      tokenEndpoint: discovery.token_endpoint || "",
      jwksUri: discovery.jwks_uri || "",
      message: secretProbe.message,
    });
  } catch (error) {
    return NextResponse.json({ error: adminErrorMessage(error, "OIDC test failed") }, {
      status: error instanceof OidcRequestError ? 400 : 500,
    });
  }
}
