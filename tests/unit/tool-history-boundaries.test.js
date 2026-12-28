import { describe, expect, it } from "vitest";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { compressSingleToolName, compressToolNames, decloakOpenAIChunk } from "../../open-sse/utils/toolCompressor.js";
import { dedupeTools } from "../../open-sse/utils/toolDeduper.js";
import { CodexExecutor } from "../../open-sse/executors/codex.js";

const fn = name => ({ type: "function", function: { name } });
const call = (id, name) => ({ type: "function", id, function: { name, arguments: "{}" } });
const reply = (tool_call_id, content, fields) => ({ role: "tool", tool_call_id, content, ...fields });
const use = (id, name) => ({ type: "tool_use", id, name, input: { name } });
const result = (tool_use_id, content, fields) => ({ type: "tool_result", tool_use_id, content, ...fields });
const ask = content => ({ role: "user", content });
const assistant = (...tool_calls) => ({ role: "assistant", tool_calls });
const invalid = param => expect.objectContaining({ code: "unsupported_parameter", param });
const send = (body, target = F.OPENAI, provider = "openai") => {
  const before = structuredClone(body);
  try { return translateRequest(F.OPENAI, target, "fixture", body, false, null, provider); }
  finally { expect(body).toEqual(before); }
};

const longName = "mcp__service__" + "same_prefix_".repeat(6);
const collision = compressSingleToolName(longName);

describe("tool reply ownership at request preparation", () => {
  it.each([F.OPENAI, F.CLAUDE, F.OPENAI_RESPONSES])("reserves late explicit replies and named results on %s before repairing a single remaining ID", target => {
    const body = { messages: [assistant(call("a", "first"), call("b", "second"), call("c", "third")),
      reply(null, "three"), { role: "developer", content: "Policy" },
      ask([{ type: "text", text: "Follow up" }, result("b", "two")]), reply(" ", "one", { name: "first" })] };
    const out = send(body, target);
    const answers = target === F.OPENAI ? out.messages.filter(m => m.role === "tool").map(m => [m.tool_call_id, m.content])
      : target === F.CLAUDE ? out.messages.flatMap(m => m.content).filter(b => b.type === "tool_result").map(b => [b.tool_use_id, b.content])
        : out.input.filter(m => m.type === "function_call_output").map(m => [m.call_id, m.output]);
    expect(answers).toEqual([["c", "three"], ["b", "two"], ["a", "one"]]);
    if (target === F.OPENAI) expect(out.messages.map(m => m.role)).toEqual(["assistant", "tool", "tool", "tool", "developer", "user"]);
  });

  it("avoids capturing a real ID when a generated name collides, even when the later answer arrives first", () => {
    const real = "call_msg0_tc0_fetch";
    const body = { messages: [assistant(call(null, "fetch"), call(real, "read")), reply(real, "real"), ask(result(null, "generated"))] };
    const out = send(body, F.CLAUDE);
    const [generated, existing] = out.messages[0].content;
    expect(existing.id).toBe(real);
    expect(generated.id).not.toBe(real);
    expect(out.messages[1].content).toMatchObject([result(real, "real"), result(generated.id, "generated")]);
    expect(send(body, F.CLAUDE).messages[0].content[0].id).toBe(generated.id);
  });

  it("preserves later legal IDs when several invalid spellings sanitize to the same value", () => {
    const ids = ["read:1", "read#1", "read1", "read1_2"];
    const out = send({ messages: [assistant(...ids.map(id => call(id, "read"))), ...ids.toReversed().map(id => reply(id, id))] }, F.CLAUDE);
    const wire = out.messages[0].content.map(block => block.id);
    expect(wire.slice(-2)).toEqual(ids.slice(-2));
    expect(new Set(wire).size).toBe(ids.length);
    expect(out.messages[1].content.map(r => [r.tool_use_id, r.content])).toEqual(wire.map((id, i) => [id, ids[i]]).reverse());
  });

  it.each([
    [[assistant(call("a", "read"), call("b", "read")), reply(null, "unowned", { name: "read" })], "messages.1.tool_call_id"],
    [[assistant(call("a", "read"), call("b", "write")), reply(null, "ambiguous")], "messages.1.tool_call_id"],
    [[assistant(call("a", "read")), reply(null, "wrong", { name: "write" })], "messages.1.tool_call_id"],
    [[assistant(call("a", "read")), reply(null, "duplicate"), ask(result("a", "supplied"))], "messages.1.tool_call_id"],
    [[assistant(call("a", "read")), { role: "assistant", content: "new turn" }, reply(null, "late")], "messages.2.tool_call_id"],
    [[assistant(call("a", "read")), ask("new prompt"), reply(null, "late")], "messages.2.tool_call_id"],
    [[ask(result(null, "no call"))], "messages.0.content.0.tool_use_id"],
    [[reply(42, "numeric")], "messages.0.tool_call_id"],
  ])("never borrows an ID from a different call: %#", (messages, param) => {
    expect(() => send({ messages }, F.CLAUDE)).toThrow(invalid(param));
  });

  it("rejects a reused identifier within one Responses-bound batch rather than recording two receipts for it", () => {
    const messages = [assistant(call("repeat", "read"), call("repeat", "write")), reply("repeat", "done")];
    expect(() => send({ messages }, F.OPENAI_RESPONSES)).toThrow(invalid("messages.0"));
  });

  it("does not send orphaned, duplicated or unkeyed external Responses output as another call's Claude receipt", () => {
    const opener = { type: "function_call", name: "read", call_id: "a", arguments: "{}" };
    const answer = { type: "function_call_output", call_id: "a", output: "done" };
    const sendInput = input => translateRequest(F.OPENAI_RESPONSES, F.CLAUDE, "fixture", { input }, false, null, "anthropic");
    expect(() => sendInput([opener, answer, answer])).toThrow(expect.objectContaining({ code: "unsupported_parameter" }));
    expect(() => sendInput([ask("continue"), answer])).toThrow(expect.objectContaining({ code: "unsupported_parameter" }));
    const wire = sendInput([{ type: "function_call_output", id: "fco_external", output: "orphan" }, ask("continue")]);
    expect(wire.messages).toHaveLength(1);
    expect(wire.messages[0].content).toMatchObject([{ type: "text", text: "continue" }]);
  });

  it.each(["{} trailing", "[]", 0, false, "null"])("rejects a malformed argument payload instead of inventing a parameterless call: %j", args => {
    const body = { messages: [assistant({ id: "a", function: { name: "read", arguments: args } }), reply("a", "ok")] };
    expect(() => send(body)).toThrow(invalid("messages.0.tool_calls.0.function.arguments"));
  });

  it("keeps the exact representation of valid arguments and defaults only a real empty function call", () => {
    const args = '{ "number": 9007199254740993, "n": 1.000 }';
    const out = send({ messages: [assistant(
      { id: "a", function: { name: "one", arguments: args } },
      { id: "b", function: { name: "two", arguments: "  " } },
      { id: "c", type: "custom", custom: { name: "three", input: "  " } })] });
    const [one, two, three] = out.messages[0].tool_calls;
    expect(one.function.arguments).toBe(args);
    expect(two.function.arguments).toBe("{}");
    expect(three.custom.input).toBe("  ");
  });

  it("does not replace a real late failure or hide JSON records and nested field names inside the output", () => {
    const data = { type: "row", text: "not a text block", status: "running", input: use("a", longName),
      inlineData: { data: "sample", mimeType: "image/png" } };
    const out = send({ messages: [assistant(call("a", "first"), call("b", "second")),
      ask([result("b", [data]), { type: "text", text: "Later" }]), { role: "system", content: "instruction" },
      ask(result("a", "denied", { status: "failed" }))] });
    expect(out.messages.slice(1)).toEqual([reply("b", JSON.stringify([data])), reply("a", "[tool_error] denied"),
      ask("Later"), { role: "system", content: "instruction" }]);
  });

  it("delivers explicit hybrid calls once and distinguishes a real empty answer from a missing one", () => {
    const out = send({ messages: [{ role: "assistant", content: [use("a", "first"), { type: "text", text: "checking" }, use("b", "second")] },
      ask([result("b", ""), { type: "text", text: "cancel" }])] });
    expect(out.messages[0]).toMatchObject({ content: "checking", tool_calls: [
      { id: "a", function: { name: "first", arguments: '{"name":"first"}' } },
      { id: "b", function: { name: "second", arguments: '{"name":"second"}' } },
    ] });
    expect(out.messages.slice(1)).toEqual([reply("b", ""), reply("a", expect.stringMatching(/^\[tool_error\] .*no result/i)), ask("cancel")]);
  });

  it.each(["running", "in_progress", "queued"])("does not treat a %s receipt as a terminal output", status => {
    const first = assistant(call("a", "read"));
    expect(() => send({ messages: [first, reply("a", "wait", { status })] })).toThrow(invalid("messages.1.status"));
    expect(() => send({ messages: [first, ask([result("a", "wait", { status })])] }, F.OPENAI_RESPONSES))
      .toThrow(invalid("messages.1.content.0.status"));
    expect(() => send({ messages: [assistant({ ...call("a", "read"), status })] })).toThrow(invalid("messages.0.tool_calls.0.status"));
  });

  it.each(["failed", "incomplete"])("keeps a typed %s tool failure distinct from a successful reply", status => {
    const out = send({ messages: [assistant(call("a", "read")), reply("a", "done", { status })] }, F.OPENAI_RESPONSES);
    expect(out.input.at(-1)).toEqual({ type: "function_call_output", call_id: "a", output: "[tool_error] done" });
  });
});

describe("request-local aliases on declarations, selectors and replay", () => {
  it.each([F.OPENAI, F.CLAUDE, F.OPENAI_RESPONSES])("ties short illegal names, a reserved spelling and colliding long names together on %s", target => {
    const names = ["mcp.server/read", "mcp_server_read", "mcp:server/read", "mcp__検索", longName, longName + "2", collision];
    const body = { tools: names.map(fn), tool_choice: fn(names[0]), messages: [assistant(...names.map((name, i) => call(`id_${i}`, name))),
      ...names.map((name, i) => reply(`id_${i}`, name, { name }))] };
    const out = send(body, target);
    const wire = out.tools.map(tool => tool.function?.name ?? tool.name);
    expect(new Set(wire).size).toBe(names.length);
    expect(wire[1]).toBe(names[1]);
    expect(wire.at(-1)).toBe(collision);
    expect(wire.every(name => /^[a-zA-Z0-9_-]{1,64}$/.test(name))).toBe(true);
    expect(wire.map(name => out._toolNameMap.get(name) ?? name)).toEqual(names);
    expect(out.tool_choice.name ?? out.tool_choice.function.name).toBe(wire[0]);
    const calls = target === F.OPENAI ? out.messages[0].tool_calls.map(c => c.function.name)
      : target === F.CLAUDE ? out.messages[0].content.map(b => b.name) : out.input.filter(i => i.type === "function_call").map(i => i.name);
    expect(calls).toEqual(wire);
    const response = { choices: [{ message: assistant(...wire.map((name, i) => call(`id_${i}`, name))) }] };
    expect(decloakOpenAIChunk(response, out._toolNameMap).choices[0].message).toEqual(body.messages[0]);
    if (target === F.OPENAI) expect(out.messages.slice(1).map(m => [m.name, m.content])).toEqual(wire.map((name, i) => [name, names[i]]));
  });

  it("preserves a named Codex selection and an explicit parallel veto through the final request serializer", () => {
    const names = ["service/read", "service_read"];
    const model = "gpt-6.2-sol";
    const source = { tools: names.map(fn), tool_choice: fn(names[0]), parallel_tool_calls: false,
      messages: [ask("Go"), assistant(call("a", names[0])), reply("a", "ready")] };
    const out = translateRequest(F.OPENAI, F.OPENAI_RESPONSES, model, source, true, {}, "codex");
    const { _toolNameMap, ...request } = out;
    const wire = new CodexExecutor().transformRequest(model, request, true, {});
    const alias = wire.tools[0].name;
    expect(wire.tools[1].name).toBe(names[1]);
    expect(alias).not.toBe(names[1]);
    expect(alias).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    expect(wire.tool_choice).toEqual({ type: "function", name: alias });
    expect(wire.input.find(item => item.type === "function_call")).toMatchObject({ name: alias, call_id: "a" });
    expect(wire.parallel_tool_calls).toBe(false);
    expect(_toolNameMap.get(alias)).toBe(names[0]);
  });

  it.each([F.GEMINI, F.VERTEX])("keeps a real short name when long Claude declarations share a prefix on %s", target => {
    const names = [longName, collision, `${longName}other`];
    const source = { messages: [ask("Inspect")], tools: names.map(name => ({ name, input_schema: { type: "object" } })),
      tool_choice: { type: "tool", name: names[2] } };
    const wire = translateRequest(F.CLAUDE, target, "gemini-2.5-flash", source, false, {}, target);
    const request = wire.request ?? wire;
    const actual = request.tools[0].functionDeclarations.map(fn => fn.name);
    expect(actual[1]).toBe(collision);
    expect(new Set(actual).size).toBe(names.length);
    expect(actual.every(name => name.length <= 64)).toBe(true);
    expect(request.toolConfig.functionCallingConfig.allowedFunctionNames).toEqual([actual[2]]);
    expect(actual.map(name => wire._toolNameMap.get(name) ?? name)).toEqual(names);
  });

  it("chooses distinct names for two colliding Responses declarations and their named Claude selection", () => {
    const names = [longName + "one", longName + "two", collision];
    const body = { tools: names.map(name => ({ type: "function", name })), input: [ask("Go")],
      tool_choice: { type: "function", name: names[1] } };
    const out = translateRequest(F.OPENAI_RESPONSES, F.CLAUDE, "fixture", body, false, null, "anthropic");
    expect(new Set(out.tools.map(tool => tool.name)).size).toBe(3);
    expect(out.tool_choice).toMatchObject({ type: "tool", name: out.tools[1].name });
    expect(out._toolNameMap.get(out.tools[0].name)).toBe(names[0]);
    expect(out._toolNameMap.get(out.tools[1].name)).toBe(names[1]);
  });

  it("does not let an old or future scoped call take over a global receipt when an ID is reused", () => {
    const opener = { type: "function_call", name: longName, call_id: "same", arguments: "{}" };
    const scoped = { ...opener, namespace: "local" };
    const output = { type: "function_call_output", name: longName, call_id: "same", output: "ok" };
    const source = { input: [scoped, output, opener, output, scoped, output], tools: [{ type: "function", name: longName }] };
    const { body } = compressToolNames(F.OPENAI_RESPONSES, source, F.OPENAI_RESPONSES);
    const alias = body.tools[0].name;
    expect(alias).not.toBe(longName);
    expect(body.input.map(item => item.name)).toEqual([longName, longName, alias, alias, longName, longName]);
  });

  it("does not alias a hosted declaration, a namespace child or any program data in a role:tool payload", () => {
    const hosted = { type: "web_search_20250305", name: longName };
    const literal = [use("other", longName), result("other", [{ type: "tool_reference", tool_name: longName }])];
    const source = { tools: [fn(longName), hosted, { type: "namespace", name: collision, tools: [fn(longName)] }],
      messages: [assistant(call("a", longName)), reply("a", literal)] };
    const { body, toolNameMap } = compressToolNames(F.OPENAI, source, F.OPENAI);
    expect(body.tools.slice(1)).toEqual(source.tools.slice(1));
    expect(body.messages[1].content).toBe(literal);
    expect(toolNameMap.has(collision)).toBe(false);
    expect(toolNameMap.get(body.tools[0].function.name)).toBe(longName);
  });

  it("uses the same alias for a system tool definition, its addition/removal references and a forced choice without hoisting", () => {
    const change = (type, name) => ({ type, tool: { type: "tool_reference", name } });
    const definition = { type: "tool_addition", tool: { type: "tool_definition", definition: { name: longName, input_schema: { type: "object" } } } };
    const content = [definition, change("tool_removal", longName), change("tool_addition", longName), change("tool_removal", collision)];
    const source = { messages: [{ role: "system", content }, { role: "assistant", content: use("a", longName) }],
      tool_choice: { type: "tool", name: longName } };
    const before = structuredClone(source);
    const { body, toolNameMap } = compressToolNames(F.CLAUDE, source, F.CLAUDE);
    const alias = body.tool_choice.name;
    expect(alias).not.toBe(collision);
    expect(toolNameMap.get(alias)).toBe(longName);
    expect(body.messages[0].content[0].tool.definition.name).toBe(alias);
    expect(body.messages[0].content.slice(1).map(block => block.tool.name)).toEqual([alias, alias, collision]);
    expect(body.messages[1].content).toMatchObject({ name: alias, input: { name: longName } });
    expect(body).not.toHaveProperty("tools");
    expect(source).toEqual(before);
  });

  it("preserves the same tool identity on an opted-in Messages system update and a named selection", () => {
    const change = type => ({ type, tool: { type: "tool_reference", name: longName } });
    const body = { messages: [ask("Inspect"), { role: "system", content: [change("tool_removal"), change("tool_addition")] }],
      tools: [{ name: longName, input_schema: { type: "object" } }], tool_choice: { type: "tool", name: longName } };
    const out = translateRequest(F.CLAUDE, F.CLAUDE, "claude-sonnet-4-6", body, false,
      { rawHeaders: { "anthropic-beta": "mid-conversation-tool-changes-2026-07-01" } }, "anthropic");
    const alias = out.tools[0].name;
    expect(out._toolNameMap.get(alias)).toBe(longName);
    expect(out.tool_choice.name).toBe(alias);
    expect(out.messages[1].content.map(block => [block.type, block.tool.name]))
      .toEqual([["tool_removal", alias], ["tool_addition", alias]]);
  });

  it("keeps aliases coupled to legacy functions and dual spellings without laundering conflicting selectors", () => {
    const prompts = { messages: [ask("run")] };
    const legacy = send({ ...prompts, functions: [{ name: longName }], function_call: { name: longName } }, F.CLAUDE);
    expect(legacy.tool_choice.name).toBe(legacy.tools[0].name);
    expect(legacy._toolNameMap.get(legacy.tool_choice.name)).toBe(longName);
    const wrapped = { ...fn(longName), name: longName };
    const paired = send({ ...prompts, tools: [wrapped], tool_choice: wrapped }, F.CLAUDE);
    expect(paired.tool_choice.name).toBe(paired.tools[0].name);
    expect(() => send({ ...prompts, tools: [fn(longName)], tool_choice: { ...fn(longName), name: collision } }, F.CLAUDE))
      .toThrow(invalid("tool_choice"));
  });

  it("keeps strict and parallel settings on mixed Chat declarations instead of widening the caller's selection", () => {
    const parameters = { type: "object", additionalProperties: false, properties: {} };
    const base = { messages: [ask("inspect")], tools: [{ name: longName, strict: false, input_schema: null, parameters },
      { functionDeclarations: [{ name: collision, parametersJsonSchema: parameters }] }] };
    const out = send({ ...base, tool_choice: { type: "tool", name: longName, disable_parallel_tool_use: true } });
    expect(out.tools[0].function).toMatchObject({ strict: false, parameters });
    expect(out.tools[1].function).toMatchObject({ name: collision, parameters });
    expect(out.tools[0].function.name).not.toBe(collision);
    expect(out.tool_choice).toEqual(fn(out.tools[0].function.name));
    expect(out.parallel_tool_calls).toBe(false);
    expect(send({ ...base, tool_choice: { type: "none" } }).tool_choice).toBe("none");
    expect(() => send({ ...base, tool_choice: { type: "any", disable_parallel_tool_use: true }, parallel_tool_calls: true }))
      .toThrow(invalid("tool_choice"));
  });
});

describe("declaration deduplication obeys the final protocol", () => {
  const tools = ["mcp__exa__web_search_exa", "WebSearch", "WebFetch"].map(fn);
  const dedup = options => dedupeTools(tools, { clientTool: "claude", ...options }).tools;
  it.each([
    { toolChoice: { type: "allowed_tools", allowed_tools: { mode: "required", tools: [fn("WebSearch")] } } },
    { toolChoice: { type: "allowed_tools", mode: "auto", tools: [{ type: "function", name: "WebSearch" }] } },
    { input: [{ type: "function_call", name: "WebSearch", arguments: '{"name":"WebFetch"}' }] },
    { input: [{ type: "tool_search_output", tools: [{ type: "function", name: "WebSearch" }] }] },
    { messages: [{ role: "assistant", tool_calls: [{ function: { name: "WebSearch" } }] }] },
    { messages: [{ role: "system", content: { type: "tool_removal", tool: { type: "tool_reference", name: "WebSearch" } } }] },
  ])("retains only the actual declaration dependency: %#", options => {
    expect(dedup(options)).toEqual(tools.slice(0, 2));
  });
  it("deduplicates each call protocol separately and does not hide a freeform/function conflict", () => {
    const regular = fn("read");
    const raw = { type: "custom", custom: { name: "read" } };
    const malformed = { type: "function", custom: { name: "read" } };
    const out = dedupeTools([regular, raw, malformed, regular, raw], { model: "deepseek-v4-flash" });
    expect(out.tools).toEqual([regular, raw, malformed]);
    expect(out.stripped).toEqual(["read", "read"]);
  });

  it("does not drop a namespaced, hosted or conflicting declaration or interpret a nested literal as a protocol reference", () => {
    const extra = [{ type: "namespace", name: "WebSearch", tools: [] }, { type: "web_search_20250305", name: "WebSearch" },
      { ...fn("WebSearch"), name: "WebFetch" }];
    const out = dedupeTools([...tools, ...extra], { clientTool: "claude", model: "deepseek-v4-flash",
      messages: [reply("id", [result("id", [{ type: "tool_reference", tool_name: "WebSearch" }])])] });
    expect(out.tools).toEqual([tools[0], ...extra]);
  });
});
