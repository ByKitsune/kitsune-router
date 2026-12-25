import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { crc32 } from "node:zlib";

const fixture = vi.hoisted(() => ({ fetch: vi.fn(), declared: vi.fn(), usage: vi.fn(async () => ({ accepted: true })) }));
vi.mock("../../open-sse/utils/proxyFetch.js", async original => ({ ...await original(), proxyAwareFetch: fixture.fetch }));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: fixture.declared }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  saveRequestUsage: fixture.usage, enqueueRequestUsage: fixture.usage,
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));

import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { clearKiroSessionReplayStore } from "../../open-sse/utils/kiroSessionReplay.js";
import { clearSessionStore } from "../../open-sse/utils/sessionManager.js";
import { kiroToOpenAIResponse } from "../../open-sse/translator/response/kiro-to-openai.js";

// Only the upstream HTTP transport and persistence are replaced. The gateway
// receives genuine CRC-framed events, even when the caller requested JSON.
function frame(type, payload) {
  const header = Buffer.concat([Buffer.from("\x0b:event-type\x07\x00"), Buffer.from([type.length]), Buffer.from(type)]);
  const data = Buffer.from(JSON.stringify(payload));
  const bytes = Buffer.concat([Buffer.alloc(12), header, data, Buffer.alloc(4)]);
  bytes.writeUInt32BE(bytes.length);
  bytes.writeUInt32BE(header.length, 4);
  bytes.writeUInt32BE(crc32(bytes.subarray(0, 8)), 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(0, -4)), bytes.length - 4);
  return bytes;
}

const prompt = { role: "user", content: "Check this input." };
const simple = [frame("assistantResponseEvent", { content: "ok" }), frame("messageStopEvent", {})];
const messages = { messages: [prompt], max_tokens: 8192 };
const profile = "arn:aws:codewhisperer:us-east-1:123456789012:profile/synthetic";
const openai = FORMATS.OPENAI;
const claude = FORMATS.CLAUDE;

async function dispatch(source, model, body, { frames = simple, auth = {}, headers = {}, providerThinking } = {}) {
  const before = structuredClone(body);
  const bytes = Buffer.concat(frames);
  fixture.fetch.mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) {
    // A split prelude and multiple coalesced events exercise both decoder paths.
    for (let pos = 0; pos < bytes.length; pos += 113) controller.enqueue(bytes.subarray(pos, pos + 113));
    controller.close();
  } }), { headers: { "content-type": "application/vnd.amazon.eventstream" } }));
  const result = await handleChatCore({
    body, modelInfo: { provider: "kiro", model }, sourceFormatOverride: source, providerThinking,
    connectionId: "offline-kiro", credentials: { accessToken: "offline-fixture", connectionId: "offline-kiro", providerSpecificData: auth },
    clientRawRequest: { body: { ...body, model: `kr/${model}` }, headers, endpoint: source === claude ? "/v1/messages" : "/v1/chat/completions" },
    log: { debug() {}, info() {}, warn() {} },
  });
  const raw = await result.response.text();
  expect(result.response.status, raw).toBe(200);
  expect(body).toEqual(before);
  const request = fixture.fetch.mock.calls.at(-1)[1];
  const wire = JSON.parse(request.body);
  if (body.stream) {
    const events = raw.split("\n").filter(line => line.startsWith("data: ") && !line.includes("[DONE]")).map(line => JSON.parse(line.slice(6)));
    return { wire, events, raw };
  }
  return { wire, response: JSON.parse(raw) };
}

beforeEach(() => {
  vi.clearAllMocks();
  fixture.fetch.mockReset();
  fixture.declared.mockReset();
});
afterEach(() => { clearKiroSessionReplayStore(); clearSessionStore(); });

describe("Kiro native thinking and session wire", () => {
  it.each([
    [openai, "claude-sonnet-5.5", { reasoning_effort: "high" }, 24576, { effort: "high" }],
    [claude, "claude-sonnet-5-5", { thinking: { type: "enabled", budget_tokens: 4096 } }, 4096, undefined],
    [claude, "claude-sonnet-5.5-thinking", {}, 16000, undefined],
    [openai, "claude-sonnet-5.5(3072)", { reasoning_effort: "high" }, 3072, undefined],
  ])("keeps %s %s budget in the prompt and emits adaptive native thinking", async (source, model, controls, budget, effort) => {
    const { wire } = await dispatch(source, model, { ...messages, ...controls });
    expect(wire.additionalModelRequestFields).toEqual({ thinking: { type: "adaptive" }, ...(effort && { output_config: effort }) });
    expect(wire.conversationState.currentMessage.userInputMessage.content).toContain(`<max_thinking_length>${budget}</max_thinking_length>`);
    expect(wire.inferenceConfig.maxTokens).toBe(8192);
    expect(wire).not.toHaveProperty("thinking");
    expect(wire).not.toHaveProperty("reasoning_effort");
  });

  it("keeps explicit Sonnet budget and omitted visibility independent of native effort", async () => {
    const { wire } = await dispatch(claude, "claude-sonnet-5.5", { ...messages,
      thinking: { type: "enabled", budget_tokens: 3072, display: "omitted" }, output_config: { effort: "high" },
    });
    expect(wire.additionalModelRequestFields).toEqual({ thinking: { type: "adaptive", display: "omitted" }, output_config: { effort: "high" } });
    expect(wire.conversationState.currentMessage.userInputMessage.content).toContain("<max_thinking_length>3072</max_thinking_length>");
  });

  it("does not force Sonnet thinking on an ordinary request or reactivate a disabled alias", async () => {
    const { wire } = await dispatch(openai, "claude-sonnet-5.5", messages);
    expect(wire).not.toHaveProperty("additionalModelRequestFields");
    const off = await dispatch(claude, "claude-sonnet-5.5-thinking(0)", messages);
    expect(JSON.stringify(off.wire)).not.toContain("<thinking_mode>");
    expect(off.wire.additionalModelRequestFields?.thinking?.type).not.toBe("adaptive");
  });

  it("retains Opus effort and prompt budget without conflating reasoning and visible text", async () => {
    const { wire, events } = await dispatch(openai, "claude-opus-5-5-thinking", { ...messages, stream: true, reasoning_effort: "high" }, {
      frames: [frame("reasoningContentEvent", { text: "native summary" }), ...simple],
    });
    expect(wire.additionalModelRequestFields).toEqual({ output_config: { effort: "high" } });
    expect(wire.conversationState.currentMessage.userInputMessage.content).toContain("<max_thinking_length>24576</max_thinking_length>");
    expect(events[0].choices[0].delta.reasoning_content).toBe("native summary");
    expect(events[1].choices[0].delta.content).toBe("ok");
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not let a synthetic display from the overridden Opus effort change a numeric request into adaptive", async () => {
    const { wire } = await dispatch(openai, "claude-opus-5.5-thinking(4096)", { ...messages, reasoning_effort: "high" });
    expect(wire).not.toHaveProperty("additionalModelRequestFields");
    expect(wire.conversationState.currentMessage.userInputMessage.content).toContain("<max_thinking_length>4096</max_thinking_length>");
  });

  it.each(["claude-sonnet-4.5-thinking-agentic", "glm-5-thinking-agentic"])("keeps dashboard intensity out of unsupported %s fields", async model => {
    const { wire } = await dispatch(openai, model, messages, { providerThinking: { mode: "high" } });
    for (const key of ["systemPrompt", "thinking", "reasoning_effort", "output_config", "additionalModelRequestFields"]) expect(wire).not.toHaveProperty(key);
    expect(wire.conversationState.currentMessage.userInputMessage.content).toContain("<max_thinking_length>24576</max_thinking_length>");
  });

  it("retains Claude Code session identity across metadata/header turns but not anonymous chats", async () => {
    const first = await dispatch(claude, "auto", { ...messages, metadata: { user_id: JSON.stringify({ session_id: "kiro-wire-session" }) } });
    const next = await dispatch(claude, "auto", { messages: [{ role: "user", content: "next" }] }, { headers: { "X-Claude-Code-Session-Id": "kiro-wire-session" } });
    const before = first.wire.conversationState;
    const after = next.wire.conversationState;
    expect(after.conversationId).toBe(before.conversationId);
    expect(after.agentContinuationId).toBe(before.agentContinuationId);
    expect(after.history[0].userInputMessage.content).toEqual(before.currentMessage.userInputMessage.content);
    const anonymous = await dispatch(claude, "auto", { messages: [{ role: "user", content: "unrelated" }] });
    expect(anonymous.wire.conversationState.conversationId).not.toBe(before.conversationId);
    expect(anonymous.wire.conversationState.history).toEqual([]);
  });

  it.each([openai, claude])("propagates resolved %s profiles without assigning a shared ARN to an account-bound token", async source => {
    const bound = await dispatch(source, "auto", messages, { auth: { authMethod: "external_idp", profileArn: profile } });
    expect(bound.wire.profileArn).toBe(profile);
    const unbound = await dispatch(source, "auto", messages, { auth: { authMethod: "api_key" } });
    expect(unbound.wire).not.toHaveProperty("profileArn");
    const builder = await dispatch(source, "auto", messages, { auth: { authMethod: "builder-id" } });
    expect(builder.wire.profileArn).toMatch(/^arn:aws:codewhisperer:/);
  });
});

describe("Kiro history and replay", () => {
  it("forwards historical kr/auto images in-place and honors a negative declaration", async () => {
    const bytes = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const body = { messages: [
      { role: "user", content: [{ type: "text", text: "Inspect" }, { type: "image_url", image_url: { url: `data:image/png;base64,${bytes}` } }] },
      { role: "assistant", content: "Seen." }, prompt,
    ] };
    const { wire } = await dispatch(openai, "auto", body);
    expect(getCapabilitiesForModel("kr", "auto").vision).toBe(true);
    expect(wire.conversationState.history[0].userInputMessage.images).toEqual([{ format: "png", source: { bytes } }]);
    expect(wire.conversationState.currentMessage.userInputMessage.images).toBeUndefined();
    expect(JSON.stringify(wire)).not.toContain("image omitted");
    fixture.declared.mockResolvedValueOnce({ vision: false });
    const denied = await dispatch(openai, "auto", body);
    expect(JSON.stringify(denied.wire)).not.toContain(bytes);
  });

  it.each([openai, claude])("preserves %s empty results and errors before an assistant prefill without re-pairing reused IDs", async source => {
    const tool = { name: "__mcp__read__", description: "Read" };
    const call = n => source === claude
      ? { role: "assistant", content: [{ type: "tool_use", id: "same", name: tool.name, input: { n } }] }
      : { role: "assistant", tool_calls: [{ id: "same", type: "function", function: { name: tool.name, arguments: JSON.stringify({ n }) } }] };
    const reply = source === claude
      ? { role: "user", content: [{ type: "tool_result", tool_use_id: "same", content: [], is_error: true }] }
      : { role: "tool", tool_call_id: "same", status: "error", content: "  " };
    const { wire } = await dispatch(source, "claude-sonnet-4.6", {
      tools: [source === claude ? tool : { type: "function", function: tool }], messages: [prompt, call(1), reply, call(2)],
    });
    const { history, currentMessage } = wire.conversationState;
    expect(history[1].assistantResponseMessage.toolUses).toEqual([{ toolUseId: "same", name: tool.name, input: { n: 1 } }]);
    const user = history[2].userInputMessage;
    expect(user.content).not.toMatch(/continue/i);
    expect(user.userInputMessageContext.toolResults).toEqual([{ toolUseId: "same", status: "error", content: [{ text: "[No text output]" }] }]);
    expect(history[3].assistantResponseMessage).not.toHaveProperty("toolUses");
    expect(history[3].assistantResponseMessage.content).toContain('{"n":2}');
    expect(currentMessage.userInputMessage.userInputMessageContext).not.toHaveProperty("toolResults");
  });

  it("salvages orphan JSON and malformed tool arguments instead of manufacturing empty successes", async () => {
    const { wire } = await dispatch(openai, "auto", {
      tools: [{ type: "function", function: { name: "read" } }], messages: [prompt,
        { role: "assistant", tool_calls: [{ id: "a", type: "function", function: { name: "read", arguments: "{broken" } }] },
        { role: "tool", tool_call_id: "a", content: { status: "partial" } },
        { role: "tool", tool_call_id: "orphan", content: [{ code: 42 }], is_error: true },
      ],
    });
    const { history, currentMessage } = wire.conversationState;
    expect(history[1].assistantResponseMessage.content).toContain("{broken");
    expect(history[1].assistantResponseMessage).not.toHaveProperty("toolUses");
    expect(currentMessage.userInputMessage.content).toContain('[Tool result: {"status":"partial"}]');
    expect(currentMessage.userInputMessage.content).toContain('[Tool result (error): {"code":42}]');
    expect(currentMessage.userInputMessage.userInputMessageContext).not.toHaveProperty("toolResults");
  });

  it("keeps schema keywords in parameter maps and enum data but removes unsupported schema keywords", async () => {
    const literal = { additionalProperties: 5, title: "literal", type: ["a", "b"], anyOf: [{ x: 1 }] };
    const property = { type: "object", additionalProperties: false, enum: [literal] };
    const schema = { type: "object", properties: { additionalProperties: property }, required: ["additionalProperties"],
      patternProperties: { additionalProperties: property }, dependentSchemas: { title: { properties: { default: property } } } };
    const { wire } = await dispatch(claude, "auto", { ...messages, tools: [{ name: "demo", input_schema: schema }] });
    const json = wire.conversationState.currentMessage.userInputMessage.userInputMessageContext.tools[0].toolSpecification.inputSchema.json;
    expect(json.required).toEqual(["additionalProperties"]);
    for (const item of [json.properties.additionalProperties, json.patternProperties.additionalProperties, json.dependentSchemas.title.properties.default]) {
      expect(item).toEqual({ type: "object", enum: [literal] });
    }
  });
});

const measured = [
  frame("assistantResponseEvent", { content: "ok <thi" }),
  frame("assistantResponseEvent", { content: "nking\nprivate</thin" }),
  frame("assistantResponseEvent", { content: "king>\nanswer" }),
  frame("usageEvent", { inputTokens: "110", cachedTokens: 80 }),
  frame("messageStopEvent", { stopReason: "END_TURN" }),
  frame("metricsEvent", { outputTokens: 14, cacheWriteInputTokens: 10 }),
  frame("meteringEvent", { usage: 0.125 }),
  frame("metricsEvent", { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0 }),
];

describe("Kiro EventStream to the caller and usage record", () => {
  it.each([openai, claude])("delivers %s usage once after late metrics, identically in SSE and JSON", async source => {
    const stream = await dispatch(source, "auto", { ...messages, stream: true, ...(source === openai && { stream_options: { include_usage: true } }) }, { frames: measured });
    expect(stream.raw).not.toContain("private");
    const buffered = await dispatch(source, "auto", messages, { frames: measured });
    const response = buffered.response;
    const terminal = stream.events.filter(item => item.type === "message_delta" || item.choices?.[0].finish_reason);
    expect(terminal).toHaveLength(1);
    const expected = source === claude
      ? { input_tokens: 20, output_tokens: 14, cache_read_input_tokens: 80, cache_creation_input_tokens: 10 }
      : { prompt_tokens: 110, completion_tokens: 14, total_tokens: 124, prompt_tokens_details: { cached_tokens: 80, cache_creation_tokens: 10 } };
    expect(terminal[0].usage).toMatchObject(expected);
    expect(response.usage).toMatchObject(expected);
    expect(source === claude ? response.content[0].text : response.choices[0].message.content).toBe("ok answer");
    expect(fixture.usage).toHaveBeenCalledTimes(2);
    for (const [record] of fixture.usage.mock.calls) expect(record.tokens).toMatchObject({
      prompt_tokens: 110, completion_tokens: 14, total_tokens: 124, cached_tokens: 80, cache_creation_input_tokens: 10,
    });
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
  });

  it.each([openai, claude])("restores colliding %s tool names and typed reasoning in the final JSON", async source => {
    const names = ["mcp.read", "mcp_read"];
    const tools = names.map(name => source === claude ? { name } : { type: "function", function: { name } });
    const { response, wire } = await dispatch(source, "auto", { ...messages, tools }, { frames: [
      frame("reasoningContentEvent", { text: "summary" }),
      frame("toolUseEvent", [
        { toolUseId: "a", name: "mcp_read_2", input: { key: "a" } },
        { toolUseId: "b", name: "mcp_read", input: { key: "b" } },
      ]),
      frame("messageStopEvent", { stopReason: "TOOL_USE" }),
    ] });
    expect(wire).not.toHaveProperty("_toolNameMap");
    if (source === claude) {
      expect(response.stop_reason).toBe("tool_use");
      expect(response.content).toEqual([
        { type: "thinking", thinking: "summary" },
        { type: "tool_use", id: "a", name: names[0], input: { key: "a" } },
        { type: "tool_use", id: "b", name: names[1], input: { key: "b" } },
      ]);
    } else {
      const { message, finish_reason } = response.choices[0];
      expect(finish_reason).toBe("tool_calls");
      expect(message.tool_calls.map(tool => tool.function.name)).toEqual(names);
      expect(message.reasoning_content).toBe("summary");
      expect(message.content).toBeNull();
    }
  });

  it("delivers parallel tools as ordered disjoint Messages blocks, with the correct original names and argument fragments", async () => {
    const { events, raw } = await dispatch(claude, "auto", { ...messages, stream: true, tools: [
      { name: "mcp.read" }, { name: "mcp_read" },
    ] }, { frames: [
      frame("reasoningContentEvent", { text: "summary" }),
      frame("toolUseEvent", { toolUseId: "one", name: "mcp_read_2", input: '{"x":' }),
      frame("toolUseEvent", { toolUseId: "two", name: "mcp_read", input: { y: 2 } }),
      frame("toolUseEvent", { toolUseId: "one", input: "1}" }),
      frame("assistantResponseEvent", { content: "after" }),
      frame("metadataEvent", { stopReason: "TOOL_USE", usage: { inputTokens: 90, outputTokens: 12 } }),
    ] });
    expect(raw).not.toContain("[DONE]");
    const blocks = events.filter(item => item.type.startsWith("content_block_"));
    expect(blocks.map(item => [item.index, item.type])).toEqual([0, 1, 2, 3].flatMap(index => [
      [index, "content_block_start"], [index, "content_block_delta"], [index, "content_block_stop"],
    ]));
    expect(blocks[1].delta).toEqual({ type: "thinking_delta", thinking: "summary" });
    expect(blocks[3].content_block).toMatchObject({ id: "one", name: "mcp.read" });
    expect(blocks[4].delta.partial_json).toBe('{"x":1}');
    expect(blocks[6].content_block).toMatchObject({ id: "two", name: "mcp_read" });
    expect(blocks[7].delta.partial_json).toBe('{"y":2}');
    expect(blocks[10].delta.text).toBe("after");
    expect(events.at(-2)).toMatchObject({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { input_tokens: 90, output_tokens: 12 } });
    expect(events.at(-1).type).toBe("message_stop");
  });

  it("preserves emitted zero cache reads but does not invent a prompt for a metering-only tool turn", async () => {
    const { response } = await dispatch(openai, "auto", messages, { frames: [
      frame("toolUseEvent", { toolUseId: "call", name: "read", input: { path: "README.md" } }),
      frame("metricsEvent", { cacheReadInputTokens: 0 }), frame("meteringEvent", { usage: 1 }),
    ] });
    expect(response.usage).toMatchObject({ estimated: true, prompt_tokens_details: { cached_tokens: 0 } });
    expect(response.usage.completion_tokens).toBeGreaterThan(1);
    expect(response.usage).not.toHaveProperty("prompt_tokens");
    expect(response.usage).not.toHaveProperty("total_tokens");
  });

  it("labels a fallback estimate for an all-zero metrics placeholder and leaves unreported cache counters absent", async () => {
    const { response } = await dispatch(openai, "auto", messages, { frames: [
      frame("assistantResponseEvent", { content: "A short answer." }),
      frame("metricsEvent", { inputTokens: 0, outputTokens: 0 }),
    ] });
    expect(response.usage).toMatchObject({ estimated: true, completion_tokens: 3 });
    expect(response.usage).not.toHaveProperty("prompt_tokens_details");
    expect(response.usage).not.toHaveProperty("total_tokens");
  });

  it("exposes terminal failure accounting without releasing private text or replaying the call", async () => {
    const { raw } = await dispatch(openai, "auto", { ...messages, stream: true }, { frames: [
      frame("assistantResponseEvent", { content: "withheld" }),
      frame("messageStopEvent", { stopReason: "END_TURN" }),
      frame("metadataEvent", { stopReason: "CONTENT_FILTERED" }),
      frame("metricsEvent", { inputTokens: 7, outputTokens: 12 }),
    ] });
    expect(raw).not.toContain("withheld");
    expect(raw).toContain('"error"');
    expect(fixture.usage).toHaveBeenCalledWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining({ prompt_tokens: 7, completion_tokens: 12 }) }));
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
  });

  it("handles raw native metrics and split tags without exposing them as text", () => {
    const state = {};
    const chunks = [
      { assistantResponseEvent: { content: "prefix <think" } },
      { assistantResponseEvent: { content: "ing>private</thinking>suffix" } },
      { metricsEvent: { inputTokens: 100, cachedTokens: 15 } },
      'event: metricsEvent\ndata: {"outputTokens": 4}',
      { meteringEvent: { usage: 0.25 } },
      { messageStopEvent: {} },
    ].map(event => kiroToOpenAIResponse(event, state)).filter(Boolean);
    expect(chunks.map(chunk => chunk.choices[0].delta.content).join("")).toBe("prefix suffix");
    expect(chunks.at(-1).usage).toMatchObject({ prompt_tokens: 100, completion_tokens: 4, total_tokens: 104, kiro_credits: 0.25, prompt_tokens_details: { cached_tokens: 15 } });
    const passthrough = {};
    kiroToOpenAIResponse(chunks.at(-1), passthrough);
    expect(passthrough.finishReason).toBe("stop");
  });
});
