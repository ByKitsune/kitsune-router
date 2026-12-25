import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureExpectedDiagnostics } from "../helpers/expectedDiagnostics.js";

let diagnostics;
beforeEach(() => { diagnostics = captureExpectedDiagnostics(); });
afterEach(() => { diagnostics.verify(); });

// Exercise the public request handler, real core response classification, and
// real account selection/health logic. Only persistence and upstream I/O are fake.
const mocks = vi.hoisted(() => ({
  connections: [],
  combo: null,
  execute: vi.fn(),
  getProviderConnections: vi.fn(),
  getProviderConnectionById: vi.fn(),
  updateProviderConnection: vi.fn(),
  getSettings: vi.fn(),
  getAdapter: vi.fn(() => { throw new Error("Unexpected real database access"); }),
  fetch: vi.fn(() => { throw new Error("Unexpected network access"); }),
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnections: mocks.getProviderConnections,
  getProviderConnectionById: mocks.getProviderConnectionById,
  updateProviderConnection: mocks.updateProviderConnection,
  getSettings: mocks.getSettings,
  isApiKeyRequired: (settings) => settings.requireApiKey === true,
  validateApiKey: vi.fn(async () => false),
  getProxyPools: vi.fn(async () => []),
  getModelAliases: vi.fn(async () => ({})),
  getProviderNodes: vi.fn(async () => []),
  getComboByName: vi.fn(async (name) => name === mocks.combo?.name ? mocks.combo : null),
}));

// declaredCaps imports aliasRepo directly rather than through localDb.
vi.mock("../../src/lib/db/repos/aliasRepo.js", () => ({
  getCustomModels: vi.fn(async () => []),
}));
vi.mock("../../src/lib/db/driver.js", () => ({
  getAdapter: mocks.getAdapter,
  getAdapterSync: mocks.getAdapter,
}));
vi.mock("@/lib/disabledModelsDb", () => ({
  getDisabledByProvider: vi.fn(async () => []),
}));
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: vi.fn(async () => ({})),
  pickProxyPoolId: vi.fn(),
}));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
  enqueueRequestUsage: vi.fn(async () => ({ accepted: true })),
}));
vi.mock("@/lib/pxpipe/events.js", () => ({ appendPxpipeEvent: vi.fn() }));
vi.mock("@/lib/pxpipe/loader.js", () => ({ getTransform: vi.fn(async () => null) }));
vi.mock("@/sse/utils/logger.js", () => ({
  debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
  nextTag: vi.fn(() => ""),
  tagForSession: vi.fn(() => ""),
  line: vi.fn(),
  errorLine: vi.fn(),
  fmtThink: vi.fn(() => "auto"),
  request: vi.fn(),
  response: vi.fn(),
  stream: vi.fn(),
  maskKey: vi.fn(() => "synthetic-key"),
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({
  createRequestLogger: async () => ({
    logClientRawRequest: vi.fn(),
    logRawRequest: vi.fn(),
    logTargetRequest: vi.fn(),
    logProviderResponse: vi.fn(),
    logConvertedResponse: vi.fn(),
    logError: vi.fn(),
  }),
}));
// Do not install the global proxy-fetch patch in this offline integration test.
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: mocks.fetch }));
vi.mock("../../open-sse/executors/index.js", () => ({
  getExecutor: () => ({ execute: mocks.execute }),
  hasSpecializedExecutor: () => true,
}));
vi.mock("../../open-sse/translator/concerns/image.js", () => ({
  encodeDataUri: (mimeType, base64) => `data:${mimeType};base64,${base64}`,
  parseDataUri: (url) => {
    const match = /^data:([^;]+);base64,(.*)$/.exec(url);
    return match ? { mimeType: match[1], base64: match[2] } : null;
  },
  fetchImageAsBase64: async () => null,
}));

const { enqueueRequestUsage: saveRequestUsage } = await import("@/lib/usageDb.js");
const { handleChat } = await import("@/sse/handlers/chat.js");

const SONNET = "claude-sonnet-5-5";
const OPUS = "claude-opus-5";

function connection(id) {
  return {
    id,
    provider: "claude",
    authType: "apikey",
    apiKey: 'offline-fixture',
    isActive: true,
    providerSpecificData: {},
  };
}

function upstream(body, status = 200) {
  return {
    response: new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
    url: "https://upstream.invalid/v1/messages",
    headers: {},
    transformedBody: null,
  };
}

function exhausted() {
  return upstream({
    id: "msg_budget_exhausted",
    type: "message",
    role: "assistant",
    model: SONNET,
    content: [{ type: "thinking", thinking: "Reasoning consumed the available output budget." }],
    stop_reason: "max_tokens",
    stop_sequence: null,
    usage: { input_tokens: 12, output_tokens: 16 },
  });
}

function completed(model = SONNET) {
  return upstream({
    id: "msg_success",
    type: "message",
    role: "assistant",
    model,
    content: [{ type: "text", text: "The answer is 42." }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 12, output_tokens: 6 },
  });
}

function serverFailure() {
  return upstream({ error: { type: "api_error", message: "Upstream internal server error" } }, 500);
}

function request(model = `cc/${SONNET}`) {
  return new Request("http://localhost:20128/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model,
      stream: false,
      max_tokens: 16,
      messages: [{ role: "user", content: "What is the answer?" }],
    }),
  });
}

function attempts() {
  return mocks.execute.mock.calls.map(([{ credentials, model }]) => [credentials.connectionId, model]);
}

function expectNoHealthWrites() {
  const healthWrites = mocks.updateProviderConnection.mock.calls.filter(([, patch]) =>
    Object.keys(patch).some((key) => key.startsWith("modelLock_") || key === "lastError")
      || patch.testStatus === "unavailable"
  );
  expect(healthWrites).toEqual([]);
}

async function expectBudgetError(response) {
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({
    error: {
      type: "invalid_request_error",
      code: "output_budget_exhausted",
      param: "max_tokens",
      message: expect.stringContaining("increase max_tokens or reduce reasoning effort"),
    },
  });
  expect(response.headers.get("retry-after")).toBeNull();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.execute.mockReset();
  mocks.connections = [connection("account-a")];
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.combo = null;
  mocks.getSettings.mockResolvedValue({
    requireApiKey: false,
    fallbackStrategy: "fill-first",
    quotaAwareSelection: false,
    comboStrategy: "fallback",
  });
  mocks.getProviderConnections.mockImplementation(async ({ provider, isActive } = {}) =>
    mocks.connections
      .filter((conn) => (!provider || conn.provider === provider) && (!isActive || conn.isActive))
      .map((conn) => structuredClone(conn))
  );
  mocks.getProviderConnectionById.mockImplementation(async (id) => {
    const conn = mocks.connections.find((candidate) => candidate.id === id);
    return conn ? structuredClone(conn) : null;
  });
  mocks.updateProviderConnection.mockImplementation(async (id, patch) => {
    const conn = mocks.connections.find((candidate) => candidate.id === id);
    if (!conn) throw new Error(`Unknown synthetic account: ${id}`);
    Object.assign(conn, structuredClone(patch));
    return structuredClone(conn);
  });
});

afterEach(() => {
  try {
    // Swallowed DB/network failures must not make a hermetic test pass.
    expect(mocks.getAdapter).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("output-budget exhaustion through handleChat and real account health logic", () => {
  it("returns a structured 400 without retrying or poisoning a healthy Claude account", async () => {
    mocks.execute.mockImplementation(async () => exhausted());

    await expectBudgetError(await handleChat(request()));

    expect(attempts()).toEqual([["account-a", SONNET]]);
    expectNoHealthWrites();

    // The same credential remains available for a subsequent healthy request.
    mocks.execute.mockImplementation(async () => completed());
    const response = await handleChat(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ content: [{ type: "text", text: "The answer is 42." }] });
    expect(attempts()).toEqual([["account-a", SONNET], ["account-a", SONNET]]);
    expectNoHealthWrites();
  });

  it.each(["direct", "alias", "combo"])("records one paid reasoning-only failure before stopping %s fallback", async route => {
    mocks.connections.push(connection("account-b"));
    if (route !== "direct") mocks.combo = {
      name: "paid-turn", models: route === "alias" ? [`cc/${SONNET}`] : [`cc/${SONNET}`, `cc/${OPUS}`],
    };
    mocks.execute.mockImplementationOnce(async () => exhausted()).mockImplementation(async () => completed(OPUS));
    const response = await handleChat(request(mocks.combo?.name));
    await expectBudgetError(response);
    expect(attempts()).toEqual([["account-a", SONNET]]);
    expect(saveRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: "error", model: SONNET, connectionId: "account-a",
      tokens: expect.objectContaining({ prompt_tokens: 12, completion_tokens: 16, total_tokens: 28 }),
    }));
    expectNoHealthWrites();
  });

  it("does not replay a metered HTTP 500 and assigns a new event to the caller's next explicit turn", async () => {
    mocks.execute.mockImplementationOnce(async () => upstream({
      error: { type: "api_error", message: "Upstream internal server error" },
      usage: { input_tokens: 12, output_tokens: 3 },
    }, 500)).mockImplementation(async () => completed());

    const failure = await handleChat(request());
    expect(failure.status).toBe(500);
    expect(failure.headers.get("x-should-retry")).toBe("false");
    expect(attempts()).toEqual([["account-a", SONNET]]);
    expect(saveRequestUsage).toHaveBeenCalledOnce();
    expectNoHealthWrites();

    const next = await handleChat(request());
    expect(next.status).toBe(200);
    expect((await next.json()).content).toMatchObject([{ text: "The answer is 42." }]);
    const rows = saveRequestUsage.mock.calls.map(([row]) => row);
    expect(rows).toMatchObject([
      { status: "error", tokens: { prompt_tokens: 12, completion_tokens: 3 } },
      { status: "ok", tokens: { prompt_tokens: 12, completion_tokens: 6 } },
    ]);
    expect(rows[0].eventId).not.toBe(rows[1].eventId);
    for (const row of rows) expect(Number.isFinite(Date.parse(row.timestamp))).toBe(true);
    expectNoHealthWrites();
  });

  it("keeps an oversized uncertain accounting attempt terminal across real account and combo fallback", async () => {
    mocks.connections.push(connection("account-b"));
    mocks.combo = { name: "uncertain-accounting", models: [`cc/${SONNET}`, `cc/${OPUS}`] };
    mocks.execute.mockImplementation(async () => upstream({ error: { message: "private diagnostic".repeat(10000) }, usage: { input_tokens: 12, output_tokens: 3 } }, 500));
    const response = await handleChat(request("uncertain-accounting"));
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(response.headers.get("retry-after")).toBeNull();
    const payload = await response.json(); expect(payload.error.code).toBe("usage_accounting_uncertain");
    expect(JSON.stringify(payload)).not.toContain("private diagnostic");
    expect(attempts()).toEqual([["account-a", SONNET]]);
    expect(saveRequestUsage).not.toHaveBeenCalled(); expectNoHealthWrites();
  });

  it("still grants a genuine upstream 500 one immediate retry before any health lock", async () => {
    mocks.execute.mockImplementationOnce(async () => serverFailure());
    mocks.execute.mockImplementation(async () => completed());

    const response = await handleChat(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ content: [{ type: "text", text: "The answer is 42." }] });
    expect(attempts()).toEqual([["account-a", SONNET], ["account-a", SONNET]]);
    expectNoHealthWrites();
  });

  it("still cools down a repeatedly failing upstream account for 30 seconds and uses its sibling", async () => {
    diagnostics.expectError("❌ claude [500]: [500]: Upstream internal server error");
    mocks.connections.push(connection("account-b"));
    mocks.execute.mockImplementation(async ({ credentials }) =>
      credentials.connectionId === "account-a" ? serverFailure() : completed()
    );
    const startedAt = Date.now();

    const response = await handleChat(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ content: [{ type: "text", text: "The answer is 42." }] });
    expect(attempts()).toEqual([["account-a", SONNET], ["account-a", SONNET], ["account-b", SONNET]]);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("account-a", expect.objectContaining({
      testStatus: "unavailable",
      errorCode: 500,
      lastError: expect.stringContaining("Upstream internal server error"),
    }));
    const failedAccount = mocks.connections.find((conn) => conn.id === "account-a");
    const lockUntil = Date.parse(failedAccount[`modelLock_${SONNET}`]);
    expect(lockUntil).toBeGreaterThanOrEqual(startedAt + 30_000);
    expect(lockUntil).toBeLessThanOrEqual(Date.now() + 30_000);

    // Subsequent traffic respects the persisted lock instead of retrying A.
    const nextResponse = await handleChat(request());
    expect(nextResponse.status).toBe(200);
    expect(await nextResponse.json()).toMatchObject({ content: [{ type: "text", text: "The answer is 42." }] });
    expect(attempts()).toEqual([
      ["account-a", SONNET], ["account-a", SONNET], ["account-b", SONNET], ["account-b", SONNET],
    ]);
  });
});