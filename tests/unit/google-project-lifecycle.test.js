import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { advanceDbImportGeneration } from "../../src/lib/db/helpers/importGeneration.js";
import { UPSTREAM_QUOTA_TIMEOUT_MS, UPSTREAM_QUOTA_MAX_RESPONSE_BYTES } from "../../open-sse/config/runtimeConfig.js";
import { MODEL_CATALOG_ERROR_COOLDOWN_MS } from "../../open-sse/config/modelCatalog.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { clearGoogleOAuthModelsCache, resolveGoogleOAuthModels } from "../../open-sse/services/googleOAuthModels.js";
import {
  verifyGoogleAccess, getProjectIdForConnection, removeConnection, invalidateProjectId, blockGoogleAccess, clearGoogleModelBackoff,
} from "../../open-sse/services/projectId.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

const id = "project-lifecycle";
const token = "synthetic-proof";
const provider = "antigravity";
const project = "provider-project";
const loaded = { cloudaicompanionProject: null, cloudaicompanion_project: { id: project },
  current_tier: { id: "basic" }, paid_tier: { id: "verified" } };
const offer = { allowedTiers: null, allowed_tiers: [{ id: "operator-offer", is_default: true }] };
const success = async url => Response.json(url.endsWith(":loadCodeAssist") ? loaded : { models: { one: {}, two: {} } });
const verify = (extra = {}) => verifyGoogleAccess({ connectionId: id, accessToken: token, provider,
  projectId: project, model: "alias", wireModel: "one", ...extra });
const lookup = (allow, signal) => getProjectIdForConnection(id, token, provider, null, signal, allow);
const block = (access, code, policyReason) => blockGoogleAccess(id, token, provider, null, {
  access, wireModel: access.wireModel, projectId: project, code, policyReason,
});
const policy = reason => [{ response: { error: { code: 7, status: "PERMISSION_DENIED", message: "private-provider-echo",
  details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason, domain: "cloudcode-pa.googleapis.com",
    metadata: { validation_url: "https://private.invalid/verification" } }] } } }];
const pause = () => {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  proxyAwareFetch.mockImplementationOnce((_, init) => { started.resolve(init.signal); return response.promise; });
  return { signal: started.promise, release: response.resolve };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T10:00:00.000Z"));
  proxyAwareFetch.mockReset().mockImplementation(success);
});
afterEach(() => {
  removeConnection(id);
  clearGoogleOAuthModelsCache();
  vi.useRealTimers();
});

describe("account-bound Code Assist discovery", () => {
  it("coalesces refresh and dispatch reads without letting a leaving subscriber cancel its peer", async () => {
    const gate = pause();
    const caller = new AbortController();
    const reason = new Error("client left");
    const cancelled = expect(lookup(false, caller.signal)).rejects.toBe(reason);
    const peer = verify({ policy: { requiredTierId: "verified" } });
    const signal = await gate.signal;
    caller.abort(reason);
    await cancelled;
    expect(signal.aborted).toBe(false);
    gate.release(Response.json(loaded));
    expect(await peer).toMatchObject({ eligible: true, projectId: project, tierId: "verified" });
    expect(await lookup()).toBe(project);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(proxyAwareFetch.mock.calls[1][1].body)).toEqual({ project });
  });

  it("cancels the transport after the last subscriber leaves and cannot reuse its late response", async () => {
    const gate = pause();
    const callers = [new AbortController(), new AbortController()];
    const errors = callers.map(() => new Error("cancelled"));
    const checks = callers.map(({ signal }, i) => expect(verify({ signal })).rejects.toBe(errors[i]));
    const signal = await gate.signal;
    callers[0].abort(errors[0]);
    expect(signal.aborted).toBe(false);
    callers[1].abort(errors[1]);
    await Promise.all(checks);
    expect(signal.aborted).toBe(true);
    const current = verify();
    gate.release(Response.json(policy("VALIDATION_REQUIRED"), { status: 403 }));
    expect((await current).eligible).toBe(true);
    expect((await verify()).eligible).toBe(true);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(3);
  });

  it("binds the effective egress aliases before deferred dispatch and distinguishes conflicting legacy fields", async () => {
    const first = { strictProxy: true, enabled: false, url: "unused", connectionProxyEnabled: true, connectionProxyUrl: "https://one.invalid" };
    const check = verify({ proxyOptions: first });
    first.connectionProxyUrl = "https://two.invalid";
    expect((await check).eligible).toBe(true);
    expect((await verify({ proxyOptions: first })).eligible).toBe(true);
    expect(proxyAwareFetch.mock.calls.map(([, , proxy]) => proxy.connectionProxyUrl)).toEqual([
      "https://one.invalid", "https://one.invalid", "https://two.invalid", "https://two.invalid",
    ]);
  });

  it("fences a queued load, a late project and a warm same-token decision across imports", async () => {
    const queued = lookup();
    advanceDbImportGeneration();
    expect(await queued).toBeNull();
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    const gate = pause();
    const old = lookup();
    const signal = await gate.signal;
    advanceDbImportGeneration();
    expect((await verify()).eligible).toBe(true);
    expect(signal.aborted).toBe(true);
    gate.release(Response.json({ cloudaicompanionProject: "old-project" }));
    expect(await old).toBeNull();
    expect(await lookup()).toBe(project);
    advanceDbImportGeneration();
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ cloudaicompanionProject: "new-project" }));
    expect(await lookup()).toBe("new-project");
  });

  it("cancels an old catalog and does not reuse it for a replacement with identical credentials", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json(loaded));
    const gate = pause();
    const old = verify();
    const signal = await gate.signal;
    removeConnection(id);
    expect(signal.aborted).toBe(true);
    gate.release(Response.json({ models: { one: {} } }));
    expect(await old).toMatchObject({ eligible: false });
    proxyAwareFetch.mockResolvedValueOnce(Response.json(loaded)).mockResolvedValueOnce(Response.json({ models: { two: {} } }));
    expect(await verify()).toMatchObject({ state: "model_unavailable", httpStatus: 403 });
    removeConnection(id);
    expect((await verify()).eligible).toBe(true);
  });

  it.each(["other", "__proto__", "gemini"])('never sends a credential to a fallback endpoint for %s', async unsupported => {
    expect(await getProjectIdForConnection(id, token, unsupported)).toBeNull();
    expect((await verify({ provider: unsupported })).eligible).toBe(false);
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });
});

describe("explicit enrollment only", () => {
  it("does not consume a previous read-only offer, and shares one fresh authorized operation", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json(offer)).mockResolvedValueOnce(Response.json(offer))
      .mockResolvedValueOnce(Response.json({ done: true, response: loaded }, { status: 201 }));
    expect(await lookup()).toBeNull();
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    expect(await Promise.all([lookup(true), lookup(true)])).toEqual([project, project]);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(3);
    expect(JSON.parse(proxyAwareFetch.mock.calls[2][1].body).tierId).toBe("operator-offer");
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ cloudaicompanionProject: project }));
    expect(await verify()).toMatchObject({ eligible: false, reason: "tier_missing" });
  });

  it("cannot borrow enrollment consent from a cancelled waiter", async () => {
    const gate = pause();
    const caller = new AbortController();
    const cancelled = expect(lookup(true, caller.signal)).rejects.toThrow("left");
    await gate.signal;
    const read = lookup(false);
    caller.abort(new Error("left"));
    gate.release(Response.json(offer));
    await cancelled;
    expect(await read).toBeNull();
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each([
    { ...offer, current_tier: { id: "assigned" } }, { ...offer, has_accepted_tos: false },
    { ...offer, allowedTiers: [{ id: "different", isDefault: true }] },
    { ...offer, ineligible_tiers: [{ tier_id: "operator-offer", reason_code: "VALIDATION_REQUIRED" }] },
    { ...offer, cloudaicompanion_project: "not/a-project" },
    { ...offer, allowed_tiers: [{ id: "paid", is_default: true, isDefault: false }] },
    { ...offer, allowed_tiers: [{ id: "paid", is_default: true, user_defined_cloudaicompanion_project: true }] },
    { ...loaded, cloudaicompanionProject: "different" }, { ...loaded, current_tier: { id: "unknown" } },
    { ...loaded, paid_tier: { id: "verified", has_accepted_tos: false } },
  ])("rejects ambiguous or denied subscription %# without onboarding", async body => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json(body));
    expect(await lookup(true)).toBeNull();
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each([[200, {}], [200, { done: false, response: { error: { code: 7 } } }],
    [202, { error: { code: 7 } }], [200, { done: true, response: { ...loaded, suspended: true } }],
    [429, { done: true, response: loaded }], [503, { done: false }]])("stops on malformed or denied operation %#", async (status, body) => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json(offer)).mockResolvedValueOnce(Response.json(body, { status }));
    expect(await lookup(true)).toBeNull();
    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
  });
});

describe("trusted access outcomes", () => {
  it.each([[403, "VALIDATION_REQUIRED"], [200, "TOS_VIOLATION"], [403, "WORKSPACE_TOS_VIOLATION_CONTACT_SUPPORT"]])(
    "retains typed HTTP %i/%s denial for every waiter, not raw verification data", async (status, reason) => {
      proxyAwareFetch.mockResolvedValueOnce(Response.json(policy(reason), { status }));
      const results = await Promise.all([verify(), verify({ wireModel: "two" })]);
      for (const result of results) expect(result).toMatchObject({
        eligible: false, httpStatus: 403, accountPolicyDenied: true, shouldFallback: false, reason, policyReason: reason,
      });
      expect(JSON.stringify(results)).not.toMatch(/private|https:|validation_url/);
      vi.advanceTimersByTime(60 * 60_000);
      invalidateProjectId(id);
      expect(await lookup(true)).toBeNull();
      expect(await verify({ proxyOptions: { strictProxy: true } })).toMatchObject({ reason });
      expect(proxyAwareFetch).toHaveBeenCalledOnce();
      expect((await verify({ accessToken: "rotated-proof" })).eligible).toBe(true);
    });

  it.each(["ACCOUNT_SUSPENDED", "ACCOUNT_DISABLED", "USER_SUSPENDED", "USER_DISABLED"])(
    "blocks a trusted Code Assist %s across models without retaining its message", async reason => {
      proxyAwareFetch.mockResolvedValueOnce(Response.json(policy(reason), { status: 403 }));
      expect(await verify()).toMatchObject({ httpStatus: 403, policyReason: reason, accountPolicyDenied: true });
      const next = await verify({ wireModel: "two" });
      expect(next).toMatchObject({ state: "restricted", policyReason: reason });
      expect(JSON.stringify(next)).not.toMatch(/private|https:/);
      expect(proxyAwareFetch).toHaveBeenCalledOnce();
    });

  it.each([
    ["SERVICE_SUSPENDED", "cloudcode-pa.googleapis.com", "type.googleapis.com/google.rpc.ErrorInfo"],
    ["USER_DISABLED", "googleapis.com", "type.googleapis.com/google.rpc.ErrorInfo"],
    ["ACCOUNT_SUSPENDED", "cloudcode-pa.googleapis.com.invalid", "type.googleapis.com/google.rpc.ErrorInfo"],
    ["ACCOUNT_DISABLED", "cloudcode-pa.googleapis.com", "type.googleapis.com/google.rpc.BadRequest"],
  ])("does not trust non-account or mis-scoped ErrorInfo %#", async (reason, domain, type) => {
    const body = policy(reason);
    Object.assign(body[0].response.error.details[0], { domain, "@type": type });
    proxyAwareFetch.mockResolvedValueOnce(Response.json(body, { status: 403 }));
    const result = await verify();
    expect(result).toMatchObject({ httpStatus: 403, state: "access_denied" });
    expect(result).not.toHaveProperty("accountPolicyDenied");
    expect(result).not.toHaveProperty("policyReason");
  });

  it.each([[401, { error: { message: "private" } }], [200, { error: { code: 16, status: "UNAUTHENTICATED" } }]])(
    "retains an authentication failure (HTTP %i) on every joined read without turning it into a suspension", async (status, body) => {
      proxyAwareFetch.mockResolvedValueOnce(Response.json(body, { status }));
      for (const failure of await Promise.all([verify(), verify()])) {
        expect(failure).toMatchObject({ eligible: false, httpStatus: 401, state: "access_denied", shouldFallback: false });
        expect(failure).not.toHaveProperty("accountPolicyDenied");
      }
      expect(proxyAwareFetch).toHaveBeenCalledOnce();
    });

  it("requires account verification when a trusted HTTP 403 omits the inner RPC code and status", async () => {
    const [{ response }] = policy("VALIDATION_REQUIRED");
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ response: { error: { details: response.error.details } } }, { status: 403 }));
    expect(await verify()).toMatchObject({
      httpStatus: 403, accountPolicyDenied: true, policyReason: "VALIDATION_REQUIRED", state: "validation_required",
    });
  });

  it.each([
    { is_internal: true }, { is_disabled: true }, { is_enabled: false }, { is_available: false },
    { isAvailable: true, is_available: false }, { isInternal: false, is_internal: true },
    { is_disabled: "false" },
  ])("does not authorize an internal, disabled or ambiguous wire model %#", async descriptor => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json(loaded)).mockResolvedValueOnce(Response.json({
      models: { one: descriptor, two: { isAvailable: null, is_available: true, is_internal: false } },
    }));
    expect(await verify()).toMatchObject({ eligible: false, httpStatus: 403, state: "model_unavailable" });
    expect((await verify({ wireModel: "two" })).eligible).toBe(true);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
  });

  it.each([403, 200])("retains a typed denial in the dispatch catalog (HTTP %i)", async status => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json(loaded)).mockResolvedValueOnce(Response.json(policy("TOS_VIOLATION"), { status }));
    expect(await verify()).toMatchObject({ accountPolicyDenied: true, httpStatus: 403 });
    expect(await verify({ wireModel: "two" })).toMatchObject({ accountPolicyDenied: true, reason: "TOS_VIOLATION" });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
  });

  it.each([[429, "RESOURCE_EXHAUSTED", 8], [503, "UNAVAILABLE", 14], [408, "DEADLINE_EXCEEDED", 4]])(
    "keeps the typed HTTP %i RetryInfo deadline on all waiting requests, then revalidates", async (status, rpcStatus, code) => {
      const details = [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retry_delay: "47.125s" }];
      proxyAwareFetch.mockResolvedValueOnce(Response.json([{ error: { code, status: rpcStatus, details } }], { status, headers: { "Retry-After": "5" } }));
      for (const result of await Promise.all([verify(), verify()])) {
        expect(result).toMatchObject({ eligible: false, httpStatus: status, resetsAtMs: Date.now() + 47_125, shouldFallback: false });
        expect(result).not.toHaveProperty("accountPolicyDenied");
      }
      vi.advanceTimersByTime(47_124);
      expect((await verify()).httpStatus).toBe(status);
      expect(proxyAwareFetch).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(1);
      expect((await verify()).eligible).toBe(true);
    });

  it("treats a transient catalog rate limit as a bounded refusal, not a model or account ban", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json(loaded)).mockResolvedValueOnce(Response.json({}, { status: 429, headers: { "Retry-After": "15" } }));
    expect(await verify()).toMatchObject({ httpStatus: 429, state: "rate_limited", resetsAtMs: Date.now() + 15000 });
    expect((await verify({ wireModel: "two" })).httpStatus).toBe(429);
    vi.advanceTimersByTime(15000);
    expect((await verify()).eligible).toBe(true);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(3);
  });

  it("never upgrades a truncated HTTP 403 or a location restriction into a confirmed ban", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json(policy("TOS_VIOLATION"), { status: 403, headers: { "content-length": "9999" } }))
      .mockResolvedValueOnce(Response.json({ ineligible_tiers: [{ reason_code: "UNSUPPORTED_LOCATION" }] }));
    const denied = await verify();
    expect(denied).toMatchObject({ eligible: false, state: "access_denied", httpStatus: 403 });
    expect(denied).not.toHaveProperty("accountPolicyDenied");
    vi.advanceTimersByTime(MODEL_CATALOG_ERROR_COOLDOWN_MS);
    const regional = await verify();
    expect(regional).toMatchObject({ reason: "UNSUPPORTED_LOCATION", httpStatus: 403 });
    expect(regional).not.toHaveProperty("accountPolicyDenied");
  });

  it("ends a stalled header wait and disposes the transport's late response", async () => {
    const gate = pause();
    const pending = verify();
    const signal = await gate.signal;
    await vi.advanceTimersByTimeAsync(UPSTREAM_QUOTA_TIMEOUT_MS + 1);
    expect(await pending).toMatchObject({ httpStatus: 504, reason: "lookup_timeout" });
    expect(signal.aborted).toBe(true);
    const cancel = vi.fn();
    gate.release(new Response(new ReadableStream({ cancel })));
    await vi.advanceTimersByTimeAsync(1);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("bounds stalled metadata and cancels the body without denying entitlement", async () => {
    const cancelled = vi.fn();
    proxyAwareFetch.mockResolvedValueOnce(new Response(new ReadableStream({ cancel: cancelled })));
    const pending = verify();
    await vi.advanceTimersByTimeAsync(UPSTREAM_QUOTA_TIMEOUT_MS + 1);
    expect(await pending).toMatchObject({ state: "unavailable", reason: "lookup_timeout", httpStatus: 504 });
    expect(cancelled).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(MODEL_CATALOG_ERROR_COOLDOWN_MS);
    expect((await verify()).eligible).toBe(true);
  });

  it.each([
    () => Response.json(loaded, { status: 206 }), () => Response.json(loaded, { headers: { "content-range": "bytes 0-24/50" } }),
    () => Response.json(loaded, { headers: { "content-length": "10000" } }),
    () => new Response(JSON.stringify(loaded) + " ".repeat(UPSTREAM_QUOTA_MAX_RESPONSE_BYTES)),
    () => new Response(new Blob(['{"cloudaicompanionProject":"bound","comment":"', new Uint8Array([255]), '"}'])),
  ])("does not bind a partial, oversized or invalid UTF-8 project %#", async response => {
    proxyAwareFetch.mockResolvedValueOnce(response());
    expect(await lookup(true)).toBeNull();
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });
});

describe("authenticated metadata-only catalog", () => {
  const connection = { id, provider, accessToken: token, projectId: project };
  const list = (options = {}) => resolveGoogleOAuthModels(provider, connection, options);

  it("rejects an explicit policy refusal anywhere in a complete RPC batch before rotating or publishing", async () => {
    const onUnauthorized = vi.fn();
    const batch = [{ error: { status: "UNAVAILABLE", code: 14 } }, ...policy("TOS_VIOLATION_CONTACT_SUPPORT")];
    proxyAwareFetch.mockResolvedValueOnce(Response.json(batch, { status: 403 }));
    const result = await list({ onUnauthorized });
    expect(result).toEqual({ complete: false, denied: 403, accountPolicyDenied: true, policyReason: "TOS_VIOLATION_CONTACT_SUPPORT" });
    expect(await list({ forceRefresh: true })).toEqual(result);
    expect((await verify()).policyReason).toBe("TOS_VIOLATION_CONTACT_SUPPORT");
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it.each([
    [null, ...policy("TOS_VIOLATION")], [{ error: "not an object" }, ...policy("USER_DISABLED")],
    [{ error: { message: JSON.stringify(policy("ACCOUNT_SUSPENDED")), code: "upstream_account_policy_denied" } }],
    [{ input: { error: policy("ACCOUNT_DISABLED")[0].response.error } }],
  ].map(batch => [batch]))("does not infer account state or refresh from malformed, quoted or input-derived 403s %#", async batch => {
    const onUnauthorized = vi.fn();
    proxyAwareFetch.mockResolvedValueOnce(Response.json(batch, { status: 403 }));
    expect(await list({ onUnauthorized })).toBeNull();
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    expect((await verify()).eligible).toBe(true);
  });

  it("never carries a failed forced read over a known-good public catalog or treats 429 as a restriction", async () => {
    const first = await list();
    proxyAwareFetch.mockResolvedValueOnce(Response.json({}, { status: 429 }));
    expect(await list({ forceRefresh: true })).toBeNull();
    expect(await list()).toEqual(first);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
  });

  it("will not dispatch a stale queued catalog or let a 401 callback substitute a different account or project", async () => {
    const stale = list();
    advanceDbImportGeneration();
    expect(await stale).toBeNull();
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    for (const changed of [{ id: "other-account" }, { projectId: "other-project" }, { provider: "gemini-cli" }]) {
      proxyAwareFetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
      const onUnauthorized = vi.fn(async () => ({ ...connection, accessToken: "rotated", ...changed }));
      expect(await list({ onUnauthorized })).toBeNull();
      expect(onUnauthorized).toHaveBeenCalledOnce();
    }
    expect(proxyAwareFetch).toHaveBeenCalledTimes(3);
  });

  it("accepts project_id only as a consistent credential binding and never falls through to a different project", async () => {
    const invalid = { ...connection, projectId: "not-a-project/path", providerSpecificData: { projectId: project } };
    expect(await resolveGoogleOAuthModels(provider, invalid)).toBeNull();
    expect(await resolveGoogleOAuthModels(provider, { ...connection, project_id: "foreign" })).toBeNull();
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    expect((await resolveGoogleOAuthModels(provider, { ...connection, projectId: null, project_id: project })).complete).toBe(true);
    expect(JSON.parse(proxyAwareFetch.mock.calls[0][1].body)).toEqual({ project });
  });
});

describe("Google request-time model holds", () => {
  it("keeps ordinary 403s scoped to the canonical wire ID and doubles only after expiry", async () => {
    const first = await verify();
    const concurrent = await verify();
    const initial = Date.now() + 30 * 60_000;
    expect(block(first)).toMatchObject({ reason: "upstream_403", state: "model_backoff", resetsAtMs: initial });
    vi.advanceTimersByTime(1_000);
    expect(block(concurrent).resetsAtMs).toBe(initial);
    clearGoogleModelBackoff(concurrent);
    expect(await verify({ model: "another-alias" })).toMatchObject({ httpStatus: 403, resetsAtMs: initial });
    expect((await verify({ wireModel: "two" })).eligible).toBe(true);
    expect((await verify({ accessToken: "rotated-proof" })).eligible).toBe(true);
    vi.advanceTimersByTime(initial - Date.now());
    const retry = await verify();
    expect(retry.eligible).toBe(true);
    expect(block(retry).resetsAtMs).toBe(Date.now() + 60 * 60_000);
    vi.advanceTimersByTime(60 * 60_000);
    clearGoogleModelBackoff(await verify());
    expect(block(await verify()).resetsAtMs).toBe(Date.now() + 30 * 60_000);
  });

  it.each([["upstream_account_policy_denied", undefined], ["upstream_account_policy_denied", "private"],
    ["ordinary_error", "TOS_VIOLATION"]])("does not convert an unverified diagnostic pair into account policy %#", async (code, reason) => {
    const rejected = block(await verify(), code, reason);
    expect(rejected).toMatchObject({ state: "model_backoff", reason: "upstream_403" });
    expect(rejected).not.toHaveProperty("accountPolicyDenied");
    expect((await verify({ wireModel: "two" })).eligible).toBe(true);
  });

  it("cannot apply a stale refusal to a reconnected or imported credential; verified policy stops all models", async () => {
    const old = await verify();
    removeConnection(id);
    const replaced = await verify();
    expect(block(old, "upstream_account_policy_denied", "ACCOUNT_SUSPENDED")).toBeNull();
    advanceDbImportGeneration();
    expect(block(replaced)).toBeNull();
    const current = await verify();
    expect(block(current, "upstream_account_policy_denied", "ACCOUNT_SUSPENDED")).toMatchObject({ accountPolicyDenied: true });
    expect(await verify({ wireModel: "two" })).toMatchObject({
      state: "restricted", policyReason: "ACCOUNT_SUSPENDED", shouldFallback: false,
    });
    expect((await verify({ accessToken: "replacement" })).eligible).toBe(true);
  });
});
