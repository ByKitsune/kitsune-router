import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gzipSync } from "node:zlib";
import { CursorExecutor } from "../../open-sse/executors/cursor.js";
import { getExecutor } from "../../open-sse/executors/index.js";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { CURSOR_CONNECT_LIMITS } from "../../open-sse/config/cursorConstants.js";
import { STREAM_FIRST_CHUNK_TIMEOUT_MS, STREAM_HEADERS_TIMEOUT_MS, STREAM_STALL_TIMEOUT_MS, UPSTREAM_JSON_TIMEOUT_MS } from "../../open-sse/config/runtimeConfig.js";
import { enqueueRequestUsage } from "@/lib/usageDb.js";
import { extractResponseError } from "../../open-sse/translator/concerns/responseError.js";
import { translateRequest, translateResponse } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(), appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}), saveRequestUsage: vi.fn(async () => {}),
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
}));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));

// Synthetic Connect envelopes, independent of the production wire reader.
function frame(payload, flags = 0) {
  const bytes = flags & 1 ? gzipSync(payload) : Buffer.from(payload);
  const header = Buffer.alloc(5);
  header[0] = flags;
  header.writeUInt32BE(bytes.length, 1);
  return Buffer.concat([header, bytes]);
}
const end = frame("{}", 2);
const text = frame([10, 6, 10, 4, 10, 2, 111, 107]);
const ended = frame([10, 2, 114, 0]);
const opaque = frame([10, 7, 34, 5, 0xff, 0xff, 0xff, 0xff, 0xff]);
const headers = { ":status": 200, "content-type": "application/connect+proto" };
const emptyBody = { messages: [{ role: "user", content: "test" }] };
const model = "composer-2.5";
const events = bytes => bytes.split("\n\n").filter(line => line.startsWith("data: ") && line !== "data: [DONE]").map(line => JSON.parse(line.slice(6)));
const tool = { type: "function", function: { name: "read" } };
// Small (sub-128-byte) synthetic McpArgs using only length-delimited fields.
const field = (number, bytes) => Buffer.concat([Buffer.from([number * 8 + 2, bytes.length]), Buffer.from(bytes)]);
const mcp = (...more) => frame(field(2, field(11, Buffer.concat([field(1, "read"), field(3, "id"), ...more]))));
const arg = value => field(2, Buffer.concat([field(1, "x"), field(2, value)]));

function fixture(reads, responseHeaders = headers) {
  const executor = new CursorExecutor();
  executor.buildUrl = () => "https://offline.invalid/run";
  executor.buildHeaders = () => ({});
  let index = 0;
  const session = {
    responseHeaders: Promise.resolve(responseHeaders),
    write: vi.fn(), end: vi.fn(), close: vi.fn(),
    read: vi.fn(async () => {
      const next = reads[index++];
      if (typeof next === "function") return next();
      return next ? { done: false, value: next } : { done: true };
    }),
  };
  executor.openAgentHttp2Stream = vi.fn(() => session);
  const invoke = (stream, options = {}) => executor.execute({ model, stream, body: emptyBody, ...options });
  return { invoke, session, executor };
}

beforeEach(() => {
  for (const key of ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]) vi.stubEnv(key, "");
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers(); });

function gateway(session, { stream = false, clientSignal } = {}) {
  const executor = getExecutor("cursor");
  vi.spyOn(executor, "openAgentHttp2Stream").mockReturnValue(session);
  vi.spyOn(executor, "buildHeaders").mockReturnValue({});
  return handleChatCore({
    body: { ...emptyBody, model, stream }, modelInfo: { provider: "cursor", model },
    credentials: {}, clientSignal, sourceFormatOverride: FORMATS.OPENAI, connectionId: "offline-session",
    log: { debug() {}, info() {}, warn() {}, error() {}, line() {}, errorLine() {} },
  });
}

describe("Cursor gateway failure propagation", () => {
  it("does not authorize account or combo replay of a completed empty turn", async () => {
    const { session } = fixture([ended, end]);
    const result = await gateway(session);
    expect(result.success).toBe(false);
    expect(result.response.status).toBe(502);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect((await result.response.json()).error.code).toBe("empty_response");
    expect(session.write).toHaveBeenCalledTimes(1);
  });

  it("keeps one measured receipt on a masked HTTP-200 Connect denial", async () => {
    enqueueRequestUsage.mockClear();
    const denial = JSON.stringify({ error: { code: "resource_exhausted", message: "Slow down. Bearer private-value",
      usage: { prompt_tokens: 11, completion_tokens: 0, private: "internal" } } });
    const { session } = fixture([Buffer.from(denial)], { ":status": 200, "content-type": "application/json", "retry-after": "14" });
    const result = await gateway(session);
    expect(result.response.status).toBe(429);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(result.response.headers.get("retry-after")).toBe("14");
    expect(await result.response.text()).not.toMatch(/private-value|internal/);
    expect(enqueueRequestUsage).toHaveBeenCalledOnce();
    expect(enqueueRequestUsage.mock.calls[0][0]).toMatchObject({ status: "error", tokens: {
      prompt_tokens: 11, completion_tokens: 0, total_tokens: 11,
    } });
    expect(session.write).toHaveBeenCalledOnce();
  });

  it("accounts for a terminal receipt on abort while waiting for HTTP/2 EOF", async () => {
    enqueueRequestUsage.mockClear();
    const started = Promise.withResolvers();
    const { session } = fixture([text, frame('{"usage":{"total_tokens":9}}', 2),
      () => { started.resolve(); return new Promise(() => {}); }]);
    const controller = new AbortController();
    const pending = gateway(session, { clientSignal: controller.signal });
    await started.promise;
    controller.abort(new Error("client disconnected"));
    const result = await pending;
    expect(result.response.status).toBe(499);
    expect(enqueueRequestUsage).toHaveBeenCalledOnce();
    expect(enqueueRequestUsage.mock.calls[0][0]).toMatchObject({
      status: "aborted", tokens: { total_tokens: 9, token_counts_partial: true },
    });
    expect(session.close).toHaveBeenCalledOnce();
  });

  it("emits a single error after partial text and no duplicate client terminal", async () => {
    const { session } = fixture([text, frame([18, 2, 18, 0])]);
    const { response } = await gateway(session, { stream: true });
    const raw = await response.text();
    const received = events(raw);
    expect(received.map(chunk => chunk.choices?.[0]?.delta?.content || "").join("")).toBe("ok");
    expect(received.filter(chunk => chunk.error).map(chunk => chunk.error.code)).toEqual(["unsupported_ide_tool"]);
    expect(raw.match(/data: \[DONE\]/g)?.length ?? 0).toBeLessThanOrEqual(1);
    expect(raw).not.toContain('"finish_reason":"stop"');
  });

  it("terminates a pending native body on client abort instead of attributing a provider failure", async () => {
    const started = Promise.withResolvers();
    const { session } = fixture([() => { started.resolve(); return new Promise(() => {}); }]);
    const controller = new AbortController();
    const pending = gateway(session, { clientSignal: controller.signal });
    await started.promise;
    controller.abort(new Error("client exited"));
    const { response } = await pending;
    expect(response.status).toBe(499);
    expect(session.write).toHaveBeenCalledTimes(1);
    expect(session.close).toHaveBeenCalledTimes(1);
  });
});

describe("Cursor AgentService output evidence", () => {
  it.each([false, true])("does not report an empty or opaque-only turn as a successful stop (stream=%s)", async stream => {
    for (const input of [[end], [opaque, ended, end], [frame([10, 5, 10, 3, 10, 1, 32]), end]]) {
      const { invoke, session } = fixture(input);
      const { response } = await invoke(stream);
      const body = await response.text();
      if (stream) {
        expect(events(body).at(-1).error).toMatchObject({ code: "empty_response", status: 502 });
        expect(body.match(/data: \[DONE\]/g)).toHaveLength(1);
        expect(body).not.toContain('"finish_reason":"stop"');
      } else {
        expect(response.status).toBe(502);
        expect(response.headers.get("x-should-retry")).toBe("false");
        expect(JSON.parse(body).error.code).toBe("empty_response");
      }
      expect(session.write).toHaveBeenCalledTimes(1);
      expect(session.close).toHaveBeenCalledTimes(1);
    }
  });

  it.each([false, true])("decodes split gzip, multibyte text and separate terminal bytes without exposing opaque data (stream=%s)", async stream => {
    const word = frame(Buffer.from([10, 7, 10, 5, 10, 3, 0xe9, 0x9b, 0xaa]), 1);
    const raw = Buffer.concat([opaque, word, text, ended, frame("{}", 3)]);
    const { invoke } = fixture(Array.from(raw, value => Uint8Array.of(value)), { ...headers, "connect-content-encoding": "gzip" });
    const { response } = await invoke(stream);
    expect(response.status).toBe(200);
    if (stream) {
      const output = events(await response.text());
      expect(output[0].choices[0].delta.role).toBe("assistant");
      expect(output.map(item => item.choices[0].delta.content).join("")).toBe("雪ok");
      expect(output.at(-1).choices[0].finish_reason).toBe("stop");
    } else {
      expect((await response.json()).choices[0].message).toEqual({ role: "assistant", content: "雪ok" });
    }
  });

  it.each([false, true])("prefers explicit terminal counters over estimates and ignores private diagnostics (stream=%s)", async stream => {
    const receipt = frame(JSON.stringify({ usage: { prompt_tokens: 6, completion_tokens: 0,
      prompt_tokens_details: { cached_tokens: 4, cached_tokens_details: { text_tokens: 4, extra: "private" } } },
      metadata: { total_tokens: ["9000"] } }), 2);
    const { response } = await fixture([text, receipt]).invoke(stream);
    const raw = await response.text();
    const result = stream ? events(raw).at(-1) : JSON.parse(raw);
    expect(result.usage).toMatchObject({ prompt_tokens: 6, completion_tokens: 0, total_tokens: 6,
      prompt_tokens_details: { cached_tokens: 4, cached_tokens_details: { text_tokens: 4 } } });
    expect(raw).not.toMatch(/estimated|private|9000/);
  });

  it.each([false, true])("does not hide a coalesced terminal refusal behind an unavailable editor operation (stream=%s)", async stream => {
    const editor = frame([18, 2, 18, 0]);
    const failure = frame('{"error":{"code":"permission_denied","usage":{"prompt_tokens":6}},"usage":{"completion_tokens":0}}', 2);
    const { invoke, session } = fixture([Buffer.concat([editor, text, mcp(), failure])]);
    const { response } = await invoke(stream, { body: { ...emptyBody, tools: [tool] } });
    const raw = await response.text();
    const problem = stream ? events(raw).at(-1) : JSON.parse(raw);
    expect(problem).toMatchObject({ error: { code: "permission_denied", status: 403 },
      usage: { prompt_tokens: 6, completion_tokens: 0, total_tokens: 6 } });
    expect(raw).not.toMatch(/unsupported_ide_tool|"tool_calls"|"content"|"finish_reason"/);
    expect(session.write).toHaveBeenCalledOnce();
    expect(session.read).toHaveBeenCalledOnce();
  });

  it("retains measured work on a late in-band failure instead of emitting a stop", async () => {
    const receipt = frame('{"error":{"code":"unavailable","usage":{"total_tokens":7},"details":[{"value":"secret"}]}}', 2);
    const { response } = await fixture([text, receipt]).invoke(true);
    const raw = await response.text();
    expect(events(raw).at(-1)).toMatchObject({ error: { status: 503 }, usage: { total_tokens: 7, token_counts_partial: true } });
    expect(raw).not.toMatch(/secret|"finish_reason":"stop"/);
    expect(response.headers.get("x-should-retry")).toBe("false");
  });

  it.each([200, 403])("does not trust a parseable incomplete HTTP %s JSON diagnostic", async status => {
    const bytes = Buffer.from('{"code":"permission_denied","message":"private","usage":{"total_tokens":99}}');
    const onUsageObserved = vi.fn();
    const { response } = await fixture([bytes], { ":status": status, "content-type": "application/json",
      "content-length": String(bytes.length + 1) }).invoke(true, { onUsageObserved });
    expect(response.status).toBe(status === 200 ? 502 : 403);
    expect(await response.text()).not.toMatch(/private|permission_denied|total_tokens/);
    expect(onUsageObserved).not.toHaveBeenCalled();
  });

  it("does not publish a complete-looking Connect prefix as a successful turn", async () => {
    const { response } = await fixture([text, end], { ...headers, "content-length": String(text.length + end.length + 1) }).invoke(false);
    expect(response.status).toBe(502);
    expect((await response.json()).error.code).toBe("protocol_error");
  });

  it("checks final admission immediately before dialing the selected Run", async () => {
    const { invoke, executor } = fixture([text, end]);
    await expect(invoke(true, { checkAdmission: async () => false })).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    expect(executor.openAgentHttp2Stream).not.toHaveBeenCalled();
  });

  it("does not expose unknown binary details from the Cursor response pivot", () => {
    const chat = { object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ok" } }] };
    expect(translateResponse(FORMATS.CURSOR, FORMATS.OPENAI, chat)).toEqual([chat]);
    expect(translateResponse(FORMATS.CURSOR, FORMATS.OPENAI, opaque)).toEqual([]);
    expect(translateResponse(FORMATS.CURSOR, FORMATS.OPENAI, { metadata: "unknown" })).toEqual([]);
  });

  it("does not synthesize a fallback model when the picker ID has literal hyphenated suffixes", async () => {
    const { invoke, session } = fixture([text, end]);
    const modelId = "custom-model-medium-fast";
    expect((await invoke(false, { model: modelId })).response.status).toBe(200);
    expect(Buffer.from(session.write.mock.calls[0][0]).includes(Buffer.from(modelId))).toBe(true);
    const restricted = fixture([]);
    const { response } = await restricted.invoke(false, { model: `${modelId}(high)` });
    expect((await response.json()).error).toMatchObject({ code: "unsupported_parameter", param: "model" });
    expect(restricted.executor.openAgentHttp2Stream).not.toHaveBeenCalled();
  });

  it.each([
    ["conflicting tool name", mcp(field(5, "write")), "unsupported_mcp_tool"],
    ["undeclared provider", mcp(field(4, "different")), "unsupported_mcp_tool"],
    ["empty explicit provider", mcp(field(4, "")), "unsupported_mcp_tool"],
    ["second execution variant", frame(field(2, Buffer.concat([field(2, ""), field(11, Buffer.concat([field(1, "read"), field(3, "id")]))]))), "protocol_error"],
    ["duplicate ID field", mcp(field(3, "other")), "protocol_error"],
    ["duplicate argument key", mcp(arg([8, 0]), arg([8, 0])), "protocol_error"],
    ["non-finite number", mcp(arg([17, 0, 0, 0, 0, 0, 0, 248, 127])), "protocol_error"],
    ["ambiguous oneof", mcp(arg([8, 0, 32, 1])), "protocol_error"],
    ["invalid value", mcp(arg([0x7a, 0])), "protocol_error"],
  ])("does not hand off a tool when its native request has a %s", async (_label, packet, code) => {
    const { invoke, session } = fixture([packet]);
    const { response } = await invoke(true, { body: { ...emptyBody, tools: [tool] } });
    const output = events(await response.text());
    expect(output).toEqual([{ error: expect.objectContaining({ code }) }]);
    expect(session.write).toHaveBeenCalledTimes(1);
  });

  it("binds exactly the validated MCP declarations across asynchronous preparation", async () => {
    const { invoke, session } = fixture([mcp()]);
    const tools = [{ type: "function", function: { name: "read", description: "declared tool" } }];
    const pending = invoke(false, { body: { ...emptyBody, tools } });
    tools[0].function.name = "unapproved_change";
    const { response } = await pending;
    expect((await response.json()).choices[0].message.tool_calls).toEqual([
      { id: "id", type: "function", function: { name: "read", arguments: "{}" } },
    ]);
    expect(Buffer.from(session.write.mock.calls[0][0]).toString()).not.toContain("unapproved_change");
  });

  it("does not see declarations added by the caller after the Run went on the wire", async () => {
    const gate = Promise.withResolvers();
    const { invoke, session } = fixture([mcp()], gate.promise);
    const dispatched = Promise.withResolvers();
    session.write.mockImplementationOnce(() => dispatched.resolve());
    const tools = [];
    const pending = invoke(false, { body: { ...emptyBody, tools } });
    await dispatched.promise;
    tools.push(tool);
    gate.resolve(headers);
    const { response } = await pending;
    expect((await response.json()).error.code).toBe("unsupported_mcp_tool");
  });

  it("does not charge a slow downstream reader against the native idle deadline", async () => {
    vi.useFakeTimers();
    const { invoke, session } = fixture([text, text, end]);
    const { response } = await invoke(true);
    await vi.advanceTimersByTimeAsync(STREAM_STALL_TIMEOUT_MS + 1);
    expect(session.close).not.toHaveBeenCalled();
    const output = events(await response.text());
    expect(output.map(chunk => chunk.choices[0].delta.content).join("")).toBe("okok");
    expect(output.at(-1).choices[0].finish_reason).toBe("stop");
  });

  it("delivers the first text without reading unbounded subsequent packets", async () => {
    const { invoke, session } = fixture([text, text, text, text, end]);
    const { response } = await invoke(true);
    const reader = response.body.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('"content":"ok"');
    await new Promise(resolve => setImmediate(resolve));
    expect(session.read.mock.calls.length).toBeLessThanOrEqual(2);
    await reader.cancel();
    expect(session.close).toHaveBeenCalledTimes(1);
  });

  it("preserves status, code and redacted diagnostics on a real Connect failure after text", async () => {
    const failure = frame(JSON.stringify({ error: { code: "failed_precondition", message: "Your version of Cursor is no longer supported. Bearer synthetic-token", details: [{ debug: { request: "private-debug" } }] } }), 2);
    for (const stream of [true, false]) {
      const { invoke } = fixture([text, ended, failure]);
      const { response } = await invoke(stream);
      const raw = await response.text();
      expect(raw).not.toMatch(/synthetic-token|private-debug|"finish_reason":"stop"/);
      const problem = stream ? events(raw).at(-1) : JSON.parse(raw);
      expect(extractResponseError(problem, "cursor")).toMatchObject({
        status: 400, error: { code: "failed_precondition", message: expect.stringContaining("no longer supported") },
      });
      if (!stream) {
        expect(response.status).toBe(400);
        expect(response.headers.get("x-should-retry")).toBe("false");
      }
    }
  });

  it("forwards a validated Connect retry delay, not arbitrary metadata", async () => {
    const terminal = frame(JSON.stringify({ error: { code: "resource_exhausted" }, metadata: { "Retry-After": ["21"], "Set-Cookie": ["untrusted"] } }), 2);
    const { response } = await fixture([terminal]).invoke(false);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("21");
    expect(response.headers.has("set-cookie")).toBe(false);
    expect((await response.json()).error.code).toBe("resource_exhausted");
  });

  it("bounds a non-200 response and never exposes raw payloads, while retaining the HTTP status", async () => {
    const { invoke, session } = fixture([Buffer.alloc(CURSOR_CONNECT_LIMITS.terminalBytes + 1, 0x41), Buffer.from("sensitive")], {
      ":status": 403, "content-type": "application/json", "retry-after": "malformed",
    });
    const { response } = await invoke(true);
    expect(response.status).toBe(403);
    expect(response.headers.has("retry-after")).toBe(false);
    expect(await response.text()).not.toMatch(/AAAA|sensitive/);
    expect(session.read).toHaveBeenCalledTimes(1);
    expect(session.close).toHaveBeenCalledTimes(1);
  });

  it("decodes a split, bounded HTTP JSON error without exposing headers or retrying it", async () => {
    const data = Buffer.from('{"code":"unauthenticated","message":"Expired: 雪","headers":{"x":"private"}}');
    const { invoke, session } = fixture([data.subarray(0, data.indexOf(0xe9) + 1), data.subarray(data.indexOf(0xe9) + 1)], {
      ":status": 401, "content-type": "application/json; charset=utf-8",
    });
    const { response } = await invoke(false);
    expect(response.status).toBe(401);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.json()).toEqual({ error: { status: 401, type: "api_error", code: "unauthenticated", message: "Expired: 雪" } });
    expect(session.write).toHaveBeenCalledTimes(1);
  });
});

describe("Cursor native framing rejects incomplete or ambiguous output", () => {
  it.each([
    ["unsigned oversized length", [Buffer.from([0, 255, 255, 255, 255])]],
    ["reserved flags", [frame([], 0x80), end]],
    ["truncated field", [frame([10, 5, 10, 1]), end]],
    ["unchecked length wrap", [frame([10, 255, 255, 255, 255, 15]), end]],
    ["invalid text UTF-8", [frame([10, 5, 10, 3, 10, 1, 0xff]), end]],
    ["corrupt gzip", [Buffer.from([1, 0, 0, 0, 1, 0]), end]],
    ["gzip without negotiation", [frame("{}", 3)], false],
    ["compressed terminal too large", [frame(`{"metadata":{"a":["${"a".repeat(CURSOR_CONNECT_LIMITS.terminalBytes)}"]}}`, 3)]],
    ["trailing data in next read", [end, text]],
    ["partial tail", [Buffer.concat([end, text.subarray(0, 2)])]],
    ["malformed terminal", [frame('{"error":null}', 2)]],
  ])("rejects %s after partial content", async (_label, frames, negotiated = true) => {
    const { invoke } = fixture([text, ...frames], negotiated ? { ...headers, "connect-content-encoding": "gzip" } : headers);
    const { response } = await invoke(false);
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error.code).toBe("protocol_error");
  });

  it.each([
    [{ reasoning_effort: "high" }, "reasoning_effort"],
    [{ enable_thinking: false }, "enable_thinking"],
    [{ thinking_budget: 0 }, "thinking_budget"],
    [{ budget_tokens: 4096 }, "budget_tokens"],
    [{ response_format: { type: "json_object" } }, "response_format"],
    [{ tools: [tool], parallel_tool_calls: false }, "parallel_tool_calls"],
    [{ tools: [{ type: "web_search" }] }, "tools.0.type"],
    [{ tools: [{ function: { name: "read", strict: true } }] }, "tools.0.function.strict"],
  ])("rejects unmapped generation or tool controls at translation and dispatch: %j", async (options, param) => {
    const body = { ...emptyBody, ...options };
    const { executor, invoke } = fixture([]);
    expect(() => translateRequest(FORMATS.OPENAI, FORMATS.CURSOR, model, body, true, null, "cursor"))
      .toThrow(expect.objectContaining({ code: "unsupported_parameter", param }));
    const { response } = await invoke(true, { body });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatchObject({ code: "unsupported_parameter", param });
    expect(executor.openAgentHttp2Stream).not.toHaveBeenCalled();
  });

  it.each([
    ["declaration count", () => Array.from({ length: CURSOR_CONNECT_LIMITS.toolCalls + 1 }, (_, i) => ({ name: `read_${i}` }))],
    ["UTF-8 bytes", () => [{ name: "read", description: "雪".repeat(Math.ceil(CURSOR_CONNECT_LIMITS.toolBytes / 3)) }]],
    ["schema nodes", () => [{ name: "read", parameters: { enum: Array(CURSOR_CONNECT_LIMITS.valueNodes).fill("v") } }]],
    ["invalid schema number", () => [{ name: "read", parameters: { maximum: Infinity } }]],
    ["malformed schema string", () => [{ name: "read", parameters: { title: "\ud800" } }]],
  ])("rejects excessive or unrepresentable MCP %s before native dispatch", async (_, tools) => {
    const { invoke, executor } = fixture([]);
    const { response } = await invoke(false, { body: { ...emptyBody, tools: tools() } });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatchObject({ code: "unsupported_parameter", param: "tools" });
    expect(executor.openAgentHttp2Stream).not.toHaveBeenCalled();
  });

  it.each([
    ["duplicate ID", { role: "assistant", tool_calls: ["a", "a"].map(id => ({ id, function: { name: "read", arguments: "{}" } })) }],
    ["invalid arguments", { role: "assistant", tool_calls: [{ id: "a", function: { name: "read", arguments: "{broken" } }] }],
    ["mismatched result", { role: "tool", name: "write", tool_call_id: "a", content: "result" }],
  ])("refuses ambiguous or malformed tool history: %s", async (_, message) => {
    const { invoke, executor } = fixture([]);
    const body = { messages: [...emptyBody.messages, { role: "assistant", tool_calls: [{ id: "a", function: { name: "read" } }] }, message] };
    const { response } = await invoke(false, { body });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatchObject({ code: "unsupported_parameter", param: "messages" });
    expect(executor.openAgentHttp2Stream).not.toHaveBeenCalled();
  });

  it("does not mistake a connection failure after a delta for a replayable empty turn", async () => {
    const { invoke } = fixture([text, () => { throw Object.assign(new Error("sensitive diagnostic"), { status: 418 }); }]);
    const { response } = await invoke(false);
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error).toMatchObject({ code: "connection_error", message: expect.not.stringContaining("sensitive") });
  });

  it("refuses ambiguous delivery after an unacknowledged initial write", async () => {
    vi.useFakeTimers();
    const { invoke, session } = fixture([], new Promise(() => {}));
    const outcome = expect(invoke(false)).rejects.toMatchObject({ code: "UPSTREAM_DELIVERY_UNCONFIRMED" });
    await vi.advanceTimersByTimeAsync(STREAM_HEADERS_TIMEOUT_MS + 1);
    await outcome;
    expect(session.write).toHaveBeenCalledTimes(1);
    expect(session.close).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("bounds silent HTTP-200 turns despite earlier non-output updates (stream=%s)", async stream => {
    vi.useFakeTimers();
    const { invoke, session } = fixture([opaque, () => new Promise(() => {})]);
    const reading = invoke(stream).then(({ response }) => response.text());
    await vi.advanceTimersByTimeAsync((stream ? STREAM_FIRST_CHUNK_TIMEOUT_MS : UPSTREAM_JSON_TIMEOUT_MS) + 1);
    const body = await reading;
    expect((stream ? events(body)[0] : JSON.parse(body)).error).toMatchObject({ status: 504, code: "deadline_exceeded" });
    expect(session.close).toHaveBeenCalledTimes(1);
    expect(session.write).toHaveBeenCalledTimes(1);
  });
});
