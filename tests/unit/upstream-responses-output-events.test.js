import { describe, expect, it, vi } from "vitest";
import { FORMATS as F } from "open-sse/translator/formats.js";
import { initState, translateResponse } from "open-sse/translator/index.js";
import { createSSEStream } from "open-sse/utils/stream.js";

vi.mock("@/lib/usageDb.js", () => ({ trackPendingRequest() {}, appendRequestLog: async () => {} }));

const usage = { prompt_tokens: 13, completion_tokens: 5, total_tokens: 18 };
const trailer = { choices: [], usage };
const chat = (delta, finish_reason = null) => ({ id: "chatcmpl-fixture", choices: [{ index: 0, delta, finish_reason }] });
const call = (index, args, name) => ({ index, ...(name ? { id: `call_${index}` } : {}), function: { name, arguments: args } });
const responseEvents = (events, type) => events.filter(event => event.type === type);

async function stream(targetFormat, sourceFormat, chunks, body = {}) {
  const onStreamComplete = vi.fn();
  const input = chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
  const wire = await new Response(new Response(input).body.pipeThrough(createSSEStream({
    targetFormat, sourceFormat, body, onStreamComplete, model: "fixture",
  }))).text();
  const events = wire.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
  expect(onStreamComplete).toHaveBeenCalledOnce();
  return { events, wire, completion: onStreamComplete.mock.calls[0] };
}

describe("Chat tool arguments after a premature finish", () => {
  it.each([true, false])("closes each tool once, after all arguments, with repeated finish=%s", async repeat => {
    const { events, completion } = await stream(F.OPENAI, F.OPENAI_RESPONSES, [
      { ...chat({ tool_calls: [call(8, "{", "lookup"), call(1, "{}", "ping")] }, "tool_calls"),
        usage: { prompt_tokens: 10, completion_tokens: 1 } },
      chat({ tool_calls: [call(8, '"value":')] }, repeat ? "tool_calls" : null),
      chat({ tool_calls: [call(8, '"x"}')] }, repeat ? "tool_calls" : null), trailer,
    ]);
    const deltas = responseEvents(events, "response.function_call_arguments.delta").filter(event => event.item_id === "fc_call_8");
    const done = responseEvents(events, "response.function_call_arguments.done").filter(event => event.item_id === "fc_call_8");
    const output = responseEvents(events, "response.output_item.done").find(event => event.item.call_id === "call_8");
    expect(deltas.map(event => event.delta).join("")).toBe('{"value":"x"}');
    expect(done).toMatchObject([{ arguments: '{"value":"x"}', output_index: 0 }]);
    expect(events.indexOf(deltas.at(-1))).toBeLessThan(events.indexOf(done[0]));
    expect(events.indexOf(done[0])).toBeLessThan(events.indexOf(output));
    expect(responseEvents(events, "response.completed")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "response.completed", response: {
      usage: { input_tokens: 13, output_tokens: 5, total_tokens: 18 },
      output: [{ call_id: "call_8", arguments: done[0].arguments }, { call_id: "call_1", arguments: "{}" }],
    } });
    expect(events.at(-1).response.output[0]).toEqual(output.item);
    expect(completion[1]).toMatchObject(usage);
  });

  it("keeps an unresolved opener private until its name and input arrive after finish", async () => {
    const { events } = await stream(F.OPENAI, F.OPENAI_RESPONSES, [
      chat({ tool_calls: [{ id: "call_pending", index: 3, function: { name: "look", arguments: "{" } }] }, "tool_calls"),
      chat({ tool_calls: [{ index: 3, function: { name: "up", arguments: "}" } }] }), trailer,
    ], { tools: [{ type: "function", name: "lookup" }] });
    expect(responseEvents(events, "response.output_item.added")).toMatchObject([{ item: { call_id: "call_pending", name: "lookup" } }]);
    expect(events.at(-1).response.output).toMatchObject([{ call_id: "call_pending", name: "lookup", arguments: "{}" }]);
  });

  it("lets a late content filter supersede an unfinished tool handoff", async () => {
    const { events } = await stream(F.OPENAI, F.CLAUDE, [
      chat({ tool_calls: [call(0, "{", "lookup")] }, "tool_calls"),
      chat({ tool_calls: [call(0, "}")] }, "content_filter"), trailer,
    ]);
    expect(responseEvents(events, "message_delta")).toMatchObject([{ delta: { stop_reason: "refusal" } }]);
    expect(events.at(-1).type).toBe("message_stop");
  });

  it("does not close a Messages block on an early finish or an earlier usage-only frame", async () => {
    const { events, wire } = await stream(F.OPENAI, F.CLAUDE, [
      chat({ content: "Before" }), { choices: [], usage: { prompt_tokens: 9, completion_tokens: 1 } },
      chat({ content: " tools." }), { ...chat({ tool_calls: [call(0, "{", "lookup"), call(1, '{"extra":{}', "Read")] }, "tool_calls"), usage },
      chat({ tool_calls: [call(1, ',"limit":5000}'), call(0, '"ok":true}')] }, "tool_calls"), trailer,
    ]);
    expect(events.filter(e => e.delta?.type === "text_delta").map(e => e.delta.text).join("")).toBe("Before tools.");
    for (const [index, expected] of [[1, { ok: true }], [2, { extra: {}, limit: 2000 }]]) {
      const block = events.filter(e => e.index === index);
      expect(block[0].type).toBe("content_block_start");
      expect(block.at(-1).type).toBe("content_block_stop");
      expect(responseEvents(block, "content_block_stop")).toHaveLength(1);
      expect(JSON.parse(block.map(e => e.delta?.partial_json || "").join(""))).toEqual(expected);
    }
    expect(responseEvents(events, "message_delta")).toMatchObject([{ delta: { stop_reason: "tool_use" }, usage: { input_tokens: 13, output_tokens: 5 } }]);
    expect(responseEvents(events, "message_stop")).toHaveLength(1);
    expect(events.at(-1).type).toBe("message_stop");
    expect(wire).not.toContain("[DONE]");
  });
});

it("allocates contiguous item indexes at announcement and keeps explicit and inferred phases through the terminal", async () => {
  const { events } = await stream(F.OPENAI, F.OPENAI_RESPONSES, [
    chat({ content: "Progress" }), chat({ reasoning: "Check" }), chat({ content: "Next", phase: "commentary" }),
    chat({ tool_calls: [call(3, "", "look")] }), chat({ reasoning_content: "More" }),
    chat({ tool_calls: [call(3, "{}", "up")] }), chat({ content: "Answer" }, "stop"), trailer,
  ], { tools: [{ type: "function", name: "lookup" }] });
  const added = responseEvents(events, "response.output_item.added");
  expect(added.map(e => [e.output_index, e.item.type])).toEqual([
    [0, "message"], [1, "reasoning"], [2, "message"], [3, "reasoning"], [4, "function_call"], [5, "message"],
  ]);
  const done = responseEvents(events, "response.output_item.done");
  const output = events.at(-1).response.output;
  expect(done).toHaveLength(added.length);
  for (const event of done) {
    expect(event.item.id).toBe(added[event.output_index].item.id);
    expect(output[event.output_index]).toEqual(event.item);
  }
  expect(output[0].content[0].text).toBe("Progress");
  expect(output[2]).toMatchObject({ phase: "commentary", content: [{ text: "Next" }] });
  expect(output[4]).toMatchObject({ name: "lookup", arguments: "{}" });
  expect(output[5]).toMatchObject({ phase: "final_answer", content: [{ text: "Answer" }] });
});

it("does not overwrite an explicit commentary phase with a stop inference", async () => {
  const { events } = await stream(F.OPENAI, F.OPENAI_RESPONSES, [chat({ phase: "commentary", content: "Update" }, "stop"), trailer]);
  expect(responseEvents(events, "response.output_item.done")[0].item.phase).toBe("commentary");
  expect(events.at(-1).response.output[0].phase).toBe("commentary");
});

it("keeps phase boundaries and all measured usage details when a Chat provider forces a later trailer", async () => {
  const prompt_tokens_details = { cached_tokens: 2, audio_tokens: 1 };
  const completion_tokens_details = { reasoning_tokens: 1, audio_tokens: 2, accepted_prediction_tokens: 0, rejected_prediction_tokens: 1 };
  const { events } = await stream(F.OPENAI, F.OPENAI_RESPONSES, [
    chat({ content: "Update", phase: "commentary" }), chat({ content: "Answer", phase: "final_answer" }, "stop"),
    { choices: [], usage: { ...usage, prompt_tokens_details, completion_tokens_details } },
  ]);
  expect(events.at(-1).response).toMatchObject({
    output: [{ phase: "commentary", content: [{ text: "Update" }] }, { phase: "final_answer", content: [{ text: "Answer" }] }],
    usage: { input_tokens: 13, output_tokens: 5, total_tokens: 18, input_tokens_details: prompt_tokens_details, output_tokens_details: completion_tokens_details },
  });
});

it("separates visible text on both sides of an inline reasoning span in one Chat delta", async () => {
  const { events } = await stream(F.OPENAI, F.OPENAI_RESPONSES, [chat({ content: "Before<think>Plan</think>After" }, "stop"), trailer]);
  expect(events.at(-1).response.output).toMatchObject([
    { type: "message", content: [{ text: "Before" }] }, { type: "reasoning", summary: [{ text: "Plan" }] },
    { type: "message", phase: "final_answer", content: [{ text: "After" }] },
  ]);
});

it("reports native Responses failures to Messages as an error, never as answer text or an end_turn", async () => {
  const { events, wire, completion } = await stream(F.OPENAI_RESPONSES, F.CLAUDE, [
    { type: "response.output_text.delta", delta: "Partial" },
    { type: "response.failed", response: { status: "failed", error: { code: "upstream_error", message: "Unavailable" } } },
  ]);
  expect(events.at(-1)).toMatchObject({ type: "error", error: { message: "Unavailable" } });
  expect(wire).not.toMatch(/message_stop|end_turn|\\[Error\\]/);
  expect(completion[3].failed).toBe(true);
});

it.each([F.OPENAI, F.CLAUDE])("keeps a Responses answer separate from interleaved unkeyed reasoning for %s", async client => {
  const first = { type: "message", id: "msg_first", content: [{ type: "output_text", text: "Start." }] };
  const thought = { type: "reasoning", id: "rs_one", encrypted_content: "not-readable",
    summary: [{ type: "summary_text", text: "" }, { type: "summary_text", text: "Plan!" }] };
  const answer = { type: "message", id: "msg_next", content: [{ type: "output_text", text: "3973" }] };
  const { events, wire, completion } = await stream(F.OPENAI_RESPONSES, client, [
    { type: "response.output_item.done", item: first, output_index: 0 },
    { type: "response.output_item.added", output_index: 1, item: { type: "reasoning", id: thought.id } },
    { type: "response.reasoning_summary_text.delta", summary_index: 1, delta: "Plan" },
    { type: "response.output_item.done", output_index: 1, item: thought },
    { type: "response.content_part.added", item_id: answer.id, output_index: 2, content_index: 0, part: { type: "output_text", text: "" } },
    { type: "response.output_text.delta", delta: "39" }, { type: "response.output_text.delta", delta: "73" },
    { type: "response.output_text.done", item_id: answer.id, output_index: 2, text: "3973" },
    { type: "response.completed", response: { status: "completed", output: [first, thought, answer], usage: { input_tokens: 13, output_tokens: 5 } } },
  ]);
  const order = client === F.OPENAI
    ? events.flatMap(e => e.choices || []).map(({ delta }) => delta.reasoning_content || delta.content).filter(Boolean)
    : events.map(e => e.delta?.thinking || e.delta?.text).filter(Boolean);
  expect(order).toEqual(["Start.", "Plan", "!", "39", "73"]);
  expect(completion[0]).toMatchObject({ thinking: "Plan!", content: "Start.3973" });
  expect(wire).not.toContain("not-readable");
  if (client === F.CLAUDE) expect(responseEvents(events, "content_block_start").map(e => e.content_block.type)).toEqual(["text", "thinking", "text"]);
});

it("maps a Claude SSE error to a failed Responses terminal rather than emitting answer content", async () => {
  const { events, completion } = await stream(F.CLAUDE, F.OPENAI_RESPONSES, [
    { type: "message_start", message: { id: "msg_fixture" } },
    { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
  ]);
  expect(events.at(-1)).toMatchObject({ type: "response.failed", response: { status: "failed", error: { message: "Overloaded" } } });
  expect(events.some(event => event.type === "response.completed" || event.type === "response.output_text.delta")).toBe(false);
  expect(completion[3].failed).toBe(true);
});

it("forwards each Claude input fragment immediately without repeating the call ID or snapshot", () => {
  const state = initState(F.OPENAI);
  const push = frame => translateResponse(F.CLAUDE, F.OPENAI, frame, state);
  push({ type: "message_start", message: { id: "msg_fixture" } });
  const opener = push({ type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "tool_one", name: "lookup", input: {} } });
  expect(opener[0].choices[0].delta.tool_calls[0].id).toBe("tool_one");
  for (const partial_json of ['{"city":', '"Tokyo"}']) {
    const chunk = push({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json } });
    expect(chunk[0].choices[0].delta.tool_calls).toEqual([{ index: 0, function: { arguments: partial_json } }]);
  }
  expect(push({ type: "content_block_stop", index: 2 })).toEqual([]);
});
