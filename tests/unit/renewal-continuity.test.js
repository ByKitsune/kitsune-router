import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getCredentialExpiryMs, getCredentialLastRefreshMs, mergeRefreshedCredentials,
  refreshProviderCredentials, shouldRefreshCredentials,
} from "open-sse/services/oauthCredentialManager.js";
import {
  getAllAccessTokens, refreshClaudeOAuthToken, refreshCodexToken, refreshGoogleToken, refreshTokenByProvider,
} from "open-sse/services/tokenRefresh.js";
import { refreshAccessDecision } from "open-sse/services/providerAccess.js";
import { unconfirmedDelivery } from "open-sse/config/accountTransport.js";
import * as scheduler from "@/sse/services/backgroundTokenRefresh.js";
import claude from "@/lib/oauth/providers/claude.js";
import { captureExpectedDiagnostics } from "../helpers/expectedDiagnostics.js";

const send = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: send }));
const now = Date.parse("2026-12-27T00:00:00Z");
const iso = ms => new Date(now + ms).toISOString();
const credential = (id, patch = {}) => ({
  id, provider: "codex", authType: "oauth", isActive: true, accessToken: `${id}-access`, refreshToken: `${id}-proof`,
  lastRefreshAt: iso(-3600_000), expiresAt: iso(480_000), ...patch,
});
const accessJwt = exp => `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.fixture`;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(now);
  send.mockReset();
  vi.stubGlobal("fetch", () => { throw new Error("Unexpected network request"); });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("grant time and absolute deadlines", () => {
  it("stops repeated rotation under a fixed Codex session cap but remains due at the real expiry", async () => {
    const row = credential("capped");
    const bearer = accessJwt(now / 1000 + 480);
    send.mockResolvedValueOnce(Response.json({ access_token: bearer, refresh_token: "rotated-capped", expires_in: 86400 }));
    const updated = { ...row, ...await refreshProviderCredentials("codex", row) };
    expect(updated).toMatchObject({ accessToken: bearer, refreshToken: "rotated-capped", expiresIn: 480,
      expiresAt: iso(480_000), lastRefreshAt: iso(0) });
    vi.setSystemTime(now + 450_000);
    expect(shouldRefreshCredentials("codex", updated)).toBe(false);
    expect(scheduler.selectConnectionsNeedingRefresh([updated])).toEqual([]);
    expect(shouldRefreshCredentials("codex", { ...updated, refreshToken: "replacement-proof" })).toBe(true);
    vi.setSystemTime(now + 480_000);
    expect(shouldRefreshCredentials("codex", updated)).toBe(true);
    expect(scheduler.selectConnectionsNeedingRefresh([updated])).toEqual([updated]);
    expect(send).toHaveBeenCalledOnce();
  });

  it("does not use an ID token expiry to prolong a bearer or restart a cached grant's clock", async () => {
    const row = credential("late");
    send.mockResolvedValueOnce(Response.json({ access_token: "late-new", refresh_token: "late-rotated", id_token: accessJwt(now / 1000 + 9000),
      expires_in: 1200, expires_at: (now + 240_000) / 1000 }));
    const first = await refreshProviderCredentials("codex", row);
    vi.setSystemTime(now + 180_000);
    const late = await Promise.all(Array.from({ length: 10 }, () => refreshProviderCredentials("codex", row)));
    for (const result of late) expect(result).toEqual(first);
    expect(first).toMatchObject({ expiresAt: iso(240_000), expiresIn: 240, lastRefreshAt: iso(0) });
    vi.setSystemTime(now + 240_000);
    expect(await refreshProviderCredentials("codex", row)).toBeNull();
    await expect(refreshCodexToken(row.refreshToken, null, { proxyPoolId: "new-route" }))
      .rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    expect(send).toHaveBeenCalledOnce();
    send.mockResolvedValueOnce(Response.json({ access_token: "another-bearer", expires_in: 3600 }));
    expect(await refreshProviderCredentials("codex", { ...row, ...first })).toMatchObject({ accessToken: "another-bearer" });
    expect(JSON.parse(send.mock.calls[1][1].body).refresh_token).toBe("late-rotated");
  });

  it("does not attach a cached rotation to an identical-looking registration after import", async () => {
    const row = credential("before-import");
    const selected = generation => ({ ...row, _writeFence: { connection: row, importRevision: generation } });
    send.mockResolvedValueOnce(Response.json({ access_token: "after-import", refresh_token: "spent", expires_in: 3600 }));
    await refreshProviderCredentials("codex", selected(1));
    vi.setSystemTime(now + 20_000);
    await expect(refreshProviderCredentials("codex", selected(2))).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    expect(send).toHaveBeenCalledOnce();
  });

  it("does not stamp no-ops, missing credentials, or a service-only exchange as fresh OAuth", async () => {
    const row = credential("same");
    for (const grant of [{}, { accessToken: " " }, { expiresIn: 600 }, { refreshToken: row.refreshToken }, { ...row }]) {
      expect(mergeRefreshedCredentials("codex", row, grant)).toBeNull();
    }
    expect(mergeRefreshedCredentials("github", row, { accessToken: row.accessToken, refreshToken: row.refreshToken,
      copilotToken: "new-service", copilotTokenExpiresAt: now / 1000 + 900 })).toEqual({
      copilotToken: "new-service", copilotTokenExpiresAt: now / 1000 + 900,
    });
    expect(mergeRefreshedCredentials("codex", row, { accessToken: row.accessToken, refreshToken: "new-proof", expiresIn: 3600 }))
      .toMatchObject({ refreshToken: "new-proof", expiresAt: row.expiresAt, expiresIn: 480 });
    send.mockResolvedValueOnce(Response.json({ access_token: row.accessToken, expires_in: 3600 }));
    expect(await refreshProviderCredentials("codex", row)).toBeNull();
    vi.setSystemTime(now + 120_000);
    expect(shouldRefreshCredentials("codex", row)).toBe(false);
    expect(shouldRefreshCredentials("codex", row, now + 480_000)).toBe(true);
  });

  it("uses the original native issuance for relative lifetimes and never an unrelated edit time", () => {
    for (const row of [{ last_refresh: iso(-1000) }, { providerSpecificData: { last_refresh: String((now - 1000) / 1000) } }]) {
      expect(getCredentialLastRefreshMs(row)).toBe(now - 1000);
      expect(getCredentialExpiryMs({ ...row, expiresIn: 60 })).toBe(now + 59_000);
    }
    expect(getCredentialExpiryMs({ updatedAt: iso(-100), expiresIn: 60 })).toBeNull();
  });

  it("records Claude proof lifetime separately; an omitted or longer grant cannot push out the end of login", async () => {
    const login = claude.mapTokens({ access_token: "old-claude", refresh_token: "claude-ends", expires_in: 3600,
      refresh_token_expires_in: "600.25", organization: { organization_type: "claude_max" } });
    expect(login).toMatchObject({ lastRefreshAt: iso(0), providerSpecificData: {
      refreshTokenExpiresAt: iso(600_250), organizationType: "claude_max",
    } });
    send.mockResolvedValueOnce(Response.json({ access_token: "new-claude", refresh_token: "next-claude", expires_in: 3600,
      refresh_token_expires_at: iso(10_000_000) }))
      .mockResolvedValueOnce(Response.json({ access_token: "last-claude", expires_in: 1200 }));
    vi.setSystemTime(now + 60_000);
    const first = { ...login, ...await refreshProviderCredentials("claude", login) };
    const current = { ...first, ...await refreshProviderCredentials("claude", first) };
    expect(current.providerSpecificData).toEqual(login.providerSpecificData);
    expect(current.expiresAt).toBe(iso(1260_000));
    vi.setSystemTime(now + 600_250);
    expect(await refreshTokenByProvider("claude", current)).toBeNull();
    expect(shouldRefreshCredentials("claude", current, now + 1_300_000)).toBe(false);
    expect(send).toHaveBeenCalledTimes(2);
    for (const invalid of [0, -1, {}, "verbose", "1e500"]) {
      expect(claude.mapTokens({ access_token: "new-login", refresh_token: "replacement", refresh_token_expires_in: invalid }))
        .not.toHaveProperty("providerSpecificData.refreshTokenExpiresAt");
    }
  });

  it("uses Cline's JSON contract for ClinePass OAuth, without renewing a ClinePass key", async () => {
    const row = credential("cline-pass", { provider: "clinepass" });
    send.mockResolvedValueOnce(Response.json({ data: { accessToken: "new-cline", expiresAt: iso(90_000), expiresIn: 999 } }));
    const result = await refreshProviderCredentials(row.provider, row);
    expect(result).toMatchObject({ accessToken: "new-cline", expiresAt: iso(90_000), expiresIn: 90 });
    expect(JSON.parse(send.mock.calls[0][1].body)).toEqual({ refreshToken: row.refreshToken, grantType: "refresh_token", clientType: "extension" });
    expect(await refreshProviderCredentials(row.provider, { ...row, authType: "apikey" })).toBeNull();
    expect(send).toHaveBeenCalledOnce();
  });
});

describe("grant failures do not manufacture health", () => {
  it("never renews a revoked setup token, a saved hold or a non-refreshing credential on a sibling activation", async () => {
    const setup = credential("setup", { provider: "claude", refreshToken: "", expiresAt: iso(-1), testStatus: "needs_reauth" });
    const ordinary = credential("eligible", { provider: "claude", expiresAt: iso(-1) });
    const inactive = credential("inactive", { provider: "zed", expiresAt: iso(-1) });
    expect(scheduler.selectConnectionsNeedingRefresh([setup, ordinary, inactive])).toEqual([ordinary]);
    expect(await refreshProviderCredentials("claude", { refreshToken: "held-proof", claudeAccessFailure: "claude_account_on_hold" })).toBeNull();
    expect(await refreshTokenByProvider("codex", { ...ordinary, testStatus: "restricted" })).toBeNull();
    expect(await refreshTokenByProvider("claude", setup)).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("requires an explicit first-party Codex 401 token_expired at the grant endpoint", async () => {
    const expired = { error: { type: "invalid_request_error", code: "token_expired" } };
    send.mockResolvedValueOnce(Response.json(expired, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ error: { message: "token_expired" } }, { status: 401 }))
      .mockResolvedValueOnce(Response.json(expired, { status: 503 }))
      .mockResolvedValueOnce(Response.json(expired, { status: 401 }));
    const rejected = await refreshCodexToken("expired-codex");
    expect(refreshAccessDecision("codex", rejected)).toMatchObject({ noReplay: true, status: 401 });
    expect(await refreshCodexToken("quoted-codex")).toBeNull();
    expect(await refreshCodexToken("unavailable-codex")).toBeNull();
    expect(await refreshClaudeOAuthToken("unchanged-claude")).toBeNull();
  });

  it("stops an explicitly invalidated Codex refresh proof, not a misconfigured client or a quoted example", async () => {
    send.mockResolvedValueOnce(Response.json({ error: "token_invalidated" }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ error: "invalid_client", error_description: "token_invalidated" }, { status: 400 }));
    const result = await refreshCodexToken("invalidated-proof");
    expect(refreshAccessDecision("codex", result)).toMatchObject({ status: 401, noReplay: true });
    vi.setSystemTime(now + 60_000);
    expect(await refreshCodexToken("invalidated-proof")).toEqual(result);
    expect(await refreshCodexToken("wrong-client")).toBeNull();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("excludes rejected or expired results from a bulk token lookup without overwriting a good sibling", async () => {
    send.mockResolvedValueOnce(Response.json({ access_token: "fresh-sibling", expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ access_token: "expired-sibling", expires_at: iso(-100) }));
    const rows = [credential("fresh"), credential("bad"), credential("expired"),
      credential("held", { provider: "claude", claudeAccessFailure: "claude_account_on_hold" })];
    expect(await getAllAccessTokens({ connections: rows })).toMatchObject({ codex: { accessToken: "fresh-sibling" } });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it.each([429, 503, "network"])("backs off %s without a Retry-After, independently of a replacement proof", async failure => {
    const proof = `transient-${failure}`;
    if (failure === "network") send.mockRejectedValueOnce(new TypeError("connection refused before sending", { cause: { code: "ECONNREFUSED" } }));
    else send.mockResolvedValueOnce(new Response(null, { status: failure }));
    send.mockImplementation(async () => Response.json({ access_token: "next", expires_in: 300 }));
    expect(await refreshClaudeOAuthToken(proof)).toBeNull();
    vi.setSystemTime(now + 29_999);
    expect(await refreshClaudeOAuthToken(proof)).toBeNull();
    expect(await refreshClaudeOAuthToken(`${proof}-replacement`)).toMatchObject({ accessToken: "next" });
    vi.setSystemTime(now + 30_000);
    expect(await refreshClaudeOAuthToken(proof)).toMatchObject({ accessToken: "next" });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("lets a reusable Google proof recover after a malformed response and a transient cooldown", async () => {
    const renew = () => refreshGoogleToken("reusable", "fixture-client", "fixture-client-secret");
    send.mockResolvedValueOnce(new Response("{", { headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(Response.json({ access_token: "google-recovered", expires_in: 120 }));
    expect(await renew()).toBeNull();
    vi.setSystemTime(now + 30_000);
    expect(await renew()).toMatchObject({ accessToken: "google-recovered", refreshToken: "reusable" });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("does not replay an ambiguous POST or partial 200 after the result-cache period", async () => {
    send.mockRejectedValueOnce(unconfirmedDelivery()).mockResolvedValueOnce(new Response('{"access_token":"partial"', {
      headers: { "content-type": "application/json" },
    }));
    for (const delta of [0, 600_000]) {
      vi.setSystemTime(now + delta);
      await expect(refreshCodexToken("ambiguous")).rejects.toMatchObject({ code: "UPSTREAM_DELIVERY_UNCONFIRMED" });
      expect(await refreshCodexToken("incomplete")).toBeNull();
    }
    for (const proof of ["incomplete", "ambiguous"]) {
      await expect(refreshCodexToken(proof, null, { proxyPoolId: "different" }))
        .rejects.toMatchObject({ code: "UPSTREAM_DELIVERY_UNCONFIRMED" });
    }
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe("scheduled admission", () => {
  it("warns once per confirmed Claude login deadline, not per refresh or a guessed sign-in age", async () => {
    const diagnostics = captureExpectedDiagnostics();
    const window = 3 * 86_400_000;
    const active = credential("ending", { provider: "claude", expiresAt: iso(86_400_000),
      providerSpecificData: { refreshTokenExpiresAt: iso(window + 1000) } });
    const absent = credential("unknown-end", { provider: "claude", expiresAt: iso(86_400_000) });
    const loadConnections = async () => [active, absent, { ...active, id: "held", testStatus: "restricted" }];
    const refreshConnection = vi.fn();
    const tick = () => scheduler.runBackgroundTokenRefreshTick({ loadConnections, refreshConnection });
    try {
      await tick();
      vi.setSystemTime(now + 1000);
      diagnostics.expectWarn(expect.stringContaining(`{"id":"ending","expiresAt":"${iso(window + 1000)}"}`));
      await tick();
      active.accessToken = "rotated-with-the-same-deadline";
      await tick();
      expect(refreshConnection).not.toHaveBeenCalled();
    } finally {
      diagnostics.verify();
    }
  });

  it("spreads simultaneous expiry deterministically without moving the interactive lead", () => {
    const rows = Array.from({ length: 32 }, (_, i) => credential(`idle-${i}`, { expiresAt: iso(35 * 60_000) }));
    expect(scheduler.selectConnectionsNeedingRefresh(rows)).toEqual([]);
    vi.stubEnv("KITSUNE_ROUTER_BACKGROUND_REFRESH_JITTER_SECONDS", "600");
    const due = scheduler.selectConnectionsNeedingRefresh(rows);
    expect(due.length).toBeGreaterThan(0);
    expect(due.length).toBeLessThan(rows.length);
    expect(scheduler.selectConnectionsNeedingRefresh(rows.toReversed())).toEqual(due.toReversed());
    expect(due.some(row => shouldRefreshCredentials(row.provider, row))).toBe(false);
  });

  it("paces scheduled grants, interrupts waiting slots on cancellation and never starts a cancelled tick", async () => {
    vi.stubEnv("KITSUNE_ROUTER_BACKGROUND_REFRESH_MAX_PER_MINUTE", "60");
    const caller = new AbortController();
    const started = [];
    const loadConnections = vi.fn(async () => Array.from({ length: 10 }, (_, i) => credential(`queue-${i}`)));
    const deps = { signal: caller.signal, loadConnections, refreshConnection: async () => { started.push(Date.now()); } };
    const tick = scheduler.runBackgroundTokenRefreshTick(deps);
    await vi.advanceTimersByTimeAsync(999);
    expect(started).toEqual([now]);
    await vi.advanceTimersByTimeAsync(1001);
    expect(started).toEqual([now, now + 1000, now + 2000]);
    caller.abort(new Error("stop background admissions"));
    await tick;
    await scheduler.runBackgroundTokenRefreshTick(deps);
    expect(loadConnections).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect(started).toEqual([now, now + 1000, now + 2000]);
  });
});
