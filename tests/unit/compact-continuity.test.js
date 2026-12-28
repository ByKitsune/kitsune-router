import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Exercise the public routes, combo planner, native serializers, bounded
// decoders and accounting. No live accounts, network or persistence.
const fixture = vi.hoisted(() => ({
  settings: {}, combo: null, node: {}, caps: undefined,
  account: vi.fn(), health: vi.fn(), clear: vi.fn(), fetch: vi.fn(),
  usage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
  unexpected: vi.fn(() => { throw new Error("Unexpected external I/O"); }),
}));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => fixture.settings, isApiKeyRequired: () => false,
  getComboByName: async name => name === "rotation" ? fixture.combo : null,
  getProviderNodes: async () => [{ id: "openai-compatible-chat-fixture", type: "openai-compatible", prefix: "node" }],
  getModelAliases: async () => ({}),
}));
vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: fixture.account, markAccountUnavailable: fixture.health,
  clearAccountError: fixture.clear, extractApiKey: () => null, isValidApiKey: async () => false,
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_provider, credentials) => credentials, updateProviderCredentials: fixture.unexpected,
}));
vi.mock("open-sse/services/projectId.js", () => ({ verifyGoogleAccess: fixture.unexpected, blockGoogleAccess: fixture.unexpected, clearGoogleModelBackoff: fixture.unexpected }));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledByProvider: async () => [] }));
vi.mock("@/lib/db/driver.js", () => ({ getAdapter: fixture.unexpected, getAdapterSync: fixture.unexpected }));
vi.mock("open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => fixture.caps }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  saveRequestUsage: fixture.unexpected, enqueueRequestUsage: fixture.usage,
}));
vi.mock("@/lib/pxpipe/loader.js", () => ({ getTransform: async () => null }));
vi.mock("@/lib/pxpipe/events.js", () => ({ appendPxpipeEvent() {} }));
vi.mock("@/sse/utils/logger.js", () => ({
  debug() {}, info() {}, warn() {}, error() {}, line() {}, errorLine() {}, codexDispatch() {},
  tagForSession: () => "", fmtThink: () => "auto", maskKey: () => "fixture",
}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fixture.fetch }));
vi.mock("open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));

import { POST as compact } from "@/app/api/v1/responses/compact/route.js";
import { POST as responses } from "@/app/api/v1/responses/route.js";
import { resetRateLimiter } from "@/lib/rateLimit/v1Limiter.js";

const model = "cx/gpt-6.1-sol";
const user = { type: "message", role: "user", content: [{ type: "input_text", text: "Remember the earlier task" }] };
const history = { type: "compaction", id: "cmp_old", encrypted_content: "opaque-old+/==" };
const replacement = { ...history, id: "cmp_new", encrypted_content: "opaque-new+/==" };
const trigger = { type: "compaction_trigger" };
const search = { type: "web_search_call", id: "ws_history", status: "completed", action: { type: "search", queries: ["earlier query"] } };
const usage = { input_tokens: 83, input_tokens_details: { cached_tokens: 54 }, output_tokens: 7, total_tokens: 90 };
const transcript = { object: "response.compaction", id: "cmp_transcript", created_at: 100, usage, output: [user, replacement] };
const turn = { id: "resp_turn", object: "response", status: "completed", output: [replacement], usage };
const payload = (index = 0) => JSON.parse(fixture.fetch.mock.calls[index][1].body);
const url = (index = 0) => fixture.fetch.mock.calls[index][0];
const sse = (...frames) => new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n",
  { headers: { "content-type": "text/event-stream" } });
function send(fields, route = compact, signal) {
  return route(new Request(`http://localhost/v1/responses${route === compact ? "/compact" : ""}`, {
    method: "POST", signal, headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, input: [user], ...fields }),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  resetRateLimiter();
  fixture.settings = {};
  fixture.node = { baseUrl: "https://node.invalid/gateway/v1/responses/", apiType: "chat", forceStream: true };
  fixture.combo = { models: [model, "openai/gpt-6.1-sol"] };
  fixture.caps = undefined;
  fixture.account.mockImplementation(async provider => ({ connectionId: "fixture-account",
    ...(provider === "codex" ? { accessToken: "fixture-access", refreshToken: "fixture-refresh" } : { apiKey: "fixture-key" }),
    providerSpecificData: provider.startsWith("openai-compatible-") ? fixture.node : {},
  }));
  fixture.health.mockResolvedValue({ shouldFallback: false });
  fixture.fetch.mockReset().mockImplementation(async () => Response.json(transcript));
  vi.stubGlobal("fetch", fixture.unexpected);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  expect(fixture.unexpected).not.toHaveBeenCalled();
  expect(fixture.health).not.toHaveBeenCalled();
});

describe("dedicated Responses compaction", () => {
  it("keeps encrypted and hosted history in place without enabling new tools or synthesizing generation defaults", async () => {
    const reasoning = { type: "reasoning", summary: [{ type: "summary_text", text: "preserved" }], encrypted_content: "opaque-reasoning" };
    const input = [user, history, { ...reasoning, content: [{ type: "reasoning_text", text: "display only" }] }, search];
    const response = await send({ input, instructions: "Do not lose the context.", stream: false, tools: [], prompt_cache_key: "session" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(transcript);
    expect(url()).toBe("https://chatgpt.com/backend-api/codex/responses/compact");
    expect(payload()).toEqual({ model: "gpt-6.1-sol", input: [user, history, reasoning, search],
      instructions: "Do not lose the context.", tools: [{ type: "web_search" }], tool_choice: "none", prompt_cache_key: "session" });
    expect(fixture.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "ok", endpoint: "/v1/responses/compact",
      tokens: expect.objectContaining({ prompt_tokens: 83, completion_tokens: 7, cached_tokens: 54 }) }));
  });

  it.each([
    ["openai/gpt-6.2-sol", "https://api.openai.com/v1/responses/compact"],
    ["xai/grok-4.5", "https://api.x.ai/v1/responses/compact"],
    ["node/custom", "https://node.invalid/gateway/v1/responses/compact"],
  ])("selects only %s's configured Responses compact endpoint and preserves its JSON envelope", async (route, endpoint) => {
    fixture.caps = { upstreamApi: "match" };
    const request = { model: route, input: [history, user], instructions: "Summarize.", stream: false };
    const response = await send(request);
    expect(await response.json()).toEqual(transcript);
    expect(url()).toBe(endpoint);
    expect(payload()).toEqual({ model: route.split("/")[1], input: request.input, instructions: request.instructions });
    expect(fixture.node.apiType).toBe("chat");
    expect(fixture.fetch).toHaveBeenCalledOnce();
  });

  it("keeps an explicitly empty instruction and sends the real string input instead of a made-up summary prompt", async () => {
    const response = await send({ input: "hello", instructions: "" });
    expect(await response.json()).toEqual(transcript);
    expect(payload()).toMatchObject({ instructions: "", input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] }] });
  });

  it("permits a saved Responses reference only on the native public endpoint", async () => {
    const response = await send({ model: "openai/gpt-6.1-sol", input: undefined, previous_response_id: "resp_saved" });
    expect(response.status).toBe(200);
    expect(payload()).toEqual({ model: "gpt-6.1-sol", previous_response_id: "resp_saved" });
  });

  it.each([
    [{ stream: true }, "stream"], [{ input: [] }, "input"], [{ input: " " }, "input"],
    [{ response_format: { type: "json_schema" } }, "response_format"], [{ background: true }, "background"],
    [{ input: [{ type: "item_reference", id: "msg_saved" }] }, "input.0"],
    [{ input: [user, trigger] }, "input.1.type"], [{ input: [user, { type: "reasoning", content: [{ type: "reasoning_text", text: "private" }] }] }, "input.1.content"],
    [{ max_output_tokens: 37 }, "max_output_tokens"], [{ store: true }, "store"],
    [{ model: "openai/gpt-6.2-sol", temperature: 0 }, "temperature"],
    [{ model: "openai/gpt-6.2-sol", include: ["message.output_text.logprobs"] }, "include"],
    [{ model: "grok-cli/grok-4.5" }, "model"], [{ model: "openai/gpt-5-search-api" }, "model"],
    [{ model: "node/custom", providerSpecificData: { apiType: "responses" } }, "model"],
    [{ tools: [{ type: "namespace", name: "tools", tools: [{ type: "function", name: "fn", defer_loading: true }] }] }, "tools.0.tools.0.defer_loading"],
  ])("rejects unrepresentable compact requests before sending (%j)", async (fields, param) => {
    const response = await send(fields);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatchObject({ code: "unsupported_parameter", param });
    expect(fixture.fetch).not.toHaveBeenCalled();
    expect(fixture.usage).not.toHaveBeenCalled();
  });

  it("rejects compact streaming before touching credentials", async () => {
    const response = await send({ stream_options: { include_usage: true } });
    expect(response.status).toBe(400);
    expect((await response.json()).error.param).toBe("stream_options");
    expect(fixture.account).not.toHaveBeenCalled();
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  it("keeps explicit deferred declarations and selection, without manufacturing a hosted capability", async () => {
    const tools = [{ type: "tool_search" }, { type: "function", name: "fn", parameters: { type: "object", properties: {} }, defer_loading: true }];
    const controls = { tools, tool_choice: "none", parallel_tool_calls: false, reasoning: { effort: "low" } };
    expect((await send(controls)).status).toBe(200);
    expect(payload()).toMatchObject(controls);
  });

  it.each([400, 401, 404, 422, 500, 501, 502, 503, 504])("does not rotate, refresh or penalize accounts after compact HTTP %i", async status => {
    fixture.fetch.mockResolvedValueOnce(Response.json({ error: { code: "compact_error", message: "Compact temporarily unavailable. Bearer private-value", debug: "not-public" }, usage }, { status }));
    const response = await send({ model: "rotation" });
    expect(response.status).toBe(status);
    expect(response.headers.get("x-should-retry")).toBe("false");
    const { error } = await response.json();
    expect(error).toMatchObject({ request_id: response.headers.get("x-request-id"), code: "compact_error", message: expect.stringContaining("Compact temporarily unavailable") });
    expect(JSON.stringify(error)).not.toMatch(/private-value|not-public|fixture-account/);
    expect(fixture.account).toHaveBeenCalledOnce();
    expect(fixture.fetch).toHaveBeenCalledOnce();
    expect(fixture.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining({ prompt_tokens: 83, completion_tokens: 7 }) }));
  });

  it.each([404, 500, 503])("keeps an operation-only HTTP %i terminal even without a metering or veto field", async status => {
    fixture.fetch.mockResolvedValueOnce(Response.json({ error: { message: "Compact endpoint unavailable", code: "compact_unavailable" } }, { status }));
    const response = await send({ model: "rotation" });
    expect(response.status).toBe(status);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error).toMatchObject({ code: "compact_unavailable", message: "Compact endpoint unavailable" });
    expect(fixture.account).toHaveBeenCalledOnce();
    expect(fixture.fetch).toHaveBeenCalledOnce();
    expect(fixture.usage).not.toHaveBeenCalled();
  });

  it("keeps a non-metered failure bounded and terminal while the next ordinary request still uses the same account", async () => {
    fixture.fetch.mockResolvedValueOnce(Response.json({ error: { message: "private".repeat(1500) } }, { status: 502 }))
      .mockResolvedValueOnce(Response.json({ ...turn, output: [] }));
    const failed = await send({ model: "rotation" });
    expect(failed.status).toBe(502);
    expect(failed.headers.get("x-should-retry")).toBe("false");
    expect(await failed.text()).not.toContain("private");
    expect(fixture.fetch).toHaveBeenCalledOnce();
    expect((await send({}, responses)).status).toBe(200);
    expect(url(1)).toBe("https://chatgpt.com/backend-api/codex/responses");
  });

  it("does not replay or expose the transport exception on unconfirmed delivery", async () => {
    fixture.fetch.mockRejectedValueOnce(new Error("private request fragments"));
    const response = await send({ model: "rotation" });
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    const failure = await response.json();
    expect(failure.error.code).toBe("upstream_delivery_unconfirmed");
    expect(JSON.stringify(failure)).not.toContain("private request");
    expect(fixture.fetch).toHaveBeenCalledOnce();
  });

  it("surfaces the actual header timeout rather than a generic account failure", async () => {
    vi.useFakeTimers();
    let started;
    const waiting = new Promise(resolve => { started = resolve; });
    fixture.fetch.mockImplementationOnce((_url, { signal, upstreamHeadersTimeoutMs }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      started(upstreamHeadersTimeoutMs);
    }));
    const pending = send({ model: "rotation" });
    await vi.advanceTimersByTimeAsync(await waiting);
    const response = await pending;
    expect(response.status).toBe(504);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error.code).toBe("upstream_headers_timeout");
    expect(fixture.fetch).toHaveBeenCalledOnce();
  });

  it("rejects an incomplete transfer even when the prefix is a valid compact transcript", async () => {
    fixture.fetch.mockResolvedValueOnce(Response.json(transcript, { headers: { "content-length": "9999" } }));
    const response = await send({ model: "rotation" });
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error.code).toBe("invalid_upstream_response");
    expect(fixture.fetch).toHaveBeenCalledOnce();
  });

  it("cancels an in-flight JSON body with the caller, without trying the next account", async () => {
    const caller = new AbortController();
    const cancel = vi.fn();
    fixture.fetch.mockResolvedValueOnce(new Response(new ReadableStream({
      pull() { caller.abort(new Error("left during compact response")); }, cancel,
    }, { highWaterMark: 0 }), { headers: { "content-type": "application/json" } }));
    expect((await send({}, compact, caller.signal)).status).toBe(499);
    expect(cancel).toHaveBeenCalledOnce();
    expect(fixture.fetch).toHaveBeenCalledOnce();
  });
});

describe("explicit Responses V2 compaction and replay", () => {
  it.each([
    [{ _compact: true }, "_compact"], [{ input: [trigger, user] }, "input.0.type"],
    [{ input: [trigger] }, "input"], [{ input: [user, { type: "item_reference", id: "msg_saved" }, trigger] }, "input.1"],
    [{ input: [{ ...history, status: "incomplete" }, user] }, "input.0.status"],
    [{ input: [{ ...history, encrypted_content: "" }, user] }, "input.0.encrypted_content"],
    [{ input: [{ type: "context_compaction" }, user] }, "input.0.type"],
    [{ context_management: [{ type: "compaction", compact_threshold: 10000 }] }, "context_management"],
    [{ truncation: "auto" }, "truncation"],
    [{ model: "claude/claude-sonnet-4-6", input: [history, user] }, "input.0.type"],
    [{ model: "ag/gemini-3.8-flash-high", input: [user, { type: "reasoning", summary: [] }, trigger] }, "input.2.type"],
    [{ model: "devin-cli/swe-2", input: [user, trigger] }, "input.1.type"],
    [{ model: "node/custom", input: [user, trigger] }, "input.1.type"],
    [{ model: "grok-cli/grok-4.5", input: [user, trigger] }, "input.1.type"],
    [{ model: "rotation", input: [user, trigger] }, "input.1.type"],
  ])("rejects unrepresentable routing or stale state without silently dropping it (%j)", async (fields, param) => {
    fixture.settings = { comboStrategy: "fusion" };
    const response = await send(fields, responses);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatchObject({ code: "unsupported_parameter", param });
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  it.each([true, false])("keeps the final trigger and the one encrypted item in the native completion, stream=%s", async stream => {
    const input = [history, user, search, trigger];
    fixture.fetch.mockResolvedValueOnce(sse(
      { type: "response.output_item.done", output_index: 0, item: replacement },
      { type: "response.completed", response: { ...turn, output: [], usage: { input_tokens: 83 } } },
      { type: "response.usage", response_id: turn.id, usage: { output_tokens: 7, total_tokens: 90 } },
    ));
    const response = await send({ input, stream }, responses);
    expect(url()).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(payload()).toMatchObject({ input, tools: [{ type: "web_search" }], tool_choice: "none" });
    expect(response.status).toBe(200);
    if (stream) {
      const wire = await response.text();
      expect(wire).toContain('"type":"response.completed"');
      expect(wire).toContain(JSON.stringify(replacement));
      expect(wire).not.toContain("response.failed");
    } else expect((await response.json()).output).toEqual([replacement]);
    expect(fixture.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "ok", tokens: expect.objectContaining({ prompt_tokens: 83, completion_tokens: 7 }) }));
  });

  it.each([true, false])("turns a message-only upstream completion into a metered failure, stream=%s", async stream => {
    fixture.fetch.mockResolvedValueOnce(sse({ type: "response.metadata", sequence_number: 7, private: "not for client" },
      { type: "response.completed", sequence_number: 8, response: { ...turn, output: [user], usage: { input_tokens: 83 } } },
      { type: "response.usage", response_id: turn.id, usage: { output_tokens: 7, total_tokens: 90 } }));
    const response = await send({ model: "rotation", input: [user, trigger], stream }, responses);
    const wire = await response.text();
    if (stream) {
      expect(wire).toContain("response.failed");
      expect(wire).toContain('"sequence_number":7');
      expect(wire).not.toContain("not for client");
    } else expect(response.status).toBe(502);
    expect(wire).toContain("invalid_compaction_response");
    expect(wire).not.toMatch(/response\.completed|Remember the earlier task/);
    expect(fixture.fetch).toHaveBeenCalledOnce();
    expect(fixture.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining({ prompt_tokens: 83, completion_tokens: 7 }) }));
  });

  it.each([
    ["empty transcript", compact, { ...transcript, output: [] }], ["generation", compact, turn],
    ["incomplete transcript", compact, { ...transcript, status: "incomplete" }],
    ["duplicate items", responses, { ...turn, output: [history, replacement] }],
    ["empty ciphertext", responses, { ...turn, output: [{ ...history, encrypted_content: " " }] }],
  ])("refuses %s without replay or fabricated summaries", async (_name, route, result) => {
    fixture.fetch.mockResolvedValueOnce(Response.json(result));
    const response = await send({ input: route === compact ? [user] : [user, trigger] }, route);
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error.code).toBe("invalid_compaction_response");
    expect(fixture.fetch).toHaveBeenCalledOnce();
    expect(fixture.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error" }));
  });

  it("leaves a normal turn with prior compact state and conditional context management alone", async () => {
    const fields = { model: "openai/gpt-6.1-sol", input: [history, user], context_management: [{ type: "compaction", compact_threshold: 10000 }] };
    fixture.fetch.mockResolvedValueOnce(Response.json({ ...turn, output: [] }));
    const response = await send(fields, responses);
    expect(response.status).toBe(200);
    expect(payload()).toMatchObject({ input: fields.input, context_management: fields.context_management });
    expect(url()).toBe("https://api.openai.com/v1/responses");
  });

  it("retains hosted history on a tool-free local summary and never overrides active tool policy", async () => {
    const reasoning = { type: "reasoning", summary: [], encrypted_content: "original-reasoning" };
    const input = [user, search, { ...user, content: "Summarize progress." }];
    fixture.fetch.mockImplementation(async () => Response.json({ ...turn, output: [] }));
    await send({ input: [{ ...reasoning, content: [{ type: "reasoning_text", text: "display" }] }, ...input], tools: [] }, responses);
    expect(payload().input).toEqual([reasoning, ...input]);
    expect(payload()).toMatchObject({ tools: [{ type: "web_search" }], tool_choice: "none" });
    const tools = [{ type: "function", name: "web_search", parameters: { type: "object", properties: {} } }];
    await send({ input, tools, tool_choice: "required" }, responses);
    expect(payload(1)).toMatchObject({ input, tools, tool_choice: "required" });
    const ordinary = [user, { type: "function_call_output", call_id: "call_json", output: { examples: [trigger, history, search] } }];
    await send({ input: ordinary, tools: [] }, responses);
    expect(payload(2)).toMatchObject({ input: ordinary, tools: [] });
    expect(payload(2)).not.toHaveProperty("tool_choice");
    const hosted = { type: "web_search", search_context_size: "low" };
    await send({ input, tools: [hosted], tool_choice: "auto" }, responses);
    expect(payload(3)).toMatchObject({ input, tools: [hosted], tool_choice: "auto" });
  });
});
