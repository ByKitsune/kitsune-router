import { afterEach, describe, expect, it, vi } from "vitest";
import { UPSTREAM_QUOTA_MAX_RESPONSE_BYTES } from "open-sse/config/runtimeConfig.js";
const fetchUsage = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fetchUsage }));
import { getCodexUsage } from "open-sse/services/usage/codex.js";
import { getUsageForProvider } from "open-sse/services/usage.js";

afterEach(() => {
  vi.useRealTimers();
  fetchUsage.mockReset();
});

describe("account-bound Codex dashboard observations", () => {
  const connection = (workspaceId, token) => ({ provider: "codex", accessToken: token, providerSpecificData: { workspaceId } });
  const measurement = (id, used) => Response.json({ workspace_id: id, rate_limit: { primary_window: { used_percent: used } } });

  it("coalesces identical reads without letting one cancellation take its peer, another workspace or a different proxy with it", async () => {
    const caller = new AbortController();
    const entered = Promise.withResolvers();
    const reply = Promise.withResolvers();
    fetchUsage.mockImplementationOnce((_url, init) => { entered.resolve(init.signal); return reply.promise; })
      .mockResolvedValueOnce(measurement("two", 90)).mockResolvedValueOnce(measurement("one", 45));
    const row = connection("one", "shared");
    const first = getUsageForProvider(row, null, { signal: caller.signal });
    const second = getUsageForProvider(row);
    const transport = await entered.promise;
    caller.abort(new Error("stop this reader"));
    await expect(first).rejects.toBe(caller.signal.reason);
    expect(transport.aborted).toBe(false);
    reply.resolve(measurement("one", 0));
    expect((await second).quotas.session.used).toBe(0);
    expect((await getUsageForProvider(row)).quotas.session.used).toBe(0);
    expect((await getUsageForProvider(connection("two", "shared"))).quotas.session.used).toBe(90);
    expect((await getUsageForProvider(row, { proxyPoolId: "other" })).quotas.session.used).toBe(45);
    expect(fetchUsage.mock.calls.map(([, init]) => init.headers["ChatGPT-Account-ID"])).toEqual(["one", "two", "one"]);
  });

  it.each([
    ["3", 15000], ["6000", 300000], ["bad", 60000], ["Tue, 01 Dec 2026 00:00:45 GMT", 45000],
  ])("throttles only the affected read on Retry-After %s without inventing a quota or reset", async (value, delay) => {
    const now = Date.parse("2026-12-01T00:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(now);
    const row = connection("one", `retry-${delay}`);
    fetchUsage.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": value } }))
      .mockResolvedValueOnce(measurement("two", 25)).mockResolvedValueOnce(measurement("one", 50));
    expect(await getUsageForProvider(row)).toMatchObject({ httpStatus: 429 });
    vi.setSystemTime(now + delay - 1);
    const blocked = await getUsageForProvider(row, null, { force: true });
    expect(blocked).toMatchObject({ httpStatus: 429 });
    expect(blocked).not.toHaveProperty("quotas");
    expect(blocked).not.toHaveProperty("resetAt");
    expect((await getUsageForProvider(connection("two", row.accessToken))).quotas.session.used).toBe(25);
    vi.setSystemTime(now + delay);
    expect((await getUsageForProvider(row)).quotas.session.used).toBe(50);
    expect(fetchUsage).toHaveBeenCalledTimes(3);
  });

  it("does not publish stale workspace status, fabricate unused counters, or treat preview as review", async () => {
    const row = connection("work", "ambiguous");
    fetchUsage.mockResolvedValueOnce(measurement("other", 100)).mockResolvedValueOnce(Response.json({
      rate_limit: { primary_window: {}, secondary_window: { used_percent: 0, limit_window_seconds: 604800 } },
      additional_rate_limits: [{ limit_name: "preview", rate_limit: { primary_window: { used_percent: 90 } } }],
    }));
    expect(await getUsageForProvider(row)).not.toHaveProperty("quotas");
    const result = await getUsageForProvider(row);
    expect(result.quotas.session).toBeNull();
    expect(result.quotas.weekly.used).toBe(0);
    expect(result.quotas).not.toHaveProperty("review_session");
    expect(result.limitReached).toBeNull();
    expect(result.resetCredits.availableCount).toBeNull();
  });
});

describe("Codex external reset evidence", () => {
  const primary_window = { used_percent: 0, reset_at: 4102444800 };
  const rate_limit = { primary_window, allowed: true, limit_reached: false };
  const observe = async (overrides, status = 200) => {
    fetchUsage.mockResolvedValueOnce(Response.json({ rate_limit, ...overrides }, { status }));
    return getCodexUsage("recovery", null, { recoveryAccountId: "work", force: true });
  };
  it("returns recovery only for the workspace and families explicitly allowed by a fresh native response", async () => {
    const verified = await observe({
      workspace_id: "work", code_review_rate_limit: rate_limit,
      additional_rate_limits: [{ limit_name: "spark", rate_limit: { ...rate_limit, allowed: false } }],
    });
    expect(verified.recoveryEvidence).toEqual({ accountId: "work", families: ["normal", "review"] });
    const conflict = await observe({ code_review_rate_limit: rate_limit,
      additional_rate_limits: [{ limit_name: "code_review", rate_limit: { ...rate_limit, limit_reached: true } }] });
    expect(conflict.recoveryEvidence.families).toEqual(["normal"]);
    expect(conflict.quotas.review_session).toBeNull();
  });

  it.each([
    ["wrong workspace", { workspace_id: "other" }],
    ["error envelope", { error: { code: "denied" } }],
    ["conflicting alias", { rate_limits: { ...rate_limit, allowed: false } }],
    ["restricted model", { model_usage: { example: { allowed: false } } }],
    ["untyped spend flag", { spend_control: { reached: "true" } }],
    ["future-looking milliseconds", { rate_limit: { ...rate_limit, primary_window: { ...primary_window, reset_at: 4102444800000 } } }],
    ["duplicate weekly windows", { rate_limit: { ...rate_limit, primary_window: { ...primary_window, limit_window_seconds: 604800 }, secondary_window: primary_window } }],
    ["unknown period", { rate_limit: { ...rate_limit, primary_window: { ...primary_window, limit_window_seconds: 3600 } } }],
    ["expired reset", { rate_limit: { ...rate_limit, primary_window: { ...primary_window, reset_at: 1200000000 } } }],
    ["non-final HTTP status", {}, 202],
  ])("keeps the lock on %s", async (_reason, overrides, status) => {
    expect((await observe(overrides, status)).recoveryEvidence).toBeFalsy();
  });
});

const probe = async (primary, account = "workspace") => {
  fetchUsage.mockResolvedValueOnce(Response.json({ account_id: account, rate_limit: { primary_window: primary } }));
  return getCodexUsage("fixture", null, { force: true, accountId: "workspace" });
};
describe("Codex cap evidence", () => {
  it("uses the selected workspace and recognizes a weekly-only subscription", async () => {
    const result = await probe({ used_percent: 40, limit_window_seconds: 604800 });
    expect(result.quotas.weekly.used).toBe(40);
    expect(result.quotas.session).toBeUndefined();
    expect(fetchUsage.mock.calls.at(-1)[1]).toMatchObject({ redirect: "error", headers: { "ChatGPT-Account-ID": "workspace" } });
    expect((await probe({ used_percent: 0 }, "different")).quotas).toBeUndefined();
  });
  it("does not infer zero usage from incomplete or unrecognized counters", async () => {
    for (const window of [{}, { used_percent: -1 }, { used_percent: 130 }, { used_percent: 0, limit_window_seconds: 3600 }]) {
      expect((await probe(window)).quotas.session).toBeNull();
    }
    expect((await probe({ used_percent: 0 })).quotas.session.used).toBe(0);
  });

  it("reads a split UTF-8 character without comparing decoded bytes to a compressed length", async () => {
    const bytes = new TextEncoder().encode('{"plan_type":"猫","rate_limit":{"primary_window":{"used_percent":12}}}');
    const split = bytes.indexOf(0xe7) + 1;
    fetchUsage.mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, split));
        controller.enqueue(bytes.subarray(split));
        controller.close();
      },
    }), { headers: { "content-encoding": "gzip", "content-length": "40" } }));
    expect(await getCodexUsage("fixture")).toMatchObject({ plan: "猫", quotas: { session: { used: 12 } } });
    expect(fetchUsage.mock.calls[0][1].redirect).toBe("error");
  });

  it.each([
    ["partial transfer", { status: 206 }],
    ["partial range", { headers: { "content-range": "bytes 0-50/80" } }],
    ["short body", { headers: { "content-length": "500" } }],
  ])("rejects a parseable %s as cap or recovery evidence", async (_name, init) => {
    const rate_limit = { allowed: true, limit_reached: false, primary_window: { used_percent: 0, reset_at: 4102444800 } };
    fetchUsage.mockResolvedValueOnce(Response.json({ rate_limit }, init));
    await expect(getCodexUsage("fixture", null, { force: true, recoveryAccountId: "workspace" }))
      .rejects.toThrow("Failed to fetch Codex usage");
  });

  it("cancels an oversized stream without waiting for transport cleanup", async () => {
    const cancel = vi.fn(() => new Promise(() => {}));
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"rate_limit":{"primary_window":{"used_percent":0}}}'));
        controller.enqueue(new Uint8Array(UPSTREAM_QUOTA_MAX_RESPONSE_BYTES).fill(32));
      },
      cancel,
    }, { highWaterMark: 0 });
    fetchUsage.mockResolvedValueOnce(new Response(stream));
    await expect(getCodexUsage("fixture", null, { force: true })).rejects.toThrow("Failed to fetch Codex usage");
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
  });

  it("sanitizes protocol and transport errors but retains the caller's abort reason", async () => {
    fetchUsage.mockRejectedValueOnce(new Error("https://proxy.invalid/?token=fixture-private"))
      .mockResolvedValueOnce(new Response('{"fixture-private":'))
      .mockResolvedValueOnce(new Response(new Uint8Array([123, 34, 255, 34, 58, 48, 125])));
    for (let i = 0; i < 3; i++) {
      await expect(getCodexUsage("fixture-private")).rejects.toThrow(/^Failed to fetch Codex usage\.$/);
    }
    const controller = new AbortController();
    controller.abort(new Error("caller stopped"));
    await expect(getCodexUsage("fixture", null, { signal: controller.signal })).rejects.toBe(controller.signal.reason);
    expect(fetchUsage).toHaveBeenCalledTimes(3);
  });
});
