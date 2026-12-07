import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const fixture = vi.hoisted(() => ({ settings: {}, token: "", jwk: null, cookies: null, fetch: vi.fn() }));
vi.mock("@/lib/localDb", () => ({ getSettings: async () => fixture.settings }));
vi.mock("@/lib/db/repos/dashboardSessionsRepo.js", () => ({
  getDashboardSessionEpoch: async () => "0",
  isDashboardSessionCurrent: async () => true,
  revokeDashboardSessionFingerprint: vi.fn(),
}));
vi.mock("next/headers", () => ({ cookies: async () => fixture.cookies }));
vi.mock("@/shared/utils/ssrfGuard", () => ({
  assertPublicUrlAsync: vi.fn(),
  fetchPublic: (...args) => fixture.fetch(...args),
}));

import { verifyOidcIdToken } from "../../src/lib/auth/oidc.js";
import { GET as callback } from "../../src/app/api/auth/oidc/callback/route.js";
import { GET as start } from "../../src/app/api/auth/oidc/start/route.js";

const issuer = "https://identity.example.invalid";
const audience = "synthetic-router-client";
const loginNonce = "synthetic-current-login-nonce";
let privateKey;

beforeAll(async () => {
  const pair = await generateKeyPair("ES256");
  privateKey = pair.privateKey;
  fixture.jwk = { ...await exportJWK(pair.publicKey), kid: "synthetic-oidc-key", alg: "ES256" };
});

beforeEach(() => {
  vi.stubEnv("BASE_URL", "http://localhost:20128");
  vi.stubEnv("JWT_SECRET", "synthetic-oidc-nonce-binding-secret-20261031");
  fixture.settings = {
    authMode: "oidc", oidcIssuerUrl: issuer, oidcClientId: audience,
    oidcClientSecret: "synthetic-oidc-client-secret",
  };
  const values = new Map([
    ["oidc_state", "synthetic-login-state"], ["oidc_nonce", loginNonce],
    ["oidc_code_verifier", "synthetic-pkce-verifier"],
  ]);
  fixture.cookies = {
    get: name => values.has(name) ? { value: values.get(name) } : undefined,
    set: vi.fn((name, value) => values.set(name, value)),
    delete: vi.fn(name => values.delete(name)),
  };
  fixture.fetch.mockReset().mockImplementation(async url => {
    if (String(url).endsWith("/.well-known/openid-configuration")) return Response.json({
      issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
    });
    if (String(url).endsWith("/token")) return Response.json({ id_token: fixture.token });
    if (String(url).endsWith("/jwks")) return Response.json({ keys: [fixture.jwk] });
    throw new Error("Unexpected synthetic OIDC request");
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function signedToken(nonce, overrides = {}) {
  return new SignJWT({ sub: "synthetic-user", ...(nonce === undefined ? {} : { nonce }), ...overrides })
    .setProtectedHeader({ alg: "ES256", kid: "synthetic-oidc-key" })
    .setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime("5m").sign(privateKey);
}

function verify(idToken, nonce = loginNonce) {
  return verifyOidcIdToken({ idToken, issuer, audience, jwksUri: `${issuer}/jwks`, nonce });
}

function callbackRequest(state = "synthetic-login-state") {
  const url = new URL("http://localhost:20128/api/auth/oidc/callback?code=synthetic-code");
  url.searchParams.set("state", state);
  return new NextRequest(url);
}

function startRequest() {
  return new NextRequest("http://localhost:20128/api/auth/oidc/start");
}

describe("OIDC ID tokens are bound to the initiating login nonce", () => {
  it("accepts a correctly signed token with the exact current-login nonce", async () => {
    expect(await verify(await signedToken(loginNonce))).toMatchObject({ sub: "synthetic-user", nonce: loginNonce });
  });

  it.each([
    ["another login", "synthetic-previous-login-nonce"], ["absent", undefined], ["empty", ""],
    ["null", null], ["numeric", 123], ["array", [loginNonce]], ["object", { nonce: loginNonce }],
  ])("rejects a validly signed token with %s nonce", async (_label, nonce) => {
    await expect(verify(await signedToken(nonce))).rejects.toThrow(/nonce/i);
  });

  it.each(["", null, 123])("requires a nonempty string login nonce (%s)", async nonce => {
    await expect(verify(await signedToken(loginNonce), nonce)).rejects.toThrow(/nonce/i);
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  it("does not set a dashboard session for a token bound to another login", async () => {
    fixture.token = await signedToken("synthetic-previous-login-nonce");
    const response = await callback(callbackRequest());
    expect(response.status).toBe(307);
    const destination = new URL(response.headers.get("location"));
    expect(destination.pathname).toBe("/login");
    expect(destination.searchParams.get("error")).toMatch(/nonce/i);
    expect(destination.search).not.toContain(loginNonce);
    expect(destination.search).not.toContain("synthetic-previous-login-nonce");
    expect(fixture.cookies.set).not.toHaveBeenCalled();
    for (const name of ["oidc_state", "oidc_nonce", "oidc_code_verifier"]) {
      expect(fixture.cookies.delete).toHaveBeenCalledWith(name);
    }
  });

  it("still establishes a dashboard session after a matching signed token", async () => {
    fixture.token = await signedToken(loginNonce);
    const response = await callback(callbackRequest());
    expect(new URL(response.headers.get("location")).pathname).toBe("/dashboard");
    expect(fixture.cookies.set).toHaveBeenCalledWith("auth_token", expect.any(String), expect.objectContaining({
      httpOnly: true, sameSite: "lax", path: "/",
    }));
  });
});

describe("OIDC dashboard mode and current settings", () => {
  it.each([
    ["sso", "oidc"], ["both", "oidc"], ["oidc", "saml"],
  ])("completes the real start/callback for %s with stored ssoType %s", async (authMode, ssoType) => {
    Object.assign(fixture.settings, { authMode, ssoType });
    const outbound = new URL((await start(startRequest())).headers.get("location"));
    expect(outbound.origin).toBe(issuer);
    expect(outbound.pathname).toBe("/authorize");
    expect(outbound.searchParams.get("code_challenge_method")).toBe("S256");
    expect(outbound.searchParams.get("client_id")).toBe(audience);
    const nonce = outbound.searchParams.get("nonce");
    const state = outbound.searchParams.get("state");
    expect(fixture.cookies.get("oidc_state")?.value).toBe(state);
    fixture.token = await signedToken(nonce);
    const response = await callback(callbackRequest(state));
    expect(new URL(response.headers.get("location")).pathname).toBe("/dashboard");
    expect(fixture.cookies.get("auth_token")?.value).toEqual(expect.any(String));
  });

  it.each([
    ["password", "oidc"], ["both", "saml"], ["sso", "saml"], ["saml", "oidc"], ["sso", "invalid"],
  ])("refuses both HTTP endpoints for disabled OIDC mode %s/%s", async (authMode, ssoType) => {
    Object.assign(fixture.settings, { authMode, ssoType });
    for (const response of [await start(startRequest()), await callback(callbackRequest())]) {
      expect(new URL(response.headers.get("location")).searchParams.get("error")).toBe("oidc_not_configured");
    }
    expect(fixture.fetch).not.toHaveBeenCalled();
    expect(fixture.cookies.set).not.toHaveBeenCalled();
  });

  it("does not exchange a pending authorization code with a changed issuer", async () => {
    const outbound = new URL((await start(startRequest())).headers.get("location"));
    fixture.fetch.mockClear();
    fixture.settings.oidcIssuerUrl = "https://replacement.example.invalid";
    const response = await callback(callbackRequest(outbound.searchParams.get("state")));
    expect(new URL(response.headers.get("location")).searchParams.get("error")).toBe("oidc_invalid_state");
    expect(fixture.fetch).not.toHaveBeenCalled();
    expect(fixture.cookies.get("auth_token")).toBeUndefined();
  });

  it("does not issue a session when OIDC is disabled during a valid callback", async () => {
    const outbound = new URL((await start(startRequest())).headers.get("location"));
    fixture.token = await signedToken(outbound.searchParams.get("nonce"));
    const fetch = fixture.fetch.getMockImplementation();
    fixture.fetch.mockImplementation(async (url, ...options) => {
      if (String(url).endsWith("/jwks")) fixture.settings.authMode = "password";
      return fetch(url, ...options);
    });
    const response = await callback(callbackRequest(outbound.searchParams.get("state")));
    expect(new URL(response.headers.get("location")).searchParams.get("error")).toBe("oidc_not_configured");
    expect(fixture.cookies.get("auth_token")).toBeUndefined();
  });
});
