import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { compressSingleToolName } from "../../open-sse/utils/toolCompressor.js";

// Only the HTTP destination and telemetry are synthetic. Assertions inspect
// the JSON serialized by the selected executor, not just the Chat pivot.
const io = vi.hoisted(() => ({ requests: [] }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: async (_url, init) => {
  const wire = JSON.parse(init.body);
  io.requests.push(wire);
  const google = { candidates: [{ index: 0, content: { role: "model", parts: [{ text: "done" }] }, finishReason: "STOP" }] };
  if (wire.request || wire.contents) return Response.json(wire.request ? { response: google } : google);
  return Response.json({ id: "chatcmpl-offline", model: wire.model, choices: [{ index: 0, message: { role: "assistant", content: "done" }, finish_reason: "stop" }] });
} }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {}, saveRequestUsage: async () => {},
  enqueueRequestUsage: async entry => ({ accepted: true, eventId: entry.eventId }),
}));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));

const model = "gemini-2.5-flash";
const prompt = { role: "user", parts: [{ text: "Inspect the records" }] };
const pngA = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const pngB = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=";
const signed = Buffer.from("synthetic original tool history").toString("base64");
const image = data => ({ type: "image", source: { type: "base64", media_type: "image/png", data } });
const chat = tools => ({ messages: [{ role: "user", content: "Inspect the records" }], tools });
const fn = (name, parameters) => ({ type: "function", function: { name, parameters } });
const requestOf = wire => wire.request || wire;
const parts = wire => requestOf(wire).contents.flatMap(turn => turn.parts);
const declarations = wire => requestOf(wire).tools.flatMap(group => group.functionDeclarations || []);

beforeEach(() => { io.requests = []; });

async function send(source, provider, request, target = model, native = false) {
  const body = { ...request, stream: false };
  const before = structuredClone(body);
  const result = await handleChatCore({
    body, sourceFormatOverride: source, modelInfo: { provider, model: target },
    credentials: { connectionId: "offline", apiKey: "offline", accessToken: "offline", projectId: "offline-project",
      providerSpecificData: { projectId: "offline-project", location: "global" } },
    connectionId: "offline", clientRawRequest: { endpoint: "/v1/chat/completions", body,
      headers: native ? { "user-agent": `${provider}/fixture` } : {} },
    log: { debug() {}, info() {}, warn() {} },
  });
  expect(body).toEqual(before);
  return result.response;
}

async function dispatch(...args) {
  const response = await send(...args);
  expect(response.status, await response.text()).toBe(200);
  expect(io.requests).toHaveLength(1);
  return io.requests[0];
}

async function invalid(...args) {
  const response = await send(...args);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { type: "invalid_request_error", code: "unsupported_parameter" } });
  expect(io.requests).toEqual([]);
}

describe("Google aliases are decoded at protocol positions only", () => {
  it.each([F.GEMINI, F.GEMINI_CLI, F.ANTIGRAVITY, F.VERTEX])("preserves %s legacy bounds, user keyword properties and numeric tool selection on the Chat wire", async source => {
    const literal = { type: "ARRAY", min_items: "not a constraint", function_response: { id: "sample" } };
    const schema = { type: 6, min_properties: "1", properties: {
      required: { type: 5, min_items: "1", max_items: "12", items: { type: 3 } },
      type: { type: "STRING", min_length: "2", max_length: "12", default: literal },
      min_items: { type: "BOOLEAN" },
    }, required: ["required", "type"] };
    const request = { contents: [prompt], system_instruction: { parts: [{ text: "Policy" }] },
      generationConfig: null, generation_config: { response_mime_type: "application/json", response_schema: schema,
        top_p: 0, max_output_tokens: 97, stop_sequences: ["END"], seed: 0 },
      tool_config: { function_calling_config: { mode: 2, allowed_function_names: ["inspect"] } },
      tools: [{ functionDeclarations: null, function_declarations: [{ name: "inspect", parameters: schema, parameters_json_schema: null }] }],
    };
    const body = source === F.GEMINI_CLI || source === F.ANTIGRAVITY ? { request } : request;
    const wire = await dispatch(source, "openrouter", body, "gpt-4.1");
    const expected = { type: "object", minProperties: 1, properties: {
      required: { type: "array", minItems: 1, maxItems: 12, items: { type: "integer" } },
      type: { type: "string", minLength: 2, maxLength: 12, default: literal }, min_items: { type: "boolean" },
    }, required: ["required", "type"] };
    expect(wire.messages[0]).toMatchObject({ role: "system", content: "Policy" });
    expect(wire).toMatchObject({ top_p: 0, max_tokens: 97, stop: ["END"], seed: 0,
      tool_choice: { type: "function", function: { name: "inspect" } } });
    expect(wire.tools[0].function.parameters).toEqual(expected);
    expect(wire.response_format.json_schema.schema).toEqual(expected);
  });

  it.each([
    [F.GEMINI, { contents: [prompt], generationConfig: { maxOutputTokens: null } }, "generationConfig.maxOutputTokens"],
    [F.GEMINI, { contents: [prompt], generation_config: { max_output_tokens: null } }, "generation_config.max_output_tokens"],
    [F.GEMINI_CLI, { request: { contents: [prompt], generationConfig: { max_output_tokens: null } } }, "request.generationConfig.max_output_tokens"],
    [F.ANTIGRAVITY, { request: { contents: [prompt], generation_config: { maxOutputTokens: null } } }, "request.generation_config.maxOutputTokens"],
  ])("does not turn a null %s budget into an unbounded request: %#", async (source, body, param) => {
    const response = await send(source, "openrouter", body, "gpt-4.1");
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_output_budget", param } });
    expect(io.requests).toEqual([]);
  });

  it.each([
    { request: { contents: [prompt], generation_config: { max_output_tokens: null, maxOutputTokens: 123 } } },
    { request: { contents: [prompt], generation_config: { max_output_tokens: 123, maxOutputTokens: null } } },
    { request: { contents: [prompt], generationConfig: { maxOutputTokens: null }, generation_config: { max_output_tokens: 123 } } },
    { request: { contents: [prompt], generation_config: { max_output_tokens: null } }, generationConfig: { maxOutputTokens: 123 } },
  ])("retains a real sibling cap despite null protobuf aliases: %#", async body => {
    const wire = await dispatch(F.GEMINI_CLI, "openrouter", body, "gpt-4.1");
    expect(wire.max_tokens).toBe(123);
  });

  it("keeps explicit JSON Schema opaque when nullable ProtoJSON fields accompany it", async () => {
    const schema = { type: "object", properties: { properties: { $ref: "#/$defs/property" },
      enum: { type: "string", enum: ["", "valid"], default: "" } }, $defs: { property: false }, additionalProperties: false };
    const wire = await dispatch(F.GEMINI, "openrouter", { contents: [prompt],
      generation_config: { response_schema: null, response_mime_type: "application/json", responseJsonSchema: null, response_json_schema: schema },
      tools: [{ function_declarations: [{ name: "inspect", parameters_json_schema: schema, parameters: null }] }],
    }, "gpt-4.1");
    expect(wire.response_format.json_schema.schema).toEqual(schema);
    expect(wire.tools[0].function.parameters).toEqual(schema);
  });

  it("strips only invalid constraint patterns on the final OpenRouter tool wire", async () => {
    const data = { pattern: "[", properties: { pattern: { pattern: "(" } } };
    const parametersJsonSchema = {
      type: "object", properties: { pattern: { $ref: "#/$defs/properties", default: data } },
      $defs: { properties: { type: "string", pattern: "(", examples: [data] } },
      required: ["pattern"], "x-record": data,
    };
    const wire = await dispatch(F.GEMINI, "openrouter", { contents: [prompt],
      tools: [{ functionDeclarations: [{ name: "inspect", parametersJsonSchema }] }],
    }, "gpt-4.1");
    expect(wire.tools[0].function.parameters).toEqual({
      ...parametersJsonSchema, $defs: { properties: { type: "string", examples: [data] } },
    });
  });

  it("decodes only protobuf Schema nodes when a CLI request crosses the public JSON Schema boundary", async () => {
    const literal = { type: "OBJECT", minLength: "not a bound" };
    const wire = await dispatch(F.GEMINI_CLI, "gemini", { request: { contents: [prompt],
      tools: [{ functionDeclarations: [{ name: "send", parameters: { type: "OBJECT", properties: {
        type: { type: "STRING", minLength: "1", default: literal }, required: { type: "BOOLEAN" },
      }, required: ["type"] } }] }],
    } });
    expect(wire.tools[0].functionDeclarations[0].parametersJsonSchema).toEqual({ type: "object", properties: {
      type: { type: "string", minLength: 1, default: literal }, required: { type: "boolean" },
    }, required: ["type"] });
  });

  it("preserves public declaration spelling and reserves literal names before compressing a colliding long name", async () => {
    const name = "lookup_".repeat(15);
    const occupied = compressSingleToolName(name);
    const data = { function_call: { name }, allowed_function_names: [occupied] };
    const request = { contents: [prompt,
      { role: "MODEL", parts: [{ functionCall: null, function_call: { id: "a", name, args: data } }] },
      { role: "USER", parts: [{ functionResponse: null, function_response: { id: "a", response: data } }] }],
      tools: [{ function_declarations: [{ name, parameters_json_schema: { type: "object", additionalProperties: false } }] },
        { functionDeclarations: [{ name: occupied, parameters: null }] }],
      tool_config: { function_calling_config: { mode: " ANY ", allowed_function_names: [name] } },
    };
    const wire = await dispatch(F.GEMINI, "gemini", request);
    const alias = wire.tools[0].function_declarations[0].name;
    expect(alias).not.toBe(occupied);
    expect(wire.tools[1].functionDeclarations[0]).toEqual({ name: occupied });
    expect(wire.toolConfig.functionCallingConfig).toEqual({ mode: "ANY", allowedFunctionNames: [alias] });
    expect(wire.contents[1].parts[0]).toEqual({ functionCall: { id: "a", name: alias, args: data } });
    expect(wire.contents[2].parts[0]).toEqual({ functionResponse: { id: "a", name: alias, response: data } });
    const metadata = translateRequest(F.GEMINI, F.GEMINI, model, request, false)._toolNameMap;
    expect(metadata.get(alias)).toBe(name);
    expect(metadata.has(occupied)).toBe(false);
  });

  it.each([
    { tools: [{ functionDeclarations: [], function_declarations: [{ name: "fetch" }] }] },
    { tools: [{ function_declarations: [{ name: "fetch", parametersJsonSchema: {}, parameters_json_schema: {} }] }] },
    { generation_config: { responseSchema: {}, response_schema: {} } },
    { tool_config: { functionCallingConfig: { mode: "NONE" }, function_calling_config: { mode: "AUTO" } } },
    { tool_config: { function_calling_config: { mode: "ANY", allowed_function_names: ["read"], allowedFunctionNames: ["write"] } } },
    { tools: [{ google_search: {}, googleSearch: {} }] },
    { contents: [{ parts: [{ function_call: { name: "x" }, functionCall: { name: "y" } }] }] },
    { contents: [{ parts: [{ function_call: { name: "x", args: [] } }] }] },
    { tools: [{ function_declarations: [{ name: "read", parameters: { type: "STRING", minLength: "1", min_length: "2" } }] }] },
  ])("rejects conflicting or malformed aliases before dispatch (%j)", async extra => {
    await invalid(F.GEMINI, "openrouter", { contents: [prompt], ...extra }, "gpt-4.1");
  });
});

describe("Google tool intent at final dispatch", () => {
  it.each([true, false])("retains search settings, declaration and forced selection through Antigravity (native=%s)", async native => {
    const search = { excludeDomains: ["fixture.invalid"] };
    const config = { function_calling_config: { mode: "2", allowed_function_names: ["read/file"] } };
    const request = { contents: [prompt], tools: [{ google_search: search }, { function_declarations: [
      { name: "read/file", parameters: { type: "OBJECT", properties: { path: { type: "STRING" } } } },
    ] }], safety_settings: [], tool_config: native ? null : config };
    const body = native ? { request, tool_config: config, userAgent: "antigravity" } : request;
    const wire = await dispatch(native ? F.ANTIGRAVITY : F.GEMINI, "antigravity", body, model, native);
    expect(wire).not.toHaveProperty("tool_config");
    expect(wire.request).not.toHaveProperty("tool_config");
    expect(wire.request).not.toHaveProperty("safety_settings");
    expect(wire.request.tools).toContainEqual({ googleSearch: search });
    expect(declarations(wire)[0]).toMatchObject({ name: "read_file", parameters: { properties: { path: { type: "string" } } } });
    expect(wire.request.toolConfig).toEqual({ functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["read_file"] } });
  });

  it("keeps a native retrieval tool out of function mode on the Cloud Code wire", async () => {
    const retrieval = { dynamicRetrievalConfig: { dynamicThreshold: 0.4 } };
    const wire = await dispatch(F.GEMINI, "antigravity", { contents: [prompt], tools: [{ google_search_retrieval: retrieval }] });
    expect(wire.request.tools).toEqual([{ googleSearchRetrieval: retrieval }]);
    expect(wire.request).not.toHaveProperty("toolConfig");
  });

  it.each([model, "claude-sonnet-4-6"])("does not convert a disabled client web_search function to grounding on %s", async target => {
    const wire = await dispatch(F.OPENAI, "antigravity", { ...chat([fn("web_search", null), { type: "web_search" }]), tool_choice: "none" }, target);
    expect(wire.request.tools).toEqual([{ functionDeclarations: [{ name: "web_search", description: "", parameters: { type: "object", properties: {} } }] }]);
    expect(wire.request.toolConfig).toEqual({ functionCallingConfig: { mode: "NONE" } });
  });

  it.each([model, "claude-sonnet-4-6"])("does not invent a required argument or force VALIDATED on parameterless %s tools", async target => {
    const wire = await dispatch(F.OPENAI, "antigravity", chat([fn("ping", null), fn("time", {})]), target);
    expect(declarations(wire).map(tool => tool.parameters)).toEqual([{ type: "object", properties: {} }, { type: "object", properties: {} }]);
    expect(wire.request).not.toHaveProperty("toolConfig");
  });

  it("retains explicitly requested search alongside ordinary functions and a required tool mode", async () => {
    const wire = await dispatch(F.OPENAI, "antigravity", { ...chat([fn("lookup", { type: "object", properties: { key: { type: "string" } } }),
      { type: "web_search_preview" }]), tool_choice: "required" });
    expect(wire.request.tools).toContainEqual({ googleSearch: {} });
    expect(declarations(wire)[0].name).toBe("lookup");
    expect(wire.request.toolConfig.functionCallingConfig).toEqual({ mode: "ANY" });
  });

  it("retains parent and alternative fields on legacy unions and skips empty required lists", async () => {
    const schema = { type: "object", properties: {
      required: { anyOf: [{ type: ["null"] }, { type: "object", properties: { type: { const: "fixed" } }, required: ["type"] }],
        properties: { pattern: { type: "string", pattern: "^a" } }, required: ["pattern"] },
      items: { type: 5, items: { type: 3 } },
      settings: { type: "object", allOf: [{ required: [], properties: { enum: { type: "string", enum: ["", "  ", "other"] } } }] },
    } };
    const wire = await dispatch(F.OPENAI, "antigravity", chat([fn("inspect", schema)]));
    expect(declarations(wire)[0].parameters.properties).toEqual({
      required: { type: "object", nullable: true, properties: { pattern: { type: "string", pattern: "^a" }, type: { type: "string", enum: ["fixed"] } }, required: ["pattern", "type"] },
      items: { type: "array", items: { type: "integer" } },
      settings: { type: "object", properties: { enum: { type: "string", enum: ["other"] } } },
    });
  });
});

describe("Structured generation never silently becomes free text", () => {
  it.each(["gemini-cli", "antigravity"])("preserves representable response constraints from snake_case on %s", async target => {
    const wire = await dispatch(F.GEMINI, target, { contents: [prompt], generation_config: {
      response_mime_type: "application/json", response_schema: { type: "OBJECT", property_ordering: ["type"],
        properties: { type: { type: "ARRAY", min_items: "2", items: { type: "STRING" } } } },
    } });
    expect(wire.request.generationConfig).toMatchObject({ responseMimeType: "application/json", responseSchema: { type: "object",
      propertyOrdering: ["type"], properties: { type: { type: "array", minItems: 2, items: { type: "string" } } } } });
  });

  it.each([
    { type: "json_schema" }, { type: "json_schema", json_schema: { schema: null } },
    { type: "json_schema", json_schema: { schema: {}, strict: "true" } }, { type: "json_object", schema: {} },
  ])("refuses malformed Chat format %j on the public developer API", async response_format => {
    await invalid(F.OPENAI, "gemini", { ...chat([]), response_format });
  });

  it("keeps a standalone JSON Schema at a Chat pivot but refuses a contradictory explicit MIME", async () => {
    const schema = { type: "object", additionalProperties: false };
    const request = { contents: [prompt], generationConfig: { responseJsonSchema: schema } };
    const wire = await dispatch(F.GEMINI, "openrouter", request, "gpt-4.1");
    expect(wire.response_format).toEqual({ type: "json_schema", json_schema: { name: "response", schema } });
    expect(() => translateRequest(F.GEMINI, F.OPENAI, "gpt-4.1", {
      ...request, generationConfig: { responseMimeType: "text/plain", responseJsonSchema: schema },
    })).toThrow(expect.objectContaining({ code: "unsupported_parameter" }));
  });

  it("rejects a null-only legacy tool field instead of inviting a fabricated string", async () => {
    await invalid(F.OPENAI, "antigravity", chat([fn("inspect", { type: "object", properties: { field: { type: ["null"] } } })]));
  });

  it("rejects snake_case native structured output on the unsupported Claude backend", async () => {
    await invalid(F.ANTIGRAVITY, "antigravity", { userAgent: "antigravity", request: { contents: [prompt],
      generation_config: { response_mime_type: "application/json", response_schema: { type: "STRING" } } } }, "claude-sonnet-4-6", true);
  });

  it("refuses non-representable blank output enums rather than changing the schema", async () => {
    await invalid(F.OPENAI, "gemini-cli", { ...chat([]), response_format: { type: "json_schema", json_schema: {
      schema: { type: "string", enum: ["good", " \t"] },
    } } });
  });

  it("does not send a lossy strict function declaration to the legacy wire", async () => {
    await invalid(F.OPENAI, "antigravity", chat([{ type: "function", function: { name: "f", strict: true,
      parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"], additionalProperties: false } } }]));
  });
});

describe("Parallel tool identity and typed media", () => {
  const calls = { role: "MODEL", parts: [
    { functionCall: null, function_call: { id: "first", name: "capture", args: { page: 1 } }, thought_signature: signed },
    { function_call: { id: "second", name: "capture", args: { page: 2 } } },
  ] };
  const result = (id, data, name) => ({ role: "USER", parts: [{ functionResponse: null,
    function_response: { id, name, response: { output: [image(data)], ok: true } } }] });

  it("reserves a later explicit reply before assigning the first name-only response", async () => {
    const wire = await dispatch(F.ANTIGRAVITY, "antigravity", { userAgent: "antigravity", request: { contents: [
      prompt, calls, result(undefined, pngB, "capture"), result("first", pngA, "wrong"),
      { role: "USER", parts: [{ text: "Compare", functionResponse: null }] },
    ] } }, model, true);
    const all = parts(wire);
    const replies = all.filter(part => part.functionResponse).map(part => part.functionResponse);
    expect(replies).toEqual(["second", "first"].map(id => ({ id, name: "capture", response: { ok: true, output: "" } })));
    expect(all.filter(part => part.inlineData).map(part => part.inlineData.data)).toEqual([pngB, pngA]);
    expect(all.find(part => part.functionCall).thoughtSignature).toBe(signed);
    expect(all.at(-1)).toEqual({ text: "Compare" });
  });

  it("matches adjacent model calls and restores a missing call ID before lowering signed mixed JSON and media", async () => {
    const literal = { type: "record", text: "keep", inlineData: { mimeType: "image/png", data: "literal" } };
    const wire = await dispatch(F.GEMINI, "gemini", { contents: [prompt,
      { role: "model", parts: [{ function_call: { name: "lookup" } }] },
      { role: "model", parts: [{ function_call: { id: "other", name: "clock" } }] },
      { role: "user", parts: [
        { function_response: { id: "other", response: false } },
        { function_response: { id: "provided", name: "lookup", response: [literal,
          { inline_data: { mime_type: "image/png", data: pngA }, thought_signature: signed }] } },
      ] },
    ] });
    const all = parts(wire);
    expect(all.filter(part => part.functionCall).map(part => part.functionCall.id)).toEqual(["provided", "other"]);
    expect(all.filter(part => part.functionResponse).map(part => part.functionResponse)).toEqual([
      { id: "other", name: "clock", response: { result: false } },
      { id: "provided", name: "lookup", response: { result: [literal] } },
    ]);
    expect(all.at(-1)).toEqual({ inlineData: { mime_type: "image/png", data: pngA }, thoughtSignature: signed });
  });

  it("keeps typed images separate from arbitrary JSON records supplied by a Chat tool", async () => {
    const ordinary = { id: 7, text: "keep as JSON", inlineData: { data: "example", mimeType: "image/png" } };
    const wire = await dispatch(F.OPENAI, "antigravity", { messages: [
      { role: "assistant", tool_calls: [{ id: "read", type: "function", function: { name: "read", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "read", content: [ordinary, { type: "image_url", image_url: { url: `data:image/png;base64,${pngA}` } }] },
    ] });
    const all = parts(wire);
    expect(all.find(part => part.functionResponse).functionResponse.response).toEqual({ result: [ordinary] });
    expect(all.filter(part => part.inlineData).map(part => part.inlineData.data)).toEqual([pngA]);
  });

  it.each([model, "claude-sonnet-4-6"])("rejects non-object historical Chat arguments before dispatch to %s", async target => {
    await invalid(F.OPENAI, "antigravity", { messages: [
      { role: "assistant", tool_calls: [{ id: "read", type: "function", function: { name: "read", arguments: "[]" } }] },
      { role: "tool", tool_call_id: "read", content: "result" },
    ] }, target);
  });

  it("keeps each legacy Struct image attached to its tool before conversion to Messages", async () => {
    const wire = await dispatch(F.GEMINI, "anthropic", { contents: [prompt, calls,
      result("second", pngB, "capture"), result("first", pngA, "capture")] }, "claude-sonnet-4-6");
    const blocks = wire.messages.flatMap(message => message.content);
    const uses = blocks.filter(block => block.type === "tool_use");
    const replies = blocks.filter(block => block.type === "tool_result");
    expect(replies.map(reply => reply.tool_use_id)).toEqual(uses.map(use => use.id).reverse());
    expect(replies.map(reply => reply.content.find(block => block.type === "image").source.data)).toEqual([pngB, pngA]);
    expect(replies.map(reply => JSON.parse(reply.content.find(block => block.type === "text").text))).toEqual([{ output: "", ok: true }, { output: "", ok: true }]);
  });

  it.each([model, "claude-sonnet-4-6"])("pairs reversed Messages results, their media and their original calls on %s", async target => {
    const wire = await dispatch(F.CLAUDE, "antigravity", { messages: [
      { role: "user", content: "Capture" },
      { role: "assistant", content: ["__proto__", "other"].map((id, page) => ({ type: "tool_use", name: "take", id, input: { page } })) },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "other", content: [{ type: "text", text: "second" }, image(pngB)] }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "__proto__", content: [{ type: "text", text: "first" }, image(pngA)] }] },
    ] }, target);
    const all = parts(wire);
    const ids = all.filter(part => part.functionCall).map(part => part.functionCall.id);
    expect(ids).toEqual(["__proto__", "other"]);
    expect(all.filter(part => part.functionResponse).map(part => part.functionResponse)).toEqual([
      { id: ids[0], name: "take", response: { result: "first" } }, { id: ids[1], name: "take", response: { result: "second" } },
    ]);
    expect(all.filter(part => part.inlineData).map(part => part.inlineData.data)).toEqual([pngA, pngB]);
  });

  it("keeps the result sequence last on older Vertex too without disturbing typed media or signed call order", async () => {
    const wire = await dispatch(F.OPENAI, "vertex", { messages: [
      { role: "user", content: "Capture" },
      { role: "assistant", tool_calls: ["a", "b"].map((id, page) => ({ id, type: "function", function: { name: "take", arguments: JSON.stringify({ page }) },
        ...(page === 0 ? { extra_content: { google: { thought_signature: signed } } } : {}) })) },
      { role: "tool", tool_call_id: "b", content: "second" },
      { role: "tool", tool_call_id: "a", content: [{ type: "text", text: "first" }, image(pngA)] },
      { role: "user", content: "Explain" },
    ] }, "gemini-3.8-flash");
    expect(wire.contents[1].parts[0].thoughtSignature).toBe(signed);
    expect(wire.contents.at(-1).parts).toEqual([
      { inlineData: { mime_type: "image/png", data: pngA } }, { text: "Explain" },
      { functionResponse: { name: "take", response: { result: "first" } } },
      { functionResponse: { name: "take", response: { result: "second" } } },
    ]);
  });

  it.each([
    [result(undefined, pngB, "capture")], [result("first", pngA, "capture"), result("first", pngB, "capture")],
    [result("unrelated", pngA, "capture")],
  ])("refuses ambiguous or conflicting identities rather than sending a guessed reply: %#", async (...replies) => {
    await invalid(F.GEMINI, "antigravity", { contents: [prompt, calls, ...replies] });
  });
});
