import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getUsageForProvider } from "open-sse/services/usage.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { parseQuotaData } from "@/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";
import { UPSTREAM_QUOTA_MAX_RESPONSE_BYTES } from "open-sse/config/runtimeConfig.js";

vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

const token = "fixture-access-private";
const usage = (provider, signal) => getUsageForProvider({ provider, accessToken: token }, null, { signal });
const billing = Accounts => ({ code: 0, data: { Response: { Data: { Accounts } } } });
const date = day => `2027-01-${day}T00:00:00.000Z`;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(date("10")));
  proxyAwareFetch.mockReset();
});
afterEach(() => vi.useRealTimers());

describe.each(["codebuddy-cn", "codebuddy-intl"])("%s credit packages", provider => {
  it("normalizes cycle and expiry units before separating recurring and one-shot balances (#5352, #4362)", async () => {
    const accounts = [
      { CapacitySize: 9, CapacityUsed: 8, DeductionEndTime: date("22") },
      { PackageName: "Pro", CycleStartTime: "2026-12-20T00:00:00Z", CycleEndTime: Date.parse(date("20")),
        DeductionEndTime: String(Date.parse("2027-09-19T00:00:00Z") / 1000), CycleCapacityUsedPrecise: "6.54", CycleCapacityUsed: 7,
        CycleCapacitySizePrecise: "500", CapacityUsed: 430, CapacitySize: 2000 },
      { CycleStartTime: Date.parse(date("10")) / 1000, CycleEndTime: date("11"), DeductionEndTime: date("12"),
        CycleCapacityUsedPrecise: "", CycleCapacityUsed: 2, CycleCapacitySize: 10, CapacityUsed: 72, CapacitySize: 150 },
      { CycleEndTime: Date.parse(date("15")) / 1000, DeductionEndTime: date("15"), CapacitySizePrecise: "bad", CapacitySize: 40,
        CapacityUsedPrecise: "0", CapacityUsed: 30, CycleCapacityUsed: 90, CycleCapacitySize: 100 },
      { DeductionEndTime: date("09"), CapacityUsed: 0, CapacitySize: 1000 },
      { CycleEndTime: date("09"), DeductionEndTime: date("16"), CycleCapacityUsed: 0, CycleCapacitySize: 50 },
      { CycleStartTime: date("14"), CycleEndTime: date("16"), DeductionEndTime: date("22"), CycleCapacityUsed: 1, CycleCapacitySize: 3 },
      null,
    ];
    proxyAwareFetch.mockResolvedValueOnce(Response.json(billing(accounts)));
    const result = await usage(provider);
    expect(parseQuotaData(provider, result)).toMatchObject([
      { name: "Daily", used: 2, total: 10, recurring: true, resetAt: date("11") },
      { name: "Monthly", used: 6.54, total: 500, recurring: true, resetAt: date("20") },
      { name: "Bonus Pack 1", used: 0, total: 40, recurring: false, resetAt: date("15") },
      { name: "Bonus Pack 2", used: 8, total: 9, recurring: false, resetAt: date("22") },
    ]);
  });

  it("does not manufacture a zero balance or echo private package labels", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json(billing([
      { PackageName: token, SubProductName: "Monthly plan", CycleStartTime: date("08"), CycleEndTime: date("15"),
        DeductionEndTime: date("27"), CycleCapacityUsedPrecise: "not an amount", CycleCapacityUsed: false, CycleCapacitySize: 20 },
      { PackageName: {}, CapacityUsed: -1, CapacitySize: null },
      { CapacityUsed: 10, CapacitySize: 30, DeductionEndTime: "2027-02-31T00:00:00Z" },
    ])));
    const data = await usage(provider);
    expect(data.plan).toBe("Monthly plan");
    expect(parseQuotaData(provider, data)).toMatchObject([{ name: "Weekly", used: null, total: 20 }]);
    expect(JSON.stringify(data)).not.toContain(token);
  });

  it("never sends an API key to the personal OAuth billing endpoint", async () => {
    for (const accessToken of [undefined, "stale-oauth"]) {
      const result = await getUsageForProvider({ provider, apiKey: "ck_synthetic", accessToken });
      expect(result.message).toMatch(/require an OAuth connection/i);
      expect(result.quotas).toBeUndefined();
    }
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });
});

it.each([
  [{ code: 11128, msg: token }, /channel verification.*11128/],
  [{ code: 7, msg: token }, /unable/i],
  [{ code: 0, data: { Response: { Error: { Message: token }, Data: { Accounts: [] } } } }, /unable/i],
  [billing({}), /unable/i],
  [billing([]), /no credit package found/i],
])("distinguishes valid empty plans from provider denials and schema errors (%#)", async (response, expected) => {
  proxyAwareFetch.mockResolvedValueOnce(Response.json(response));
  const data = await usage("codebuddy-intl");
  expect(data.message).toMatch(expected);
  expect(data.message).toContain("CodeBuddy Intl");
  expect(JSON.stringify(data)).not.toMatch(/fixture-access|CodeBuddy CN/);
});

it.each([401, 403, 429, 307, 206, 200])("cancels rejected or oversized billing responses and does not leak details (HTTP %i)", async status => {
  const cancel = vi.fn();
  const input = new ReadableStream({ cancel });
  proxyAwareFetch.mockResolvedValueOnce(new Response(input, {
    status, headers: { "content-length": String(UPSTREAM_QUOTA_MAX_RESPONSE_BYTES + 1), location: "https://private.invalid" },
  }));
  const data = await usage("codebuddy-cn");
  expect(data.quotas).toBeUndefined();
  if (status === 401) expect(data.message).toMatch(/expired/i);
  else expect(data.message).not.toMatch(/expired|private|connected/i);
  expect(cancel).toHaveBeenCalledOnce();
  expect(input.locked).toBe(false);
  expect(proxyAwareFetch).toHaveBeenCalledOnce();
});

it("retains caller abort identity during a pending billing read and releases the upstream reader", async () => {
  const started = Promise.withResolvers();
  const controller = new AbortController();
  const cancel = vi.fn();
  const input = new ReadableStream({ pull() { started.resolve(); }, cancel }, { highWaterMark: 0 });
  proxyAwareFetch.mockResolvedValueOnce(new Response(input));
  const pending = usage("codebuddy-intl", controller.signal);
  await started.promise;
  const reason = new Error("caller stopped");
  controller.abort(reason);
  await expect(pending).rejects.toBe(reason);
  expect(cancel).toHaveBeenCalledOnce();
  expect(input.locked).toBe(false);
});

it("rejects a partial or malformed quota envelope rather than reporting a connected account", async () => {
  proxyAwareFetch.mockResolvedValueOnce(new Response(JSON.stringify(billing([])), { headers: { "content-length": "8192" } }))
    .mockRejectedValueOnce(new Error(token));
  for (let i = 0; i < 2; i++) {
    const data = await usage("codebuddy-intl");
    expect(data.message).toMatch(/unable/i);
    expect(data.message).not.toMatch(/private|connected/i);
  }
});
