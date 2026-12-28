import { beforeEach, describe, expect, it, vi } from "vitest";
import { FORMATS as F } from "open-sse/translator/formats.js";
import { handleNonStreamingResponse, translateNonStreamingResponse } from "open-sse/handlers/chatCore/nonStreamingHandler.js";
import { handleForcedSSEToJson, parseSSEToOpenAIResponse } from "open-sse/handlers/chatCore/sseToJsonHandler.js";
import { createSSEStream } from "open-sse/utils/stream.js";
import { enqueueRequestUsage } from "@/lib/usageDb.js";

vi.mock("@/lib/usageDb.js", () => ({
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
  saveRequestDetail: async () => {}, appendRequestLog: async () => {}, trackPendingRequest() {},
}));
beforeEach(() => { vi.clearAllMocks(); });

const frame = (value, event = value.type) => `${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(value)}\n\n`;
const sse = raw => new Response(raw, { headers: { "content-type": "text/event-stream" } });
const chat = (delta, finish_reason = null) => ({ choices: [{ index: 0, delta, finish_reason }] });
const usage = { input_tokens: 11, output_tokens: 4, total_tokens: 15 };
const options = (providerResponse, sourceFormat, targetFormat) => ({
  providerResponse, sourceFormat, targetFormat, provider: "offline", model: "fixture", body: {}, stream: false,
  requestStartTime: Date.now(), appendLog() {}, reqLogger: { logProviderResponse() {}, logConvertedResponse() {} },
});
async function readJSON(result) {
  expect(result.success).toBe(true);
  expect(result.response.headers.get("content-type")).toContain("application/json");
  return result.response.json();
}

function claudeFrames(stop_details) {
  return [
    { type: "message_start", message: { id: "msg_fixture", usage: { input_tokens: 11, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "Partial." } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "refusal", stop_details }, usage: { output_tokens: 4 } },
    { type: "message_stop" },
  ].map(row => frame(row)).join("");
}

describe("refusal diagnostics on Responses terminals", () => {
  const details = { type: "refusal", category: "frontier_llm", explanation: "Blocked by safety classifiers. Bearer synthetic-value", debug: "not-public" };
  const expected = { status: "incomplete", incomplete_details: { reason: "content_filter" },
    error: { code: "frontier_llm", message: "Blocked by safety classifiers. Bearer [REDACTED]" },
    output: [{ type: "message", content: [{ type: "output_text", text: "Partial." }] }], usage };

  it.each(["json", "sse", "forced"])("keeps only safe fields from Claude via %s", async mode => {
    const upstream = mode === "json" ? Response.json({ type: "message", content: [{ type: "text", text: "Partial." }],
      stop_reason: "refusal", stop_details: details, usage }) : sse(claudeFrames(details));
    const handler = mode === "forced" ? handleForcedSSEToJson : handleNonStreamingResponse;
    const json = await readJSON(await handler(options(upstream, F.OPENAI_RESPONSES, F.CLAUDE)));
    expect(json).toMatchObject(expected);
    expect(json.error).toEqual(expected.error);
    expect(JSON.stringify(json)).not.toMatch(/synthetic-value|not-public|stop_details/);
    expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tokens: expect.objectContaining({ prompt_tokens: 11, completion_tokens: 4 }),
    }));
  });

  it("emits one incomplete event rather than a failed or successful answer", async () => {
    const stream = sse(claudeFrames(details)).body.pipeThrough(createSSEStream({ targetFormat: F.CLAUDE, sourceFormat: F.OPENAI_RESPONSES }));
    const wire = await new Response(stream).text();
    const events = wire.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
    expect(events.filter(e => ["response.completed", "response.incomplete", "response.failed", "error"].includes(e.type)))
      .toMatchObject([{ type: "response.incomplete", response: expected }]);
    expect(wire).not.toMatch(/synthetic-value|not-public|stop_details/);
  });

  it.each([
    [null, null], [{ category: null, explanation: "Request blocked." }, { code: "refusal", message: "Request blocked." }],
    [{ category: "not a code", explanation: { debug: "not-public" } }, null],
    [{ type: "other", category: "another", explanation: "Unrelated." }, null],
    [{ category: "safety", explanation: "provider: private failed" }, { code: "safety", message: "The request was refused." }],
  ])("handles absent or invalid details without leaking upstream objects (%j)", (stop_details, error) => {
    const native = { type: "message", content: [], stop_reason: "refusal", stop_details };
    const result = translateNonStreamingResponse(native, F.CLAUDE, F.OPENAI_RESPONSES);
    expect(result).toMatchObject({ status: "incomplete", error, incomplete_details: { reason: "content_filter" } });
    expect(result).not.toHaveProperty("usage");
  });

  it.each(["json", "forced"])("does not replay a native refusal as an upstream failure via %s", async mode => {
    const native = { ...expected, object: "response", error: { code: "safety", message: "Declined", headers: { debug: "private" } } };
    const result = mode === "json"
      ? await handleNonStreamingResponse(options(Response.json(native), F.OPENAI_RESPONSES, F.OPENAI_RESPONSES))
      : await handleForcedSSEToJson(options(sse(frame({ type: "response.incomplete", response: native })), F.OPENAI_RESPONSES, F.OPENAI_RESPONSES));
    const json = await readJSON(result);
    expect(json.status).toBe("incomplete");
    expect(json.error).toEqual({ code: "safety", message: "Declined" });
  });
});

describe.each(["json", "sse", "forced"])("Responses tool integrity for a buffered Messages client (%s)", mode => {
  async function convert(item, status = "completed") {
    const response = { object: "response", id: "resp_call", status, usage, output: [
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Progress" }] }, item,
    ], ...(status === "incomplete" && { incomplete_details: { reason: "max_output_tokens" } }) };
    const upstream = mode === "json" ? Response.json(response) : sse(frame({ type: `response.${status}`, response }));
    const handler = mode === "forced" ? handleForcedSSEToJson : handleNonStreamingResponse;
    const onRequestSuccess = vi.fn();
    const result = await handler({ ...options(upstream, F.CLAUDE, F.OPENAI_RESPONSES), onRequestSuccess });
    expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: result.success ? "ok" : "error", tokens: expect.objectContaining({ prompt_tokens: 11, completion_tokens: 4 }),
    }));
    expect(onRequestSuccess).toHaveBeenCalledTimes(result.success ? 1 : 0);
    return result.response;
  }
  const call = { type: "function_call", call_id: "call_read", name: "read", arguments: "{}" };
  it.each([{ arguments: "{\"private\":" }, { arguments: "[]" }, { arguments: "" }, { name: " " },
    { call_id: null }, { call_id: null, id: "fc_wrong_kind" }, { status: "failed" }, { status: "queued" }, { status: "cancelled" },
    { type: "custom_tool_call", input: {} }])("never manufactures an executable call for %j", async fields => {
    const response = await convert({ ...call, ...fields });
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    const payload = await response.json();
    expect(payload.error.code).toBe("malformed_function_call");
    expect(JSON.stringify(payload)).not.toMatch(/private|tool_use|Progress/);
  });
  it("keeps genuine zero-parameter calls with their provider ID", async () => {
    const output = await (await convert(call)).json();
    expect(output).toMatchObject({ stop_reason: "tool_use", content: [
      { text: "Progress" }, { id: call.call_id, name: "read", type: "tool_use", input: {} },
    ] });
  });
  it("retains custom input without treating it as structured JSON", async () => {
    const input = "first line\n  {not-json}";
    const output = await (await convert({ type: "custom_tool_call", call_id: "call_apply", name: "apply", input })).json();
    expect(output.content.at(-1)).toEqual({ type: "tool_use", name: "apply", id: "call_apply", input: { input } });
  });
  it("returns partial text but no executable fragment on an explicit budget stop", async () => {
    const output = await (await convert({ ...call, status: "incomplete", arguments: "{" }, "incomplete")).json();
    expect(output).toMatchObject({ stop_reason: "max_tokens", content: [{ text: "Progress" }] });
    expect(output.content).toHaveLength(1);
  });
});

it.each(["queued", "in_progress", "cancelled", "canceled", "unknown"])(
  "rejects a %s Responses snapshot as a final Messages turn and records only its measured usage", async status => {
    const onRequestSuccess = vi.fn();
    const json = { object: "response", id: "resp_not_final", status, usage, output: [
      { type: "function_call", name: "read", call_id: "call_1", arguments: "{}" },
    ] };
    const result = await handleNonStreamingResponse({ ...options(Response.json(json), F.CLAUDE, F.OPENAI_RESPONSES), onRequestSuccess });
    expect(result.response.status).toBe(502);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(await result.response.text()).not.toMatch(/tool_use|call_1/);
    expect(onRequestSuccess).not.toHaveBeenCalled();
    expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: "error", tokens: expect.objectContaining({ prompt_tokens: 11, completion_tokens: 4 }),
    }));
  });

it("preserves a caller-requested background job ID and nonterminal native status", async () => {
  const job = { object: "response", id: "resp_pending", status: "queued", output: [] };
  const result = await handleNonStreamingResponse({ ...options(Response.json(job), F.OPENAI_RESPONSES, F.OPENAI_RESPONSES),
    body: { background: true } });
  expect(await readJSON(result)).toMatchObject(job);
  expect(enqueueRequestUsage).not.toHaveBeenCalled();
});

it("does not report an error-less failed Responses JSON body as a successful Messages turn", async () => {
  const native = { object: "response", status: "failed", error: null, usage,
    output: [{ type: "message", content: [{ type: "output_text", text: "not a completed answer" }] }] };
  const onRequestSuccess = vi.fn();
  const result = await handleNonStreamingResponse({ ...options(Response.json(native), F.CLAUDE, F.OPENAI_RESPONSES), onRequestSuccess });
  // The existing response.failed classifier uses the server_error default
  // when a provider declares failure without an explicit HTTP status.
  expect(result.response.status).toBe(500);
  expect((await result.response.json()).error).toMatchObject({ type: "server_error", code: "upstream_error" });
  expect(onRequestSuccess).not.toHaveBeenCalled();
  expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    status: "error", tokens: expect.objectContaining({ prompt_tokens: 11, completion_tokens: 4 }),
  }));
});

it.each([F.CLAUDE, F.GEMINI])("keeps a %s preamble, native call identity, thought and answer in source order", upstream => {
  const data = upstream === F.CLAUDE
    ? { type: "message", content: [{ type: "text", text: "Working" }, { type: "tool_use", id: "native_id", name: "lookup", input: {} },
      { type: "thinking", thinking: "Checking" }, { type: "text", text: "Results" }], stop_reason: "end_turn" }
    : { candidates: [{ content: { parts: [{ text: "Working" }, { functionCall: { id: "native_id", name: "lookup", args: {} } },
      { thought: true, text: "Checking" }, { text: "Results" }] }, finishReason: "STOP" }] };
  const result = translateNonStreamingResponse(data, upstream, F.OPENAI_RESPONSES);
  expect(result.output).toMatchObject([
    { type: "message", phase: "commentary", content: [{ text: "Working" }] },
    { type: "function_call", call_id: "native_id", name: "lookup", arguments: "{}" },
    { type: "reasoning", summary: [{ text: "Checking" }] }, { type: "message", content: [{ text: "Results" }] },
  ]);
});

it.each(["json", "sse", "forced"])("preserves typed refusal, incomplete calls and measured token details via %s", async mode => {
  const message = { content: [{ type: "text", text: "Progress" }, { type: "refusal", refusal: "Cannot comply" }],
    phase: "commentary", tool_calls: [{ index: 5, id: "call_5", function: { name: "probe", arguments: "{" } }] };
  const counts = { prompt_tokens: 11, completion_tokens: 4, total_tokens: 99,
    prompt_tokens_details: { cached_tokens: 2, audio_tokens: 3 },
    completion_tokens_details: { reasoning_tokens: 1, audio_tokens: 0, accepted_prediction_tokens: 1, rejected_prediction_tokens: 0 } };
  const upstream = mode === "json" ? Response.json({ choices: [{ index: 0, message, finish_reason: "content_filter" }], usage: counts })
    : sse(frame(chat(message, "content_filter")) + frame({ choices: [], usage: counts }) + "data: [DONE]\n\n");
  const handler = mode === "forced" ? handleForcedSSEToJson : handleNonStreamingResponse;
  const result = await readJSON(await handler(options(upstream, F.OPENAI_RESPONSES, F.OPENAI)));
  expect(result).toMatchObject({ object: "response", status: "incomplete", incomplete_details: { reason: "content_filter" }, error: null,
    output: [{ phase: "commentary", content: [{ type: "output_text", text: "Progress" }] },
      { content: [{ type: "refusal", refusal: "Cannot comply" }] }, { type: "function_call", status: "incomplete", arguments: "{" }] });
  expect(result.usage).toEqual({ ...usage, input_tokens_details: counts.prompt_tokens_details, output_tokens_details: counts.completion_tokens_details });
});

it.each([undefined, {}, { total_tokens: 9 }, { total_tokens: 0 }])("never invents missing Chat usage components from %j", report => {
  const result = translateNonStreamingResponse({ choices: [{ message: { content: "text" }, finish_reason: "stop" }], usage: report }, F.OPENAI, F.OPENAI_RESPONSES);
  if (report?.total_tokens == null) expect(result).not.toHaveProperty("usage");
  else expect(result.usage).toEqual(report);
});

it.each([F.OPENAI_RESPONSES, F.CLAUDE])("uses the actual Chat transport and preserves interleaved blocks in forced %s JSON", async client => {
  const frames = [chat({ content: "First" }), chat({ content: "." }), chat({ reasoning: "Plan" }), chat({ content: "Next." }),
    chat({ tool_calls: [{ index: 7, id: "call_7", function: { name: "probe", arguments: "{" } }] }),
    chat({ tool_calls: [{ index: 1, id: "call_1", function: { name: "ping", arguments: "{}" } }] }),
    chat({ tool_calls: [{ index: 7, function: { arguments: "}" } }] }), chat({ reasoning_content: "Check" }), chat({ content: "Answer" }, "stop")];
  const result = await handleForcedSSEToJson({ ...options(sse(frames.map(row => frame(row)).join("") + "data: [DONE]\n\n"), client, F.OPENAI), provider: "codex" });
  const json = await readJSON(result);
  if (client === F.CLAUDE) expect(json.content).toMatchObject([
    { text: "First." }, { thinking: "Plan" }, { text: "Next." }, { id: "call_7", input: {} }, { id: "call_1" }, { thinking: "Check" }, { text: "Answer" },
  ]);
  else {
    expect(json.output).toMatchObject([
      { content: [{ text: "First." }] }, { summary: [{ text: "Plan" }] }, { phase: "commentary", content: [{ text: "Next." }] },
      { call_id: "call_7", arguments: "{}" }, { call_id: "call_1" }, { summary: [{ text: "Check" }] }, { phase: "final_answer", content: [{ text: "Answer" }] },
    ]);
    expect(json).not.toHaveProperty("usage");
  }
});

it.each([F.CLAUDE, F.OPENAI])("retains every Responses message and content part for a %s JSON client", async client => {
  const native = { object: "response", status: "completed", usage, output: [
    { type: "message", content: [{ type: "output_text", text: "First" }, { type: "output_text", text: "." }] },
    { type: "reasoning", summary: [{ type: "summary_text", text: "Thought" }], encrypted_content: "not-visible" },
    { type: "message", content: [{ type: "output_text", text: "Last" }, { type: "refusal", refusal: "No" }, { type: "output_text", text: "!" }] },
  ] };
  for (const reply of [await handleNonStreamingResponse(options(Response.json(native), client, F.OPENAI_RESPONSES)),
    await handleForcedSSEToJson(options(sse(frame({ type: "response.completed", response: native })), client, F.OPENAI_RESPONSES))]) {
    const json = await readJSON(reply);
    if (client === F.CLAUDE) expect(json.content).toMatchObject([{ text: "First" }, { text: "." }, { thinking: "Thought" }, { text: "Last" }, { text: "No" }, { text: "!" }]);
    else expect(json.choices[0].message).toMatchObject({ content: "First.Last!", refusal: "No", reasoning_content: "Thought" });
    expect(JSON.stringify(json)).not.toContain("not-visible");
  }
});

it.each([[0, 0], [0, 2]])("does not count duplicate or sparse indexes %i,%i as two requested Chat choices", async (first, second) => {
  const choices = [first, second].map(index => ({ index, message: { content: "generated" }, finish_reason: "stop" }));
  const onRequestSuccess = vi.fn();
  const upstream = Response.json({ choices, usage: { prompt_tokens: 3, completion_tokens: 8 } });
  const result = await handleNonStreamingResponse({ ...options(upstream, F.OPENAI, F.OPENAI), body: { n: 2 }, finalBody: { n: 2 }, onRequestSuccess });
  expect(result.response.status).toBe(502);
  expect(result.response.headers.get("x-should-retry")).toBe("false");
  expect((await result.response.json()).error.code).toBe("upstream_incomplete_choices");
  expect(onRequestSuccess).not.toHaveBeenCalled();
  expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining({ completion_tokens: 8 }) }));
});

it("continues through empty keepalives and a mislabeled Claude stop until the typed terminal", async () => {
  const wire = frame({ type: "message_start", message: { id: "msg_fixture", usage: { input_tokens: 11 } } }) + "data:  \n\n" +
    frame({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "First" } }, "message_stop") +
    frame({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: " last" } }) +
    frame({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } }) + frame({ type: "message_stop" });
  const json = await readJSON(await handleForcedSSEToJson(options(sse(wire), F.OPENAI, F.CLAUDE)));
  expect(json.choices[0]).toMatchObject({ message: { content: "First last" }, finish_reason: "stop" });
  expect(json.usage).toMatchObject({ prompt_tokens: 11, completion_tokens: 4 });
});

it("accepts indented Google data fields and blank keepalives in sync and streaming JSON aggregation", async () => {
  const native = { candidates: [{ content: { parts: [{ text: "Visible" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1 } };
  const wire = `data:   \n\n  ${frame(native)}  data: [DONE]\n\n`;
  const sync = parseSSEToOpenAIResponse(wire, "fixture", F.GEMINI);
  const forced = await readJSON(await handleForcedSSEToJson(options(sse(wire), F.OPENAI, F.GEMINI)));
  for (const reply of [sync, forced]) expect(reply.choices[0]).toMatchObject({ message: { content: "Visible" }, finish_reason: "stop" });
});
