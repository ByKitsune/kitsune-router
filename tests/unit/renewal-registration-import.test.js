import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureExpectedDiagnostics } from "../helpers/expectedDiagnostics.js";

const send = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: send }));
const globals = ["_dbAdapter", ...["db.lifecycle", "db.importState", "shutdown.lifecycle", "proactiveRefreshTails"]
  .map(key => Symbol.for(`kitsunerouter.${key}`))];
const previous = new Map();
const now = Date.parse("2026-12-28T02:00:00Z");
const iso = delta => new Date(now + delta).toISOString();
const jwt = claims => `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.fixture`;
let root, db, service, scheduler, intake, diagnostics;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kitsune-renewal-"));
  for (const key of globals) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    delete globalThis[key];
  }
  vi.stubEnv("DATA_DIR", join(root, "data"));
  vi.stubEnv("HOME", root);
  vi.stubEnv("LOG_LEVEL", "error");
  vi.stubEnv("KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED", "antigravity,gemini-cli");
  vi.stubGlobal("fetch", () => { throw new Error("Unexpected outbound fetch"); });
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  db.configureDbLifecycle({ managed: true });
  service = await import("@/sse/services/tokenRefresh.js");
  scheduler = await import("@/sse/services/backgroundTokenRefresh.js");
  intake = await import("@/app/api/oauth/codex/bulk-import/route.js");
});
beforeEach(async () => {
  send.mockReset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  await db.importDb({ providerConnections: [] });
  diagnostics = captureExpectedDiagnostics();
});
afterEach(() => {
  vi.useRealTimers();
  diagnostics.verify();
});
afterAll(async () => {
  await db?.closeDb();
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(root, { recursive: true, force: true });
});

async function account(name, patch = {}) {
  const { id } = await db.createProviderConnection({
    name, provider: "codex", authType: "oauth", testStatus: "active", accessToken: `${name}-access`, refreshToken: `${name}-refresh`,
    lastRefreshAt: iso(-3600_000), expiresAt: iso(-1000), expiresIn: 3599, ...patch,
  });
  return db.getProviderConnectionById(id);
}
const submit = async data => intake.POST(new Request("http://localhost/api/oauth/codex/bulk-import", {
  method: "POST", headers: { "content-type": "application/json" }, body: typeof data === "string" ? data : JSON.stringify(data),
}));
const batch = async data => (await submit(data)).json();

function nativeLogin(id, issued, ttl = 7200) {
  return {
    auth_mode: "chatgpt", OPENAI_API_KEY: null, last_refresh: issued,
    tokens: {
      account_id: id, refresh_token: `private-proof-${id}`,
      access_token: jwt({ account_id: id, exp: now / 1000 + ttl }),
      id_token: jwt({ email: "shared@example.test", account_id: id, plan_type: "pro", exp: now / 1000 + 100_000 }),
    },
  };
}

describe("proactive credential ownership", () => {
  it("retains a still-live bearer on a temporary failure, then refuses the same token at expiry", async () => {
    const original = await account("temporary", { expiresAt: iso(10_000) });
    diagnostics.expectError(expect.stringContaining("Failed to refresh token for codex"));
    send.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const result = await service.checkAndRefreshToken("codex", original);
    expect(result.accessToken).toBe(original.accessToken);
    vi.setSystemTime(now + 10_000);
    await expect(service.checkAndRefreshToken("codex", original)).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    expect(await db.getProviderConnectionById(original.id)).toEqual(original);
    expect(send).toHaveBeenCalledOnce();
  });

  it("does not commit a server echo as a successful renewal or clear the bearer deadline", async () => {
    const original = await account("echo", { lastError: "quota", testStatus: "unavailable", rateLimitedUntil: iso(120_000) });
    send.mockResolvedValueOnce(Response.json({ access_token: original.accessToken, expires_in: 4000 }));
    await expect(service.checkAndRefreshToken("codex", original)).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    expect(await db.getProviderConnectionById(original.id)).toEqual(original);
    expect(send).toHaveBeenCalledOnce();
  });

  it("preserves a rotated proof but does not issue expired access or change an independent cooldown", async () => {
    const original = await account("outdated", { testStatus: "unavailable", rateLimitedUntil: iso(120_000), lastError: "quota" });
    send.mockResolvedValueOnce(Response.json({ access_token: "expired", refresh_token: "saved-rotation", expires_in: 4000, expires_at: iso(-100) }));
    await expect(service.checkAndRefreshToken("codex", original)).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    expect(await db.getProviderConnectionById(original.id)).toMatchObject({
      refreshToken: "saved-rotation", expiresAt: iso(-100), expiresIn: null, testStatus: "unavailable", lastError: "quota", rateLimitedUntil: iso(120_000),
    });
    vi.setSystemTime(now + 30_000);
    await expect(service.checkAndRefreshToken("codex", original)).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    await scheduler.runBackgroundTokenRefreshTick();
    expect(send).toHaveBeenCalledOnce();
  });

  it("does not overwrite a newer relative expiry when an accepted grant is still in flight", async () => {
    const original = await account("timing-race");
    const pending = Promise.withResolvers();
    const entered = Promise.withResolvers();
    send.mockImplementationOnce(() => { entered.resolve(); return pending.promise; });
    const result = service.checkAndRefreshToken("codex", original);
    await entered.promise;
    await db.updateProviderConnection(original.id, { expiresIn: 1100, tokenExpiresAt: iso(1_100_000) });
    diagnostics.expectError(expect.stringContaining("Error updating credentials in localDb"));
    pending.resolve(Response.json({ access_token: "old-response", refresh_token: "old-rotation", expires_in: 900 }));
    await expect(result).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    expect(await db.getProviderConnectionById(original.id)).toMatchObject({
      refreshToken: original.refreshToken, accessToken: original.accessToken, expiresIn: 1100, tokenExpiresAt: iso(1_100_000),
    });
  });

  it("keeps operator metadata edited before the grant reread, not the caller's stale projection", async () => {
    const original = await account("operator", { provider: "claude", providerSpecificData: { name: "old", prefix: "before" } });
    await db.updateProviderConnection(original.id, { providerSpecificData: { name: "new", prefix: "after" } });
    send.mockResolvedValueOnce(Response.json({ access_token: "renewed", refresh_token: "fresh-claude", expires_in: 900, refresh_token_expires_in: 3600 }));
    await service.checkAndRefreshToken("claude", original);
    expect((await db.getProviderConnectionById(original.id)).providerSpecificData).toEqual({
      name: "new", prefix: "after", refreshTokenExpiresAt: iso(3600_000),
    });
  });

  it("anchors a raw cached grant to receipt time even when committed later", async () => {
    const row = await account("late-save");
    send.mockResolvedValueOnce(Response.json({ access_token: "late-bearer", refresh_token: "saved-proof", expires_in: 600 }));
    const grant = await service.refreshCodexToken(row.refreshToken);
    vi.setSystemTime(now + 45_000);
    expect(await service.updateProviderCredentials(row.id, grant, { expected: row._writeFence })).toBe(true);
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({ lastRefreshAt: iso(0), expiresAt: iso(600_000) });
  });

  it("keeps the receipt time through a delayed catalog commit and rejects adoption of an older rotation", async () => {
    const { selectCatalogAccount } = await import("@/sse/services/catalogAccount.js");
    const row = await account("catalog-clock");
    const selected = selectCatalogAccount(row, { read: db.getProviderConnectionById });
    send.mockResolvedValueOnce(Response.json({ access_token: "catalog-bearer", refresh_token: "catalog-proof", expires_in: 600 }));
    const grant = await service.refreshCodexToken(row.refreshToken);
    vi.setSystemTime(now + 90_000);
    const saved = await selected.commit(grant, null, service.updateProviderCredentials);
    expect(saved).toMatchObject({ lastRefreshAt: iso(0), expiresAt: iso(600_000), accessToken: "catalog-bearer" });
    await db.updateProviderConnection(row.id, { accessToken: "newer-access", lastRefreshAt: iso(90_000) });
    const latest = await db.getProviderConnectionById(row.id);
    expect(await service.updateProviderCredentials(row.id, grant, { expected: latest._writeFence })).toBe(false);
    expect((await db.getProviderConnectionById(row.id)).accessToken).toBe("newer-access");
  });

  it("does not replay a scheduled Google token exchange as an immediate project probe", async () => {
    const row = await account("no-probe", { provider: "gemini-cli", projectId: "saved-project" });
    send.mockResolvedValueOnce(Response.json({ access_token: "google-next", expires_in: 3600 }));
    await scheduler.runBackgroundTokenRefreshTick();
    await new Promise(resolve => setImmediate(resolve));
    expect(send).toHaveBeenCalledOnce();
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({ accessToken: "google-next", projectId: "saved-project" });
  });

  it("records a verified token endpoint expiration, stops subsequent schedules and keeps its peer independent", async () => {
    const row = await account("revoked");
    const peer = await account("unrelated", { expiresAt: iso(6_000_000) });
    send.mockResolvedValueOnce(Response.json({ error: { code: "token_expired", type: "invalid_request_error" } }, { status: 401 }));
    diagnostics.expectError(expect.stringContaining("Failed to refresh token for codex"));
    await scheduler.runBackgroundTokenRefreshTick();
    vi.setSystemTime(now + 300_000);
    await scheduler.runBackgroundTokenRefreshTick();
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({ isActive: false, testStatus: "needs_reauth", refreshToken: row.refreshToken });
    expect(await db.getProviderConnectionById(peer.id)).toEqual(peer);
    expect(send).toHaveBeenCalledOnce();
  });
});

describe("Codex bulk imports preserve acquisition evidence", () => {
  it("accepts native and flat exports together and never starts the lifetime at import time", async () => {
    const response = await batch({ accounts: [
      nativeLogin("one", "2026-12-28T01:30:00+01:00"),
      { access_token: "private-flat", refresh_token: "private-fresh", expires_in: "3600.25", last_refresh: String((now - 60_000) / 1000) },
      { accessToken: "private-unknown", refreshToken: "private-unissued", expiresIn: 300 },
    ] });
    expect(response).toMatchObject({ success: 3, failed: 0 });
    expect(JSON.stringify(response)).not.toContain("private");
    const [native, flat, unknown] = await Promise.all(response.results.map(row => db.getProviderConnectionById(row.id)));
    expect(native).toMatchObject({ lastRefreshAt: iso(-5400_000), expiresAt: iso(7200_000), email: "shared@example.test",
      testStatus: "unknown", providerSpecificData: { chatgptAccountId: "one", chatgptPlanType: "pro" } });
    expect(flat).toMatchObject({ lastRefreshAt: iso(-60_000), expiresAt: iso(3540_250) });
    expect(unknown.lastRefreshAt).toBeUndefined();
    expect(unknown.expiresAt).toBeUndefined();
    expect(scheduler.selectConnectionsNeedingRefresh([native, flat, unknown])).toEqual([unknown]);
  });

  it("refuses conflicting proofs, workspaces, unsupported modes, local dates and incomplete native records without echoing credentials", async () => {
    const original = nativeLogin("known", iso(-100));
    const invalid = [
      { ...original, accessToken: "private-conflict" },
      { ...original, providerSpecificData: { chatgptAccountId: "other" } },
      { ...original, auth_mode: "apikey" },
      { ...original, last_refresh: "2026-12-01T00:00:00" },
      { ...original, last_refresh: iso(100) },
      { ...original, last_refresh: "2026-02-30T12:00:00Z" },
      { ...original, tokens: { ...original.tokens, refresh_token: null } },
      { accessToken: "private-invalid\nproof" },
    ];
    const response = await batch(invalid);
    expect(response).toMatchObject({ success: 0, failed: invalid.length });
    expect(JSON.stringify(response)).not.toContain("private");
    expect(await db.getProviderConnections()).toEqual([]);
    const malformed = await submit('{"accessToken":"private-unterminated');
    expect(malformed.status).toBe(400);
    expect(await malformed.text()).not.toContain("private");
  });

  it("does not resolve competing untimed grants by import order", async () => {
    const original = { email: "shared@example.test", account_id: "untimed", access_token: "access-a", refresh_token: "refresh-a" };
    const result = await batch([original, { ...original, access_token: "access-b", refresh_token: "refresh-b" }]);
    expect(result).toMatchObject({ success: 1, failed: 1, results: [{ ok: true }, { ok: false }] });
    expect(await db.getProviderConnectionById(result.results[0].id)).toMatchObject({ accessToken: "access-a", refreshToken: "refresh-a" });
  });

  it("accepts a newer complete same-workspace grant without moving operator settings, releasing holds or rewinding the proof", async () => {
    const saved = await account("workspace", { email: "shared@example.test", lastRefreshAt: iso(-5000),
      providerSpecificData: { chatgptAccountId: "one", proxyPoolId: "operator-pool", prefix: "unchanged" },
      testStatus: "unavailable", lastError: "quota", rateLimitedUntil: iso(300_000) });
    const next = nativeLogin("one", iso(-2000));
    const imported = await batch(next);
    expect(imported.results).toEqual([{ index: 0, ok: true, id: saved.id }]);
    const fresh = await db.getProviderConnectionById(saved.id);
    expect(fresh).toMatchObject({ refreshToken: next.tokens.refresh_token, lastRefreshAt: iso(-2000),
      providerSpecificData: { proxyPoolId: "operator-pool", prefix: "unchanged" }, testStatus: "unavailable", lastError: "quota",
      rateLimitedUntil: iso(300_000) });
    expect(fresh.credentialEpoch).not.toBe(saved.credentialEpoch);
    expect((await batch({ ...next, tokens: { ...next.tokens, refresh_token: "stale" }, last_refresh: iso(-4000) })).failed).toBe(1);
    expect(await db.getProviderConnectionById(saved.id)).toEqual(fresh);
    await db.updateProviderConnection(saved.id, { isActive: false, testStatus: "restricted", providerAccessFailure: "account_suspended" });
    expect((await batch({ ...next, tokens: { ...next.tokens, refresh_token: "replacement" }, last_refresh: iso(-1000) })).failed).toBe(1);
    expect(await db.getProviderConnectionById(saved.id)).toMatchObject({ refreshToken: next.tokens.refresh_token, isActive: false,
      testStatus: "restricted", providerAccessFailure: "account_suspended" });
  });
});
