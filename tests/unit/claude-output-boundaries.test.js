import { beforeEach, describe, expect, it, vi } from "vitest";
import { enqueueRequestUsage } from "@/lib/usageDb.js";
import { handleNonStreamingResponse } from "open-sse/handlers/chatCore/nonStreamingHandler.js";
import { handleForcedSSEToJson, responsesJsonToClaudeMessage } from "open-sse/handlers/chatCore/sseToJsonHandler.js";
import { buildOnStreamComplete } from "open-sse/handlers/chatCore/streamingHandler.js";
import { initState, translateResponse } from "open-sse/translator/index.js";
import { FORMATS as F } from "open-sse/translator/formats.js";
import { createSSEStream } from "open-sse/utils/stream.js";

vi.mock("@/lib/usageDb.js", () => ({
  enqueueRequestUsage: vi.fn(async ({ eventId }) => ({ accepted: true, eventId })),
  appendRequestLog: async () => {}, saveRequestDetail: async () => {}, trackPendingRequest() {},
}));
beforeEach(() => vi.clearAllMocks());

const usage = { prompt_tokens: 13, completion_tokens: 7, total_tokens: 20, prompt_tokens_details: { cached_tokens: 4 } };
const messagesUsage = { input_tokens: 9, cache_read_input_tokens: 4, output_tokens: 7 };
const early = { prompt_tokens: 13, completion_tokens: 1, total_tokens: 14 };
const chat = (delta, finish_reason = null, report = early) => ({ choices: [{ index: 0, delta, finish_reason }], usage: report });
const call = (name, args, id = "call_first") => ({ id, type: "function", function: { name, arguments: args } });
const custom = input => ({ id: "call_free", type: "custom", custom: { name: "freeform", input } });
const fn = (index, value) => ({ index, function: { name: null, arguments: value } });
const meter = status => expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
  status, eventId: "event-fixture", tokens: expect.objectContaining({ prompt_tokens: 13, completion_tokens: 7, cached_tokens: 4 }),
}));
const begin = { type: "message_start", message: { id: "msg_fixture", type: "message", role: "assistant", content: [],
  usage: { ...messagesUsage, output_tokens: 1 } } };
const block = (index, content_block) => ({ type: "content_block_start", index, content_block });
const fragment = (index, partial_json) => ({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json } });
const close = index => ({ type: "content_block_stop", index });
const finish = stop_reason => ({ type: "message_delta", delta: { stop_reason }, usage: { output_tokens: 7 } });
const stop = { type: "message_stop" };
const text = { type: "text", text: "Partial answer." };
const nativeTool = { type: "tool_use", id: "toolu_a", name: "inspect", input: {} };

async function serve(mode, payload, targetFormat = F.OPENAI, sourceFormat = targetFormat === F.OPENAI ? F.CLAUDE : F.OPENAI) {
  const providerResponse = mode === "json" ? Response.json(payload) : new Response(
    payload.map(event => `${event.type ? `event: ${event.type}\n` : ""}data: ${JSON.stringify(event)}\n\n`).join("") +
      (targetFormat === F.OPENAI ? "data: [DONE]\n\n" : ""), { headers: { "content-type": "text/event-stream" } });
  const ctx = {
    providerResponse, provider: "fixture", model: "offline", targetFormat, sourceFormat, usageEventId: "event-fixture",
    requestStartTime: Date.now(), body: { model: "offline", messages: [] }, stream: mode === "live", appendLog() {},
    reqLogger: { logProviderResponse() {}, logConvertedResponse() {} }, onRequestSuccess: vi.fn(), onStreamFailed: vi.fn(),
  };
  if (mode === "live") {
    const onStreamComplete = vi.fn(buildOnStreamComplete(ctx).onStreamComplete);
    const stream = createSSEStream({ ...ctx, onStreamComplete });
    const raw = await new Response(providerResponse.body.pipeThrough(stream)).text();
    const events = raw.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
    expect(onStreamComplete).toHaveBeenCalledOnce();
    const status = onStreamComplete.mock.calls[0][3];
    return { ...ctx, raw, events, status: status.failed ? status.status : 200 };
  }
  const handler = mode === "forced" ? handleForcedSSEToJson : handleNonStreamingResponse;
  const { response } = await handler(ctx);
  const json = await response.json();
  return { ...ctx, json, response, status: response.status };
}

function chatReply(mode, calls, finish = "tool_calls", content = text.text) {
  return serve(mode, mode === "json" ? { choices: [{ message: { content, tool_calls: calls }, finish_reason: finish }], usage }
    : [chat({ content }), chat({ tool_calls: calls.map((item, index) => ({ index, ...item })) }), chat({}, finish), { choices: [], usage }]);
}

function assertFailure(reply, code, status = 502) {
  expect(reply.status).toBe(status);
  if (reply.events) {
    expect(reply.events.at(-1).error).toMatchObject({ code });
    expect(reply.raw).not.toMatch(/message_stop|"stop_reason":"tool_use"|"finish_reason":"(?:stop|tool_calls)"/);
    if (code === "malformed_function_call") expect(reply.onStreamFailed).not.toHaveBeenCalled();
  } else {
    expect(reply.json.error).toMatchObject({ code });
    expect(reply.response.headers.get("x-should-retry")).toBe("false");
    expect(reply.json.content).toBeUndefined();
  }
  expect(reply.onRequestSuccess).not.toHaveBeenCalled();
  meter("error");
}

// A strict Messages reader has a single active content block, not a map of
// concurrently open calls. Build the delivered object using that contract.
function readMessage(events) {
  expect(events[0].type).toBe("message_start");
  expect(events.at(-1).type).toBe("message_stop");
  expect(events.filter(event => event.type === "message_stop")).toHaveLength(1);
  const content = [];
  let current;
  let args;
  for (const event of events.slice(1, -2)) {
    expect(event.index).toBe(content.length);
    if (event.type === "content_block_start") {
      expect(current).toBeUndefined();
      current = { ...event.content_block };
      args = [];
    } else if (event.type === "content_block_stop") {
      if (current.type === "tool_use") current.input = JSON.parse(args.join(""));
      content.push(current);
      current = undefined;
    } else {
      expect(event.type).toBe("content_block_delta");
      if (current.type === "tool_use") args.push(event.delta.partial_json);
      else current[current.type] += event.delta[current.type];
    }
  }
  expect(current).toBeUndefined();
  expect(events.at(-2).type).toBe("message_delta");
  return { content, ...events.at(-2).delta, usage: events.at(-2).usage };
}

const literal = '{"input":"keep this as text"}\n"quoted"\\path';
const command = { command: `fixture \\"quoted\\" | ${"Ä".repeat(754)} && end` };
const args = JSON.stringify(command);

describe.each(["json", "forced", "live"])("Chat → Messages over %s", mode => {
  it.each([
    ["blank arguments", [call("clock", "")]], ["whitespace arguments", [call("clock", " \n")]],
    ["missing arguments", [call("clock", undefined)]], ["truncated arguments", [call("Bash", '{"command":')]],
    ["truncated Read", [call("Read", '{"file_path":"')]], ["multiple objects", [call("clock", "{}{}")]],
    ["array", [call("clock", "[]")]], ["null", [call("clock", "null")]],
    ["blank name", [call("   ", "{}")]], ["missing name", [call(null, "{}")]],
    ["missing custom input", [custom(undefined)]], ["non-string custom input", [custom({ key: 1 })]],
    ["mixed custom and function", [{ ...custom(literal), function: { name: "other", arguments: "{}" } }]],
    ["missing identity and name", [{ function: { arguments: "{}" } }]], ["no calls", []],
    ["duplicate identity", [call("first", "{}"), call("second", "{}")]],
  ])("rejects %s without a tool success or a second billed attempt", async (_, calls) => {
    const reply = await chatReply(mode, calls);
    assertFailure(reply, "malformed_function_call");
    if (reply.events && calls.length <= 1 && !calls[0]?.function?.arguments?.startsWith("{")) {
      expect(reply.events.some(event => event.content_block?.type === "tool_use")).toBe(false);
    }
  });

  it("keeps explicit empty objects, custom strings and independent calls, with measured usage", async () => {
    const reply = await chatReply(mode, [call("Bash", args), custom(literal), call("clock", "{}", "call_empty")], "stop");
    expect(reply.status).toBe(200);
    const result = reply.json || readMessage(reply.events);
    expect(result).toMatchObject({ content: [text,
      { type: "tool_use", id: "call_first", name: "Bash", input: command },
      { type: "tool_use", id: "call_free", name: "freeform", input: { input: literal } },
      { type: "tool_use", id: "call_empty", name: "clock", input: {} },
    ], stop_reason: "tool_use", usage: messagesUsage });
    expect(reply.onRequestSuccess).toHaveBeenCalledOnce();
    meter("ok");
  });

  it.each([["length", "max_tokens"], ["content_filter", "refusal"]])("preserves %s and partial text instead of completing an invalid tool", async (reason, expected) => {
    const reply = await chatReply(mode, [call("Write", '{"body":"partial')], reason);
    if (reply.events) {
      expect(reply.events.at(-2)).toMatchObject({ type: "message_delta", delta: { stop_reason: expected }, usage: messagesUsage });
      expect(reply.events.filter(event => event.delta?.text).map(event => event.delta.text)).toEqual([text.text]);
      expect(reply.events.at(-1)).toEqual(stop);
    } else expect(reply.json).toMatchObject({ content: [text], stop_reason: expected, usage: messagesUsage });
    meter("ok");
  });

  it("lets a real upstream billing rejection supersede an apparent tool finish", async () => {
    const error = { code: "payment_required", type: "billing_error", status: 402, message: "Payment required", private: "discard-me" };
    const tool_calls = [call("inspect", "")];
    const reply = await serve(mode, mode === "json"
      ? { choices: [{ message: { tool_calls }, finish_reason: "tool_calls", error }], usage }
      : [chat({ tool_calls }, "tool_calls"), { error, usage }]);
    // In-band SSE keeps the actual provider status. Buffered gateway
    // responses expose upstream credit unavailability as 503 by policy.
    if (mode === "live") assertFailure(reply, "payment_required", 402);
    else assertFailure(reply, "insufficient_credits", 503);
    expect(reply.raw || JSON.stringify(reply.json)).not.toContain("discard-me");
  });

  it("applies the same Read compatibility rule on buffered and streamed Messages", async () => {
    const reply = await chatReply(mode, [
      call("Read", '{"file_path":"file.txt","pages":"","offset":"-1","limit":"9999"}'),
      call("Read", '{"file_path":"notes.pdf","pages":"1-4"}', "pdf"),
      call("reader", '{"pages":"","limit":9999}', "literal"),
    ]);
    const { content } = reply.json || readMessage(reply.events);
    expect(content).toMatchObject([text,
      { input: { file_path: "file.txt", offset: 0, limit: 2000 } },
      { input: { file_path: "notes.pdf", pages: "1-4" } },
      { input: { pages: "", limit: 9999 } },
    ]);
    expect(content[1].input).not.toHaveProperty("pages");
    meter("ok");
  });

  it("keeps whitespace around fallback reasoning without duplicating typed text or opaque details", async () => {
    const delta = { reasoning_details: [{ type: "reasoning.encrypted", text: "never-visible" }, { text: "  plan " }],
      content: [{ type: "thinking", thinking: [{ type: "text", text: "next" }] }, text] };
    const reply = await serve(mode, mode === "json" ? { choices: [{ message: delta, finish_reason: "stop" }], usage }
      : [chat({ reasoning: "  " }), chat({ ...delta, reasoning_details: [{ text: "plan " }] }, "stop", usage)]);
    expect((reply.json || readMessage(reply.events)).content).toEqual([{ type: "thinking", thinking: "  plan next" }, text]);
    meter("ok");
  });

  it("drops only all-whitespace thinking, never visible text", async () => {
    const delta = { reasoning: " \t\n", content: "Kept." };
    const reply = await serve(mode, mode === "json" ? { choices: [{ message: delta, finish_reason: "stop" }], usage }
      : [chat({ reasoning: " " }), chat({ reasoning: "\t\n" }), chat({ content: "Kept." }, "stop", usage)]);
    expect((reply.json || readMessage(reply.events)).content).toEqual([{ type: "text", text: "Kept." }]);
  });
});

it.each(["json", "forced", "live"])("removes invalid Read pages only on the exact Responses function via %s", async mode => {
  const args = '{"file_path":"fixture.txt","pages":""}';
  const output = [
    { type: "function_call", id: "fc_1", call_id: "first", name: "Read", arguments: args, status: "completed" },
    { type: "function_call", id: "fc_2", call_id: "second", name: "read", arguments: args, status: "completed" },
    { type: "custom_tool_call", id: "ctc_3", call_id: "third", name: "Read", input: args, status: "completed" },
  ];
  const response = { id: "resp_fixture", object: "response", model: "fixture", status: "completed", output,
    usage: { input_tokens: 13, input_tokens_details: { cached_tokens: 4 }, output_tokens: 7,
      output_tokens_details: { reasoning_tokens: 2 }, total_tokens: 20 } };
  const reply = await serve(mode, mode === "json" ? response : [{ type: "response.completed", response }], F.OPENAI_RESPONSES, F.CLAUDE);
  expect(reply.status).toBe(200);
  const message = reply.json || readMessage(reply.events);
  expect(message.content.map(item => [item.id, item.name, item.input])).toEqual([
    ["first", "Read", { file_path: "fixture.txt" }], ["second", "read", { file_path: "fixture.txt", pages: "" }],
    ["third", "Read", { input: args }],
  ]);
  expect(message.stop_reason).toBe("tool_use");
  expect(message.usage).toMatchObject({ ...messagesUsage, reasoning_tokens: 2 });
  meter("ok");
});

it("does not edit a borrowed Responses argument object", () => {
  const input = Object.freeze({ file_path: "fixture.txt", limit: "7", pages: "" });
  const message = responsesJsonToClaudeMessage({ output: [
    { type: "function_call", call_id: "first", name: "Read", arguments: input },
  ] });
  expect(message.content[0].input).toEqual({ file_path: "fixture.txt", limit: 7 });
  expect(input).toEqual({ file_path: "fixture.txt", limit: "7", pages: "" });
});

describe.each(["forced", "live"])("Chat fragment ownership over %s", mode => {
  it("keeps every delta across provisional finishes, per-event usage, interleaved prose and reversed parallel fragments", async () => {
    const blank = { index: 3, id: null, function: { name: null, arguments: null } };
    const reply = await serve(mode, [
      chat({ tool_calls: [blank, { index: 8, ...call("Bash", "") }] }, "tool_calls"),
      { choices: [], usage: early },
      chat({ tool_calls: [fn(8, args.slice(0, 14)), { index: 2, ...call("clock", "{", "call_next") }] }),
      chat({ content: "between" }),
      chat({ tool_calls: [fn(2, "}"), blank, fn(8, args.slice(14))] }, "tool_calls"),
      chat({ tool_calls: [{ index: 9, ...custom(literal.slice(0, 4)) }] }),
      chat({ tool_calls: [{ index: 9, custom: { input: literal.slice(4) } }] }, "tool_calls"),
      { choices: [], usage },
    ]);
    expect(reply.status).toBe(200);
    expect(reply.json || readMessage(reply.events)).toMatchObject({ stop_reason: "tool_use", usage: messagesUsage, content: [
      { type: "tool_use", name: "Bash", input: command }, { type: "tool_use", name: "clock", input: {} },
      { type: "text", text: "between" }, { type: "tool_use", name: "freeform", input: { input: literal } },
    ] });
    if (reply.events) {
      expect(reply.events.filter(event => event.index === 0 && event.delta?.partial_json).map(event => event.delta.partial_json))
        .toEqual([args.slice(0, 14), args.slice(14)]);
      expect(reply.raw).not.toContain("[DONE]");
    }
    meter("ok");
  });

  it("keeps unindexed self-contained calls separate within and across frames, ignoring an exact repeated snapshot", async () => {
    const paris = call("weather", '{"city":"Paris"}', "call_paris");
    const tokyo = call("weather", '{"city":"Tokyo"}', "call_tokyo");
    const oslo = call("weather", '{"city":"Oslo"}', "call_oslo");
    const reply = await serve(mode, [chat({ tool_calls: [paris, tokyo] }), chat({ tool_calls: [tokyo] }),
      chat({ tool_calls: [oslo] }, "stop"), { choices: [], usage }]);
    expect(reply.status).toBe(200);
    expect(reply.json || readMessage(reply.events)).toMatchObject({ stop_reason: "tool_use", content: [
      { id: "call_paris", input: { city: "Paris" } }, { id: "call_tokyo", input: { city: "Tokyo" } },
      { id: "call_oslo", input: { city: "Oslo" } },
    ] });
    meter("ok");
  });

  it("retains a single unindexed legacy call without capturing an indexed sibling", async () => {
    const reply = await serve(mode, [chat({ tool_calls: [call("first", "{")] }),
      chat({ tool_calls: [{ index: 4, ...call("sibling", "{}", "call_next") }] }),
      chat({ tool_calls: [{ function: { arguments: '"keep":true}' } }] }, "stop", usage)]);
    expect(reply.json || readMessage(reply.events)).toMatchObject({ content: [
      { id: "call_first", input: { keep: true } }, { id: "call_next", input: {} },
    ] });
    meter("ok");
  });

  it("keeps a late real ID and literal custom input after an apparent stop and complete usage frame", async () => {
    const reply = await serve(mode, [
      chat({ tool_calls: [{ index: 3, type: "custom", custom: { name: "freeform", input: "abc" } }] }, "tool_calls"),
      { choices: [], usage: early },
      chat({ tool_calls: [{ index: 3, id: "real", custom: { input: "def" } }] }), { choices: [], usage },
    ]);
    expect(reply.json || readMessage(reply.events)).toMatchObject({ content: [
      { type: "tool_use", id: "real", name: "freeform", input: { input: "abcdef" } },
    ], stop_reason: "tool_use", usage: messagesUsage });
    meter("ok");
  });

  it("never invents an ID when a late length stop cuts off an unowned fragment", async () => {
    const reply = await serve(mode, [
      chat({ content: text.text, tool_calls: [{ index: 0, function: { name: "lookup", arguments: "{" } }] }, "tool_calls"),
      chat({}, "length"), { choices: [], usage },
    ]);
    expect(reply.json || readMessage(reply.events)).toMatchObject({ content: [text], stop_reason: "max_tokens", usage: messagesUsage });
    meter("ok");
  });

  it("does not silently drop a conflicting suffix after an apparently complete tool and usage trailer", async () => {
    const reply = await serve(mode, [chat({ tool_calls: [{ index: 0, ...call("inspect", "{}") }] }, "tool_calls"),
      { choices: [], usage: early }, chat({ tool_calls: [fn(0, "{}")] }), { choices: [], usage }]);
    assertFailure(reply, "malformed_function_call");
    if (reply.events) expect(reply.events.some(event => event.type === "content_block_stop")).toBe(false);
  });

  it("does not attach a changed opaque signature to a repeated call ID", async () => {
    const snapshot = signature => ({ ...call("inspect", "{}"), extra_content: { google: { thought_signature: signature } } });
    const reply = await serve(mode, [chat({ tool_calls: [snapshot("first")] }),
      chat({ tool_calls: [snapshot("other")] }, "stop"), { choices: [], usage }]);
    assertFailure(reply, "malformed_function_call");
  });
});

it("accepts a complete custom call at a genuine Chat sentinel without guessing a missing input", async () => {
  const reply = await serve("live", [chat({ tool_calls: [{ index: 0, ...custom("") }] }, null, usage)]);
  expect(readMessage(reply.events)).toMatchObject({ content: [{ name: "freeform", input: { input: "" } }], stop_reason: "tool_use" });
  meter("ok");
});

it("delivers a real argument prefix immediately, not a premature block close or a hollow opener", () => {
  const state = initState(F.CLAUDE);
  const send = chunk => translateResponse(F.OPENAI, F.CLAUDE, chunk, state);
  const opener = send(chat({ tool_calls: [{ index: 0, ...call("inspect", "") }] }));
  expect(opener.map(event => event.type)).toEqual(["message_start"]);
  const first = send(chat({ tool_calls: [fn(0, '{"q":')] }, "tool_calls"));
  expect(first).toMatchObject([{ type: "content_block_start", content_block: { name: "inspect" } },
    { type: "content_block_delta", delta: { partial_json: '{"q":' } }]);
  expect(send({ choices: [], usage: early })).toEqual([]);
  const last = send(chat({ tool_calls: [fn(0, '"ok"}')] }, "tool_calls", usage));
  expect(last).toMatchObject([{ type: "content_block_delta", delta: { partial_json: '"ok"}' } }]);
  expect(send(null)).toMatchObject([{ type: "content_block_stop" }, { type: "message_delta", usage: messagesUsage }, stop]);
});

describe.each(["json", "forced", "live"])("Claude → Chat over %s", mode => {
  it.each([["missing input", { input: undefined }], ["null input", { input: null }], ["array", { input: [] }],
    ["blank name", { name: " " }], ["missing ID", { id: undefined }]])("rejects %s without inventing {}", async (_, patch) => {
    const tool = { ...nativeTool, ...patch };
    const reply = await serve(mode, mode === "json"
      ? { ...begin.message, content: [text, tool], usage: messagesUsage, stop_reason: "tool_use" }
      : [begin, block(0, text), close(0), block(1, tool), close(1), finish("tool_use"), stop], F.CLAUDE);
    assertFailure(reply, "malformed_function_call");
    if (reply.raw) expect(reply.raw).not.toContain('"arguments":"{}"');
  });

  it("keeps visible reasoning on the canonical Chat channel without forwarding redacted blocks", async () => {
    const reasoning = { type: "thinking", thinking: "Inspect first." };
    const opaque = { type: "redacted_thinking", data: "not-for-chat" };
    const details = { output_tokens_details: { thinking_tokens: 2 } };
    const reply = await serve(mode, mode === "json"
      ? { ...begin.message, content: [reasoning, opaque, text], usage: { ...messagesUsage, ...details }, stop_reason: "end_turn" }
      : [begin, block(0, reasoning), close(0), block(1, opaque), close(1), block(2, text), close(2), finish("end_turn"),
        { type: "message_delta", delta: {}, usage: details }, stop], F.CLAUDE);
    expect((reply.json || reply.events.at(-1)).usage).toMatchObject({
      completion_tokens: 7, completion_tokens_details: { reasoning_tokens: 2 }, total_tokens: 20,
    });
    if (reply.events) {
      expect(reply.events.flatMap(event => event.choices).map(choice => choice.delta.reasoning_content || "").join("")).toBe(reasoning.thinking);
      expect(reply.raw).not.toContain("not-for-chat");
    } else {
      expect(reply.json.choices[0].message).toEqual({ role: "assistant", content: text.text, reasoning_content: reasoning.thinking });
    }
    meter("ok");
  });

  it.each([["model_context_window_exceeded", "length"], ["max_tokens", "length"], ["refusal", "content_filter"]])(
    "keeps the partial answer, measured usage and explicit %s", async (reason, expected) => {
      const tool = { ...nativeTool, input: null };
      const reply = await serve(mode, mode === "json" ? { ...begin.message, content: [text, tool], usage: messagesUsage, stop_reason: reason }
        : [begin, block(0, text), close(0), block(1, tool), fragment(1, '{"x":'), close(1), finish(reason), stop], F.CLAUDE);
      expect(reply.status).toBe(200);
      if (reply.json) expect(reply.json.choices[0]).toMatchObject({ finish_reason: expected, message: { content: text.text } });
      else {
        expect(reply.events.flatMap(event => event.choices).map(choice => choice.delta.content || "").join("")).toBe(text.text);
        expect(reply.events.at(-1)).toMatchObject({ choices: [{ finish_reason: expected }], usage: { prompt_tokens: 13, completion_tokens: 7 } });
      }
      meter("ok");
    });
});

it.each(["live", "forced"])("does not commit a Claude stop reason on EOF without message_stop via %s", async mode => {
  const reply = await serve(mode, [begin, block(0, text), close(0), finish("end_turn")], F.CLAUDE);
  expect(reply.status).toBe(502);
  if (reply.raw) {
    expect(reply.raw).toContain("network_error");
    expect(reply.raw).not.toContain('"finish_reason":"stop"');
  } else {
    expect(reply.json.error.code).toBe("stream_disconnected");
    expect(reply.response.headers.get("x-should-retry")).toBe("false");
  }
  expect(reply.onRequestSuccess).not.toHaveBeenCalled();
  meter("error");
});

it.each(["live", "forced"])("keeps a later native billing error instead of a fabricated successful tool stop via %s", async mode => {
  const reply = await serve(mode, [begin, block(0, nativeTool), fragment(0, "{"), close(0), finish("tool_use"),
    { type: "error", error: { type: "billing_error", status: 402, code: "payment_required", message: "Payment required" } }, stop], F.CLAUDE);
  if (mode === "live") assertFailure(reply, "payment_required", 402);
  else assertFailure(reply, "insufficient_credits", 503);
});

it.each(["live", "forced"])("waits for message_stop and uses dense Chat call indices with exact streamed input via %s", async mode => {
  const chunks = [begin, block(0, text), close(0), block(1, nativeTool), fragment(1, '{"start_line":1,'),
    block(2, { ...nativeTool, id: "toolu_b" }), fragment(2, '{"slot":2}'), close(2), fragment(1, '"end_line":7}'), close(1),
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 2 } },
    { type: "message_delta", delta: {}, usage: { output_tokens: 7 } }, stop];
  const reply = await serve(mode, chunks, F.CLAUDE);
  expect(reply.status).toBe(200);
  const expected = ['{"start_line":1,"end_line":7}', '{"slot":2}'];
  if (reply.events) {
    const choices = reply.events.flatMap(event => event.choices);
    const calls = choices.flatMap(choice => choice.delta.tool_calls || []);
    expect(calls.filter(item => item.id).map(item => [item.index, item.id])).toEqual([[0, "toolu_a"], [1, "toolu_b"]]);
    expect([0, 1].map(index => calls.filter(item => item.index === index).map(item => item.function.arguments).join(""))).toEqual(expected);
    expect(choices.filter(choice => choice.finish_reason).map(choice => choice.finish_reason)).toEqual(["tool_calls"]);
    expect(reply.events.at(-1).usage).toMatchObject({ prompt_tokens: 13, completion_tokens: 7 });
  } else {
    expect(reply.json.choices[0].message.tool_calls.map(item => item.function.arguments)).toEqual(expected);
    expect(reply.json.usage).toMatchObject({ prompt_tokens: 13, completion_tokens: 7 });
  }
  meter("ok");
});

it.each([F.GEMINI, F.ANTIGRAVITY])("does not treat a null %s finish alongside cache usage as a Messages stop", async target => {
  const generation = (parts, finishReason) => ({ candidates: [{ index: 0, content: { role: "model", parts }, finishReason }] });
  const frames = [
    { ...generation([{ text: "Before" }], null),
      cpaUsageMetadata: { promptTokenCount: 13, cachedContentTokenCount: 4, candidatesTokenCount: 1 } },
    generation([{ text: " tools" }], ""),
    { ...generation([{ functionCall: { name: "clock", id: "clock-id", args: {} } }], "MAX_TOKENS"),
      usageMetadata: { candidatesTokenCount: 7, totalTokenCount: 20 } },
  ];
  const reply = await serve("live", target === F.GEMINI ? frames : frames.map(response => ({ response })), target, F.CLAUDE);
  expect(reply.events[0].message.usage).toMatchObject({ input_tokens: 9, cache_read_input_tokens: 4 });
  expect(readMessage(reply.events)).toMatchObject({ content: [
    { type: "text", text: "Before tools" }, { type: "tool_use", id: "clock-id", name: "clock", input: {} },
  ], stop_reason: "max_tokens", usage: messagesUsage });
  expect(reply.events.filter(event => event.delta?.type === "input_json_delta")).toMatchObject([
    { index: 1, delta: { partial_json: "{}" } },
  ]);
  meter("ok");
});

it("keeps a single native text block across Gemini deltas and a trailing opaque thought signature", async () => {
  const record = (parts, reason) => ({ candidates: [{ content: { role: "model", parts }, finishReason: reason }] });
  const reply = await serve("live", [
    record([{ text: "First " }]), record([{ text: "line." }]),
    { ...record([{ text: "", thoughtSignature: "opaque-signature" }], "STOP"),
      usageMetadata: { promptTokenCount: 13, cachedContentTokenCount: 4, candidatesTokenCount: 7, totalTokenCount: 20 } },
  ], F.GEMINI, F.CLAUDE);
  expect(readMessage(reply.events)).toMatchObject({ content: [{ type: "text", text: "First line." }], usage: messagesUsage });
  expect(reply.raw).not.toContain("opaque-signature");
  meter("ok");
});

it.each(["json", "forced", "live"])("sends only complete Claude function objects to Gemini and keeps the real limit via %s", async mode => {
  const complete = { ...nativeTool, input: { slot: 1 } };
  const incomplete = { ...nativeTool, id: "toolu_b", input: null };
  const reply = await serve(mode, mode === "json"
    ? { ...begin.message, content: [text, complete, incomplete], usage: messagesUsage, stop_reason: "max_tokens" }
    : [begin, block(0, text), close(0), block(1, complete), close(1),
      block(2, incomplete), fragment(2, '{"slot":'), close(2), finish("max_tokens"), stop], F.CLAUDE, F.GEMINI);
  expect(reply.status).toBe(200);
  const events = reply.events || [reply.json];
  const candidates = events.flatMap(event => event.candidates);
  expect(candidates.flatMap(candidate => candidate.content.parts)).toEqual([
    { text: text.text }, { functionCall: { id: "toolu_a", name: "inspect", args: { slot: 1 } } },
  ]);
  expect(candidates.filter(candidate => candidate.finishReason).map(candidate => candidate.finishReason)).toEqual(["MAX_TOKENS"]);
  expect(events.at(-1).usageMetadata).toMatchObject({ promptTokenCount: 13, cachedContentTokenCount: 4, candidatesTokenCount: 7 });
  meter("ok");
});

it.each([F.OPENAI, F.CLAUDE])("never completes a malformed Claude input snapshot during forced aggregation to %s", async client => {
  const reply = await serve("forced", [begin, block(0, nativeTool), fragment(0, '{"q":'), close(0), finish("tool_use"), stop], F.CLAUDE, client);
  assertFailure(reply, "malformed_function_call");
});
