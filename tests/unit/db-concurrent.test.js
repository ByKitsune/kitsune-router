// Concurrency stress test — simulate many parallel saveRequestUsage / saveRequestDetail
// to verify atomic counter, no data loss, no race conditions.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const fixtureEnv = ["DATA_DIR", "OBSERVABILITY_ENABLED", "ENABLE_REQUEST_LOGS"];
const shutdownEvents = ["beforeExit", "SIGINT", "SIGTERM", "exit"];
const usageGlobals = ["_pendingRequests", "_lastErrorProvider", "_statsEmitter", "_pendingTimers", "_recentRing", "_connectionMapCache", "_statsEmitTimers"];
let originalEnv;
let originalDbAdapter;
let originalListeners;
let originalUsageGlobals;
let tempDir;
let db;

beforeAll(async () => {
  originalEnv = Object.fromEntries(fixtureEnv.map((key) => [key, process.env[key]]));
  originalDbAdapter = global._dbAdapter;
  originalUsageGlobals = Object.fromEntries(usageGlobals.map((key) => [key, global[key]]));
  for (const key of usageGlobals) delete global[key];
  originalListeners = new Map(shutdownEvents.map((event) => [event, new Set(process.listeners(event))]));
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "kitsunerouter-concurrent-"));
  process.env.DATA_DIR = tempDir;
  // Exercise persisted settings rather than inherited observability overrides.
  delete process.env.OBSERVABILITY_ENABLED;
  delete process.env.ENABLE_REQUEST_LOGS;
  delete global._dbAdapter;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
});

afterAll(async () => {
  try {
    const state = global._dbAdapter;
    if (state?.initPromise) await state.initPromise;
    await state?.instance?.close();
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  } finally {
    for (const event of shutdownEvents) {
      for (const listener of process.listeners(event)) {
        if (!originalListeners.get(event).has(listener)) process.removeListener(event, listener);
      }
    }
    for (const timer of Object.values(global._pendingTimers || {})) clearTimeout(timer);
    for (const timer of Object.values(global._statsEmitTimers || {})) clearTimeout(timer);
    for (const key of usageGlobals) {
      if (originalUsageGlobals[key] === undefined) delete global[key];
      else global[key] = originalUsageGlobals[key];
    }
    if (originalDbAdapter === undefined) delete global._dbAdapter;
    else global._dbAdapter = originalDbAdapter;
    for (const key of fixtureEnv) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    vi.resetModules();
  }
});

describe("DB Concurrency — atomic safety", () => {
  it("100 parallel saveRequestUsage → no count loss", async () => {
    const N = 100;
    const promises = [];
    for (let i = 0; i < N; i++) {
      promises.push(db.saveRequestUsage({
        provider: "openai", model: "gpt-4", connectionId: "c1",
        tokens: { prompt_tokens: 10, completion_tokens: 5 },
        endpoint: "/v1/chat", status: "ok",
      }));
    }
    await Promise.all(promises);

    const stats = await db.getUsageStats("24h");
    expect(stats.totalRequests).toBe(N);
    expect(stats.byProvider.openai.requests).toBe(N);
    expect(stats.byProvider.openai.promptTokens).toBe(N * 10);

    const hist = await db.getUsageHistory({ provider: "openai" });
    expect(hist.length).toBe(N);
  });

  it("200 parallel saveRequestDetail → all flushed", async () => {
    await db.updateSettings({ enableObservability: true, observabilityBatchSize: 10 });

    const N = 200;
    const promises = [];
    for (let i = 0; i < N; i++) {
      promises.push(db.saveRequestDetail({
        id: `det-${i}`, provider: "openai", model: "gpt-4",
        connectionId: "c1", status: "ok",
        tokens: { prompt_tokens: 1 }, request: { i }, response: { ok: true },
      }));
    }
    await Promise.all(promises);

    // Wait for any timer-based flush
    await new Promise((r) => setTimeout(r, 6000));

    const list = await db.getRequestDetails({ provider: "openai", pageSize: 100 });
    expect(list.pagination.totalItems).toBeGreaterThanOrEqual(N);
    const savedIds = new Set(list.details.map(detail => detail.id));
    for (let page = 2; page <= list.pagination.totalPages; page++) {
      const next = await db.getRequestDetails({ provider: "openai", pageSize: 100, page });
      for (const detail of next.details) savedIds.add(detail.id);
    }
    expect(savedIds.size).toBeGreaterThanOrEqual(N);
    for (let i = 0; i < N; i++) expect(savedIds.has(`det-${i}`)).toBe(true);
  }, 15000);

  it("mixed concurrent: usage + details + connections + aliases", async () => {
    const ops = [];
    for (let i = 0; i < 50; i++) {
      ops.push(db.saveRequestUsage({
        provider: "anthropic", model: `m-${i % 3}`, connectionId: "c2",
        tokens: { prompt_tokens: 20 }, status: "ok",
      }));
      ops.push(db.setModelAlias(`a-${i}`, `target-${i}`));
      ops.push(db.disableModels("openai", [`d-${i}`]));
    }
    await Promise.all(ops);

    const aliases = await db.getModelAliases();
    expect(Object.keys(aliases).filter((k) => k.startsWith("a-")).length).toBe(50);

    const disabled = await db.getDisabledByProvider("openai");
    expect(disabled.length).toBeGreaterThanOrEqual(50);

    const stats = await db.getUsageStats("24h");
    expect(stats.byProvider.anthropic.requests).toBe(50);
  }, 30000);

  it("reads legacy disabled aliases and re-enables the same model from the dashboard key", async () => {
    const { getCachedModelsResponse } = await import("@/lib/modelsResponseCache.js");
    const read = () => getCachedModelsResponse(() => db.getDisabledByProvider("codex", ["cx"]), { dataset: "fixture-disabled-routing" });

    expect(await read()).toEqual([]);
    await db.disableModels("codex", ["gpt-6-sol(max)"]);
    await db.disableModels("cx", ["gpt-6-luna-review"]);
    expect(await read()).toEqual(expect.arrayContaining(["gpt-6-sol(max)", "gpt-6-luna-review"]));

    await db.enableModels("cx", ["gpt-6-sol"]);
    expect(await read()).toEqual(["gpt-6-luna-review"]);
    await db.enableModels("codex", []);
    expect(await read()).toEqual([]);
  });

  it("removes a provider wildcard across aliases without forgetting individual blocks", async () => {
    const { createDisabledModelMatcher } = await import("@/shared/utils/disabledModels.js");
    const read = () => db.getDisabledByProvider("tokenrouter", ["tr"]);
    await db.disableModels("tokenrouter", ["vendor/blocked"]);
    await db.disableModels("tr", ["*", "vendor/also-blocked"]);
    expect(createDisabledModelMatcher("tokenrouter", await read())("vendor/new")).toBe(true);
    await db.enableModels("tokenrouter", ["*"]);
    expect((await read()).sort()).toEqual(["vendor/also-blocked", "vendor/blocked"]);
    expect(createDisabledModelMatcher("tr", await read())("vendor/new")).toBe(false);
    await db.enableModels("tr", []);
    expect(await read()).toEqual([]);
  });

  it("updateSettings parallel → no merge loss", async () => {
    const N = 50;
    await db.updateSettings({ counter: 0 });
    const promises = [];
    for (let i = 0; i < N; i++) {
      promises.push(db.updateSettings({ [`field${i}`]: `v${i}` }));
    }
    await Promise.all(promises);
    const s = await db.getSettings();
    for (let i = 0; i < N; i++) {
      expect(s[`field${i}`]).toBe(`v${i}`); // all updates preserved
    }
  });

  it("OAuth refresh race: parallel updateProviderConnection on same id", async () => {
    const conn = await db.createProviderConnection({
      provider: "oauth-test", authType: "oauth", email: "x@y.com",
      accessToken: "initial", refreshToken: "rt-initial",
    });

    // 20 parallel updates each with a unique field
    const N = 20;
    const promises = [];
    for (let i = 0; i < N; i++) {
      promises.push(db.updateProviderConnection(conn.id, { [`marker${i}`]: i }));
    }
    await Promise.all(promises);

    const after = await db.getProviderConnectionById(conn.id);
    for (let i = 0; i < N; i++) {
      expect(after[`marker${i}`]).toBe(i); // no field lost
    }
    expect(after.refreshToken).toBe("rt-initial"); // base preserved
  });

  it("addCustomModel race: parallel duplicate adds → only 1 inserted", async () => {
    const N = 30;
    const promises = [];
    for (let i = 0; i < N; i++) {
      promises.push(db.addCustomModel({ providerAlias: "racep", id: "racemodel", type: "llm", name: "r" }));
    }
    const results = await Promise.all(promises);
    const trueCount = results.filter((r) => r === true).length;
    expect(trueCount).toBe(1); // exactly one wins
    const all = await db.getCustomModels();
    expect(all.filter((m) => m.providerAlias === "racep" && m.id === "racemodel").length).toBe(1);
  });

  it("updatePricing race: parallel adds different models → all merged", async () => {
    const N = 30;
    const promises = [];
    for (let i = 0; i < N; i++) {
      promises.push(db.updatePricing({ "race-prov": { [`m${i}`]: { input: i, output: i * 2 } } }));
    }
    await Promise.all(promises);
    const p = await db.getPricing();
    for (let i = 0; i < N; i++) {
      expect(p["race-prov"][`m${i}`]).toEqual({ input: i, output: i * 2 });
    }
  });

  it("daily summary aggregates correctly under parallel writes", async () => {
    const N = 50;
    const promises = [];
    for (let i = 0; i < N; i++) {
      promises.push(db.saveRequestUsage({
        provider: "google", model: "gemini-pro", connectionId: "cG",
        tokens: { prompt_tokens: 100, completion_tokens: 50 },
        status: "ok",
      }));
    }
    await Promise.all(promises);

    const stats = await db.getUsageStats("7d");
    const g = stats.byProvider.google;
    expect(g).toBeDefined();
    expect(g.requests).toBe(N);
    expect(g.promptTokens).toBe(N * 100);
    expect(g.completionTokens).toBe(N * 50);
  });
});
