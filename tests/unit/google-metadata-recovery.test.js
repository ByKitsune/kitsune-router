import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MODEL_CATALOG_CACHE_TTL_MS, MODEL_CATALOG_ERROR_COOLDOWN_MS } from "open-sse/config/modelCatalog.js";
import { unmarkedManagedRelayDenials } from "open-sse/config/managedRelay.js";
import { UPSTREAM_QUOTA_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { blockGoogleAccess, getProjectIdForConnection, removeConnection, verifyGoogleAccess } from "open-sse/services/projectId.js";
import { resolveGoogleOAuthModels } from "open-sse/services/googleOAuthModels.js";
import { getUsageForProvider } from "open-sse/services/usage.js";

const io = vi.hoisted(() => ({ fetch: vi.fn(), delay: vi.fn() }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));
vi.mock("node:timers/promises", async load => ({ ...await load(), setTimeout: io.delay }));

const account = { id: "metadata-access", provider: "antigravity", projectId: "selected-project", accessToken: "synthetic-proof" };
const cloud = "https://www.googleapis.com/auth/cloud-platform";
const selected = { cloudaicompanionProject: account.projectId, paidTier: { id: "pro" }, currentTier: { id: "standard" } };
const model = "gemini-4-argon-medium";
const catalog = { models: { [model]: {}, other: {} } };
const providerError = (reason, domain = "cloudcode-pa.googleapis.com") => ({
  error: { status: "PERMISSION_DENIED", code: 7, message: "private echo", details: [
    { "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain, reason, metadata: { validation_url: "private" } },
  ] },
});
const verify = (extra = {}) => verifyGoogleAccess({ ...account, connectionId: account.id, googleAccount: account, model, ...extra });
const list = (connection = account, options = {}) => resolveGoogleOAuthModels(connection.provider, connection, options);
const usage = (extra = {}) => getUsageForProvider({ ...account, ...extra });
const success = async url => {
  if (url.endsWith(":loadCodeAssist")) return Response.json(selected);
  if (url.endsWith(":fetchAvailableModels")) return Response.json(catalog);
  if (url.endsWith(":retrieveUserQuotaSummary")) return Response.json({ groups: [] });
  throw new Error("Unexpected Cloud Code RPC");
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-15T14:00:00Z"));
  io.fetch.mockReset().mockImplementation(success);
  io.delay.mockReset().mockResolvedValue(undefined);
});
afterEach(() => { removeConnection(account.id); vi.useRealTimers(); });

describe("Code Assist grant and project boundaries", () => {
  it.each([
    [{ scope: "openid email" }, 403, "insufficient_scope"],
    [{ scope: "https://www.googleapis.com/auth/aicode" }, 403, "insufficient_scope"],
    [{ scope: `${cloud}.read-only` }, 403, "insufficient_scope"],
    [{ scope: `openid\n${cloud}` }, 403, "invalid_scope"],
    [{ scope: [cloud] }, 403, "invalid_scope"],
    [{ last_refresh: "2026-12-15T13:00:00Z", expiresIn: "3600" }, 401, "credential_expired"],
    [{ tokenExpiresAt: "2026-12-15T15:00:00+01:00" }, 401, "credential_expired"],
  ])("rejects an unsupported grant before any read, including a cache hit %#", async (fields, httpStatus, reason) => {
    const grant = { ...account, ...fields };
    expect((await verify()).eligible).toBe(true);
    expect((await list()).complete).toBe(true);
    io.fetch.mockClear();
    expect(await verify({ googleAccount: grant })).toMatchObject({ eligible: false, reason, httpStatus, shouldFallback: false });
    expect(await list(grant)).toBeNull();
    expect(await usage(fields)).toMatchObject({ httpStatus });
    expect(io.fetch).not.toHaveBeenCalled();
    expect((await verify()).eligible).toBe(true);
  });

  it("uses the exact supported permission independent of order, not optional AICode access or an unrelated tier offer", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ ...selected, ineligibleTiers: [{ tierId: "free-tier", reasonCode: "VALIDATION_REQUIRED" }] }));
    const grant = { ...account, scope: `profile ${cloud} openid`, providerSpecificData: { aicode_scope_granted: false } };
    expect(await verify({ googleAccount: grant })).toMatchObject({ eligible: true, tierId: "pro" });
    expect(await verify({ googleAccount: { ...grant, scope: `openid profile ${cloud}` } })).toMatchObject({ eligible: true });
    expect(io.fetch).toHaveBeenCalledTimes(2);
  });

  it("cannot borrow another selected identity, combine conflicting project aliases, or grant an ambiguous tier", async () => {
    for (const extra of [{ id: "different" }, { accessToken: "other" }, { provider: "gemini-cli" }, { providerSpecificData: { project_id: "other" } }]) {
      expect((await verify({ googleAccount: { ...account, ...extra } })).eligible).toBe(false);
    }
    expect(io.fetch).not.toHaveBeenCalled();
    io.fetch.mockResolvedValueOnce(Response.json({ ...selected, ineligibleTiers: [{ reasonCode: "VALIDATION_REQUIRED" }] }));
    expect(await verify()).toMatchObject({ eligible: false, reason: "invalid_response" });
    expect(io.fetch).toHaveBeenCalledOnce();
  });

  it("does not use a bearer that expired during project discovery for a catalog or quota follow-up", async () => {
    const grant = { ...account, expiresAt: Date.now() + 1000 };
    io.fetch.mockImplementation(async url => { vi.advanceTimersByTime(1000); return success(url); });
    expect(await verify({ googleAccount: grant })).toMatchObject({ httpStatus: 401, eligible: false });
    expect(await usage({ expiresAt: Date.now() + 1000 })).toMatchObject({ httpStatus: 401 });
    expect(io.fetch.mock.calls.map(([url]) => url.split(":").at(-1))).toEqual(["loadCodeAssist", "loadCodeAssist"]);
  });

  it("keeps exact native catalog identities and distinguishes an empty search list from missing model evidence", async () => {
    const body = { models: [
      { model_id: "synthetic-native", display_name: "New model", max_output_tokens: "65536.0", input_token_limit: 99999, context_window: 131072 },
      { id: "other", capabilities: { search: true }, maxOutputTokens: "0x1000" },
    ] };
    io.fetch.mockResolvedValueOnce(Response.json({ ...body, web_search_model_ids: ["synthetic-native"] }))
      .mockResolvedValueOnce(Response.json({ webSearchModelIds: ["other"] }))
      .mockResolvedValueOnce(Response.json({ ...body, webSearchModelIds: [] }))
      .mockResolvedValueOnce(Response.json(body));
    const first = await list();
    expect(first.models[0]).toMatchObject({
      id: "synthetic-native", name: "New model", capabilities: { maxOutput: 65536, maxInput: 99999, contextWindow: 131072, search: true },
    });
    expect(first.models[1].capabilities).toEqual({ search: false });
    first.models[0].capabilities.search = false;
    expect(await list(account, { forceRefresh: true })).toBeNull();
    expect((await list()).models[0].capabilities.search).toBe(true);
    const empty = await list(account, { forceRefresh: true });
    expect(empty.models.map(row => row.capabilities.search)).toEqual([false, false]);
    const unknown = await list(account, { forceRefresh: true });
    expect(unknown.models[0].capabilities).not.toHaveProperty("search");
    expect(unknown.models[1].capabilities.search).toBe(true);
  });

  it("does not send an altered replacement while the dashboard rechecks the registration", async () => {
    const next = { ...account, accessToken: "new-proof" };
    let renewed = false;
    io.fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect(await list(account, {
      onUnauthorized: async () => { renewed = true; return next; },
      isCurrent: async () => { if (renewed) next.accessToken = "another-proof"; return true; },
    })).toBeNull();
    expect(io.fetch).toHaveBeenCalledOnce();
  });

  it("does not replay a dashboard 401 on an unchanged token, narrowed grant, or expired replacement", async () => {
    for (const patch of [{ accessToken: account.accessToken }, { scope: "openid" }, { expiresAt: Date.now() }]) {
      io.fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
      const onUnauthorized = vi.fn(async () => ({ ...account, accessToken: "rotated", ...patch }));
      expect(await list(account, { onUnauthorized, forceRefresh: true })).toBeNull();
      expect(onUnauthorized).toHaveBeenCalledOnce();
    }
    expect(io.fetch).toHaveBeenCalledTimes(3);
  });
});

describe("bounded, recoverable metadata failures", () => {
  it.each(["loadCodeAssist", "fetchAvailableModels"])("coalesces transient %s DNS failures and tries a fresh lookup after the short cooldown", async rpc => {
    io.fetch.mockImplementation(async url => {
      if (!url.endsWith(`:${rpc}`)) return success(url);
      throw new Error("private transport", { cause: { code: "EAI_AGAIN" } });
    });
    const results = await Promise.all([verify(), verify({ model: "other" })]);
    for (const failure of results) expect(failure).toMatchObject({ state: "unavailable", httpStatus: 503, reason: "lookup_dns", shouldFallback: false });
    expect(JSON.stringify(results)).not.toContain("private");
    io.fetch.mockImplementation(success);
    vi.advanceTimersByTime(MODEL_CATALOG_ERROR_COOLDOWN_MS - 1);
    expect((await verify()).reason).toBe("lookup_dns");
    expect(io.fetch.mock.calls.filter(([url]) => url.endsWith(`:${rpc}`))).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect((await verify()).eligible).toBe(true);
    io.fetch.mockRejectedValueOnce(Object.assign(new Error("private host"), { code: "ENOTFOUND" }));
    const denied = await usage();
    expect(denied.message).toContain("DNS");
    expect(denied.message).not.toContain("private");
  });

  it.each([
    ["SUBSCRIPTION_REQUIRED", "cloudaicompanion.googleapis.com", "subscription_required"],
    ["ACCESS_TOKEN_SCOPE_INSUFFICIENT", "googleapis.com", "insufficient_scope"],
  ])("does not turn %s into a lasting ban or token refresh", async (reason, domain, expected) => {
    io.fetch.mockResolvedValueOnce(Response.json(providerError(reason, domain), { status: 403 }));
    const refusal = await verify();
    expect(refusal).toMatchObject({ eligible: false, state: "access_denied", httpStatus: 403, reason: expected });
    expect(refusal).not.toHaveProperty("accountPolicyDenied");
    expect(JSON.stringify(refusal)).not.toContain("private");
    vi.advanceTimersByTime(MODEL_CATALOG_ERROR_COOLDOWN_MS);
    expect((await verify()).eligible).toBe(true);
  });

  it("keeps a Code Assist consumer denial project-specific and never discloses the reported consumer", async () => {
    const error = providerError("CONSUMER_INVALID", "googleapis.com");
    error.error.details[0].metadata = { service: "cloudaicompanion.googleapis.com", consumer: "projects/private" };
    io.fetch.mockResolvedValueOnce(Response.json(error, { status: 403 }));
    const denied = await usage();
    expect(denied).toMatchObject({ httpStatus: 403, message: expect.stringContaining("configured project") });
    expect(JSON.stringify(denied)).not.toContain("private");
    expect((await verify()).eligible).toBe(true);
  });

  it.each(["relay", "redirect", "next header", "partial body"])("does not promote a %s refusal into an account hold", async kind => {
    const body = { ...providerError("USER_SUSPENDED"), ...(kind === "partial body" && { partial: true }) };
    const response = Response.json(body, { status: 403, headers: kind === "next header" ? { "x-next-cursor": "next" } : {} });
    if (kind === "relay") unmarkedManagedRelayDenials.add(response);
    if (kind === "redirect") Object.defineProperty(response, "redirected", { value: true });
    io.fetch.mockResolvedValueOnce(response);
    expect(await usage()).not.toHaveProperty("accountPolicyDenied");
    expect((await verify()).eligible).toBe(true);
  });

  it("retains a verified structured denial returned after unrelated frames while blocking further quota reads", async () => {
    io.fetch.mockResolvedValueOnce(Response.json([{ error: { code: 14 } }, providerError("ACCOUNT_DISABLED")], { status: 403 }));
    expect(await list()).toMatchObject({ accountPolicyDenied: true, policyReason: "ACCOUNT_DISABLED" });
    expect(await usage()).toMatchObject({ accountPolicyDenied: true, policyReason: "ACCOUNT_DISABLED" });
    expect(await verify()).toMatchObject({ accountPolicyDenied: true, policyReason: "ACCOUNT_DISABLED" });
    expect(io.fetch).toHaveBeenCalledOnce();
  });

  it.each(["header", "body"])("preserves the %s veto on an otherwise renewable quota challenge", async source => {
    io.fetch.mockResolvedValueOnce(Response.json({ error: { code: 16, ...(source === "body" && { retryable: false }) } }, {
      status: 401, headers: source === "header" ? { "x-should-retry": "false" } : {},
    }));
    expect(await usage()).toMatchObject({ httpStatus: 401, noReplay: true });
  });

  it("keeps a model 403 across a proxy change without extending it or blocking another model", async () => {
    const access = await verify();
    const hold = blockGoogleAccess(account.id, account.accessToken, account.provider, null, { access, wireModel: model });
    const proxyOptions = { strictProxy: true, connectionProxyEnabled: true, connectionProxyUrl: "https://selected.invalid" };
    expect(await verify({ proxyOptions })).toEqual(hold);
    expect(io.fetch).toHaveBeenCalledTimes(2);
    expect((await verify({ proxyOptions, model: "other" })).eligible).toBe(true);
  });

  it("honors catalog Retry-After beyond a short-lived tier snapshot, with no stale success or automatic retry", async () => {
    const rateLimit = () => Response.json({}, { status: 429, headers: { "retry-after": "420" } });
    io.fetch.mockResolvedValueOnce(Response.json(selected)).mockResolvedValueOnce(rateLimit()).mockResolvedValueOnce(rateLimit());
    const until = Date.now() + 420_000;
    expect(await verify()).toMatchObject({ httpStatus: 429, resetsAtMs: until });
    expect(await list()).toBeNull();
    vi.advanceTimersByTime(MODEL_CATALOG_CACHE_TTL_MS + 1000);
    expect(await verify()).toMatchObject({ httpStatus: 429, resetsAtMs: until });
    expect(await list(account, { forceRefresh: true })).toBeNull();
    expect(io.fetch).toHaveBeenCalledTimes(3);
    vi.setSystemTime(until);
    expect((await verify()).eligible).toBe(true);
    expect((await list()).complete).toBe(true);
  });

  it("lets a follower leave an unresponsive registration check without losing the leader's catalog", async () => {
    const entered = Promise.withResolvers();
    const caller = new AbortController();
    const leader = list();
    const follower = list(account, { signal: caller.signal, isCurrent: () => { entered.resolve(); return new Promise(() => {}); } });
    await entered.promise;
    const reason = new Error("left during the registration check");
    caller.abort(reason);
    await expect(follower).rejects.toBe(reason);
    expect((await leader).complete).toBe(true);
    expect(io.fetch).toHaveBeenCalledOnce();
  });

  it("uses one total quota deadline rather than a fresh timeout for each RPC", async () => {
    const cancelled = vi.fn();
    io.fetch.mockImplementationOnce(async () => { vi.advanceTimersByTime(UPSTREAM_QUOTA_TIMEOUT_MS - 100); return Response.json(selected); })
      .mockResolvedValueOnce(new Response(new ReadableStream({ cancel: cancelled })));
    const pending = usage();
    await vi.advanceTimersByTimeAsync(101);
    expect(await pending).toMatchObject({ httpStatus: 504 });
    expect(cancelled).toHaveBeenCalledOnce();
    expect(io.fetch).toHaveBeenCalledTimes(2);
  });
});

describe("explicit project enrollment", () => {
  const offer = () => Response.json({ allowedTiers: [{ id: "server-offer", isDefault: true }] });
  const enroll = signal => getProjectIdForConnection(account.id, account.accessToken, account.provider, null, signal, true);
  const name = "operations/enroll_123";

  it("polls one named operation with same-host GETs and coalesces consent without granting dispatch access", async () => {
    io.fetch.mockResolvedValueOnce(offer()).mockResolvedValueOnce(Response.json({ name, done: false }, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ name })).mockResolvedValueOnce(Response.json({ done: true, response: selected }));
    expect(await Promise.all([enroll(), enroll()])).toEqual([account.projectId, account.projectId]);
    const calls = io.fetch.mock.calls;
    expect(calls.map(([, init]) => init.method)).toEqual(["POST", "POST", "GET", "GET"]);
    for (const [url, init] of calls.slice(2)) {
      expect(url).toBe(`https://cloudcode-pa.googleapis.com/v1internal/${name}`);
      expect(init).toMatchObject({ redirect: "error", cache: "no-store", headers: { Authorization: `Bearer ${account.accessToken}` } });
      expect(init).not.toHaveProperty("body");
    }
    io.fetch.mockResolvedValueOnce(Response.json({ cloudaicompanionProject: account.projectId }));
    expect(await verify()).toMatchObject({ eligible: false, reason: "tier_missing" });
  });

  it.each([{ done: false }, { done: true }, { done: false, name, error: { code: 7 } }, { name: "../other" },
    { name: "operations/a%2fb" }, { name: "operations/x?alt=json" }, { name: "https://other.invalid/operations/a" },
    { name, done: false, retryable: false }])("never replays malformed, denied or incomplete enrollment %#", async pending => {
    io.fetch.mockResolvedValueOnce(offer()).mockResolvedValueOnce(Response.json(pending, { status: 202 }));
    expect(await enroll()).toBeNull();
    expect(await enroll()).toBeNull();
    expect(io.fetch).toHaveBeenCalledTimes(2);
  });

  it("stops immediately if an operation name changes, even with a seemingly valid completion", async () => {
    io.fetch.mockResolvedValueOnce(offer()).mockResolvedValueOnce(Response.json({ name }))
      .mockResolvedValueOnce(Response.json({ name: "operations/other", done: true, response: selected }));
    expect(await enroll()).toBeNull();
    expect(io.fetch).toHaveBeenCalledTimes(3);
  });

  it("keeps an onboarding throttle separate from permission and consults the provider again only after expiry", async () => {
    io.fetch.mockResolvedValueOnce(offer()).mockResolvedValueOnce(Response.json({}, { status: 429, headers: { "Retry-After": "60" } }));
    expect(await enroll()).toBeNull();
    vi.advanceTimersByTime(59999);
    expect(await enroll()).toBeNull();
    expect((await verify()).httpStatus).toBe(429);
    expect(io.fetch).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(await enroll()).toBe(account.projectId);
    expect(io.fetch).toHaveBeenCalledTimes(3);
  });

  it("does not poll after cancellation during the pending-operation delay", async () => {
    const gate = Promise.withResolvers();
    const entered = Promise.withResolvers();
    const caller = new AbortController();
    io.delay.mockImplementationOnce((_, __, options) => { entered.resolve(options.signal); return gate.promise; });
    io.fetch.mockResolvedValueOnce(offer()).mockResolvedValueOnce(Response.json({ name }));
    const pending = enroll(caller.signal);
    const signal = await entered.promise;
    const reason = new Error("consent withdrawn");
    caller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(signal.aborted).toBe(true);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(1);
    expect(io.fetch).toHaveBeenCalledTimes(2);
  });
});
