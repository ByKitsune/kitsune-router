import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fixtureEnv = ["DATA_DIR", "TMPDIR", "JWT_SECRET", "API_KEY_SECRET", "MACHINE_ID_SALT"];
const usageGlobals = ["_pendingRequests", "_lastErrorProvider", "_statsEmitter", "_pendingTimers", "_recentRing", "_connectionMapCache", "_statsEmitTimers"];
const shutdownEvents = ["beforeExit", "SIGINT", "SIGTERM", "exit"];
const provider = "usage-null-cost-fixture";
const model = "synthetic-metered-model";
const fullTariff = { input: 2, output: 8, cached: 0.5, cache_creation: 3, reasoning: 10 };
const defaultTokens = { prompt_tokens: 1000, completion_tokens: 500 };
let originalEnv;
let originalGlobals;
let originalAdapter;
let originalListeners;
let dataDir;
let usage;
let pricing;
let db;

function request(overrides = {}) {
  return {
    timestamp: new Date().toISOString(),
    provider,
    model,
    connectionId: "synthetic-connection",
    apiKey: "sk-synthetic-usage-key-not-a-secret",
    endpoint: "/v1/chat/completions",
    tokens: { ...defaultTokens },
    ...overrides,
  };
}

async function saveWithTariff(tariff, overrides = {}) {
  await pricing.updatePricing({ [provider]: { [model]: tariff } });
  const entry = request(overrides);
  await usage.saveRequestUsage(entry);
  return entry;
}

function expectGroupCosts(stats, expected, count) {
  for (const axis of ["byProvider", "byModel", "byAccount", "byApiKey", "byEndpoint"]) {
    const groups = Object.values(stats[axis]);
    expect(groups, axis).toHaveLength(1);
    expect(groups[0], axis).toMatchObject({ requests: count, cost: expected });
  }
}

beforeEach(async () => {
  originalEnv = Object.fromEntries(fixtureEnv.map((key) => [key, process.env[key]]));
  originalGlobals = Object.fromEntries(usageGlobals.map((key) => [key, global[key]]));
  originalAdapter = global._dbAdapter;
  originalListeners = new Map(shutdownEvents.map((event) => [event, new Set(process.listeners(event))]));
  dataDir = undefined;
  for (const key of usageGlobals) delete global[key];
  delete global._dbAdapter;
  await mkdir(tmpdir(), { recursive: true });
  dataDir = await mkdtemp(join(tmpdir(), "kitsunerouter-usage-null-cost-"));
  process.env.DATA_DIR = join(dataDir, "data");
  process.env.TMPDIR = dataDir;
  process.env.JWT_SECRET = "synthetic-null-cost-jwt-secret-32-bytes-minimum";
  process.env.API_KEY_SECRET = "synthetic-null-cost-api-key-secret";
  process.env.MACHINE_ID_SALT = "synthetic-null-cost-machine-salt";
  vi.resetModules();
  usage = await import("../../src/lib/db/repos/usageRepo.js");
  pricing = await import("../../src/lib/db/repos/pricingRepo.js");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-17T12:34:45.000Z"));
  const { getAdapter } = await import("../../src/lib/db/driver.js");
  db = await getAdapter();
});

afterEach(async () => {
  try {
    await global._dbAdapter?.instance?.close();
  } finally {
    vi.restoreAllMocks();
    for (const timer of Object.values(global._pendingTimers || {})) clearTimeout(timer);
    for (const timer of Object.values(global._statsEmitTimers || {})) clearTimeout(timer);
    vi.useRealTimers();
    for (const event of shutdownEvents) {
      for (const listener of process.listeners(event)) {
        if (!originalListeners.get(event).has(listener)) process.removeListener(event, listener);
      }
    }
    for (const key of usageGlobals) {
      if (originalGlobals[key] === undefined) delete global[key];
      else global[key] = originalGlobals[key];
    }
    if (originalAdapter === undefined) delete global._dbAdapter;
    else global._dbAdapter = originalAdapter;
    for (const key of fixtureEnv) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    vi.resetModules();
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
  }
});

describe("SQLite usage consumers preserve unknown cost", () => {
  it("recovers only usage covered by dated provider evidence and updates retained aggregates once", async () => {
    const { createModelsDevPricingObservation, setModelsDevPricingObservationSource } = await import("../../open-sse/providers/metadata/modelsDevPricing.js");
    const model = "synthetic-history-recovery";
    const provider = "openrouter";
    const when = "2026-10-17T19:34:45+07:00";
    await usage.saveRequestUsage(request({ provider, model, timestamp: "2026-10-17T10:00:00Z" }));
    await usage.saveRequestUsage(request({ provider, model, timestamp: when }));
    await usage.saveRequestUsage(request({ model: "synthetic-unknown" }));
    await usage.saveRequestUsage(request({ provider, model, tokens: { ...defaultTokens, actualServiceTier: "fast" } }));
    const immutableFields = "SELECT timestamp, sourceTimestamp, provider, model, connectionId, apiKey, endpoint, tokens FROM usageHistory ORDER BY id";
    const originalFields = db.all(immutableFields);
    await usage.getActiveRequests();
    await pricing.updatePricing({ openrouter: { [model]: { input: 100, output: 100 } } });
    const observed = createModelsDevPricingObservation({ openrouter: { models: {
      [model]: { id: model, cost: { input: 3, output: 6 }, modalities: { input: ["text"], output: ["text"] } },
    } } }, { url: "https://models.dev/api.json", verifiedAtUtc: "2026-10-17T11:00:00Z", sha256: "a".repeat(64) });
    setModelsDevPricingObservationSource(() => [observed]);
    try {
      expect(await usage.recoverUnpricedUsage()).toEqual({ checked: 4, recovered: 1 });
      const { closeDb, getAdapter } = await import("../../src/lib/db/driver.js");
      await closeDb();
      db = await getAdapter();
      expect(await usage.recoverUnpricedUsage()).toEqual({ checked: 3, recovered: 0 });
      const rows = db.all("SELECT cost, meta FROM usageHistory ORDER BY id");
      expect(rows.map(row => row.cost)).toEqual([null, 0.006, null, null]);
      expect(db.all(immutableFields)).toEqual(originalFields);
      expect(JSON.parse(rows[1].meta)).toMatchObject({
        quote: { timestamp: when, pricing: null, breakdown: { totalCost: null } },
        recoveredQuote: { timestamp: "2026-10-17T12:34:45.000Z", pricing: { provenance: { sha256: "a".repeat(64) } }, breakdown: { totalCost: 0.006 } },
      });
      const { recentRequests } = await usage.getActiveRequests();
      expect(recentRequests.filter(row => row.model === model).map(row => row.cost)).toEqual([null, 0.006, null]);
      const stats = await usage.getUsageStats("all");
      expect(stats.byModel[`${model} (${provider})`]).toMatchObject({ requests: 3, cost: null,
        costCoverage: { totalCost: { knownCost: 0.006, unknownRequests: 2 } } });
      const daily = JSON.parse(db.get("SELECT data FROM usageDaily").data);
      for (const axis of ["byProvider", "byModel", "byAccount", "byApiKey", "byEndpoint"]) {
        expect(Object.values(daily[axis]).some(row => row.costCoverage.totalCost.knownCost === 0.006)).toBe(true);
      }
    } finally {
      setModelsDevPricingObservationSource(null);
    }
  });

  it("recovers usage using a provider tariff published at an earlier date", async () => {
    const provider = "cohere";
    const model = "command-a-03-2025";
    const missing = vi.spyOn(pricing, "getPricingForModel").mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    await usage.saveRequestUsage(request({ provider, model, timestamp: "2025-03-13T23:59:59Z" }));
    await usage.saveRequestUsage(request({ provider, model, timestamp: "2025-03-14T12:00:00Z" }));
    missing.mockRestore();
    expect(db.all("SELECT cost FROM usageHistory ORDER BY id").map(row => row.cost)).toEqual([null, null]);
    expect(await usage.recoverUnpricedUsage()).toEqual({ checked: 2, recovered: 1 });
    const rows = db.all("SELECT cost, meta FROM usageHistory ORDER BY id");
    expect(rows.map(row => row.cost)).toEqual([null, 0.0075]);
    expect(JSON.parse(rows[1].meta).recoveredQuote.pricing.provenance).toMatchObject({
      kind: "published-provider-tariff", effectiveFrom: "2025-03-14T00:00:00Z",
    });
  });

  it("retains an operator's recorded unknown rate after that override is removed", async () => {
    const provider = "cohere";
    const model = "command-a-03-2025";
    const tariff = { output: null };
    await pricing.updatePricing({ [provider]: { [model]: tariff } });
    const at = { provider, model, timestamp: "2025-03-14T12:00:00Z" };
    await usage.saveRequestUsage(request({ ...at, eventId: "operator-quote" }));
    await usage.saveRequestUsage(request({ ...at, eventId: "legacy-operator-quote" }));
    const legacy = JSON.parse(db.get("SELECT meta FROM usageHistory WHERE eventId = ?", ["legacy-operator-quote"]).meta);
    delete legacy.quote.pricing.provenance;
    db.run("UPDATE usageHistory SET meta = ? WHERE eventId = ?", [JSON.stringify(legacy), "legacy-operator-quote"]);
    const before = db.all("SELECT cost, meta FROM usageHistory ORDER BY id");
    expect(before.every(row => row.cost === null)).toBe(true);
    expect(JSON.parse(before[0].meta).quote.pricing.provenance).toEqual({ kind: "operator-override", overriddenFields: ["output"] });
    await pricing.resetPricing(provider, model);
    expect(await usage.recoverUnpricedUsage()).toEqual({ checked: 2, recovered: 0 });
    expect(db.all("SELECT cost, meta FROM usageHistory ORDER BY id")).toEqual(before);
  });

  it("checks newer pricing evidence after an overlapping recovery finishes", async () => {
    const provider = "cohere";
    const model = "command-a-03-2025";
    const missing = vi.spyOn(pricing, "getPricingForModel").mockResolvedValueOnce(null);
    await usage.saveRequestUsage(request({ provider, model, timestamp: "2025-03-14T12:00:00Z" }));
    missing.mockRestore();
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const resolver = vi.spyOn(pricing, "createHistoricalPricingResolver").mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return () => null;
    });
    const initial = usage.recoverUnpricedUsage();
    await started.promise;
    const newer = usage.recoverUnpricedUsage();
    await new Promise(resolve => setImmediate(resolve));
    const startedBeforeRelease = resolver.mock.calls.length;
    release.resolve();
    expect(await Promise.all([initial, newer])).toEqual([{ checked: 1, recovered: 0 }, { checked: 1, recovered: 1 }]);
    expect(startedBeforeRelease).toBe(1);
    expect(db.get("SELECT cost FROM usageHistory").cost).toBe(0.0075);
  });

  it("persists an unpriced request as NULL and retains unused zero components in recent usage", async () => {
    const entry = request();
    await usage.saveRequestUsage(entry);

    expect(db.get("SELECT cost, promptTokens, completionTokens FROM usageHistory"))
      .toMatchObject({ cost: null, promptTokens: 1000, completionTokens: 500 });
    expect(entry).toMatchObject({ cost: null, inputCost: null, cachedCost: 0, outputCost: null });
    expect((await usage.getUsageHistory())[0])
      .toMatchObject({ cost: null, inputCost: null, cachedCost: 0, outputCost: null });

    const active = await usage.getActiveRequests();
    expect(active.recentRequests).toHaveLength(1);
    expect(active.recentRequests[0]).toMatchObject({ cost: null, inputCost: null, cachedCost: 0, outputCost: null });
  });

  it("keeps a known input subtotal when a used output tariff is unknown", async () => {
    const entry = await saveWithTariff({ input: 2 });
    expect(entry).toMatchObject({ cost: null, cachedCost: 0, outputCost: null });
    expect(entry.inputCost).toBeCloseTo(0.002, 12);
    const history = await usage.getUsageHistory();
    expect(history[0]).toMatchObject({ cost: null, cachedCost: 0, outputCost: null });
    expect(history[0].inputCost).toBeCloseTo(0.002, 12);

    const day = JSON.parse(db.get("SELECT data FROM usageDaily").data);
    expect(day).toMatchObject({ requests: 1, cost: null, cachedCost: 0, outputCost: null });
    expect(day.inputCost).toBeCloseTo(0.002, 12);
  });

  it.each([
    { label: "cache reads", tariff: { input: 2, output: 8 }, tokens: { prompt_tokens: 100, cached_tokens: 100 }, expected: { inputCost: 0, cachedCost: null, outputCost: 0 } },
    { label: "cache writes", tariff: { input: 2, output: 8 }, tokens: { prompt_tokens: 100, cache_creation_input_tokens: 100 }, expected: { inputCost: null, cachedCost: 0, outputCost: 0 } },
    { label: "non-reasoning output", tariff: { input: 2, output: null, reasoning: 10 }, tokens: { completion_tokens: 500, reasoning_tokens: 100 }, expected: { inputCost: 0, cachedCost: 0, outputCost: null } },
  ])("does not coerce an unknown used $label component when collapsing the breakdown", async ({ tariff, tokens, expected }) => {
    const entry = await saveWithTariff(tariff, { tokens });
    expect(entry).toMatchObject({ cost: null, ...expected });
    expect((await usage.getUsageHistory())[0]).toMatchObject({ cost: null, ...expected });
  });

  it.each([
    ["known", "unknown"],
    ["unknown", "known"],
  ])("propagates mixed request costs through every live/daily group and chart in %s then %s order", async (first, second) => {
    for (const kind of [first, second]) {
      await saveWithTariff(kind === "known" ? fullTariff : { input: 2 });
    }

    for (const period of ["today", "24h", "7d", "30d", "60d", "all"]) {
      const stats = await usage.getUsageStats(period);
      expect(stats, period).toMatchObject({ totalRequests: 2, totalPromptTokens: 2000, totalCompletionTokens: 1000, totalCost: null });
      expect(stats, period).toMatchObject({ inputCost: 0.004, cachedCost: 0, outputCost: null });
      expectGroupCosts(stats, null, 2);
      for (const axis of ["byProvider", "byModel", "byAccount", "byApiKey", "byEndpoint"]) {
        const group = Object.values(stats[axis])[0];
        expect(group, `${period}:${axis}`).toMatchObject({ inputCost: 0.004, cachedCost: 0, outputCost: null });
      }
      expect(stats.last10Minutes.filter((bucket) => bucket.requests > 0)).toEqual([
        { requests: 2, promptTokens: 2000, completionTokens: 1000, totalTokens: 3000, cost: null },
      ]);
    }
    for (const period of ["today", "24h", "7d", "30d", "60d"]) {
      const buckets = await usage.getChartData(period);
      const used = buckets.filter((bucket) => bucket.tokens > 0);
      expect(used, period).toHaveLength(1);
      expect(used[0], period).toMatchObject({ tokens: 3000, cost: null });
      expect(buckets.filter((bucket) => bucket.tokens === 0).every((bucket) => bucket.cost === 0)).toBe(true);
    }
  });

  it("truncates today's chart at the current hour instead of inventing future buckets (#6093)", async () => {
    const HOUR_MS = 60 * 60 * 1000;
    const now = Date.now();
    const startOfDay = new Date(now);
    startOfDay.setHours(0, 0, 0, 0);
    const expected = Math.floor((now - startOfDay.getTime()) / HOUR_MS) + 1;
    const buckets = await usage.getChartData("today");
    expect(buckets).toHaveLength(expected);
    expect(buckets.length).toBeLessThanOrEqual(24);
  });

  it("pages usage history by cursor instead of materializing everything (OmniRoute#22825 analog)", async () => {
    for (let i = 0; i < 3; i++) await saveWithTariff(fullTariff);
    const firstPage = await usage.getUsageHistory({ limit: 2 });
    expect(firstPage).toHaveLength(2);
    expect(firstPage[0].id).toBeLessThan(firstPage[1].id);
    const rest = await usage.getUsageHistory({ afterId: firstPage[1].id });
    expect(rest).toHaveLength(1);
    expect(rest[0].id).toBeGreaterThan(firstPage[1].id);
    // Legacy unbounded read still returns everything.
    expect(await usage.getUsageHistory()).toHaveLength(3);
  });

  it.each([
    ["known", "unknown"],
    ["unknown", "known"],
  ])("does not lose unknown costs while merging separate days in %s then %s order", async (first, second) => {
    const dates = [1, 2].map((daysAgo) => {
      const date = new Date();
      date.setDate(date.getDate() - daysAgo);
      date.setHours(12, 0, 0, 0);
      return date.toISOString();
    });
    for (const [index, kind] of [first, second].entries()) {
      await saveWithTariff(kind === "known" ? fullTariff : { input: 2 }, { timestamp: dates[index] });
    }
    for (const period of ["7d", "30d", "60d", "all"]) {
      const stats = await usage.getUsageStats(period);
      expect(stats).toMatchObject({ totalRequests: 2, totalCost: null });
      expectGroupCosts(stats, null, 2);
      expect(stats).toMatchObject({ inputCost: 0.004, cachedCost: 0, outputCost: null });
    }
    const usedBuckets = (await usage.getChartData("7d")).filter((bucket) => bucket.tokens > 0);
    expect(usedBuckets).toHaveLength(2);
    expect(usedBuckets.map((bucket) => bucket.cost)).toContain(null);
    expect(usedBuckets.find((bucket) => bucket.cost !== null).cost).toBeCloseTo(0.006, 12);
  });

  it("retains honest zeroes for both actual free tariffs and zero-token unpriced requests", async () => {
    await saveWithTariff({ input: 0, output: 0, cached: 0, cache_creation: 0, reasoning: 0 });
    await usage.saveRequestUsage(request({ model: "synthetic-unpriced-zero-usage", tokens: { prompt_tokens: 0, completion_tokens: 0 } }));
    expect((await usage.getUsageHistory()).map((row) => row.cost)).toEqual([0, 0]);
    for (const period of ["today", "24h", "7d", "all"]) {
      const stats = await usage.getUsageStats(period);
      expect(stats).toMatchObject({ totalRequests: 2, totalPromptTokens: 1000, totalCompletionTokens: 500, totalCost: 0 });
      expect(Object.values(stats.byModel).every((row) => row.cost === 0)).toBe(true);
      expect(stats.last10Minutes.every((row) => row.cost === 0)).toBe(true);
    }
    expect((await usage.getChartData("7d")).every((bucket) => bucket.cost === 0)).toBe(true);
  });

  it("keeps recorded known tariffs and custom overrides unchanged after later tariff edits", async () => {
    const entry = await saveWithTariff(fullTariff, {
      tokens: { prompt_tokens: 1000, cached_tokens: 200, cache_creation_input_tokens: 100, completion_tokens: 500, reasoning_tokens: 100 },
    });
    expect(entry.cost).toBeCloseTo(0.006, 12);
    expect(entry.inputCost).toBeCloseTo(0.0017, 12);
    expect(entry.cachedCost).toBeCloseTo(0.0001, 12);
    expect(entry.outputCost).toBeCloseTo(0.0042, 12);
    await pricing.updatePricing({ [provider]: { [model]: { input: 100, output: 100 } } });
    const row = (await usage.getUsageHistory())[0];
    expect(row.cost).toBeCloseTo(0.006, 12);
    expect(row.inputCost).toBeCloseTo(0.0017, 12);
    expect(row.outputCost).toBeCloseTo(0.0042, 12);
    for (const period of ["today", "7d", "all"]) {
      const stats = await usage.getUsageStats(period);
      expect(stats.totalCost).toBeCloseTo(0.006, 12);
      expect(Object.values(stats.byModel)[0].cost).toBeCloseTo(0.006, 12);
    }
  });

  it("preserves an existing published tariff and a partial custom override through an inherited context tier", async () => {
    const published = request({ provider: "openai", model: "gpt-4.1" });
    await usage.saveRequestUsage(published);
    expect((await usage.getUsageHistory({ provider: "openai" }))[0].cost).toBeCloseTo(0.006, 12);

    await pricing.updatePricing({ openai: { "gpt-5.4": { input: 0 } } });
    const overridden = request({ provider: "openai", model: "gpt-5.4", tokens: { prompt_tokens: 300000, completion_tokens: 1000 } });
    await usage.saveRequestUsage(overridden);
    expect(overridden.inputCost).toBe(0);
    expect(overridden.cost).toBeCloseTo(0.0225, 12);
    const stats = await usage.getUsageStats("today");
    expect(stats.totalRequests).toBe(2);
    expect(stats.totalCost).toBeCloseTo(0.0285, 12);
  });

  it("keeps opted-in Codex API equivalents as a known subtotal beside earlier unpriced requests", async () => {
    vi.setSystemTime(new Date("2026-12-22T18:00:00.000Z"));
    const { updateSettings } = await import("@/lib/db/repos/settingsRepo.js");
    const apiKey = "codex-key-fixture";
    db.run("INSERT INTO apiKeys(id,key,name,createdAt) VALUES('owner',?,'Owner','1')", [apiKey]);
    const record = async model => usage.saveRequestUsage(request({ provider: "codex", model, apiKey,
      tokens: { prompt_tokens: 1000, completion_tokens: 100, cached_tokens: 500 } }));
    await updateSettings({ subscriptionApiEstimates: false });
    await record("gpt-6.2-sol");
    await updateSettings({ subscriptionApiEstimates: true });
    await record("gpt-6.2-sol[1m]");
    await record("gpt-6.2-astra");
    await updateSettings({ subscriptionApiEstimates: false });
    const [unpriced, sol, astra] = await usage.getUsageHistory();
    expect(unpriced.cost).toBeNull();
    expect(sol.cost).toBeCloseTo(0.00205, 12);
    expect(astra.cost).toBeCloseTo(0.0082, 12);
    for (const report of [await usage.getKeyUsage("today", "owner"), await usage.getKeyUsage("all", "owner")]) {
      expect(report).toMatchObject([{ requests: 3, totalTokens: 3300, cost: null,
        costCoverage: { totalCost: { knownCost: expect.closeTo(0.01025, 12), unknownRequests: 1 } } }]);
    }
    expect((await usage.getKeyUsageSummary("owner"))[0].all.cost).toBeNull();
    expect((await usage.getUsageStats("all")).totalCost).toBeNull();
  });

  it("does not reprice a saved request object during a later endpoint backfill", async () => {
    const entry = await saveWithTariff(fullTariff, { endpoint: undefined });
    await pricing.updatePricing({ [provider]: { [model]: { input: 100, output: 100 } } });
    entry.endpoint = "/v1/chat/completions";
    await usage.saveRequestUsage(entry);
    expect(entry.cost).toBeCloseTo(0.006, 12);
    const { recentRequests } = await usage.getActiveRequests();
    expect(recentRequests).toHaveLength(1);
    expect(recentRequests[0]).toMatchObject({ endpoint: "/v1/chat/completions" });
    expect(recentRequests[0].cost).toBeCloseTo(0.006, 12);
    expect((await usage.getUsageHistory())[0]).toMatchObject({ endpoint: "/v1/chat/completions" });
    expect((await usage.getUsageHistory())[0].cost).toBeCloseTo(0.006, 12);
    expect((await usage.getUsageStats("all")).totalRequests).toBe(1);
  });

  it("does not reprice historical zero rows or mark absent legacy component fields unknown", async () => {
    const timestamp = new Date().toISOString();
    const date = new Date(timestamp);
    const dateKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    db.run("INSERT INTO usageHistory(timestamp, provider, model, promptTokens, completionTokens, cost, tokens, meta) VALUES(?, ?, ?, ?, ?, ?, ?, ?)", [timestamp, provider, model, 1000, 500, 0, JSON.stringify(defaultTokens), "{}"]);
    db.run("INSERT INTO usageDaily(dateKey, data) VALUES(?, ?)", [dateKey, JSON.stringify({
      requests: 1, promptTokens: 1000, completionTokens: 500, cost: 0,
      byProvider: { [provider]: { requests: 1, promptTokens: 1000, completionTokens: 500, cost: 0 } },
      byModel: { [`${model}|${provider}`]: { requests: 1, cost: 0, rawModel: model, provider } },
    })]);
    const history = await usage.getUsageHistory();
    expect(history[0].cost).toBe(0);
    expect(history[0].inputCost).toBeUndefined();
    for (const period of ["today", "24h", "7d", "all"]) {
      const stats = await usage.getUsageStats(period);
      expect(stats).toMatchObject({ totalRequests: 1, totalCost: 0 });
      expect(Object.values(stats.byModel)[0].cost).toBe(0);
      expect(Object.values(stats.byModel)[0].inputCost).toBeUndefined();
    }
    expect(db.get("SELECT cost, meta FROM usageHistory")).toMatchObject({ cost: 0, meta: "{}" });
  });

  it.each([
    { label: "positive input/output", tokens: defaultTokens, expected: { cost: null, inputCost: null, cachedCost: 0, outputCost: null } },
    { label: "cache-only input", tokens: { prompt_tokens: 100, cached_tokens: 100 }, expected: { cost: null, inputCost: 0, cachedCost: null, outputCost: 0 } },
    { label: "zero usage", tokens: { prompt_tokens: 0, completion_tokens: 0 }, expected: { cost: 0, inputCost: 0, cachedCost: 0, outputCost: 0 } },
  ])("saves $label with honest component costs when the calculator fails", async ({ tokens, expected }) => {
    await pricing.updatePricing({ [provider]: { [model]: fullTariff } });
    const calculator = await import("../../open-sse/providers/pricing.js");
    vi.spyOn(calculator, "calculateCostBreakdown").mockImplementation(() => {
      throw new Error("synthetic calculator failure");
    });
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    const entry = request({ tokens });
    await usage.saveRequestUsage(entry);
    expect(diagnostic).toHaveBeenCalledExactlyOnceWith("Error calculating cost:", expect.objectContaining({ message: "synthetic calculator failure" }));
    expect((await usage.getUsageHistory())[0]).toMatchObject(expected);
    expect(db.get("SELECT COUNT(*) AS n FROM usageHistory").n).toBe(1);
  });

  it("serializes null through real chart and history API consumers without dropping usage", async () => {
    await saveWithTariff({ input: 2 });
    const { GET: chartGET } = await import("../../src/app/api/usage/chart/route.js");
    const { GET: historyGET } = await import("../../src/app/api/usage/history/route.js");
    const { createDashboardAuthToken } = await import("../../src/lib/auth/dashboardSession.js");
    const { NextRequest } = await import("next/server");
    const headers = { cookie: `auth_token=${await createDashboardAuthToken()}` };
    const chartResponse = await chartGET(new NextRequest("http://localhost/api/usage/chart?period=today", { headers }));
    expect(chartResponse.status).toBe(200);
    expect((await chartResponse.json()).filter((bucket) => bucket.tokens > 0)[0])
      .toMatchObject({ tokens: 1500, cost: null });
    const historyResponse = await historyGET(new NextRequest("http://localhost/api/usage/history", { headers }));
    expect(historyResponse.status).toBe(200);
    const stats = await historyResponse.json();
    expect(stats).toMatchObject({ totalRequests: 1, totalPromptTokens: 1000, totalCompletionTokens: 500, totalCost: null });
    expectGroupCosts(stats, null, 1);
  });

  it("preserves unknown legacy JSON costs while retaining explicit zero", async () => {
    await db.close();
    const legacyDir = join(dataDir, "legacy-import");
    await mkdir(legacyDir);
    await writeFile(join(legacyDir, "usage.json"), JSON.stringify({ history: [
      request({ model: "legacy-null", cost: null, inputCost: null, cachedCost: 0, outputCost: null }),
      request({ model: "legacy-free", cost: 0 }),
      request({ model: "legacy-missing" }),
    ] }));
    process.env.DATA_DIR = legacyDir;
    for (const key of usageGlobals) delete global[key];
    delete global._dbAdapter;
    vi.resetModules();
    usage = await import("../../src/lib/db/repos/usageRepo.js");
    const history = await usage.getUsageHistory();
    expect(history.map((row) => row.cost)).toEqual([null, 0, null]);
    expect(history[0]).toMatchObject({ inputCost: null, cachedCost: 0, outputCost: null });
    const stats = await usage.getUsageStats("24h");
    expect(stats).toMatchObject({ totalRequests: 3, totalPromptTokens: 3000, totalCompletionTokens: 1500, totalCost: null });
  });

  it.each([
    { label: "unknown", tariff: { input: 2 }, cost: null },
    { label: "known-free", tariff: { input: 0, output: 0 }, cost: 0 },
    { label: "known-paid", tariff: fullTariff, cost: 0.006 },
  ])("does not publish a false-zero Prometheus cost for $label pricing", async ({ tariff, cost }) => {
    await saveWithTariff(tariff);
    const { createDashboardAuthToken } = await import("../../src/lib/auth/dashboardSession.js");
    const { NextRequest } = await import("next/server");
    const { GET } = await import("../../src/app/api/metrics/route.js");
    expect((await GET(new NextRequest("http://localhost/api/metrics"))).status).toBe(401);
    const token = await createDashboardAuthToken();
    const response = await GET(new NextRequest("http://localhost/api/metrics", {
      headers: { cookie: `auth_token=${token}` },
    }));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toMatch(/^kitsunerouter_requests_total 1$/m);
    expect(text).toMatch(/^kitsunerouter_prompt_tokens_total 1000$/m);
    expect(text).toMatch(/^kitsunerouter_completion_tokens_total 500$/m);
    if (cost === null) expect(text).not.toMatch(/^kitsunerouter_cost_usd_total /m);
    else expect(text).toContain(`kitsunerouter_cost_usd_total ${cost}\n`);
  });
});
