import { createServer } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The Codex backend refuses a prompt inside an HTTP 200 stream, usually after
// response.created and without an HTTP-like status. That was recorded as a 502
// and locked the account. Keep handleChat, account health, core and the Codex
// executor real; replace only storage, logging and the HTTP edge.
const fixture = vi.hoisted(() => ({ base: "", reply: null, requests: 0, connections: [], combos: new Map() }));
vi.mock("@/lib/localDb", () => ({
  getProviderConnections: async ({ provider } = {}) => structuredClone(fixture.connections.filter(item => !provider || item.provider === provider)),
  getProviderConnectionById: async id => structuredClone(fixture.connections.find(item => item.id === id) || null),
  updateProviderConnection: async (id, patch) => Object.assign(fixture.connections.find(item => item.id === id), structuredClone(patch)),
  getSettings: async () => ({ requireApiKey: false, fallbackStrategy: "fill-first" }),
  isApiKeyRequired: () => false, validateApiKey: async () => false,
  getProxyPools: async () => [], getProviderNodes: async () => [],
  getModelAliases: async () => ({}), getComboByName: async name => fixture.combos.get(name) ?? null,
}));
vi.mock("../../src/lib/db/driver.js", () => ({
  getAdapter: () => { throw new Error("Unexpected database access"); },
  getAdapterSync: () => { throw new Error("Unexpected database access"); },
}));
vi.mock("../../src/lib/db/repos/aliasRepo.js", () => ({ getCustomModels: async () => [] }));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledByProvider: async () => [] }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: async () => ({}), pickProxyPoolId: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(), appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}), saveRequestUsage: vi.fn(async () => {}),
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
}));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("@/lib/pxpipe/loader.js", () => ({ getTransform: async () => null }));
vi.mock("@/lib/pxpipe/events.js", () => ({ appendPxpipeEvent() {} }));
vi.mock("@/sse/utils/logger.js", () => ({
  debug() {}, info() {}, warn() {}, error() {}, line() {}, errorLine() {}, request() {},
  nextTag: () => "", tagForSession: () => "", fmtThink: () => "high", maskKey: () => "offline",
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (url, init) => fetch(`${fixture.base}${new URL(url).pathname}`, init),
}));

import { handleChat } from "../../src/sse/handlers/chat.js";
import { enqueueRequestUsage } from "@/lib/usageDb.js";
import { resetRateLimiter } from "@/lib/rateLimit/v1Limiter.js";
import { parseUpstreamError } from "../../open-sse/utils/error.js";
import { isRequestRefusal } from "../../open-sse/services/accountFallback.js";
import { extractResponseError } from "../../open-sse/translator/concerns/responseError.js";

const MODEL = "gpt-6-luna";
const PROMPT_REFUSAL = "Invalid prompt: your prompt was flagged as potentially violating our usage policy. Please try again with a different prompt.";
const CYBER_REFUSAL = "This content was flagged for possible cybersecurity risk.";
const ACCOUNT_NOTICE = "Your account was flagged for potentially high-risk cyber activity.";

const frame = (type, fields) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
const created = frame("response.created", { response: { id: "resp_1", status: "in_progress" } });
const failed = error => frame("response.failed", { response: { id: "resp_1", status: "failed", output: [], error } });
const errorEvent = error => frame("error", { error });
const receipt = { input_tokens: 19, output_tokens: 2, total_tokens: 21, input_tokens_details: { cached_tokens: 11 }, note: "private-usage" };
const declined = { code: "invalid_prompt", message: PROMPT_REFUSAL, debug: "private-debug" };
function expectOneReceipt() {
  expect(enqueueRequestUsage).toHaveBeenCalledOnce();
  expect(enqueueRequestUsage.mock.calls[0][0]).toMatchObject({
    status: "error", tokens: { prompt_tokens: 19, completion_tokens: 2, total_tokens: 21, cached_tokens: 11 },
  });
  expect(fixture.requests).toBe(1);
  expect(lockedAccounts()).toEqual([]);
}

let server;
beforeAll(async () => {
  server = createServer(async (request, response) => {
    for await (const _chunk of request) { /* Drain request. */ }
    fixture.requests++;
    const { status = 200, body, headers } = fixture.reply;
    response.writeHead(status, { "Content-Type": status === 200 ? "text/event-stream" : "application/json", ...headers });
    response.end(body);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  fixture.base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
});
beforeEach(() => {
  resetRateLimiter();
  enqueueRequestUsage.mockClear();
  fixture.combos.clear();
  fixture.requests = 0;
  fixture.connections = ["first", "second"].map((id, index) => ({
    id, provider: "codex", apiKey: `offline-${id}`, authType: "apikey", isActive: true, priority: index + 1,
    providerSpecificData: { chatgptAccountId: id },
  }));
});

async function send(reply, { path = "chat/completions", stream = true, model = `codex/${MODEL}` } = {}) {
  fixture.reply = typeof reply === "string" ? { body: reply } : reply;
  const input = [{ role: "user", content: "synthetic prompt" }];
  const response = await handleChat(new Request(`http://localhost/v1/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, stream, ...(path === "responses" ? { input } : { messages: input }) }),
  }));
  return { status: response.status, headers: response.headers, text: await response.text() };
}
const lockedAccounts = () => fixture.connections
  .filter(item => item.testStatus === "unavailable" || Object.keys(item).some(key => key.startsWith("modelLock_") && item[key]))
  .map(item => item.id);

describe("upstream refusal of the request content", () => {
  it.each([
    ["chat stream, error event", "chat/completions", errorEvent({ type: "invalid_request", code: "cyber_policy", message: CYBER_REFUSAL }), CYBER_REFUSAL, "cyber_policy"],
    ["chat stream, bare response.failed", "chat/completions", failed({ code: "invalid_prompt", message: PROMPT_REFUSAL }), PROMPT_REFUSAL, "invalid_prompt"],
    ["Responses stream, bare response.failed", "responses", failed({ code: "invalid_prompt", message: PROMPT_REFUSAL }), PROMPT_REFUSAL, "invalid_prompt"],
    ["Responses stream, message without a code", "responses", failed({ message: PROMPT_REFUSAL }), PROMPT_REFUSAL, "bad_request"],
  ])("keeps the account usable and the text readable: %s", async (_name, path, refusal, message, code) => {
    const { status, text } = await send(created + refusal, { path });
    expect(status).toBe(200);
    expect(text).toContain(message);
    expect(text).toContain(`"code":"${code}"`);
    expect(text).not.toContain("server_error");
    expect(lockedAccounts()).toEqual([]);
    expect(fixture.requests).toBe(1);
  });

  it.each([
    ["before the stream starts", failed({ code: "bio_policy", message: "This content was flagged for possible biological risk." }), true],
    ["without a code, before the stream starts", failed({ message: PROMPT_REFUSAL }), true],
    ["for a JSON client", created + failed({ code: "invalid_prompt", message: PROMPT_REFUSAL }), false],
    ["as HTTP 403", { status: 403, body: JSON.stringify({ error: { code: "cyber_policy", type: "invalid_request", message: CYBER_REFUSAL } }) }, true],
    ["as HTTP 401", { status: 401, body: JSON.stringify({ error: { code: "moderation_blocked", message: CYBER_REFUSAL } }) }, false],
    ["as plain text", { status: 502, body: CYBER_REFUSAL, headers: { "Content-Type": "text/plain" } }, true],
  ])("answers HTTP 400 once, without trying another account: %s", async (_name, reply, stream) => {
    const { status, text } = await send(reply, { stream });
    expect(status).toBe(400);
    expect(JSON.parse(text).error.message).toMatch(/flagged (?:as|for) po/);
    expect(lockedAccounts()).toEqual([]);
    expect(fixture.requests).toBe(1);
  });

  it("stops a retryable 503 at the first member of a nested combo and removes echoed request data", async () => {
    fixture.combos.set("team", { id: "team", name: "team", models: ["pool", "codex/gpt-5.5"] });
    fixture.combos.set("pool", { id: "pool", name: "pool", models: [`codex/${MODEL}`, "codex/gpt-5.4"] });
    const reply = {
      status: 503, headers: { "Retry-After": "60", "X-Should-Retry": "true" },
      body: JSON.stringify({ error: { code: "invalid_prompt", message: `${PROMPT_REFUSAL} Input: private-canary`,
        providerAccessFailure: "account_suspended", input: "private-copy", details: [{ code: "quota_exceeded" }] } }),
    };
    const { status, headers, text } = await send(reply, { model: "team", stream: false });
    expect(status).toBe(400);
    expect(headers.get("x-should-retry")).toBe("false");
    expect(headers.has("retry-after")).toBe(false);
    expect(JSON.parse(text).error).toMatchObject({ code: "invalid_prompt", type: "invalid_request_error", message: PROMPT_REFUSAL });
    expect(text).not.toMatch(/private|account_suspended|quota_exceeded/);
    expect(lockedAccounts()).toEqual([]);
    expect(fixture.requests).toBe(1);
  });

  it.each(["chat/completions", "responses"])("emits one safe terminal and accepts the actual usage once for %s", async path => {
    const terminal = frame("response.failed", { response: {
      id: "resp_1", status: "failed", instructions: "private-instructions", output: [],
      error: { code: "invalid_prompt", message: `${PROMPT_REFUSAL} Request_body: private-prompt`, debug: "private-debug" },
      usage: receipt,
    } });
    const { status, text } = await send(created + terminal + terminal, { path });
    expect(status).toBe(200);
    expect(text.match(/"code":"invalid_prompt"/g)).toHaveLength(1);
    expect(text).toContain(PROMPT_REFUSAL);
    expect(text).not.toMatch(/private-|response\.completed|noReplay|requestScoped/);
    const terminalFrame = text.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6))).at(-1);
    if (path === "responses") expect(terminalFrame.response.usage).toMatchObject({ input_tokens: 19, output_tokens: 2, total_tokens: 21 });
    else expect(terminalFrame.usage).toMatchObject({ prompt_tokens: 19, completion_tokens: 2, total_tokens: 21 });
    expectOneReceipt();
  });

  describe.each([false, true])("measured refusals (stream=%s)", stream => {
    it.each([
      ["error.usage", errorEvent({ ...declined, usage: receipt })],
      ["response.error.usage", failed({ ...declined, usage: receipt })],
      ["nested error in a typed error event", frame("error", { response: { id: "resp_1", status: "failed", usage: receipt, error: declined } })],
      ["paired failure", errorEvent(declined) + frame("response.failed", { response: { id: "resp_1", status: "failed", error: declined, usage: receipt } })],
      ["flat diagnostic after text", frame("response.output_text.delta", { delta: "partial", output_index: 0 }) +
        frame("error", { ...declined, type: "invalid_request", sequence_number: 2, usage: receipt })],
    ])("conserves %s through the Responses handler", async (_label, terminal) => {
      const { status, text, headers } = await send(created + terminal, { path: "responses", stream });
      expect(status).toBe(stream ? 200 : 400);
      if (!stream) expect(headers.get("x-should-retry")).toBe("false");
      expect(text.match(/"code":"invalid_prompt"/g)).toHaveLength(1);
      expect(text).not.toMatch(/private-|response\.completed|stream_disconnected|noReplay|requestScoped/);
      expectOneReceipt();
    });
  });

  it.each(["chat/completions", "responses"])("keeps opaque policy diagnostics out of %s after startup", async path => {
    const { status, text } = await send(created + failed({ code: "content_policy_violation", message: "private address" }), { path });
    expect(status).toBe(200);
    expect(text).not.toMatch(/private|upstream_account_restricted/);
    expect(text).toContain("The upstream service refused this prompt.");
    expect(text.match(/"code":"content_policy_violation"/g)).toHaveLength(1);
    expect(lockedAccounts()).toEqual([]);
    expect(fixture.requests).toBe(1);
  });

  it("reports a refusal that arrived as HTTP 502 as a request error and keeps the text when it names the provider", async () => {
    const parsed = await parseUpstreamError(Response.json({ error: { code: "content_policy_violation", message: "Refused." } }, { status: 502 }));
    expect(parsed).toMatchObject({ statusCode: 400, code: "content_policy_violation", message: "Refused." });
    const { text } = await send(created + failed({ code: "invalid_prompt", message: "Your prompt was flagged under OpenAI usage policies." }));
    expect(text).toContain("Your prompt was flagged under upstream usage policies.");
  });
});

describe("real backend failures", () => {
  it.each([
    ["server error", { code: "server_error", message: "The backend failed." }],
    ["failure without details", undefined],
    ["account notice", { message: ACCOUNT_NOTICE }],
    ["server error code with refusal wording", { code: "server_error", message: PROMPT_REFUSAL }],
  ])("still takes the account out of rotation: %s", async (_name, error) => {
    const { status } = await send(created + failed(error));
    expect(status).toBe(200);
    await vi.waitFor(() => expect(lockedAccounts()).toEqual(["first"]));
  });

  it("keeps quota, billing and overload classification", () => {
    const status = error => extractResponseError({ type: "response.failed", response: { status: "failed", error } }).status;
    expect(status({ code: "usage_limit_reached", message: PROMPT_REFUSAL })).toBe(429);
    expect(status({ type: "usage_limit_reached", message: PROMPT_REFUSAL })).toBe(429);
    expect(status({ code: "payment_required", message: "No credit." })).toBe(402);
    expect(status({ code: "server_is_overloaded", message: "Busy" })).toBe(502);
    expect(isRequestRefusal(`The tool said "${PROMPT_REFUSAL}"`)).toBe(false);
    for (const code of [429, {}, " ", "invalid_parameter", "account_suspended"]) {
      expect(isRequestRefusal({ message: PROMPT_REFUSAL, code })).toBe(false);
    }
    expect(isRequestRefusal({ message: PROMPT_REFUSAL, type: "server_error" })).toBe(false);
    expect(isRequestRefusal({ message: ACCOUNT_NOTICE })).toBe(false);
    expect(extractResponseError({ choices: [{ finish_reason: "content_filter" }] })).toBeNull();
    expect(extractResponseError({ type: "response.incomplete", response: { status: "incomplete",
      incomplete_details: { reason: "content_filter" } } })).toBeNull();
  });
});
