import { afterEach, describe, expect, it, vi } from "vitest";
import { UPSTREAM_QUOTA_MAX_RESPONSE_BYTES, UPSTREAM_QUOTA_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
const { fetchUsage } = vi.hoisted(() => ({ fetchUsage: vi.fn() }));
vi.mock("../../open-sse/utils/proxyFetch.js", async original => ({ ...await original(), proxyAwareFetch: fetchUsage }));

import { getUsageForProvider } from "../../open-sse/services/usage.js";
import { USAGE_SUPPORTED_PROVIDERS, USAGE_APIKEY_PROVIDERS } from "@/shared/constants/providers.js";
import { parseQuotaData } from "@/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

const proxy = { connectionProxyEnabled: true, connectionProxyUrl: "http://proxy.example" };
const read = (apiKey = " fixture-key ") => getUsageForProvider({ provider: "openrouter", apiKey }, proxy);
const json = data => Response.json({ data });
const counter = { limit: 50, used: 8, remaining: 42 };
const budget = { limit_usd: 13, spend_usd: 1.2, remaining_usd: 11.8, resets_at: "2026-12-31T00:00:00.000Z" };

afterEach(() => {
  fetchUsage.mockReset();
  vi.useRealTimers();
});

describe("OpenRouter quota (#6230)", () => {
  it("enables dashboard usage and keeps money separate from daily requests", async () => {
    expect(USAGE_SUPPORTED_PROVIDERS).toContain("openrouter");
    expect(USAGE_APIKEY_PROVIDERS).toContain("openrouter");
    fetchUsage.mockResolvedValueOnce(json({ is_free_tier: false, effective_budget: budget, free_model_daily_requests: counter }))
      .mockResolvedValueOnce(json({ total_credits: 100.5, total_usage: 25.75 }));
    const rows = parseQuotaData("openrouter", await read());
    expect(rows).toHaveLength(3);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ unit: "USD", used: 25.75, total: 100.5 }),
      expect.objectContaining({ unit: "USD", used: 1.2, total: 13, resetAt: budget.resets_at }),
      expect.objectContaining({ unit: "requests", used: 8, total: 50 }),
    ]));
    for (const [index, path] of ["key", "credits"].entries()) {
      const [url, init, route] = fetchUsage.mock.calls[index];
      expect(url).toBe("https://openrouter.ai/api/v1/" + path);
      expect(init.headers.Authorization).toBe("Bearer fixture-key");
      expect(init.redirect).toBe("error");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(route).toBe(proxy);
    }
  });

  it("uses UTC midnight for free requests and skips a paid-credits lookup", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-12-31T23:59:59Z"));
    fetchUsage.mockResolvedValueOnce(json({ is_free_tier: true, free_model_daily_requests: counter }));
    expect((await read()).quotas.free_requests.resetAt).toBe("2027-01-01T00:00:00.000Z");
    expect(fetchUsage).toHaveBeenCalledTimes(1);
  });

  it.each([() => new Response("denied", { status: 403 }), () => json({ total_credits: null, total_usage: 0 }), () => json({ total_credits: 20 })])(
    "keeps observed quotas if credit access or data is incomplete", async credits => {
      fetchUsage.mockResolvedValueOnce(json({ is_free_tier: false, effective_budget: budget, free_model_daily_requests: { used: -1 } }))
        .mockResolvedValueOnce(credits());
      expect(Object.keys((await read()).quotas)).toEqual(["budget"]);
    });

  it("never looks up credits for a partial key response", async () => {
    fetchUsage.mockResolvedValueOnce(Response.json({ data: { is_free_tier: false, effective_budget: budget } }, { status: 206 }));
    expect(await read()).not.toHaveProperty("quotas");
    expect(fetchUsage).toHaveBeenCalledOnce();
  });

  it.each(["oversized", "stalled", "denied"])("keeps key counters and releases an %s credit body", async issue => {
    vi.useFakeTimers();
    const cancel = vi.fn(() => new Promise(() => {}));
    const stream = new ReadableStream({ cancel });
    const init = issue === "oversized" ? { headers: { "content-length": String(UPSTREAM_QUOTA_MAX_RESPONSE_BYTES + 1) } }
      : { status: issue === "denied" ? 403 : 200 };
    fetchUsage.mockResolvedValueOnce(json({ is_free_tier: false, effective_budget: budget }))
      .mockResolvedValueOnce(new Response(stream, init));
    const pending = read();
    await vi.advanceTimersByTimeAsync(UPSTREAM_QUOTA_TIMEOUT_MS);
    expect((await pending).quotas).toEqual({ budget: expect.objectContaining({ used: 1.2, total: 13 }) });
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
    expect(fetchUsage.mock.calls[1][1].signal).toBe(fetchUsage.mock.calls[0][1].signal);
  });

  it("keeps a zero budget distinct from a missing limit", async () => {
    fetchUsage.mockResolvedValueOnce(json({ effective_budget: { limit_usd: 0, spend_usd: 0 } }));
    expect(parseQuotaData("openrouter", await read())).toMatchObject([{ unit: "USD", total: 0, used: 0, unlimited: false }]);
    fetchUsage.mockResolvedValueOnce(json({ effective_budget: { limit_usd: null, spend_usd: 0 } }));
    expect(parseQuotaData("openrouter", await read())).toEqual([]);
  });

  it("does not expose key, raw transport or upstream errors to the dashboard", async () => {
    expect((await read(" ")).message).toMatch(/key/i);
    expect(fetchUsage).not.toHaveBeenCalled();
    fetchUsage.mockResolvedValueOnce(new Response("fixture-key", { status: 401 }))
      .mockRejectedValueOnce(new Error("fixture-key")).mockResolvedValueOnce(new Response("<html>"));
    for (let i = 0; i < 3; i++) {
      const result = await read();
      expect(result.message).toBeTruthy();
      expect(JSON.stringify(result)).not.toContain("fixture-key");
    }
    expect(fetchUsage).toHaveBeenCalledTimes(3);
  });
});
