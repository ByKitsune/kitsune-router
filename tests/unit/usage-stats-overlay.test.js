import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let dataDir;
let previousDataDir;
let previousListeners;
const shutdownEvents = ["beforeExit", "SIGINT", "SIGTERM"];
let saveRequestUsage;
let getUsageStats;

beforeEach(async () => {
  previousDataDir = process.env.DATA_DIR;
  previousListeners = new Map(
    shutdownEvents.map((event) => [event, process.rawListeners(event)])
  );
  dataDir = await mkdtemp(join(tmpdir(), "kitsunerouter-usage-overlay-"));
  process.env.DATA_DIR = dataDir;
  vi.resetModules();
  delete global._dbAdapter;
  ({ saveRequestUsage, getUsageStats } = await import("../../src/lib/db/repos/usageRepo.js"));
});

afterEach(async () => {
  try {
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
    delete global._dbAdapter;
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.resetModules();
    if (previousDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previousDataDir;
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
});

describe("getUsageStats overlay aggregation", () => {
  it("uses one committed snapshot if a writer projects more usage between queries", async () => {
    const { getAdapter } = await import("../../src/lib/db/driver.js");
    const { DATA_FILE } = await import("../../src/lib/db/paths.js");
    const { initializeUsagePersistence, enqueueRequestUsage } = await import("../../src/lib/db/repos/usageRepo.js");
    const { projectOutboxBatch } = await import("../../src/lib/db/helpers/usageOutbox.js");
    const db = await getAdapter();
    const writer = await (await import("../../src/lib/db/adapters/bunSqliteAdapter.js")).createBunSqliteAdapter(DATA_FILE);
    try {
      for (const connection of [db, writer]) {
        const state = initializeUsagePersistence(connection);
        state.stopped = true;
        clearTimeout(state.timer);
      }
      const entry = {
        timestamp: new Date().toISOString(), provider: "snapshot-fixture", model: "snapshot-model",
        tokens: { prompt_tokens: 12, completion_tokens: 3 },
      };
      await saveRequestUsage({ ...entry, eventId: "snapshot-first", latency: { ttft: 80 } });
      await enqueueRequestUsage({ ...entry, eventId: "snapshot-next", latency: { ttft: 5 } });
      const get = db.get.bind(db);
      let projected;
      let afterCommit;
      const hook = vi.spyOn(db, "get").mockImplementation((sql, parameters) => {
        const row = get(sql, parameters);
        if (sql.includes("MIN(ttftMs)")) {
          hook.mockRestore();
          projected = projectOutboxBatch(writer, { force: true });
          afterCommit = getUsageStats("all");
        }
        return row;
      });
      try {
        const first = await getUsageStats("all");
        expect(projected).toBe(1);
        expect(first).toMatchObject({
          totalRequests: 1, totalPromptTokens: 12,
          latency: { samples: 1, ttftMinMs: 80, ttftMedianMs: 80, ttftP90Ms: 80 },
        });
        expect(first.recentRequests).toHaveLength(1);
        expect(first.last10Minutes.reduce((total, bucket) => total + bucket.requests, 0)).toBe(1);
      } finally {
        hook.mockRestore();
      }
      const next = await afterCommit;
      expect(next).toMatchObject({ totalRequests: 2, totalPromptTokens: 24, latency: { samples: 2, ttftMinMs: 5 } });
      expect(next.recentRequests).toHaveLength(2);
    } finally {
      await writer.close();
    }
  });

  it("shares simultaneous same-period statistics reads without caching later calls", async () => {
    const { getAdapter } = await import("../../src/lib/db/driver.js");
    const db = await getAdapter();
    const queries = vi.spyOn(db, "get");
    const latencyQueries = () => queries.mock.calls.filter(([sql]) => sql.includes("MIN(ttftMs)")).length;
    try {
      const snapshots = await Promise.all(Array.from({ length: 20 }, () => getUsageStats("7d")));
      expect(snapshots.every(({ totalRequests }) => totalRequests === 0)).toBe(true);
      expect(latencyQueries()).toBe(1);
      await Promise.all([getUsageStats("7d"), getUsageStats("24h")]);
      expect(latencyQueries()).toBe(3);
    } finally {
      queries.mockRestore();
    }
  });

  it("shares one recent-history read across simultaneous live subscribers without caching finished activity", async () => {
    const { getAdapter } = await import("../../src/lib/db/driver.js");
    const { getActiveRequests, trackPendingRequest } = await import("../../src/lib/db/repos/usageRepo.js");
    const db = await getAdapter();
    const queries = vi.spyOn(db, "all");
    const tailReads = () => queries.mock.calls.filter(([sql]) => sql.includes("FROM usageHistory")).length;
    const load = () => Promise.all(Array.from({ length: 24 }, () => getActiveRequests()));
    trackPendingRequest("m", "provider", "account", true);
    try {
      const first = await load();
      expect(first.every(row => row.activeRequests[0].count === 1 && row.pending.byAccount.account)).toBe(true);
      expect(tailReads()).toBe(1);
      trackPendingRequest("m", "provider", "account", false);
      await saveRequestUsage({ eventId: "just-completed", model: "m", provider: "provider" });
      const next = await load();
      expect(next.every(row => !row.activeRequests.length && row.recentRequests[0].model === "m")).toBe(true);
      expect(tailReads()).toBe(2);
    } finally {
      trackPendingRequest("m", "provider", "account", false);
      queries.mockRestore();
    }
  });

  it("starts a new statistics read after the accounting labels change", async () => {
    const { getAdapter } = await import("../../src/lib/db/driver.js");
    const { bumpScopeRevisions } = await import("../../src/lib/db/helpers/cacheRevisions.js");
    const db = await getAdapter();
    const queries = vi.spyOn(db, "get");
    const all = db.all.bind(db);
    let nextRead;
    const revisions = vi.spyOn(db, "all").mockImplementation((sql, params) => {
      const rows = all(sql, params);
      if (params?.includes("cacheRevision:apiKeys")) {
        revisions.mockRestore();
        queueMicrotask(() => {
          db.transaction(() => bumpScopeRevisions(db, ["apiKeys"]));
          nextRead = getUsageStats("all");
        });
      }
      return rows;
    });
    try {
      await getUsageStats("all");
      expect(nextRead).toBeDefined();
      await nextRead;
      expect(queries.mock.calls.filter(([sql]) => sql.includes("MIN(ttftMs)"))).toHaveLength(2);
    } finally {
      revisions.mockRestore();
      queries.mockRestore();
    }
  });

  it("includes recorded requests with no provider in daily and rolling totals", async () => {
    await saveRequestUsage({ eventId: "no-provider", model: "unrouted", tokens: { prompt_tokens: 0, completion_tokens: 0 } });
    for (const period of ["all", "24h"]) {
      expect((await getUsageStats(period)).totalRequests).toBe(1);
    }
  });

  it("excludes unmeasured attempts from latency counts and percentiles", async () => {
    for (const [eventId, latency] of [["low", { ttft: 36 }], ["unmeasured", null], ["high", { ttft: 81 }]]) {
      await saveRequestUsage({ eventId, provider: "latency-fixture", model: "model", latency });
    }

    const stats = await getUsageStats("all");
    expect(stats.totalRequests).toBe(3);
    expect(stats.latency).toEqual({
      samples: 2, ttftMinMs: 36, ttftMeanMs: 59, ttftMedianMs: 81, ttftP90Ms: 81, ttftMaxMs: 81,
    });
  });

  it("keeps exact percentile ranks across repeated and zero latencies", async () => {
    const latencies = [0.2, 0.4, 5, 5, 5, 30, 30, 30, 80, 100];
    for (const [index, ttft] of latencies.entries()) {
      await saveRequestUsage({ eventId: `latency-rank-${index}`, provider: "latency-fixture", model: "model", latency: { ttft } });
    }
    const stats = await getUsageStats("24h");
    expect(stats.latency).toEqual({
      samples: 10, ttftMinMs: 0, ttftMeanMs: 29, ttftMedianMs: 30, ttftP90Ms: 100, ttftMaxMs: 100,
    });
  });

  it("returns usage when the optional latency query fails", async () => {
    await saveRequestUsage({ eventId: "measured", provider: "latency-fixture", model: "model", latency: { ttft: 80 } });
    const { getAdapter } = await import("../../src/lib/db/driver.js");
    const db = await getAdapter();
    const get = db.get.bind(db);
    const hook = vi.spyOn(db, "get").mockImplementation((sql, parameters) => {
      if (sql.includes("MIN(ttftMs)")) throw new Error("fixture latency query failure");
      return get(sql, parameters);
    });
    try {
      const stats = await getUsageStats("all");
      expect(stats.totalRequests).toBe(1);
      expect(stats.latency).toBeUndefined();
    } finally {
      hook.mockRestore();
    }
  });

  it("calculates lastUsed correctly via SQL MAX aggregation", async () => {
    const ts1 = "2026-08-25T10:00:00.000Z";
    const ts2 = "2026-08-25T12:00:00.000Z";

    await saveRequestUsage({
      timestamp: ts1,
      provider: "openai",
      model: "gpt-4o",
      connectionId: "conn-12345678",
      apiKey: "sk-test123456",
      endpoint: "/v1/chat/completions",
      tokens: { prompt_tokens: 100, completion_tokens: 50 },
      status: "ok"
    });

    await saveRequestUsage({
      timestamp: ts2,
      provider: "openai",
      model: "gpt-4o",
      connectionId: "conn-12345678",
      apiKey: "sk-test123456",
      endpoint: "/v1/chat/completions",
      tokens: { prompt_tokens: 200, completion_tokens: 80 },
      status: "ok"
    });

    const stats = await getUsageStats("all");
    expect(stats.byModel["gpt-4o (openai)"]).toBeDefined();
    expect(stats.byModel["gpt-4o (openai)"].lastUsed).toBe(ts2);
    const account = Object.values(stats.byAccount).find(row => row.connectionId === "conn-12345678" && row.rawModel === "gpt-4o");
    expect(account).toBeDefined();
    expect(account.lastUsed).toBe(ts2);
  });

  it("keeps account, API key and endpoint maxima independent across request combinations", async () => {
    const oldest = "2026-08-25T10:00:00.000Z";
    const newer = "2026-08-25T11:00:00.000Z";
    const newest = "2026-08-25T12:00:00.000Z";
    const rows = [
      { timestamp: newest, connectionId: "beta-connection", apiKey: null, endpoint: "/v1/responses" },
      { timestamp: oldest, connectionId: "alpha-connection", apiKey: "sk-alpha-fixture", endpoint: "/v1/chat/completions" },
      { timestamp: newer, connectionId: "alpha-connection", apiKey: "sk-beta-fixture", endpoint: "/v1/responses" },
    ];
    for (const row of rows) await saveRequestUsage({ ...row, provider: "fixture", model: "model" });
    const stats = await getUsageStats("all");
    expect(stats.byModel["model (fixture)"].lastUsed).toBe(newest);
    expect(Object.values(stats.byAccount).find(row => row.connectionId === "alpha-connection").lastUsed).toBe(newer);
    expect(Object.values(stats.byApiKey).find(row => row.keyName === "sk-alpha***").lastUsed).toBe(oldest);
    expect(Object.values(stats.byApiKey).find(row => row.apiKeyKey === "local-no-key").lastUsed).toBe(newest);
    expect(stats.byEndpoint["/v1/chat/completions|model|fixture"].lastUsed).toBe(oldest);
    expect(stats.byEndpoint["/v1/responses|model|fixture"].lastUsed).toBe(newest);
  });

  it("keeps precise last-used timestamps before UTC midnight on a local usage day", async () => {
    vi.stubEnv("TZ", "Asia/Jakarta");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T01:00:00.000+07:00"));
    const latest = "2026-12-06T17:30:00.000Z";
    const usage = { provider: "fixture", model: "early-model", connectionId: "early-connection", endpoint: "/v1/responses" };
    await saveRequestUsage({ ...usage, timestamp: latest });
    await saveRequestUsage({ ...usage, timestamp: "2026-12-06T17:15:00.000Z" });

    for (const period of ["today", "7d", "30d", "60d", "all"]) {
      const stats = await getUsageStats(period);
      expect(stats.totalRequests, period).toBe(2);
      for (const axis of ["byModel", "byAccount", "byApiKey", "byEndpoint"]) {
        expect(Object.values(stats[axis]), `${period} ${axis}`).toMatchObject([{ lastUsed: latest }]);
      }
    }
  });

  it.each([
    ["2026-11-01T23:45:00.000-05:00", "2026-11-01T23:30:00.000-05:00", 25, ["01:00 GMT-4", "01:00 GMT-5"]],
    ["2026-03-08T23:45:00.000-04:00", "2026-03-08T23:30:00.000-04:00", 23, ["01:00"]],
  ])("charts the complete local day on %s across daylight saving changes", async (now, timestamp, hours, firstHourLabels) => {
    vi.stubEnv("TZ", "America/New_York");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(now));
    const { getChartData } = await import("../../src/lib/db/repos/usageRepo.js");
    await saveRequestUsage({ timestamp, provider: "fixture", model: "daylight-saving", tokens: { prompt_tokens: 12, completion_tokens: 3 } });

    const stats = await getUsageStats("today");
    const chart = await getChartData("today");
    expect(chart).toHaveLength(hours);
    expect(chart.at(-1)).toMatchObject({ label: "23:00", tokens: 15 });
    expect(chart.filter(({ label }) => label.startsWith("01:00")).map(({ label }) => label)).toEqual(firstHourLabels);
    expect(chart.reduce((total, bucket) => total + bucket.tokens, 0)).toBe(stats.totalPromptTokens + stats.totalCompletionTokens);
  });

  it("aggregates an hourly chart with millisecond boundaries and unknown costs", async () => {
    vi.stubEnv("TZ", "UTC");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-17T12:34:45.789Z"));
    const { getChartData } = await import("../../src/lib/db/repos/usageRepo.js");
    const { getAdapter } = await import("../../src/lib/db/driver.js");
    const db = await getAdapter();
    const samples = [
      ["2026-10-16T12:34:45.788Z", 10, 20, 1], // before rolling start
      ["2026-10-16T12:34:45.789Z", 12, 3, 1],
      ["2026-10-16T13:34:45.788Z", 4, 3, null],
      ["2026-10-16T13:34:45.789Z", 9, 2, 2],
      ["2026-10-17T12:34:45.789Z", 6, 3, 3],
      ["2026-10-17T12:34:45.790Z", 5, 5, 4], // after current time
    ];
    for (const sample of samples) db.run("INSERT INTO usageHistory(timestamp, promptTokens, completionTokens, cost) VALUES(?, ?, ?, ?)", sample);

    const rolling = await getChartData("24h");
    expect(rolling).toHaveLength(24);
    expect(rolling[0]).toEqual({ label: "12:34", requests: 2, tokens: 22, cost: null });
    expect(rolling[1]).toEqual({ label: "13:34", requests: 1, tokens: 11, cost: 2 });
    expect(rolling[2]).toEqual({ label: "14:34", requests: 0, tokens: 0, cost: 0 });
    expect(rolling.at(-1)).toEqual({ label: "11:34", requests: 1, tokens: 9, cost: 3 });
    expect((await getChartData("today")).filter(({ tokens }) => tokens > 0)).toEqual([{ label: "12:00", requests: 1, tokens: 9, cost: 3 }]);
  });

  it("counts native input/output tokens consistently in live and daily views", async () => {
    await saveRequestUsage({
      timestamp: new Date().toISOString(),
      provider: "native-stats-fixture",
      model: "native-model",
      connectionId: "synthetic-native-connection",
      apiKey: "sk-synthetic-native-stats-key",
      endpoint: "/v1/responses",
      tokens: { input_tokens: 407, output_tokens: 33, cache_read_input_tokens: 19 },
    });

    for (const period of ["today", "24h", "all"]) {
      const stats = await getUsageStats(period);
      expect(stats, period).toMatchObject({
        totalRequests: 1, totalPromptTokens: 407, totalCompletionTokens: 33, totalCachedTokens: 19,
      });
      for (const axis of ["byProvider", "byModel", "byAccount", "byApiKey", "byEndpoint"]) {
        expect(Object.values(stats[axis]), `${period}/${axis}`).toEqual([
          expect.objectContaining({ requests: 1, promptTokens: 407, completionTokens: 33, cachedTokens: 19 }),
        ]);
      }
    }
  });

  it("uses persisted token columns for legacy live-history rows without token JSON", async () => {
    await saveRequestUsage({
      timestamp: new Date().toISOString(),
      provider: "legacy-stats-fixture",
      model: "legacy-model",
      tokens: { prompt_tokens: 83, completion_tokens: 17 },
    });
    const { getAdapter } = await import("../../src/lib/db/driver.js");
    const db = await getAdapter();
    db.run("UPDATE usageHistory SET tokens = ?", ["{}"]);

    const stats = await getUsageStats("24h");
    expect(stats).toMatchObject({ totalRequests: 1, totalPromptTokens: 83, totalCompletionTokens: 17 });
    expect(stats.byProvider["legacy-stats-fixture"]).toMatchObject({ promptTokens: 83, completionTokens: 17 });
  });

  it("retains native prompt-cache hits when switching between live and daily statistics", async () => {
    await saveRequestUsage({
      timestamp: new Date().toISOString(),
      provider: "native-cache-fixture",
      model: "cache-model",
      tokens: { prompt_tokens: 100, completion_tokens: 10, prompt_cache_hit_tokens: 60 },
    });
    for (const period of ["today", "24h", "all"]) {
      const stats = await getUsageStats(period);
      expect(stats, period).toMatchObject({ totalPromptTokens: 100, totalCompletionTokens: 10, totalCachedTokens: 60 });
      expect(stats.byProvider["native-cache-fixture"], period).toMatchObject({ promptTokens: 100, completionTokens: 10, cachedTokens: 60 });
    }
  });
});

it("preserves missing image token counts as unpriced successes through the outbox and daily projection", async () => {
  const entry = {
    eventId: "image-without-usage", provider: "codex", model: "image-fixture", endpoint: "/v1/images/generations",
    status: "success", tokens: { token_counts_missing: true },
  };
  await saveRequestUsage(entry);
  await saveRequestUsage({ ...entry });
  const row = global._dbAdapter.instance.get("SELECT cost, tokens, meta FROM usageHistory WHERE eventId = ?", [entry.eventId]);
  expect(row.cost).toBeNull();
  expect(JSON.parse(row.tokens)).toEqual({ token_counts_missing: true });
  expect(JSON.parse(row.meta).canonicalTokens).toEqual({ token_counts_missing: true });
  for (const period of ["all", "24h"]) {
    const stats = await getUsageStats(period);
    expect(stats.totalRequests).toBe(1);
    expect(stats.totalCost).toBeNull();
    expect(stats.costCoverage.totalCost.unknownRequests).toBe(1);
  }
});
