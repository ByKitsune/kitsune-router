import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FETCH_CONNECT_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { PROVIDERS } from "open-sse/config/providers.js";
import { unmarkedManagedRelayDenials } from "open-sse/config/managedRelay.js";
import { refreshProviderCredentials } from "open-sse/services/oauthCredentialManager.js";
import { refreshAccessDecision } from "open-sse/services/providerAccess.js";
import {
  refreshClaudeOAuthToken, refreshCodexToken, refreshCopilotToken, refreshGoogleToken, refreshKiroToken,
  refreshTokenByProvider, refreshWithRetry,
} from "open-sse/services/tokenRefresh.js";
import { readClaudeOAuthError } from "open-sse/utils/oauthDiagnostics.js";

const send = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: send }));
// Exercise the legacy grant reader without enabling the hidden provider.
vi.mock("open-sse/config/providers.js", async original => {
  const actual = await original();
  return { ...actual, PROVIDER_OAUTH: {
    ...actual.PROVIDER_OAUTH, trae: { exchangeTokenUrl: "https://synthetic-trae.invalid/token", clientId: "legacy-client" },
  } };
});

const canary = "synthetic-private-grant-data";
const content = { "content-type": "application/json" };
const grant = { access_token: "fresh-access", refresh_token: "new-rotation", expires_in: 105.75 };
const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const logs = log => JSON.stringify(Object.values(log).flatMap(method => method.mock.calls));
const rejected = { error: "unrecoverable_refresh_error", code: "invalid_grant", providerAccessFailure: "credential_reauthentication" };
const policy = (reason, domain = "cloudcode-pa.googleapis.com") => ({ error: {
  code: 403, status: "PERMISSION_DENIED", details: [{
    "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain, reason,
    metadata: { validation_url: `https://example.invalid/?token=${canary}` },
  }],
} });
const malformedBytes = value => Buffer.concat([
  Buffer.from('{"unused":"'), Buffer.from([0xff]), Buffer.from(`",${JSON.stringify(value).slice(1)}`),
]);

beforeEach(() => {
  send.mockReset();
  vi.stubEnv("KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED", "antigravity,gemini-cli");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("token endpoint document integrity", () => {
  it.each([
    ["codex", grant], ["claude", grant], ["antigravity", grant], ["gemini-cli", grant],
    ["iflow", grant], ["kimi", grant], ["github", grant],
    ["cline", { data: { accessToken: "fresh", refreshToken: "rotated", expiresIn: 300 } }],
    ["kiro", { accessToken: "fresh", refreshToken: "rotated", profileArn: "verified-profile" }],
    ["codebuddy-cn", { code: 0, data: { accessToken: "fresh" } }],
    ["codebuddy-intl", { code: 0, data: { accessToken: "fresh" } }],
    ["trae", { Result: { AccessToken: "fresh", RefreshToken: "rotated" } }],
    ["copilot", { token: "fresh", expires_at: 2000000000 }],
  ])("does not repair invalid UTF-8 into a usable %s grant", async (provider, body) => {
    const log = logger();
    send.mockResolvedValueOnce(new Response(malformedBytes({ ...body, private: canary }), { headers: content }));
    const proof = `broken-${provider}`;
    const result = provider === "copilot" ? await refreshCopilotToken(proof, log)
      : await refreshTokenByProvider(provider, { refreshToken: proof }, log);
    expect(result).toBeNull();
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][1].redirect).toBe("error");
    expect(logs(log)).not.toContain(canary);
  });

  it.each([
    ["a partial response", { status: 206 }],
    ["an accepted job, not a complete grant", { status: 202 }],
    ["a range", { headers: { "content-range": "bytes 0-99/200" } }],
    ["a declared extra byte", { headers: { "content-length": String(JSON.stringify(grant).length + 1) } }],
    ["an invalid declared length", { headers: { "content-length": "12.5" } }],
    ["an identity length mismatch", { headers: { "content-length": "1", "content-encoding": "identity" } }],
    ["an HTML envelope", { headers: { "content-type": "text/html" } }],
    ["a challenge marked as a successful JSON grant", { headers: { "cf-mitigated": "challenge" } }],
  ])("rejects %s before credentials reach persistence", async (label, options) => {
    send.mockResolvedValueOnce(Response.json(grant, options));
    expect(await refreshProviderCredentials("codex", { refreshToken: `bad-envelope-${label.replaceAll(" ", "-")}` })).toBeNull();
    expect(send).toHaveBeenCalledOnce();
  });

  it("accepts a complete split UTF-8 document with a compressed wire length and preserves an omitted proof", async () => {
    const data = Buffer.from(JSON.stringify({ description: "測試", access_token: "acquired", expires_in: "60.25" }));
    const offset = data.indexOf("測") + 1;
    send.mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) {
      controller.enqueue(data.subarray(0, offset));
      controller.enqueue(data.subarray(offset));
      controller.close();
    } }), { headers: { ...content, "content-length": "22", "content-encoding": "gzip" } }));
    expect(await refreshClaudeOAuthToken("kept-proof")).toEqual({ accessToken: "acquired", refreshToken: "kept-proof", expiresIn: 60.25 });
  });

  it("bounds actual decoded bytes and does not wait for cancellation acknowledgment", async () => {
    const cancel = vi.fn(() => new Promise(() => {}));
    const response = new Response(new ReadableStream({ start(controller) {
      controller.enqueue(Buffer.from(JSON.stringify(grant)));
      controller.enqueue(new Uint8Array(65_537).fill(32));
    }, cancel }), { headers: { ...content, "content-encoding": "gzip", "content-length": "1024" } });
    send.mockResolvedValueOnce(response);
    expect(await refreshGoogleToken("large-proof", "adc-profile", "adc-secret")).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
    expect(response.body.locked).toBe(false);
  });

  it.each([
    ["codex", { ...grant, token_type: "Basic" }],
    ["claude", { ...grant, access_token: "echoed-claude" }],
    ["iflow", { ...grant, access_token: grant.refresh_token }],
    ["codebuddy-intl", { code: 0, data: { accessToken: "fresh", error: "invalid_grant" } }],
    ["trae", { Result: { AccessToken: "fresh", Error: { message: canary } } }],
  ])("refuses conflicting %s success credentials", async (provider, body) => {
    send.mockResolvedValueOnce(Response.json(body));
    expect(await refreshTokenByProvider(provider, { refreshToken: `echoed-${provider}` })).toBeNull();
    expect(send).toHaveBeenCalledOnce();
  });
});

describe("trusted grant failure evidence", () => {
  it.each(["antigravity", "gemini-cli", "kimi", "iflow", "github", "kiro", "cline"])('%s: stops a rejected grant at the same proof and allows a replacement', async provider => {
    vi.useFakeTimers();
    const proof = `credential-${provider}`;
    send.mockResolvedValueOnce(Response.json({ error: "invalid_grant", error_description: canary }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ accessToken: "replacement", profileArn: "registered", ...grant }));
    const log = logger();
    const renew = (refreshToken = proof) => refreshProviderCredentials(provider, { refreshToken }, log);
    const denied = await refreshWithRetry(() => renew(), 3, log);
    expect(denied).toEqual(rejected);
    expect(refreshAccessDecision(provider, denied)).toMatchObject({ status: 401, noReplay: true });
    vi.advanceTimersByTime(60_000);
    expect(await renew()).toEqual(rejected);
    expect(send).toHaveBeenCalledOnce();
    expect((await renew(`${proof}-replacement`)).accessToken).toBeTruthy();
    expect(send).toHaveBeenCalledTimes(2);
    expect(logs(log)).not.toContain(canary);
  });

  it.each(["ACCOUNT_SUSPENDED", "VALIDATION_REQUIRED", "TOS_VIOLATION"])('binds trusted %s metadata only to a Code Assist profile', async reason => {
    const log = logger();
    const token = `google-account-${reason}`;
    send.mockImplementation(async () => Response.json(policy(reason), { status: 403 }));
    const denied = await refreshTokenByProvider("antigravity", { refreshToken: token }, log);
    expect(denied).toEqual({ error: "unrecoverable_refresh_error", code: "upstream_account_policy_denied", providerAccessFailure: reason });
    expect(refreshAccessDecision("antigravity", denied)).toMatchObject({ status: 403, noReplay: true });
    expect(await refreshGoogleToken(token, "independent-adc", "adc-secret", log)).toBeNull();
    expect(send).toHaveBeenCalledTimes(2);
    expect(logs(log)).not.toContain(canary);
  });

  it("keeps explicit Codex token and account denials distinct, with no replay of a rejected proof", async () => {
    vi.useFakeTimers();
    send.mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ error: { code: "workspace_deactivated", message: canary } }, { status: 403 }));
    const failed = await refreshCodexToken("codex-rejected-proof");
    expect(failed).toEqual({ error: "unrecoverable_refresh_error", code: "invalid_grant" });
    vi.advanceTimersByTime(180_000);
    expect(await refreshCodexToken("codex-rejected-proof")).toEqual(failed);
    expect(send).toHaveBeenCalledOnce();
    const account = await refreshCodexToken("codex-held-proof");
    expect(account).toEqual({ error: "unrecoverable_refresh_error", code: "upstream_account_restricted", providerAccessFailure: "account_deactivated" });
    expect(refreshAccessDecision("codex", account)).toMatchObject({ status: 403, noReplay: true });
  });

  it("does not infer revocation or a hold from a partial, wrongly typed, quoted or ambiguous response", async () => {
    const held = { error: "invalid_grant", error_description: "account_on_hold" };
    const unmarked = Response.json(policy("TOS_VIOLATION"), { status: 403 });
    unmarkedManagedRelayDenials.add(unmarked);
    const cases = [
      Response.json(held, { status: 400, headers: { "content-length": "1000" } }),
      Response.json(held, { status: 400, headers: { "content-range": "bytes 0-20/21" } }),
      new Response(malformedBytes(held), { status: 400, headers: content }),
      new Response(JSON.stringify(held), { status: 400 }),
      Response.json({ ...held, echo: "x".repeat(8192) }, { status: 400 }),
      Response.json({ error: "server_error", message: "invalid_grant" }, { status: 400 }),
      Response.json({ error: "invalid_grant", error_code: "server_error" }, { status: 400 }),
      Response.json(held, { status: 503 }),
      Response.json(policy("TOS_VIOLATION", "unrelated.invalid"), { status: 403 }),
      Response.json(policy("TOS_VIOLATION"), { status: 403, headers: { "cf-mitigated": "challenge" } }),
      unmarked,
    ];
    for (const [index, response] of cases.entries()) {
      if (index < 5) expect(await readClaudeOAuthError(response.clone())).toBeNull();
      send.mockResolvedValueOnce(response);
      expect(await refreshTokenByProvider("gemini-cli", { refreshToken: `uncertain-${index}` })).toBeNull();
    }
    expect(send).toHaveBeenCalledTimes(cases.length);
  });

  it("does not treat a rejected Copilot service exchange as revocation of GitHub OAuth", async () => {
    send.mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 401 }));
    expect(await refreshCopilotToken("service-denial")).toBeNull();
  });
});

describe("proof identity and authorization", () => {
  it("keeps ADC client registration data out of all dedup logs and isolates a replaced client secret", async () => {
    const log = logger();
    const adc = secret => refreshGoogleToken(`${canary}-proof`, `${canary}-client`, secret, log);
    send.mockResolvedValueOnce(Response.json(grant)).mockResolvedValueOnce(Response.json({ ...grant, access_token: "replacement" }));
    const first = await Promise.all([adc(`${canary}-secret`), adc(`${canary}-secret`)]);
    expect(first[0].accessToken).toBe("fresh-access");
    expect(await adc(`${canary}-secret`)).toEqual(first[0]);
    expect((await adc(`${canary}-replacement`)).accessToken).toBe("replacement");
    expect(send).toHaveBeenCalledTimes(2);
    expect(logs(log)).not.toContain(canary);
  });

  it.each(["antigravity", "gemini-cli", "claude"])('%s: respects explicit service scopes without requiring optional profile permissions', async provider => {
    const renew = (label, scope) => {
      send.mockResolvedValueOnce(Response.json({ ...grant, scope }));
      return refreshTokenByProvider(provider, { refreshToken: `scope-${provider}-${label}` });
    };
    const valid = provider === "claude" ? "user:inference" : "https://www.googleapis.com/auth/cloud-platform";
    const denied = await renew("profile", provider === "claude" ? "user:profile" : "openid email");
    expect(denied).toEqual(provider === "claude" ? { claudeAccessFailure: "claude_reauth_required" }
      : { ...rejected, code: "invalid_scope" });
    expect(await renew("invalid", [valid])).toBeNull();
    expect(await renew("ambiguous", `${valid}-other`)).toBeNull();
    expect((await renew("valid", valid)).refreshToken).toBe(grant.refresh_token);
    expect((await renew("omitted", undefined)).accessToken).toBe(grant.access_token);
    if (provider !== "claude") {
      expect(send.mock.calls[0][1].body.get("client_id")).toBe(PROVIDERS[provider].clientId);
      expect(send.mock.calls[0][1].body.has("scope")).toBe(false);
    }
  });

  it("never infers an ADC authorization policy from the scopes of a registered CLI", async () => {
    send.mockResolvedValueOnce(Response.json({ ...grant, scope: "https://www.googleapis.com/auth/other-service" }));
    expect((await refreshGoogleToken("separate-adc", "adc-client", "adc-secret")).accessToken).toBe(grant.access_token);
  });

  it("does not forward incomplete regional or malformed external Kiro profiles to a different token service", async () => {
    for (const metadata of [
      { authMethod: "builder-id", clientId: "regional" }, { authMethod: "idc" }, { clientSecret: "partial" },
      ...["https://login.microsoftonline.com:9443/tenant/oauth2/v2.0/token", "https://login.microsoftonline.com/tenant/callback",
        "https://login.microsoftonline.com/tenant/oauth2/v2.0/token?redirect_uri=private"].map(tokenEndpoint => ({
        authMethod: "external_idp", scope: "offline_access", clientId: "idp", tokenEndpoint,
      })),
    ]) expect(await refreshKiroToken("no-cross-profile", metadata)).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("retains the exact Kiro rotation lifetime across slow, invalid profile enrichment", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const issued = Date.parse("2026-12-24T14:00:00Z");
    vi.setSystemTime(issued);
    send.mockResolvedValueOnce(Response.json({ accessToken: "accepted", refreshToken: "retained", expiresIn: 45.25 }))
      .mockImplementationOnce(async () => {
        vi.setSystemTime(issued + 5_000);
        return Response.json({ profiles: [{ arn: canary }] }, { headers: { "content-length": "999" } });
      });
    const result = await refreshKiroToken("profile-enrichment", {});
    expect(result).toEqual({ accessToken: "accepted", refreshToken: "retained", expiresIn: 45.25,
      lastRefreshAt: new Date(issued).toISOString(), expiresAt: new Date(issued + 45_250).toISOString() });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("binds an explicit external IdP conversation scope to the selected resource without requiring offline_access in the bearer", async () => {
    const permission = "api://selected/codewhisperer:conversations";
    const profile = {
      authMethod: "external_idp", clientId: "fixture", scope: `${permission} offline_access`,
      tokenEndpoint: "https://login.microsoftonline.com/tenant/oauth2/v2.0/token",
    };
    send.mockResolvedValueOnce(Response.json({ ...grant, scope: "api://another/codewhisperer:conversations" }))
      .mockResolvedValueOnce(Response.json({ ...grant, scope: encodeURIComponent(permission) }));
    expect(await refreshKiroToken("wrong-target", profile)).toBeNull();
    expect(await refreshKiroToken("correct-target", profile)).toMatchObject({
      accessToken: grant.access_token, refreshToken: grant.refresh_token, providerSpecificData: { scope: profile.scope },
    });
  });

  it("does not share a Kiro renewal across changed registrations or repeat its single-use POST", async () => {
    const profile = {
      authMethod: "external_idp", clientId: "fixture", region: "us-east-1", profileArn: "registered-profile",
      tokenEndpoint: "https://login.microsoftonline.com/tenant/oauth2/v2.0/token", scope: "example.read offline_access",
    };
    send.mockResolvedValueOnce(Response.json(grant));
    const token = "shared-external-proof";
    const first = await refreshKiroToken(token, profile);
    expect(first.providerSpecificData).toEqual(profile);
    for (const change of [{ clientId: "other" }, { scope: "other.read" }, { profileArn: "other-profile" },
      { tokenEndpoint: "https://login.microsoftonline.com/another/oauth2/v2.0/token" }]) {
      await expect(refreshKiroToken(token, { ...profile, ...change })).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    }
    expect(await refreshKiroToken(token, profile)).toEqual(first);
    expect(send).toHaveBeenCalledOnce();
  });
});

describe("bounded grant ownership", () => {
  it.each([200, 400])("does not classify a stalled, valid-looking HTTP %s prefix or leave its body locked", async status => {
    vi.useFakeTimers();
    const cancel = vi.fn(() => new Promise(() => {}));
    const started = Promise.withResolvers();
    const response = new Response(new ReadableStream({ start(controller) {
      controller.enqueue(Buffer.from(JSON.stringify(status === 200 ? grant : { error: "invalid_grant" })));
    }, pull() { started.resolve(); }, cancel }, { highWaterMark: 0 }), { status, headers: content });
    send.mockResolvedValueOnce(response);
    const result = refreshCodexToken(`stalled-${status}`);
    await started.promise;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
    expect(response.body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts an abandoned success body without waiting for cleanup or replaying a potentially consumed proof", async () => {
    const caller = new AbortController();
    const started = Promise.withResolvers();
    const stopped = Promise.withResolvers();
    const response = new Response(new ReadableStream({ pull() { started.resolve(); },
      cancel(reason) { stopped.resolve(reason); return new Promise(() => {}); },
    }, { highWaterMark: 0 }), { headers: content });
    send.mockResolvedValueOnce(response).mockResolvedValueOnce(Response.json(grant));
    const result = refreshCodexToken("abandoned-body", null, null, caller.signal).catch(error => error);
    await started.promise;
    const reason = new Error("client left");
    caller.abort(reason);
    expect(await result).toBe(reason);
    expect(await stopped.promise).toBe(reason);
    await expect(refreshCodexToken("abandoned-body")).rejects.toMatchObject({ code: "UPSTREAM_DELIVERY_UNCONFIRMED" });
    expect((await refreshCodexToken("replacement-after-abort")).refreshToken).toBe(grant.refresh_token);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("discards a service-token response delivered after its last subscriber has left", async () => {
    const started = Promise.withResolvers();
    const pending = Promise.withResolvers();
    const cancelled = Promise.withResolvers();
    const caller = new AbortController();
    send.mockImplementationOnce(() => { started.resolve(); return pending.promise; })
      .mockResolvedValueOnce(Response.json({ token: "current", expires_at: 2000000000 }));
    const result = refreshCopilotToken("abandoned-service", null, null, caller.signal).catch(error => error);
    await started.promise;
    caller.abort(new Error("left before service grant"));
    expect(await result).toBe(caller.signal.reason);
    pending.resolve(new Response(new ReadableStream({ cancel() { cancelled.resolve(); } }), { headers: content }));
    await cancelled.promise;
    expect(await refreshCopilotToken("abandoned-service")).toEqual({ token: "current", expiresAt: 2000000000 });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("bounds an unresponsive transport, stops replay and discards its late response", async () => {
    vi.useFakeTimers();
    const pending = Promise.withResolvers();
    const started = Promise.withResolvers();
    const cancel = vi.fn();
    send.mockImplementationOnce((_url, init) => { started.resolve(init.signal); return pending.promise; });
    const result = refreshWithRetry(() => refreshCodexToken("no-headers"), 3).catch(error => error);
    const signal = await started.promise;
    await vi.advanceTimersByTimeAsync(FETCH_CONNECT_TIMEOUT_MS + 1);
    expect(await result).toMatchObject({ code: "UPSTREAM_DELIVERY_UNCONFIRMED" });
    expect(signal.aborted).toBe(true);
    pending.resolve(new Response(new ReadableStream({ cancel }), { headers: content }));
    await Promise.resolve();
    expect(cancel).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
