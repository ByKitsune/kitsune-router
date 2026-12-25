import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

const fixtureRoot = tmpdir();
const fixtureGlobals = [
  "_dbAdapter", "_pendingRequests", "_lastErrorProvider", "_statsEmitter",
  "_pendingTimers", "_recentRing", "_connectionMapCache", "_statsEmitTimers", "_requestFailureCounts",
];
const shutdownEvents = ["beforeExit", "exit", "SIGINT", "SIGTERM"];
const provider = "synthetic-identity-provider";
const model = "synthetic-model-a";
let directory;
let previousGlobals;
let previousListeners;
let usage;
let pricing;

beforeEach(async () => {
  previousGlobals = new Map(fixtureGlobals.map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]));
  previousListeners = new Map(shutdownEvents.map((event) => [event, process.rawListeners(event)]));
  directory = undefined;
  for (const key of fixtureGlobals) delete global[key];
  await mkdir(fixtureRoot, { recursive: true });
  directory = await mkdtemp(join(fixtureRoot, "usage-identity-"));
  for (const [key, value] of Object.entries({
    DATA_DIR: join(directory, "data"), HOME: directory, TMPDIR: directory, TZ: "UTC",
    RUN_REAL: "0", RUN_E2E: "0", RUN_LIVE_TESTS: "0", AG_CACHE_TEST: "0",
    MODEL_CATALOG_SYNC: "off", DISABLE_BACKGROUND_TOKEN_REFRESH: "1",
    KITSUNE_ROUTER_DISABLE_MITM: "1", NEXT_TELEMETRY_DISABLED: "1",
    ENABLE_REQUEST_LOGS: "false", OBSERVABILITY_ENABLED: "false",
  })) vi.stubEnv(key, value);
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-21T12:00:00.000Z"));
  usage = await import("@/lib/db/repos/usageRepo.js");
  pricing = await import("@/lib/db/repos/pricingRepo.js");
  const { getAdapter } = await import("@/lib/db/driver.js");
  await getAdapter();
});

afterEach(async () => {
  try {
    for (const timer of Object.values(global._pendingTimers || {})) clearTimeout(timer);
    for (const timer of Object.values(global._statsEmitTimers || {})) clearTimeout(timer);
    global._statsEmitter?.removeAllListeners();
    await global._dbAdapter?.instance?.close();
  } finally {
    for (const event of shutdownEvents) {
      const existing = [...previousListeners.get(event)];
      for (const listener of process.rawListeners(event)) {
        const index = existing.indexOf(listener);
        if (index === -1) process.removeListener(event, listener);
        else existing.splice(index, 1);
      }
    }
    for (const key of fixtureGlobals) {
      const descriptor = previousGlobals.get(key);
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.resetModules();
    if (directory) {
      const resolved = await realpath(directory);
      if (dirname(resolved) !== await realpath(fixtureRoot) || !resolved.includes("usage-identity-")) {
        throw new Error(`Refusing to remove unexpected fixture directory: ${resolved}`);
      }
      await rm(resolved, { recursive: true, force: true });
    }
  }
});

async function record({ model: rawModel = model, connectionId = "shared-connection", apiKey = "sk-synthetic-identity-key", provider: destination = provider } = {}) {
  await pricing.updatePricing({ [destination]: { [rawModel]: { input: 2, output: 8 } } });
  const entry = {
    provider: destination, model: rawModel, connectionId, apiKey,
    endpoint: "/v1/chat/completions", timestamp: new Date().toISOString(),
    tokens: { prompt_tokens: rawModel === model ? 1000 : 2000, completion_tokens: 100 },
  };
  await usage.saveRequestUsage(entry);
  return entry;
}

function identities(stats, axis) {
  return Object.values(stats[axis]).map(row => ({
    model: row.rawModel, provider: row.provider, connectionId: row.connectionId,
    requests: row.requests, promptTokens: row.promptTokens, completionTokens: row.completionTokens,
    cost: row.cost, costCoverage: row.costCoverage,
  })).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
}

describe("usage identity survives live and durable daily aggregation", () => {
  it("keeps two models on one account separate in every period and after reopening SQLite", async () => {
    const first = await record();
    await record({ model: "synthetic-model-b" });
    // A repeated serialized event is still exactly one paid attempt.
    await usage.saveRequestUsage(structuredClone({ ...first, eventId: first.eventId }));
    const live = await usage.getUsageStats("today");
    expect(Object.values(live.byAccount)).toHaveLength(2);
    for (const period of ["24h", "7d", "30d", "60d", "all"]) {
      const stats = await usage.getUsageStats(period);
      expect(stats.totalRequests, period).toBe(2);
      expect(identities(stats, "byAccount"), period).toEqual(identities(live, "byAccount"));
    }
    await global._dbAdapter.instance.close();
    delete global._dbAdapter;
    vi.resetModules();
    usage = await import("@/lib/db/repos/usageRepo.js");
    expect(identities(await usage.getUsageStats("all"), "byAccount")).toEqual(identities(live, "byAccount"));
  });

  it("labels retained collapsed account allocations unknown without rewriting their money or history", async () => {
    await record();
    await record({ model: "synthetic-model-b" });
    const db = await (await import("@/lib/db/driver.js")).getAdapter();
    const stored = db.get("SELECT dateKey, data FROM usageDaily");
    const day = JSON.parse(stored.data);
    // Reproduce the pre-fix shape: all models absorbed into the account's
    // one bucket, while only the latest model name survived in metadata.
    day.byAccount = { "shared-connection": {
      requests: 2, promptTokens: 3000, completionTokens: 200, cachedTokens: 0,
      cost: 0.0076, inputCost: 0.006, cachedCost: 0, outputCost: 0.0016,
      rawModel: "synthetic-model-b", provider,
    } };
    const original = JSON.stringify(day);
    db.run("UPDATE usageDaily SET data = ? WHERE dateKey = ?", [original, stored.dateKey]);
    db.run("DELETE FROM usageHistory");
    for (const period of ["7d", "30d", "60d", "all"]) {
      const stats = await usage.getUsageStats(period);
      expect(stats).toMatchObject({ totalRequests: 2, totalPromptTokens: 3000, totalCompletionTokens: 200 });
      expect(Object.values(stats.byModel)).toHaveLength(2);
      expect(Object.values(stats.byAccount)).toEqual([expect.objectContaining({
        rawModel: "", modelAllocationUnknown: true, connectionId: "shared-connection", requests: 2,
        promptTokens: 3000, completionTokens: 200, cost: 0.0076,
      })]);
    }
    expect(db.get("SELECT data FROM usageDaily").data).toBe(original);
    await record();
    const stats = await usage.getUsageStats("all");
    expect(stats.totalRequests).toBe(3);
    expect(Object.values(stats.byAccount)).toHaveLength(2);
    expect(Object.values(stats.byAccount).find(row => row.modelAllocationUnknown))
      .toMatchObject({ rawModel: "", requests: 2, cost: 0.0076 });
    expect(Object.values(stats.byAccount).find(row => !row.modelAllocationUnknown))
      .toMatchObject({ rawModel: model, requests: 1, promptTokens: 1000 });
    expect(JSON.parse(db.get("SELECT data FROM usageDaily").data).byAccount["shared-connection"])
      .toEqual(day.byAccount["shared-connection"]);
  });

  it("keeps a reported total, unknown split and genuine zeroes across key windows, endpoint moves and reopening", async () => {
    const db = global._dbAdapter.instance;
    const apiKey = "fixture-shared-alpha";
    db.run("INSERT INTO apiKeys(id, key, name, createdAt) VALUES('alpha', ?, 'Team', '1'), ('beta', ?, 'Team', '2')",
      [apiKey, "fixture-shared-beta"]);
    const base = { provider, model, connectionId: "conn", apiKey };
    const partial = { ...base, eventId: "total-only", tokens: { token_counts_partial: true, total_tokens: 72, cost: 0.5 } };
    await usage.saveRequestUsage(partial);
    await usage.saveRequestUsage({ ...base, tokens: { prompt_tokens: 0, input_tokens: 901, completion_tokens: 0,
      output_tokens: 33, cached_tokens: 0, prompt_tokens_details: { cached_tokens: 19 } } });
    await usage.saveRequestUsage({ ...base, apiKey: "fixture-shared-beta", tokens: { prompt_tokens: "100", completion_tokens: "10",
      prompt_tokens_details: { cached_tokens: "80" } } });
    partial.endpoint = "/v1/chat/completions";
    await usage.saveRequestUsage(partial);
    const check = async () => {
      const recent = (await usage.getActiveRequests()).recentRequests;
      expect(recent).toMatchObject([
        { keyId: "beta", promptTokens: 100, completionTokens: 10, cachedTokens: 80, totalTokens: 110 },
        { keyId: "alpha", promptTokens: 0, completionTokens: 0, cachedTokens: 0, totalTokens: 0, cost: 0 },
        { keyId: "alpha", keyName: "Team", promptTokens: null, completionTokens: null, cachedTokens: null,
          totalTokens: 72, cost: null, reportedCost: 0.5, endpoint: partial.endpoint },
      ]);
      const measured = { requests: 2, promptTokens: null, completionTokens: null, totalTokens: 72, cost: null,
        costCoverage: { totalCost: { knownCost: 0, unknownRequests: 1 } } };
      for (const period of ["today", "24h", "7d", "30d", "60d", "all"]) {
        const stats = await usage.getUsageStats(period);
        expect(JSON.stringify(stats)).not.toContain(apiKey);
        expect(stats.recentRequests).toEqual(recent);
        expect(stats).toMatchObject({ totalRequests: 3, totalTokens: 182, totalPromptTokens: null,
          totalCompletionTokens: null, totalCachedTokens: null, totalCost: null });
        for (const axis of ["byAccount", "byModel", "byProvider"]) {
          expect(Object.values(stats[axis])).toMatchObject([{ requests: 3, totalTokens: 182, promptTokens: null, completionTokens: null }]);
        }
        const byId = Object.values(stats.byApiKey);
        expect(byId).toHaveLength(2);
        expect(byId.find(row => row.keyId === "alpha")).toMatchObject(measured);
        expect(byId.find(row => row.keyId === "beta")).toMatchObject({ requests: 1, totalTokens: 110 });
        const endpoints = Object.values(stats.byEndpoint);
        expect(endpoints.find(row => row.endpoint === "Unknown")).toMatchObject({ requests: 2, totalTokens: 110, promptTokens: 100, completionTokens: 10 });
        expect(endpoints.find(row => row.endpoint === partial.endpoint)).toMatchObject({ requests: 1, totalTokens: 72, promptTokens: null });
        expect(await usage.getKeyUsage(period, "alpha")).toMatchObject([measured]);
        const scoped = await usage.getUsageStats(period, "alpha");
        expect(scoped.last10Minutes.at(-1)).toEqual({ requests: 2, promptTokens: null, completionTokens: null, totalTokens: 72, cost: null });
        expect(scoped.recentRequests).toEqual(recent.slice(1));
        if (period !== "all") {
          expect((await usage.getChartData(period)).at(-1)).toMatchObject({ requests: 3, tokens: 182, cost: null });
          expect((await usage.getChartData(period, "alpha")).at(-1)).toMatchObject({ requests: 2, tokens: 72, cost: null });
        }
      }
      expect(await usage.getKeyUsageSummary("alpha")).toMatchObject([{ today: measured, "30d": measured, all: measured }]);
    };
    await check();
    await db.close();
    delete global._dbAdapter;
    vi.resetModules();
    usage = await import("@/lib/db/repos/usageRepo.js");
    await check();
  });

  it("uses the same primary JSON counters in recent requests, logs, keyed charts and minutes when old columns disagree", async () => {
    const db = global._dbAdapter.instance;
    db.run("INSERT INTO apiKeys(id, key, name, createdAt) VALUES('client', 'synthetic-legacy-key', 'Team', '1')");
    const timestamp = new Date().toISOString();
    const raw = { prompt_tokens: 151773, input_tokens: 4733301, completion_tokens: 390, output_tokens: 89,
      cached_tokens: 151552, cache_read_input_tokens: 123, prompt_tokens_details: { cached_tokens: 999 } };
    db.run(`INSERT INTO usageHistory(timestamp, provider, model, apiKeyId, promptTokens, completionTokens, tokens, cost)
      VALUES(?, 'fixture', 'legacy', 'client', 4733301, 89, ?, 0.5)`, [timestamp, JSON.stringify(raw)]);
    const expected = { promptTokens: 151773, completionTokens: 390, totalTokens: 152163 };
    expect((await usage.getActiveRequests()).recentRequests).toMatchObject([{ ...expected, cachedTokens: 151552 }]);
    expect((await usage.getRecentLogs())[0]).toContain(" | 151773 | 390 | ");
    const stats = await usage.getUsageStats("today", "client");
    expect(stats.last10Minutes.at(-1)).toMatchObject(expected);
    expect(stats).toMatchObject({ totalPromptTokens: 151773, totalCompletionTokens: 390, totalCachedTokens: 151552, totalTokens: 152163 });
    expect(await usage.getKeyUsage("today", "client")).toMatchObject([expected]);
    expect(await usage.getKeyUsageSummary("client")).toMatchObject([{ today: expected, "30d": expected, all: expected }]);
    for (const period of ["today", "24h", "7d"]) {
      expect((await usage.getChartData(period, "client")).at(-1)).toMatchObject({ requests: 1, tokens: 152163, cost: 0.5 });
    }
    expect(db.get("SELECT promptTokens, tokens, cost FROM usageHistory")).toEqual({ promptTokens: 4733301, tokens: JSON.stringify(raw), cost: 0.5 });
  });

  it("preserves only the measured leg and never sums an output subtotal into an unreported total", async () => {
    await usage.saveRequestUsage({ provider, model, tokens: { token_counts_partial: true, output_tokens: 4 } });
    for (const period of ["today", "7d"]) {
      const stats = await usage.getUsageStats(period);
      expect(stats).toMatchObject({ totalTokens: null, totalCompletionTokens: 4, totalPromptTokens: null, totalCost: null });
      expect(stats.last10Minutes.at(-1)).toMatchObject({ totalTokens: null, completionTokens: 4, promptTokens: null, cost: null });
      expect((await usage.getChartData(period)).at(-1)).toMatchObject({ requests: 1, tokens: null, cost: null });
    }
    await usage.saveRequestUsage({ provider, model, tokens: { token_counts_missing: true } });
    expect(await usage.getUsageStats("all")).toMatchObject({ totalRequests: 2, totalTokens: null, totalCompletionTokens: null });
  });

  it("does not charge the open day for future projected attempts or rewrite retained summaries", async () => {
    vi.stubEnv("TZ", "Asia/Jakarta");
    vi.setSystemTime(new Date("2026-10-21T00:00:00.000+07:00"));
    const now = Date.now();
    const db = global._dbAdapter.instance;
    const before = await record();
    const later = { provider, model, connectionId: "shared-connection", apiKey: before.apiKey, endpoint: before.endpoint };
    await usage.saveRequestUsage({ ...later, timestamp: new Date(now + 1).toISOString(),
      tokens: { token_counts_partial: true, total_tokens: 72 } });
    await usage.saveRequestUsage({ ...later, timestamp: new Date(now + 86400000).toISOString(), tokens: { prompt_tokens: 20, completion_tokens: 5 } });
    const saved = db.all("SELECT * FROM usageDaily ORDER BY dateKey");
    for (const period of ["today", "24h", "7d", "30d", "60d", "all"]) {
      const stats = await usage.getUsageStats(period);
      expect(stats).toMatchObject({ totalRequests: 1, totalTokens: 1100, totalPromptTokens: 1000, totalCompletionTokens: 100,
        totalCost: before.cost, costCoverage: { totalCost: { knownCost: before.cost, unknownRequests: 0 } } });
      expect(stats.recentRequests).toHaveLength(1);
      for (const axis of ["byProvider", "byAccount", "byModel", "byApiKey", "byEndpoint"]) {
        expect(Object.values(stats[axis])).toMatchObject([{ requests: 1, promptTokens: 1000, totalTokens: 1100, cost: before.cost }]);
      }
      if (period !== "all") expect((await usage.getChartData(period)).at(-1)).toMatchObject({ requests: 1, tokens: 1100, cost: before.cost });
    }
    vi.setSystemTime(new Date(now + 1));
    expect(await usage.getUsageStats("all")).toMatchObject({ totalRequests: 2, totalTokens: 1172, totalCost: null });
    expect(db.all("SELECT * FROM usageDaily ORDER BY dateKey")).toEqual(saved);
  });

  it("never merges separate account connections that happen to share a display name", async () => {
    const { createProviderConnection } = await import("@/lib/db/repos/connectionsRepo.js");
    const first = await createProviderConnection({ provider, name: "Same friendly name", authType: "access_token", apiKey: "synthetic-first-key" });
    const second = await createProviderConnection({ provider, name: "Same friendly name", authType: "access_token", apiKey: "synthetic-second-key" });
    await record({ connectionId: first.id });
    await record({ connectionId: second.id });
    for (const period of ["today", "24h", "7d", "all"]) {
      const rows = Object.values((await usage.getUsageStats(period)).byAccount);
      expect(rows, period).toHaveLength(2);
      expect(new Set(rows.map(row => row.connectionId)).size, period).toBe(2);
      expect(rows.every(row => row.requests === 1 && row.promptTokens === 1000), period).toBe(true);
    }
  });

  it("keeps no-key usage separated by actual provider and model in live and daily views", async () => {
    await record({ apiKey: null });
    await record({ apiKey: null, model: "synthetic-model-b" });
    await record({ apiKey: null, provider: "another-synthetic-provider" });
    const daily = await usage.getUsageStats("all");
    expect(Object.values(daily.byApiKey)).toHaveLength(3);
    for (const period of ["today", "24h"]) {
      const stats = await usage.getUsageStats(period);
      expect(Object.values(stats.byApiKey), period).toHaveLength(3);
      expect(identities(stats, "byApiKey"), period).toEqual(identities(daily, "byApiKey"));
    }
  });
});
