import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const fixture = vi.hoisted(() => ({ settings: {}, cookie: undefined, update: vi.fn() }));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => fixture.settings,
  updateSettings: (...args) => fixture.update(...args),
}));
vi.mock("@/lib/db/repos/dashboardSessionsRepo.js", () => ({
  getDashboardSessionEpoch: async () => "0",
  isDashboardSessionCurrent: async () => true,
  revokeDashboardSessionFingerprint: vi.fn(),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: name => name === "auth_token" ? { value: fixture.cookie } : undefined }),
}));

import { PATCH } from "../../src/app/api/settings/sso/route.js";
import { createDashboardAuthToken } from "../../src/lib/auth/dashboardSession.js";

const issuer = "https://identity.example.invalid/issuer";
const secret = "synthetic-secret-never-returned";
const password = "synthetic-local-password";
const peer = "trusted-local-ssoconfig-test";
const draft = {
  authMode: "sso", ssoType: "oidc", oidcIssuerUrl: issuer, oidcClientId: "synthetic-client", oidcClientSecret: secret,
};

function request(body, { local = false, site = "same-origin" } = {}) {
  const origin = local ? "http://localhost:20128" : "https://router.example.invalid";
  return new NextRequest(origin + "/api/settings/sso", {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json", Origin: origin, Host: new URL(origin).host, "Sec-Fetch-Site": site,
      ...(local ? { "x-kitsune-router-peer-token": peer, "x-kitsune-router-real-ip": "127.0.0.1" } : {}),
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.stubEnv("JWT_SECRET", "synthetic-settings-signing-secret-with-enough-bytes");
  vi.stubEnv("INITIAL_PASSWORD", password);
  vi.stubEnv("KITSUNE_ROUTER_PEER_TOKEN", peer);
  fixture.settings = { authMode: "password", ssoType: "saml", requireLogin: true };
  fixture.cookie = undefined;
  fixture.update.mockReset().mockImplementation(async createChanges => {
    fixture.settings = { ...fixture.settings, ...createChanges(fixture.settings) };
    return fixture.settings;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("typed dashboard SSO updates", () => {
  it("lets a fresh SSO-only session save OIDC-only without requiring a password or exposing a secret", async () => {
    fixture.cookie = await createDashboardAuthToken({ oidc: true });
    const result = await PATCH(request({ ...draft, requireLogin: false, password: "ignored" }));
    const body = await result.json();
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(body).toMatchObject({ authMode: "sso", ssoType: "oidc", oidcConfigured: true });
    expect(JSON.stringify(body)).not.toContain(secret);
    expect(fixture.settings).toMatchObject({ ...draft, requireLogin: true });
    expect(fixture.settings).not.toHaveProperty("password");
  });

  it("requires current password for explicitly local no-login bootstrap", async () => {
    fixture.settings.requireLogin = false;
    expect((await PATCH(request(draft, { local: true }))).status).toBe(403);
    expect((await PATCH(request({ ...draft, currentPassword: password }))).status).toBe(403);
    expect(fixture.update).not.toHaveBeenCalled();
    expect((await PATCH(request({ ...draft, currentPassword: password }, { local: true }))).status).toBe(200);
    expect(fixture.settings).toMatchObject(draft);
    expect(fixture.settings).not.toHaveProperty("currentPassword");
  });

  it("denies stale dashboard sessions and other browser origins", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.now();
    vi.setSystemTime(now - 30 * 60 * 1000);
    fixture.cookie = await createDashboardAuthToken();
    vi.setSystemTime(now);
    expect((await PATCH(request(draft))).status).toBe(403);
    fixture.cookie = await createDashboardAuthToken();
    expect((await PATCH(request(draft, { site: "same-site" }))).status).toBe(403);
    expect((await PATCH(request(draft, { site: "cross-site" }))).status).toBe(403);
    expect(fixture.update).not.toHaveBeenCalled();
  });

  it("keeps the configured secret only for the same OIDC client", async () => {
    fixture.settings = { ...fixture.settings, ...draft };
    fixture.cookie = await createDashboardAuthToken({ oidc: true });
    const { oidcClientSecret: _secret, ...withoutSecret } = draft;
    expect((await PATCH(request({ ...withoutSecret, authMode: "both" }))).status).toBe(200);
    expect(fixture.settings.oidcClientSecret).toBe(secret);
    expect((await PATCH(request({ ...withoutSecret, oidcClientId: "replacement-client" }))).status).toBe(400);
    expect(fixture.settings.oidcClientSecret).toBe(secret);
    expect(fixture.settings.oidcClientId).toBe("synthetic-client");
    expect((await PATCH(request({ ...withoutSecret, authMode: "password", oidcClientId: "replacement-client" }))).status).toBe(200);
    expect(fixture.settings.oidcClientSecret).toBe("");
  });
});
