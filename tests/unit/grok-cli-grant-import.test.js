import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: () => { throw new Error("Unexpected provider request"); } }));
const send = vi.fn();
const globals = ["_dbAdapter", ...["db.lifecycle", "db.importState", "shutdown.lifecycle"].map(key => Symbol.for(`kitsunerouter.${key}`))];
const saved = new Map();
const now = Date.parse("2026-12-28T07:00:00Z");
const iso = delta => new Date(now + delta).toISOString();
const jwt = fields => `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify(fields)).toString("base64url")}.fixture`;
const code = "synthetic-device";
const token = "synthetic-bearer";
const proof = "synthetic-renewal";
const email = "person@example.test";
const submit = value => bulk.POST(new Request("http://localhost/api/oauth/grok-cli/bulk-import", {
  method: "POST", headers: { "content-type": "application/json" }, body: typeof value === "string" ? value : JSON.stringify(value),
}));
let root, db, bulk, oauth, refresh, saveOAuthCredentials;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kitsune-grok-import-"));
  for (const key of globals) { saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); delete globalThis[key]; }
  vi.stubEnv("DATA_DIR", join(root, "data"));
  vi.stubEnv("HOME", root);
  vi.stubEnv("LOG_LEVEL", "error");
  vi.stubGlobal("fetch", send);
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  db.configureDbLifecycle({ managed: true });
  bulk = await import("@/app/api/oauth/grok-cli/bulk-import/route.js");
  oauth = (await import("@/lib/oauth/providers/grok-cli.js")).default;
  refresh = (await import("open-sse/services/oauthCredentialManager.js")).shouldRefreshCredentials;
  ({ saveOAuthCredentials } = await import("@/lib/oauth/utils/server.js"));
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(now);
  send.mockReset().mockImplementation(() => { throw new Error("Unexpected fetch"); });
  await db.importDb({ providerConnections: [] });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => {
  await db?.closeDb();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules();
  await rm(root, { recursive: true, force: true });
});

describe("Grok device grants", () => {
  it("anchors the earliest access and independent refresh expiry at receipt, before a slow profile lookup and database save", async () => {
    const access = jwt({ exp: now / 1000 + 2700 });
    send.mockResolvedValueOnce(Response.json({ access_token: access, refresh_token: proof, expires_at: iso(3600_000), expires_in: "7200",
      id_token: jwt({ exp: now / 1000 + 5, email }), refresh_token_expires_in: "14400" }));
    const poll = await oauth.pollToken(oauth.config, code);
    expect(poll.ok).toBe(true);
    vi.setSystemTime(now + 20_000);
    send.mockResolvedValueOnce(Response.json({ userId: "fixture-user" }));
    const extra = await oauth.postExchange(poll.data);
    const mapped = oauth.mapTokens(poll.data, extra);
    const { id } = await saveOAuthCredentials("grok-cli", mapped, new AbortController().signal);
    const row = await db.getProviderConnectionById(id);
    expect(row).toMatchObject({ expiresAt: iso(2700_000), lastRefreshAt: iso(0), email,
      providerSpecificData: { userId: "fixture-user", refreshTokenExpiresAt: iso(14400_000) } });
    expect(refresh("grok-cli", row, now + 2600_000)).toBe(true);
    expect(refresh("grok-cli", row, now + 14400_000)).toBe(false);
  });

  it("returns a usable device link without forwarding unrelated grant properties", async () => {
    const device = { device_code: code, user_code: "ABCD", verification_uri: "https://auth.x.ai/device", interval: 5, expires_in: 90 };
    send.mockResolvedValueOnce(Response.json({ ...device, debug: token, extra: proof }));
    expect(await oauth.requestDeviceCode(oauth.config)).toEqual(device);
    send.mockResolvedValueOnce(Response.json({ error: "authorization_pending", error_description: proof }));
    expect(await oauth.pollToken(oauth.config, code)).toEqual({ ok: true, data: { error: "authorization_pending" } });
  });

  it.each(["authorization_pending", "slow_down"])("retains expected HTTP 400 %s without exposing upstream details", async error => {
    send.mockResolvedValueOnce(Response.json({ error, error_description: proof }, { status: 400 }));
    expect(await oauth.pollToken(oauth.config, code)).toEqual({ ok: true, data: { error } });
  });

  it.each([
    () => new Response(`Internal Server Error ${proof}`, { status: 500 }),
    () => new Response(`Internal Server Error ${proof}`, { headers: { "content-type": "application/json" } }),
    () => Response.json({ error: "authorization_pending" }, { status: 503 }),
    () => Response.json({ error: "authorization_pending", access_token: token }, { status: 400 }),
    () => Response.json({ access_token: token }, { status: 206 }),
    () => Response.json({ access_token: token, refresh_token: token }),
    () => Response.json({ access_token: token, error: "access_denied" }),
    () => Response.json({ access_token: token, expires_in: true }),
    () => Response.json({ access_token: token, expires_at: iso(-1000) }),
  ])("does not accept or echo malformed, expired or contradictory grants (%#)", async reply => {
    send.mockResolvedValueOnce(reply());
    expect(await oauth.pollToken(oauth.config, code)).toEqual({ ok: false, data: { error: "invalid_response" } });
    expect(send).toHaveBeenCalledOnce();
  });

  it("does not reflect an untrusted HTML device-code failure or poll it as a second response", async () => {
    send.mockResolvedValueOnce(new Response(`Internal Server Error ${proof}`, { status: 500 }));
    await expect(oauth.requestDeviceCode(oauth.config)).rejects.toThrow("Invalid OAuth response envelope");
    expect(send).toHaveBeenCalledOnce();
  });
});

describe("Grok CLI bulk Add", () => {
  it("persists JWT-only, epoch and relative deadlines and distinguishes an expired renewable bearer from an expired grant", async () => {
    const accounts = [
      { access_token: jwt({ exp: now / 1000 + 120 }), refresh_token: proof, email, id_token: jwt({ exp: now / 1000 + 5, email }) },
      { accessToken: "second", refreshToken: "second-proof", expiresAt: String(now / 1000 + 960) },
      { access_token: "third", refreshToken: "third-proof", expires_in: "3600", last_refresh: iso(-3500_000) },
      { access_token: "fourth", refresh_token: "fourth-proof", expires_at: iso(-5000) },
      { access_token: "fifth", refresh_token: "fifth-proof", expires_at: iso(-5000), refresh_token_expires_at: iso(-2000) },
    ];
    const result = await (await submit({ accounts })).json();
    expect(result).toMatchObject({ total: 5, success: 4, failed: 1 });
    const rows = await Promise.all(result.results.filter(entry => entry.ok).map(entry => db.getProviderConnectionById(entry.id)));
    expect(rows.map(row => row.expiresAt)).toEqual([iso(120_000), iso(960_000), iso(100_000), iso(-5000)]);
    expect(rows.map(row => refresh("grok-cli", row, now))).toEqual([true, false, true, true]);
    expect(rows[0]).toMatchObject({ testStatus: "unknown", refreshToken: proof });
    expect(JSON.stringify(result)).not.toContain(proof);
  });

  it("repairs only the missing expiry of the same credentials and never replaces a paused or newer connection", async () => {
    const existing = await db.createProviderConnection({ provider: "grok-cli", authType: "oauth", accessToken: token, refreshToken: proof,
      email, isActive: false, testStatus: "unavailable", rateLimitedUntil: iso(8100_000), providerSpecificData: { strictProxy: true } });
    const imports = [
      { email, access_token: token, refresh_token: proof, expires_at: iso(90_000), providerSpecificData: { strictProxy: false } },
      { email, access_token: token, refresh_token: proof, expires_in: "7200" },
      { email, access_token: "older-access", refresh_token: "older-proof" },
      { email: "sibling@example.test", access_token: "sibling", refresh_token: proof },
    ];
    const result = await (await submit(imports)).json();
    expect(result).toMatchObject({ success: 2, failed: 2 });
    expect(await db.getProviderConnections({ provider: "grok-cli" })).toMatchObject([{
      id: existing.id, email, isActive: false, testStatus: "unavailable", accessToken: token, refreshToken: proof,
      rateLimitedUntil: iso(8100_000), expiresAt: iso(90_000), providerSpecificData: { strictProxy: true },
    }]);
  });

  it("rejects invalid, conflicting or unsupported credential shapes without exposing parser excerpts", async () => {
    const invalid = await submit(`{"access_token":"${token}"`);
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).not.toContain(token);
    const rows = [
      { accessToken: token, access_token: "other" }, { accessToken: token, refreshToken: " " },
      { accessToken: token, refreshToken: token }, { accessToken: token, expires_in: "-1" },
      { accessToken: token, expires_at: "2026-02-30T04:00:00Z" }, { accessToken: token, expires_at: "2026-12-28T07:00:00" },
      { accessToken: token, provider: "xai" }, { accessToken: token, expires_at: iso(-100) },
    ];
    const result = await (await submit(rows)).json();
    expect(result).toMatchObject({ success: 0, failed: rows.length });
    expect(JSON.stringify(result)).not.toContain(token);
    expect(await db.getProviderConnections({ provider: "grok-cli" })).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });
});
