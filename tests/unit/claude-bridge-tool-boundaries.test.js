import { describe, expect, it } from "vitest";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
import { openaiToClaudeRequest } from "../../open-sse/translator/request/openai-to-claude.js";

const model = "claude-opus-5-5";
const text = text => ({ type: "text", text });
const assistant = content => ({ role: "assistant", content });
const user = content => ({ role: "user", content });
const instruction = content => ({ role: "system", content });
const call = (id, slot) => ({ type: "tool_use", id, name: "inspect", input: { slot } });
const answer = (tool_use_id, content, extra) => ({ type: "tool_result", tool_use_id, content, ...extra });
const chatCall = (id, slot) => ({ id, type: "function", function: { name: "inspect", arguments: JSON.stringify({ slot }) } });
const chatAnswer = (tool_call_id, content, extra) => ({ role: "tool", tool_call_id, content, ...extra });
const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } };
const url = `data:image/png;base64,${image.source.data}`;
const literal = { text: "record not a text part", type: "row", role: "system", example: { type: "tool_use", input: { required: null } } };
const ids = ["job:/1", "job\\1", "job1"];
const wire = (source, target, body, provider = target === F.CLAUDE ? "anthropic" : "openai") => {
  const before = structuredClone(body);
  try {
    return translateRequest(source, target, target === F.CLAUDE ? model : "gpt-4.1", body, false, null, provider);
  } finally {
    expect(body).toEqual(before);
  }
};
const invalid = param => expect.objectContaining({ code: "unsupported_parameter", param });

it.each(["anthropic", "claude"])("keeps %s instruction blocks separate and queues updates behind a whole mixed parallel batch", provider => {
  const body = { messages: [
    instruction([text("Fixed prefix"), text("Keep these separate.")]), { role: "developer", content: "Policy" }, user("Inspect"),
    { role: "assistant", tool_calls: ids.map(chatCall) },
    { role: "developer", content: "First update" },
    chatAnswer(ids[2], [text("denied"), { type: "image_url", image_url: { url } }], { is_error: true }),
    user([text("First note"), answer(ids[1], literal)]), instruction("Second update"),
    chatAnswer(ids[0], "[tool_error] literal", { is_error: false }), user("Second note"),
  ] };
  const sent = wire(F.OPENAI, F.CLAUDE, body, provider);
  expect(sent.system.map(part => part.text)).toEqual(["Fixed prefix", "Keep these separate.", "Policy"]);
  expect(sent.system.filter(part => part.cache_control)).toEqual([sent.system.at(-1)]);
  expect(sent.messages.map(msg => msg.role)).toEqual(["user", "assistant", "user", "system", "system"]);
  const calls = sent.messages[1].content;
  expect(calls.map(block => block.name)).toEqual(["inspect", "inspect", "inspect"]);
  expect(calls.map(block => block.input.slot)).toEqual([0, 1, 2]);
  expect(new Set(calls.map(block => block.id)).size).toBe(3);
  expect(sent.messages[2].content).toMatchObject([
    answer(calls[2].id, [text("denied"), image], { is_error: true }),
    answer(calls[1].id, JSON.stringify(literal), { is_error: false }),
    answer(calls[0].id, "[tool_error] literal", { is_error: false }), text("First note"), text("Second note"),
  ]);
  expect(sent.messages.slice(3).map(msg => msg.content[0].text)).toEqual(["First update", "Second update"]);
  const chat = wire(F.CLAUDE, F.OPENAI, sent);
  expect(chat.messages.filter(msg => msg.role === "tool").map(msg => [msg.tool_call_id, msg.content])).toEqual([
    [calls[2].id, "[tool_error] denied"], [calls[1].id, JSON.stringify(literal)], [calls[0].id, "[tool_error] literal"],
  ]);
  expect(chat.messages.filter(msg => msg.role === "system").map(msg => msg.content)).toEqual([
    "Fixed prefix\nKeep these separate.\nPolicy", "First update", "Second update",
  ]);
});

it.each([F.OPENAI, F.OPENAI_RESPONSES])("delivers the actual split Messages replies before all context on %s, retaining opaque IDs and once-only media", target => {
  const request = { system: "Initial", messages: [user("Look"),
    assistant([{ type: "redacted_thinking", data: "private-bytes" }, ...ids.map(call)]),
    user([text("First note"), answer(ids[2], [text("failed"), image, literal], { status: "error" })]),
    instruction([text("Rule"), { type: "tool_result", content: "not an instruction" }]),
    { role: "developer", content: [text("Second rule")] }, user(answer(ids[0], "")),
    user([answer(ids[1], [literal]), text("Last note")]),
    assistant([call(ids[0], 3)]), user([answer(ids[0], "second batch")]),
  ] };
  const out = wire(F.CLAUDE, target, request);
  const entries = out.messages ?? out.input;
  const roles = entries.map(item => item.role || item.type);
  const reply = target === F.OPENAI ? "tool" : "function_call_output";
  const first = roles.indexOf(reply);
  expect(roles.slice(first, first + 8)).toEqual([reply, reply, reply, "user", "user", "system", "developer", "user"]);
  expect(entries.filter(item => (item.role || item.type) === reply).map(item => [item.tool_call_id ?? item.call_id, item.content ?? item.output])).toEqual([
    [ids[2], `[tool_error] failed\n${JSON.stringify(literal)}`], [ids[0], ""], [ids[1], JSON.stringify([literal])], [ids[0], "second batch"],
  ]);
  const serialized = JSON.stringify(out);
  expect(serialized.split(image.source.data)).toHaveLength(2);
  expect(serialized).not.toMatch(/private-bytes|not an instruction|No response received/);
  const returned = wire(target, F.CLAUDE, out);
  const uses = returned.messages.flatMap(msg => msg.content).filter(block => block.type === "tool_use");
  expect(uses.map(block => block.input.slot)).toEqual([0, 1, 2, 3]);
  expect(returned.messages.flatMap(msg => msg.content).filter(block => block.type === "tool_result").map(block => block.tool_use_id))
    .toEqual([uses[2].id, uses[0].id, uses[1].id, uses[3].id]);
});

it("preserves the namespace-selected same-name parallel calls and a freeform sibling without interpreting raw JSON input", () => {
  const raw = '{"input":"literal","role":"system"}\nsecond line';
  const choice = { type: "function", namespace: "audit", name: "inspect" };
  const request = { tools: [
    { type: "namespace", name: "audit", tools: [{ type: "function", name: "inspect", strict: true, parameters: {
      type: "object", additionalProperties: false, properties: { slot: { type: "integer" } }, required: ["slot"],
    } }] },
    { type: "namespace", name: "free", tools: [{ type: "custom", name: "inspect" }] },
  ], tool_choice: choice, parallel_tool_calls: false, input: [user("Compare"),
    ...ids.slice(0, 2).map((call_id, slot) => ({ type: "function_call", namespace: "audit", name: "inspect", call_id, arguments: JSON.stringify({ slot }) })),
    { type: "custom_tool_call", namespace: "free", name: "inspect", call_id: ids[2], input: raw },
    { type: "function_call_output", call_id: ids[1], output: "second" }, instruction("Do not summarize"),
    { type: "custom_tool_call_output", call_id: ids[2], output: "raw response" }, user("Include details"),
    { type: "function_call_output", call_id: ids[0], output: [{ type: "input_text", text: "first" }, { type: "input_image", image_url: url }], is_error: true },
  ] };
  const out = wire(F.OPENAI_RESPONSES, F.CLAUDE, request);
  const [fn, free] = out.tools;
  expect(fn.name).not.toBe(free.name);
  expect(fn.strict).toBe(true);
  expect(out.tool_choice).toEqual({ type: "tool", name: fn.name, disable_parallel_tool_use: true });
  const calls = out.messages[1].content;
  expect(calls.map(block => [block.name, block.input])).toEqual([[fn.name, { slot: 0 }], [fn.name, { slot: 1 }], [free.name, { input: raw }]]);
  expect(out.messages[2].content).toMatchObject([
    answer(calls[1].id, "second"), answer(calls[2].id, "raw response"), answer(calls[0].id, [text("first"), image], { is_error: true }), text("Include details"),
  ]);
  expect(out.messages[3]).toEqual(instruction([text("Do not summarize")]));
});

it("keeps only a real native search result typed; no record, hidden reasoning, or nested tool takes instruction authority", () => {
  const search = { type: "search_result", source: "kb://record", title: "Record", content: [text("Citation")], citations: { enabled: true } };
  const data = { ...literal, example: search };
  const sent = openaiToClaudeRequest(model, { messages: [
    { role: "assistant", tool_calls: [chatCall("one", 1)] }, chatAnswer("one", [search, data, image]),
  ] }, false);
  expect(sent.messages[1].content[0].content).toEqual([search, text(JSON.stringify(data)), image]);
  expect(sent.system).toBeUndefined();
  for (const malformed of [{ ...search, content: [image] }, { ...search, title: 3 }, { ...search, source: null }, { ...search, citations: { enabled: "true" } }]) {
    expect(() => wire(F.OPENAI, F.CLAUDE, { messages: [
      { role: "assistant", tool_calls: [chatCall("one", 1)] }, chatAnswer("one", [malformed]),
    ] })).toThrow(invalid("messages.1.content.0"));
  }
});

it.each([F.OPENAI, F.OPENAI_RESPONSES])("keeps visible %s assistant refusal history once, without promoting an opaque or user-authored alias", source => {
  const messages = [user("Question"),
    { role: "assistant", content: [{ type: "refusal", refusal: "Not available" }, { type: "encrypted_content", text: "private-alias" }], refusal: "Not available" },
    user([text("Explain"), { type: "refusal", refusal: "not an answer" }]),
  ];
  if (source === F.OPENAI) messages.push({ role: "assistant", content: null, refusal: "Still unavailable" }, user("OK"));
  const out = wire(source, F.CLAUDE, source === F.OPENAI ? { messages } : { input: messages });
  expect(out.messages.filter(msg => msg.role === "assistant").flatMap(msg => msg.content.map(part => part.text)))
    .toEqual(source === F.OPENAI ? ["Not available", "Still unavailable"] : ["Not available"]);
  expect(JSON.stringify(out)).not.toMatch(/private-alias|not an answer/);
});

it("preserves closed unions, nested and empty required arrays, strict:false and literal schema data through Messages and Responses", () => {
  const data = { required: null, minLength: "07", allOf: [literal] };
  const schema = { type: "object", required: [], additionalProperties: false, properties: {},
    anyOf: [{ properties: { key: { type: "string" } } }, { properties: { other: { type: "integer" } } }],
    $defs: { nested: { type: "object", required: null, properties: {
      required: { items: { type: "object", required: [], maxProperties: "3" }, examples: [data] },
      ["__proto__"]: { type: "string", minLength: "1", const: data },
    } } },
  };
  const source = { messages: [user("Inspect")], tools: [{ type: "function", strict: false, function: { name: "inspect", parameters: schema } }],
    tool_choice: { type: "function", name: "inspect" }, parallel_tool_calls: false };
  const native = wire(F.OPENAI, F.CLAUDE, source);
  const projected = native.tools[0].input_schema;
  expect(projected.properties).toEqual({});
  expect(projected.required).toEqual([]);
  expect(projected.$defs.nested).not.toHaveProperty("required");
  expect(projected.$defs.nested.properties.required).toEqual({ items: { type: "object", required: [], maxProperties: 3 }, examples: [data] });
  expect(projected.$defs.nested.properties.__proto__).toEqual({ type: "string", minLength: 1, const: data });
  const responses = wire(F.CLAUDE, F.OPENAI_RESPONSES, native);
  expect(responses.tool_choice).toEqual({ type: "function", name: "inspect" });
  expect(responses.parallel_tool_calls).toBe(false);
  expect(responses.tools[0]).toMatchObject({ strict: false, parameters: projected });
  const chat = wire(F.OPENAI_RESPONSES, F.OPENAI, responses);
  expect(chat.tools[0].function).toMatchObject({ strict: false, parameters: projected });
});

it("normalizes schema constraints on the outbound Chat hop without adding required properties or changing a wrapped native declaration", () => {
  const raw = { type: "object", required: null, allOf: [{ properties: { id: { type: "string", minLength: "2" } }, required: [] }] };
  const body = { messages: [user("Inspect")], tools: [{ type: "function", function: { name: "inspect", parameters: raw, strict: true } }] };
  const params = { type: "object", allOf: [{ properties: { id: { type: "string", minLength: 2 } }, required: [] }] };
  expect(wire(F.CLAUDE, F.OPENAI, body).tools[0].function).toMatchObject({ strict: true, parameters: params });
  const native = wire(F.CLAUDE, F.CLAUDE, body);
  expect(native.tools[0]).toMatchObject({ name: "inspect", strict: true, input_schema: params });
  expect(native.tools[0]).not.toHaveProperty("function");
});

describe.each([[F.CLAUDE, F.OPENAI], [F.CLAUDE, F.OPENAI_RESPONSES], [F.OPENAI, F.CLAUDE]])("%s → %s boundaries", (source, target) => {
  const send = body => wire(source, target, body);
  const tools = source === F.CLAUDE ? [{ name: "inspect", input_schema: { type: "object" } }]
    : [{ type: "function", function: { name: "inspect", parameters: { type: "object" } } }];
  it.each([
    { type: "tool", name: "undeclared" }, { type: "none", function: { name: "inspect" } }, { type: "tool", name: " " },
    { type: "function", name: "inspect", function: { name: "different" } }, { type: "function", name: "inspect", namespace: "foreign" },
  ])("refuses an invalid or contradictory choice %j", tool_choice => {
    expect(() => send({ messages: [user("Go")], tools, tool_choice })).toThrow(invalid("tool_choice"));
  });
  it("rejects contradictory or malformed parallel and strict controls", () => {
    const request = { messages: [user("Go")], tools };
    expect(() => send({ ...request, tool_choice: { type: "any", disable_parallel_tool_use: true }, parallel_tool_calls: true })).toThrow(invalid("tool_choice"));
    expect(() => send({ ...request, parallel_tool_calls: "false" })).toThrow(invalid("parallel_tool_calls"));
    expect(() => send({ ...request, tools: [{ ...tools[0], strict: "false" }] })).toThrow(invalid("tools.0.strict"));
  });
  it.each([
    [[user([answer("a", "orphan")])], source === F.OPENAI ? "messages.0.content" : "messages.0"],
    [[assistant([call("a", 1)]), user([answer("a", "one"), answer("a", "again")])], source === F.OPENAI ? "messages.1.content" : "messages.1"],
    [[user([call("a", 1)])], "messages.0.content.0"],
    [[assistant([answer("a", "invented")])], "messages.0.content.0"],
    [[{ role: "unknown", content: "never an assistant" }], "messages.0.role"],
    [[assistant([call("a", 1)])], "messages.0"],
    [[assistant([call("a", 1), call("a", 2)]), user([answer("a", "ambiguous")])], "messages.0"],
    [[assistant([call("a", 1), call("b", 2)]), user([answer("a", "one")]), user("Interrupted")], "messages.0"],
    [[assistant([call("a", 1)]), assistant([{ type: "redacted_thinking", data: "hidden" }]), user([answer("a", "too late")])], "messages.0"],
    [[assistant([call("a", 1)]), user([answer("a", [{ type: "redacted_thinking", data: "hidden" }])])], "messages.1.content.0.content.0"],
  ])("rejects ambiguous history at its source, not by forging output (%j)", (messages, param) => {
    expect(() => send({ messages })).toThrow(invalid(param));
  });
});

it("pairs bare hybrid parts without treating an invisible Chat call as a native Messages opener", () => {
  const body = { messages: [assistant(call("a", 1)), user(answer("a", literal))] };
  const out = wire(F.OPENAI, F.CLAUDE, body);
  expect(out.messages[0].content[0]).toMatchObject(call("a", 1));
  expect(out.messages[1].content[0]).toMatchObject(answer("a", JSON.stringify(literal)));
  expect(() => wire(F.CLAUDE, F.OPENAI, { messages: [
    { role: "assistant", content: null, tool_calls: [chatCall("a", 1)] }, user(answer("a", "phantom")),
  ] })).toThrow(invalid("messages.0.tool_calls"));
});

it("keeps a server result with its own assistant opener and cannot use it to answer a client tool", () => {
  const server = { ...call("server", 1), type: "server_tool_use", name: "web_search" };
  const result = { type: "web_search_tool_result", tool_use_id: "server", content: [
    { type: "web_search_result", url: "https://example.invalid/", title: "found", encrypted_content: "native-only" },
  ] };
  const send = use => wire(F.CLAUDE, F.OPENAI, { messages: [user("Search"), assistant([use, result, text("Summary")])] });
  expect(send(server).messages).toEqual([user("Search"),
    { role: "assistant", tool_calls: [{ type: "function", id: "server", function: { name: "web_search", arguments: '{"slot":1}' } }] },
    chatAnswer("server", JSON.stringify([{ type: "web_search_result", url: "https://example.invalid/", title: "found" }])),
    assistant("Summary"),
  ]);
  expect(() => send(call("server", 1))).toThrow(invalid("messages.1.content.1"));
});

it("treats marker-looking Responses text as prose and explicit status as a tool error", () => {
  const out = wire(F.OPENAI_RESPONSES, F.CLAUDE, { input: [
    { type: "function_call", call_id: "a", name: "inspect", arguments: "{}" },
    { type: "function_call", call_id: "b", name: "inspect", arguments: "{}" },
    { type: "function_call_output", call_id: "a", output: "[tool_error] literal" },
    { type: "function_call_output", call_id: "b", output: "denied", status: "error" },
  ] });
  expect(out.messages[1].content).toMatchObject([
    answer("a", "[tool_error] literal", { is_error: false }), answer("b", "denied", { is_error: true }),
  ]);
});

it("does not persist a temporary instruction or claim an asynchronous result completed on a foreign route", () => {
  const send = messages => wire(F.CLAUDE, F.OPENAI, { messages });
  expect(() => send([user("First"), { ...instruction("One turn"), clear_at: "next_user_message" }, user("Next")]))
    .toThrow(invalid("messages.1.clear_at"));
  expect(() => send([assistant([call("a", 1)]), user([answer("a", "working", { status: "running" })])]))
    .toThrow(invalid("messages.1.content.0.status"));
});
