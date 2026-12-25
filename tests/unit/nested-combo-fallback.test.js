import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Exercise real combo dispatch (including Fusion trees), resolving declared
// model capabilities at the app boundary. Stop before a provider is contacted.
const io = vi.hoisted(() => ({ combos: {}, settings: {}, select: vi.fn(), chat: vi.fn(), facts: vi.fn(), network: vi.fn(), health: vi.fn() }));
vi.mock("open-sse/index.js", () => ({}));
vi.mock("@/lib/localDb", () => ({
  getComboByName: async name => io.combos[name] ? { id: `id-${name}`, name, models: io.combos[name] } : null,
  getSettings: async () => io.settings,
  getModelAliases: async () => ({}), getProviderNodes: async () => [], isApiKeyRequired: () => false,
}));
vi.mock("open-sse/providers/declaredCaps.js", () => ({
  getDeclaredModelCaps: io.facts,
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledByProvider: async () => [] }));
vi.mock("@/sse/services/auth.js", () => ({
  extractApiKey: () => null, isValidApiKey: async () => true,
  getProviderCredentials: io.select,
  markAccountUnavailable: io.health, clearAccountError: vi.fn(),
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_provider, credentials) => credentials, updateProviderCredentials: vi.fn(),
}));
vi.mock("open-sse/handlers/chatCore.js", () => ({ handleChatCore: io.chat }));
vi.mock("@/sse/utils/logger.js", () => ({
  debug() {}, info() {}, warn() {}, error() {}, errorLine() {}, request() {}, maskKey: () => "synthetic",
}));
vi.mock("@/sse/utils/requestCorrelation.js", () => ({ correlateResponse: response => response }));

import { handleChat } from "@/sse/handlers/chat.js";
import { resetComboRotation } from "open-sse/services/combo.js";
import { resetRateLimiter } from "@/lib/rateLimit/v1Limiter.js";

const primary = "openai/image-a";
const backup = "openai/image-b";
const text = "openai/text-only";
const image = { type: "image_url", image_url: { url: "data:image/png;base64,aW1hZ2U=" } };
const request = (content = [image], signal, model = "root") => handleChat(new Request("http://localhost/v1/chat/completions", {
  method: "POST", headers: { "content-type": "application/json" }, signal,
  body: JSON.stringify({ model, messages: [{ role: "user", content }] }),
}));
const seen = () => io.chat.mock.calls.map(([{ body }]) => body.model);
function fail(terminal = false) {
  // Model-scoped errors may advance a combo without rotating accounts.
  const response = Response.json({ error: { message: "model unavailable" } }, {
    status: 404, headers: terminal ? { "x-should-retry": "false" } : {},
  });
  return { localRoutingFailure: true, success: false, status: 404, response };
}

beforeEach(() => {
  resetComboRotation();
  resetRateLimiter();
  io.combos = { root: ["pool", backup], pool: [primary, text] };
  io.settings = {};
  io.health.mockReset().mockResolvedValue({ shouldFallback: true });
  io.select.mockReset().mockImplementation(async (_, excluded, model, opts) => ({
    connectionId: opts.retryConnectionId ?? "synthetic-" + excluded.size, apiKey: "synthetic", providerSpecificData: {},
  }));
  io.facts.mockReset().mockImplementation(async (_provider, name) => ({
    vision: name.startsWith("image-") || name === "multimedia",
    audioInput: name === "multimedia", videoInput: name === "multimedia", pdf: name === "multimedia",
  }));
  io.chat.mockReset().mockImplementation(async ({ body }) => ({ success: true, response: Response.json(body) }));
  vi.stubGlobal("fetch", io.network.mockImplementation(() => { throw Error("unexpected network"); }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  expect(io.network).not.toHaveBeenCalled();
});

describe("nested multimodal fallback (9router #6212 / #6213)", () => {
  it("keeps the original media for a capable sibling ahead of a text-only fallback", async () => {
    io.chat.mockImplementationOnce(async ({ body }) => {
      body.messages[0].content = "mutated";
      return fail();
    });
    const response = await request();
    expect(seen()).toEqual([primary, backup]);
    expect((await response.json()).messages[0].content).toEqual([image]);
  });

  it("keeps later choices in depth-first order after all compatible attempts fail", async () => {
    io.combos.root = ["wrapper", backup, "openai/last"];
    io.combos.wrapper = ["pool", "openai/other"];
    io.chat.mockResolvedValueOnce(fail()).mockResolvedValueOnce(fail());
    const response = await request();
    expect(response.status).toBe(200);
    expect(seen()).toEqual([primary, backup, text]);
  });

  it("keeps fallback attempts behind a nested Fusion seat out of earlier attempts", async () => {
    io.combos.root = ["panel", backup];
    io.combos.panel = ["pool", "openai/other"];
    io.settings.comboStrategies = { panel: { fallbackStrategy: "fusion" } };
    io.chat.mockResolvedValueOnce(fail()).mockResolvedValueOnce(fail()).mockResolvedValueOnce(fail());
    const response = await request();
    expect(response.status).toBe(200);
    expect(seen()).toEqual([primary, backup, text, "openai/other"]);
  });

  it("does not reinsert an exhausted global adapter in a nested fallback", async () => {
    io.combos = { root: ["pool"], pool: [text] };
    io.settings.capacityAdapter = { vision: { enabled: true, models: [primary] } };
    io.chat.mockResolvedValueOnce(fail());
    await request();
    expect(seen()).toEqual([primary, text]);
  });

  it("ranks a nested adapter against a second compatible route on single-model input", async () => {
    io.settings.capacityAdapter = { vision: { enabled: true, models: ["pool", backup] } };
    io.chat.mockResolvedValueOnce(fail());
    await request([image], undefined, "openai/direct-text");
    expect(seen()).toEqual([primary, backup]);
  });

  it("does not borrow media support from an ancestor on a recursive edge", async () => {
    io.combos.pool = ["root", primary];
    const response = await request();
    expect(response.status).toBe(200);
    expect(seen()).toEqual([primary]);
  });

  it("still rejects an unreachable cycle without selecting a provider", async () => {
    io.combos = { root: ["pool"], pool: ["root"] };
    const response = await request();
    expect(response.status).toBe(400);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(seen()).toEqual([]);
  });

  it("rotates evenly across eligible nested seats without counting text-only seats", async () => {
    io.combos = { root: ["pool"], pool: [primary, text, backup] };
    io.settings.comboStrategies = { pool: { fallbackStrategy: "round-robin" } };
    for (let i = 0; i < 6; i++) await request();
    expect(seen()).toEqual([primary, backup, primary, backup, primary, backup]);
  });

  it("does not spend a sticky multimodal turn on an interleaved plain text request", async () => {
    io.combos = { root: ["pool"], pool: [primary, text, backup] };
    io.settings.comboStrategies = { pool: { fallbackStrategy: "round-robin" } };
    io.settings.comboStickyRoundRobinLimit = 2;
    await request();
    await request("hello");
    await request();
    await request();
    expect(seen()).toEqual([primary, primary, primary, backup]);
  });

  it("does not retry a terminal nested attempt or its deferred members", async () => {
    io.chat.mockResolvedValueOnce(fail(true));
    const result = await request();
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(seen()).toEqual([primary]);
  });

  it("does not retry after the caller leaves during a sibling attempt", async () => {
    const caller = new AbortController();
    io.chat.mockResolvedValueOnce(fail()).mockImplementationOnce(async () => {
      caller.abort(new Error("gone"));
      return fail();
    });
    expect((await request([image], caller.signal)).status).toBe(499);
    expect(seen()).toEqual([primary, backup]);
  });

  it("reads facts once per leaf and refreshes operator changes on the next request", async () => {
    io.combos.root = ["outer", backup];
    io.combos.outer = ["pool", text];
    await request();
    expect(io.facts).toHaveBeenCalledTimes(3);
    io.facts.mockImplementation(async (_provider, name) => ({ vision: name === "image-b" }));
    await request();
    expect(io.facts).toHaveBeenCalledTimes(6);
    expect(seen()).toEqual([primary, backup]);
  });

  it.each([
    ["audio", [{ type: "input_audio", input_audio: { format: "wav", data: "YQ==" } }]],
    ["video", [{ type: "video_url", video_url: { url: "data:video/webm;base64,YQ==" } }]],
    ["pdf", [{ type: "file", file: { file_data: "data:application/pdf;base64,YQ==" } }]],
    ["mixed tool output", [{ type: "tool_result", content: "data:image/png;base64,YQ== data:audio/wav;base64,YQ==" }]],
    ["mixed string", "data:image/jpeg;base64,YQ== data:application/pdf;base64,YQ=="],
  ])("preserves %s when a single capable leaf is nested", async (_kind, content) => {
    io.combos = { root: [primary, "pool"], pool: [text, "openai/multimedia"] };
    const result = await request(content);
    expect(seen()).toEqual(["openai/multimedia"]);
    expect((await result.json()).messages[0].content).toEqual(content);
  });

  it("preserves seat order when a parallel Fusion panel fails in reverse order", async () => {
    io.settings.comboStrategies = { panel: { fallbackStrategy: "fusion" } };
    io.combos = { root: ["panel", backup], panel: ["left", "right"],
      left: [primary, text], right: ["openai/image-c", "openai/other"] };
    let finishFirst;
    const held = new Promise(resolve => { finishFirst = resolve; });
    io.chat.mockImplementation(async ({ body, clientSignal }) => {
      if (body.model === primary) return held;
      if (body.model === "openai/image-c") {
        setTimeout(() => finishFirst(fail()), 15);
        return fail();
      }
      if (body.model === backup) return fail();
      return { success: true, response: Response.json({ body, aborted: clientSignal.aborted }) };
    });
    const response = await request();
    expect(seen()).toEqual([primary, "openai/image-c", backup, text]);
    const result = await response.json();
    expect(result.aborted).toBe(false);
    expect(result.body.messages[0].content).toEqual([image]);
  });

  it("advances on a wrapped quota response (#5982) before a degraded seat", async () => {
    const response = Response.json({ error: { message: "[429] You exceeded your current quota" } },
      { status: 503, headers: { "Retry-After": "120" } });
    io.chat.mockResolvedValueOnce({ success: false, localRoutingFailure: true, status: 503, response });
    expect((await request()).status).toBe(200);
    expect(seen()).toEqual([primary, backup]);
  });

  it("retains the original fallback order for text", async () => {
    io.chat.mockResolvedValueOnce(fail());
    await request("hi");
    expect(seen()).toEqual([primary, text]);
  });
});

describe("combo-specific token saver exclusions", () => {
  it("combines ancestor and child exclusions without affecting fallback siblings or concurrent direct calls", async () => {
    io.settings = {
      rtkEnabled: true, headroomEnabled: true, cavemanEnabled: true, ponytailEnabled: true, pxpipeEnabled: false,
      comboTokenSaverRules: [
        { name: "structured", comboIds: ["id-root", "id-extra"], skip: ["caveman", "ponytail"] },
        { name: "private tools", comboIds: ["id-pool"], skip: ["headroom"] },
      ],
    };
    io.chat.mockImplementation(async ({ body }) => body.model === primary ? fail() : { success: true, response: Response.json(body) });
    const [root, direct] = await Promise.all([request(), request("direct", undefined, "openai/direct")]);
    expect(root.status).toBe(200);
    expect(direct.status).toBe(200);
    const byModel = Object.fromEntries(io.chat.mock.calls.map(([options]) => [options.body.model, options]));
    expect(byModel[primary]).toMatchObject({ rtkEnabled: true, headroomEnabled: false, cavemanEnabled: false, ponytailEnabled: false, pxpipeEnabled: false });
    expect(byModel[backup]).toMatchObject({ rtkEnabled: true, headroomEnabled: true, cavemanEnabled: false, ponytailEnabled: false });
    expect(byModel["openai/direct"]).toMatchObject({ rtkEnabled: true, headroomEnabled: true, cavemanEnabled: true, ponytailEnabled: true, pxpipeEnabled: false });
  });

  it("does not restore a disabled saver for the Fusion judge or its parallel panel members", async () => {
    io.combos.root = [primary, backup];
    io.settings = { rtkEnabled: true, comboStrategies: { root: { fallbackStrategy: "fusion", judgeModel: "openai/judge" } },
      comboTokenSaverRules: [{ name: "agents", comboIds: ["id-root"], skip: ["rtk"] }] };
    io.chat.mockImplementation(async ({ body }) => ({
      success: true, response: Response.json({ choices: [{ message: { role: "assistant", content: body.model } }] }),
    }));
    const response = await request("question");
    expect((await response.json()).choices[0].message.content).toBe("openai/judge");
    expect(io.chat.mock.calls.map(([o]) => o.rtkEnabled)).toEqual([false, false, false]);
  });
});

describe("operator-controlled route metadata (#5313)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("removes unsolicited routing labels and never exposes them on a failed request", async () => {
    vi.stubEnv("KITSUNE_ROUTER_ROUTE_HEADERS", "0");
    const fake = { "x-kitsune-router-provider": "forged", "x-kitsune-router-attempts": "888", "x-kitsune-router-combo": "forged", "x-kitsune-router-context-window": "90000" };
    io.chat.mockResolvedValueOnce({ success: true, response: Response.json({ ok: true }, { headers: fake }) });
    const response = await request();
    expect(JSON.stringify(Object.fromEntries(response.headers))).not.toContain("x-kitsune-router-");
    vi.stubEnv("KITSUNE_ROUTER_ROUTE_HEADERS", "1");
    io.chat.mockResolvedValueOnce(fail(true));
    const failure = await request();
    expect(failure.status).toBe(404);
    expect(failure.headers.has("x-kitsune-router-attempts")).toBe(false);
    expect(failure.headers.has("x-kitsune-router-model")).toBe(false);
  });

  it("identifies the winning nested route independently of simultaneous direct requests", async () => {
    vi.stubEnv("KITSUNE_ROUTER_ROUTE_HEADERS", "1");
    io.chat.mockImplementation(async ({ modelInfo }) => modelInfo.model === "image-a" ? fail() : {
      success: true, contextWindow: modelInfo.model === "image-b" ? 131072 : null,
      response: Response.json({ answer: modelInfo.model }, { headers: { "access-control-expose-headers": "x-request-id", "x-kitsune-router-context-window": "7" } }),
    });
    const [nested, direct] = await Promise.all([request(), request("hello", undefined, "openai/direct")]);
    expect(Object.fromEntries(nested.headers)).toMatchObject({
      "x-kitsune-router-provider": "openai", "x-kitsune-router-model": "image-b",
      "x-kitsune-router-combo": "root", "x-kitsune-router-attempts": "2",
      "x-kitsune-router-context-window": "131072",
    });
    expect(nested.headers.get("access-control-expose-headers")).toContain("x-request-id");
    expect(nested.headers.get("access-control-expose-headers")).toContain("x-kitsune-router-attempts");
    expect(JSON.stringify(Object.fromEntries(nested.headers))).not.toContain("synthetic-");
    expect(direct.headers.get("x-kitsune-router-model")).toBe("direct");
    expect(direct.headers.get("x-kitsune-router-attempts")).toBe("1");
    expect(direct.headers.has("x-kitsune-router-combo")).toBe(false);
    expect(direct.headers.has("x-kitsune-router-context-window")).toBe(false);
    expect(await nested.json()).toEqual({ answer: "image-b" });
  });

  it("counts the complete panel and returns only the judge's route", async () => {
    vi.stubEnv("KITSUNE_ROUTER_ROUTE_HEADERS", "1");
    io.combos = { root: [primary, backup] };
    io.settings.comboStrategies = { root: { fallbackStrategy: "fusion", judgeModel: "openai/judge" } };
    io.chat.mockImplementation(async ({ modelInfo }) => ({
      success: true, response: Response.json({ choices: [{ message: { content: modelInfo.model } }] }),
    }));
    const response = await request("question");
    expect(response.headers.get("x-kitsune-router-model")).toBe("judge");
    expect(response.headers.get("x-kitsune-router-attempts")).toBe("3");
    expect((await response.json()).choices[0].message.content).toBe("judge");
  });

  it.each(["sk-test-private-key-123", "line\r\nx-not-allowed: value", "x".repeat(257)])("omits unsafe route labels without interrupting the response", async model => {
    vi.stubEnv("KITSUNE_ROUTER_ROUTE_HEADERS", "1");
    io.chat.mockResolvedValueOnce({ success: true, response: Response.json({ answer: "ok" }) });
    const response = await request("hello", undefined, `openai/${model}`);
    expect(response.status).toBe(200);
    expect(response.headers.has("x-kitsune-router-model")).toBe(false);
    expect(response.headers.has("x-not-allowed")).toBe(false);
    expect(await response.json()).toEqual({ answer: "ok" });
  });
});

describe("account attempt budgets (#6203)", () => {
  const unavailable = status => ({
    success: false, status, error: "temporary failure",
    response: Response.json({ error: "temporary failure" }, { status }),
  });
  it("shares the last account slot across racing nested Fusion seats without re-billing the winner", async () => {
    io.settings.providerAttemptBudget = { openai: { maxAttempts: 1 } };
    io.settings.comboStrategies = { root: { fallbackStrategy: "fusion" } };
    io.combos = { root: ["left", "right"], left: [primary], right: [primary] };
    const first = Promise.withResolvers();
    io.select.mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce({ connectionId: "winner" });
    io.chat.mockImplementation(async ({ connectionId }) => {
      first.resolve({ connectionId: "late" });
      return { success: true, response: Response.json({ choices: [{ message: { content: connectionId } }] }) };
    });
    const response = await request("hello");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ choices: [{ message: { content: "winner" } }] });
    expect(seen()).toEqual([primary]);
    expect(io.health).not.toHaveBeenCalled();
  });

  it("shares the fan-out limit through ordered wrappers and nested Fusion panels", async () => {
    const models = Array.from({ length: 8 }, (_, i) => `openai/seat-${i}`);
    io.combos = { root: ["wrapper", "right"], wrapper: ["left"], left: models.slice(0, 4), right: models.slice(4) };
    io.settings.comboStrategies = Object.fromEntries(["root", "left", "right"].map(name =>
      [name, { fallbackStrategy: "fusion", judgeModel: `openai/${name}-judge` }]));
    const ready = Promise.withResolvers();
    const gate = Promise.withResolvers();
    let active = 0, peak = 0;
    io.chat.mockImplementation(async ({ body }) => {
      peak = Math.max(peak, ++active);
      if (active === 4) ready.resolve();
      await gate.promise;
      active--;
      return { success: true, response: Response.json({ choices: [{ message: { content: body.model } }] }) };
    });
    const pending = request("hello");
    await ready.promise;
    gate.resolve();
    expect((await pending).status).toBe(200);
    expect(peak).toBe(4);
    expect(seen().sort()).toEqual([...models, "openai/root-judge", "openai/left-judge", "openai/right-judge"].sort());
    expect(io.health).not.toHaveBeenCalled();
  });

  it("keeps a nested ordered attempt's terminal accounting result during Fusion cancellation", async () => {
    vi.useFakeTimers();
    try {
      io.settings.comboStrategies = { root: { fallbackStrategy: "fusion", judgeModel: "openai/judge",
        fusionTuning: { minPanel: 2, stragglerGraceMs: 10, panelHardTimeoutMs: 1000, panelSettlementMs: 100 } } };
      io.combos = { root: ["pool", backup, text], pool: [primary, "openai/never"] };
      const acceptance = Promise.withResolvers();
      const started = Promise.withResolvers();
      io.chat.mockImplementation(async ({ body, clientSignal }) => {
        if (body.model !== primary) return { success: true, response: Response.json({ choices: [{ message: { content: body.model } }] }) };
        started.resolve(clientSignal);
        await acceptance.promise;
        const response = Response.json({ error: { code: "usage_acceptance_failed" } }, { status: 503, headers: { "x-should-retry": "false" } });
        return { success: false, status: 503, diagnostics: { code: "usage_acceptance_failed" }, response };
      });
      const pending = request("hello");
      const signal = await started.promise;
      await vi.advanceTimersByTimeAsync(20);
      expect(signal.aborted).toBe(true);
      acceptance.resolve();
      const response = await pending;
      expect(response.status).toBe(503);
      expect(response.headers.get("x-should-retry")).toBe("false");
      expect((await response.json()).error.code).toBe("usage_acceptance_failed");
      expect(seen().sort()).toEqual([primary, backup, text].sort());
      expect(io.health).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("bounds account fan-out through nested aliases and advances the combo", async () => {
    io.settings.providerAttemptBudget = { openai: { maxAttempts: 2, retry: false } };
    io.combos.pool = [primary];
    io.combos.root = ["pool", primary, backup];
    io.chat.mockImplementation(async ({ body }) => body.model === primary
      ? unavailable(503) : { success: true, response: Response.json(body) });
    expect((await request()).status).toBe(200);
    expect(seen()).toEqual([primary, primary, backup]);
    expect(io.chat.mock.calls.map(([arg]) => arg.connectionId)).toEqual(["synthetic-0", "synthetic-1", "synthetic-0"]);
  });
  it("resets the budget per request and keeps a permitted pinned retry on the same seat", async () => {
    io.settings.providerAttemptBudget = { openai: { maxAttempts: 1 } };
    io.chat.mockImplementation(async () => unavailable(502));
    for (let i = 0; i < 2; i++) {
      const result = await request("ok", undefined, primary);
      expect(result.status).toBe(503);
      expect(result.headers.get("x-should-retry")).not.toBe("false");
      expect(await result.text()).not.toMatch(/openai|synthetic/);
    }
    expect(seen()).toEqual(Array(4).fill(primary));
  });
  it("honors per-status opt-out and the outer combo limit", async () => {
    io.settings.comboAttemptBudget = { root: { maxAttempts: 1, retry: { 502: { attempts: 0 } } } };
    io.chat.mockResolvedValueOnce(unavailable(502));
    expect((await request()).status).toBe(200);
    expect(seen()).toEqual([primary, backup]);
  });
  it("checks the window after slow selection, without starting late requests", async () => {
    io.settings.providerAttemptBudget = { openai: { maxWindowMs: 10 } };
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      io.select.mockImplementationOnce(async () => { now += 10; return { connectionId: "late" }; });
      expect((await request("ok", undefined, primary)).status).toBe(503);
      expect(seen()).toEqual([]);
    } finally { clock.mockRestore(); }
  });
});
