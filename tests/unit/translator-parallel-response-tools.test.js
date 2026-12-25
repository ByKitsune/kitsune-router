import { describe, expect, it } from "vitest";
import { initState, translateRequest, translateResponse } from "../../open-sse/translator/index.js";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
import { openaiResponsesObjectToCompletion } from "../../open-sse/translator/response/openai-responses.js";
import { decloakOpenAIChunk, restoreOpenAIToolNameDeltas } from "../../open-sse/utils/toolCompressor.js";

const chat = F.OPENAI;
const responses = F.OPENAI_RESPONSES;
const request = (source, target, body) => translateRequest(source, target, "fixture", body, false);
const raw = 'first line\n{"input":"literal", "name":"run"}\n二';
const args = '{ "node":{"node":1}, "fraction":1.00 }';
const chatDelta = (tool_calls, finish_reason = null, index = 0) => ({ choices: [{ index, delta: { tool_calls }, finish_reason }] });
const callsOf = chunks => chunks.flatMap(chunk => chunk.choices[0].delta.tool_calls ?? []);

describe("parallel Chat and Responses replay", () => {

  it.each([[{}, false], [{ is_error: false }, false], [{ is_error: true }, true], [{ status: "error" }, true]])(
    "uses only typed Responses tool failure signals for Claude and Gemini (%j)", (status, failed) => {
      const output = "[tool_error] literal text";
      const body = { input: [
        { role: "user", content: "Check a string" },
        { type: "function_call", name: "read", call_id: "turn", arguments: "{}" },
        { type: "function_call_output", call_id: "turn", output, ...status },
      ] };
      const original = structuredClone(body);
      const messages = request(responses, F.CLAUDE, body).messages;
      expect(messages.flatMap(message => message.content).find(part => part.type === "tool_result"))
        .toMatchObject({ tool_use_id: "turn", is_error: failed, content: output });
      const parts = request(responses, F.GEMINI, body).contents.flatMap(turn => turn.parts);
      expect(parts.find(part => part.functionResponse).functionResponse.response).toEqual({ result: output, ...(failed && { error: true }) });
      expect(body).toEqual(original);
    });
  it("reserves later explicit replies and pairs mixed missing IDs only with compatible calls of this turn", () => {
    const input = [
      { type: "function_call", call_id: "old", name: "run", arguments: "{}" },
      { role: "user", content: "Start a new turn" },
      { type: "custom_tool_call", namespace: "shell", call_id: "raw", name: "run", input: raw },
      { type: "function_call", call_id: "first", name: "run", arguments: args },
      { type: "function_call", call_id: "second", name: "run", arguments: "{}" },
      { role: "tool", content: "second answer" },
      { type: "custom_tool_call_output", output: "failed", is_error: true },
      { role: "tool", tool_call_id: "first", content: "first answer" },
      { type: "function_call_output", output: "unpaired" },
    ];
    const body = { input, tools: [{ type: "function", name: "run" },
      { type: "namespace", name: "shell", tools: [{ type: "custom", name: "run" }] }] };
    const before = structuredClone(body);
    const out = request(responses, chat, body);
    const tools = out.messages[2].tool_calls;
    expect(tools.map(call => call.function.arguments)).toEqual([JSON.stringify({ input: raw }), args, "{}"]);
    expect(tools[0].function.name).toBe(out.tools[1].function.name);
    expect(out.messages.slice(3).map(msg => [msg.tool_call_id, msg.content])).toEqual([
      ["second", "second answer"], ["raw", "[tool_error] failed"], ["first", "first answer"],
    ]);
    expect(body).toEqual(before);
  });

  it("preserves exact native Chat custom input, long aliases, typed selectors and reversed outputs", () => {
    const name = "long_command_".repeat(8);
    const id = "custom-call-".repeat(8);
    const custom = { type: "custom", custom: { name } };
    const fn = { type: "function", function: { name: "run" } };
    const body = { tools: [custom, fn], tool_choice: { type: "allowed_tools", allowed_tools: { mode: "required", tools: [custom] } },
      messages: [{ role: "assistant", content: null, tool_calls: [
        { id, type: "custom", custom: { name, input: raw } },
        { id: "normal", type: "function", function: { name: "run", arguments: args } },
      ] }, { role: "tool", content: "regular" }, { role: "tool", tool_call_id: id, content: "freeform" }] };
    const before = structuredClone(body);
    const out = request(chat, responses, body);
    const wire = out.tools[0].name;
    expect(wire).not.toBe(name);
    expect(out._toolNameMap.get(wire)).toBe(name);
    expect(out.tool_choice).toEqual({ type: "allowed_tools", mode: "required", tools: [{ type: "custom", name: wire }] });
    const callId = out.input[0].call_id;
    expect(callId.length).toBeLessThanOrEqual(64);
    expect(out.input).toEqual([
      { type: "custom_tool_call", call_id: callId, name: wire, input: raw },
      { type: "function_call", call_id: "normal", name: "run", arguments: args },
      { type: "function_call_output", call_id: "normal", output: "regular" },
      { type: "custom_tool_call_output", call_id: callId, output: "freeform" },
    ]);
    const value = { choices: [{ message: { tool_calls: [{ id, type: "custom", custom: { name: wire, input: raw } }] } }] };
    expect(decloakOpenAIChunk(value, out._toolNameMap).choices[0].message.tool_calls[0]).toEqual(body.messages[0].tool_calls[0]);
    expect(body).toEqual(before);
  });

  it("does not restore disabled aliases as freeform or scoped tools when the backend ignores selection", () => {
    const free = { type: "custom", name: "run" };
    const tools = [free, { type: "function", name: "inspect" }, { type: "namespace", name: "local", tools: [free] }];
    const choice = { type: "function", name: "inspect" };
    for (const declarations of [tools, tools.slice(0, 2)]) {
      const out = request(responses, chat, { input: "test", tools: declarations, tool_choice: choice });
      const state = { ...initState(responses), toolNameMap: out._toolNameMap, customToolNames: new Set(out._customToolNames) };
      const calls = out.tools.map((tool, index) => ({ index, id: `call_${index}`, function: { name: tool.function.name, arguments: args } }));
      const events = [chatDelta(calls, "stop"), null].flatMap(frame => translateResponse(chat, responses, frame, state));
      const output = events.at(-1).data.response.output;
      expect(output.map(item => [item.type, item.name, item.namespace])).toEqual(
        calls.map(call => ["function_call", call.function.name, undefined]));
    }
  });

  it("keeps the first call's slot while arguments and a later complete tool precede its name suffix", () => {
    const state = { ...initState(responses), declaredToolNames: new Set(["run", "run_code", "read"]), customToolNames: new Set(["run_code"]) };
    const input = JSON.stringify({ input: raw });
    const frames = [chatDelta([
      { index: 7, id: "custom", function: { name: "run", arguments: input.slice(0, 8) } },
      { index: 1, id: "fn", function: { name: "read", arguments: args.slice(0, 5) } },
    ]), chatDelta([
      { index: 1, function: { arguments: args.slice(5) } },
      { index: 7, function: { name: "_code", arguments: input.slice(8) } },
    ]), chatDelta([], "stop"), null];
    const events = frames.flatMap(frame => translateResponse(chat, responses, frame, state)).map(event => event.data);
    const identities = [{ call_id: "custom", name: "run_code", type: "custom_tool_call" }, { call_id: "fn", name: "read", type: "function_call" }];
    const starts = events.filter(event => event.type === "response.output_item.added");
    expect(starts.map(event => event.output_index)).toEqual([0, 1]);
    expect(starts.map(event => event.item)).toMatchObject(identities);
    expect(events.filter(event => event.type === "response.function_call_arguments.delta").map(e => e.delta).join("")).toBe(args);
    expect(events.filter(event => event.type === "response.custom_tool_call_input.delta").map(e => e.delta)).toEqual([raw]);
    const done = events.filter(event => event.type === "response.output_item.done").map(event => event.item);
    expect(done).toMatchObject([{ ...identities[0], input: raw }, { ...identities[1], arguments: args }]);
    expect(events.at(-1).response.output).toEqual(done);
  });

  it.each(["length", "content_filter"])("never promotes a %s tool turn to a completed call", reason => {
    const state = initState(responses);
    const partial = chatDelta([{ index: 0, id: "unfinished", function: { name: "read", arguments: '{"key":' } }], reason);
    const events = [partial, null].flatMap(event => translateResponse(chat, responses, event, state));
    expect(events.at(-1)).toMatchObject({ event: "response.incomplete", data: { response: {
      incomplete_details: { reason: reason === "length" ? "max_output_tokens" : reason },
      output: [{ call_id: "unfinished", status: "incomplete", arguments: '{"key":' }],
    } } });
    expect(openaiResponsesObjectToCompletion(events.at(-1).data.response).choices[0].finish_reason).toBe(reason);
  });
});

describe("Responses tool identity and snapshots", () => {
  const fn = { type: "function_call", name: "run", id: "function-item", call_id: "shared", arguments: args };
  const custom = { type: "custom_tool_call", name: "run", id: "shared", call_id: "raw", input: raw };
  const events = [
    { type: "response.output_item.added", output_index: 2, item: { ...fn, arguments: "" } },
    { type: "response.output_item.added", output_index: 5, item: { ...custom, input: "" } },
    { type: "response.custom_tool_call_input.delta", item_id: custom.id, delta: raw.slice(0, 7) },
    { type: "response.function_call_arguments.delta", item_id: fn.id, delta: args.slice(0, 9) },
    { type: "response.function_call_arguments.delta", output_index: 2, delta: args.slice(9, 14) },
    { type: "response.custom_tool_call_input.done", output_index: 5, input: raw },
    { type: "response.function_call_arguments.done", output_index: 2, arguments: args },
    { type: "response.output_item.done", item: custom, output_index: 5 },
    { type: "response.output_item.done", item: fn, output_index: 2 },
    { type: "response.completed", response: { object: "response", status: "completed", output: [fn, custom] } },
  ];

  it("keeps item IDs separate from call IDs, emits only exact missing suffixes and matches terminal JSON", () => {
    const state = initState(chat);
    const chunks = [...events, events[3], events.at(-1)].flatMap(event => translateResponse(responses, chat, event, state));
    const deltas = callsOf(chunks);
    const expected = openaiResponsesObjectToCompletion(events.at(-1).response).choices[0];
    expect(deltas.filter(delta => delta.id).map(delta => [delta.index, delta.id])).toEqual([[0, "shared"], [1, "raw"]]);
    expect(expected.message.tool_calls.map(call => call.function.arguments)).toEqual([args, JSON.stringify({ input: raw })]);
    for (const [index, call] of expected.message.tool_calls.entries()) {
      expect(deltas.filter(delta => delta.index === index).map(delta => delta.function.arguments).join("")).toBe(call.function.arguments);
    }
    expect(chunks.filter(chunk => chunk.choices[0].finish_reason).map(chunk => chunk.choices[0].finish_reason)).toEqual(["tool_calls"]);
  });

  it("flushes unreported custom input on success, not after a parallel request failed", () => {
    const success = initState(chat);
    const failed = initState(chat);
    for (const state of [success, failed]) translateResponse(responses, chat, events[1], state);
    translateResponse(responses, chat, { ...events[2], delta: raw }, success);
    translateResponse(responses, chat, { ...events[2], delta: "partial" }, failed);
    const error = translateResponse(responses, chat, { type: "response.failed", response: { status: "failed", error: { code: "upstream_error", message: "failed" } } }, failed);
    expect(error[0].error.message).toBe("failed");
    const stop = { type: "response.completed", response: { status: "completed", output: [] } };
    expect(translateResponse(responses, chat, stop, failed)).toEqual([]);
    const complete = translateResponse(responses, chat, stop, success);
    expect(callsOf(complete).map(call => call.function.arguments)).toEqual([JSON.stringify({ input: raw })]);
    expect(complete.at(-1).choices[0].finish_reason).toBe("tool_calls");
  });

  it("does not attach an unkeyed fragment to the last of two open calls or splice a conflicting snapshot", () => {
    const state = initState(chat);
    const second = { ...fn, call_id: "second", id: "second-item" };
    const deltas = callsOf([
      events[0], { type: "response.output_item.added", output_index: 3, item: second },
      { type: "response.function_call_arguments.delta", delta: "ambiguous" },
      { type: "response.function_call_arguments.delta", output_index: 2, delta: "{}" },
      { type: "response.completed", response: { output: [fn, second] } },
    ].flatMap(event => translateResponse(responses, chat, event, state)));
    expect(deltas.filter(delta => delta.function.arguments).map(delta => [delta.index, delta.function.arguments])).toEqual([[0, "{}"], [1, args]]);
  });
});

describe("parallel Chat wire-name buffering", () => {
  it("preserves a mixed opener, blocks its continuations, and keeps a second choice and stream independent", () => {
    const state = () => ({ names: new Map(), frames: [] });
    const left = state();
    const right = state();
    const names = new Map([["read_long", "left"], ["write_long", "write"]]);
    const restore = value => restoreOpenAIToolNameDeltas(value, names, left);
    const opener = chatDelta([
      { index: 7, id: "c", type: "custom", custom: { name: "read", input: "fi" } },
      { index: 1, id: "f", function: { name: "write_long", arguments: "{" } },
    ]);
    const before = structuredClone(opener);
    expect(restore(opener)).toEqual([]);
    expect(restore(chatDelta([{ index: 1, function: { arguments: "}" } }]))).toEqual([]);
    expect(restore(chatDelta([{ index: 4, id: "later", function: { name: "write_long", arguments: "{}" } }]))).toEqual([]);
    const independent = chatDelta([{ index: 7, id: "other", function: { name: "read_long", arguments: "{}" } }], null, 1);
    expect(callsOf(restore(independent))[0].function.name).toBe("left");
    expect(callsOf(restoreOpenAIToolNameDeltas(independent, new Map([["read_long", "right"]]), right))[0].function.name).toBe("right");
    const released = callsOf(restore(chatDelta([{ index: 7, custom: { name: "_long", input: "nal" } }])));
    expect(released.filter(call => call.id).map(call => call.id)).toEqual(["c", "f", "later"]);
    expect(released.filter(call => call.custom).map(call => call.custom)).toEqual([{ name: "left", input: "fi" }, { input: "nal" }]);
    expect(released.filter(call => call.index === 1).map(call => call.function.arguments).join("")).toBe("{}");
    expect(opener).toEqual(before);
  });

  it("resolves a large simultaneous fanout without repeatedly scanning the declaration set or copying the batch", () => {
    let visits = 0;
    class Names extends Set {
      *keys() { for (const name of super.keys()) { visits++; yield name; } }
    }
    const count = 256;
    const map = new Map(Array.from({ length: count }, (_, i) => [`alias_${i}`, `tool_${i}`]));
    const names = new Names(map.keys());
    let reads = 0;
    const tools = Array.from(map.keys(), (name, index) => ({ index, id: `call_${index}`, function: { name, arguments: args } }));
    const batch = new Proxy(tools, { get(target, key) {
      if (typeof key === "string" && /^\d+$/.test(key)) reads++;
      return target[key];
    } });
    const state = { names: new Map(), frames: [] };
    const output = restoreOpenAIToolNameDeltas(chatDelta(batch, "tool_calls"), map, state, names);
    expect(callsOf(output).map(call => call.function.name)).toEqual([...map.values()]);
    expect(visits).toBeLessThanOrEqual(2 * count);
    expect(reads).toBeLessThanOrEqual(5 * count);
  });
});
