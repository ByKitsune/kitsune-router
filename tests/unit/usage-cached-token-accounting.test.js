import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const provider = "cached-usage-fixture";
const model = "embedding-fixture";
const baseUsage = { prompt_tokens: 100, completion_tokens: 0, total_tokens: 100 };
const entry = (eventId, tokens, overrides) => ({ eventId, provider, model, tokens, ...overrides });
const testGlobals = ["_dbAdapter", "_pendingRequests", "_lastErrorProvider", "_statsEmitter", "_pendingTimers", "_recentRing", "_connectionMapCache", "_statsEmitTimers", "_requestFailureCounts"];
let directory, previous, driver, db, usage;

beforeEach(async () => {
  previous = new Map(testGlobals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of testGlobals) delete globalThis[key];
  directory = await mkdtemp(join(tmpdir(), "kitsune-cached-usage-"));
  vi.stubEnv("DATA_DIR", directory);
  vi.resetModules();
  driver = await import("@/lib/db/driver.js");
  db = await driver.getAdapter();
  usage = await import("@/lib/db/repos/usageRepo.js");
  const { updatePricing } = await import("@/lib/db/repos/pricingRepo.js");
  await updatePricing({ [provider]: {
    [model]: { input: 2, output: 4, cached: 0.5 },
    "unknown-cache": { input: 2, output: 4, cached: null },
  } });
});

afterEach(async () => {
  await driver?.closeDb();
  for (const timer of Object.values(globalThis._statsEmitTimers || {})) clearTimeout(timer);
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

describe("nested cached token accounting", () => {
  it("prices compatible prompt and Responses cache counters while retaining raw payloads", async () => {
    const embedding = { ...baseUsage, prompt_tokens_details: { cached_tokens: 40 } };
    const responses = { input_tokens: 100, output_tokens: 0, total_tokens: 100, input_tokens_details: { cached_tokens: 20 } };
    await usage.saveRequestUsage(entry("embedding", embedding, { endpoint: "/v1/embeddings" }));
    await usage.saveRequestUsage(entry("responses", responses, { endpoint: "/v1/responses" }));

    const history = await usage.getUsageHistory();
    expect(history.map(row => row.tokens)).toEqual([embedding, responses]);
    expect(history[0]).toMatchObject({ inputCost: 0.00012, cachedCost: 0.00002 });
    expect(history[0].cost).toBeCloseTo(0.00014, 12);
    expect(history[1]).toMatchObject({ inputCost: 0.00016, cachedCost: 0.00001 });
    expect(history[1].cost).toBeCloseTo(0.00017, 12);
    for (const period of ["all", "24h"]) {
      const stats = await usage.getUsageStats(period);
      expect(stats).toMatchObject({ totalPromptTokens: 200, totalCachedTokens: 60 });
      expect(stats.totalCost).toBeCloseTo(0.00031, 12);
      expect(stats.byProvider[provider].cachedTokens).toBe(60);
      expect(Object.values(stats.byEndpoint)).toEqual(expect.arrayContaining([
        expect.objectContaining({ endpoint: "/v1/embeddings", cachedTokens: 40 }),
        expect.objectContaining({ endpoint: "/v1/responses", cachedTokens: 20 }),
      ]));
    }
    expect((await usage.getActiveRequests()).recentRequests.map(row => row.cachedTokens)).toEqual([20, 40]);
  });

  it("honors explicit zero and legacy aliases and preserves unknown prices for measured cache", async () => {
    const nested = { ...baseUsage, prompt_tokens_details: { cached_tokens: 40 } };
    await usage.saveRequestUsage(entry("flat-zero", { ...nested, cached_tokens: 0 }));
    await usage.saveRequestUsage(entry("legacy", { ...nested, cache_read_input_tokens: 5 }));
    await usage.saveRequestUsage(entry("nested-zero", { ...baseUsage, prompt_tokens_details: { cached_tokens: 0 }, input_tokens_details: { cached_tokens: 40 } }));
    await usage.saveRequestUsage(entry("unpriced", nested, { model: "unknown-cache" }));
    const malformed = { ...baseUsage, prompt_tokens_details: { cached_tokens: null } };
    await usage.saveRequestUsage(entry("malformed", malformed));

    const history = await usage.getUsageHistory();
    expect(history.slice(0, 3).map(row => row.cachedCost)).toEqual([0, 0.0000025, 0]);
    expect(history[3]).toMatchObject({ inputCost: 0.00012, cachedCost: null, cost: null });
    expect(history[4]).toMatchObject({ tokens: malformed, inputCost: null, cachedCost: null, cost: null });
    for (const period of ["all", "24h"]) {
      const stats = await usage.getUsageStats(period);
      expect(stats.totalCachedTokens).toBe(45);
      expect(stats.costCoverage.cachedCost).toMatchObject({ knownCost: 0.0000025, unknownRequests: 2 });
    }
  });

  it("moves the original daily cache contribution when filling an old or new endpoint", async () => {
    const old = entry("older", baseUsage);
    const current = entry("current", { ...baseUsage, prompt_tokens_details: { cached_tokens: 10 } });
    await usage.saveRequestUsage(old);
    const historicalRaw = { ...baseUsage, prompt_tokens_details: { cached_tokens: 40 } };
    // Before the fix, this raw payload projected zero cache tokens and stored
    // no projected counter. Recreate that existing row without rescanning it.
    db.run("UPDATE usageHistory SET tokens = ?, meta = json_remove(meta, '$.projectedCachedTokens') WHERE eventId = ?",
      [JSON.stringify(historicalRaw), old.eventId]);
    await usage.saveRequestUsage(current);
    await usage.saveRequestUsage({ ...old, endpoint: "/old" });

    let stats = await usage.getUsageStats("all");
    expect(stats.totalCachedTokens).toBe(10);
    expect(Object.values(stats.byEndpoint)).toEqual(expect.arrayContaining([
      expect.objectContaining({ endpoint: "Unknown", cachedTokens: 10 }),
      expect.objectContaining({ endpoint: "/old", cachedTokens: 0 }),
    ]));
    await usage.saveRequestUsage({ ...current, endpoint: "/new" });
    stats = await usage.getUsageStats("all");
    expect(stats.totalCachedTokens).toBe(10);
    expect(Object.values(stats.byEndpoint)).toEqual(expect.arrayContaining([
      expect.objectContaining({ endpoint: "/old", cachedTokens: 0 }),
      expect.objectContaining({ endpoint: "/new", cachedTokens: 10 }),
    ]));
    expect((await usage.getUsageStats("24h")).totalCachedTokens).toBe(50);
    expect((await usage.getUsageHistory())[0]).toMatchObject({ tokens: historicalRaw, cost: 0.0002, cachedCost: 0 });
  });
});
