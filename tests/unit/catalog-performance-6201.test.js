// #6201 and #6216. Exercise the expensive rebuild beneath the 30s response
// cache. Mock only storage, network, and request-specific dependencies.
import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => globalThis.fetch(...args),
}));
vi.mock("next/server", () => ({
  NextResponse: { json: (body, init) => Response.json(body, init) },
}));
vi.mock("@/models", () => ({ getProviderNodeById: vi.fn() }));
const database = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  getCombos: vi.fn(),
  getCustomModels: vi.fn(),
  getModelAliases: vi.fn(),
  getProviderNodes: vi.fn(),
  getDisabledModels: vi.fn(),
  getProviderConnectionById: vi.fn(),
  updateProviderConnection: vi.fn(),
}));
vi.mock("@/lib/localDb", () => database);
vi.mock("@/lib/disabledModelsDb", () => database);
vi.mock("@/sse/services/tokenRefresh", () => ({ updateProviderCredentials: vi.fn() }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: vi.fn().mockResolvedValue(null) }));

import { buildModelsList } from "../../src/app/api/v1/models/route.js";
import { clearProviderLiveModelsCache } from "../../src/shared/utils/providerLiveModels.js";
import { CATALOG_FILE, getCatalogLimits, installCatalogSource, invalidateCatalog } from "../../open-sse/providers/catalogOverride.js";

// Opt into a longer run outside the normal regression suite. Use the
// nearest-rank percentile and keep profiling outside the timed code.
const profile = process.env.KITSUNE_CATALOG_BENCH === "1";
const trace = profile && (process.env.BUN_JSC_logGC || process.env.BUN_JSC_reportCompileTimes);
const percentile = (values, fraction) =>
  Number([...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1].toFixed(2));
const queueWait = () => Number(fs.readFileSync("/proc/thread-self/schedstat", "utf8").split(" ")[1]) / 1e6;

const compatible = "openai-compatible-benchmark";
const providers = ["tokenrouter", "mistral", "openai", "gemini", "anthropic", "deepseek", "groq", "openrouter", "together", "nvidia", "xai", "fireworks", "cerebras", "perplexity", "chutes"];
const sequence = (length, fn) => Array.from({ length }, (_, i) => fn(i));
const connections = sequence(166, i => {
  const provider = i < 77 ? compatible : providers[(i - 77) % providers.length];
  return {
    id: String(i), provider, apiKey: "fixture-" + i, isActive: true,
    providerSpecificData: provider === compatible ? { prefix: "lab" }
      : provider === "tokenrouter" ? {} : { enabledModels: ["fixture-chat"] },
  };
});

beforeEach(async () => {
  vi.clearAllMocks();
  clearProviderLiveModelsCache();
  await installCatalogSource();
  invalidateCatalog();
  database.getProviderConnections.mockResolvedValue(connections);
  database.getCombos.mockResolvedValue(sequence(8, i => ({ name: "combo-" + i, models: ["lab/fixture-" + i] })));
  database.getCustomModels.mockResolvedValue(sequence(50, i => ({ providerAlias: "lab", id: "fixture-" + i, type: "llm" })));
  database.getModelAliases.mockResolvedValue({});
  database.getProviderNodes.mockResolvedValue([{ id: compatible, prefix: "lab" }]);
  database.getDisabledModels.mockResolvedValue({});
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    data: [{ id: "vendor/new-model", context_length: 65536, max_completion_tokens: 8192 }],
  })));
});

afterEach(() => {
  invalidateCatalog();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("model discovery under load", () => {
  it("builds 166 connections / 16 providers, 8 combos, 50 overrides with bounded upstream and filesystem work", async () => {
    const rebuild = () => buildModelsList(["llm"]);
    const start = performance.now();
    const lists = await Promise.all(sequence(12, rebuild));
    const burst = performance.now() - start;
    const coldFetches = fetch.mock.calls.length;
    const warmups = profile ? 25 : 0;
    const iterations = profile ? 150 : 15;
    for (let i = 0; i < warmups; i++) await rebuild();
    const hasSchedstat = profile && fs.existsSync("/proc/thread-self/schedstat");
    const samples = [];
    for (let i = 0; i < iterations; i++) {
      // Native JSC telemetry also goes to stderr. Bracket samples only
      // in diagnostic runs so tracing does not affect the main comparison.
      if (trace) fs.writeSync(2, "\nMARK_START " + process.pid + " " + i + "\n");
      const waitBefore = hasSchedstat ? queueWait() : 0;
      const heapBefore = profile ? process.memoryUsage().heapUsed : 0;
      const usage = process.cpuUsage();
      const start = performance.now();
      await rebuild();
      const wall = performance.now() - start;
      const spent = process.cpuUsage(usage);
      if (trace) fs.writeSync(2, "\nMARK_END " + process.pid + " " + i + "\n");
      samples.push({
        wall, cpu: (spent.user + spent.system) / 1000,
        ...(profile && { heapDelta: process.memoryUsage().heapUsed - heapBefore }),
        ...(hasSchedstat && { wait: queueWait() - waitBefore }),
      });
    }
    const timings = samples.map(sample => sample.wall);
    const cpu = samples.map(sample => sample.cpu);
    invalidateCatalog();
    const stat = vi.spyOn(fs, "statSync");
    const list = await rebuild();
    const stats = stat.mock.calls.filter(([path]) => path === CATALOG_FILE).length;
    stat.mockRestore();
    console.log("BENCH #6201", JSON.stringify({
      connections: connections.length, providers: new Set(connections.map(c => c.provider)).size,
      rows: list.length, coldFetches, burst12ms: +burst.toFixed(2), warmups, iterations,
      warmMedianMs: percentile(timings, 0.5), warmP95Ms: percentile(timings, 0.95),
      warmMedianCpuMs: percentile(cpu, 0.5), warmP95CpuMs: percentile(cpu, 0.95),
      catalogStatsPerRebuild: stats,
    }));
    if (profile) console.log("CATALOG_SAMPLES", JSON.stringify(samples));
    expect(list.filter(row => row.owned_by === "lab")).toHaveLength(50);
    expect(list.filter(row => row.owned_by === "combo")).toHaveLength(8);
    expect(list).toContainEqual(expect.objectContaining({
      id: "tokenrouter/vendor/new-model", context_length: 65536, max_completion_tokens: 8192,
    }));
    const ids = list.map(row => row.id);
    for (const rows of lists) expect(rows.map(row => row.id)).toEqual(ids);
    expect(stats).toBe(1);
    expect(coldFetches).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  }, 60_000);

  it("skips disabled account discovery and noAuth models before fetching", async () => {
    database.getDisabledModels.mockResolvedValue({ tr: ["*"], oc: ["*"] });
    const list = await buildModelsList(["llm", "webSearch", "webFetch"]);
    expect(fetch).not.toHaveBeenCalled();
    expect(list.some(row => ["tokenrouter", "oc", "opencode"].includes(row.owned_by))).toBe(false);
    expect(list.some(row => row.owned_by === "lab")).toBe(true);
  });

  it("rechecks file changes after the stat window, explicit sync and clock rollback", () => {
    vi.useFakeTimers();
    const start = Date.now();
    const stat = vi.spyOn(fs, "statSync");
    const read = () => getCatalogLimits("openai", "fixture");
    const count = () => stat.mock.calls.filter(([path]) => path === CATALOG_FILE).length;
    read();
    vi.setSystemTime(start + 4999);
    read();
    expect(count()).toBe(1);
    vi.setSystemTime(start + 5000);
    read();
    expect(count()).toBe(2);
    vi.setSystemTime(start);
    read();
    expect(count()).toBe(3);
    invalidateCatalog();
    read();
    expect(count()).toBe(4);
  });
});
