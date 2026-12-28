import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
}));

import {
  convertSSEToOpenAIResponse,
  handleForcedSSEToJson,
  parseSSEToOpenAIResponse,
} from "../../open-sse/handlers/chatCore/sseToJsonHandler.js";
import { handleNonStreamingResponse, translateNonStreamingResponse } from "../../open-sse/handlers/chatCore/nonStreamingHandler.js";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
import { createSSEStream } from "../../open-sse/utils/stream.js";

const encoder = new TextEncoder();
const usage = { prompt_tokens: 13, completion_tokens: 5, total_tokens: 18 };
const args = '{ "city": "München", "nested": true }';
const placeholder = { index: 23, id: null, function: { name: null, arguments: null } };
const chat = (delta, finish_reason = null, extra = {}) => ({
  id: "chatcmpl-aggregation-audit", object: "chat.completion.chunk", model: "wire-model",
  choices: [{ index: 0, delta, finish_reason }], ...extra,
});
const wire = chunks => chunks.map(chunk => `data: ${JSON.stringify(chunk)}\r\n\r\n`).join("") + "data: [DONE]\r\n\r\n";

function source(text) {
  return new ReadableStream({ start(controller) {
    const bytes = encoder.encode(text);
    for (let cursor = 0; cursor < bytes.length; cursor += 7) controller.enqueue(bytes.subarray(cursor, cursor + 7));
    controller.close();
  } });
}

function toolChunks() {
  return [
    chat({ role: null, content: null, tool_calls: [null, placeholder] }),
    chat({ tool_calls: [{ index: 0, id: "call_real", type: "function", function: { name: "lookup", arguments: "" } }] }),
    chat({ tool_calls: [{ index: 0, function: { arguments: args.slice(0, 17) } }, null, placeholder] }),
    chat({ tool_calls: [{ index: 0, function: { arguments: args.slice(17) } }] }),
    chat({}, "tool_calls"),
    { choices: [], usage },
  ];
}

const expectedTool = { id: "call_real", type: "function", function: { name: "lookup", arguments: args } };

describe("metered Chat frames are cumulative snapshots, not additive deltas", () => {
  it.each(["sync", "forced", "buffered"])("merges output-first details and honors a final zero correction via %s", async mode => {
    const raw = wire([
      chat({ content: "answer" }, null, { usage: { completion_tokens: 5, completion_tokens_details: { reasoning_tokens: 2 }, cost: 0.3 } }),
      chat({}, "stop", { usage: { prompt_tokens: 19, prompt_tokens_details: { cached_tokens: 11, audio_tokens: 1 } } }),
      { choices: [], usage: { prompt_tokens: 13, prompt_tokens_details: { cached_tokens: 0 }, cost: 0 } },
    ]);
    const opts = { providerResponse: new Response(source(raw), { headers: { "content-type": "text/event-stream" } }),
      provider: "offline", model: "wire-model", targetFormat: F.OPENAI, sourceFormat: F.OPENAI,
      body: { model: "wire-model", messages: [] }, stream: false, requestStartTime: Date.now(), appendLog() {},
      reqLogger: { logProviderResponse() {}, logConvertedResponse() {} } };
    const handler = mode === "forced" ? handleForcedSSEToJson : handleNonStreamingResponse;
    const result = mode === "sync" ? parseSSEToOpenAIResponse(raw, "wire-model") : await (await handler(opts)).response.json();
    expect(result.usage).toMatchObject({ ...usage, cost: 0, completion_tokens_details: { reasoning_tokens: 2 },
      prompt_tokens_details: { cached_tokens: 0, audio_tokens: 1 } });
    expect(result.usage.token_counts_partial).not.toBe(true);
  });
});

describe("Chat placeholder handling while aggregating SSE to JSON", () => {
  it.each([undefined, null, ""])("does not invent tools from empty placeholder fields (%s)", empty => {
    const result = parseSSEToOpenAIResponse(wire([
      chat({ content: "Kept text", refusal: "Kept refusal", tool_calls: [null, { index: 23, id: empty, function: { name: empty, arguments: empty } }] }),
      chat({ tool_calls: [placeholder] }, "stop", { usage }),
    ]), "fallback");

    expect(result).not.toHaveProperty("error");
    expect(result.choices).toEqual([{ index: 0, finish_reason: "stop", message: {
      role: "assistant", content: "Kept text", refusal: "Kept refusal",
    } }]);
    expect(result.usage).toEqual(usage);
  });

  it("keeps real tools and their exact arguments when placeholders arrive between fragments", async () => {
    const result = await convertSSEToOpenAIResponse(source(wire(toolChunks())), "fallback");

    expect(result).not.toHaveProperty("error");
    expect(result.choices).toEqual([{ index: 0, finish_reason: "tool_calls", message: {
      role: "assistant", content: null, tool_calls: [expectedTool],
    } }]);
    expect(result.usage).toEqual(usage);
  });

  it("retains distinct opaque signatures on interleaved tool calls without sharing them with another request", async () => {
    const signatures = ["first/opaque+signature==", "second/opaque+signature=="];
    const result = await convertSSEToOpenAIResponse(source(wire([
      chat({ tool_calls: [
        { index: 0, id: "call_first", type: "function", function: { name: "first", arguments: "{" }, extra_content: { google: { thought_signature: signatures[0] }, vendor: { retained: "first==" } } },
        { index: 1, id: "call_second", type: "function", function: { name: "second", arguments: "{" } },
      ] }),
      chat({ tool_calls: [
        { index: 1, function: { arguments: '"second":true}' }, extra_content: { google: { thought_signature: signatures[1] } } },
        null, placeholder,
        { index: 0, function: { arguments: '"first":true}' }, extra_content: { vendor: { continuation: "more==" }, google: { continuation: "keep==" } } },
      ] }),
      chat({}, "tool_calls", { usage }),
    ])), "fallback");

    expect(result.choices[0].message.tool_calls).toEqual([
      { id: "call_first", type: "function", function: { name: "first", arguments: '{"first":true}' }, extra_content: {
        google: { thought_signature: signatures[0], continuation: "keep==" }, vendor: { retained: "first==", continuation: "more==" },
      } },
      { id: "call_second", type: "function", function: { name: "second", arguments: '{"second":true}' }, extra_content: {
        google: { thought_signature: signatures[1] },
      } },
    ]);

    const next = parseSSEToOpenAIResponse(wire([
      chat({ tool_calls: [{ index: 0, id: "call_first", type: "function", function: { name: "first", arguments: "{}" } }] }),
      chat({}, "tool_calls", { usage }),
    ]), "fallback");
    expect(next.choices[0].message.tool_calls[0]).not.toHaveProperty("extra_content");
  });

  it.each(["forced", "nonstream"])("handles placeholders on the actual %s JSON response path", async handler => {
    const context = {
      providerResponse: new Response(source(wire(toolChunks())), { headers: { "content-type": "text/event-stream" } }),
      provider: "offline", model: "wire-model", targetFormat: F.OPENAI, sourceFormat: F.OPENAI,
      body: { model: "wire-model", messages: [] }, stream: false,
      requestStartTime: Date.now(), trackDone: vi.fn(), appendLog: vi.fn(),
      reqLogger: { logProviderResponse: vi.fn(), logConvertedResponse: vi.fn() },
    };
    const result = await (handler === "forced" ? handleForcedSSEToJson(context) : handleNonStreamingResponse(context));

    expect(result.success).toBe(true);
    expect(result.response.status).toBe(200);
    const body = await result.response.json();
    expect(body.choices[0].message.tool_calls).toEqual([expectedTool]);
    expect(body.choices[0].finish_reason).toBe("tool_calls");
    expect(body.usage).toMatchObject(usage);
  });
});

describe("complete tool turns mislabeled stop by compatible Chat providers (#6196)", () => {
  async function live(chunks, sourceFormat, n = 1) {
    const complete = vi.fn();
    const transform = createSSEStream({
      mode: sourceFormat === F.OPENAI ? "passthrough" : "translate", sourceFormat, targetFormat: F.OPENAI,
      model: "wire-model", body: { n }, onStreamComplete: complete,
    });
    const raw = await new Response(source(wire(chunks)).pipeThrough(transform)).text();
    const events = raw.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
    expect(complete).toHaveBeenCalledOnce();
    return { events, raw, status: complete.mock.calls[0][3] };
  }

  async function reply(sourceFormat, transport, finish_reason = "stop", calls = [expectedTool], extra = {}, status = 200) {
    const content = "Checking now.";
    const message = { role: "assistant", content, tool_calls: calls };
    const chunks = toolChunks();
    chunks[0] = chat({ role: "assistant", content });
    chunks[4] = chat({}, finish_reason);
    const providerResponse = transport === "json"
      ? Response.json({ choices: [{ index: 0, message, finish_reason, ...extra }], usage })
      : new Response(source(wire(chunks)), { headers: { "content-type": "text/event-stream" } });
    const handler = transport === "forced" ? handleForcedSSEToJson : handleNonStreamingResponse;
    const result = await handler({
      providerResponse, provider: "offline", model: "wire-model", targetFormat: F.OPENAI, sourceFormat,
      body: { model: "wire-model", messages: [] }, stream: false, requestStartTime: Date.now(),
      trackDone: vi.fn(), appendLog: vi.fn(), reqLogger: { logProviderResponse: vi.fn(), logConvertedResponse: vi.fn() },
    });
    expect(result.response.status).toBe(status);
    if (status !== 200) expect(result.response.headers.get("x-should-retry")).toBe("false");
    return result.response.json();
  }

  it.each(["json", "sse", "forced"])("signals tool_use for Messages clients via %s", async transport => {
    const result = await reply(F.CLAUDE, transport);
    expect(result.stop_reason).toBe("tool_use");
    expect(result.content).toEqual([
      { type: "text", text: "Checking now." },
      { type: "tool_use", id: expectedTool.id, name: "lookup", input: JSON.parse(args) },
    ]);
    expect(result.usage).toMatchObject({ input_tokens: 13, output_tokens: 5 });
  });

  it("signals tool_calls after forced SSE aggregation for Chat clients", async () => {
    const result = await reply(F.OPENAI, "forced");
    expect(result.choices[0]).toMatchObject({ finish_reason: "tool_calls", message: { tool_calls: [expectedTool] } });
  });

  it("normalizes only eligible choices when several answers share a JSON response", () => {
    const message = { content: "Checking now.", tool_calls: [expectedTool] };
    const choices = [
      { index: 0, message: { content: "A plain answer" }, finish_reason: "stop" },
      { index: 1, message, finish_reason: "stop" },
      { index: 2, message, finish_reason: "length" },
      { index: 3, message, finish_reason: "other" },
    ];
    const result = translateNonStreamingResponse({ choices }, F.OPENAI, F.OPENAI);
    expect(result.choices.map(choice => choice.finish_reason)).toEqual(["stop", "tool_calls", "length", "tool_calls"]);
    expect(choices[1].finish_reason).toBe("stop");
  });

  it("agrees with the live Messages stream after a preamble", async () => {
    const chunks = toolChunks();
    chunks[0] = chat({ role: "assistant", content: "Checking now." });
    chunks[4] = chat({}, "stop");
    const { events } = await live(chunks, F.CLAUDE);
    expect(events.filter(event => event.type === "message_delta")).toMatchObject([{ delta: { stop_reason: "tool_use" } }]);
    expect(events.filter(event => event.type === "message_stop")).toHaveLength(1);
  });

  it("keeps fragmented calls, sibling choices and usage in their own order for live and buffered clients", async () => {
    const fragments = [
      { index: 0, id: "call_", type: "function", function: { name: "look", arguments: "" } },
      { index: 0, id: "real", function: { name: "up", arguments: args.slice(0, 17) } },
      { index: 0, function: { arguments: args.slice(17) } },
    ];
    const chunks = [
      { choices: [{ index: 1, delta: { content: "Other answer" } }, { index: 0, delta: { content: "Checking now." } }] },
      { choices: [
        { index: 2, delta: { tool_calls: [{ index: 0, id: "call_partial", function: { name: "skip", arguments: "{" } }] } },
        { index: 0, delta: { tool_calls: [fragments[0]] } },
      ] },
      chat({ tool_calls: [fragments[1]] }),
      { choices: [
        { index: 2, delta: {}, finish_reason: "stop" },
        { index: 1, delta: {}, finish_reason: "stop" },
        { index: 0, delta: { tool_calls: [fragments[2]] }, finish_reason: "stop" },
      ] },
      { choices: [], usage },
    ];
    const { events, raw } = await live(chunks, F.OPENAI, 3);
    const choices = events.flatMap(event => event.choices);
    expect(choices.filter(choice => choice.index === 0).flatMap(choice => choice.delta.tool_calls || [])).toEqual(fragments);
    expect(choices.filter(choice => choice.finish_reason).map(choice => [choice.index, choice.finish_reason]))
      .toEqual([[2, "stop"], [1, "stop"], [0, "tool_calls"]]);
    expect(events.at(-1)).toMatchObject({ choices: [], usage });
    expect(raw.match(/data: \[DONE\]/g)).toHaveLength(1);

    const buffered = parseSSEToOpenAIResponse(wire(chunks), "fallback");
    expect(buffered.choices.map(choice => [choice.index, choice.finish_reason]))
      .toEqual([[0, "tool_calls"], [1, "stop"], [2, "stop"]]);
    expect(buffered.choices[0].message.tool_calls).toEqual([expectedTool]);
    expect(buffered.choices[2].message.tool_calls[0].function.arguments).toBe("{");

    const messages = await live(chunks, F.CLAUDE, 3);
    expect(messages.events.filter(event => event.content_block?.type === "tool_use").map(event => event.content_block))
      .toEqual([{ type: "tool_use", id: "call_real", name: "lookup", input: {} }]);
    expect(messages.events.filter(event => event.delta?.type === "input_json_delta").map(event => event.delta.partial_json).join("")).toBe(args);
    expect(messages.events.filter(event => event.delta?.type === "text_delta").map(event => event.delta.text)).toEqual(["Checking now."]);
    expect(messages.events.filter(event => event.type === "message_delta")).toMatchObject([
      { delta: { stop_reason: "tool_use" }, usage: { input_tokens: 13, output_tokens: 5 } },
    ]);
    expect(messages.events.at(-1).type).toBe("message_stop");
    expect(messages.raw).not.toContain("[DONE]");
  });

  it.each([
    ["truncated JSON", '{"city":'],
    ["empty arguments", ""],
    ["non-object input", "[]"],
    ["trailing garbage", "{}{}"],
    ["native output limit", "{}", { native_finish_reason: "max_tokens" }],
    ["native filter", "{}", { native_finish_reason: "content_filter" }],
    ["refusal text before tools", "{}", {}, "Cannot comply"],
    ["native refusal", "{}", { native_finish_reason: "refusal" }],
  ])("does not promote a choice with %s, even alongside a complete call", async (_case, argumentsText, terminal = {}, refusal) => {
    const calls = [expectedTool, { id: "call_second", type: "function", function: { name: "second", arguments: argumentsText } }];
    const chunks = [
      chat({ content: "Checking now.", refusal }),
      chat({ tool_calls: calls.map((call, index) => ({ ...call, index })) }),
      { choices: [{ index: 0, delta: {}, finish_reason: "stop", ...terminal }] },
      { choices: [], usage },
    ];
    const chatOutput = await live(chunks, F.OPENAI);
    expect(chatOutput.events.flatMap(event => event.choices).filter(choice => choice.finish_reason).map(choice => choice.finish_reason))
      .toEqual(["stop"]);
    expect(chatOutput.events.at(-1)).toMatchObject({ choices: [], usage });
    const messages = await live(chunks, F.CLAUDE);
    const interrupted = refusal || terminal.native_finish_reason;
    const stop = terminal.native_finish_reason === "max_tokens" ? "max_tokens" : "refusal";
    if (interrupted) {
      expect(messages.events.filter(event => event.type === "message_delta")).toMatchObject([{ delta: { stop_reason: stop } }]);
    } else {
      expect(messages.events.at(-1)).toMatchObject({ type: "error", error: { code: "malformed_function_call" } });
      expect(messages.events.some(event => event.type === "message_stop")).toBe(false);
    }

    const fromSSE = await convertSSEToOpenAIResponse(source(wire(chunks)), "fallback");
    expect(fromSSE.choices[0]).toMatchObject({ finish_reason: "stop", message: { tool_calls: calls } });
    const json = { choices: [{ message: { refusal, tool_calls: calls }, finish_reason: "stop", ...terminal }] };
    expect(translateNonStreamingResponse(json, F.OPENAI, F.OPENAI).choices[0].finish_reason).toBe("stop");
    if (interrupted) {
      expect(translateNonStreamingResponse(json, F.OPENAI, F.CLAUDE).stop_reason).toBe(stop);
    } else {
      expect(() => translateNonStreamingResponse(json, F.OPENAI, F.CLAUDE))
        .toThrow(expect.objectContaining({ code: "malformed_function_call" }));
    }
  });

  it("retains a typed refusal across aggregation instead of promoting the following tool", async () => {
    const chunks = [
      chat({ content: [{ type: "refusal", refusal: "Cannot comply" }] }),
      chat({ tool_calls: [{ index: 0, ...expectedTool }] }, "stop"),
      { choices: [], usage },
    ];
    const { events } = await live(chunks, F.OPENAI);
    expect(events.flatMap(event => event.choices).filter(choice => choice.finish_reason)).toMatchObject([{ finish_reason: "stop" }]);
    expect(parseSSEToOpenAIResponse(wire(chunks), "fallback").choices[0]).toMatchObject({
      finish_reason: "stop", message: { refusal: "Cannot comply", tool_calls: [expectedTool] },
    });
  });

  it("releases an ID-less tool and its corrected stop before split usage trailers", async () => {
    const first = { prompt_tokens: 13 };
    const last = { completion_tokens: 5, total_tokens: 18 };
    const chunks = [
      chat({ tool_calls: [{ index: 0, function: { name: "ping", arguments: "{}" } }] }),
      { choices: [
        { index: 0, delta: {}, finish_reason: "stop" },
        { index: 1, delta: { content: "Sibling" }, finish_reason: "stop" },
      ] },
      { choices: [], usage: first }, { choices: [], usage: last },
    ];
    const { events, raw } = await live(chunks, F.OPENAI, 2);
    const calls = events.flatMap(event => event.choices).flatMap(choice => choice.delta.tool_calls || []);
    expect(calls).toEqual([{ index: 0, id: expect.stringMatching(/^call_/), function: { name: "ping", arguments: "{}" } }]);
    expect(events.slice(-4)).toMatchObject([
      { choices: [{ index: 0, finish_reason: "tool_calls" }] },
      { choices: [{ index: 1, finish_reason: "stop" }] },
      { choices: [], usage: first }, { choices: [], usage: last },
    ]);
    expect(raw.match(/data: \[DONE\]/g)).toHaveLength(1);

    const messages = await live(chunks, F.CLAUDE, 2);
    expect(messages.events.filter(event => event.type === "message_delta")).toMatchObject([
      { delta: { stop_reason: "tool_use" }, usage: { input_tokens: 13, output_tokens: 5 } },
    ]);
  });

  it.each([F.OPENAI, F.CLAUDE])("does not synthesize tool success from a bare sentinel after partial arguments for %s", async format => {
    const { raw, status } = await live([chat({ tool_calls: [
      { index: 0, id: "call_partial", function: { name: "lookup", arguments: '{"city":' } },
    ] })], format);
    expect(status.failed).toBe(true);
    expect(raw).toContain(format === F.OPENAI ? "network_error" : "event: error");
    expect(raw).not.toContain(format === F.OPENAI ? '"finish_reason":"tool_calls"' : '"stop_reason":"tool_use"');
  });

  it.each([F.OPENAI, F.CLAUDE])("lets a provider error supersede an apparent tool stop for %s", async format => {
    const { raw, status } = await live([
      chat({ tool_calls: [{ index: 0, ...expectedTool }] }, "stop"),
      { error: { message: "Upstream failed", status: 503 }, usage },
    ], format);
    expect(status).toMatchObject({ failed: true, status: 503 });
    expect(raw).toContain("Upstream failed");
    expect(raw).not.toContain(format === F.OPENAI ? '"finish_reason":"tool_calls"' : '"stop_reason":"tool_use"');
  });

  it.each([["length", "max_tokens"], ["content_filter", "refusal"]])("preserves an explicit %s", async (reason, expected) => {
    expect((await reply(F.CLAUDE, "forced", reason)).stop_reason).toBe(expected);
  });

  it("does not promote incomplete calls or provider failures", async () => {
    const incomplete = await reply(F.OPENAI, "json", "stop", [expectedTool, { id: "unresolved", function: {} }]);
    expect(incomplete.choices[0].finish_reason).toBe("stop");
    const failed = await reply(F.OPENAI, "json", "stop", [expectedTool], { native_finish_reason: "network_error" }, 502);
    expect(failed.error.code).toBe("upstream_generation_failed");
    expect((await reply(F.OPENAI, "json", "error", [expectedTool], {}, 502)).error.code).toBe("upstream_generation_failed");
  });
});
