import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getUsageForProvider } from "open-sse/services/usage.js";
import { clearQoderCatalog } from "open-sse/services/qoderModels.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { normalizeQuotasToSnapshot } from "@/sse/services/quotaAwareSelection.js";
import {
  getBulkQuotaTargets, getQuotaOverview, getRemainingPercentage, parseQuotaData,
} from "@/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";
import { UPSTREAM_QUOTA_MAX_RESPONSE_BYTES } from "open-sse/config/runtimeConfig.js";

vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

const now = Date.parse("2026-12-28T00:00:00Z");
const reset = "2027-01-01T00:00:00.000Z";
const policy = { connectionProxyEnabled: true, strictProxy: true, connectionProxyUrl: "https://proxy.invalid" };
const apiKey = "synthetic-key";
const accessToken = "synthetic-oauth";
const read = (provider, signal) => getUsageForProvider({ provider, apiKey }, policy, { signal });
const respond = (body, status = 200) => proxyAwareFetch.mockResolvedValueOnce(Response.json(body, { status }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  proxyAwareFetch.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  clearQoderCatalog();
});

describe("Vercel AI Gateway independent observations (#3701)", () => {
  const provider = "vercel-ai-gateway";
  it.each([
    [{ balance: "0", total_used: "0.000" }, 0, 0, true],
    [{ balance: "0", total_used: "5.25" }, 0, 5.25, false],
    [{ balance: "12.5" }, 12.5, undefined, false],
    [{ balance: null, total_used: "0" }, undefined, 0, false],
    [{ balance: "0", total_used: false }, 0, undefined, false],
    [{ balance: [], total_used: "0x0" }, undefined, undefined, false],
    [{ balance: -1, total_used: "" }, undefined, undefined, false],
    [{ error: { message: apiKey }, balance: 0, total_used: 0 }, undefined, undefined, false],
  ])("does not substitute zero, unlimited, or a $5 allowance for %j", async (body, balance, used, unfunded) => {
    respond(body);
    const usage = await read(provider);
    expect(/unfunded/i.test(usage.message)).toBe(unfunded);
    const rows = parseQuotaData(provider, usage);
    expect(rows.find(row => row.isSpend)?.used).toBe(used);
    expect(rows.find(row => row.isCreditBalance)?.balance).toBe(balance);
    expect(rows).toHaveLength(Number(balance !== undefined) + Number(used !== undefined));
    for (const row of rows) expect(getRemainingPercentage(row)).toBeNull();
    expect(normalizeQuotasToSnapshot(provider, usage)).toMatchObject({ remainingFraction: null, blockingExhausted: false });
    const connections = [{ provider, id: "active" }, { provider, id: "off", isActive: false }];
    const reading = { observedAt: now, quotas: rows };
    expect(getBulkQuotaTargets(connections, { active: reading, off: reading }, now)).toEqual({ enable: [], disable: [] });
    expect(JSON.stringify(usage)).not.toContain(apiKey);
  });

  it.each([401, 403, 429, 503])("never calls HTTP %i proof of an unfunded account", async status => {
    respond({ balance: 0, total_used: 0, message: apiKey }, status);
    const usage = await read(provider);
    expect(usage.message).not.toMatch(/connected|unfunded|synthetic-key/i);
    expect(usage.quotas).toBeUndefined();
  });
});

describe("Qoder grants and credential ownership (#3701, #4758)", () => {
  const oauth = () => getUsageForProvider({ provider: "qoder", accessToken }, policy);
  const pat = { provider: "qoder", authType: "apikey", apiKey: "pt-synthetic-quota", accessToken: "stale-oauth" };
  it("reports a promo grant without an empty plan, unrelated sentinel reset or private URL", async () => {
    respond({ userQuota: { used: 0, total: 0, remaining: 0 }, expiresAt: 253402214400000,
      addOnQuota: { total: 2200, used: 318, remaining: 1882, unit: "credits", detailUrl: "https://private.invalid" } });
    const usage = await oauth();
    expect(usage.quotas).toEqual({ addOn: { total: 2200, used: 318, remaining: 1882, unit: "credits", recurring: false, resetAt: null } });
    expect(usage).toMatchObject({ expiresAt: null, totalUsagePercentage: null, isQuotaExceeded: null });
    expect(parseQuotaData("qoder", usage).map(getRemainingPercentage)[0]).toBeCloseTo(1882 / 2200 * 100);
    expect(proxyAwareFetch.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${accessToken}`);
  });

  it("separates exhausted, partial, organization and grant counters without a shared renewal", async () => {
    respond({ expiresAt: Date.parse(reset), userQuota: { used: 0, total: 100 },
      orgResourcePackage: { total: 100, remaining: 0 }, addOnQuota: { total: 10 }, isQuotaExceeded: false, totalUsagePercentage: 0 });
    const usage = await oauth();
    expect(usage).toMatchObject({ isQuotaExceeded: false, totalUsagePercentage: 0, quotas: {
      user: { total: 100, used: 0, resetAt: reset }, organization: { total: 100, used: 100, remaining: 0, resetAt: reset },
      addOn: { total: 10, used: null, remaining: null, resetAt: null },
    } });
    expect(parseQuotaData("qoder", usage).map(getRemainingPercentage)).toEqual([100, 0, null]);
  });

  it("preserves a zero unallocated balance without rendering an organization placeholder (#2909)", async () => {
    respond({ userQuota: { used: 0, total: 0, remaining: 0 }, orgResourcePackage: { remaining: 0 } });
    const usage = await oauth();
    expect(parseQuotaData("qoder", usage)).toMatchObject([{ name: "organization", isCreditBalance: true, balance: 0 }]);
    expect(normalizeQuotasToSnapshot("qoder", usage).remainingFraction).toBeNull();
  });

  it("does not substitute an old bearer or raw PAT when job exchange fails", async () => {
    respond({ token: "not-accepted" }, 401);
    const usage = await getUsageForProvider(pat, policy);
    expect(usage.quotas).toBeUndefined();
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    expect(proxyAwareFetch.mock.calls[0][0]).toContain("jobToken/exchange");
    expect(JSON.stringify(usage)).not.toMatch(/pt-synthetic|stale-oauth/);
  });

  it("discards a rejected job and uses a fresh exchange on the next read, not an automatic retry", async () => {
    for (const [job, status] of [["jt-synthetic-old", 401], ["jt-synthetic-new", 200]]) {
      respond({ token: job });
      respond({ userId: "owner" });
      respond({ userQuota: { total: 50, used: 23 } }, status);
      const usage = await getUsageForProvider(pat, policy);
      if (status === 401) expect(usage.quotas).toBeUndefined();
      else expect(usage.quotas.user).toMatchObject({ total: 50, used: 23 });
      const [url, init, selected] = proxyAwareFetch.mock.calls.at(-1);
      expect(url).toBe("https://openapi.qoder.sh/api/v2/quota/usage");
      expect(init.headers.Authorization).toBe(`Bearer ${job}`);
      expect(selected).toBe(policy);
    }
    expect(proxyAwareFetch).toHaveBeenCalledTimes(6);
  });
});

describe("Kiro measured resources (#4639, #1328)", () => {
  const probe = providerSpecificData => getUsageForProvider({ provider: "kiro", accessToken, providerSpecificData }, policy);
  const credit = { resourceType: "CREDIT", currentUsage: 7, usageLimit: 50 };
  it("sums known precise and integer counters only and never counts the free trial as another recurring resource", async () => {
    const accounts = [{ id: "a", provider: "kiro" }, { id: "b", provider: "kiro" }];
    const readings = {};
    for (const [id, row] of [["a", { ...credit, currentUsageWithPrecision: 0, usageLimitWithPrecision: 80.5,
      freeTrialInfo: { currentUsage: 3, usageLimit: 500, freeTrialExpiry: reset, freeTrialStatus: "ACTIVE" } }],
    ["b", credit], ["b", { ...credit, currentUsage: null }]]) {
      respond({ nextDateReset: Date.parse(reset) / 1000, usageBreakdownList: [row] });
      const result = await probe({ authMethod: "builder-id" });
      readings[id] = { quotas: parseQuotaData("kiro", result), observedAt: now };
      const totals = getQuotaOverview(accounts, readings, now)[0].totals;
      if (id === "a") expect(result.quotas.credit_freetrial).toMatchObject({ recurring: false, remaining: 497, resetAt: reset });
      else if (row.currentUsage === null) {
        expect(result.quotas.credit).toMatchObject({ used: null, total: 50, remaining: null });
        expect(totals).toEqual([]);
      } else expect(totals).toEqual([{ name: "credit", count: 2, total: 130.5, remaining: 123.5 }]);
    }
  });

  it("does not invent trial lifetimes, revive expired trials or pick a winner among ambiguous resources", async () => {
    respond({ nextDateReset: reset, usageBreakdownList: [
      { ...credit, currentUsage: 52, freeTrialInfo: { currentUsage: 0, usageLimit: 40 } },
      { ...credit, resourceType: "EXPIRED", freeTrialInfo: { currentUsage: 0, usageLimit: 40, freeTrialExpiry: now } },
      { ...credit, resourceType: "INACTIVE", freeTrialInfo: { currentUsage: 0, usageLimit: 40, freeTrialExpiry: reset, freeTrialStatus: "EXPIRED" } },
      { ...credit, resourceType: "OTHER" }, { ...credit, resourceType: "OTHER", currentUsage: 50 },
    ] });
    const { quotas } = await probe();
    expect(quotas.credit).toMatchObject({ used: 52, total: 50, remaining: 0 });
    expect(quotas.credit_freetrial.resetAt).toBeNull();
    expect(quotas.expired_freetrial).toBeUndefined();
    expect(quotas.inactive_freetrial).toBeUndefined();
    expect(quotas.other).toBeUndefined();
  });

  it.each(["api_key", "idc", "external_idp"])("keeps %s on the bound Amazon Q region without a guessed profile", async authMethod => {
    respond({ usageBreakdownList: [credit] });
    const connection = { provider: "kiro", accessToken, providerSpecificData: { authMethod, region: "eu-west-1" } };
    if (authMethod === "api_key") Object.assign(connection, { apiKey, authType: "api_key" });
    const result = await getUsageForProvider(connection, policy);
    expect(result.quotas.credit.remaining).toBe(43);
    const [url, init, selected] = proxyAwareFetch.mock.calls[0];
    expect(new URL(url).host).toBe("q.eu-west-1.amazonaws.com");
    expect(new URL(url).searchParams.has("profileArn")).toBe(false);
    expect(init.headers.Authorization).toBe(`Bearer ${authMethod === "api_key" ? apiKey : accessToken}`);
    expect(init.headers.TokenType).toBe(authMethod === "idc" ? undefined : authMethod.toUpperCase());
    expect(selected).toBe(policy);
  });

  it("does not request a different region, retry denials or label quota permission failure an expired login (#588)", async () => {
    await probe({ authMethod: "idc", region: "invalid" });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    respond({ message: accessToken }, 403);
    const result = await probe({ authMethod: "google", profileArn: "arn:aws:codewhisperer:eu-central-1:123456789012:profile/abc" });
    expect(result.message).toMatch(/403/);
    expect(result.message).not.toMatch(/synthetic-oauth|expired/i);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    expect(new URL(proxyAwareFetch.mock.calls[0][0]).hostname).toBe("q.eu-central-1.amazonaws.com");
  });
});

it("does not borrow another provider's quota API or assume a free allocation for Qwen", async () => {
  const result = await getUsageForProvider({ provider: "qwen", accessToken });
  expect(result.message).toMatch(/not implemented/i);
  expect(result.quotas).toBeUndefined();
  expect(proxyAwareFetch).not.toHaveBeenCalled();
});

describe("Groq header snapshots (#3701)", () => {
  it("retains real zero, parses a whole duration, and releases the unused models body without reading it", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({ cancel }, { highWaterMark: 0 });
    proxyAwareFetch.mockResolvedValueOnce(new Response(body, { headers: {
      "x-ratelimit-limit-requests": "12", "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "2m59.56s",
      "x-ratelimit-limit-tokens": "500", "x-ratelimit-remaining-tokens": "500", "x-ratelimit-reset-tokens": "500ms",
    } }));
    expect((await read("groq")).quotas).toMatchObject({
      Requests: { used: 12, total: 12, resetAt: new Date(now + 179560).toISOString() },
      Tokens: { used: 0, total: 500, resetAt: new Date(now + 500).toISOString() },
    });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each(["", "-1", "0x0", "11", "1e3"])("does not use invalid remaining %j or a partial duration as quota evidence", async value => {
    proxyAwareFetch.mockResolvedValueOnce(new Response(null, { headers: {
      "x-ratelimit-limit-requests": "10", "x-ratelimit-remaining-requests": value,
      "x-ratelimit-limit-tokens": "10", "x-ratelimit-remaining-tokens": "3", "x-ratelimit-reset-tokens": "-1s stale",
    } }));
    expect((await read("groq")).quotas).toEqual({ Tokens: { used: 7, total: 10, unlimited: false, resetAt: null } });
  });
});

describe.each(["vercel-ai-gateway", "deepseek", "glm", "minimax", "openrouter", "kiro", "kimi", "qoder", "ollama"])("%s transport", provider => {
  const probe = signal => getUsageForProvider({ provider, ...(["kiro", "kimi", "qoder"].includes(provider) ? { accessToken } : { apiKey }) }, policy, { signal });
  it("cancels the in-flight body and does not consult any alternate endpoint after caller cancellation", async () => {
    const controller = new AbortController();
    const reading = Promise.withResolvers();
    const cancel = vi.fn();
    const body = new ReadableStream({ pull() { reading.resolve(); }, cancel }, { highWaterMark: 0 });
    proxyAwareFetch.mockResolvedValueOnce(new Response(body));
    const result = probe(controller.signal);
    await reading.promise;
    controller.abort(new Error("caller stopped"));
    await expect(result).rejects.toBe(controller.signal.reason);
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    const [, init, route] = proxyAwareFetch.mock.calls[0];
    expect(init.redirect).toBe("error");
    expect(route).toBe(policy);
  });

  it("does not display partial data, errors or private response content", async () => {
    const malformed = { balance: "10", usageBreakdownList: [{ resourceType: "CREDIT", currentUsage: 0, usageLimit: 20 }],
      data: { is_free_tier: false, limits: [{ type: "CREDIT_LIMIT", percentage: 0 }] },
      usage: { limit: 100, used: 0 }, userQuota: { total: 100, used: 0 }, balance_infos: [{ currency: "USD", total_balance: 20 }],
      model_remains: [{ model_name: "general", current_interval_remaining_percent: 100 }], message: apiKey };
    for (const init of [{ status: 206 }, { status: 202 }, { status: 403 }, { headers: { "content-length": String(UPSTREAM_QUOTA_MAX_RESPONSE_BYTES + 1) } }]) {
      proxyAwareFetch.mockImplementation(async () => Response.json(malformed, init));
      const result = await probe();
      expect(Object.keys(result.quotas || {})).toEqual([]);
      expect(JSON.stringify(result)).not.toContain(apiKey);
    }
  });
});
