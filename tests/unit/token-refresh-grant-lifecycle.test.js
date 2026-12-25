import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const network = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: network }));

import { getAllAccessTokens, refreshCodexToken, refreshGoogleToken, refreshTokenByProvider } from "open-sse/services/tokenRefresh.js";
import { getCredentialExpiryMs, getCredentialLastRefreshMs, refreshProviderCredentials, shouldRefreshCredentials } from "open-sse/services/oauthCredentialManager.js";
import { selectConnectionsNeedingRefresh } from "@/sse/services/backgroundTokenRefresh.js";
import { CodexExecutor } from "open-sse/executors/codex.js";

const now = Date.parse("2026-12-25T12:00:00.000Z");
const day = 24 * 60 * 60 * 1000;
const issued = now - 4 * day;
const row = { provider: "codex", authType: "oauth", isActive: true, expiresAt: now + 6 * day, refreshToken: "fixture-renewal" };
const codex = new CodexExecutor();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  network.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("scheduled, passive and interactive credential age", () => {
  it.each([
    ["immediately before four days", { lastRefreshAt: `${issued / 1000}.001` }, false],
    ["exactly four days", { lastRefreshAt: `${issued}.0` }, true],
    ["after four days", { lastRefreshAt: new Date(issued - 1).toISOString() }, true],
    ["missing issuance, with a refresh proof", {}, true],
    ["missing issuance and no proof", { refreshToken: undefined }, false],
    ["disabled", { isActive: false }, false],
    ["rejected", { testStatus: "needs_reauth" }, false],
    ["restricted", { testStatus: "restricted" }, false],
    ["API key with obsolete grant fields", { authType: "api_key", expiresAt: now - 1 }, false],
  ])("agrees on a long-lived Codex import: %s", (_name, changes, due) => {
    const input = { ...row, ...changes };
    expect(shouldRefreshCredentials("codex", input, now)).toBe(due);
    expect(codex.needsRefresh(input)).toBe(due);
    expect(selectConnectionsNeedingRefresh([input], now)).toEqual(due ? [input] : []);
  });

  it("keeps the ten-minute request lead separate from the scheduler's thirty minutes", () => {
    const input = { ...row, lastRefreshAt: now - day, expiresAt: now + 12 * 60_000 };
    expect(codex.needsRefresh(input)).toBe(false);
    expect(selectConnectionsNeedingRefresh([input], now)).toEqual([input]);
    vi.setSystemTime(now + 2 * 60_000 + 1);
    expect(codex.needsRefresh(input)).toBe(true);
  });

  it("does not continually rotate short-lived Claude grants, but still renews after standby", () => {
    const input = { ...row, provider: "claude", lastRefreshAt: now, expiresAt: now + 3_600_000, expiresIn: 3600 };
    expect(shouldRefreshCredentials(input.provider, input, now)).toBe(false);
    expect(selectConnectionsNeedingRefresh([input], now)).toEqual([]);
    expect(shouldRefreshCredentials(input.provider, input, now + 3_600_001)).toBe(true);
    expect(selectConnectionsNeedingRefresh([input], now + 3_600_001)).toEqual([input]);
  });

  it("does not enqueue disallowed Google credentials even when expired", () => {
    vi.stubEnv("KITSUNE_OFFICIAL_AGENT_ONLY", "1");
    vi.stubEnv("KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED", "");
    const input = { ...row, provider: "antigravity", expiresAt: now - 1 };
    expect(shouldRefreshCredentials(input.provider, input, now)).toBe(false);
    expect(selectConnectionsNeedingRefresh([input], now)).toEqual([]);
  });

  it("anchors fractional lifetimes only to a real issuance timestamp, across legacy epoch units", () => {
    const timestamp = now - 3_600_000 + 500;
    for (const value of [String(timestamp / 1000), timestamp, `${timestamp}000`, `${timestamp}000000`]) {
      const input = { lastRefreshAt: value, expiresIn: "3600.25" };
      expect(getCredentialLastRefreshMs(input)).toBe(timestamp);
      expect(getCredentialExpiryMs(input)).toBe(now + 750);
      expect(shouldRefreshCredentials("kiro", input, now)).toBe(true);
    }
    expect(getCredentialExpiryMs({ expiresIn: "3600.25" })).toBeNull();
    for (const value of [false, [123], {}, -1, "-1", "0x10", "Infinity", "1e309", "2026-02-30T00:00:00Z", "9999999999999999999999999999999"]) {
      expect(getCredentialLastRefreshMs({ lastRefreshAt: value })).toBeNull();
      expect(getCredentialExpiryMs({ expiresAt: value, tokenExpiresAt: now + 1 })).toBe(now + 1);
    }
  });
});

describe("one grant per proof and route", () => {
  it("keeps a cached short-lived grant anchored to acquisition and each subscriber's ID token", async () => {
    const credentials = { ...row, connectionId: "same-account", refreshToken: "fixture-short" };
    network.mockResolvedValueOnce(Response.json({ access_token: "renewed", refresh_token: "rotated", expires_in: "25.375" }));
    const first = await refreshProviderCredentials("codex", { ...credentials, idToken: "first-id" });
    vi.setSystemTime(now + 5_000);
    const second = await refreshProviderCredentials("codex", { ...credentials, idToken: "second-id" });
    expect(first).toMatchObject({ idToken: "first-id", expiresIn: 25.375, expiresAt: new Date(now + 25_375).toISOString() });
    expect(second).toEqual({ ...first, idToken: "second-id" });
    expect(network).toHaveBeenCalledOnce();
  });

  it("never hands a replacement proof the previous registration's in-flight access or ID token", async () => {
    const pending = Promise.withResolvers();
    const entered = Promise.withResolvers();
    network.mockImplementationOnce(() => { entered.resolve(); return pending.promise; })
      .mockResolvedValueOnce(Response.json({ access_token: "replacement", expires_in: 3600 }));
    const credentials = { ...row, connectionId: "same-registration-id", refreshToken: "previous-proof", idToken: "previous-id" };
    const first = refreshProviderCredentials("codex", credentials);
    await entered.promise;
    const next = refreshProviderCredentials("codex", { ...credentials, refreshToken: "replacement-proof", idToken: "replacement-id" });
    pending.resolve(Response.json({ access_token: "previous", expires_in: 3600 }));
    expect(await first).toMatchObject({ accessToken: "previous", idToken: "previous-id" });
    expect(await next).toMatchObject({ accessToken: "replacement", idToken: "replacement-id" });
    expect(network.mock.calls.map(([, request]) => JSON.parse(request.body).refresh_token)).toEqual(["previous-proof", "replacement-proof"]);
  });

  it("retains the regional client binding and distinct transport of each bulk renewal", async () => {
    network.mockResolvedValueOnce(Response.json({ access_token: "codex-access", expires_in: "3600.5" }))
      .mockResolvedValueOnce(Response.json({ accessToken: "kiro-access", expiresIn: 3600 }));
    const strict = { connectionProxyEnabled: true, connectionProxyUrl: "http://proxy.invalid:8080", strictProxy: true };
    const regional = { connectionProxyPoolId: "kiro-pool", vercelRelayUrl: "https://relay.invalid/", strictProxy: true };
    const result = await getAllAccessTokens({ connections: [
      { ...row, providerSpecificData: strict },
      { ...row, provider: "kiro", refreshToken: "regional-proof", providerSpecificData: { ...regional,
        clientId: "regional-client", clientSecret: "synthetic-client-proof", region: "eu-west-1", profileArn: "fixture-profile" } },
      { ...row, provider: "claude", isActive: false },
    ] });
    expect(result).toMatchObject({ codex: { accessToken: "codex-access", expiresIn: 3600.5 }, kiro: { accessToken: "kiro-access" } });
    expect(network.mock.calls[0][2]).toMatchObject(strict);
    expect(network.mock.calls[1][0]).toBe("https://oidc.eu-west-1.amazonaws.com/token");
    expect(network.mock.calls[1][2]).toMatchObject({ proxyPoolId: "kiro-pool", strictProxy: true, vercelRelayUrl: regional.vercelRelayUrl });
    expect(network).toHaveBeenCalledTimes(2);
  });

  it("partitions automatic credential locks by their carried routing policy and surfaces local routing failures", async () => {
    const blocked = new Error("[ProxyFetch] Configured proxy unavailable; direct egress is disabled");
    network.mockImplementation(async (_url, _init, policy) => {
      if (policy?.proxyPoolId === "down") throw blocked;
      return Response.json({ access_token: "direct", expires_in: 3600 });
    });
    const credentials = { ...row, connectionId: "route-carrier", refreshToken: "route-proof" };
    const routed = { ...credentials, providerSpecificData: { proxyPoolId: "down", strictProxy: true } };
    const direct = refreshProviderCredentials("codex", credentials);
    await expect(refreshProviderCredentials("codex", routed)).rejects.toThrow("different route");
    expect((await direct).accessToken).toBe("direct");
    expect(network).toHaveBeenCalledOnce();
    // The first exchange did not rotate. A later independent renewal must use
    // the selected strict pool and cannot inherit the direct result.
    await expect(refreshProviderCredentials("codex", routed)).rejects.toBe(blocked);
    expect(network).toHaveBeenCalledTimes(2);
  });

  it("refuses to erase an account's required pool even when given an explicit direct policy", async () => {
    const input = { ...row, providerSpecificData: { proxyPoolId: "private", strictProxy: true } };
    await expect(refreshTokenByProvider("codex", input, null, { connectionProxyEnabled: false })).rejects.toThrow("[ProxyFetch]");
    expect(network).not.toHaveBeenCalled();
  });

  it.each(["AWS", "social"])("keeps Kiro %s fetch failures and malformed bodies out of callers and logs", async branch => {
    const proof = `kiro-private-${branch}`;
    const log = { error: vi.fn() };
    const providerSpecificData = branch === "AWS" ? { clientId: "fixture-client", clientSecret: "fixture-secret" } : {};
    network.mockRejectedValueOnce(new TypeError(`network failure: ${proof}`))
      .mockResolvedValueOnce(new Response(`invalid token: ${proof}`));
    for (const suffix of ["network", "malformed"]) {
      expect(await refreshTokenByProvider("kiro", { refreshToken: `${proof}-${suffix}`, providerSpecificData }, log)).toBeNull();
    }
    expect(network).toHaveBeenCalledTimes(2);
    expect(log.error.mock.calls.map(([, , detail]) => detail.error)).toEqual(["TypeError", "SyntaxError"]);
    expect(JSON.stringify(log.error.mock.calls)).not.toContain(proof);
  });

  it.each([429, 503])("respects a %s grant Retry-After beyond the ordinary result cache without suppressing a new proof", async status => {
    const proof = `throttled-${status}`;
    network.mockResolvedValueOnce(Response.json({ error: "server_error", error_description: "quoted invalid_grant" }, {
      status, headers: { "retry-after": "90" },
    })).mockImplementation(async () => Response.json({ access_token: "available", expires_in: 3600 }));
    expect(await refreshCodexToken(proof)).toBeNull();
    vi.setSystemTime(now + 60_000);
    expect(await refreshCodexToken(proof)).toBeNull();
    expect((await refreshCodexToken(`${proof}-replacement`)).accessToken).toBe("available");
    vi.setSystemTime(now + 90_000);
    expect((await refreshCodexToken(proof)).accessToken).toBe("available");
    expect(network).toHaveBeenCalledTimes(3);
  });

  it("defers Google refresh until the HTTP-date deadline without acquiring an empty bearer", async () => {
    const renew = () => refreshGoogleToken("google-backoff", "fixture-client", "fixture-secret");
    network.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "retry-after": new Date(now + 45_000).toUTCString() } }))
      .mockResolvedValueOnce(Response.json({ access_token: "", expires_in: 3600 }));
    expect(await renew()).toBeNull();
    vi.setSystemTime(now + 44_999);
    expect(await renew()).toBeNull();
    expect(network).toHaveBeenCalledOnce();
    vi.setSystemTime(now + 45_000);
    expect(await renew()).toBeNull();
    expect(network).toHaveBeenCalledTimes(2);
  });

  it("recognizes invalid_refresh_token without trusting arbitrary HTTP error descriptions or poisoning new sign-ins", async () => {
    network.mockResolvedValueOnce(Response.json({ error: "server_error", error_description: "invalid_grant" }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ error: { code: "invalid_refresh_token" } }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ access_token: "replacement", expires_in: 3600 }));
    expect(await refreshCodexToken("quoted-diagnostic")).toBeNull();
    const denied = await refreshCodexToken("terminal-proof");
    expect(denied).toEqual({ error: "unrecoverable_refresh_error", code: "invalid_refresh_token" });
    vi.setSystemTime(now + 5 * 60_000);
    expect(await refreshCodexToken("terminal-proof")).toEqual(denied);
    expect((await refreshCodexToken("fresh-proof")).accessToken).toBe("replacement");
    expect(network).toHaveBeenCalledTimes(3);
  });

  it("rejects malformed success grants and retains Google's stricter positive-lifetime contract", async () => {
    network.mockResolvedValueOnce(Response.json({ access_token: "", refresh_token: "unusable" }))
      .mockResolvedValueOnce(Response.json({ access_token: "renewed", refresh_token: {} }))
      .mockResolvedValueOnce(Response.json({ error: "invalid_grant", access_token: "unusable" }))
      .mockResolvedValueOnce(Response.json({ access_token: "renewed", expires_in: "1e100" }))
      .mockResolvedValueOnce(Response.json({ access_token: "renewed", expires_in: "3600.75" }));
    expect(await refreshCodexToken("blank-access")).toBeNull();
    expect(await refreshTokenByProvider("claude", { refreshToken: "bad-rotation" })).toBeNull();
    expect(await refreshCodexToken("error-body")).toBeNull();
    expect(await refreshGoogleToken("invalid-lifetime", "fixture-client", "fixture-secret")).toBeNull();
    expect(await refreshGoogleToken("valid-lifetime", "fixture-client", "fixture-secret")).toMatchObject({ expiresIn: 3600.75 });
  });
});
