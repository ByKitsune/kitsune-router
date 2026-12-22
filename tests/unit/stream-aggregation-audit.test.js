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
  async function reply(sourceFormat, transport, finish_reason = "stop", calls = [expectedTool], extra = {}) {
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
    expect(result.response.status).toBe(200);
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
    const transform = createSSEStream({ mode: "translate", targetFormat: F.OPENAI, sourceFormat: F.CLAUDE, model: "wire-model" });
    const raw = await new Response(source(wire(chunks)).pipeThrough(transform)).text();
    const events = raw.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
    expect(events.filter(event => event.type === "message_delta")).toMatchObject([{ delta: { stop_reason: "tool_use" } }]);
    expect(events.filter(event => event.type === "message_stop")).toHaveLength(1);
  });

  it.each([["length", "max_tokens"], ["content_filter", "refusal"]])("preserves an explicit %s", async (reason, expected) => {
    expect((await reply(F.CLAUDE, "forced", reason)).stop_reason).toBe(expected);
  });

  it("does not promote incomplete calls or provider failures", async () => {
    const incomplete = await reply(F.OPENAI, "json", "stop", [expectedTool, { id: "unresolved", function: {} }]);
    expect(incomplete.choices[0].finish_reason).toBe("stop");
    const failed = await reply(F.OPENAI, "json", "stop", [expectedTool], { native_finish_reason: "network_error" });
    expect(failed.choices[0].finish_reason).toBe("stop");
    expect((await reply(F.OPENAI, "json", "error")).choices[0].finish_reason).toBe("error");
  });
});
