import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getUsageForProvider } from "open-sse/services/usage.js";
import { removeConnection, verifyGoogleAccess } from "open-sse/services/projectId.js";
import {
  getAntigravityQuotaCache, getAntigravityStrikeInfo, getAntigravityModelQuota,
  handleAntigravityQuotaError, invalidateAntigravityQuotaCache, refreshAntigravityQuota,
} from "@/sse/services/antigravityQuota.js";

const io = vi.hoisted(() => ({ fetch: vi.fn(), proxy: vi.fn(), record: vi.fn() }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: io.proxy }));
vi.mock("@/sse/services/providerAccessState.js", () => ({ recordProviderAccessFailure: io.record }));
vi.mock("@/sse/utils/logger.js", () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn() }));

const account = { id: "observation-owner", accessToken: "synthetic-account", provider: "antigravity", projectId: "bound" };
const model = "gemini-4-argon-medium";
const project = id => Response.json({ cloudaicompanionProject: id, paidTier: { id: "active" } });
const now = Date.parse("2026-12-20T02:00:00Z");
const iso = delay => new Date(now + delay).toISOString();
const normal = async url => {
  if (url.endsWith(":loadCodeAssist")) return project(account.projectId);
  if (url.endsWith(":fetchAvailableModels")) return Response.json({ models: { [model]: { quotaInfo: { remainingFraction: 0.75 } } } });
  if (url.endsWith(":retrieveUserQuotaSummary")) return Response.json({ groups: [] });
  throw new Error("Unexpected metadata request");
};
const fence = (overrides = {}, signal) => {
  const connection = { ...account, ...overrides };
  return { connection, original: connection, importRevision: "1", signal, live: vi.fn(async () => !signal?.aborted), record: vi.fn(() => true) };
};
const refresh = health => refreshAntigravityQuota(account.id, account.accessToken, {}, health);
const observe = health => handleAntigravityQuotaError(account.id, 429, model, account.accessToken, {}, health);
const cache = () => getAntigravityQuotaCache().get(account.id);
const denied = () => Response.json({ error: { code: 7, status: "PERMISSION_DENIED", details: [{
  "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "cloudcode-pa.googleapis.com", reason: "USER_DISABLED",
}] } }, { status: 403 });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  io.proxy.mockReset().mockResolvedValue({});
  io.record.mockReset().mockResolvedValue(true);
  io.fetch.mockReset().mockImplementation(normal);
});
afterEach(() => {
  invalidateAntigravityQuotaCache();
  removeConnection(account.id);
  vi.useRealTimers();
});

describe("authoritative quota windows", () => {
  it("uses the credential's project for discovery and parses native model IDs, proto timestamps and independent 3p windows", async () => {
    const selected = { ...account, projectId: null, project_id: "bound", providerSpecificData: { "X-Goog-User-Project": "not-trusted" } };
    io.fetch.mockResolvedValueOnce(project("bound")).mockResolvedValueOnce(Response.json({ models: [
      { model_id: "gemini-3.7-flash-tiered", quota_info: { remaining_fraction: 0, reset_time: { seconds: String(now / 1000 + 30), nanos: 1 } } },
      { modelId: model, quotaInfo: { remainingFraction: 0, resetTime: now * 1000 } },
    ] })).mockResolvedValueOnce(Response.json({ groups: [{ displayName: "Gemini", buckets: [
      { bucketId: "3p-weekly", remainingFraction: 0, resetTime: "2026-12-22T03:00:00.000000005+01:00" },
      { bucketId: "3p-5h", remainingFraction: 0.8, resetTime: { seconds: now / 1000 + 60, nanos: 1e9 } },
    ] }] }));
    const { quotas } = await getUsageForProvider(selected);
    const [, init] = io.fetch.mock.calls[0];
    expect(JSON.parse(init.body)).toMatchObject({ cloudaicompanionProject: "bound", metadata: { pluginType: 2 } });
    expect(JSON.stringify(io.fetch.mock.calls)).not.toContain("not-trusted");
    expect(quotas.claude_gpt_weekly).toMatchObject({ remainingPercentage: 0, resetAt: iso(172800001) });
    expect(quotas.claude_gpt_session).toMatchObject({ remainingPercentage: 80, resetAt: null });
    expect(quotas[model].resetAt).toBeNull();
    expect(getAntigravityModelQuota(quotas, model)).toBeNull();
    expect(getAntigravityModelQuota(quotas, "gemini-3.7-flash-high")).toMatchObject({ remainingPercentage: 0, resetAt: iso(30001) });
    expect(getAntigravityModelQuota(quotas, "claude-opus-5-5-high").resetAt).toBe(iso(172800001));
  });

  it("never accepts contradictory array descriptors as proof of exhaustion", async () => {
    io.fetch.mockResolvedValueOnce(project("bound")).mockResolvedValueOnce(Response.json({ models: [
      { modelId: model, quotaInfo: { remainingFraction: 0, resetTime: iso(60000) } }, { id: model, disabled: true },
    ] }));
    expect(await refresh(fence())).toBeNull();
    expect(cache()).toBeUndefined();
    expect(io.fetch).toHaveBeenCalledTimes(2);
  });

  it.each([0, 1])("does not erase a live zero with an expired %i reading", async remainingFraction => {
    const reply = (fraction, delay) => Response.json({ models: { [model]: { quotaInfo: { remainingFraction: fraction, resetTime: iso(delay) } } } });
    io.fetch.mockResolvedValueOnce(project("bound")).mockResolvedValueOnce(reply(0, 120000));
    const owner = fence();
    await refresh(owner);
    vi.advanceTimersByTime(30000);
    io.fetch.mockResolvedValueOnce(project("bound")).mockResolvedValueOnce(reply(remainingFraction, 20000));
    expect(await observe(owner)).toBe(now + 120000);
    expect(cache()[model]).toMatchObject({ remainingPercentage: 0, resetAt: iso(120000) });
    vi.advanceTimersByTime(90000);
    expect(getAntigravityModelQuota(cache(), model)).toBeNull();
  });

  it("uses a probe's rate limit only to schedule the next observation", async () => {
    const owner = fence();
    io.fetch.mockResolvedValueOnce(Response.json({}, { status: 429, headers: { "retry-after": "80" } }));
    expect(await refresh(owner)).toBeNull();
    vi.advanceTimersByTime(79999);
    expect(await refresh(owner)).toBeNull();
    expect(cache()).toBeUndefined();
    expect(getAntigravityStrikeInfo().blocks.size).toBe(0);
    expect(io.fetch).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    expect((await refresh(owner))[model].remainingPercentage).toBe(75);
  });
});

describe("quota ownership across slow metadata work", () => {
  it("cancels the old lookup and cannot charge a strike or apply a policy to a new registration with the same bearer", async () => {
    const started = Promise.withResolvers();
    const late = Promise.withResolvers();
    io.fetch.mockImplementationOnce((_, init) => { started.resolve(init.signal); return late.promise; });
    const first = observe(fence({ credentialEpoch: "first" }));
    const signal = await started.promise;
    const replacement = fence({ credentialEpoch: "next" });
    const result = await refresh(replacement);
    expect(signal.aborted).toBe(true);
    expect(result[model].remainingPercentage).toBe(75);
    late.resolve(denied());
    expect(await first).toBeNull();
    expect(io.record).not.toHaveBeenCalled();
    expect(getAntigravityStrikeInfo().counts.size).toBe(0);
    expect(cache()[model].remainingPercentage).toBe(75);
  });

  it("rechecks the live registration after slow proxy selection and before each follow-up read", async () => {
    const current = fence();
    const gate = Promise.withResolvers();
    const resolving = Promise.withResolvers();
    io.proxy.mockImplementationOnce(() => { resolving.resolve(); return gate.promise; });
    const pending = observe(current);
    await resolving.promise;
    current.live.mockResolvedValue(false);
    gate.resolve({});
    expect(await pending).toBeNull();
    expect(io.fetch).not.toHaveBeenCalled();
    const next = fence({ credentialEpoch: "next" });
    io.fetch.mockImplementationOnce(async () => { next.live.mockResolvedValue(false); return project("bound"); });
    expect(await observe(next)).toBeNull();
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(getAntigravityStrikeInfo().counts.size).toBe(0);
  });

  it("releases a cancelled fence lookup without stalling the live peer's quota request", async () => {
    const entered = Promise.withResolvers();
    const caller = new AbortController();
    const stalled = fence({}, caller.signal);
    stalled.live.mockResolvedValueOnce(true).mockImplementationOnce(() => {
      entered.resolve();
      return new Promise(() => {});
    });
    const abandoned = refresh(stalled);
    await entered.promise;
    const peer = refresh(fence());
    await vi.advanceTimersByTimeAsync(0);
    caller.abort(new Error("left during a proxy reread"));
    expect(await abandoned).toBeNull();
    expect((await peer)[model].remainingPercentage).toBe(75);
    expect(io.fetch).toHaveBeenCalledTimes(3);
  });

  it("does not lose a confirmed policy when the persistence owner leaves but another live subscriber remains", async () => {
    const saving = Promise.withResolvers();
    const written = Promise.withResolvers();
    io.record.mockImplementationOnce((_, __, owner) => { saving.resolve(owner); return written.promise; });
    io.fetch.mockResolvedValueOnce(denied());
    const caller = new AbortController();
    const first = fence({}, caller.signal);
    const survivor = fence({}, new AbortController().signal);
    const left = observe(first);
    const peer = observe(survivor);
    expect(await saving.promise).toBe(first);
    caller.abort(new Error("client closed"));
    written.resolve(false);
    expect(await left).toBeNull();
    expect(await peer).toMatchObject({ accountPolicyDenied: true, policyReason: "USER_DISABLED", httpStatus: 403 });
    expect(io.record).toHaveBeenLastCalledWith(account.id, "USER_DISABLED", survivor);
    expect(await verifyGoogleAccess({ ...account, connectionId: account.id, model })).toMatchObject({ accountPolicyDenied: true });
    expect(io.fetch).toHaveBeenCalledOnce();
  });

  it("cannot manufacture strikes from an expired or scope-rejected grant", async () => {
    expect(await observe(fence({ expiresAt: iso(0) }))).toBeNull();
    expect(await observe(fence({ scope: "openid profile" }))).toBeNull();
    expect(io.fetch).not.toHaveBeenCalled();
    expect(getAntigravityStrikeInfo().counts.size).toBe(0);
  });
});
