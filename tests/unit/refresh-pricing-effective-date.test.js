import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { calculateCostFromTokens } from "../../open-sse/providers/pricing.js";

const fixture = vi.hoisted(() => ({ prices: {}, adapter: null, getAdapter: vi.fn(), read: vi.fn(), readOne: vi.fn(), write: vi.fn(() => { throw new Error("Unexpected state write"); }) }));
vi.mock("../../src/lib/db/helpers/kvStore.js", () => ({ makeKv: () => ({ getAll: async () => fixture.prices, set: fixture.write, setMany: fixture.write, remove: fixture.write, clear: fixture.write }) }));
vi.mock("../../src/lib/db/driver.js", () => ({ getAdapter: fixture.getAdapter }));

beforeEach(() => {
  fixture.prices = {};
  vi.resetModules();
  vi.clearAllMocks();
  fixture.read.mockImplementation((sql, keys) => {
    expect(keys).toEqual(["cacheRevision:nodes", "cacheRevision:pricing"]);
    expect(sql).toBe(`SELECT key, value FROM _meta WHERE key IN (${keys.map(() => "?").join(",")})`);
    return keys.map(key => ({ key, value: "0" }));
  });
  fixture.readOne.mockImplementation((sql, keys) => {
    expect(sql).toBe("SELECT value FROM _meta WHERE key = ?");
    expect(keys).toEqual(["cacheRevision:pricing"]);
    return { value: "0" };
  });
  fixture.adapter = { get: fixture.readOne, all: fixture.read, run: fixture.write, exec: fixture.write, transaction: fixture.write, pragma: fixture.write, close: vi.fn() };
  fixture.getAdapter.mockResolvedValue(fixture.adapter);
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("Unexpected network request"); }));
});
afterEach(() => {
  try {
    expect(fixture.getAdapter).toHaveBeenCalled();
    expect(fixture.read).toHaveBeenCalledWith("SELECT key, value FROM _meta WHERE key IN (?,?)", ["cacheRevision:nodes", "cacheRevision:pricing"]);
    expect(fixture.readOne).toHaveBeenCalledWith("SELECT value FROM _meta WHERE key = ?", ["cacheRevision:pricing"]);
    expect(fixture.write).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fixture.adapter.close();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

describe("published future price transitions use the recorded quote date", () => {
  it.each([
    ["2026-11-30T23:59:59Z", 0.012],
    ["2026-12-01T00:00:00Z", null],
    ["2026-12-01T08:00:00Z", 0.024],
  ])("selects the native Argon %s reference without changing old recorded costs", async (timestamp, expected) => {
    const repo = await import("../../src/lib/db/repos/pricingRepo.js");
    const price = await repo.getPricingForModel("gemini", "gemini-4-argon", { timestamp });
    const estimate = expect(calculateCostFromTokens({ prompt_tokens: 1000, completion_tokens: 1000 }, price));
    if (expected === null) estimate.toBeNull();
    else estimate.toBeCloseTo(expected, 12);
  });

  it.each(["gemini", "vertex"])("uses the published %s Flash post-promotion cache rate rather than leaving the old promo forever", async provider => {
    const repo = await import("../../src/lib/db/repos/pricingRepo.js");
    const before = await repo.getPricingForModel(provider, "gemini-3.8-flash", { timestamp: "2026-12-31T12:00:00Z" });
    const after = await repo.getPricingForModel(provider, "gemini-3.8-flash", { timestamp: "2027-01-01T12:00:00Z" });
    const tokens = { prompt_tokens: 100000, cached_tokens: 20000, completion_tokens: 10000, reasoning_tokens: 6000 };
    expect(calculateCostFromTokens(tokens, before)).toBeCloseTo(0.099, 12);
    expect(calculateCostFromTokens(tokens, after)).toBeCloseTo(0.198, 12);
  });

  it("recovers a documented billing redirect only once its date has fully elapsed", async () => {
    const repo = await import("../../src/lib/db/repos/pricingRepo.js");
    const boundary = "2026-12-01T08:00:00Z";
    const live = await repo.getPricingForModel("gemini", "gemini-2.5-pro", { timestamp: boundary });
    const recover = await repo.createHistoricalPricingResolver();
    expect(recover("gemini", "gemini-2.5-pro", "2026-12-01T07:59:59Z")).toBeNull();
    expect(recover("gemini", "gemini-2.5-pro", boundary)).toMatchObject({ input: live.input, output: live.output,
      provenance: { kind: "published-provider-tariff", effectiveFrom: "2026-12-01T08:00:00.000Z" } });
  });

  it("keeps operator zero/null overrides above a dated future quote", async () => {
    fixture.prices = { gemini: { "gemini-4-argon": { input: 0, output: null } } };
    const repo = await import("../../src/lib/db/repos/pricingRepo.js");
    const price = await repo.getPricingForModel("gemini", "gemini-4-argon", { timestamp: "2026-12-02T12:00:00Z" });
    expect(price).toMatchObject({ input: 0, output: null, cached: 0.2 });
    expect(calculateCostFromTokens({ prompt_tokens: 1000, completion_tokens: 1000 }, price)).toBeNull();
  });

  it("keeps GPT-5.6 Sol promotional and list rates on their evidenced dates", async () => {
    const repo = await import("../../src/lib/db/repos/pricingRepo.js");
    const tokens = { prompt_tokens: 1000, completion_tokens: 1000 };
    const price = timestamp => repo.getPricingForModel("openai", "gpt-5.6-sol", { timestamp });
    expect(calculateCostFromTokens(tokens, await price("2026-11-21T23:59:59Z"))).toBeCloseTo(0.024, 12);
    expect(calculateCostFromTokens(tokens, await price("2026-11-22T00:00:00Z"))).toBeNull();
    expect(calculateCostFromTokens(tokens, await price("2026-12-02T12:25:55.734Z"))).toBeNull();
    expect(calculateCostFromTokens(tokens, await price("2026-12-02T12:25:55.735Z"))).toBeCloseTo(0.035, 12);
    const recover = await repo.createHistoricalPricingResolver();
    expect(recover("openai", "gpt-5.6", "2026-11-21T23:59:59Z")).toMatchObject({ input: 4,
      provenance: { kind: "published-provider-tariff", effectiveUntil: "2026-11-22T00:00:00Z" } });
    expect(recover("openai", "gpt-5.6-sol", "2026-11-22T05:00:00Z")).toBeNull();
    expect(recover("openai", "gpt-5.6-sol", "2026-12-02T12:25:55.735Z")).toMatchObject({ input: 5,
      provenance: { kind: "published-provider-tariff", effectiveFrom: "2026-12-02T12:25:55.735Z" } });
  });

  it("does not roll a nonexistent November date into the next published tariff", async () => {
    const repo = await import("../../src/lib/db/repos/pricingRepo.js");
    const price = await repo.getPricingForModel("gemini", "gemini-4-argon", { timestamp: "2026-11-31T02:00:00Z" });
    expect(calculateCostFromTokens({ prompt_tokens: 1000, completion_tokens: 1000 }, price)).toBeNull();
  });
});
