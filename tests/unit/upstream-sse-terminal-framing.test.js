import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
import { createSSEStream } from "../../open-sse/utils/stream.js";
import { SSE_COMPLETION_GRACE_MS } from "../../open-sse/utils/sse.js";
import { createStreamController, pipeWithDisconnect } from "../../open-sse/utils/streamHandler.js";
import { convertResponsesStreamToJson } from "../../open-sse/transformer/streamToJsonConverter.js";
import { buildOnStreamComplete, handleStreamingResponse } from "../../open-sse/handlers/chatCore/streamingHandler.js";
import { estimateInputTokens } from "../../open-sse/utils/usageTracking.js";
import { handleComboChat } from "../../open-sse/services/combo.js";

const db = vi.hoisted(() => ({
  appendRequestLog: vi.fn(async () => {}), saveRequestDetail: vi.fn(async () => {}),
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
}));
vi.mock("@/lib/usageDb.js", () => db);
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.useRealTimers());

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const native = F.OPENAI_RESPONSES;
const usage = { input_tokens: 7, output_tokens: 3, total_tokens: 10 };
const chatUsage = { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 };
const frame = (value, event) => `${event ? `event: ${event}\r\n` : ""}data:   ${JSON.stringify(value)}\r\n\r\n`;
const snapshot = (response, type = "response.completed") => ({ type, response: { id: "resp_current", ...response } });
const message = text => ({ type: "message", id: "msg_answer", role: "assistant", content: [{ type: "output_text", text }] });
const item = (output_index, value) => ({ type: "response.output_item.done", output_index, item: value });
const events = wire => wire.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
const chat = (content, finish_reason) => ({ choices: [{ index: 0, delta: { content }, finish_reason }] });
function fragmented(text) {
  const bytes = encoder.encode(text);
  return new ReadableStream({ start(controller) {
    for (let i = 0; i < bytes.length; i += 11) controller.enqueue(bytes.subarray(i, i + 11));
    controller.close();
  } });
}
async function run(input, sourceFormat = native, targetFormat = native, mode = "translate") {
  const complete = vi.fn();
  const transform = createSSEStream({ mode, targetFormat, sourceFormat, onStreamComplete: complete, responseModel: "route-alias" });
  const body = typeof input === "string" ? fragmented(input) : input;
  const wire = await new Response(body.pipeThrough(transform)).text();
  expect(complete).toHaveBeenCalledOnce();
  const [content, tokens, , outcome] = complete.mock.calls[0];
  return { wire, output: events(wire), content, tokens, outcome };
}

describe("Responses payload identity and terminal evidence", () => {
  const reasoning = { type: "reasoning", id: "rs_first", summary: [] };
  const answer = message("final answer");
  const mismatch = frame(item(0, reasoning), "response.completed") +
    frame({ type: "response.output_text.delta", item_id: answer.id, output_index: 1, delta: "final " }, "error") +
    frame(item(1, answer), "response.failed") +
    frame(snapshot({ model: "private-model", status: "completed", output: [reasoning, answer], usage }), "response.output_item.done");

  it.each(["passthrough", "translate"])("repairs contradictory event names without grafting a completion in %s", async mode => {
    const { wire, output, content, tokens, outcome } = await run(mismatch, native, native, mode);
    expect(wire.match(/^event: .+$/gm)).toEqual([
      "event: response.output_item.done", "event: response.output_text.delta", "event: response.output_item.done", "event: response.completed",
    ]);
    expect(output[0]).toEqual(item(0, reasoning));
    expect(output.at(-1)).toEqual(snapshot({ model: "route-alias", output: [reasoning, answer], status: "completed", usage }));
    expect(content.content).toBe("final answer");
    expect(tokens).toMatchObject(chatUsage);
    expect(outcome.failed).toBe(false);
  });

  it("keeps the actual completion, output order and usage in a buffered consumer", async () => {
    const result = await convertResponsesStreamToJson(fragmented(mismatch));
    expect(result).toMatchObject({ id: "resp_current", status: "completed", output: [reasoning, answer], usage });
  });

  it.each([F.OPENAI, F.CLAUDE])("translates the actual terminal once for %s", async format => {
    const { output, content, tokens, outcome } = await run(mismatch, format);
    expect(content.content).toBe("final answer");
    expect(tokens).toMatchObject(chatUsage);
    expect(outcome.failed).toBe(false);
    if (format === F.OPENAI) {
      expect(output.map(event => event.choices?.[0]?.delta?.content).join("")).toBe("final answer");
      expect(output.flatMap(event => event.choices || []).filter(choice => choice.finish_reason)).toMatchObject([{ finish_reason: "stop" }]);
    } else {
      expect(output.map(event => event.delta?.text).join("")).toBe("final answer");
      expect(output.filter(event => event.type === "message_stop")).toHaveLength(1);
    }
  });

  it("handles a data-only keepalive, omitted blank lines and empty terminal output without duplicating items", async () => {
    const lines = ["event: response.created", `data: ${JSON.stringify(snapshot({ status: "in_progress" }, "response.created"))}`,
      ': keep-alive', 'data: {"type":"codex.client.keepalive"}', "event: response.output_item.done",
      `data: ${JSON.stringify(item(1, answer))}`, `data: ${JSON.stringify(item(0, reasoning))}`,
      "event: response.completed", `data: ${JSON.stringify(snapshot({ status: "completed", output: [], usage }))}`];
    const input = lines.join("\r\n");
    const { output, outcome } = await run(input);
    expect(output.at(-1).response.output).toEqual([reasoning, answer]);
    expect(outcome.failed).toBe(false);
    expect((await convertResponsesStreamToJson(fragmented(input))).output).toEqual([reasoning, answer]);
  });

  it("honors a typeless record's trailing event field without reordering the next record", async () => {
    const raw = `data: ${JSON.stringify({ response: { id: "resp_typed_late", usage } })}\nevent: response.completed\n\n`;
    const { output, outcome } = await run(raw);
    expect(output).toMatchObject([{ type: "response.completed", response: { id: "resp_typed_late", status: "completed", usage } }]);
    expect(outcome.failed).toBe(false);
    expect(await convertResponsesStreamToJson(fragmented(raw))).toMatchObject({ id: "resp_typed_late", status: "completed", usage });
  });

  it.each([undefined, "error"])("converts a bare gateway error (%s) but not a typed native error to response.failed", async header => {
    const start = frame({ ...snapshot({ status: "in_progress" }, "response.created"), sequence_number: 0 });
    const error = { code: 503, message: "Overloaded", debug: "private" };
    const { output, wire, outcome } = await run(start + frame({ error, usage }, header));
    expect(output.at(-1)).toMatchObject({ type: "response.failed", sequence_number: 1, response: { id: "resp_current", status: "failed", usage } });
    expect(wire).not.toContain("private");
    expect(outcome).toMatchObject({ failed: true, status: 503 });
    const typed = await run(start + frame({ type: "error", sequence_number: 1, ...error }, header));
    expect(typed.output.at(-1)).toMatchObject({ type: "error", sequence_number: 1 });
    expect(typed.wire).not.toMatch(/response.failed|private/);
  });

  it.each(["error", "nested", "response.failed"])("retains a native %s refusal's discriminator and sequence without echoing the request", async shape => {
    const start = frame({ ...snapshot({ status: "in_progress" }, "response.created"), sequence_number: 0 });
    const error = { code: "invalid_prompt", message: "Prompt declined.", details: { input: "private-sample" } };
    const terminal = shape === "response.failed" ? snapshot({ status: "failed", error, instructions: "private-instruction" }, shape)
      : shape === "nested" ? { type: "error", error } : { type: "error", ...error };
    const { output, outcome, wire, tokens } = await run(start + frame({
      ...terminal, sequence_number: 1, usage: { ...usage, diagnostic: "private-receipt" },
    }));
    expect(output.at(-1)).toMatchObject({ type: terminal.type, sequence_number: 1 });
    const diagnostic = output.at(-1).response?.error ?? output.at(-1).error ?? output.at(-1);
    expect(diagnostic.code).toBe("invalid_prompt");
    expect(outcome).toMatchObject({ failed: true, status: 400, requestScoped: true });
    expect(tokens).toMatchObject(chatUsage);
    expect(wire).not.toMatch(/private-|stream_disconnected|response\.completed/);
    expect(wire.match(/"code":"invalid_prompt"/g)).toHaveLength(1);
  });

  it.each([
    ["matching IDs", {}, "resp_current", {}, true],
    ["different response", {}, "resp_elsewhere", {}, false],
    ["conflicting first envelope", { response_id: "resp_elsewhere" }, "resp_elsewhere", {}, false],
    ["conflicting companion", {}, "resp_current", { response_id: "resp_elsewhere" }, false],
    ["conflicting error identity", {}, "resp_current", { error: { response_id: "resp_elsewhere" } }, false],
  ])("binds paired receipts without a startup event: %s", async (_case, first, id, companion, accepted) => {
    const error = { code: "invalid_prompt", message: "Prompt declined." };
    const wire = frame({ type: "error", response: { id: "resp_current", status: "failed", error }, ...first })
      + frame({ type: "response.failed", ...companion, response: { id, status: "failed", error, usage } });
    const streamed = await run(new Response(wire).body);
    const buffered = await convertResponsesStreamToJson(new Response(wire).body);
    expect(streamed.outcome).toMatchObject({ failed: true, status: 400, requestScoped: true });
    expect(buffered).toMatchObject({ id: "resp_current", status: "failed", error: { code: error.code } });
    if (accepted) {
      expect(streamed.tokens).toMatchObject(chatUsage);
      expect(streamed.output.at(-1).usage).toMatchObject(usage);
      expect(buffered.usage).toMatchObject(usage);
    } else {
      expect(streamed.tokens).toBeNull();
      expect(streamed.output.at(-1)).not.toHaveProperty("usage");
      expect(buffered).not.toHaveProperty("usage");
    }
  });

  it.each(["different response", "different rejection", "after DONE", "malformed companion"])(
    "never borrows a failed receipt from %s", async kind => {
      const error = { code: "invalid_prompt", message: "Prompt declined." };
      const start = frame(snapshot({ status: "in_progress" }, "response.created")) + frame({ type: "error", error });
      const tail = frame(snapshot({
        id: kind === "different response" ? "resp_elsewhere" : "resp_current", status: "failed",
        error: kind === "different rejection" ? { code: "account_suspended" } : error, usage,
      }, "response.failed"));
      const wire = start + (kind === "after DONE" ? "data: [DONE]\n\n" : "")
        + (kind === "malformed companion" ? "data: {broken\n\n" : "") + tail;
      const result = await run(new Response(wire).body);
      expect(result.tokens).toBeNull();
      expect(result.outcome).toMatchObject({ failed: true, status: 400, requestScoped: true });
      expect(result.output.at(-1)).toMatchObject({ type: "error", error: { code: error.code } });
      const buffered = await convertResponsesStreamToJson(new Response(wire).body);
      expect(buffered).toMatchObject({ status: "failed", error: { code: error.code } });
      expect(buffered).not.toHaveProperty("usage");
    },
  );

  it.each(["", "data: [DONE]\n\n"])("does not promote a partial payload at tail %j", async tail => {
    const input = frame(snapshot({ status: "in_progress" }, "response.created")) +
      frame({ type: "response.output_text.delta", delta: "kept", sequence_number: 4 }, "response.completed") + tail;
    const { output, outcome } = await run(input);
    expect(outcome.failed).toBe(true);
    expect(output.at(-1)).toMatchObject({ type: "response.failed", sequence_number: 5, response: { id: "resp_current", status: "failed" } });
    expect(output.some(event => event.type === "response.completed")).toBe(false);
    const result = await convertResponsesStreamToJson(fragmented(input));
    expect(result).toMatchObject({ id: "resp_current", status: "failed", error: { code: "stream_disconnected" } });
    expect(result).not.toHaveProperty("usage");
  });

  it.each(["", "data: [DONE]\n\n"])("keeps a partial completion with no invented usage at tail %j", async tail => {
    const input = frame(snapshot({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }, "response.done"), "response.completed") + tail;
    const { output, outcome } = await run(input);
    expect(output).toMatchObject([{ type: "response.incomplete", response: { status: "incomplete" } }]);
    expect(outcome.failed).toBe(false);
    const buffered = await convertResponsesStreamToJson(fragmented(input));
    expect(buffered).toMatchObject({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } });
    expect(buffered).not.toHaveProperty("usage");
  });

  it("retains the initial response ID and unindexed items after a sparse completed item", async () => {
    const input = frame(snapshot({ status: "in_progress" }, "response.created")) + frame(item(1, reasoning)) +
      frame(item(undefined, answer)) + frame({ response: { status: "completed", output: [], usage } }, "response.completed");
    const expected = { id: "resp_current", status: "completed", output: [reasoning, answer], usage };
    expect((await run(input)).output.at(-1).response).toMatchObject(expected);
    expect(await convertResponsesStreamToJson(fragmented(input))).toMatchObject(expected);
  });

  it("does not import output or charges from a different response before the first terminal", async () => {
    const raw = frame(snapshot({ status: "in_progress" }, "response.created")) + frame(item(0, answer)) +
      frame({ type: "response.completed", response: { id: "resp_other", status: "completed", output: [], usage } });
    const { wire, outcome, output } = await run(raw);
    expect(outcome.failed).toBe(true);
    expect(output.at(-1)).toMatchObject({ type: "response.failed", response: { id: "resp_current", status: "failed" } });
    expect(wire).not.toMatch(/resp_other|response\.completed|input_tokens/);
    const buffered = await convertResponsesStreamToJson(fragmented(raw));
    expect(buffered).toMatchObject({ id: "resp_current", status: "failed" });
    expect(buffered).not.toHaveProperty("usage");
  });

  it("recovers completed items by their last finished index without promoting unfinished work", async () => {
    const raw = frame(item(2, message("old answer"))) + frame(item(2, answer)) + frame(item(0, reasoning)) +
      frame(item(1, { type: "function_call", status: "in_progress", arguments: "{" })) +
      frame(snapshot({ status: "completed", output: [], usage }));
    const { output } = await run(raw);
    expect(output.at(-1).response.output).toEqual([reasoning, answer]);
    expect((await convertResponsesStreamToJson(fragmented(raw))).output).toEqual([reasoning, answer]);
    const nativeOutput = [message("authoritative")];
    const replaced = frame(item(1, answer)) + frame(snapshot({ status: "completed", output: nativeOutput, usage }));
    expect((await run(replaced)).output.at(-1).response.output).toEqual(nativeOutput);
  });

  it.each(["completed", "failed"])("removes only private Codex sequence slots before a %s terminal", async status => {
    const start = { ...snapshot({ status: "in_progress" }, "response.created"), sequence_number: 0 };
    const first = { type: "response.output_text.delta", delta: "visible", sequence_number: 1 };
    const hidden = [
      { type: "response.metadata", sequence_number: 2, metadata: "private-note" },
      { type: "response.subscription_usage", account: "private-account" },
      { type: "responsesapi.telemetry", sequence_number: 3, account: "private-channel" },
      { type: "codex.client.keepalive", sequence_number: 4 },
    ];
    const last = { ...snapshot({ status, output: [], usage,
      ...(status === "failed" && { instructions: "private-input", error: { code: "server_error", message: "Unavailable" } }) },
    `response.${status}`), sequence_number: 6 };
    const raw = [start, first, ...hidden, { type: "response.output_text.done", text: "visible", sequence_number: 5 }, last]
      .map(value => frame(value)).join("");
    const complete = vi.fn();
    const transform = createSSEStream({ targetFormat: native, sourceFormat: native, provider: "codex", onStreamComplete: complete });
    const wire = await new Response(fragmented(raw).pipeThrough(transform)).text();
    expect(wire).not.toMatch(/private-|subscription_usage|codex\.|responsesapi\.|response\.metadata/);
    expect(events(wire).map(event => event.sequence_number)).toEqual([0, 1, 2, 3]);
    expect(events(wire).at(-1)).toMatchObject({ type: `response.${status}`, response: { id: "resp_current", usage } });
    expect(complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0][1]).toMatchObject(chatUsage);
    expect(complete.mock.calls[0][3].failed).toBe(status === "failed");
    // An unrelated compatible transport can define its own public extensions.
    expect((await run(raw)).output.map(event => event.sequence_number)).toEqual([0, 1, 2, undefined, 3, 4, 5, 6]);
  });

  it("never substitutes a subscription balance or another response's private counters for token usage", async () => {
    const start = snapshot({ status: "in_progress" }, "response.created");
    const raw = [start,
      { type: "response.metadata", response_id: "resp_foreign", usage: { input_tokens: 111 } },
      { type: "response.subscription_usage", response_id: "resp_current", usage: { output_tokens: 999, cost: 2 } },
      { type: "response.metadata", response_id: "resp_current", usage: {
        input_tokens: 7, private: "private-note", input_tokens_details: { cached_tokens: 5, private: "private-cache" },
      } },
      snapshot({ status: "completed", output: [answer], usage: { output_tokens: 3 } }),
    ].map(row => frame(row)).join("");
    const json = await convertResponsesStreamToJson(fragmented(raw), { provider: "codex" });
    expect(json.usage).toEqual({ ...usage, input_tokens_details: { cached_tokens: 5 } });
    expect(JSON.stringify(json)).not.toMatch(/private-|foreign|999/);
    const transform = createSSEStream({ targetFormat: native, sourceFormat: native, provider: "codex" });
    const wire = await new Response(fragmented(raw).pipeThrough(transform)).text();
    expect(events(wire).at(-1).response.usage).toEqual(json.usage);
    expect(wire).not.toMatch(/private-|foreign|999/);
  });

  it("keeps a metered Codex error in a metadata frame but never emits the private envelope", async () => {
    const raw = frame({ type: "response.metadata", debug: "private-telemetry", error: {
      code: "invalid_prompt", message: "Prompt declined." }, usage: { ...usage, note: "private-ledger" } });
    const complete = vi.fn();
    const transform = createSSEStream({ targetFormat: native, sourceFormat: native, provider: "codex", onStreamComplete: complete });
    const wire = await new Response(fragmented(raw).pipeThrough(transform)).text();
    expect(wire).not.toMatch(/private-|stream_disconnected/);
    expect(events(wire).at(-1).response.error.code).toBe("invalid_prompt");
    expect(complete.mock.calls[0][1]).toMatchObject(chatUsage);
    expect(complete.mock.calls[0][3]).toMatchObject({ failed: true, status: 400, requestScoped: true });
  });

  it("coalesces duplicate terminals and split usage on the original incomplete response", async () => {
    const first = { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [answer], usage: { input_tokens: 7 } };
    const input = frame(snapshot(first, "response.incomplete"), "response.incomplete") +
      frame(snapshot({ status: "completed", output: [], usage: { output_tokens: 3 } }), "response.completed");
    const { output, outcome, tokens } = await run(input);
    expect(output).toEqual([snapshot({ ...first, model: "route-alias", usage }, "response.incomplete")]);
    expect(tokens).toMatchObject(chatUsage);
    expect(outcome.failed).toBe(false);
    const result = await convertResponsesStreamToJson(fragmented(input));
    expect(result).toMatchObject({ ...first, usage });
    const translated = await run(input, F.OPENAI);
    expect(translated.output.filter(event => event.choices?.[0]?.finish_reason)).toMatchObject([{ choices: [{ finish_reason: "length" }], usage: chatUsage }]);
  });

  it("does not treat a charged but nonfinal usage fragment as a completed stream before a late error", async () => {
    const raw = frame(snapshot({ status: "completed", usage: { input_tokens: 7 } })) +
      frame({ usage: { cost: 0.01 } }) + frame({ response: { id: "resp_current", usage: { output_tokens: 3 },
        error: { message: "Temporary problem", code: 503, debug: "private" } } }, "response.failed");
    const { output, tokens, outcome, wire } = await run(raw);
    expect(output).toMatchObject([{ type: "response.failed", response: { status: "failed", usage: { ...usage, cost: 0.01 } } }]);
    expect(wire).not.toContain("private");
    expect(tokens).toMatchObject({ ...chatUsage, cost: 0.01 });
    expect(outcome).toMatchObject({ failed: true, status: 503 });
    const result = await convertResponsesStreamToJson(fragmented(raw));
    expect(result).toMatchObject({ status: "failed", error: { code: 503 }, usage: { ...usage, cost: 0.01 } });
  });

  it.each([
    [{ response: { status: "failed", error: { message: "Unavailable", code: 503 }, usage }, type: "response.completed" }, 503],
    [{ type: "response.done", response: { status: "cancelled", usage } }, 502],
    [{ type: "response.completed", response: { status: "in_progress", usage } }, 502],
    [{ usage }, 502],
    [{ error: { message: "Unavailable", code: 503 }, usage }, 503],
  ])("cannot publish success for contradictory terminal %j", async (body, status) => {
    const raw = frame(snapshot({ status: "in_progress" }, "response.created")) + frame(body, "response.completed");
    const { output, tokens, outcome } = await run(raw);
    expect(output.at(-1)).toMatchObject({ type: "response.failed", response: { id: "resp_current", status: "failed", usage } });
    expect(outcome).toMatchObject({ failed: true, status });
    expect(tokens).toMatchObject(chatUsage);
    expect(await convertResponsesStreamToJson(fragmented(raw))).toMatchObject({ status: "failed", usage });
  });
});

describe("protocol-specific stream boundaries", () => {
  it("does not break a string split before data: or event:, and emits exactly one sentinel after glued duplicates", async () => {
    const [prefix, suffix] = frame(chat("split here", "stop")).split("split here");
    const stream = new ReadableStream({ start(controller) {
      for (const part of [prefix, "data: literal ", "event: also literal", suffix, "data: [DONE]data: [DONE]"]) controller.enqueue(encoder.encode(part));
      controller.close();
    } });
    const { output, wire, outcome } = await run(stream, F.OPENAI, F.OPENAI, "passthrough");
    expect(output[0]).toMatchObject({ model: "route-alias", choices: [{ delta: { content: "data: literal event: also literal" } }] });
    expect(output.at(-1).choices[0].finish_reason).toBe("stop");
    expect(wire.match(/data: \[DONE\]\n\n/g)).toHaveLength(1);
    expect(outcome.failed).toBe(false);
  });

  it.each([F.OPENAI, F.CLAUDE, native])("preserves a choices:null error and measured usage on the %s route", async source => {
    const raw = frame(chat("partial")) + frame({ choices: null, error: { code: 503, message: "Overloaded" }, usage: chatUsage });
    const { wire, outcome, tokens } = await run(raw, source, F.OPENAI);
    expect(outcome).toMatchObject({ status: 503, failed: true });
    expect(tokens).toMatchObject(chatUsage);
    expect(wire).toContain("Overloaded");
    expect(wire).not.toMatch(/message_stop|response.completed|"finish_reason":"stop"/);
  });

  it("does not release the first finish while another observed choice is still generating", async () => {
    vi.useFakeTimers();
    let upstream;
    const cancel = vi.fn(), complete = vi.fn();
    const input = new ReadableStream({ start(controller) { upstream = controller; }, cancel });
    const output = new Response(pipeWithDisconnect({ body: input }, createSSEStream({ onStreamComplete: complete }),
      createStreamController(), null, 10000, 10000, 0)).text();
    upstream.enqueue(encoder.encode(frame({ choices: [
      { index: 0, delta: { content: "first" }, finish_reason: "stop" },
      { index: 1, delta: { content: "second" } },
    ] }) + frame({ choices: [], usage: chatUsage })));
    await vi.advanceTimersByTimeAsync(SSE_COMPLETION_GRACE_MS + 1);
    expect(complete).not.toHaveBeenCalled();
    upstream.enqueue(encoder.encode(frame({ choices: [{ index: 1, delta: { content: " answer" }, finish_reason: "stop" }] }) + "data: [DONE]\n\n"));
    const choices = events(await output).flatMap(event => event.choices);
    expect(choices.filter(choice => choice.index === 1).map(choice => choice.delta.content).join("")).toBe("second answer");
    expect(choices.filter(choice => choice.finish_reason).map(choice => choice.index)).toEqual([0, 1]);
    expect(cancel).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledOnce();
  });

  it("does not require a choice stripped from the actual provider request", async () => {
    const complete = vi.fn();
    const result = await handleStreamingResponse({
      providerResponse: new Response(frame(chat("single", "stop")), { headers: { "content-type": "text/event-stream" } }),
      provider: "offline", model: "offline", body: { n: 2 }, finalBody: { stream: true },
      targetFormat: F.OPENAI, sourceFormat: F.OPENAI, streamController: createStreamController(),
      requestStartTime: Date.now(), onStreamComplete: complete,
    });
    const wire = await result.response.text();
    expect(wire).toContain('"finish_reason":"stop"');
    expect(wire).not.toContain("network_error");
    expect(complete.mock.calls[0][3].failed).toBe(false);
  });

  it("does not promote a choice-local error to success or leak its diagnostics", async () => {
    const raw = frame(chat("partial")) + frame({ choices: [
      { index: 0, delta: { error: { message: "Unavailable", code: 503, debug: "private detail" } }, finish_reason: "stop" },
    ], usage: chatUsage });
    const { outcome, wire, tokens } = await run(raw, F.OPENAI, F.OPENAI);
    expect(wire).toContain("Unavailable");
    expect(wire).not.toMatch(/private detail|"finish_reason":"stop"/);
    expect(tokens).toMatchObject(chatUsage);
    expect(outcome).toMatchObject({ failed: true, status: 503 });
  });

  it("keeps an early Chat usage frame from ending a Messages turn and uses the actual late counters", async () => {
    const raw = frame(chat("hello ")) + frame({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 50 } }) +
      frame(chat("world", "stop")) + frame({ choices: [], usage: chatUsage }) + "data: [DONE]\n\n";
    const { output, tokens } = await run(raw, F.CLAUDE, F.OPENAI);
    expect(output.map(event => event.delta?.text).join("")).toBe("hello world");
    expect(output.filter(event => event.type === "message_stop")).toHaveLength(1);
    expect(output.at(-1).type).toBe("message_stop");
    expect(output.at(-2).usage).toMatchObject({ input_tokens: 7, output_tokens: 3 });
    expect(tokens).toMatchObject(chatUsage);
  });

  it.each([
    [{ prompt_tokens: 7 }, { input_tokens: 7 }],
    [{ total_tokens: 10 }, { total_tokens: 10 }],
    [{ prompt_tokens: null, completion_tokens: 0 }, { output_tokens: 0 }],
    [{ prompt_tokens: 7, completion_tokens: 0 }, { input_tokens: 7, output_tokens: 0, total_tokens: 7 }],
  ])("distinguishes partial Chat usage from a measured zero on the Responses wire: %j", async (report, expected) => {
    const raw = frame(chat("answer", "stop")) + frame({ choices: [], usage: report }) + "data: [DONE]\n\n";
    const result = await run(raw, native, F.OPENAI);
    expect(result.output.at(-1).response.usage).toEqual(expected);
    if (report.prompt_tokens === null) expect(result.tokens).toMatchObject({ usage_invalid: true, completion_tokens: 0 });
    else if (report.completion_tokens === undefined) expect(result.tokens).toMatchObject({ ...report, token_counts_partial: true });
  });

  it("retains audio and prediction details on a deferred Chat→Responses terminal", async () => {
    const input = { cached_tokens: 1, audio_tokens: 2 };
    const output = { reasoning_tokens: 0, audio_tokens: 1, accepted_prediction_tokens: 1, rejected_prediction_tokens: 0 };
    const raw = frame(chat("complete", "stop")) + frame({ choices: [], usage: {
      ...chatUsage, total_tokens: 99, prompt_tokens_details: input, completion_tokens_details: output,
    } });
    const result = await run(raw, native, F.OPENAI);
    expect(result.output.at(-1).response.usage).toEqual({ ...usage, input_tokens_details: input, output_tokens_details: output });
  });

  it.each([F.OPENAI, native])("does not commit a translated %s finish on message_delta before a native error", async format => {
    const raw = frame({ type: "message_start", message: { id: "msg_1", usage: { input_tokens: 7 } } }) +
      frame({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "partial" } }, "message_stop") +
      frame({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } }) +
      frame({ type: "error", error: { code: 503, message: "Late error" } }, "message_stop");
    const { wire, tokens, outcome } = await run(raw, format, F.CLAUDE);
    expect(wire).toContain("partial");
    expect(wire).toContain("Late error");
    expect(wire).not.toMatch(/response.completed|"finish_reason":"stop"/);
    expect(tokens).toMatchObject({ prompt_tokens: 7, completion_tokens: 3 });
    expect(outcome).toMatchObject({ failed: true, status: 503 });
  });

  it("restores a native Messages tool and model from header-only event identities", async () => {
    const wire = frame({ message: { id: "msg_identity", model: "upstream-model" } }, "message_start") +
      frame({ index: 0, content_block: { type: "tool_use", id: "tool_a", name: "wire_alias", input: {} } }, "content_block_start") +
      frame({}, "message_stop");
    const transform = createSSEStream({ mode: "passthrough", sourceFormat: F.CLAUDE, targetFormat: F.CLAUDE,
      responseModel: "alias", toolNameMap: new Map([["wire_alias", "client_tool"]]) });
    const output = await new Response(fragmented(wire).pipeThrough(transform)).text();
    expect(events(output)).toMatchObject([
      { type: "message_start", message: { model: "alias" } },
      { type: "content_block_start", content_block: { id: "tool_a", name: "client_tool" } },
      { type: "message_stop" },
    ]);
    expect(output).not.toMatch(/wire_alias|upstream-model|\[DONE\]/);
  });

  it.each(["message_stop", "error"])("does not replay a thinking-only Messages stream ending with %s in a combo", async ending => {
    const delta = { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "observed thought" } };
    const terminal = ending === "error" ? { type: "error", error: { message: "Provider interrupted", code: 503 } } : { type: ending };
    const upstream = frame(delta, "message_stop") + frame(terminal, "content_block_delta");
    const attempt = vi.fn(() => new Response(fragmented(upstream).pipeThrough(createSSEStream({
      targetFormat: F.CLAUDE, sourceFormat: F.CLAUDE, mode: "passthrough",
    })), { headers: { "content-type": "text/event-stream" } }));
    const result = await handleComboChat({ body: { stream: true, messages: [] }, models: ["offline/a", "offline/b"],
      handleSingleModel: attempt, log: { info() {}, warn() {}, debug() {} }, autoSwitch: false, comboStrategy: "fallback" });
    const wire = await result.text();
    expect(wire.match(/^event: .+$/gm)).toEqual(["event: content_block_delta", `event: ${ending}`]);
    expect(wire).toContain("observed thought");
    expect(attempt).toHaveBeenCalledOnce();
  });

  it.each([F.GEMINI, F.OPENAI, F.CLAUDE])("keeps wrapped Google errors and incurred tokens on the %s route", async format => {
    const response = { error: { code: 503, status: "UNAVAILABLE", message: "Temporarily overloaded" },
      usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3, totalTokenCount: 10 } };
    const { outcome, tokens, wire } = await run(frame({ response }), format, F.ANTIGRAVITY);
    expect(outcome).toMatchObject({ failed: true, status: 503 });
    expect(tokens).toMatchObject(chatUsage);
    expect(wire).toContain("Temporarily overloaded");
    expect(wire).not.toMatch(/network_error|message_stop|stream_disconnected/);
  });

  it("does not turn early Google usage or a padded sentinel into a successful empty generation", async () => {
    const shell = { candidates: [{ content: { parts: [{ text: "" }] } }],
      usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 0, totalTokenCount: 7 } };
    const { tokens, outcome, wire } = await run(`  ${frame(shell)}\tdata:[DONE]\r\n\r\n`, F.GEMINI, F.GEMINI);
    expect(outcome).toMatchObject({ failed: true, status: 502 });
    expect(tokens.prompt_tokens).toBe(7);
    expect(wire).not.toMatch(/\[DONE\]|event:/);
    expect(events(wire).at(-1).error).toMatchObject({ code: 502, status: "UNAVAILABLE" });
  });

  it.each([F.GEMINI, F.OPENAI, F.CLAUDE, native])("does not invent success after a malformed Google tool finish on %s", async format => {
    const initial = { candidates: [{ content: { parts: [{ text: "thought before failure", thought: true }] } }] };
    const failed = { candidates: [{ finish_reason: "MALFORMED_FUNCTION_CALL" }],
      usageMetadata: { promptTokenCount: 7, thoughtsTokenCount: 3, totalTokenCount: 10 } };
    const { output, tokens, outcome, wire } = await run(frame(initial) + frame(failed), format, F.GEMINI);
    expect(outcome).toMatchObject({ failed: true, status: 502 });
    expect(tokens).toMatchObject(chatUsage);
    expect(wire).toContain("thought before failure");
    expect(wire).not.toMatch(/message_stop|response.completed|"finish_reason":"stop"/);
    if (format === F.GEMINI) {
      expect(output.at(-1).error).toMatchObject({ code: 502, status: "UNAVAILABLE" });
      expect(wire).not.toContain("event:");
    } else {
      const terminal = output.at(-1);
      expect((terminal.response || terminal).error.code).toBe("malformed_function_call");
    }
  });

  it("emits Gemini-only keepalives and data frames, including a numeric post-commit error", async () => {
    vi.useFakeTimers();
    let upstream;
    const input = new ReadableStream({ start(controller) { upstream = controller; } });
    const complete = vi.fn();
    const transform = createSSEStream({ sourceFormat: F.GEMINI, targetFormat: F.GEMINI, onStreamComplete: complete });
    const reader = pipeWithDisconnect({ body: input }, transform, createStreamController(), null, 200, 200, 10, F.GEMINI).getReader();
    await vi.advanceTimersByTimeAsync(10);
    expect(decoder.decode((await reader.read()).value)).toBe("\n\n");
    const signature = "x".repeat(65537);
    const candidate = { candidates: [{ content: { parts: [{ text: "partial", thoughtSignature: signature }] } }] };
    upstream.enqueue(encoder.encode(`data:\r\n\r\n  data:   \r\n\r\nevent: message\r\n\t ${frame(candidate)}`));
    expect(decoder.decode((await reader.read()).value)).toBe(`data: ${JSON.stringify(candidate)}\n\n`);
    upstream.enqueue(encoder.encode(frame({ error: { message: "Overloaded", code: "503" } }, "error")));
    const error = decoder.decode((await reader.read()).value);
    expect(error).toMatch(/^data: \{/);
    expect(events(error)).toEqual([{ error: { code: 503, status: "UNAVAILABLE", message: "Overloaded" } }]);
    expect((await reader.read()).done).toBe(true);
    expect(complete.mock.calls[0][3]).toMatchObject({ failed: true, status: 503 });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("Google batch forwarding and account health", () => {
  const usageMetadata = { promptTokenCount: 7, candidatesTokenCount: 3, totalTokenCount: 10 };
  const partial = { candidates: [{ content: { parts: [{ text: "partial" }] } }] };
  const terminal = { candidates: [{ finishReason: "STOP" }], usageMetadata };
  const quota = { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exhausted",
    details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "37s", private: "discard this" }] } };
  async function route(payload, json = false) {
    const ctx = { body: { model: "fixture" }, provider: "antigravity", model: "fixture", sourceFormat: F.OPENAI,
      targetFormat: F.ANTIGRAVITY, requestStartTime: Date.now(), stream: true, connectionId: "account-1",
      onRequestSuccess: vi.fn(), onStreamFailed: vi.fn() };
    const providerResponse = json ? Response.json(payload) :
      new Response(fragmented(frame(payload)), { headers: { "content-type": "text/event-stream" } });
    const result = await handleStreamingResponse({ ...ctx, ...buildOnStreamComplete(ctx), providerResponse,
      streamController: createStreamController({ log: { errorLine: vi.fn() } }) });
    return { ...ctx, ...result, wire: await result.response.text() };
  }

  it.each([F.GEMINI, F.OPENAI])("waits for split Google counters and enriches the %s trailer without duplicating output", async format => {
    vi.useFakeTimers();
    const complete = vi.fn(), cancel = vi.fn();
    let upstream;
    const input = new ReadableStream({ start(controller) { upstream = controller; }, cancel });
    const transform = createSSEStream({ sourceFormat: format, targetFormat: F.GEMINI, onStreamComplete: complete });
    const output = new Response(pipeWithDisconnect({ body: input }, transform, createStreamController(), null, 10000, 10000, 0, format)).text();
    const first = { candidates: [{ content: { parts: [null, { text: "answer" }] } }],
      usage_metadata: { prompt_token_count: 7, cached_content_token_count: 2, candidates_token_count: 1 } };
    const last = { candidates: [{ finish_reason: "STOP" }], usage_metadata: { prompt_token_count: 7 } };
    upstream.enqueue(encoder.encode(frame(first) + frame(last)));
    await vi.advanceTimersByTimeAsync(SSE_COMPLETION_GRACE_MS - 1);
    expect(complete).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    upstream.enqueue(encoder.encode(frame({ usage_metadata: { candidates_token_count: 2, thoughts_token_count: 1, total_token_count: 10 } })));
    const wire = await output;
    const frames = events(wire);
    expect(wire.match(/"answer"/g)).toHaveLength(1);
    expect(complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0][1]).toMatchObject({ ...chatUsage, cached_tokens: 2, reasoning_tokens: 1 });
    expect(complete.mock.calls[0][3].failed).toBe(false);
    if (format === F.GEMINI) {
      expect(frames.at(-1).usageMetadata).toMatchObject({
        promptTokenCount: 7, candidatesTokenCount: 2, thoughtsTokenCount: 1, totalTokenCount: 10, cachedContentTokenCount: 2,
      });
      expect(frames.filter(event => event.candidates?.[0]?.finishReason)).toHaveLength(1);
    } else expect(frames.at(-1).usage).toMatchObject(chatUsage);
    expect(cancel).toHaveBeenCalledOnce();
    expect(input.locked).toBe(false);
  });

  it("preserves a typed tool assembly failure first discovered at the trailer deadline", async () => {
    vi.useFakeTimers();
    const complete = vi.fn(), cancel = vi.fn();
    const call = { name: "search", willContinue: true, partialArgs: [{ jsonPath: "$.private_input[1000]", numberValue: 1 }] };
    const terminal = { candidates: [{ content: { parts: [{ functionCall: call }] }, finishReason: "STOP" }] };
    const input = new ReadableStream({ start(controller) {
      controller.enqueue(encoder.encode(frame({ ...partial, usageMetadata }) + frame(terminal)));
    }, cancel });
    const transform = createSSEStream({ sourceFormat: F.OPENAI, targetFormat: F.VERTEX, onStreamComplete: complete });
    const output = new Response(pipeWithDisconnect({ body: input }, transform, createStreamController(), null, 10000, 10000, 0)).text();
    await vi.advanceTimersByTimeAsync(SSE_COMPLETION_GRACE_MS);
    const wire = await output;
    expect(events(wire).at(-1).error).toMatchObject({ code: "malformed_function_call" });
    expect(wire).not.toMatch(/private_input|network_error|"finish_reason":"stop"|"tool_calls":/);
    expect(complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0][1]).toMatchObject(chatUsage);
    expect(complete.mock.calls[0][3]).toMatchObject({ failed: true, status: 502 });
    expect(cancel).toHaveBeenCalledOnce();
    expect(input.locked).toBe(false);
  });

  it.each([false, true])("keeps a charged 429 after an apparent finish in a batch (wrapped=%s)", async wrapped => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const records = [partial, terminal, quota];
    const { wire, onStreamFailed, onRequestSuccess } = await route(wrapped ? { data: records } : records);
    expect(wire).toContain("partial");
    expect(wire).not.toMatch(/discard this|RetryInfo|resetsAtMs|"finish_reason":"stop"/);
    expect(events(wire).at(-1)).toHaveProperty("error");
    expect(onRequestSuccess).not.toHaveBeenCalled();
    expect(onStreamFailed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: 429, resetsAtMs: Date.now() + 37000 }));
    expect(db.enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      connectionId: "account-1", status: "error", tokens: expect.objectContaining(chatUsage),
    }));
  });

  it("returns a real pre-stream HTTP error, deadline and measured usage for a JSON batch", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { response, wire, onStreamFailed, onRequestSuccess } = await route([{ usageMetadata }, quota], true);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("37");
    expect(wire).not.toMatch(/discard this|RetryInfo|resetsAtMs/);
    expect(onStreamFailed).not.toHaveBeenCalled();
    expect(onRequestSuccess).not.toHaveBeenCalled();
    expect(db.enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      connectionId: "account-1", status: "error", tokens: expect.objectContaining(chatUsage),
    }));
  });

  it("does not cool an account for a typed request-scoped Google denial", async () => {
    const denial = { error: { code: 403, status: "PERMISSION_DENIED", message: "Unsupported client", details: [
      { "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "UNSUPPORTED_CLIENT", domain: "cloudcode-pa.googleapis.com" },
    ] }, usageMetadata };
    const { wire, onStreamFailed, onRequestSuccess } = await route(denial);
    expect(events(wire).at(-1)).toHaveProperty("error");
    expect(onRequestSuccess).not.toHaveBeenCalled();
    expect(onStreamFailed).not.toHaveBeenCalled();
    expect(db.enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      connectionId: "account-1", status: "error", tokens: expect.objectContaining(chatUsage),
    }));
  });

  it("preserves ordered successful Google records and rejects malformed elements before forwarding", async () => {
    const { wire, onRequestSuccess } = await route([partial, terminal]);
    expect(wire).toContain("partial");
    expect(wire.match(/"finish_reason":"stop"/g)).toHaveLength(1);
    expect(onRequestSuccess).toHaveBeenCalledOnce();
    const rejected = await route([partial, null, terminal]);
    expect(rejected.wire).not.toContain("partial");
    expect(rejected.wire).toContain("network_error");
    expect(rejected.onRequestSuccess).not.toHaveBeenCalled();
  });
});

describe("request ownership through terminal cleanup", () => {
  it("stops at the usage deadline even if incoming heartbeats continually win the read race", async () => {
    vi.useFakeTimers();
    const transform = createSSEStream({ targetFormat: native, sourceFormat: native });
    const output = new Response(transform.readable).text();
    const writer = transform.writable.getWriter();
    await writer.write(encoder.encode(frame(snapshot({ status: "completed" }))));
    vi.setSystemTime(Date.now() + SSE_COMPLETION_GRACE_MS + 1);
    await writer.write(encoder.encode(": heartbeat\n\n"));
    await writer.write(encoder.encode(frame({ usage: { input_tokens: 700, output_tokens: 300 } })));
    await writer.close();
    const terminal = events(await output);
    expect(terminal).toMatchObject([{ type: "response.completed" }]);
    expect(terminal[0].response).not.toHaveProperty("usage");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("fails an empty-read stall without resetting activity or waiting for cancellation acknowledgment", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let upstream;
    const onActivity = vi.fn(), ack = Promise.withResolvers(), cancel = vi.fn(() => ack.promise);
    const input = new ReadableStream({ start(controller) { upstream = controller; }, cancel });
    const result = convertResponsesStreamToJson(input, { stallTimeoutMs: 100, onActivity });
    try {
      upstream.enqueue(encoder.encode(frame({ type: "response.output_text.delta", delta: "partial" })));
      await vi.advanceTimersByTimeAsync(90);
      upstream.enqueue(new Uint8Array());
      await vi.advanceTimersByTimeAsync(10);
      expect(await result).toMatchObject({ status: "failed", error: { code: "stream_stall_timeout" } });
      expect(onActivity).toHaveBeenCalledOnce();
      expect(cancel).toHaveBeenCalledOnce();
      expect(input.locked).toBe(false);
    } finally { ack.resolve(); }
  });

  it.each(["write", "abort"])("releases pump ownership even when a downstream %s never settles", async blocked => {
    const started = Promise.withResolvers(), ack = Promise.withResolvers();
    const input = new ReadableStream({ start(controller) { controller.enqueue(encoder.encode("partial")); } });
    const transform = { readable: new ReadableStream(), writable: new WritableStream({
      write() { started.resolve(); if (blocked === "write") return ack.promise; },
      abort() { if (blocked === "abort") return ack.promise; },
    }) };
    const output = pipeWithDisconnect({ body: input }, transform, createStreamController(), null, 0, 0, 0);
    try {
      await started.promise;
      await output.cancel("reader closed");
      expect(input.locked).toBe(false);
      expect(transform.readable.locked).toBe(false);
      expect(transform.writable.locked).toBe(false);
    } finally { ack.resolve(); }
  });

  it("accounts only the interrupted Responses attempt when several response bodies share one buffered chunk", async () => {
    const ctx = { body: { model: "fixture" }, provider: "codex", model: "fixture", sourceFormat: native, targetFormat: native,
      requestStartTime: Date.now(), stream: true, connectionId: "current" };
    const raw = frame({ type: "response.output_text.delta", delta: "partial" }).repeat(10) +
      frame(snapshot({ status: "completed", usage })) + frame(snapshot({ id: "resp_other", status: "completed", usage: { input_tokens: 700, output_tokens: 300 } }));
    const cancel = vi.fn();
    const input = new ReadableStream({ start(controller) { controller.enqueue(encoder.encode(raw)); }, cancel });
    const result = await handleStreamingResponse({ ...ctx, ...buildOnStreamComplete(ctx), streamController: createStreamController(),
      providerResponse: new Response(input, { headers: { "content-type": "text/event-stream" } }) });
    const reader = result.response.body.getReader();
    expect(decoder.decode((await reader.read()).value)).toContain("partial");
    await reader.cancel("reader left");
    expect(db.enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      connectionId: "current", status: "aborted", tokens: expect.objectContaining(chatUsage),
    }));
    expect(input.locked).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("does not retain a caller's mutable text history to estimate a long-running Chat response", async () => {
    const body = { model: "fixture", messages: [{ role: "user", content: "original text".repeat(800) }] };
    const expected = estimateInputTokens(body);
    const complete = vi.fn();
    const transform = createSSEStream({ body, targetFormat: F.OPENAI, sourceFormat: F.OPENAI, onStreamComplete: complete });
    body.messages[0].content = "a different request";
    const wire = await new Response(fragmented(frame(chat("answer", "stop")) + "data: [DONE]\n\n").pipeThrough(transform)).text();
    expect(wire).toContain("answer");
    expect(complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0][1]).toMatchObject({ prompt_tokens: expected, estimated: true });
  });

  it.each(["media", "tool history"])("keeps only metadata and a stable %s fallback estimate after dispatch", async kind => {
    const secret = "synthetic-private-content".repeat(512);
    const inputItem = kind === "tool history" ? { type: "function_call_output", call_id: "c", output: secret } : { role: "user", content: [
      { type: "input_text", text: "Describe this" }, { type: "input_image", image_url: `data:image/png;base64,${secret}` },
    ] };
    const request = { model: "alias", service_tier: "fast", input: [inputItem] };
    const expected = estimateInputTokens(request);
    const original = Proxy.revocable(request, {});
    const client = Proxy.revocable({ body: original.proxy, endpoint: "/v1/responses" }, {});
    const wireBody = Proxy.revocable({ ...request, model: "gpt-5.5" }, {});
    let upstream;
    const input = new ReadableStream({ start(controller) { upstream = controller; } });
    const ctx = { body: original.proxy, clientRawRequest: client.proxy, finalBody: wireBody.proxy, provider: "codex", model: "gpt-5.5",
      sourceFormat: native, targetFormat: native, requestStartTime: Date.now(), stream: true, connectionId: "fixture" };
    const result = await handleStreamingResponse({ ...ctx, ...buildOnStreamComplete(ctx), streamController: createStreamController(),
      providerResponse: new Response(input, { headers: { "content-type": "text/event-stream" } }) });
    original.revoke(); wireBody.revoke(); client.revoke();
    upstream.enqueue(encoder.encode(frame({ type: "response.output_text.delta", delta: "image answer" }) +
      frame(snapshot({ status: "completed", service_tier: "default" })) + "data: [DONE]\n\n"));
    const wire = await result.response.text();
    expect(wire).toContain("image answer");
    expect(db.enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      connectionId: "fixture", endpoint: "/v1/responses", status: "ok", tokens: expect.objectContaining({
        estimated: true, prompt_tokens: expected, requestedServiceTier: "fast", actualServiceTier: "default",
      }),
    }));
    expect(db.saveRequestDetail.mock.calls.map(([detail]) => detail.status)).toEqual(["streaming", "success"]);
    expect(JSON.stringify(db.saveRequestDetail.mock.calls)).not.toContain(secret);
  });
});
