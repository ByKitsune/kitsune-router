import { crc32 } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const http = vi.hoisted(() => vi.fn());
const usage = vi.hoisted(() => vi.fn(async () => ({ accepted: true })));
vi.mock("../../open-sse/utils/proxyFetch.js", async original => ({ ...await original(), proxyAwareFetch: http }));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  saveRequestUsage: usage, enqueueRequestUsage: usage,
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));

import { KiroExecutor } from "../../open-sse/executors/kiro.js";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { resolveKiroModels, clearKiroModelCache } from "../../open-sse/services/kiroModels.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { kiroToOpenAIResponse } from "../../open-sse/translator/response/kiro-to-openai.js";
import { clearKiroSessionReplayStore } from "../../open-sse/utils/kiroSessionReplay.js";
import { clearSessionStore } from "../../open-sse/utils/sessionManager.js";

const chat = FORMATS.OPENAI;
const claude = FORMATS.CLAUDE;
const user = content => ({ role: "user", content });
const base = { messages: [user("Explain briefly.")], max_tokens: 123 };
const credentials = (providerSpecificData = {}) => ({ accessToken: "offline-kiro", connectionId: "offline", providerSpecificData });
const reply = { assistantResponseEvent: { content: "Answer" } };
const stop = { messageStopEvent: { stopReason: "end_turn" } };
const declaration = name => ({ type: "function", function: { name, parameters: { type: "object" } } });

// CRC-valid frames; TCP chunk boundaries intentionally do not coincide with
// the binary header, a Unicode codepoint, an event, or a thinking delimiter.
function frame(event) {
  const [[type, payload]] = Object.entries(event);
  const header = Buffer.concat([Buffer.from("\x0b:event-type\x07\x00"), Buffer.from([type.length]), Buffer.from(type)]);
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
  const bytes = Buffer.concat([Buffer.alloc(12), header, data, Buffer.alloc(4)]);
  bytes.writeUInt32BE(bytes.length);
  bytes.writeUInt32BE(header.length, 4);
  bytes.writeUInt32BE(crc32(bytes.subarray(0, 8)), 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(0, -4)), bytes.length - 4);
  return bytes;
}

function upstream(events, width = 67) {
  const bytes = Buffer.concat(events.map(frame));
  return new Response(new ReadableStream({ start(controller) {
    for (let i = 0; i < bytes.length; i += width) controller.enqueue(bytes.subarray(i, i + width));
    controller.close();
  } }), { headers: { "content-type": "application/vnd.amazon.eventstream" } });
}

async function dispatch(body, { model = "auto", source = chat, events = [reply, stop], headers = {}, auth, width } = {}) {
  const original = structuredClone(body);
  const before = http.mock.calls.length;
  http.mockResolvedValueOnce(upstream(events, width));
  const result = await handleChatCore({
    body, modelInfo: { provider: "kiro", model }, sourceFormatOverride: source,
    connectionId: "offline", credentials: credentials(auth),
    clientRawRequest: { body: { ...body, model: `kr/${model}` }, headers, endpoint: source === claude ? "/v1/messages" : "/v1/chat/completions" },
    log: { debug() {}, warn() {}, info() {} },
  });
  const text = await result.response.text();
  expect(result.response.status, text).toBe(200);
  expect(body).toEqual(original);
  expect(http).toHaveBeenCalledTimes(before + 1);
  const wire = JSON.parse(http.mock.calls[before][1].body);
  const sse = result.response.headers.get("content-type")?.includes("text/event-stream");
  return { wire, text, response: sse ? undefined : JSON.parse(text), state: wire.conversationState };
}

async function execute(options = {}) {
  return (await new KiroExecutor().execute({
    model: "auto", stream: true, credentials: credentials(),
    body: { conversationState: { currentMessage: { userInputMessage: { content: "fixture", modelId: "auto" } } } }, ...options,
  })).response;
}

beforeEach(() => {
  usage.mockClear();
  http.mockReset().mockImplementation(async () => Response.json({ message: "unexpected repeated POST" }, { status: 400 }));
});
afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers();
  clearKiroModelCache(); clearKiroSessionReplayStore(); clearSessionStore();
});

describe("Kiro route identity and visibility", () => {
  it.each([
    ["gpt-5.6-sol", "gpt-5.6-sol", false, false],
    ["gpt-5.6-sol-thinking-agentic", "gpt-5.6-sol", true, true],
    ["gpt-5-6-sol-agentic", "gpt-5.6-sol", false, true],
    ["claude-opus-4.7-thinking-agentic[1m](high)", "claude-opus-4.7", true, true],
    ["gpt-5.6-terra-agentic", "gpt-5.6-terra", false, true],
    ["gpt-5.6-luna-thinking", "gpt-5.6-luna", true, false],
    ["gpt-5.6-sol-thinking-agentic(0)", "gpt-5.6-sol", false, true],
    ["claude-opus-4-5-20251101-thinking-agentic(high)", "claude-opus-4.5", true, true],
    ["claude-sonnet-4-5-20250929", "claude-sonnet-4.5", false, false],
    ["claude-sonnet.5", "claude-sonnet-5", false, false],
    ["claude-opus-7-1-20271212", "claude-opus-7-1-20271212", false, false],
  ])("keeps synthetic controls and uses only the declared model on %s", async (model, expected, thinking, agentic) => {
    const { state, wire } = await dispatch(base, { model });
    const current = state.currentMessage.userInputMessage;
    expect(current.modelId).toBe(expected);
    expect(current.content.includes("<thinking_mode>")).toBe(thinking);
    expect(current.content.includes("CHUNKED WRITE PROTOCOL")).toBe(agentic);
    expect(wire.inferenceConfig.maxTokens).toBe(123);
    expect(wire).not.toHaveProperty("systemPrompt");
    expect(wire).not.toHaveProperty("model");
    if (model.endsWith("(0)")) expect(wire.additionalModelRequestFields).toEqual({ reasoning: { effort: "none" } });
  });

  it("keeps a numeric Sonnet override independent from superseded controls and the caller's output cap", async () => {
    const { wire, state } = await dispatch({ ...base, thinking_budget: 0, enable_thinking: false }, { model: "claude-sonnet-5.5-thinking(4096)" });
    expect(wire.additionalModelRequestFields).toEqual({ thinking: { type: "adaptive" } });
    expect(state.currentMessage.userInputMessage.content).toContain("<max_thinking_length>4096</max_thinking_length>");
    expect(wire.inferenceConfig.maxTokens).toBe(123);
  });

  it("keeps disabled Claude thinking independent of a route effort override", async () => {
    const { wire, state } = await dispatch({ ...base, thinking: { type: "disabled" } }, { source: claude, model: "claude-sonnet-4.6(low)" });
    expect(wire.additionalModelRequestFields).toEqual({ thinking: { type: "disabled" }, output_config: { effort: "low" } });
    expect(state.currentMessage.userInputMessage.content).not.toContain("<thinking_mode>");
  });

  it("honors explicit Claude auto mode alongside a separate effort", async () => {
    const { wire } = await dispatch({ ...base, thinking: { type: "auto" }, output_config: { effort: "low" } }, { source: claude, model: "claude-sonnet-4.6" });
    expect(wire.additionalModelRequestFields).toEqual({ thinking: { type: "adaptive", display: "summarized" }, output_config: { effort: "low" } });
  });

  it.each([
    [claude, "claude-sonnet-5.5", { ...base, thinking: { type: "adaptive", display: "omitted" } }],
    [chat, "claude-sonnet-4.5-thinking", { ...base, reasoning: { exclude: true } }],
    [chat, "gpt-5.6-sol", { ...base, reasoning: { effort: "high", exclude: true }, stream: true }],
    [chat, "gpt-5.6-sol-thinking(0)", { ...base, stream: true }],
    [FORMATS.GEMINI, "claude-sonnet-4.6", { contents: [{ role: "user", parts: [{ text: "Explain briefly." }] }], generationConfig: { thinkingConfig: { includeThoughts: false } } }],
  ])("does not publish native reasoning against %s visibility on %s", async (source, model, body) => {
    const { text, wire } = await dispatch(body, { source, model, events: [{ reasoningContentEvent: { text: "private-summary" } }, reply, stop] });
    expect(text).not.toContain("private-summary");
    expect(text).toContain("Answer");
    expect(JSON.stringify(wire)).not.toContain("hideReasoning");
    if (source === FORMATS.GEMINI) expect(wire).not.toHaveProperty("additionalModelRequestFields");
  });

  it("keeps native reasoning separate by default, removes inline markers split across code/text and counts stop usage", async () => {
    const { response, text } = await dispatch(base, { width: 1, events: [
      { reasoningContentEvent: { content: "summary" } },
      { assistantResponseEvent: { content: "café <Thi" } }, { codeEvent: { content: "NKing\nsecret" } },
      { assistantResponseEvent: { content: " body</THINK" } }, { assistantResponseEvent: { content: "ING>\r" } },
      { assistantResponseEvent: { content: "\nvisible" } },
      { messageStopEvent: { stopReason: "END_TURN", usage: { inputTokens: 91, outputTokens: 16, totalTokens: 107, reasoningTokens: 2, cacheReadInputTokens: 0, cache_write_input_tokens: 10 } } },
    ] });
    expect(text).not.toContain("secret");
    expect(response.choices[0].message).toMatchObject({ content: "café visible", reasoning_content: "summary" });
    expect(response.usage).toMatchObject({ prompt_tokens: 91, completion_tokens: 16, total_tokens: 107,
      prompt_tokens_details: { cached_tokens: 0, cache_creation_tokens: 10 }, completion_tokens_details: { reasoning_tokens: 2 } });
    expect(usage).toHaveBeenCalledOnce();
  });
});

describe("Kiro scoped session and tool history", () => {
  const headers = { "x-claude-code-session-id": "explicit-context" };
  it.each([chat, claude])("does not replace revised %s history with an older first turn or replay a compacted tool result", async source => {
    const first = await dispatch({ messages: [user("original")] }, { source, headers });
    const second = await dispatch({ messages: [user("new summary"), { role: "assistant", content: "noted" }, user("next")] }, { source, headers });
    expect(second.state.conversationId).toBe(first.state.conversationId);
    expect(second.state.agentContinuationId).toBe(first.state.agentContinuationId);
    expect(second.state.history[0].userInputMessage.content).toContain("new summary");
    expect(JSON.stringify(second.state)).not.toContain("original");
    clearKiroSessionReplayStore();
    const orphan = await dispatch({ messages: [user([{ type: "tool_result", tool_use_id: "gone", is_error: true, content: [{ text: "tool-payload", count: 9 }] }])] }, { source, headers });
    expect(orphan.state.currentMessage.userInputMessage.content).toContain('[Tool result (error): {"text":"tool-payload","count":9}]');
    const later = await dispatch(base, { source, headers });
    expect(later.state.history).toEqual([]);
    expect(JSON.stringify(later.state)).not.toContain("tool-payload");
  });

  it("freezes the explicit agentic start once, not the current prompt or a different credential's history", async () => {
    const opts = { model: "gpt-5.6-sol-agentic", headers };
    const first = await dispatch(base, opts);
    const next = await dispatch({ messages: [...base.messages, { role: "assistant", content: "noted" }, user("new request")] }, opts);
    expect(next.state.history[0].userInputMessage.content).toBe(first.state.currentMessage.userInputMessage.content);
    expect(next.state.currentMessage.userInputMessage.content).toContain("new request");
    expect(JSON.stringify(next.state).match(/CHUNKED WRITE PROTOCOL/g)).toHaveLength(1);
    const changed = translateRequest(chat, FORMATS.KIRO, opts.model, { messages: [user("new request")] }, false,
      { ...credentials(), rawHeaders: headers, credentialEpoch: "replacement" }, "kiro");
    expect(changed.conversationState.history).toEqual([]);
  });

  it("does not replace new images with the cached text of the same user message", async () => {
    await dispatch(base, { headers });
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const { state } = await dispatch({ messages: [
      user([{ type: "text", text: base.messages[0].content }, { type: "image_url", image_url: { url: `data:image/png;base64,${png}` } }]),
      { role: "assistant", content: "seen" }, user("next"),
    ] }, { headers });
    expect(state.history[0].userInputMessage.images).toEqual([{ format: "png", source: { bytes: png } }]);
    const later = await dispatch({ messages: [user("new input")] }, { headers });
    expect(JSON.stringify(later.state)).not.toContain(png);
  });

  it("preserves a singleton image attachment without fabricating a continue instruction", async () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const { state } = await dispatch({ messages: [user({ type: "image", source: { type: "base64", media_type: "image/png", data: png } })] }, { source: claude });
    expect(state.currentMessage.userInputMessage.images).toEqual([{ format: "png", source: { bytes: png } }]);
    expect(state.currentMessage.userInputMessage.content).not.toMatch(/\bcontinue\b/i);
  });

  it("does not replace missing historical arguments with an invented empty invocation", async () => {
    const { state } = await dispatch({ tools: [declaration("read")], messages: [user("first"),
      { role: "assistant", tool_calls: [{ id: "a", type: "function", function: { name: "read" } }] },
      { role: "tool", tool_call_id: "a", content: "missing arguments", status: "error" },
    ] });
    expect(state.history[1].assistantResponseMessage).not.toHaveProperty("toolUses");
    expect(state.currentMessage.userInputMessage.userInputMessageContext).not.toHaveProperty("toolResults");
    expect(state.currentMessage.userInputMessage.content).toContain("[Tool result (error): missing arguments]");
  });

  it.each([chat, claude])("disabled %s tools preserve historical failures as data rather than advertising a callable tool", async source => {
    const native = source === claude;
    const call = native ? { role: "assistant", content: [{ type: "tool_use", id: "a", name: "lookup", input: { id: 7 } }] }
      : { role: "assistant", tool_calls: [{ id: "a", type: "function", function: { name: "lookup", arguments: '{"id":7}' } }] };
    const data = { text: "failed", id: 7, notes: ["quoted"] };
    const result = native ? user([{ type: "tool_result", tool_use_id: "a", content: [data], is_error: true }])
      : { role: "tool", tool_call_id: "a", content: data, status: "error" };
    const { state } = await dispatch({
      messages: [user("first"), call, result, user("explain the error")],
      tools: [native ? { name: "lookup" } : declaration("lookup")], tool_choice: native ? { type: "none" } : "none",
    }, { source });
    expect(state.history[1].assistantResponseMessage).not.toHaveProperty("toolUses");
    expect(state.history[1].assistantResponseMessage.content).toContain('[Tool call: lookup({"id":7})]');
    expect(state.currentMessage.userInputMessage).not.toHaveProperty("userInputMessageContext");
    expect(state.currentMessage.userInputMessage.content).toContain(`[Tool result (error): ${JSON.stringify(data)}]`);
    expect(state.currentMessage.userInputMessage.content).toContain("explain the error");
  });

  it("keeps system and developer instructions distinct from the client's actual turn", async () => {
    for (const source of [chat, claude]) {
      const body = source === chat ? { messages: [{ role: "developer", content: "keep citations" }, user("summarize")] }
        : { system: [{ type: "text", text: "keep citations" }], messages: [user("summarize")] };
      const { state, wire } = await dispatch(body, { source });
      expect(state.currentMessage.userInputMessage.content).toContain("<instructions>\nkeep citations\n</instructions>");
      expect(state.currentMessage.userInputMessage.content).toMatch(/summarize$/);
      expect(wire).not.toHaveProperty("systemPrompt");
    }
  });

  it("keeps variant-specific fields, common requirements and literal parameter names in a flattened schema", async () => {
    const common = { type: "string" };
    const schema = { type: "object", properties: { root: common }, required: ["root"], oneOf: [
      { type: "object", properties: { if: common, then: common }, required: ["if", "then"] },
      { type: "object", properties: { if: common, else: common }, required: ["if", "else"] },
    ], if: { type: "number" }, then: { title: "conditional" }, else: { $ref: "#" } };
    const { state } = await dispatch({ ...base, tools: [{ name: "choose", input_schema: schema }] }, { source: claude });
    expect(state.currentMessage.userInputMessage.userInputMessageContext.tools[0].toolSpecification.inputSchema.json)
      .toEqual({ type: "object", properties: { root: common, if: common, then: common, else: common }, required: ["root", "if"] });
  });

  it.each([
    [chat, { messages: [] }, "messages"],
    [chat, { n: 2 }, "n"],
    [claude, { tools: [{ type: "web_search_20250305", name: "web_search" }] }, "tools.0"],
    [claude, { messages: [user([{ type: "tool_addition", tools: [] }])] }, "messages.0.content.0"],
    [claude, { system: [{ type: "tool_addition", tools: [] }] }, "system.0"],
    [chat, { response_format: { type: "json_object" } }, "response_format"],
    [chat, { tool_choice: "required" }, "tool_choice"],
    [chat, { tool_choice: { type: "function", function: { name: "lookup" } } }, "tool_choice"],
    [chat, { parallel_tool_calls: false }, "parallel_tool_calls"],
    [chat, { tools: [{ type: "function", function: { name: "lookup", strict: true } }] }, "tools.0.function.strict"],
    [claude, { tool_choice: { type: "auto", disable_parallel_tool_use: true } }, "tool_choice.disable_parallel_tool_use"],
    [claude, { output_config: { format: { type: "json_schema", schema: { type: "object" } } } }, "output_config.format"],
  ])("rejects unsupported %s policy %j before inference", async (source, controls, param) => {
    const result = await handleChatCore({ body: { ...base, tools: [source === claude ? { name: "lookup" } : declaration("lookup")], ...controls },
      sourceFormatOverride: source, modelInfo: { provider: "kiro", model: "auto" }, credentials: credentials() });
    expect(result.response.status).toBe(400);
    expect((await result.response.json()).error).toMatchObject({ code: "unsupported_parameter", param });
    expect(http).not.toHaveBeenCalled();
  });
});

const tool = (toolUseId, input, name) => ({ toolUseEvent: { toolUseId, name, input } });
const mixed = [
  tool("write", {}, "write_file"), tool("write", '{"file_path":"plan.'),
  tool("other", { value: "p" }, "lookup"), tool("other", { value: "prefix" }),
  tool("write", 'md"}'), tool("write", { content: "result" }),
  { messageStopEvent: { stopReason: "TOOL_USE" } },
];

describe("Kiro EventStream tool assembly and integrity", () => {
  it.each([chat, claude])("assembles %s mixed JSON, object snapshots and interleaved IDs without stop:true", async source => {
    const tools = ["write.file", "lookup"].map(name => source === claude ? { name } : declaration(name));
    const { response } = await dispatch({ ...base, tools }, { source, events: mixed });
    const calls = source === claude ? response.content.map(call => [call.id, call.name, call.input])
      : response.choices[0].message.tool_calls.map(call => [call.id, call.function.name, JSON.parse(call.function.arguments)]);
    expect(calls).toEqual([["write", "write.file", { file_path: "plan.md", content: "result" }], ["other", "lookup", { value: "prefix" }]]);
  });

  it("restores a direct executor's normalized name but never serializes the reversal map", async () => {
    const body = translateRequest(chat, FORMATS.KIRO, "auto", { ...base, tools: [declaration("mcp__svc.read")] }, true, credentials(), "kiro");
    http.mockResolvedValueOnce(upstream([tool("a", { key: "value" }, "mcp__svc_read")]));
    const text = await (await execute({ body })).text();
    expect(text).toContain('"name":"mcp__svc.read"');
    expect(http.mock.calls[0][1].body).not.toContain("_toolNameMap");
  });

  it("emits one concatenable native argument value per ID and accepts cache telemetry after stop", () => {
    const state = {};
    const events = [...mixed, { metadataEvent: { usage: { inputTokens: 22, outputTokens: 4, cachedTokens: 0 } } }];
    const chunks = events.flatMap(event => kiroToOpenAIResponse(event, state) || []);
    const calls = chunks.flatMap(chunk => chunk.choices[0]?.delta.tool_calls || []);
    expect(calls.filter(call => call.id).map(call => call.id)).toEqual(["write", "other"]);
    expect([0, 1].map(index => JSON.parse(calls.filter(call => call.index === index).map(call => call.function.arguments).join(""))))
      .toEqual([{ file_path: "plan.md", content: "result" }, { value: "prefix" }]);
    expect(chunks.at(-1)).toMatchObject({ choices: [], usage: { total_tokens: 26, prompt_tokens_details: { cached_tokens: 0 } } });
  });

  it.each(["MAX_TOKENS", "MODEL_CONTEXT_WINDOW_EXCEEDED"])("keeps usable text at %s without authorizing unfinished tools", async stopReason => {
    http.mockResolvedValueOnce(upstream([tool("write", { command: "unapproved" }, "write"), reply, { messageStopEvent: { stopReason } }]));
    const text = await (await execute()).text();
    expect(text).toContain('"finish_reason":"length"');
    expect(text).toContain('"content":"Answer"');
    expect(text).not.toContain("unapproved");
    expect(text).not.toContain('"tool_calls"');
    expect(http).toHaveBeenCalledOnce();
  });

  it("rejects conflicting snapshots without losing metered usage or trying a second generation", async () => {
    http.mockResolvedValueOnce(upstream([
      tool("write", '{"file_path":"first"}', "write"), tool("write", { file_path: "conflicting" }),
      { usageEvent: { totalTokens: 18 } }, { meteringEvent: { usage: 0.5 } }, { meteringEvent: { usage: 0 } },
    ]));
    const text = await (await execute()).text();
    expect(text).toContain("invalid_kiro_tool_call");
    expect(text).not.toContain('"tool_calls"');
    expect(text).not.toContain("file_path");
    expect(text).toContain('"total_tokens":18');
    expect(text).toContain('"kiro_credits":0.5');
    expect(http).toHaveBeenCalledOnce();
  });

  it("never repairs invalid UTF-8 into an executable argument or retries past the caller's budget", async () => {
    const input = Buffer.concat([Buffer.from('{"toolUseId":"a","name":"write","input":{"key":"'), Buffer.from([0xff]), Buffer.from('"}}')]);
    const stream = upstream([{ toolUseEvent: input }], 1);
    http.mockResolvedValueOnce(stream);
    const text = await (await execute({ attemptBudget: { expired: () => false, canRetry: () => false } })).text();
    expect(text).toContain("corrupt_eventstream_frame");
    expect(text).not.toContain('"tool_calls"');
    expect(http).toHaveBeenCalledOnce();
    expect(stream.body.locked).toBe(false);
  });

  it.each([
    { status: 200 }, { status: 204 }, { status: 205 }, { status: 206 },
    { status: 200, headers: { "content-range": "bytes 0-3/42" } },
  ])("rejects incomplete HTTP %j without a repeated post or a synthetic success", async init => {
    http.mockResolvedValueOnce(new Response(init.status === 206 || init.headers ? frame(reply) : null, init));
    const result = await execute();
    expect(result.status).toBe(502);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(await result.json()).toMatchObject({ error: { code: "kiro_missing_terminal" } });
    expect(http).toHaveBeenCalledOnce();
  });

  it("combines outer stop evidence and nested cache metrics without accepting a conflicting successful alias", async () => {
    http.mockResolvedValueOnce(upstream([reply, { metadataEvent: {
      stopReason: "end_turn", stop_reason: "content_filtered", usage: { inputTokens: 87 },
      metadata: { metrics: { outputTokens: 11, cacheReadInputTokens: 71 } },
    } }]));
    const text = await (await execute()).text();
    expect(text).toContain("kiro_terminal_refusal");
    expect(text).not.toContain("Answer");
    expect(text).toContain('"total_tokens":98');
    expect(text).toContain('"cached_tokens":71');
    expect(http).toHaveBeenCalledOnce();
  });

  it("keeps a refusal terminal even if a subsequent transport frame is corrupt", async () => {
    const bad = frame(reply);
    bad[bad.length - 1] ^= 1;
    http.mockResolvedValueOnce(new Response(Buffer.concat([frame(reply), frame({ messageStopEvent: { stopReason: "refusal" } }), bad])));
    const text = await (await execute()).text();
    expect(text).toContain('"noReplay":true');
    expect(text).toContain("kiro_terminal_refusal");
    expect(text).not.toContain("Answer");
    expect(http).toHaveBeenCalledOnce();
  });

  it("does not retry or expose a private-only answer even when a stop frame is present", async () => {
    http.mockResolvedValueOnce(upstream([{ assistantResponseEvent: { content: "<thinking>hidden</thinking>" } }, stop]));
    const text = await (await execute()).text();
    expect(text).toContain("private_reasoning_only");
    expect(text).not.toContain("hidden");
    expect(text).not.toContain('"finish_reason":"stop"');
    expect(http).toHaveBeenCalledOnce();
  });

  it("withholds an unsolicited tool after the client disabled tools", async () => {
    const { text } = await dispatch({ ...base, stream: true, tools: [declaration("write")], tool_choice: "none" }, {
      events: [tool("call", { path: "private-file" }, "write"), stop],
    });
    expect(text).toContain('"error"');
    expect(text).not.toContain("private-file");
    expect(text).not.toContain('"tool_calls"');
  });

  it("a paid response is not a candidate for a wording-based retry", async () => {
    http.mockResolvedValueOnce(upstream([{ assistantResponseEvent: { content: "..." } }, { metricsEvent: { inputTokens: 7, outputTokens: 2 } }, stop]));
    const text = await (await execute()).text();
    expect(text).toContain('"content":"..."');
    expect(text).toContain('"total_tokens":9');
    expect(http).toHaveBeenCalledOnce();
  });

  it("retains a measured receipt and cancels a read that stalls after billing", async () => {
    vi.useFakeTimers(); vi.stubEnv("KIRO_TOOL_CALL_REPAIR_STALL_TIMEOUT_MS", "10");
    const cancel = vi.fn();
    const stream = new Response(new ReadableStream({ start(controller) { controller.enqueue(frame({ metricsEvent: { inputTokens: 17, outputTokens: 4 } })); }, cancel }));
    http.mockResolvedValueOnce(stream);
    const pending = (await execute()).text();
    await vi.advanceTimersByTimeAsync(20);
    const text = await pending;
    expect(text).toContain('"total_tokens":21');
    expect(text).toContain('"error"');
    expect(http).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.body.locked).toBe(false);
  });
});

describe("Kiro profile and surface ownership", () => {
  const profileArn = "arn:aws:codewhisperer:eu-central-1:123456789012:profile/synthetic";
  const idc = { authMethod: "idc", region: "eu-north-1", profileArn };
  it("does not discard an explicit throttle to try another host on the same credential", async () => {
    http.mockResolvedValueOnce(Response.json({ reason: "USER_REQUEST_RATE_EXCEEDED" }, { status: 429, headers: { "retry-after": "29" } }));
    const result = await execute({ credentials: credentials({ authMethod: "builder-id" }) });
    expect(result.status).toBe(429);
    expect(result.headers.get("retry-after")).toBe("29");
    expect(await result.json()).toEqual({ reason: "USER_REQUEST_RATE_EXCEEDED" });
    expect(http).toHaveBeenCalledOnce();
  });

  it("does not cache a malformed 200 catalog or let a duplicate shadow the native row", async () => {
    http.mockResolvedValueOnce(Response.json({ models: {} }))
      .mockResolvedValueOnce(Response.json({ models: [{ modelId: "m-thinking" }, { modelId: "m", rateMultiplier: 0.5 }] }));
    expect(await resolveKiroModels(credentials(idc))).toBeNull();
    const next = await resolveKiroModels(credentials(idc));
    expect(next.models.map(model => model.id)).toEqual(["m", "m-thinking", "m-agentic", "m-thinking-agentic"]);
    expect(next.models[0]).toMatchObject({ upstreamModelId: "m", rateMultiplier: 0.5 });
    expect(http).toHaveBeenCalledTimes(2);
  });

  it("uses an issued profile's region for generation and discovery without mutating the SSO region", async () => {
    const { wire } = await dispatch(base, { auth: idc });
    expect(wire.profileArn).toBe(profileArn);
    expect(http.mock.calls[0][0]).toBe("https://q.eu-central-1.amazonaws.com/generateAssistantResponse");
    http.mockResolvedValueOnce(Response.json({ models: [{ modelId: "m", tokenLimits: { maxOutputTokens: 995 } }, { modelId: "m" }] }));
    const list = await resolveKiroModels(credentials(idc));
    expect(list.models.map(model => model.id)).toEqual(["m", "m-thinking", "m-agentic", "m-thinking-agentic"]);
    expect(list.models[0].maxOutputTokens).toBe(995);
    expect(list.rawModels).toHaveLength(2);
    const url = new URL(http.mock.calls[1][0]);
    expect(url.hostname).toBe("q.eu-central-1.amazonaws.com");
    expect(url.searchParams.get("profileArn")).toBe(profileArn);
    expect(idc.region).toBe("eu-north-1");
  });

  it.each([idc, { authMethod: "api_key", region: "eu-central-1" }])("retains the original rejection on the only allowed host for %j", async auth => {
    http.mockResolvedValueOnce(Response.json({ message: "one surface" }, { status: 404 }));
    const result = await execute({ credentials: credentials(auth) });
    expect(result.status).toBe(404);
    expect(await result.json()).toEqual({ message: "one surface" });
    expect(http).toHaveBeenCalledOnce();
    expect(http.mock.calls[0][0]).toBe("https://q.eu-central-1.amazonaws.com/generateAssistantResponse");
  });

  it("preserves the last AWS response without falling back to the IDE runtime", async () => {
    http.mockResolvedValueOnce(Response.json({ message: "first" }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ message: "last" }, { status: 404 }));
    const result = await execute({ credentials: credentials({ authMethod: "external_idp" }) });
    expect(result.status).toBe(404);
    expect(await result.json()).toEqual({ message: "last" });
    expect(http.mock.calls.map(([url]) => new URL(url).hostname)).toEqual(["codewhisperer.us-east-1.amazonaws.com", "q.us-east-1.amazonaws.com"]);
  });

  it("never dispatches a malformed profile to an inferred endpoint", async () => {
    const account = credentials({ ...idc, profileArn: "arn:aws:codewhisperer:not-a-region:123456789012:profile/synthetic" });
    await expect(execute({ credentials: account })).rejects.toThrow("Invalid region");
    expect(await resolveKiroModels(account)).toBeNull();
    expect(http).not.toHaveBeenCalled();
  });
});
