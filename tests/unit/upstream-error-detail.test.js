import { createServer } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Parser cases plus the real handleChat, auth, core and executor for the client
// response and operator log. Only storage, logging and the HTTP edge are replaced.
const fixture = vi.hoisted(() => ({ base: "", reply: null, requests: 0, write: vi.fn(async (_id, patch) => patch) }));
const connection = vi.hoisted(() => () => ({
  id: "groq-offline", provider: "groq", apiKey: "offline", authType: "apikey", isActive: true, providerSpecificData: {},
}));
const logger = vi.hoisted(() => ({ errorLine: vi.fn() }));
vi.mock("@/lib/localDb", () => ({
  getProviderConnections: async ({ provider } = {}) => provider === "groq" ? [connection()] : [],
  getProviderConnectionById: async id => {
    if (id !== "groq-offline") return null;
    const account = connection();
    return { ...account, _writeFence: { importRevision: 7, connection: account } };
  },
  updateProviderConnection: fixture.write,
  getSettings: async () => ({ requireApiKey: false }),
  isApiKeyRequired: () => false,
  validateApiKey: async () => false,
  getProxyPools: async () => [], getProviderNodes: async () => [],
  getModelAliases: async () => ({}), getComboByName: async () => null,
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
  debug() {}, info() {}, warn() {}, error() {}, line() {}, errorLine: logger.errorLine,
  nextTag: () => "", tagForSession: () => "", fmtThink: () => "auto", maskKey: () => "offline",
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (url, init) => fetch(`${fixture.base}${new URL(url).pathname}`, init),
}));

import { BaseExecutor } from "../../open-sse/executors/base.js";
import { CodexExecutor } from "../../open-sse/executors/codex.js";
import { ACCESS_DECISION } from "../../open-sse/services/providerAccess.js";
import { parseUpstreamError, requestRefusalDetails } from "../../open-sse/utils/error.js";
import { handleChat } from "../../src/sse/handlers/chat.js";

const parse = (body, { status = 400, executor = new CodexExecutor() } = {}) =>
  parseUpstreamError(new Response(typeof body === "string" ? body : JSON.stringify(body), { status }), executor);

describe("upstream error detail", () => {
  it("reads a detail string", async () => {
    expect(await parse({ detail: "Unsupported parameter: truncation" })).toMatchObject({
      statusCode: 400, message: "Unsupported parameter: truncation",
    });
  });

  it("joins validation entries with a short path and never reads the rejected input", async () => {
    const { message } = await parse({ detail: [
      { loc: ["body", "input", 3, "content"], msg: "Field required", type: "missing", input: "private prompt", ctx: { value: "private context" } },
      { loc: ["body", "a prompt used as a key"], msg: "Input should be a valid string", type: "string_type", input: "private prompt" },
      { msg: "Extra inputs are not permitted" },
      { loc: ["body"], type: "no_message" },
    ] });
    expect(message).toBe("body.input.3.content: Field required; body: Input should be a valid string; Extra inputs are not permitted");
  });

  it("bounds the entries, path and total length", async () => {
    const entry = index => ({ loc: ["body", ...Array.from({ length: 8 }, (_, depth) => `level${depth}`)], msg: `reason ${index}` });
    const { message } = await parse({ detail: Array.from({ length: 10 }, (_, index) => entry(index)) }, { status: 422 });
    expect(message).toContain("reason 4");
    expect(message).not.toContain("reason 5");
    expect(message).not.toContain("level5");
    expect((await parse({ detail: "x ".repeat(2000) })).message.length).toBeLessThanOrEqual(500);
  });

  it.each([
    ["string", detail => detail],
    ["list", detail => [{ loc: ["body"], msg: detail }]],
  ])("redacts credentials, addresses and paths in a detail %s", async (_name, shape) => {
    const { message } = await parse({ detail: shape("Rejected Bearer synthetic-canary for user@example.com at /srv/private/app") });
    expect(message).toContain("Rejected Bearer [REDACTED]");
    expect(message).not.toMatch(/synthetic-canary|example\.com|private/);
  });

  it.each([
    [{ error: { message: "Invalid schema for response_format", type: "invalid_request_error", code: "invalid_json_schema" }, detail: "other" }, "Invalid schema for response_format"],
    [{ message: "Top-level reason", detail: "other" }, "Top-level reason"],
    [{ error: "Plain reason", detail: "other" }, "Plain reason"],
    ["Invalid request: max_tokens must be at least 1", "Invalid request: max_tokens must be at least 1"],
  ])("keeps the existing message source for %j", async (body, message) => {
    expect((await parse(body)).message).toBe(message);
  });

  it.each([
    ["empty body", ""],
    ["HTML page", "<html><body>400 Bad Request</body></html>"],
    ["plain text without a reason", "Bad Request"],
    ["empty detail list", { detail: [] }],
    ["detail object", { detail: { value: "private" } }],
  ])("keeps the bare status for %s", async (_name, body) => {
    const parsed = await parse(body, { executor: new BaseExecutor("fixture", {}) });
    expect(parsed.message).toBe("HTTP 400");
    expect(JSON.stringify(parsed)).not.toMatch(/bytes|content-type|private/);
  });
});

describe("bounded prompt refusal diagnostics", () => {
  const flagged = "This content was flagged for possible cybersecurity risk.";
  const stock = "Invalid prompt: your prompt was flagged as potentially violating our usage policy.";

  it("distinguishes a string refusal message from a typed string code", async () => {
    const parsed = await parse({ error: flagged }, { status: 503 });
    expect(parsed).toMatchObject({ statusCode: 400, code: "bad_request", message: flagged, requestScoped: true, noReplay: true });
  });

  it("gives a trusted credential decision precedence over a conflicting wrapped refusal", async () => {
    const parsed = await parse({ error: "api_key_revoked", data: { error: { code: "invalid_prompt", message: flagged } } }, { status: 401 });
    expect(parsed[ACCESS_DECISION]).toBe("credential_revoked");
    expect(parsed).toMatchObject({ statusCode: 401, code: "upstream_reauthentication_required", noReplay: true });
    expect(parsed.requestScoped).not.toBe(true);
    expect(parsed.message).toBe("The upstream credential must be renewed.");
  });

  it.each(["account_suspended", "api_key_revoked", "quota_exceeded", "model_not_found", "server_error"])(
    "never treats a string-shaped %s code as a prompt decision", error => {
      expect(requestRefusalDetails({ error, message: flagged }, "codex")).toBeNull();
    },
  );

  it.each([
    [429, { code: "quota_exceeded", message: flagged }],
    [401, { code: "token_expired", message: stock }],
    [404, { code: "model_not_found", message: flagged }],
    [503, { code: "server_error", message: stock }],
    [503, { message: `The tool said "${flagged}"` }],
    [503, { message: "Your account was flagged for potentially high-risk cyber activity." }],
  ])("preserves HTTP %i without inferring a refusal from misleading prose: %j", async (status, error) => {
    const parsed = await parse({ error }, { status, executor: new BaseExecutor("fixture", {}) });
    expect(parsed.statusCode).toBe(status);
    expect(parsed.code).toBe(error.code);
    expect(parsed.requestScoped).not.toBe(true);
    expect(parsed[ACCESS_DECISION]).toBeUndefined();
  });

  it.each([
    ["private address", "The upstream service refused this prompt."],
    ["Your prompt was flagged under OpenAI usage policies.", "Your prompt was flagged under upstream usage policies."],
    ["The prompt violates our content policy.", "The prompt violates our content policy."],
    [flagged, flagged],
  ])("keeps a 403 content policy rejection request-scoped with only a public reason: %s", async (message, expected) => {
    const parsed = await parse({ error: { code: "content_policy_violation", message, providerAccessFailure: "account_suspended" } }, { status: 403 });
    expect(parsed).toMatchObject({ statusCode: 400, code: "content_policy_violation", type: "invalid_request_error",
      message: expected, noReplay: true, requestScoped: true });
    expect(parsed[ACCESS_DECISION]).toBeUndefined();
    expect(parsed.providerAccessFailure).toBeUndefined();
  });

  it.each([
    [`${stock} request_body: your prompt was flagged for private-canary`, stock],
    [`${flagged} Invalid prompt: your prompt was flagged for private-canary`, flagged],
    [`${stock} "payload": this content was flagged for private-canary`, stock],
    [`${stock} request_body: private\u2028canary`, stock],
    ["Input: your prompt was flagged for private-canary", "The upstream service refused this prompt."],
  ])("preserves only an initial stock prefix and never the labelled request: %s", async (message, expected) => {
    const parsed = await parse({ error: { code: "invalid_prompt", message } }, { status: 503 });
    expect(parsed).toMatchObject({ statusCode: 400, message: expected, noReplay: true, requestScoped: true });
  });
});

describe("upstream error reason in the client response and operator log", () => {
  let server;
  beforeAll(async () => {
    server = createServer(async (request, response) => {
      for await (const _chunk of request) { /* Drain request. */ }
      fixture.requests++;
      response.writeHead(fixture.reply.status, { "Content-Type": fixture.reply.type, "x-request-id": "fixture-upstream" });
      response.end(fixture.reply.body);
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    fixture.base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  beforeEach(() => { vi.clearAllMocks(); fixture.requests = 0; });

  async function send(type, body, status = 400) {
    fixture.reply = { type, body, status };
    const response = await handleChat(new Request("http://localhost/v1/chat/completions", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "groq/openai/gpt-oss-20b", messages: [{ role: "user", content: "private prompt" }] }),
    }));
    const text = await response.text();
    expect(response.status).toBe(status);
    expect(logger.errorLine).toHaveBeenCalledOnce();
    return { error: JSON.parse(text).error, text, logged: logger.errorLine.mock.calls[0][2], headers: response.headers };
  }

  it("applies a confirmed suspension once to the selected credential despite refusal wording", async () => {
    const { error, text, logged, headers } = await send("application/json", JSON.stringify({
      error: "account_suspended", message: "This content was flagged for possible cybersecurity risk.",
    }), 403);
    expect(fixture.requests).toBe(1);
    expect(headers.get("x-should-retry")).toBe("false");
    expect(error).toEqual({ code: "upstream_account_restricted", type: "permission_error",
      message: "The upstream account is restricted.", request_id: headers.get("x-request-id"), upstream_request_id: "fixture-upstream" });
    expect(text).not.toMatch(/account_suspended|providerAccessFailure|accessDecision|noReplay|flagged|cybersecurity/);
    expect(logged).not.toMatch(/flagged|cybersecurity/);
    expect(fixture.write).toHaveBeenCalledExactlyOnceWith("groq-offline",
      expect.objectContaining({ isActive: false, testStatus: "restricted", providerAccessFailure: "account_suspended", errorCode: 403 }),
      expect.objectContaining({ expected: expect.objectContaining({ importRevision: 7, connection: connection() }) }));
  });

  it("returns and logs a detail reason without a body diagnostic", async () => {
    const { error, logged } = await send("application/json", '{"detail":"Unsupported parameter: truncation"}');
    expect(error.message).toBe("Unsupported parameter: truncation");
    expect(logged).toContain("[400]: Unsupported parameter: truncation");
    expect(logged).not.toContain("JSON keys");
  });

  it("logs only the size, media type and key names of an unreadable body", async () => {
    const body = JSON.stringify({ status: "private value", trace: { nested_key: "private" }, "private@example.com": 1, "a prompt as a key": 2 });
    const { error, text, logged } = await send("application/json; charset=utf-8", body);
    expect(error.message).toBe("HTTP 400");
    expect(logged).toContain("[400]: HTTP 400");
    expect(logged).toContain(`${Buffer.byteLength(body)} bytes, content-type application/json, JSON keys: status, trace, [unprintable], [unprintable]`);
    expect(logged).not.toMatch(/private|nested_key|a prompt/);
    expect(text).not.toMatch(/bytes|content-type|JSON keys|trace/);
  });

  it("identifies a non-JSON body without quoting it", async () => {
    const { error, logged } = await send("text/html", "<html><body>private page</body></html>");
    expect(error.message).toBe("HTTP 400");
    expect(logged).toContain("38 bytes, content-type text/html, JSON keys: none");
    expect(logged).not.toContain("private page");
  });

  it("limits the number of logged key names", async () => {
    const { logged } = await send("application/json", JSON.stringify(Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`key${index}`, index]))));
    expect(logged).toContain("key11, +18 more");
    expect(logged).not.toContain("key12");
  });
});
