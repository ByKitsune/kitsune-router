import { beforeEach, describe, expect, it, vi } from "vitest";
import { FORMATS as F } from "open-sse/translator/formats.js";
import { translateRequest } from "open-sse/translator/index.js";
import { createSSEStream } from "open-sse/utils/stream.js";
import { createResponsesApiTransformStream } from "open-sse/transformer/responsesTransformer.js";
import { handleNonStreamingResponse, translateNonStreamingResponse } from "open-sse/handlers/chatCore/nonStreamingHandler.js";
import { handleForcedSSEToJson } from "open-sse/handlers/chatCore/sseToJsonHandler.js";
import { buildOnStreamComplete } from "open-sse/handlers/chatCore/streamingHandler.js";
import { enqueueRequestUsage } from "@/lib/usageDb.js";

vi.mock("@/lib/usageDb.js", () => ({
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
  appendRequestLog: async () => {}, saveRequestDetail: async () => {}, trackPendingRequest() {},
}));
beforeEach(() => vi.clearAllMocks());

const chat = F.OPENAI;
const responses = F.OPENAI_RESPONSES;
const counts = { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 };
const usage = { input_tokens: 9, output_tokens: 4, total_tokens: 13 };
const trailer = { choices: [], usage: counts };
const chunk = (delta, finish_reason = null) => ({ id: "chatcmpl-bridge", choices: [{ index: 0, delta, finish_reason }] });
const fn = (id, name, args, index) => ({ id, index, function: { name, arguments: args } });
const native = (id, name, args, call_id = `call_${id}`) => ({ type: "function_call", id, call_id, name, arguments: args });
const snapshot = (output, status = "completed") => ({ type: `response.${status}`, response: { id: "resp_bridge", object: "response", status, output, usage } });
const event = value => `${value.type ? `event: ${value.type}\r\n` : ""}data: ${JSON.stringify(value)}\r\n\r\n`;
const upstream = values => new Response(values.map(event).join("") + "data: [DONE]", { headers: { "content-type": "text/event-stream" } });
const parse = wire => wire.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
const calls = values => values.flatMap(value => value.choices || []).flatMap(choice => choice.delta.tool_calls || []);
const ofType = (values, type) => values.filter(value => value.type === type);
const context = (targetFormat, sourceFormat) => ({
  provider: "offline", model: "fixture", targetFormat, sourceFormat, body: {}, requestStartTime: Date.now(),
  reqLogger: { logProviderResponse() {}, logConvertedResponse() {} }, appendLog() {},
});

async function stream(values, targetFormat = chat, sourceFormat = responses, options = {}) {
  const ctx = context(targetFormat, sourceFormat);
  const complete = vi.fn(buildOnStreamComplete(ctx).onStreamComplete);
  const transform = createSSEStream({ targetFormat, sourceFormat, onStreamComplete: complete, ...options });
  const wire = await new Response(upstream(values).body.pipeThrough(transform)).text();
  expect(complete).toHaveBeenCalledOnce();
  const [content, measured, , meta] = complete.mock.calls[0];
  const events = parse(wire);
  if (sourceFormat === responses) {
    expect(events.map(value => value.sequence_number)).toEqual(events.map((_, i) => i));
    expect(wire.match(/^event: .+$/gm)).toEqual(events.map(value => `event: ${value.type}`));
  }
  return { events, content, measured, meta, wire };
}

function expectReceipt(status) {
  expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    status, tokens: expect.objectContaining(counts),
  }));
}

async function buffered(mode, target, source, payload, customToolNames) {
  const handler = mode === "forced" ? handleForcedSSEToJson : handleNonStreamingResponse;
  const providerResponse = mode === "json" ? Response.json(payload) : upstream(payload);
  const onRequestSuccess = vi.fn();
  const result = await handler({ ...context(target, source), providerResponse, stream: false, customToolNames, onRequestSuccess });
  return { ...result, json: await result.response.json(), onRequestSuccess };
}

const literal = '{"input":"literal, not an envelope"}\n二';
const custom = input => ({ index: 0, id: "call_free", type: "custom", custom: { name: "edit", input } });

describe("Chat to Responses tool handoff", () => {
  it("keeps literal native custom input incremental, even when it looks like JSON", async () => {
    const { events, meta } = await stream([
      chunk({ tool_calls: [custom(literal.slice(0, 8))] }),
      chunk({ tool_calls: [{ index: 0, custom: { input: literal.slice(8) } }] }, "tool_calls"), trailer,
    ], chat, responses, { customToolNames: ["edit"] });
    expect(meta.failed).toBe(false);
    expect(ofType(events, "response.custom_tool_call_input.delta").map(e => e.delta)).toEqual([literal.slice(0, 8), literal.slice(8)]);
    expect(ofType(events, "response.custom_tool_call_input.done")).toMatchObject([{ item_id: "ctc_call_free", input: literal }]);
    expect(events.at(-1).response.output).toMatchObject([{ type: "custom_tool_call", input: literal, name: "edit", status: "completed" }]);
    expectReceipt("ok");
  });

  it("keeps interleaved indexless calls owned by provider ID with one immutable name and slot per call", async () => {
    const { events } = await stream([
      chunk({ tool_calls: [fn("one", "read", '{"x":'), fn("two", "read", '{"x":')] }),
      chunk({ tool_calls: [fn("two", undefined, "2}")] }), chunk({ tool_calls: [fn("one", undefined, "1}")] }, "tool_calls"), trailer,
    ]);
    expect(ofType(events, "response.function_call_arguments.done")).toMatchObject([
      { item_id: "fc_one", output_index: 0, name: "read", arguments: '{"x":1}' },
      { item_id: "fc_two", output_index: 1, name: "read", arguments: '{"x":2}' },
    ]);
    const done = ofType(events, "response.output_item.done");
    expect(events.at(-1).response.output).toEqual(done.map(e => e.item));
    for (const { output_index, item } of done) {
      const fragments = ofType(events, "response.function_call_arguments.delta").filter(e => e.output_index === output_index);
      expect(fragments.every(e => e.item_id === item.id)).toBe(true);
      expect(fragments.map(e => e.delta).join("")).toBe(item.arguments);
    }
  });

  it("holds valid siblings across an early finish until the interrupted argument resumes or is refused", async () => {
    const { events } = await stream([
      chunk({ tool_calls: [fn("ok", "one", "{}", 0), fn("late", "two", "{", 7)] }, "tool_calls"),
      { choices: [], usage: { prompt_tokens: 9 } },
      chunk({ refusal: "Declined", tool_calls: [fn(undefined, undefined, "}", 7)] }, "content_filter"), trailer,
    ]);
    expect(ofType(events, "response.output_item.done").map(e => e.item.status)).toEqual(["incomplete", "incomplete", "incomplete"]);
    expect(events.at(-1)).toMatchObject({ type: "response.incomplete", response: {
      incomplete_details: { reason: "content_filter" }, usage, output: [
        { arguments: "{}" }, { arguments: "{}" }, { content: [{ type: "refusal", refusal: "Declined" }] },
      ],
    } });
  });

  it.each([
    [fn("broken", "read", '{"x":', 0)], [fn("broken", "read", "{} trailing", 0)],
    [fn("broken", "read", "[]", 0)], [fn("broken", "read", "", 0)], [fn("broken", "", "{}", 0)], [fn("broken", " ", "{}", 0)],
    [fn("broken", "edit", '{"input":42}', 0)], [fn("broken", "lo", "{}", 0)],
  ])("never commits malformed or ambiguous tool %j, including during EOF flush", async bad => {
    const { events, meta } = await stream([
      chunk({ content: "Before" }), chunk({ tool_calls: [fn("other", "ping", "{}", 9), bad] }, "tool_calls"), trailer,
    ], chat, responses, { customToolNames: ["edit"], body: { tools: [{ type: "function", name: "lookup" }] } });
    expect(events.at(-1)).toMatchObject({ type: "response.failed", response: { error: { code: "malformed_function_call" } } });
    expect(events.some(e => e.type === "response.completed" || e.item?.type === "function_call" && e.item.status === "completed")).toBe(false);
    expect(meta).toMatchObject({ failed: true, status: 502 });
    expectReceipt("error");
  });

  it("reuses the first unsent sequence number when a late error replaces a held completion", async () => {
    const { events, meta } = await stream([
      { ...chunk({ content: "Before" }, "stop"), usage: counts },
      { error: { type: "server_error", code: "upstream_error", message: "Unavailable" } },
    ]);
    expect(events.at(-1)).toMatchObject({ type: "response.failed", response: { error: { message: "Unavailable" } } });
    expect(ofType(events, "response.completed")).toEqual([]);
    expect(meta.failed).toBe(true);
    expectReceipt("error");
  });

  it("projects a complete Chat message carried by a compatible SSE frame rather than dropping its content", async () => {
    const { events } = await stream([{ object: "chat.completion", model: "model", usage: counts, choices: [{
      index: 0, message: { role: "assistant", reasoning: "Plan", content: "Answer" }, finish_reason: "stop",
    }] }]);
    expect(events.at(-1).response).toMatchObject({
      model: "model", usage, output: [{ summary: [{ text: "Plan" }] }, { content: [{ text: "Answer" }] }],
    });
    expectReceipt("ok");
  });

  it("does not announce tools from a multiplexed sibling when the primary choice is present", async () => {
    const choice = (index, id) => ({ index, delta: { tool_calls: [fn(id, "lookup", "{}", 0)] }, finish_reason: "tool_calls" });
    const { events } = await stream([{ choices: [choice(1, "sibling"), choice(0, "primary")] }, trailer]);
    expect(events.at(-1).response.output).toMatchObject([{ call_id: "primary", name: "lookup" }]);
  });

  it("never pairs an index-less anonymous fragment with another call", async () => {
    const { events, meta } = await stream([
      chunk({ tool_calls: [fn("known", "lookup", "{", 0)] }),
      chunk({ tool_calls: [fn(undefined, undefined, "}")] }, "tool_calls"),
    ]);
    expect(meta.failed).toBe(true);
    expect(events.at(-1).response.error.code).toBe("malformed_function_call");
    expect(ofType(events, "response.function_call_arguments.done")).toEqual([]);
  });
});

describe.each(["json", "sse", "forced"])("buffered %s output", mode => {
  const fromChat = (message, finish = "tool_calls") => buffered(mode, chat, responses,
    mode === "json" ? { choices: [{ index: 0, message, finish_reason: finish }], usage: counts }
      : [chunk(message, finish), trailer], ["edit"]);
  const fromResponses = item => buffered(mode, responses, chat,
    mode === "json" ? snapshot([item]).response : [snapshot([item])]);

  it("keeps a custom string and issues an execution ID for an otherwise complete idless Chat function", async () => {
    const { json, success } = await fromChat({ tool_calls: [custom(literal), fn(undefined, "lookup", "{}", 1)] });
    expect(success).toBe(true);
    expect(json.output).toMatchObject([
      { type: "custom_tool_call", name: "edit", input: literal, call_id: "call_free" },
      { type: "function_call", name: "lookup", arguments: "{}", call_id: expect.stringMatching(/^call_.+/) },
    ]);
    expect(json.output[1].id).toBe(`fc_${json.output[1].call_id}`);
    expectReceipt("ok");
  });

  it.each(["empty name", "invalid function", "invalid custom", "invalid native"])("rejects a billed %s exactly once before publishing success", async kind => {
    const bad = kind === "invalid custom" ? fn("bad", "edit", '{"input":7}', 0)
      : kind === "invalid function" ? fn("bad", "read", '{} private-suffix', 0) : fn("bad", "", "{}", 0);
    const { json, onRequestSuccess, response, success } = kind === "invalid native"
      ? await fromResponses(native("bad", "read", '{"value":"private-suffix"')) : await fromChat({ tool_calls: [bad] });
    expect(success).toBe(false);
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(json.error.code).toBe("malformed_function_call");
    expect(JSON.stringify(json)).not.toContain("private-suffix");
    expect(onRequestSuccess).not.toHaveBeenCalled();
    expectReceipt("error");
  });

  it("keeps split inline thinking separate and marks only the truncated output incomplete", async () => {
    const { json } = await fromChat({ content: "Before<thinking>Check</thinking>Answer" }, "length");
    expect(json.id).toMatch(/^resp_.+/);
    expect(json.output.map(item => item.id)).toEqual([`msg_${json.id}_0`, `rs_${json.id}_1`, `msg_${json.id}_2`]);
    expect(json).toMatchObject({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [
      { status: "completed", content: [{ text: "Before" }] },
      { status: "completed", summary: [{ text: "Check" }] },
      { status: "incomplete", content: [{ text: "Answer" }] },
    ] });
  });

  it("does not return a successful empty turn when a tool finish has no call", async () => {
    const { json, success } = await fromChat({ tool_calls: [] });
    expect(success).toBe(false);
    expect(json.error.code).toBe("malformed_function_call");
    expectReceipt("error");
  });

  it.each([
    { status: "incomplete" }, { status: "in_progress" }, { status: "failed" }, { status: "cancelled" },
    { status: "queued" }, { call_id: null }, { arguments: "" }, { name: " " },
  ])("does not promote an unfinished or unidentified native function %j in a completed response", async fields => {
    const { json, response } = await fromResponses({ ...native("bad", "read", "{}"), ...fields });
    expect(response.status).toBe(502);
    expect(json.error.code).toBe("malformed_function_call");
    expect(json).not.toHaveProperty("choices");
    expectReceipt("error");
  });

  it("preserves partial text without turning an explicitly interrupted tool into a Chat invocation", async () => {
    const partial = snapshot([
      { type: "message", content: [{ type: "output_text", text: "Progress" }] },
      { type: "function_call", id: "fc_partial", status: "incomplete", arguments: "{" },
    ], "incomplete");
    partial.response.incomplete_details = { reason: "max_output_tokens" };
    const { json } = await buffered(mode, responses, chat, mode === "json" ? partial.response : [partial]);
    expect(json.choices[0]).toMatchObject({ finish_reason: "length", message: { content: "Progress" } });
    expect(json.choices[0].message).not.toHaveProperty("tool_calls");
    expectReceipt("ok");
  });
});

describe("Responses to Chat deferred identity", () => {
  it.each([chat, F.CLAUDE])("pairs sparse calls, done-only snapshots and late names without duplicating argument bytes for %s", async client => {
    const first = native("fc_1", "lookup", '{ "x": 1.00 }', "same");
    const second = native("same", "lookup", '{"x":2}', "call_two");
    const { events, meta } = await stream([
      { type: "response.output_item.added", output_index: 5, item: { ...first, name: "", arguments: "", call_id: undefined } },
      { type: "response.output_item.added", output_index: 7, item: { ...second, arguments: "" } },
      { type: "response.function_call_arguments.delta", item_id: first.id, delta: '{ "x":' },
      { type: "response.function_call_arguments.done", item_id: first.id, arguments: first.arguments },
      { type: "response.function_call_arguments.done", call_id: second.call_id, arguments: second.arguments },
      { type: "response.output_item.done", output_index: 5, item: { ...first, arguments: null } },
      snapshot([first, second]),
    ], responses, client);
    expect(meta.failed).toBe(false);
    const starts = client === chat ? calls(events).filter(call => call.id)
      : ofType(events, "content_block_start").map(e => ({ index: e.index, ...e.content_block }));
    expect(starts.map(call => call.id)).toEqual([second.call_id, first.call_id]);
    for (const start of starts) {
      expect(start.function?.name ?? start.name).toBe("lookup");
      const fragments = client === chat ? calls(events).filter(call => call.index === start.index).map(call => call.function.arguments)
        : ofType(events, "content_block_delta").filter(e => e.index === start.index).map(e => e.delta.partial_json);
      expect(fragments.join("")).toBe(start.id === first.call_id ? first.arguments : second.arguments);
    }
    expectReceipt("ok");
  });

  it.each([true, false])("handles a nonempty argument opener followed by %s suffix-only deltas and an authoritative snapshot", async suffixOnly => {
    const call = native("fc_open", "lookup", '{"value":"two"}');
    const { events } = await stream([
      { type: "response.output_item.added", output_index: 0, item: { ...call, arguments: '{"value":' } },
      { type: "response.function_call_arguments.delta", item_id: call.id, delta: suffixOnly ? '"two"}' : call.arguments },
      { type: "response.function_call_arguments.done", item_id: call.id, arguments: call.arguments },
      snapshot([call]),
    ], responses, chat);
    expect(calls(events).map(tool => tool.function.arguments).join("")).toBe(call.arguments);
    expect(events.at(-1).choices[0].finish_reason).toBe("tool_calls");
  });

  it("keeps a literal custom argument prefix and its snapshot as one JSON input", async () => {
    const item = { id: "ctc_name", call_id: "call_name", type: "custom_tool_call", name: "edit", input: literal };
    const { events } = await stream([
      { type: "response.output_item.added", output_index: 2, item: { ...item, input: literal.slice(0, 8) } },
      { type: "response.custom_tool_call_input.delta", item_id: item.id, delta: literal.slice(8) },
      { type: "response.custom_tool_call_input.done", item_id: item.id, input: literal },
      snapshot([item]),
    ], responses, chat);
    expect(JSON.parse(calls(events).map(tool => tool.function.arguments).join(""))).toEqual({ input: literal });
  });

  it("adopts keyed early fragments only after the matching item and name are established", async () => {
    const { events } = await stream([
      { type: "response.function_call_arguments.delta", item_id: "fc_2", output_index: 4, delta: "{" },
      { type: "response.output_item.added", output_index: 4, item: native("fc_2", "", "") },
      { type: "response.function_call_arguments.done", item_id: "fc_2", name: "lookup", arguments: "{}" }, snapshot([]),
    ], responses, chat);
    expect(calls(events)).toEqual([
      { index: 0, id: "call_fc_2", type: "function", function: { name: "lookup", arguments: "" } },
      { index: 0, function: { arguments: "{}" } },
    ]);
    expect(events.at(-1).choices[0].finish_reason).toBe("tool_calls");
  });

  it.each(["nameless", "orphan", "nested", "truncated", "placeholder"])("does not manufacture tool success from a %s call", async kind => {
    const item = native("fc_x", kind === "nameless" ? "" : "lookup", "");
    const { events, meta } = await stream([
      ...(kind === "orphan" || kind === "nested" ? [] : [{ type: "response.output_item.added", item, output_index: 2 }]),
      ...(kind === "placeholder" ? [] : [{ type: "response.function_call_arguments.delta", item_id: item.id,
        ...(kind === "nested" && { item }), delta: kind === "truncated" ? "{" : "{}" }]),
      snapshot([]),
    ], responses, chat);
    expect(events.at(-1).error.code).toBe("malformed_function_call");
    expect(events.some(e => e.choices?.[0].finish_reason === "tool_calls")).toBe(false);
    expect(calls(events).every(call => !call.id || call.function.name === "lookup")).toBe(true);
    expect(meta.failed).toBe(true);
    expectReceipt("error");
  });

  it.each([chat, F.CLAUDE])("rejects a malformed terminal-only custom call on the live %s stream before any tool start", async client => {
    const { events, meta, wire } = await stream([snapshot([{
      type: "custom_tool_call", id: "ctc_err", call_id: "call_err", name: "edit", input: { debug: "private-input" },
    }])], responses, client);
    expect(events).toMatchObject([{ error: { code: "malformed_function_call" } }]);
    expect(meta).toMatchObject({ failed: true, status: 502 });
    expect(wire).not.toMatch(/message_stop|content_block_start|private-input|tool_calls/);
    expectReceipt("error");
  });

  it.each([{ status: "in_progress" }, { status: "queued" }, { status: "cancelled" }, { status: "failed" }, { call_id: null }])(
    "rejects a claimed successful terminal that contains an unusable native call %j", async fields => {
      const { events, meta } = await stream([snapshot([{ ...native("fc_1", "read", "{}"), ...fields }])], responses, chat);
      expect(events).toMatchObject([{ error: { code: "malformed_function_call" } }]);
      expect(calls(events)).toEqual([]);
      expect(meta.failed).toBe(true);
      expectReceipt("error");
    },
  );

  it("does not silently complete an unowned argument-only stream", async () => {
    const { events } = await stream([
      { type: "response.function_call_arguments.delta", delta: "{}" }, snapshot([]),
    ], responses, chat);
    expect(events.at(-1).error.code).toBe("malformed_function_call");
    expect(calls(events)).toEqual([]);
    expectReceipt("error");
  });

  it("does not attach a fragment whose item ID and output index identify different calls", async () => {
    const { events, wire } = await stream([
      { type: "response.output_item.added", output_index: 2, item: native("a", "read", "") },
      { type: "response.output_item.added", output_index: 3, item: native("b", "read", "") },
      { type: "response.function_call_arguments.delta", output_index: 2, item_id: "b", delta: '{"wrong-owner":true}' },
      snapshot([]),
    ], responses, chat);
    expect(events.at(-1).error.code).toBe("malformed_function_call");
    expect(wire).not.toContain("wrong-owner");
  });
});

describe("paused Claude search turns", () => {
  const text = { type: "text", text: "Checking sources." };
  const search = { type: "server_tool_use", name: "web_search", id: "srvtoolu_fixture", input: { query: "fixture" } };
  const message = { id: "msg_pause", role: "assistant", type: "message", model: "fixture", content: [text, search], stop_reason: "pause_turn", usage };
  const frames = [
    { type: "message_start", message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 9, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: text }, { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: search }, { type: "content_block_stop", index: 1 },
    { type: "message_delta", delta: { stop_reason: "pause_turn" }, usage: { output_tokens: 4 } }, { type: "message_stop" },
  ];

  it.each(["json", "sse", "forced", "live"])("reports an honest incomplete Responses turn without a fabricated cap or tool in %s", async mode => {
    let response;
    if (mode === "live") {
      const { events, meta } = await stream(frames, F.CLAUDE, responses);
      expect(meta.failed).toBe(false);
      expect(events.at(-1).type).toBe("response.incomplete");
      expect(ofType(events, "response.completed")).toEqual([]);
      response = events.at(-1).response;
    } else {
      response = (await buffered(mode, F.CLAUDE, responses, mode === "json" ? message : frames)).json;
    }
    expect(response).toMatchObject({ status: "incomplete", incomplete_details: null, error: null,
      output: [{ type: "message", status: "incomplete", content: [{ text: text.text }] }], usage });
    expect(JSON.stringify(response)).not.toMatch(/srvtoolu_|tool_call|final_answer|max_output_tokens/);
    expectReceipt("ok");
  });

  it("leaves native Messages pause and ordinary Chat stop semantics alone", async () => {
    expect(translateNonStreamingResponse(message, F.CLAUDE, F.CLAUDE)).toBe(message);
    expect(translateNonStreamingResponse(message, F.CLAUDE, chat).choices[0].finish_reason).toBe("stop");
    const { events } = await stream(frames, F.CLAUDE, chat);
    expect(events.at(-1).choices[0].finish_reason).toBe("stop");
  });
});

it("retains the first supplied model even when it arrives only on the usage trailer", async () => {
  const { events } = await stream([chunk({ content: "Answer" }, "stop"), { ...trailer, model: "late-model" }]);
  expect(events.at(-1).response).toMatchObject({ model: "late-model", usage });
});

it("preserves scoped custom metadata on an array of request-local declarations", () => {
  const request = translateRequest(responses, chat, "fixture", { input: "edit",
    tools: [{ type: "namespace", name: "files", tools: [{ type: "custom", name: "edit" }] }],
  }, false);
  const tool = fn("call_edit", request.tools[0].function.name, JSON.stringify({ input: literal }));
  const result = translateNonStreamingResponse({
    choices: [{ index: 0, finish_reason: "tool_calls", message: { tool_calls: [tool] } }],
  }, chat, responses, request._customToolNames);
  expect(result.output).toMatchObject([{ type: "custom_tool_call", input: literal, name: "edit", namespace: "files" }]);
});

it.each([undefined, "public-alias"])("preserves the legacy transformer's model and fragmented custom-tool identity (route %s)", async responseModel => {
  const frames = [
    { ...chunk({ tool_calls: [fn("id", "wire", "", 0)] }), model: "upstream" },
    chunk({ tool_calls: [fn(undefined, "_alias", JSON.stringify({ input: literal }), 0)] }, "tool_calls"), trailer,
  ];
  const transform = createResponsesApiTransformStream(null, {
    responseModel, customToolNames: ["edit"], toolNameMap: new Map([["wire_alias", "edit"]]),
    wireToolNames: new Set(["wire_alias", "read"]),
  });
  const events = parse(await new Response(upstream(frames).body.pipeThrough(transform)).text());
  const lifecycle = events.filter(e => e.response);
  expect(lifecycle.map(e => e.type)).toEqual(["response.created", "response.in_progress", "response.completed"]);
  expect(lifecycle.map(e => e.response.model)).toEqual(Array(3).fill(responseModel || "upstream"));
  expect(lifecycle.at(-1).response).toMatchObject({ usage, output: [{ type: "custom_tool_call", name: "edit", input: literal }] });
});

it.each([chat, F.CLAUDE])("separates explicitly opened summary paragraphs once, before the first visible token for %s", async client => {
  const item = { type: "reasoning", id: "rs_select", summary: ["Plan.", "", "Result."].map(text => ({ type: "summary_text", text })) };
  const eventsIn = [{ type: "response.output_item.added", output_index: 0, item: { ...item, summary: [] } }];
  for (const [summary_index, part] of item.summary.entries()) {
    eventsIn.push({ type: "response.reasoning_summary_part.added", summary_index, part: { type: "summary_text", text: "" } });
    if (part.text) eventsIn.push({ type: "response.reasoning_summary_text.delta", delta: part.text.slice(0, 2) });
    eventsIn.push({ type: "response.reasoning_summary_part.done", summary_index, part });
  }
  const { events, content } = await stream([...eventsIn, snapshot([item])], responses, client);
  const thinking = client === chat ? events.map(e => e.choices[0].delta.reasoning_content)
    : events.map(e => e.delta?.thinking);
  expect(thinking.filter(Boolean)).toEqual(["Pl", "an.", "\n\nRe", "sult."]);
  expect(content.thinking).toBe("Plan.\n\nResult.");
});

it.each(["think", "thinking"])("separates <%s> across single-character Chat deltas and preserves incomplete literal markup", async tag => {
  const text = `Before<${tag}>Plan</${tag}>After<thinking_mode><thi`;
  const input = [...text].map(content => chunk({ content, tool_calls: [] }));
  const wire = await new Response(upstream([...input, chunk({}, "length"), trailer]).body.pipeThrough(createResponsesApiTransformStream())).text();
  const events = parse(wire);
  expect(events.map(e => e.sequence_number)).toEqual(events.map((_, i) => i));
  expect(ofType(events, "response.output_text.delta").map(e => e.delta).join("")).toBe("BeforeAfter<thinking_mode><thi");
  expect(ofType(events, "response.reasoning_summary_text.delta").map(e => e.delta).join("")).toBe("Plan");
  expect(events.at(-1)).toMatchObject({ type: "response.incomplete", response: { output: [
    { status: "completed", content: [{ text: "Before" }] }, { status: "completed", summary: [{ text: "Plan" }] },
    { status: "incomplete", content: [{ text: "After<thinking_mode><thi" }] },
  ] } });
});

it("links an anonymous text prefix to the first identified nonzero message without replaying its text", async () => {
  const reasoning = { type: "reasoning", id: "rs_initial", summary: [] };
  const message = { type: "message", id: "msg_later", content: [{ type: "output_text", text: "Hello!" }] };
  const { content, events } = await stream([
    { type: "response.output_item.done", item: reasoning, output_index: 0 },
    { type: "response.output_text.delta", delta: "Hello" },
    { type: "response.output_item.done", item: message, output_index: 1 },
    snapshot([reasoning, message]),
  ], responses, chat);
  expect(content.content).toBe("Hello!");
  expect(events.map(e => e.choices[0].delta.content || "").join("")).toBe("Hello!");
});

it("keeps populated part openers and attributes later indexless deltas to the one active nonzero part", async () => {
  const reasoning = { type: "reasoning", id: "rs_plan", encrypted_content: "opaque", summary: [
    { type: "summary_text", text: "First." }, { type: "summary_text", text: "Next!" },
  ] };
  const message = { type: "message", id: "msg_answer", content: [
    { type: "output_text", text: "Before." }, { type: "output_text", text: "After!" },
  ] };
  const { events, content, wire } = await stream([
    { type: "response.output_item.added", output_index: 0, item: { ...reasoning, summary: [reasoning.summary[0]] } },
    { type: "response.reasoning_summary_part.added", item_id: reasoning.id, summary_index: 1, part: { type: "summary_text", text: "Ne" } },
    { type: "response.reasoning_summary_text.delta", delta: "xt" },
    { type: "response.reasoning_summary_part.done", item_id: reasoning.id, summary_index: 1, part: reasoning.summary[1] },
    { type: "response.output_item.added", output_index: 1, item: { ...message, content: [message.content[0]] } },
    { type: "response.content_part.added", item_id: message.id, content_index: 1, part: { type: "output_text", text: "Af" } },
    { type: "response.output_text.delta", delta: "ter" },
    { type: "response.content_part.done", output_index: 1, content_index: 1, part: message.content[1] },
    snapshot([reasoning, message]),
  ], responses, chat);
  const deltas = events.map(e => e.choices[0].delta);
  expect(deltas.map(d => d.reasoning_content || d.content).filter(Boolean)).toEqual(["First.", "\n\nNe", "xt", "!", "Before.", "Af", "ter", "!"]);
  expect(content).toMatchObject({ thinking: "First.\n\nNext!", content: "Before.After!" });
  expect(wire).not.toContain("opaque");
});
