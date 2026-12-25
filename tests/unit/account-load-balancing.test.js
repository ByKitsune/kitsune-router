import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getEventListeners } from "node:events";

// The incoming Chat route, auth, account scheduler, request translation,
// response pipeline and stream cancellation are real. No outside traffic.
const io = vi.hoisted(() => ({
  settings: {}, rows: [], calls: [], execute: vi.fn(), update: vi.fn(),
}));
vi.mock("@/lib/localDb", () => ({
  getProviderConnections: async ({ provider }) => io.rows.filter(row => row.provider === provider && row.isActive),
  getProviderConnectionById: async id => io.rows.find(row => row.id === id),
  updateProviderConnection: io.update,
  getSettings: async () => io.settings, isApiKeyRequired: () => false, validateApiKey: async () => false,
  getProxyPools: async () => [], getProviderNodes: async () => [],
  getModelAliases: async () => ({}), getComboByName: async () => null,
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledByProvider: async () => [] }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: async () => ({}), pickProxyPoolId: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  saveRequestUsage: async () => {}, enqueueRequestUsage: async entry => ({ accepted: true, eventId: entry.eventId }),
}));
vi.mock("open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("@/lib/pxpipe/loader.js", () => ({ getTransform: async () => null }));
vi.mock("@/lib/pxpipe/events.js", () => ({ appendPxpipeEvent() {} }));
vi.mock("@/sse/utils/logger.js", () => ({
  debug() {}, info() {}, warn() {}, error() {}, line() {}, errorLine() {},
  nextTag: () => "", tagForSession: () => "", fmtThink: () => "auto", maskKey: () => "fixture",
}));
vi.mock("open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: () => { throw new Error("Unexpected network"); } }));
vi.mock("open-sse/executors/index.js", () => ({
  getExecutor: provider => ({ provider, execute: io.execute }), hasSpecializedExecutor: () => true,
}));

import { handleChat } from "@/sse/handlers/chat.js";
import { getProviderCredentials } from "@/sse/services/auth.js";
import { withAccountLoad, leastBusyAccounts } from "@/sse/services/accountLoad.js";
import { advanceDbImportGeneration } from "@/lib/db/helpers/importGeneration.js";
import { resetRateLimiter } from "@/lib/rateLimit/v1Limiter.js";
import { updateAccountStrategy } from "@/shared/components/accountStrategies.js";

const rows = ["a", "b", "c"].map((id, index) => ({
  provider: "openai", id, isActive: true, priority: index + 1, authType: "apikey",
  apiKey: "fixture-" + id, providerSpecificData: {}, testStatus: "active",
}));
const model = "gpt-4o";
const call = ({ stream = false, signal, headers = {} } = {}) => handleChat(new Request("http://localhost/v1/chat/completions", {
  method: "POST", headers: { "content-type": "application/json", ...headers }, signal,
  body: JSON.stringify({ model: "openai/" + model, stream, messages: [{ role: "user", content: "fixture" }] }),
}));
const reply = response => ({ response, url: "https://upstream.invalid/chat/completions", headers: {}, transformedBody: null });
const ok = () => reply(Response.json({
  id: "fixed", model, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
}));
const select = (accountLoad, options = {}, exclude) => getProviderCredentials("openai", exclude, model, { ...options, accountLoad });
const picked = () => io.execute.mock.calls.map(([args]) => args.credentials.connectionId);
const available = () => leastBusyAccounts("openai", [...rows, { id: "control" }], false).map(row => row.id);

beforeEach(() => {
  vi.resetAllMocks();
  // All the synthetic callers share one IP, including cases that rewind Date.
  // Keep the real burst guard, but not a prior case's consumed budget.
  resetRateLimiter();
  advanceDbImportGeneration();
  io.rows = structuredClone(rows);
  io.settings = { requireApiKey: false, quotaAwareSelection: false, rtkEnabled: false };
  io.update.mockImplementation(async (id, patch) => Object.assign(io.rows.find(row => row.id === id), patch));
  io.execute.mockImplementation(ok);
});

afterEach(() => {
  expect(available()).toEqual(["a", "b", "c", "control"]);
});

describe("worker-local in-flight account selection", () => {
  it.each([undefined, "round-robin", "least-loaded"])("distributes a burst before upstream headers, strategy %s", async strategy => {
    io.settings.fallbackStrategy = strategy;
    io.settings.stickyRoundRobinLimit = 20;
    const gate = Promise.withResolvers();
    io.execute.mockImplementation(async () => { await gate.promise; return ok(); });
    const pending = Array.from({ length: 24 }, () => call());
    try {
      await vi.waitFor(() => expect(io.execute).toHaveBeenCalledTimes(24));
      const ids = picked();
      expect(rows.map(row => ids.filter(id => id === row.id).length)).toEqual([8, 8, 8]);
      expect(available()).toEqual(["control"]);
      if (strategy !== "round-robin") expect(io.update).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
      const responses = await Promise.all(pending);
      expect(responses.every(response => response.status === 200)).toBe(true);
    }
    expect(io.execute).toHaveBeenCalledTimes(24);
  });

  it.each([1, 2])("rotates every eligible account within a single clock tick with stickiness %i", async limit => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-24T02:00:00Z"));
      io.rows.push({ ...io.rows[0], id: "d", priority: 4 });
      io.settings.providerStrategies = { openai: { fallbackStrategy: "round-robin", stickyRoundRobinLimit: limit } };
      const turn = ["a", "b", "c", "d"].flatMap(id => Array(limit).fill(id));
      for (let i = 0; i < turn.length * 2; i++) expect((await call()).status).toBe(200);
      expect(picked()).toEqual([...turn, ...turn]);
      expect(io.rows.every(row => row.lastUsedAt === new Date().toISOString())).toBe(true);
      io.rows[0].isActive = false;
      await call();
      expect(picked().at(-1)).toBe("b");
    } finally { vi.useRealTimers(); }
  });

  it("does not randomly hash unrelated headerless requests when sticky affinity has no session evidence", async () => {
    io.settings.fallbackStrategy = "session-sticky";
    for (let i = 0; i < 5; i++) await call();
    expect(picked()).toEqual(["a", "a", "a", "a", "a"]);
    io.rows[0].isActive = false;
    const headers = { "X-Session-ID": "run-7" };
    await call({ headers });
    const bound = picked().at(-1);
    await call({ headers });
    expect(picked().at(-1)).toBe(bound);
    io.rows.find(row => row.id === bound).isActive = false;
    await call({ headers });
    expect(picked().at(-1)).not.toBe(bound);
  });

  it("separates temporary overload from quota exhaustion without exposing account identities", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const until = ms => new Date(Date.now() + ms).toISOString();
      Object.assign(io.rows[0], { modelLock___all: until(45_000), lastError: "Server is overloaded private-canary", errorCode: 503 });
      Object.assign(io.rows[1], { modelLock___all: until(16_000), lastError: "Quota exhausted private-canary", errorCode: 429 });
      Object.assign(io.rows[2], { modelLock___all: until(60_000), lastError: "Temporary overload", errorCode: 503 });
      const response = await call();
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("16");
      const { error } = await response.json();
      expect(error.message).toMatch(/capacity and usage limits/i);
      expect(JSON.stringify(error)).not.toMatch(/private-canary|openai|fixture/);
      expect(io.execute).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("requires the exact account for an in-process probe without granting that power to a caller header", async () => {
    io.rows[0].isActive = false;
    const probe = requiredConnectionId => handleChat(new Request("http://localhost/v1/chat/completions", {
      method: "POST", headers: { "content-type": "application/json", "x-connection-id": "b" },
      body: JSON.stringify({ model: "openai/gpt-4o", messages: [{ role: "user", content: "fixture" }] }),
    }), null, undefined, { requiredConnectionId });
    expect((await probe("a")).status).toBe(503);
    expect(io.execute).not.toHaveBeenCalled();
    expect((await probe("c")).status).toBe(200);
    expect((await call({ headers: { "x-connection-id": "a", "x-kitsune-router-probe-connection-id": "a" } })).status).toBe(200);
    expect(picked()).toEqual(["c", "b"]);
  });

  it("uses priority for serial traffic by default and rotates ties when explicitly enabled", async () => {
    for (let i = 0; i < 2; i++) expect((await call()).status).toBe(200);
    expect(picked()).toEqual(["a", "a"]);
    io.settings.providerStrategies = { openai: { fallbackStrategy: "least-loaded" } };
    for (let i = 0; i < 9; i++) expect((await call()).status).toBe(200);
    expect(picked().slice(2)).toEqual(["a", "b", "c", "a", "b", "c", "a", "b", "c"]);
    expect(io.update).not.toHaveBeenCalled();
  });

  it.each(["complete", "cancel", "abort"])("reserves a stream until %s and releases it without waiting for a hanging upstream cancel", async end => {
    const source = new AbortController();
    const cancel = vi.fn(() => new Promise(() => {}));
    let upstream;
    io.execute.mockResolvedValueOnce(reply(new Response(new ReadableStream({
      start(controller) { upstream = controller; },
      cancel,
    }), { headers: { "Content-Type": "text/event-stream" } })));
    const response = await call({ stream: true, signal: source.signal });
    expect(response.status).toBe(200);
    try {
      expect(available()).toEqual(["b", "c", "control"]);
      expect((await call()).status).toBe(200);
      expect(picked()).toEqual(["a", "b"]);
      expect(cancel).not.toHaveBeenCalled();
      if (end === "abort") source.abort();
      if (end === "cancel") await response.body.cancel();
      if (end === "complete") {
        const event = { id: "stream", model, object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] };
        upstream.enqueue(new TextEncoder().encode("data: " + JSON.stringify(event) + "\n\ndata: [DONE]\n\n"));
        upstream.close();
        expect(await response.text()).toContain("[DONE]");
      }
      expect((await call()).status).toBe(200);
      expect(picked()).toEqual(["a", "b", "a"]);
      expect(cancel).toHaveBeenCalledTimes(end === "complete" ? 0 : 1);
    } finally { source.abort(); }
  });

  it("keeps pinned and same-account retries ahead of load while respecting locks and exclusions", async () => {
    io.rows[2].modelLock___all = new Date(Date.now() + 60000).toISOString();
    const nested = withAccountLoad(async load => {
      expect((await select(load, { preferredConnectionId: "a" })).connectionId).toBe("a");
      expect((await select(load, { retryConnectionId: "a" })).connectionId).toBe("a");
      expect((await select(load, { preferredConnectionId: "a" }, new Set(["a"]))).connectionId).toBe("b");
      expect(available()).toEqual(["c", "control"]);
    });
    await withAccountLoad(async owner => {
      await select(owner);
      await nested();
      expect(available()).toEqual(["b", "c", "control"]);
      expect((await select(owner, { preferredConnectionId: "c" })).connectionId).toBe("a");
    })();
  });

  it("respects explicit fill-first and session-sticky under overlap", async () => {
    for (const strategy of ["fill-first", "session-sticky"]) {
      io.settings.fallbackStrategy = strategy;
      await withAccountLoad(async load => {
        const first = await select(load, { sessionKey: "same" });
        const second = await withAccountLoad(other => select(other, { sessionKey: "same" }))();
        expect(second.connectionId).toBe(first.connectionId);
      })();
    }
  });

  it("releases on exceptions and removes the signal listener", async () => {
    const signal = new AbortController().signal;
    const initial = getEventListeners(signal, "abort").length;
    await expect(withAccountLoad(async load => {
      await select(load, { signal });
      throw new Error("fixture");
    })()).rejects.toThrow("fixture");
    expect(getEventListeners(signal, "abort")).toHaveLength(initial);
  });

  it("does not let a stale completion free a fresh account after DB import", async () => {
    const oldRelease = await withAccountLoad(async load => {
      await select(load);
      return load.detach();
    })();
    advanceDbImportGeneration();
    await withAccountLoad(async load => {
      expect((await select(load)).connectionId).toBe("a");
      oldRelease();
      oldRelease();
      expect(available()).toEqual(["b", "c", "control"]);
    })();
  });

  it("waits for binary or native reader completion, including failure", async () => {
    const gate = Promise.withResolvers();
    await withAccountLoad(async load => {
      await select(load);
      load.until(gate.promise);
    })();
    expect(available()).toEqual(["b", "c", "control"]);
    gate.reject(new Error("reader closed"));
    await Promise.resolve();
  });

  it("preserves unrelated provider policies while setting or removing an override", () => {
    const settings = { openai: { fallbackStrategy: "round-robin", stickyRoundRobinLimit: 2, allowedTiers: ["paid"] } };
    const next = updateAccountStrategy(settings, "openai", "least-loaded", "");
    expect(next.openai).toEqual({ fallbackStrategy: "least-loaded", allowedTiers: ["paid"] });
    expect(updateAccountStrategy(next, "openai", null, "").openai).toEqual({ allowedTiers: ["paid"] });
    expect(settings.openai.stickyRoundRobinLimit).toBe(2);
  });
});
