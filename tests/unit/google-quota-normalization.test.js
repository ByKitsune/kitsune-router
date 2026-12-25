import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getUsageForProvider } from "../../open-sse/services/usage.js";
import { verifyGoogleAccess, removeConnection } from "../../open-sse/services/projectId.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { advanceDbImportGeneration } from "../../src/lib/db/helpers/importGeneration.js";
import { UPSTREAM_QUOTA_TIMEOUT_MS } from "../../open-sse/config/runtimeConfig.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
const id = "google-usage-account";
const accessToken = "synthetic-account-proof";
const projectId = "selected-project";
const account = { id, accessToken, provider: "antigravity", projectId };
const modelId = "gemini-4-argon-medium";
const reset = "2027-01-12T05:00:00.000Z";
const subscription = { cloudaicompanion_project: { id: projectId }, current_tier: { id: "free-tier", name: "Free" },
  paid_tier: { id: "pro", name: "Pro" }, debug: accessToken, verification_url: "https://private.invalid" };
const models = { models: { [modelId]: { quotaInfo: null, quota_info: { remaining_fraction: "0.7", reset_time: reset } } } };
const usage = (extra = {}, proxy = null, options) => getUsageForProvider({ ...account, ...extra }, proxy, options);
const gemini = (extra = {}, proxy, options) => usage({ provider: "gemini-cli", ...extra }, proxy, options);
const ordinary = async url => {
  if (url.endsWith(":loadCodeAssist")) return Response.json(subscription);
  if (url.endsWith(":fetchAvailableModels")) return Response.json(models);
  if (url.endsWith(":retrieveUserQuotaSummary")) return Response.json({ groups: [] });
  return Response.json({ buckets: [{ modelId, remainingFraction: 0.8 }] });
};

beforeEach(() => { proxyAwareFetch.mockReset().mockImplementation(ordinary); });
afterEach(() => { removeConnection(id); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("Google quota data provenance", () => {
  it("preserves real ProtoJSON plan, quota and windows without returning private subscription fields", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json(subscription)).mockResolvedValueOnce(Response.json({ models: {
      ...models.models,
      "gemini-4-argon-low": { is_internal: true, quota_info: { remaining_fraction: 0 } },
      "gemini-4-argon-high": { is_disabled: true, quota_info: { remaining_fraction: 0 } },
      "gemini-4-argon": { isAvailable: true, is_available: false, quota_info: { remaining_fraction: 0 } },
    } })).mockResolvedValueOnce(Response.json({ quotaSummary: null, quota_summary: { groups: [{
      display_name: "Gemini Models", buckets: [
        { bucket_id: "gemini-argon-weekly", remaining_fraction: 0, reset_time: reset },
        { bucket_id: "gemini-argon-weekly", remaining_fraction: 0, reset_time: "2027-01-10T00:00:00Z" },
        { bucket_id: "gemini-session", remaining_fraction: 0.3 },
        { bucket_id: "gemini-weekly", remaining_fraction: 0, remainingFraction: 0.8 },
      ],
    }] } }));
    const result = await usage();
    expect(result.plan).toBe("Pro");
    expect(result.quotas).toMatchObject({
      [modelId]: { used: 300, remainingPercentage: 70, resetAt: reset },
      argon_weekly: { used: 1000, remainingPercentage: 0, resetAt: reset }, gemini_session: { remainingPercentage: 30 },
    });
    expect(Object.keys(result.quotas).sort()).toEqual(["argon_weekly", modelId, "gemini_session"].sort());
    expect(JSON.stringify(result)).not.toMatch(/selected-project|synthetic-account|verification_url|private/);
    for (const [, init] of proxyAwareFetch.mock.calls.slice(1)) expect(JSON.parse(init.body)).toEqual({ project: projectId });
  });

  it("uses the stored project, not a request header or a substitute default, and does not invent a Free plan", async () => {
    const result = await gemini({ projectId: null, providerSpecificData: { project_id: projectId, "X-Goog-User-Project": "foreign" } });
    expect(result.plan).toBe("Unknown");
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    const [, init] = proxyAwareFetch.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({ project: projectId });
    expect(JSON.stringify(init.headers)).not.toContain("foreign");
    expect(init).toMatchObject({ redirect: "error", cache: "no-store" });
  });

  it("accepts a credential project_id and never labels a free entitlement with a paid plan name", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json({
      ...subscription, paid_tier: { id: "free-tier", name: "Paid display must not win" },
    }));
    const result = await usage({ projectId: null, project_id: projectId });
    expect(result.plan).toBe("Free");
    expect(result.quotas[modelId].remainingPercentage).toBe(70);
    expect(JSON.parse(proxyAwareFetch.mock.calls[1][1].body)).toEqual({ project: projectId });
  });

  it("does not interpret malformed, ambiguous or prototype-key buckets as usage, or overwrite a real exhausted reset", async () => {
    const invalid = [true, false, 2, -1, "", " ", "0x00", "1e-999", "n/a", {}, [], null];
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ buckets: [null,
      ...invalid.map((value, i) => ({ modelId: `fake-${i}`, remainingFraction: value })),
      { modelId: "__proto__", remainingFraction: 1 }, { modelId: "constructor", remainingFraction: 1 },
      { modelId: "conflict", model_id: "alias", remainingFraction: 1 },
      { model_id: modelId, remaining_fraction: "0", reset_time: reset },
      { modelId, remainingFraction: 0, resetTime: "2027-02-31T05:00:00Z" }, { modelId, remainingFraction: 0.9 },
      { model_id: "valid", remainingFraction: null, remaining_fraction: "0.25", reset_time: "unknown" },
    ] }));
    const result = await gemini();
    expect(Object.keys(result.quotas)).toEqual([modelId, "valid"]);
    expect(result.quotas[modelId]).toMatchObject({ remainingPercentage: 0, resetAt: reset });
    expect(result.quotas.valid).toMatchObject({ remainingPercentage: 25, resetAt: null });
  });

  it.each([
    [403, {}], [200, {}], [200, { cloudaicompanionProject: "wrong-project" }],
    [200, { ...subscription, has_accepted_tos: false }], [200, { ...subscription, error: { code: 403 } }],
    [200, { ...subscription, cloudaicompanionProject: "foreign" }], [206, subscription],
  ])("does not send a quota request after an unverified or conflicting account binding %#", async (status, data) => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json(data, { status }));
    expect(await usage()).toHaveProperty("message");
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each(["antigravity", "gemini-cli"])("never probes %s without a valid token or with an invalid configured project", async provider => {
    expect(await usage({ provider, accessToken: "" })).toHaveProperty("message");
    expect(await usage({ provider, projectId: "other\nproject" })).toHaveProperty("message");
    expect(await usage({ provider, projectId: 'other"project' })).toHaveProperty("message");
    expect(await usage({ provider, providerSpecificData: { project_id: "conflicting" } })).toHaveProperty("message");
    expect(await usage({ provider, providerSpecificData: { projectId: "different" } })).toHaveProperty("message");
    expect(await usage({ provider, projectId: "", providerSpecificData: { projectId } })).toHaveProperty("message");
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it.each(["gemini-cli", "antigravity"])("exposes a typed %s authentication challenge without relying on error prose", async provider => {
    proxyAwareFetch.mockResolvedValueOnce(new Response("private", { status: 401 }))
      .mockResolvedValueOnce(Response.json({ error: { code: 16, status: "UNAUTHENTICATED" } }))
      .mockResolvedValueOnce(Response.json({ error: { message: "401 authentication expired" } }, { status: 403 }))
      .mockRejectedValueOnce(new Error("401 unauthorized"));
    expect(await usage({ provider })).toMatchObject({ httpStatus: 401 });
    expect(await usage({ provider })).toMatchObject({ httpStatus: 401 });
    expect((await usage({ provider })).httpStatus).not.toBe(401);
    expect((await usage({ provider })).httpStatus).not.toBe(401);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(4);
  });

  it("keeps verified typed denials out of quota and refuses subsequent dispatch without another probe", async () => {
    const error = { code: 7, status: "PERMISSION_DENIED", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo",
      domain: "cloudcode-pa.googleapis.com", reason: "VALIDATION_REQUIRED", metadata: { verification_url: "private" } }] };
    proxyAwareFetch.mockResolvedValueOnce(Response.json([{ error }], { status: 403 }));
    const result = await usage();
    expect(result).toMatchObject({
      code: "upstream_account_policy_denied", accountPolicyDenied: true, policyReason: "VALIDATION_REQUIRED", httpStatus: 403,
    });
    expect(JSON.stringify(result)).not.toMatch(/private|verification_url/);
    expect(await verifyGoogleAccess({ ...account, connectionId: id, model: modelId })).toMatchObject({ accountPolicyDenied: true, httpStatus: 403 });
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });
});

describe("Google quota ownership and cancellation", () => {
  it("coalesces only equal account and egress scopes, isolates results and preserves the proxy through all three requests", async () => {
    const policy = { strictProxy: true, vercelRelayUrl: "https://selected.invalid" };
    const first = usage({}, policy);
    const other = usage({}, { ...policy });
    policy.vercelRelayUrl = "https://changed.invalid";
    const separate = usage({}, policy);
    const [a, b, c] = await Promise.all([first, other, separate]);
    a.quotas[modelId].used = 1000;
    expect(b.quotas[modelId].used).toBe(300);
    expect(c.quotas[modelId].used).toBe(300);
    const proxies = proxyAwareFetch.mock.calls.map(([, , selected]) => selected.vercelRelayUrl);
    expect(proxies.filter(url => url === "https://selected.invalid")).toHaveLength(3);
    expect(proxies.filter(url => url === "https://changed.invalid")).toHaveLength(3);
  });

  it("lets each waiter cancel independently and closes stalled bodies once all have left", async () => {
    const reached = Promise.withResolvers();
    const cancelled = vi.fn();
    proxyAwareFetch.mockResolvedValueOnce(new Response(new ReadableStream({ pull() { reached.resolve(); }, cancel: cancelled }, { highWaterMark: 0 })));
    const first = new AbortController();
    const last = new AbortController();
    const reason = new Error("caller stopped");
    const a = expect(gemini({}, null, { signal: first.signal })).rejects.toBe(reason);
    const b = expect(gemini({}, null, { signal: last.signal })).rejects.toBe(reason);
    await reached.promise;
    first.abort(reason);
    await a;
    expect(cancelled).not.toHaveBeenCalled();
    last.abort(reason);
    await b;
    expect((await gemini()).quotas[modelId].remainingPercentage).toBe(80);
    expect(cancelled).toHaveBeenCalledOnce();
    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
  });

  it("discards metadata arriving after import before another credential-bearing POST", async () => {
    const ready = Promise.withResolvers();
    const reply = Promise.withResolvers();
    proxyAwareFetch.mockImplementationOnce(() => { ready.resolve(); return reply.promise; });
    const pending = usage();
    await ready.promise;
    advanceDbImportGeneration();
    reply.resolve(Response.json(subscription));
    expect(await pending).toHaveProperty("message");
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("bounds successful bodies after headers, and never returns or logs provider parse/transport text", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    proxyAwareFetch.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })))
      .mockResolvedValueOnce(new Response(`not-json-${accessToken}`))
      .mockRejectedValueOnce(new Error(`private ${accessToken}`));
    const stalled = gemini();
    await vi.advanceTimersByTimeAsync(UPSTREAM_QUOTA_TIMEOUT_MS + 1);
    const failures = [await stalled, await gemini(), await usage()];
    expect(cancel).toHaveBeenCalledOnce();
    for (const failed of failures) expect(failed).toHaveProperty("message");
    expect(JSON.stringify([failures, warn.mock.calls, error.mock.calls])).not.toMatch(/private|synthetic-account-proof|not-json/);
  });
});
