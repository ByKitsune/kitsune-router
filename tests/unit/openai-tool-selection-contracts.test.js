import { describe, expect, it } from "vitest";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { translateNonStreamingResponse } from "../../open-sse/handlers/chatCore/nonStreamingHandler.js";
import { restoredCustomNames } from "../../open-sse/translator/concerns/responsesNamespaces.js";
import { compressSingleToolName } from "../../open-sse/utils/toolCompressor.js";

const longName = "inspect_".repeat(12);
const chatFn = name => ({ type: "function", function: { name } });
const flatFn = name => ({ type: "function", name });
const custom = { type: "custom", name: "lookup_text", format: { type: "text" } };
const chatChoice = (mode, ...names) => ({ type: "allowed_tools", allowed_tools: { mode, tools: names.map(chatFn) } });
const flatChoice = (mode, ...tools) => ({ type: "allowed_tools", mode, tools });
const chatBody = {
  messages: [
    { role: "assistant", content: null, tool_calls: [{ id: "call_before", type: "function", function: { name: longName, arguments: "{}" } }] },
    { role: "tool", tool_call_id: "call_before", name: longName, content: "ok" },
    { role: "user", content: "Again" },
  ],
  tools: [chatFn(longName), chatFn("modify")], tool_choice: chatChoice("required", longName),
};
const responsesBody = {
  input: [{ type: "additional_tools", role: "developer", tools: [custom] }, { role: "user", content: "Look up" }],
  tools: [flatFn(longName), flatFn("modify")],
  tool_choice: flatChoice("required", flatFn(longName), { type: "custom", name: custom.name }),
};
const send = (source, target, body, provider) => translateRequest(source, target, "fixture", body, false, null, provider);

describe("tool identity in allowed_tools across OpenAI formats (#6154)", () => {
  it("keeps Chat selectors, declarations and history on the same alias", () => {
    const initial = structuredClone(chatBody);
    const result = send(F.OPENAI, F.OPENAI, chatBody, "opencode");
    const alias = result.tools[0].function.name;
    expect(alias).not.toBe(longName);
    expect(result._toolNameMap.get(alias)).toBe(longName);
    expect(result.tool_choice).toEqual(chatChoice("required", alias));
    expect(result.messages[0].tool_calls[0].function.name).toBe(alias);
    expect(result.messages[1].name).toBe(alias);
    expect(chatBody).toEqual(initial);
  });

  it("reserves a selector not backed by a declaration before allocating short aliases", () => {
    const occupied = compressSingleToolName(longName);
    const result = send(F.OPENAI, F.OPENAI, { ...chatBody, tool_choice: chatChoice("auto", occupied, longName) });
    const alias = result.tools[0].function.name;
    expect(alias).not.toBe(occupied);
    expect(result.tool_choice).toEqual(chatChoice("auto", occupied, alias));
  });

  it("flattens Chat's nested required set for Responses", () => {
    const result = send(F.OPENAI, F.OPENAI_RESPONSES, chatBody, "codex");
    const alias = result.tools[0].name;
    expect(result.tool_choice).toEqual(flatChoice("required", flatFn(alias)));
    expect(result.input.find(item => item.type === "function_call").name).toBe(alias);
  });

  it("nests Responses selectors for Chat, including incremental freeform tools", () => {
    const initial = structuredClone(responsesBody);
    const result = send(F.OPENAI_RESPONSES, F.OPENAI, responsesBody, "opencode");
    expect(result.tool_choice).toEqual(chatChoice("required", result.tools[0].function.name, custom.name));
    expect(result._customToolNames).toEqual([custom.name]);
    expect(responsesBody).toEqual(initial);
  });

  it("does not silently drop a required Responses subset at the Gemini pivot", () => {
    const result = send(F.OPENAI_RESPONSES, F.GEMINI, responsesBody);
    expect(result.toolConfig?.functionCallingConfig).toEqual({
      mode: "ANY", allowedFunctionNames: [result.tools[0].functionDeclarations[0].name, custom.name],
    });
  });

  it("never interprets an empty optional set as every function", () => {
    const result = send(F.OPENAI_RESPONSES, F.GEMINI, { ...responsesBody, tool_choice: flatChoice("auto") });
    expect(result.toolConfig?.functionCallingConfig).toEqual({ mode: "NONE" });
  });

  it("disables function calling when a Chat client selects the empty optional set", () => {
    const result = send(F.OPENAI, F.GEMINI, { ...chatBody, tool_choice: chatChoice("auto") });
    expect(result.toolConfig?.functionCallingConfig).toEqual({ mode: "NONE" });
  });

  it("retains the subset across the Antigravity Claude bridge", () => {
    const { request } = translateRequest(F.OPENAI_RESPONSES, F.ANTIGRAVITY, "claude-test", responsesBody, false);
    const available = request.tools[0].functionDeclarations.map(tool => tool.name);
    const config = request.toolConfig.functionCallingConfig;
    expect(config.mode).toBe("ANY");
    expect(config.allowedFunctionNames ?? available).toEqual([compressSingleToolName(longName), custom.name]);
  });

  it.each([
    flatChoice("required"), flatChoice("unknown", flatFn("modify")),
    flatChoice("required", flatFn("undeclared")), flatChoice("required", flatFn(custom.name)),
    flatChoice("required", { type: "web_search" }),
    { ...flatChoice("required", flatFn("modify")), allowed_tools: { mode: "auto", tools: [chatFn("modify")] } },
  ])("rejects an unrepresentable restriction instead of widening it (%j)", tool_choice => {
    expect(() => send(F.OPENAI_RESPONSES, F.GEMINI, { ...responsesBody, tool_choice }))
      .toThrow(expect.objectContaining({ code: "unsupported_parameter", param: "tool_choice" }));
  });
});

describe("freeform identities through the Responses pivot (#4601, #4276)", () => {
  it.each([F.CLAUDE, F.GEMINI])("keeps an incremental custom selection and its raw return value with %s", target => {
    const result = send(F.OPENAI_RESPONSES, target, { ...responsesBody, tool_choice: { type: "custom", name: custom.name } });
    if (target === F.CLAUDE) expect(result.tool_choice).toMatchObject({ type: "tool", name: custom.name });
    else expect(result.toolConfig?.functionCallingConfig).toEqual({ mode: "ANY", allowedFunctionNames: [custom.name] });
    const call = { id: "call_a", name: custom.name };
    const raw = target === F.CLAUDE
      ? { content: [{ type: "tool_use", ...call, input: { input: "exact text" } }] }
      : { candidates: [{ content: { parts: [{ functionCall: { ...call, args: { input: "exact text" } } }] } }] };
    const response = translateNonStreamingResponse(raw, target, F.OPENAI_RESPONSES,
      restoredCustomNames(result._customToolNames, result._toolNameMap));
    expect(response.output).toMatchObject([{ type: "custom_tool_call", name: custom.name, call_id: "call_a", input: "exact text" }]);
  });

  it("does not revive an old freeform tool when a function now owns its name", () => {
    const result = send(F.OPENAI_RESPONSES, F.OPENAI, { tools: [flatFn(custom.name)], input: [
      { type: "custom_tool_call", name: custom.name, call_id: "previous", input: "raw" },
      { type: "custom_tool_call_output", call_id: "previous", output: "ok" },
      { role: "user", content: "Now call the function" },
    ] });
    expect(result.messages[0].tool_calls[0].function.arguments).toBe('{"input":"raw"}');
    expect(result._customToolNames).toBeUndefined();
  });
});
