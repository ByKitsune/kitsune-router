import { beforeEach, describe, expect, it, vi } from "vitest";
import { getUsageForProvider } from "../../open-sse/services/usage.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { UPSTREAM_QUOTA_MAX_RESPONSE_BYTES } from "../../open-sse/config/runtimeConfig.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
const connection = { provider: "github", accessToken: "synthetic-gh", providerSpecificData: { copilotToken: "synthetic-service" } };
const policy = { strictProxy: true, connectionProxyEnabled: true, connectionProxyUrl: "https://proxy.invalid" };
const usage = signal => getUsageForProvider(connection, policy, { signal });

beforeEach(() => { proxyAwareFetch.mockReset(); });

describe("GitHub service quota wire", () => {
  it("interprets free-plan counters as remaining, keeping exhausted and unreported quotas distinct", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json({
      access_type_sku: "free_limited_copilot", limited_user_reset_date: "2027-01-01",
      monthly_quotas: { chat: 50, completions: 2000 }, limited_user_quotas: { chat: 44, completions: 0 },
    }));
    const result = await usage();
    expect(result.quotas).toEqual({
      chat: { total: 50, remaining: 44, used: 6, unlimited: false, resetAt: "2027-01-01T00:00:00.000Z" },
      completions: { total: 2000, remaining: 0, used: 2000, unlimited: false, resetAt: "2027-01-01T00:00:00.000Z" },
    });
    const [[url, init, selected]] = proxyAwareFetch.mock.calls;
    expect(url).toBe("https://api.github.com/copilot_internal/user");
    expect(init.headers.Authorization).toBe("token synthetic-gh");
    expect(init.redirect).toBe("error");
    expect(selected).toBe(policy);
  });

  it("uses per-window snapshots and precise reset dates without manufacturing unlimited categories", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json({
      copilot_plan: "individual", quota_reset_date: "2027-01-01", quota_reset_date_utc: "2027-01-01T04:00:00Z",
      monthly_quotas: { chat: 10, completions: 200 }, limited_user_quotas: { chat: 0, completions: 189 },
      quota_snapshots: {
        chat: { entitlement: "50", quota_remaining: "25.5", percent_remaining: 51, quota_reset_at: "2026-12-30T01:30:00Z" },
        premium_interactions: { entitlement: "0", quota_remaining: 0, unlimited: false },
      },
    }));
    expect((await usage()).quotas).toEqual({
      chat: { total: 50, remaining: 25.5, used: 24.5, remainingPercentage: 51, unlimited: false, resetAt: "2026-12-30T01:30:00.000Z" },
      completions: { total: 200, remaining: 189, used: 11, unlimited: false, resetAt: "2027-01-01T04:00:00.000Z" },
    });
  });

  it("keeps explicit unlimited and real overage usage without coercing nulls to zero", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ quota_snapshots: {
      chat: { unlimited: true }, completions: { entitlement: "200", remaining: null },
      premium_interactions: { entitlement: "10", quota_remaining: 0, credits_used: "12.75" },
    } }));
    expect((await usage()).quotas).toEqual({
      chat: { unlimited: true, resetAt: null },
      premium_interactions: { total: 10, remaining: 0, used: 12.75, creditsUsed: 12.75, unlimited: false, resetAt: null },
    });
  });

  it("preserves measured credits separately from an absent allowance and does not revive a conflicting legacy window", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json({
      token_based_billing: true,
      quota_reset_date: "2027-02-31",
      monthly_quotas: { chat: 50 }, limited_user_quotas: { chat: 50 },
      quota_snapshots: {
        chat: { entitlement: 20, remaining: 5, quota_reset_at: "2027-02-31" },
        completions: { unlimited: true, credits_used: "0", quota_reset_at: "2027-03-01" },
        premium_interactions: { entitlement: 0, credits_used: "7.125", quota_reset_at: "2027-03-01" },
      },
    }));
    const result = await usage();
    expect(result.tokenBasedBilling).toBe(true);
    expect(result.resetDate).toBeNull();
    expect(result.quotas.chat).toBeUndefined();
    expect(result.quotas.completions).toMatchObject({ unlimited: true, creditsUsed: 0 });
    expect(result.quotas.premium_interactions).toMatchObject({ total: 0, creditsUsed: 7.125, unlimited: false });
  });

  it("does not label exhausted included requests as available because AI credits used was zero", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ quota_snapshots: {
      chat: { entitlement: 20, quota_remaining: 0, credits_used: 0 },
    } }));
    expect((await usage()).quotas.chat).toMatchObject({ used: 20, total: 20, remaining: 0, creditsUsed: 0 });
  });

  it("challenges OAuth only for a real HTTP 401, never for provider prose or an embedded status", async () => {
    const payload = { error: { code: 401, message: "authorization expired" }, httpStatus: 401 };
    for (const status of [200, 403, 429, 401]) {
      proxyAwareFetch.mockResolvedValueOnce(Response.json(payload, { status }));
      expect((await usage()).httpStatus).toBe(status === 401 ? 401 : undefined);
    }
  });

  it("does not reflect errors, parse partial counters or follow a rejected redirect", async () => {
    const data = { quota_snapshots: { chat: { unlimited: true } }, private: "private-diagnostic" };
    for (const response of [
      Response.json(data, { status: 403 }), Response.json(data, { status: 206 }),
      Response.json(data, { headers: { "content-length": "900" } }),
      Response.json(data, { status: 307, headers: { location: "https://unexpected.invalid" } }),
      Response.json({ ...data, private: "x".repeat(UPSTREAM_QUOTA_MAX_RESPONSE_BYTES) }),
    ]) {
      proxyAwareFetch.mockResolvedValueOnce(response);
      const result = await usage();
      expect(result).not.toHaveProperty("quotas");
      expect(result.message).not.toMatch(/private-diagnostic|unexpected.invalid|synthetic-gh/);
    }
    expect(proxyAwareFetch).toHaveBeenCalledTimes(5);
  });

  it("cancels a stalled quota body through the dispatcher and preserves the caller's abort reason", async () => {
    const caller = new AbortController();
    const began = Promise.withResolvers();
    const cancel = vi.fn();
    proxyAwareFetch.mockResolvedValueOnce(new Response(new ReadableStream({ pull() { began.resolve(); }, cancel }, { highWaterMark: 0 })));
    const result = usage(caller.signal);
    await began.promise;
    const reason = new Error("caller left");
    caller.abort(reason);
    await expect(result).rejects.toBe(reason);
    expect(cancel).toHaveBeenCalledOnce();
  });
});
