import { beforeEach, describe, expect, it, vi } from "vitest";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { buildToolCallId, splitToolCallId } from "../../open-sse/translator/concerns/thoughtSignature.js";
import { GOOGLE_MIGRATED_HISTORY_MARKER as marker } from "../../open-sse/config/thoughtSignatures.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { GeminiCLIExecutor } from "../../open-sse/executors/gemini-cli.js";
import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";
import { VertexExecutor } from "../../open-sse/executors/vertex.js";

const io = vi.hoisted(() => ({ requests: [] }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: async (_url, init) => {
  io.requests.push(JSON.parse(init.body));
  return Response.json({ candidates: [] });
} }));
beforeEach(() => { io.requests = []; });

// Inert, distinct fixture values. No live provider material or shared state.
const server = "QQ==";
const answer = "Qg==";
const client = "Qw==";
const thought = "RA==";
const model = "gemini-4-neon";
const strict = "gemini-3.8-flash";
const credentials = () => ({ projectId: "offline-project", connectionId: "offline", apiKey: "offline-key", accessToken: "offline-token" });
const prompt = { role: "user", parts: [{ text: "Compare the sources" }] };
const literal = { thought_signature: "literal application data", functionCall: { name: "example" } };
const serverCall = { id: "shared", toolType: "GOOGLE_SEARCH_WEB", args: { queries: ["offline"], literal } };
const serverReply = { id: "shared", toolType: serverCall.toolType, response: { result: literal } };
const fn = { id: "shared", name: "lookup", args: literal };
const reply = { role: "user", parts: [{ functionResponse: { name: "lookup", id: "shared", response: { result: false } } }] };
const extra = thoughtSignature => ({ google: { thoughtSignature } });
const serialized = input => JSON.parse(JSON.stringify(input));
const payload = body => body.request ?? body;
const wrap = (source, request) => [F.ANTIGRAVITY, F.GEMINI_CLI].includes(source) ? { contents: null, request } : request;
const executor = {
  [F.GEMINI]: () => new DefaultExecutor("gemini"), [F.VERTEX]: () => new VertexExecutor(),
  [F.GEMINI_CLI]: () => new GeminiCLIExecutor(), [F.ANTIGRAVITY]: () => new AntigravityExecutor(),
};
const translate = (source, target, body, name = model) => translateRequest(source, target, name, body, false, credentials(), target);
const rejected = code => expect.objectContaining({ code });
const badSignature = rejected("invalid_thought_signature");
const unsupported = rejected("unsupported_parameter");

function mixed() {
  return { contents: [prompt, { parts: [
    { thought: true, text: "Consider", thoughtSignature: "", extraContent: extra(thought) },
    { toolCall: null, tool_call: { ...serverCall, thought_signature: server }, function_call: null },
    { functionCall: null, function_call: fn, tool_call: null, toolResponse: null },
    { tool_response: serverReply, extra_content: extra(answer) },
    { text: "", thought_signature: thought },
  ] }, reply], tools: [{ google_search: {} }, { function_declarations: [{ name: fn.name, parameters: { type: "OBJECT" } }] }],
  tool_config: { include_server_side_tool_invocations: true, function_calling_config: { mode: "VALIDATED", allowed_function_names: [fn.name] } } };
}

async function dispatch(source, target, body, name = model) {
  const before = structuredClone(body);
  const wire = translate(source, target, body, name);
  delete wire._toolNameMap;
  await executor[target]().execute({ model: name, body: serialized(wire), stream: false, credentials: credentials() });
  expect(body).toEqual(before);
  return payload(io.requests.at(-1));
}

describe("GenerateContent tool ownership", () => {
  const google = Object.keys(executor);
  it.each(google.flatMap(source => google.map(target => [source, target])))
    ("keeps server invocations, a same-ID unsigned client call and detached metadata distinct: %s → %s", async (source, target) => {
      const wire = await dispatch(source, target, wrap(source, mixed()));
      expect(wire.contents).toEqual([prompt, { role: "model", parts: [
        { thought: true, text: "Consider", thoughtSignature: thought },
        { toolCall: serverCall, thoughtSignature: server }, { functionCall: fn },
        { toolResponse: serverReply, thoughtSignature: answer }, { text: "", thoughtSignature: thought },
      ] }, reply]);
      expect(wire.toolConfig).toEqual({ includeServerSideToolInvocations: true,
        functionCallingConfig: { mode: "VALIDATED", allowedFunctionNames: [fn.name] } });
      expect(wire.tools.some(group => group.googleSearch || group.google_search)).toBe(true);
      expect(wire.tools.some(group => (group.functionDeclarations ?? group.function_declarations)?.[0].name === fn.name)).toBe(true);
      expect(JSON.stringify(wire)).not.toContain(marker);
    });

  it("preserves signed model-only server tools on a Claude-backed Cloud Code wire without attaching text", async () => {
    const parts = [{ thought: true, text: "Prior context" }, { toolCall: serverCall, thought: true, thoughtSignature: server },
      { toolResponse: serverReply, thoughtSignature: answer }];
    const wire = await dispatch(F.GEMINI, F.ANTIGRAVITY, { contents: [prompt, { parts }, prompt] }, "claude-sonnet-4-6");
    expect(wire.contents[1]).toEqual({ role: "model", parts });
  });

  it("does not infer a fresh prompt from the provider's signed code or result beside an unset tool", () => {
    const code = { executable_code: { language: "PYTHON", code: "pass" }, functionCall: null, thought_signature: server };
    const output = { codeExecutionResult: { outcome: "OUTCOME_OK", output: "fixture" }, thoughtSignature: answer };
    const wire = translate(F.GEMINI, F.GEMINI_CLI, { contents: [prompt, { parts: [code, output] }, prompt] }).request;
    expect(wire.contents[1]).toEqual({ role: "model", parts: [
      { executable_code: code.executable_code, thoughtSignature: server }, output,
    ] });
  });

  it.each([
    { includeServerSideToolInvocations: true, include_server_side_tool_invocations: false },
    { include_server_side_tool_invocations: "true" },
  ])("rejects ambiguous or untyped native server invocation controls (%#)", toolConfig => {
    expect(() => translate(F.GEMINI, F.GEMINI_CLI, { contents: [prompt], toolConfig })).toThrow(unsupported);
  });

  it("does not treat text beside a server call as a new user prompt or use its signature for a client call", () => {
    const body = { contents: [prompt, { parts: [{ functionCall: fn }] }, reply,
      { parts: [{ text: "Search" }, { toolCall: serverCall, thoughtSignature: server }] }] };
    expect(() => translate(F.GEMINI, F.GEMINI_CLI, body, strict)).toThrow(rejected("missing_thought_signature"));
    const request = mixed();
    expect(() => translate(F.GEMINI, F.VERTEX, request, strict)).toThrow(rejected("missing_thought_signature"));
    request.contents[1].parts[2].extra_content = extra(client);
    expect(translate(F.GEMINI, F.VERTEX, request, strict).contents[1].parts[2]).toEqual({ functionCall: fn, thoughtSignature: client });
  });

  it.each([F.OPENAI, F.CLAUDE, F.OPENAI_RESPONSES])("refuses unrepresentable server history on %s rather than exposing or deleting it", target => {
    expect(() => translate(F.ANTIGRAVITY, target, wrap(F.ANTIGRAVITY, mixed()), "fixture")).toThrow(expect.objectContaining({
      code: "unsupported_parameter", param: "request.contents.1.parts.1.toolCall",
    }));
  });

  it("retains native response declarations, selector modes and nested typed signatures but not envelope fields", () => {
    const response = { type: "OBJECT", properties: { id: { type: "STRING" } } };
    const image = { inlineData: { mimeType: "image/png", data: "AQID" }, thoughtSignature: answer };
    const body = { request: { contents: [prompt, { role: "model", parts: [{ functionCall: fn, thoughtSignature: client }] },
      { role: "user", parts: [{ functionResponse: { ...reply.parts[0].functionResponse, parts: [image] } }] }],
    toolConfig: { includeServerSideToolInvocations: false, functionCallingConfig: { mode: "VALIDATED", streamFunctionCallArguments: true } },
    tools: [{ functionDeclarations: [{ name: fn.name, response, behavior: "NON_BLOCKING" }] }],
    project: "foreign-project", accessToken: "foreign-token" } };
    const wire = serialized(translate(F.GEMINI_CLI, F.VERTEX, body, strict));
    expect(wire.tools[0].functionDeclarations[0]).toMatchObject({ name: fn.name, response, behavior: "NON_BLOCKING" });
    expect(wire.contents).toEqual(body.request.contents);
    expect(wire.toolConfig).toEqual(body.request.toolConfig);
    expect(JSON.stringify(wire)).not.toContain("foreign-");
  });

  it.each([
    { toolCall: serverCall, functionCall: fn }, { tool_call: { id: 3 } }, { tool_response: { response: false } },
    { toolCall: { id: "server", args: [] } }, { toolCall: serverCall, text: "other data" }, { toolResponse: false },
    { toolCall: {} }, { toolResponse: { id: "server", toolType: "SEARCH", tool_type: "OTHER" } },
    { functionCall: { ...fn, partial_args: [{ json_path: "$.path" }] } }, { function_call: { ...fn, willContinue: true } },
  ])("rejects an unusable Google tool oneof (%#)", part => {
    expect(() => translate(F.GEMINI, F.GEMINI_CLI, { contents: [{ parts: [part] }] })).toThrow(unsupported);
  });

  it("normalizes only active oneof arms and keeps complete arguments beside null streaming aliases", () => {
    const complete = { ...fn, partialArgs: null, will_continue: null };
    const body = { contents: [prompt, { parts: [{ text: "", function_call: complete, tool_response: null, thoughtSignature: client }] }, reply] };
    const call = translate(F.GEMINI, F.OPENAI, body, "gpt-4.1").messages[1].tool_calls[0];
    expect(JSON.parse(call.function.arguments)).toEqual(fn.args);
    expect(splitToolCallId(call.id)).toEqual({ rawId: "shared", thoughtSignature: client });
    expect(translate(F.GEMINI, F.VERTEX, body).contents[1].parts[0]).toEqual({ functionCall: complete, thoughtSignature: client });
  });

  it("keeps the signed typed media of a result without reinterpreting ordinary application records", () => {
    const image = { type: "image", mimeType: "image/png", data: "AQID", extraContent: extra(answer) };
    const record = { type: "record", data: "test", extraContent: extra("literal") };
    const body = { contents: [prompt, { parts: [{ functionCall: fn, thoughtSignature: client }] }, { parts: [{
      functionResponse: { name: fn.name, id: fn.id, response: { output: [image, record] } },
    }] }] };
    const parts = translate(F.GEMINI, F.GEMINI_CLI, body, strict).request.contents[2].parts;
    expect(parts[0].functionResponse.response).toEqual({ output: [record] });
    expect(parts[1]).toEqual({ inlineData: { mime_type: "image/png", data: "AQID" }, thoughtSignature: answer });
    image.thought_signature = server;
    expect(() => translate(F.GEMINI, F.GEMINI_CLI, body, strict)).toThrow(badSignature);
  });

  it.each([
    [{ text: "normal text", thoughtSignature: marker }], [{ tool_call: serverCall, thought_signature: marker }],
    [{ toolResponse: { ...serverReply, extra_content: extra(marker) } }],
    [{ functionCall: fn, thoughtSignature: client }, { text: "separator" }, { functionCall: { ...fn, id: "second" }, thoughtSignature: marker }],
    [{ functionResponse: reply.parts[0].functionResponse, thoughtSignature: client }],
    [{ function_response: { ...reply.parts[0].functionResponse, extraContent: extra(client) } }],
    [{ functionResponse: { name: "lookup", parts: [{ inlineData: { data: "AQID" }, thoughtSignature: marker }] } }],
  ])("does not promote an ineligible carrier to a provider signature (%#)", (...parts) => {
    expect(() => translate(F.GEMINI, F.VERTEX, { contents: [{ parts }] })).toThrow(badSignature);
  });
});

describe("call-local metadata through Chat, Messages and Responses", () => {
  const chatCall = (id, fields = {}) => ({ type: "function", id, function: { name: "lookup", arguments: JSON.stringify(literal) }, ...fields });
  const result = (tool_call_id, content = "ok") => ({ role: "tool", tool_call_id, content });
  const chat = call => ({ messages: [{ role: "user", content: "Start" }, { role: "assistant", tool_calls: [call] }, result(call.id)] });
  const history = (source, metadata) => source === F.CLAUDE ? { messages: [
    { role: "user", content: "Start" }, { role: "assistant", content: [{ type: "tool_use", id: "shared", name: fn.name,
      input: fn.args, signature: "Claude-only", ...metadata }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "shared", content: [{ type: "text", text: "ok" }] }] },
  ] } : { input: [ { role: "user", content: "Start" },
    { type: "reasoning", encrypted_content: answer, summary: [] }, { type: "web_search_call", id: "search", thoughtSignature: server },
    { type: "function_call", call_id: "shared", name: fn.name, arguments: JSON.stringify(fn.args), ...metadata },
    { type: "function_call_output", call_id: "shared", output: "ok" },
  ] };
  it.each([F.CLAUDE, F.OPENAI_RESPONSES])("keeps an explicit Google carrier on its %s client call only", async source => {
    const body = history(source, { thought_signature: null, extra_content: extra(client) });
    const wire = await dispatch(source, F.ANTIGRAVITY, body, strict);
    expect(wire.contents[1].parts).toEqual([{ thoughtSignature: client, functionCall: fn }]);
    expect(wire.contents[2].parts).toEqual([{ functionResponse: { id: fn.id, name: fn.name, response: { result: "ok" } } }]);
    const plain = serialized(translate(source, F.OPENAI, body, "gpt-4.1"));
    expect(plain.messages.find(msg => msg.tool_calls).tool_calls).toEqual([chatCall("shared")]);
    expect(() => translate(source, F.GEMINI, history(source, {}), strict)).toThrow(rejected("missing_thought_signature"));
    expect(() => translate(source, F.GEMINI, history(source, { thoughtSignature: server, extraContent: extra(client) }), strict)).toThrow(badSignature);
  });

  it("recovers unambiguous Chat function metadata while rejecting disagreements with the original ID", async () => {
    const call = chatCall("shared", { thoughtSignature: "", extra_content: extra(null) });
    call.function.extraContent = extra(client);
    const wire = await dispatch(F.OPENAI, F.GEMINI, chat(call), strict);
    expect(wire.contents[1].parts[0]).toEqual({ thoughtSignature: client, functionCall: fn });
    call.id = buildToolCallId(fn.name, 0, server, fn.id);
    expect(() => translate(F.OPENAI, F.GEMINI, chat(call), strict)).toThrow(badSignature);
    call.function.extraContent = extra(server);
    call.thought_signature = marker;
    expect(() => translate(F.OPENAI, F.GEMINI, chat(call), strict)).toThrow(badSignature);
  });

  it("retains a serialized call's original proof with new calls disabled, never a sibling server proof", async () => {
    const original = { contents: [prompt, { role: "model", parts: [{ functionCall: fn, thoughtSignature: client }] }, reply] };
    const chatBody = serialized(translate(F.GEMINI, F.OPENAI, original, "gpt-4.1"));
    chatBody.tools = [{ type: "function", function: { name: fn.name, parameters: { type: "object" } } }];
    chatBody.tool_choice = "none";
    const replay = await dispatch(F.OPENAI, F.ANTIGRAVITY, chatBody, strict);
    expect(replay.contents).toEqual(original.contents);
    expect(replay.toolConfig.functionCallingConfig.mode).toBe("NONE");
    const mixed = chatCall(fn.id, { tool_call: serverCall, thoughtSignature: server });
    expect(() => translate(F.OPENAI, F.VERTEX, chat(mixed))).toThrow(unsupported);
  });

  it("does not transfer a Responses search or detached reasoning signature onto a Gemini 4 client call", async () => {
    const body = history(F.OPENAI_RESPONSES, {});
    body.tools = [{ type: "web_search" }, { type: "function", name: fn.name, parameters: { type: "object" } }];
    const wire = await dispatch(F.OPENAI_RESPONSES, F.VERTEX, body);
    expect(wire.tools).toContainEqual({ googleSearch: {} });
    expect(wire.contents[1].parts).toEqual([{ functionCall: { name: fn.name, args: fn.args } }]);
    expect(wire.contents[2].parts).toEqual([{ functionResponse: { name: fn.name, response: { result: "ok" } } }]);
    expect(JSON.stringify(wire)).not.toContain(marker);
  });

  it.each([true, false])("reserves signed out-of-order replies before assigning a repeated raw ID (raw first=%s)", raw => {
    const a = buildToolCallId(fn.name, 0, client, fn.id);
    const b = buildToolCallId(fn.name, 1, thought, fn.id);
    const body = { messages: [{ role: "user", content: "Inspect" }, { role: "assistant", tool_calls: [chatCall(a), chatCall(b)] },
      result(raw ? fn.id : b, "second"), result(a, "first")] };
    const wire = translate(F.OPENAI, F.GEMINI, serialized(body), strict);
    const calls = wire.contents[1].parts;
    expect(calls.map(part => part.thoughtSignature)).toEqual([client, thought]);
    expect(wire.contents[2].parts.map(part => part.functionResponse)).toEqual(calls.map(({ functionCall }, index) => ({
      id: functionCall.id, name: fn.name, response: { result: index ? "second" : "first" },
    })));
    body.messages[3] = result(buildToolCallId(fn.name, 2, server, fn.id));
    expect(() => translate(F.OPENAI, F.GEMINI, body, strict)).toThrow(badSignature);
  });

  it("closes the prior signed call before indexing a new call in the same Content", () => {
    const body = { contents: [prompt, { role: "model", parts: [{ functionCall: fn, thoughtSignature: client }] },
      { role: "model", parts: [{ functionCall: fn, thoughtSignature: thought }, ...reply.parts] }, reply] };
    const messages = translate(F.GEMINI, F.OPENAI, serialized(body), "gpt-4.1").messages;
    expect(messages.slice(1).map(message => splitToolCallId(message.tool_call_id ?? message.tool_calls[0].id).thoughtSignature))
      .toEqual([client, client, thought, thought]);
  });

  it("does not use an older unanswered signature for the next occurrence of the ID", () => {
    const body = { contents: [prompt, { role: "model", parts: [{ functionCall: fn, thoughtSignature: client }] },
      prompt, { role: "model", parts: [{ functionCall: fn, thoughtSignature: thought }] }, reply] };
    const chat = serialized(translate(F.GEMINI, F.OPENAI, body, "gpt-4.1"));
    const id = chat.messages.at(-1).tool_call_id;
    expect(id).toBe(chat.messages.at(-2).tool_calls[0].id);
    expect(splitToolCallId(id)).toEqual({ rawId: fn.id, thoughtSignature: thought });
    const cache = new Map([[fn.id, client]]);
    expect(() => splitToolCallId(`${fn.id}_TSIG_not*the-original`, cache, { strict: true })).toThrow(badSignature);
  });
});

describe("Vertex framing and explicit mixed search", () => {
  // Complete field 2 → field 1 framing, using multi-byte lengths and inert payload bytes.
  const wrapped = Buffer.concat([Buffer.from([0x12, 0x8f, 1, 0x0a, 0x8c, 1]), Buffer.alloc(140, 0x2e)]).toString("base64");
  it.each([true, false])("refuses a Developer API wrapper before Vertex sends a request (stream=%s)", async stream => {
    const contents = [prompt, { role: "model", parts: [{ functionCall: fn, extra_content: extra(wrapped) }] }, reply];
    const body = { request: { contents }, contents: null };
    await expect(new VertexExecutor().execute({ model, body, stream, credentials: credentials() })).rejects.toMatchObject({
      code: "invalid_thought_signature", param: "request.contents[1].parts[0].thoughtSignature",
    });
    expect(io.requests).toEqual([]);
    expect(() => translate(F.GEMINI_CLI, F.VERTEX, body)).toThrow(badSignature);
    const same = await dispatch(F.GEMINI_CLI, F.GEMINI, body);
    expect(same.contents[1].parts[0].thoughtSignature).toBe(wrapped);
    const near = Buffer.from([0x12, 3, 0x0a, 1, 8, 7]).toString("base64");
    contents[1].parts[0].extra_content = extra(near);
    expect((await dispatch(F.GEMINI, F.VERTEX, { contents })).contents[1].parts[0].thoughtSignature).toBe(near);
  });

  it("rejects an incompatible wrapper on a Chat ID or nested attachment, never its occurrence in data", () => {
    const id = buildToolCallId(fn.name, 0, wrapped, fn.id);
    const call = { type: "function", id, function: { name: fn.name, arguments: "{}" } };
    const chat = { messages: [{ role: "assistant", tool_calls: [call] }, { role: "tool", tool_call_id: id, content: "ok" }] };
    expect(() => translate(F.OPENAI, F.VERTEX, chat)).toThrow(badSignature);
    const result = { ...reply.parts[0].functionResponse, response: { thoughtSignature: wrapped },
      parts: [{ inlineData: { mimeType: "image/png", data: "AQID" }, thoughtSignature: wrapped }] };
    const body = { contents: [prompt, { parts: [{ functionCall: fn, thoughtSignature: client }] }, { parts: [{ functionResponse: result }] }] };
    expect(() => translate(F.GEMINI, F.VERTEX, body)).toThrow(badSignature);
    result.parts[0].thoughtSignature = thought;
    expect(translate(F.GEMINI, F.VERTEX, body).contents[2].parts[0].functionResponse).toEqual(result);
  });

  const search = { type: "web_search_preview_2025_03_11" };
  const fnTool = { type: "function", name: "lookup", parameters: { type: "object" } };
  const request = { input: "Look it up", tools: [search, fnTool], tool_choice: "auto" };
  it.each([F.GEMINI, F.VERTEX])("keeps Responses search with functions without forcing unsupported flags on %s", async target => {
    const wire = await dispatch(F.OPENAI_RESPONSES, target, request);
    expect(wire.tools).toContainEqual({ googleSearch: {} });
    expect(wire.tools[0].functionDeclarations[0].name).toBe("lookup");
    expect(wire.toolConfig).toEqual({ functionCallingConfig: { mode: "AUTO" },
      ...(target === F.GEMINI ? { includeServerSideToolInvocations: true } : {}) });
    const disabled = translate(F.OPENAI_RESPONSES, target, { ...request, tool_choice: "none" });
    expect(disabled.tools).toEqual([wire.tools[0]]);
    expect(disabled.toolConfig).toEqual({ functionCallingConfig: { mode: "NONE" } });
    const chat = serialized(translate(F.OPENAI_RESPONSES, F.OPENAI, request, "gpt-4.1"));
    expect(chat.tools).toEqual([{ type: "function", function: { name: "lookup", parameters: { type: "object", properties: {} }, description: "" } }]);
  });
  it("preserves search-only intent without adding function mode, and refuses unsupported combinations and restrictions", () => {
    const single = { ...request, tools: [search], tool_choice: null };
    const wire = translate(F.OPENAI_RESPONSES, F.ANTIGRAVITY, single).request;
    expect(wire.tools).toEqual([{ googleSearch: {} }]);
    expect(wire.toolConfig).toBeUndefined();
    expect(() => translate(F.OPENAI_RESPONSES, F.ANTIGRAVITY, request)).toThrow(unsupported);
    expect(() => translate(F.OPENAI_RESPONSES, F.GEMINI, { ...single, tools: [{ ...search, external_web_access: false }] })).toThrow(unsupported);
    expect(() => translate(F.OPENAI_RESPONSES, F.GEMINI, { ...single, tool_choice: "required" })).toThrow(unsupported);
    const chat = { messages: [{ role: "user", content: "Search" }], tools: [{ google_search: { excludeDomains: ["fixture.invalid"] } }], tool_choice: null };
    expect(translate(F.OPENAI, F.GEMINI, chat).tools).toEqual([{ googleSearch: chat.tools[0].google_search }]);
    expect(() => translate(F.OPENAI, F.GEMINI, { ...chat, tool_choice: { type: "required" } })).toThrow(unsupported);
    expect(() => translate(F.OPENAI, F.GEMINI, { ...chat, tool_choice: { type: "web_search" } })).toThrow(unsupported);
    expect(() => translate(F.OPENAI, F.GEMINI, { ...chat, tools: [{ type: "web_search", filters: { allowed_domains: ["fixture.invalid"] } }] })).toThrow(unsupported);
  });
});
