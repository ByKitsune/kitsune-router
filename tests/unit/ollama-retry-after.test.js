import { createServer } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureExpectedDiagnostics } from "../helpers/expectedDiagnostics.js";

const state = vi.hoisted(() => ({ accounts: [], health: vi.fn() }));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ requireApiKey: false, quotaAwareSelection: false, fallbackStrategy: "fill-first" }),
  isApiKeyRequired: () => false,
  validateApiKey: async () => false,
  getProviderConnections: async ({ provider, isActive } = {}) => state.accounts
    .filter(account => (!provider || provider === account.provider) && (!isActive || account.isActive))
    .map(account => structuredClone(account)),
  getProviderConnectionById: async id => structuredClone(state.accounts.find(account => account.id === id) || null),
  updateProviderConnection: state.health,
  getProxyPools: async () => [], getModelAliases: async () => ({}),
  getProviderNodes: async () => [], getComboByName: async () => null,
}));
vi.mock("../../src/lib/db/repos/aliasRepo.js", () => ({ getCustomModels: async () => [] }));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledByProvider: async () => [] }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: async () => ({}), pickProxyPoolId: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(), appendRequestLog: vi.fn(async () => {}), saveRequestDetail: vi.fn(async () => {}),
  enqueueRequestUsage: async entry => ({ accepted: true, eventId: entry.eventId }),
}));
vi.mock("@/lib/pxpipe/events.js", () => ({ appendPxpipeEvent: vi.fn() }));
vi.mock("@/lib/pxpipe/loader.js", () => ({ getTransform: async () => null }));
vi.mock("@/sse/utils/logger.js", () => ({
  debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), nextTag: () => "",
  tagForSession: () => "", line: vi.fn(), errorLine: vi.fn(), fmtThink: () => "auto",
  request: vi.fn(), response: vi.fn(), stream: vi.fn(), maskKey: () => "fixture",
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest: vi.fn(), logRawRequest: vi.fn(), logTargetRequest: vi.fn(),
  logProviderResponse: vi.fn(), logConvertedResponse: vi.fn(), logError: vi.fn(),
}) }));

const nativeFetch = globalThis.fetch;
const { POST } = await import("../../src/app/api/v1/chat/completions/route.js");
const { getExecutor } = await import("../../open-sse/executors/index.js");
const logger = await import("@/sse/utils/logger.js");
const model = "deepseek-v4.1-flash:1017";
const rejected = { error: { code: "upstream_busy", type: "server_error", message: "Model backend warming up", debug: "fixture-private-value" } };
const observedError = "❌ ollama [503]: [503]: Model backend warming up (upstream_busy)";
let server, attempts, diagnostics, configuredExecutor, savedConfig;

beforeEach(() => {
  diagnostics = captureExpectedDiagnostics();
  vi.clearAllMocks();
  attempts = [];
  state.accounts = [account("alpha", 0)];
  state.health.mockImplementation(async (id, patch) => {
    const account = state.accounts.find(row => row.id === id);
    Object.assign(account, structuredClone(patch));
    return structuredClone(account);
  });
});

afterEach(async () => {
  if (configuredExecutor) configuredExecutor.config = savedConfig;
  configuredExecutor = null;
  if (server) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    server = null;
  }
  vi.unstubAllGlobals();
  try { diagnostics.verify(); } finally { vi.restoreAllMocks(); }
});

function account(id, priority) {
  return { id, priority, provider: "ollama", authType: "apikey", apiKey: `synthetic-${id}`, isActive: true, providerSpecificData: {} };
}

async function upstream(retryAfter, provider = "ollama") {
  server = createServer((req, res) => {
    req.resume();
    attempts.push({ auth: req.headers.authorization, path: req.url });
    if (attempts.length === 1) {
      res.writeHead(503, { "content-type": "application/json", "retry-after": retryAfter, "x-request-id": "fixture-upstream-id" });
      res.end(JSON.stringify(rejected));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ model, message: { role: "assistant", content: "answer from available server" }, done: true, done_reason: "stop", prompt_eval_count: 2, eval_count: 3 }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  vi.stubGlobal("fetch", (url, init) => {
    if (new URL(url).origin !== origin) throw new Error("Fixture blocked non-loopback transport");
    return nativeFetch(url, init);
  });
  configuredExecutor = getExecutor(provider);
  savedConfig = configuredExecutor.config;
  // Keep deterministic retry order without waiting on the production timer.
  configuredExecutor.config = { ...savedConfig, retry: { ...savedConfig.retry, 503: { attempts: 1, delayMs: 0 } } };
  if (provider === "ollama") vi.spyOn(configuredExecutor, "buildUrl").mockReturnValue(`${origin}/api/chat`);
  return origin;
}

function request() {
  return POST(new Request("http://localhost/v1/chat/completions", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: `ollama/${model}`, stream: false, messages: [{ role: "user", content: "synthetic prompt" }] }),
  }));
}

describe("Ollama Cloud retry deadlines (#5937)", () => {
  it.each(["60", "http-date"])("returns the first structured 503 and its %s deadline through the public route", async retry => {
    const header = retry === "http-date" ? new Date(Date.now() + 60_000).toUTCString() : retry;
    await upstream(header);
    diagnostics.expectError(observedError);
    const response = await request();
    expect(response.status).toBe(503);
    expect(attempts).toEqual([{ auth: "Bearer synthetic-alpha", path: "/api/chat" }]);
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThanOrEqual(58);
    expect(Number(response.headers.get("Retry-After"))).toBeLessThanOrEqual(60);
    const body = await response.json();
    expect(body.error).toMatchObject({ code: "upstream_busy", message: "Model backend warming up" });
    expect(JSON.stringify(body)).not.toContain("fixture-private-value");
    expect(logger.errorLine).toHaveBeenCalledWith(expect.any(String), "✗", expect.stringContaining("Model backend warming up"));
    expect(state.health.mock.calls[0][1]).toMatchObject({ errorCode: 503, lastError: expect.stringContaining("upstream_busy") });
  });

  it("lets the next eligible account complete after one rejected request and scopes the lock to the failed account", async () => {
    state.accounts.push(account("beta", 1));
    await upstream("60");
    diagnostics.expectError(observedError);
    const response = await request();
    expect(response.status).toBe(200);
    expect((await response.json()).choices[0].message.content).toBe("answer from available server");
    expect(attempts.map(attempt => attempt.auth)).toEqual(["Bearer synthetic-alpha", "Bearer synthetic-beta"]);
    const lock = state.health.mock.calls.filter(([, patch]) => patch.testStatus === "unavailable");
    expect(lock.map(([id]) => id)).toEqual(["alpha"]);
    const retryAt = Object.entries(lock[0][1]).find(([key]) => key.startsWith("modelLock_"))?.[1];
    expect(Date.parse(retryAt) - Date.now()).toBeGreaterThan(58_000);
  });

  it("still allows the existing same-account retry for a malformed deadline hint", async () => {
    await upstream("try again later");
    const response = await request();
    expect(response.status).toBe(200);
    expect((await response.json()).choices[0].message.content).toBe("answer from available server");
    expect(attempts.map(attempt => attempt.auth)).toEqual(["Bearer synthetic-alpha", "Bearer synthetic-alpha"]);
    expect(state.health.mock.calls.filter(([, patch]) => patch.testStatus === "unavailable")).toEqual([]);
  });
});

it("preserves the error on the configured Ollama Local chat transport", async () => {
  const origin = await upstream("60", "ollama-local");
  const { response } = await getExecutor("ollama-local").execute({
    model, stream: false, body: { model, messages: [{ role: "user", content: "synthetic prompt" }] },
    credentials: { apiKey: "synthetic-local", providerSpecificData: { baseUrl: origin } },
  });
  expect(response.status).toBe(503);
  expect(response.headers.get("Retry-After")).toBe("60");
  expect(await response.json()).toEqual(rejected);
  expect(attempts).toEqual([{ auth: "Bearer synthetic-local", path: "/api/chat" }]);
});
