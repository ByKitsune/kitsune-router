import { describe, expect, it } from "vitest";
import "../translator/registerAll.js";
import { initState, translateRequest, translateResponse } from "../../open-sse/translator/index.js";
import { decloakOpenAIChunk } from "../../open-sse/utils/toolCompressor.js";
import { splitToolCallId } from "../../open-sse/translator/concerns/thoughtSignature.js";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
import { restoredCustomNames } from "../../open-sse/translator/concerns/responsesNamespaces.js";
import { translateNonStreamingResponse } from "../../open-sse/handlers/chatCore/nonStreamingHandler.js";

const responses = F.OPENAI_RESPONSES;
const fn = { type: "function", name: "exec", parameters: { type: "object", properties: {} } };
const custom = { type: "custom", name: "exec", format: { type: "text" } };
const group = (name, tool) => ({ type: "namespace", name, tools: [tool] });
const user = { role: "user", content: "Call the allowed tool" };
const request = {
  tools: [fn, group("disabled", custom), group("a", fn)],
  input: [{ type: "additional_tools", tools: [group("b", custom)] }, user],
};
const choose = (type, namespace) => ({ type, name: "exec", namespace });
const allowed = (...tools) => ({ type: "allowed_tools", mode: "required", tools });
const subset = allowed(choose("custom", "b"), choose("function", "a"));
const send = (target, body, model = "fixture") =>
  translateRequest(responses, target, model, body, false, null, target === F.OPENAI ? "opencode" : target);
const invalid = expect.objectContaining({ code: "unsupported_parameter", param: "tool_choice" });

describe("namespaced Responses selectors (#4601, #4810)", () => {
  it("selects exact tools, even with incremental declarations, old calls and matching leaf names", () => {
    const body = { ...request, tool_choice: subset, input: [
      { type: "custom_tool_call", name: "exec", namespace: "b", call_id: "before", input: "raw" },
      { type: "custom_tool_call_output", call_id: "before", output: "done" }, ...request.input,
    ] };
    const before = structuredClone(body);
    const result = send(F.OPENAI, body);
    const names = result.tools.map(tool => tool.function.name);
    expect(new Set(names).size).toBe(4);
    expect(result.tool_choice).toEqual({ type: "allowed_tools", allowed_tools: {
      mode: "required", tools: [names[3], names[2]].map(name => ({ type: "function", function: { name } })),
    } });
    expect(result.messages[0].tool_calls[0].function).toMatchObject({ name: names[3], arguments: '{"input":"raw"}' });
    expect(result.messages[1].tool_call_id).toBe("before");
    expect(body).toEqual(before);
  });

  it.each([F.GEMINI, F.GEMINI_CLI, F.ANTIGRAVITY])("maps nested subsets to %s wire names", target => {
    const { type, ...allowed_tools } = subset;
    const out = send(target, { ...request, tool_choice: { type, allowed_tools } }, "gemini-test");
    const wire = out.request ?? out;
    const names = wire.tools[0].functionDeclarations.map(tool => tool.name);
    expect(wire.toolConfig.functionCallingConfig).toEqual({ mode: "ANY", allowedFunctionNames: [names[3], names[2]] });
  });

  it("narrows Claude declarations and reverse mappings without discarding old results", () => {
    const input = [
      { type: "custom_tool_call", name: "exec", namespace: "disabled", call_id: "old", input: "history" },
      { type: "custom_tool_call_output", call_id: "old", output: "previous result" }, ...request.input,
    ];
    const out = send(F.CLAUDE, { ...request, input, tool_choice: subset });
    expect(out.tools).toHaveLength(2);
    expect(out.tool_choice.type).toBe("any");
    const [plain, free] = out.tools.map(tool => tool.name);
    const history = out.messages.flatMap(message => message.content);
    const old = history.find(part => part.type === "tool_use").name;
    expect(history).toContainEqual(expect.objectContaining({ type: "tool_result", tool_use_id: "old" }));
    expect(new Set([plain, free, old, "exec"]).size).toBe(4);
    expect([...out._customToolNames]).toEqual([free]);
    expect(out._toolNameMap.has(old)).toBe(false);
  });

  it("does not let a plain selector capture a generated alias", () => {
    const name = send(F.OPENAI, request).tools[2].function.name;
    const forced = { type: "function", name };
    for (const tool_choice of [forced, allowed(forced)]) {
      expect(() => send(F.OPENAI, { ...request, tool_choice })).toThrow(invalid);
    }
  });

  it.each([allowed(choose("function", "b")), allowed(choose("custom", "missing")),
    allowed({ ...choose("custom", "b"), function: { name: "other" } }),
    { ...choose("function", "a"), function: { name: "other" } },
    { ...subset, allowed_tools: { mode: "auto", tools: [] } },
  ])("rejects mismatched selectors %j", tool_choice => {
    for (const target of [F.OPENAI, F.CLAUDE, F.GEMINI]) {
      expect(() => send(target, { ...request, tool_choice })).toThrow(invalid);
    }
  });

  it("keeps an empty optional subset disabled", () => {
    const body = { ...request, tool_choice: { ...allowed(), mode: "auto" } };
    expect(send(F.OPENAI, body).tool_choice).toBe("none");
    expect(send(F.GEMINI, body).toolConfig.functionCallingConfig).toEqual({ mode: "NONE" });
    expect(send(F.CLAUDE, body).tools ?? []).toHaveLength(0);
  });
});

describe("Ollama freeform calls (#4276)", () => {
  it.each([false, true])("round trips raw text in both JSON and terminal NDJSON with scoped=%s", scoped => {
    const out = send(F.OLLAMA, { input: [user], tools: [scoped ? group("app", custom) : custom] });
    const name = out.tools[0].function.name;
    const input = 'one\n{ "name": "exec", "value": "二" }\n';
    const call = { id: "call_test", function: { name, arguments: { input } } };
    const native = { done: true, done_reason: "stop", message: { role: "assistant", tool_calls: [call] } };
    const customToolNames = restoredCustomNames(out._customToolNames, out._toolNameMap);
    const json = translateNonStreamingResponse(native, F.OLLAMA, responses, customToolNames);
    const item = { type: "custom_tool_call", name: "exec", call_id: call.id, input, ...(scoped ? { namespace: "app" } : {}) };
    expect(json.output).toMatchObject([item]);
    const state = { ...initState(responses), targetFormat: F.OLLAMA, customToolNames, toolNameMap: out._toolNameMap };
    const events = [native, null].flatMap(chunk => translateResponse(F.OLLAMA, responses, chunk, state));
    expect(events.find(e => e.event === "response.output_item.added").data.item).toMatchObject({ ...item, input: "" });
    expect(events.find(e => e.event === "response.custom_tool_call_input.done").data.input).toBe(input);
    expect(events.at(-1).data.response.output).toMatchObject([item]);
  });
});

describe("tool names across provider-specific envelopes", () => {
  it("restores a compressed Ollama custom name without touching the input or an opaque field", () => {
    const name = "read_the_file_".repeat(8);
    const out = send(F.OLLAMA, { input: [user], tools: [{ ...custom, name }] });
    const wire = out.tools[0].function.name;
    expect(wire).not.toBe(name);
    const call = { id: "long", function: { name: wire, arguments: { input: wire } }, opaque: { name: wire } };
    const body = { done: true, message: { role: "assistant", tool_calls: [call] } };
    const restored = decloakOpenAIChunk(body, out._toolNameMap);
    expect(restored.message.tool_calls[0].opaque).toBe(call.opaque);
    const json = translateNonStreamingResponse(restored, F.OLLAMA, responses, restoredCustomNames(out._customToolNames, out._toolNameMap));
    expect(json.output).toMatchObject([{ type: "custom_tool_call", name, input: wire, call_id: "long" }]);
    expect(call.function.name).toBe(wire);
  });

  it("does not overwrite Google's restoration of a global name when sanitization collides with an alias", () => {
    const scoped = group("a", custom);
    const probe = send(F.GEMINI, { input: [user], tools: [scoped] });
    const global = probe.tools[0].functionDeclarations[0].name.replace("_", "/");
    const out = send(F.GEMINI, { input: [user], tools: [{ ...fn, name: global }, scoped] });
    const [plain, nested] = out.tools[0].functionDeclarations;
    const parts = [plain, nested].map(({ name }, i) => ({ functionCall: { id: "c" + i, name, args: { input: "raw" } } }));
    const native = { candidates: [{ content: { parts } }] };
    const restored = decloakOpenAIChunk(native, out._toolNameMap);
    const json = translateNonStreamingResponse(restored, F.GEMINI, responses, restoredCustomNames(out._customToolNames, out._toolNameMap));
    expect(json.output[0]).toMatchObject({ type: "function_call", name: global });
    expect(json.output[0]).not.toHaveProperty("namespace");
    expect(json.output[1]).toMatchObject({ type: "custom_tool_call", name: "exec", namespace: "a", input: "raw" });
  });

  it("waits for the complete wire name when a freeform declaration matches its first fragment", () => {
    const out = send(F.OPENAI, { input: [user], tools: [{ ...custom, name: "ns_" }, group("a", fn)] });
    const wire = out.tools[1].function.name;
    const state = { ...initState(responses), toolNameMap: out._toolNameMap, customToolNames: new Set(out._customToolNames) };
    const frames = [wire.slice(0, 3), wire.slice(3)].map((name, index) =>
      ({ choices: [{ delta: { tool_calls: [{ id: "id", index: 0, function: { name, arguments: index ? "{}" : "" } }] } }] }));
    const events = [...frames, { choices: [{ delta: {}, finish_reason: "stop" }] }, null].flatMap(chunk => translateResponse(F.OPENAI, responses, chunk, state));
    expect(events.find(e => e.event === "response.output_item.added").data.item)
      .toMatchObject({ type: "function_call", name: "exec", namespace: "a" });
    expect(events.at(-1).data.response.output).toMatchObject([{ type: "function_call", name: "exec", namespace: "a", arguments: "{}" }]);
  });

  it("replays a signed scoped Antigravity call, preserving literal parameter names and raw text", () => {
    const params = { type: "object", encrypted: true, properties: {
      encrypted: { type: "string", encrypted: true }, readOnly: { type: "string" }, "x-token": { type: "string" },
    } };
    const body = { ...request, tools: [group("a", { ...fn, parameters: params })], tool_choice: subset };
    const out = send(F.ANTIGRAVITY, body, "gemini-3.8-flash");
    const [declaration, free] = out.request.tools[0].functionDeclarations;
    expect(declaration.parameters.encrypted).toBeUndefined();
    expect(declaration.parameters.properties).toMatchObject({ encrypted: { type: "string" }, readOnly: { type: "string" }, "x-token": { type: "string" } });
    expect(declaration.parameters.properties.encrypted.encrypted).toBeUndefined();
    const signature = Buffer.from("fixture-signed-part").toString("base64");
    const part = { thoughtSignature: signature, functionCall: { id: "native_id", name: free.name, args: { input: "source" } } };
    const native = { response: { candidates: [{ content: { parts: [part] } }] } };
    const json = translateNonStreamingResponse(native, F.ANTIGRAVITY, responses, restoredCustomNames(out._customToolNames, out._toolNameMap));
    const item = json.output[0];
    expect(item).toMatchObject({ type: "custom_tool_call", namespace: "b", name: "exec", input: "source" });
    expect(splitToolCallId(item.call_id)).toEqual({ rawId: "native_id", thoughtSignature: signature });
    const replay = send(F.ANTIGRAVITY, { ...body, input: [...body.input, item,
      { type: "custom_tool_call_output", call_id: item.call_id, output: "valid" }] }, "gemini-3.8-flash");
    const parts = replay.request.contents.flatMap(content => content.parts);
    expect(parts.find(p => p.functionCall)).toMatchObject(part);
    expect(parts.find(p => p.functionResponse).functionResponse).toMatchObject({ name: free.name, id: "native_id" });
    expect(params.properties.encrypted.encrypted).toBe(true);
  });
});

describe("provider declarations after lowering", () => {
  it("limits Ollama declarations to the selected tools even if the backend ignores tool_choice", () => {
    const out = send(F.OLLAMA, { ...request, tool_choice: subset });
    const selected = out.tool_choice.allowed_tools.tools.map(tool => tool.function.name);
    expect(out.tools.map(tool => tool.function.name).sort()).toEqual([...selected].sort());
    expect(selected).toHaveLength(2);
    const disabled = send(F.OLLAMA, { ...request, tool_choice: { ...allowed(), mode: "auto" } });
    expect(disabled.tools ?? []).toHaveLength(0);
  });

  it.each([F.OPENAI, F.GEMINI, F.OLLAMA])("rejects ambiguous custom and function declarations for %s", target => {
    const body = { tools: [custom], input: [{ type: "additional_tools", tools: [fn] }, user] };
    expect(() => send(target, body)).toThrow(expect.objectContaining({ code: "unsupported_parameter" }));
  });
});

it("sends only the forced scoped declaration to the native Ollama endpoint", () => {
  const out = send(F.OLLAMA, { ...request, tool_choice: choose("custom", "b") });
  expect(out.tools.map(tool => tool.function.name)).toEqual([out.tool_choice.function.name]);
  expect(out.tools[0].function.parameters.required).toEqual(["input"]);
});
