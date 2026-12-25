import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { OLLAMA_USAGE_CONFIG } from "../../open-sse/config/ollamaUsageConfig.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { getUsageForProvider } from "../../open-sse/services/usage.js";
import { getOllamaUsage } from "../../open-sse/services/usage/ollama.js";
import { parseQuotaData } from "../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";
import { normalizeQuotasToSnapshot } from "../../src/sse/services/quotaAwareSelection.js";

const connection = { provider: "ollama", apiKey: "fixture-ollama-key" };
const response = (body, status = 200) => Response.json(body, { status });
const mockBalance = (body, historyStatus = 200) => {
  proxyAwareFetch.mockResolvedValueOnce(response({ activity: {} }, historyStatus))
    .mockResolvedValueOnce(response({ Plan: "pro" }))
    .mockResolvedValueOnce(response(body));
};
beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.useRealTimers());

describe("Ollama Cloud balance migration (9router #5025/#5026)", () => {
  it("restores quota windows from /balance when /usage contains only history", async () => {
    mockBalance({ included: {
      session: { remaining_percent: 85.5, resets_at: "2026-10-29T15:00:00Z" },
      weekly: { remaining_percent: "92", resets_at: 1793462400 },
    } });
    const proxy = { connectionProxyEnabled: true, connectionProxyUrl: "http://fixture.invalid" };
    const usage = await getUsageForProvider(connection, proxy);
    expect(usage).toMatchObject({ plan: "Pro", quotas: {
      "Session (5h)": { used: 14.5, total: 100, remainingPercentage: 85.5, resetAt: "2026-10-29T15:00:00.000Z", unlimited: false },
      "Weekly (7d)": { used: 8, total: 100, remainingPercentage: 92 },
    } });
    expect(usage.quotas["Session (5h)"].remaining).toBeUndefined();
    expect(proxyAwareFetch.mock.calls.map(([url]) => url)).toEqual([
      `${OLLAMA_USAGE_CONFIG.usageUrl}?range=7d&group_by=model`, OLLAMA_USAGE_CONFIG.meUrl, OLLAMA_USAGE_CONFIG.balanceUrl,
    ]);
    for (const [, options, route] of proxyAwareFetch.mock.calls) {
      expect(options.headers.Authorization).toBe("Bearer fixture-ollama-key");
      expect(options.signal).toBeInstanceOf(AbortSignal);
      expect(options.redirect).toBe("error");
      expect(route).toEqual(proxy);
    }
  });

  it("does not request model activity or account details during a routing probe", async () => {
    proxyAwareFetch.mockResolvedValueOnce(response({ included: { session: { remaining_percent: 13 } } }));
    const usage = await getOllamaUsage(connection.apiKey);
    expect(usage.quotas["Session (5h)"].remainingPercentage).toBe(13);
    expect(proxyAwareFetch.mock.calls.map(([url]) => url)).toEqual([OLLAMA_USAGE_CONFIG.balanceUrl]);
  });

  it("separates reported model activity from quota even when no budget is reported", async () => {
    proxyAwareFetch.mockResolvedValueOnce(response({
      range: "7d", scope: "self", totals: {
        request_count: 12, usage_usd: 0.00123, groups: [
          { model: "example:model", request_count: 11, usage_usd: 0.00123, extra: "private" },
          { model: "legacy", request_count: 1 },
          { model: "unmeasured", request_count: -1, usage_usd: "" },
        ],
      },
    })).mockResolvedValueOnce(response({ Plan: "free" })).mockResolvedValueOnce(response({ purchased: { balance_usd: 0 } }));
    const usage = await getUsageForProvider(connection);
    expect(usage.activity).toEqual({
      range: "7d", requests: 12, usageUsd: 0.00123,
      models: [
        { model: "example:model", requests: 11, usageUsd: 0.00123 },
        { model: "legacy", requests: 1, usageUsd: null },
      ],
    });
    expect(Object.keys(usage.quotas)).toEqual(["Purchased Credits"]);
    expect(normalizeQuotasToSnapshot("ollama", usage).remainingFraction).toBeNull();
  });

  it("does not mistake a positive sub-cent balance for an exhausted monthly window", async () => {
    mockBalance({ included: { allowance_usd: 100, balance_usd: 0.0001 } });
    const usage = await getUsageForProvider(connection);
    expect(usage.quotas["Allowance ($)"].remainingPercentage).toBeGreaterThan(0);
    expect(normalizeQuotasToSnapshot("ollama", usage).blockingExhausted).toBe(false);
  });

  it("keeps an included balance without inventing an unreported allowance", async () => {
    mockBalance({ included: { balance_usd: 1.25 } });
    const usage = await getUsageForProvider(connection);
    expect(usage.quotas["Included Credits"]).toMatchObject({ balance: 1.25, isCreditBalance: true });
    expect(normalizeQuotasToSnapshot("ollama", usage).remainingFraction).toBeNull();
  });

  it("rejects a partial successful balance response and keeps live history", async () => {
    proxyAwareFetch.mockResolvedValueOnce(response({ range: "7d", scope: "self", totals: { request_count: 0 } }))
      .mockResolvedValueOnce(response({ Plan: "free" }))
      .mockResolvedValueOnce(response({ included: { weekly: { remaining_percent: 100 } } }, 206));
    expect(await getUsageForProvider(connection)).toMatchObject({
      activity: { requests: 0, usageUsd: null }, message: "Unable to fetch Ollama Cloud usage.", quotas: {},
    });
  });

  it.each([404, 410])("uses the replacement endpoint after history endpoint HTTP %s", async (status) => {
    mockBalance({ included: { weekly: { remaining_percent: 0 } } }, status);
    expect((await getUsageForProvider(connection)).quotas["Weekly (7d)"]).toMatchObject({ used: 100, remainingPercentage: 0 });
  });

  it("keeps working legacy windows without an unnecessary balance request", async () => {
    proxyAwareFetch.mockResolvedValueOnce(response({ limits: { session: { usage: 0 }, weekly: { usage: 1 } } }))
      .mockResolvedValueOnce(response({ Plan: "max" }));
    expect((await getUsageForProvider(connection)).quotas).toMatchObject({
      "Session (5h)": { remainingPercentage: 100 }, "Weekly (7d)": { remainingPercentage: 0 },
    });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
  });

  it.each([null, "", true, -1, 101, "not-a-number"])("does not turn invalid remaining observation %s into full/free quota", async (value) => {
    mockBalance({ included: { session: { remaining_percent: value } } });
    expect((await getUsageForProvider(connection)).quotas).toEqual({});
  });

  it("keeps USD allowance separate from remaining purchased credits without inventing spend", async () => {
    mockBalance({ included: { allowance_usd: "2.50", balance_usd: "1.25", period: { until: "2026-11-01T00:00:00Z" } }, purchased: { balance_usd: "10.00" } });
    const usage = await getUsageForProvider(connection);
    expect(usage.quotas["Allowance ($)"]).toEqual({ used: 1.25, total: 2.5, remainingPercentage: 50, resetAt: "2026-11-01T00:00:00.000Z", unlimited: false, unit: "USD" });
    expect(usage.quotas["Purchased Credits"]).toEqual({ balance: 10, isCreditBalance: true, currency: "USD", unit: "USD" });
    const rows = parseQuotaData("ollama", usage);
    expect(rows.find(row => row.isCreditBalance)).toEqual({ name: "Purchased Credits", balance: 10, isCreditBalance: true, currency: "USD", unit: "USD" });
    expect(rows.find(row => row.unit === "USD" && !row.isCreditBalance).remainingPercentage).toBe(50);
  });

  it("preserves an observed zero balance and excludes unobserved amounts", async () => {
    mockBalance({ included: { allowance_usd: "2.5", balance_usd: null }, purchased: { balance_usd: 0 } });
    const usage = await getUsageForProvider(connection);
    expect(usage.quotas["Allowance ($)"]).toBeUndefined();
    expect(usage.quotas["Purchased Credits"].balance).toBe(0);
    const snapshot = normalizeQuotasToSnapshot("ollama", usage);
    expect(snapshot.remainingFraction).toBeNull();
    expect(snapshot.blockingExhausted).toBe(false);
  });

  it.each([401, 403])("does not retry a rejected key through another endpoint (HTTP %s)", async (status) => {
    proxyAwareFetch.mockResolvedValueOnce(response({}, status));
    expect((await getUsageForProvider(connection)).message).toMatch(/invalid or expired/);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
  });

  it("does not describe a failed balance request as a successful empty observation", async () => {
    proxyAwareFetch.mockResolvedValueOnce(response({ activity: {} }))
      .mockResolvedValueOnce(response({ Plan: "free" }))
      .mockResolvedValueOnce(response({}, 503));
    const usage = await getUsageForProvider(connection);
    expect(usage.message).toBe("Unable to fetch Ollama Cloud usage.");
    expect(usage.quotas).toEqual({});
  });

  it("bounds a stalled observation and does not expose transport details", async () => {
    vi.useFakeTimers();
    proxyAwareFetch.mockImplementationOnce((url, options) => new Promise((resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new Error("private transport detail")), { once: true });
    }));
    const pending = getUsageForProvider(connection);
    await vi.advanceTimersByTimeAsync(OLLAMA_USAGE_CONFIG.timeoutMs);
    expect(await pending).toEqual({ message: "Unable to fetch Ollama Cloud usage." });
    expect(vi.getTimerCount()).toBe(0);
  });
});

// Exercise the real quota view so credit balances cannot acquire an invented
// percentage bar or turn an observed zero balance into an unlimited budget.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as quotaHelpers from "../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

function renderQuotas(quotas, options = {}) {
  const require = createRequire(import.meta.url);
  const filename = fileURLToPath(new URL("../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/QuotaTable.js", import.meta.url));
  const code = require("next/dist/compiled/babel/core").transformSync(readFileSync(filename, "utf8"), {
    filename, babelrc: false, configFile: false,
    presets: [[require("next/dist/compiled/babel/preset-react"), { runtime: "automatic" }]],
    plugins: [require("next/dist/compiled/babel/plugin-transform-modules-commonjs")],
  }).code;
  const fixtureModule = { exports: {} };
  vm.runInNewContext(code, {
    module: fixtureModule, exports: fixtureModule.exports, Intl, Date,
    require(id) {
      if (id === "./utils") return quotaHelpers;
      if (id === "@/i18n/runtime") return { onLocaleChange: () => () => {}, translate: (text, params = {}) => text.replace(/\{(\w+)\}/g, (part, key) => params[key] ?? part) };
      if (id === "@/shared/constants/locales") return { readDisplayLocale: () => "en" };
      return require(id);
    },
  }, { filename });
  return renderToStaticMarkup(React.createElement(fixtureModule.exports.default, { quotas, ...options }));
}

describe("Ollama quota monetary display", () => {
  it.each([0, 10])("renders an observed USD balance %s without inventing spent/total or percent", (balance) => {
    const rows = parseQuotaData("ollama", { quotas: { "Purchased Credits": { balance, isCreditBalance: true, currency: "USD", unit: "USD" } } });
    const html = renderQuotas(rows);
    expect(html).toContain("Remaining balance");
    expect(html).toContain(`$${balance.toFixed(2)}`);
    expect(html).not.toContain("0 / ");
    expect(html).not.toContain("100%");
    expect(html).not.toContain("∞");
    expect(html).not.toContain("Unlimited");
    expect(html).not.toContain("width:");
    expect(html).not.toContain("NaN");
  });

  it("shows model usage independently from limits and distinguishes unreported USD from zero", () => {
    const html = renderQuotas([], { activity: {
      requests: 9, usageUsd: 0.00001, models: [
        { model: "first:model", requests: 8, usageUsd: null },
        { model: "second:model", requests: 1, usageUsd: 0 },
      ],
    } });
    expect(html).toContain("$0.00001");
    expect(html).toContain("first:model");
    expect(html).toContain("—");
    expect(html).toContain("$0.00");
    expect(html).not.toContain("width:");
  });

  it("shows an unknown quota, zero limit and explicit unlimited as distinct text without a meter", () => {
    const rows = parseQuotaData("openrouter", { quotas: { budget: { name: "Budget", total: 0, used: 0, unit: "USD" } } });
    const html = renderQuotas([...rows, { name: "Missing", used: null, total: 100 }, { name: "Extras", used: 2, unlimited: true }],
      { provider: "openrouter" });
    expect(html).toContain("Zero limit");
    expect(html).toContain("Not reported");
    expect(html).toContain("Unlimited");
    expect(html).not.toContain("width:");
    expect(html).not.toContain("NaN");
  });

  it("keeps a fractional window above zero and a non-recurring expiration separate from a reset", () => {
    const html = renderQuotas([
      { name: "Bonus", total: 100, used: 99.999, recurring: false, resetAt: "2026-11-01T00:00:00Z" },
      { name: "Regular", total: 100, used: 100, resetAt: "2026-11-02T00:00:00Z" },
    ], { now: Date.parse("2026-10-31T00:00:00Z") });
    expect(html).toContain("&lt;0.01%");
    expect(html).toContain("Expires in 1d");
    expect(html).toContain("Resets in 2d");
    expect(html).toContain("aria-valuenow=\"0\"");
  });

  it("renders included USD allowance with its genuine used/total and percent", () => {
    const rows = parseQuotaData("ollama", { quotas: { "Allowance ($)": { used: 1.25, total: 2.5, remainingPercentage: 50, unit: "USD", unlimited: false } } });
    const html = renderQuotas(rows);
    expect(html).toContain("$1.25 / $2.50");
    expect(html).toContain("50%");
  });
});
