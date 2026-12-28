import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getUsageForProvider } from "open-sse/services/usage.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { normalizeQuotasToSnapshot } from "@/sse/services/quotaAwareSelection.js";
import { getRemainingPercentage, parseQuotaData } from "@/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

const now = Date.parse("2026-12-28T00:00:00Z");
const reset = "2027-01-01T00:00:00.000Z";
const read = provider => getUsageForProvider({ provider, apiKey: "fixture-private" });
const respond = (data, status = 200) => proxyAwareFetch.mockResolvedValueOnce(Response.json(data, { status }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  proxyAwareFetch.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("Kimi usage windows (CLIProxyAPI #6205)", () => {
  const oauth = () => getUsageForProvider({ provider: "kimi", accessToken: "synthetic-oauth" });
  const detail = { limit: "100", remaining: "76", resetTime: reset };
  it("preserves a 5-hour OAuth window independently of weekly, monthly and unknown windows", async () => {
    respond({ usage: { limit: 500, used: 0 }, limits: [
      { detail, window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" } },
      { detail: { limit: 7, remaining: 0 }, window: { duration: 1, timeUnit: "TIME_UNIT_MONTH" } },
      { detail: { limit: 1, used: 1 }, window: { duration: 7, timeUnit: "TIME_UNIT_DAY" } },
      { detail: { limit: 50 } }, { detail: { limit: 25, used: 1 } },
    ] });
    const result = await oauth();
    expect(result.quotas).toMatchObject({
      Weekly: { used: 0, total: 500 }, "Session (5h)": { used: 24, total: 100, remainingPercentage: 76, resetAt: reset },
      Monthly: { used: 7, remainingPercentage: 0 }, Ratelimit: { used: null, total: 50 }, "Ratelimit 2": { used: 1 },
    });
    expect(parseQuotaData("kimi", result).map(getRemainingPercentage)).toEqual([100, 76, 0, null, 96]);
  });

  it("does not infer a monthly allowance or full remaining from a missing counter", async () => {
    respond({ limits: [{ detail: { ...detail, remaining: false }, window: { duration: 5, timeUnit: "TIME_UNIT_HOUR" } }] });
    const result = await oauth();
    expect(Object.keys(result.quotas)).toEqual(["Session (5h)"]);
    expect(parseQuotaData("kimi", result).map(getRemainingPercentage)).toEqual([null]);
  });
});

describe("GLM interval evidence (#3596, #6105)", () => {
  it.each(["glm", "glm-cn"])("retains same-length %s token and credit windows and normalizes epochs before selection", async provider => {
    respond({ code: 200, success: true, data: { limits: [
      { type: "CREDIT_LIMIT", unit: "3", number: 5, percentage: 100, nextResetTime: String(Date.parse(reset) / 1000) },
      { type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: "0", nextResetTime: Date.parse(reset) },
      { type: "CREDIT_LIMIT", unit: 6, number: 1, percentage: "1.25" },
      { type: "CREDIT_LIMIT", unit: 6, number: 2, percentage: 10 },
      { type: "CREDIT_LIMIT", unit: 3, number: 8, percentage: 0, nextResetTime: "2027-02-31T00:00:00Z" },
      { type: "CREDIT_LIMIT", unit: 3, number: 4, percentage: false },
      { type: "TOKENS_LIMIT", percentage: null },
    ] } });
    const usage = await read(provider);
    expect(parseQuotaData(provider, usage).map(getRemainingPercentage)).toEqual([0, 100, 98.75, 90]);
    expect(usage.quotas["Weekly (14d)"].used).toBe(10);
    expect(normalizeQuotasToSnapshot(provider, usage, null, now)).toMatchObject({ blockingExhausted: true, blockingResetAt: reset });
    expect(normalizeQuotasToSnapshot(provider, usage, null, Date.parse(reset)).blockingExhausted).toBe(false);
  });
  it.each([{ code: 500 }, { success: false }, { error: "rejected" }])("ignores stale windows in %j", async error => {
    respond({ ...error, data: { limits: [{ type: "TOKENS_LIMIT", percentage: 100, nextResetTime: reset }] } });
    expect((await read("glm")).quotas).toBeUndefined();
  });
});

describe("MiniMax coding and token plans", () => {
  it.each(["minimax", "minimax-cn"])("retains genuine fractional %s percentages without inventing an unreported spent or remaining count", async provider => {
    respond({ base_resp: { status_code: 0, status_msg: "Token Plan" }, model_remains: [
      { model_name: "general", current_interval_remaining_percent: "0.005", current_weekly_remaining_percent: 0,
        current_interval_total_count: 0, current_interval_usage_count: 0, end_time: reset },
      { model_name: "video", current_interval_total_count: 400, current_weekly_total_count: 50,
        current_interval_usage_count: false, current_weekly_usage_count: 0 },
      { model_name: "invalid", current_weekly_remaining_percent: 101, current_interval_remaining_percent: false },
    ] });
    const result = await read(provider);
    expect(result.quotas["M-series (5h)"]).toMatchObject({ remaining: 0.005, remainingPercentage: 0.005, resetAt: reset });
    expect(result.quotas["Video (5h)"]).toMatchObject({ used: null, total: 400, remainingPercentage: null });
    expect(parseQuotaData(provider, result).map(getRemainingPercentage)).toEqual([0.005, 0, null, provider === "minimax" ? 100 : 0]);
  });
  it("keeps regional fallbacks on one deadline and uses the actual successful endpoint's semantics", async () => {
    respond({}, 404);
    respond({ modelRemains: [{ modelName: "general", currentIntervalTotalCount: 100, currentIntervalUsageCount: 80 }] });
    const result = await read("minimax");
    expect(result.quotas["M-series (5h)"]).toMatchObject({ used: 20, remaining: 80 });
    const [first, second] = proxyAwareFetch.mock.calls;
    expect(first[1].signal).toBe(second[1].signal);
    expect(second[0]).toContain("api.minimax.io");
  });
  it.each([401, 403, 429])("does not retry or quote a rejected plan on HTTP %i", async status => {
    respond({ base_resp: { status_code: 1004, status_msg: "fixture-private" } }, status);
    const result = await read("minimax");
    expect(result.message).not.toContain("fixture-private");
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });
});

describe("Ollama Cloud usage and balance (#4239, #4688)", () => {
  it("retains the free monthly ratio without guessing its reset from signup or treating spend as credits", async () => {
    respond({ limits: { monthly: { usage: 0.021 } }, range: "7d", scope: "self",
      totals: { request_count: 6, usage_usd: 0, input_tokens: 100, cached_input_tokens: 0, output_tokens: 20 } });
    respond({ Plan: "free", CreatedAt: "2025-05-01" });
    const result = await read("ollama");
    expect(result.quotas.Monthly).toMatchObject({ remainingPercentage: 97.9, resetAt: null });
    expect(result.activity).toMatchObject({ requests: 6, usageUsd: 0, inputTokens: 100, cachedInputTokens: 0, outputTokens: 20 });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
  });
  it.each([
    { from: "2026-12-31T00:00:00Z", until: reset },
    { until: "2027-02-31T00:00:00Z" }, { from: reset, until: "2026-12-23T00:00:00Z" },
  ])("never treats an invalid or future period %j as a live window", async period => {
    respond({ range: "7d", scope: "self", totals: { request_count: 2, usage_usd: 1.2 } });
    respond({ Plan: "pro" });
    respond({ included: { allowance_usd: 200, balance_usd: 0, period }, purchased: { balance_usd: 4 } });
    const usage = await read("ollama");
    expect(Object.keys(usage.quotas)).toEqual(["Purchased Credits"]);
    expect(usage.activity.usageUsd).toBe(1.2);
    expect(normalizeQuotasToSnapshot("ollama", usage, null, now)).toMatchObject({ remainingFraction: null, blockingExhausted: false });
  });
});

describe("CodeBuddy billing across regions (#5342, #5352)", () => {
  it.each(["codebuddy-cn", "codebuddy-intl"])("keeps %s personal billing separate from API-key carriers and future or malformed grants", async provider => {
    for (const connection of [{ authType: "api_key", accessToken: "stored-as-bearer" }, { accessToken: "ck_synthetic" }]) {
      const result = await getUsageForProvider({ provider, ...connection });
      expect(result.message).toMatch(/require an OAuth connection/);
    }
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    const valid = { CapacitySizePrecise: "100", CapacityUsedPrecise: "0", DeductionEndTime: reset };
    respond({ code: 0, data: { Response: { Data: { Accounts: [
      valid, { ...valid, DeductionStartTime: now + 1 }, { ...valid, DeductionEndTime: 12345678901 },
      { ...valid, CycleStartTime: false }, { ...valid, CapacitySizePrecise: "0x64", CapacityUsedPrecise: "" },
    ] } } } });
    const result = await getUsageForProvider({ provider, accessToken: "fixture-oauth" });
    expect(parseQuotaData(provider, result)).toMatchObject([{ used: 0, total: 100, resetAt: reset, recurring: false }]);
  });
});

describe("OpenRouter snapshots", () => {
  it("uses an explicit legacy key balance, not lifetime usage as interval spend", async () => {
    respond({ data: { limit: 50, limit_remaining: 30.5, usage: 170.5 } });
    expect((await read("openrouter")).quotas.budget).toMatchObject({ total: 50, used: 19.5 });
    respond({ data: { limit: 50, limit_remaining: null, usage: 170.5 } });
    expect((await read("openrouter")).quotas).toBeUndefined();
    respond({ data: { effective_budget: null, limit: 50, limit_remaining: 30.5 } });
    expect((await read("openrouter")).quotas).toBeUndefined();
  });
  it("cannot extend the key's daily window because a credit request crossed UTC midnight", async () => {
    vi.setSystemTime(Date.parse(reset) - 100);
    respond({ data: { is_free_tier: false, free_model_daily_requests: { limit: 50, remaining: 0 } } });
    proxyAwareFetch.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.parse(reset) + 100);
      return Response.json({ data: { total_credits: 50, total_usage: 20 } });
    });
    const usage = await read("openrouter");
    expect(usage.quotas.free_requests).toMatchObject({ used: 50, total: 50, resetAt: reset });
  });
});
