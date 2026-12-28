import { describe, expect, it } from "vitest";
import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";
import { GeminiCLIExecutor } from "../../open-sse/executors/gemini-cli.js";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
import { convertToolResultToGemini } from "../../open-sse/translator/formats/gemini.js";
import { translateRequest, translateResponse } from "../../open-sse/translator/index.js";

const model = "gemini-2.5-flash";
const credentials = () => ({ projectId: "offline-schema-project", accessToken: "offline" });
const prompt = { role: "user", parts: [{ text: "Inspect" }] };
const request = extra => ({ contents: [prompt], ...extra });
const tools = (...declarations) => [{ functionDeclarations: declarations }];
const translate = (body, to = F.GEMINI, from = F.GEMINI) =>
  translateRequest(from, to, model, body, false, credentials(), to);
const invalid = { code: "unsupported_parameter", status: 400, type: "invalid_request_error" };
const wire = async (executor, body, selected = model) => {
  const before = structuredClone(body);
  let raw;
  await executor.execute({ model: selected, credentials: credentials(), stream: false, body,
    transport: { async fetch(_url, init) { raw = init.body; return new Response(null); } } });
  expect(body).toEqual(before);
  return { raw, body: JSON.parse(raw) };
};

const literal = { type: "ARRAY", minItems: "not a count", items: { type: 6 }, ref: "#/defs/Literal", embed: true,
  values: [0, false, null, ""], function_call: { name: "Read/File" } };

describe("Google schema carriers and literal boundaries", () => {
  it.each([
    ["functionDeclarations", "parametersJsonSchema", "responseJsonSchema"],
    ["function_declarations", "parameters_json_schema", "response_json_schema"],
  ])("repairs proto types only at JSON Schema slots under %s", (list, key, output) => {
    const schema = { type: "OBJECT", $defs: { Message: { type: 5, minItems: "2", items: { type: [1, "NULL"] } } },
      properties: { Message: { $ref: "#/$defs/Message" }, message: { type: "BOOLEAN", const: false },
        type: { type: "STRING", enum: ["STRING", "type"] }, properties: { type: 3, default: 0 },
        ["__proto__"]: { anyOf: [{ type: "2" }, { type: 7 }] }, data: true, no: false },
      required: ["Message", "message", "properties", "type"], default: literal, example: literal,
      examples: [literal], "x-example": literal, additionalProperties: false };
    const body = request({ tools: [{ [list]: [{ name: "Read", [key]: schema, [output]: { type: "OBJECT", default: literal } }] }],
      generation_config: { response_json_schema: schema, response_mime_type: "application/json" } });
    const before = structuredClone(body);
    const out = JSON.parse(JSON.stringify(translate(body)));
    const expected = { ...schema, type: "object", $defs: { Message: { type: "array", minItems: 2, items: { type: ["string", "null"] } } },
      properties: { Message: { $ref: "#/$defs/Message" }, message: { type: "boolean", const: false },
        type: { type: "string", enum: ["STRING", "type"] }, properties: { type: "integer", default: 0 },
        ["__proto__"]: { anyOf: [{ type: "number" }, { type: "null" }] }, data: true, no: false } };
    expect(out.tools).toEqual([{ [list]: [{ name: "Read", [key]: expected, [output]: { type: "object", default: literal } }] }]);
    expect(out.generationConfig.responseJsonSchema).toEqual(expected);
    expect(body).toEqual(before);
  });

  it("leaves valid native Schema bounds and example values alone while removing vendor fields only on protobuf nodes", () => {
    const schema = { type: "OBJECT", properties: {
      embed: { type: "STRING", minLength: "1", embed: true, example: literal },
      rows: { type: "ARRAY", items: { type: "STRING", hidden: true, default: literal } },
      Message: { ref: "#/defs/Row" }, message: "object",
    }, defs: { Row: { type: "STRING", hidden: false } }, required: ["embed", "Message"] };
    const input = request({ tools: tools({ name: "inspect", parameters: schema, response: schema }) });
    const before = structuredClone(input);
    const expected = { type: "OBJECT", properties: {
      embed: { type: "STRING", minLength: "1", example: literal },
      rows: { type: "ARRAY", items: { type: "STRING", default: literal } },
      Message: { ref: "#/defs/Row" }, message: { type: "object" },
    }, defs: { Row: { type: "STRING" } }, required: ["embed", "Message"] };
    expect(translate(input).tools).toEqual(tools({ name: "inspect", parameters: expected, response: expected }));
    expect(input).toEqual(before);
  });

  it("retains JSON-only constraints rather than stripping them on the public Schema carrier", () => {
    const parameters = { type: "OBJECT", properties: { Mode: { type: "INTEGER", enum: [0, 2] },
      choice: { oneOf: [{ const: "x" }, { const: false }] } }, examples: [literal] };
    const out = translate(request({ tools: [{ function_declarations: [{ name: "Select", parameters }] }] }));
    expect(out.tools).toEqual([{ function_declarations: [{ name: "Select", parameters_json_schema: {
      type: "object", properties: { Mode: { type: "integer", enum: [0, 2] }, choice: parameters.properties.choice }, examples: [literal],
    } }] }]);
  });

  it("translates native defs and local references, including nested nullable typed arrays, on a Responses pivot", () => {
    const schema = { type: 6, defs: { Row: { type: 5, min_items: "1", items: { type: ["INTEGER", 7] } } },
      properties: { ref: { ref: "#/defs/Row" }, defs: { type: 1, default: literal } }, required: ["ref", "defs"] };
    const input = { request: request({ tools: tools({ name: "inspect", parameters: schema }),
      generation_config: { response_mime_type: "application/json", response_schema: schema } }) };
    const out = translateRequest(F.ANTIGRAVITY, F.OPENAI_RESPONSES, "gpt-5.4", input, false, null, "codex");
    const expected = { type: "object", $defs: { Row: { type: "array", minItems: 1, items: { type: ["integer", "null"] } } },
      properties: { ref: { $ref: "#/$defs/Row" }, defs: { type: "string", default: literal } }, required: ["ref", "defs"] };
    expect(out.tools[0].parameters).toEqual(expected);
    expect(out.text.format.schema).toEqual(expected);
  });

  it("preserves the types of primitive results, including mixed text/data arrays and literal JSON-looking strings", () => {
    for (const value of [null, 0, false, "0", "false", "null", [false, 0, null, { type: "text", text: "answer" }]]) {
      expect(convertToolResultToGemini(value)).toEqual({ response: { result: value }, parts: [] });
    }
  });
});

describe.each([
  { provider: F.ANTIGRAVITY, Executor: AntigravityExecutor },
  { provider: F.GEMINI_CLI, Executor: GeminiCLIExecutor },
])("$provider structured generation", ({ provider, Executor }) => {
  it("keeps the schema through the registered Gemini bridge, not just native envelope dispatch", async () => {
    const schema = { type: "OBJECT", properties: { message: { type: 1 }, Message: { anyOf: [{ type: [7] }, { type: "BOOLEAN" }] } },
      required: ["Message", "message"] };
    const input = request({ generation_config: { response_mime_type: "application/json", response_json_schema: schema } });
    const before = structuredClone(input);
    const result = translate(input, provider);
    const { body } = await wire(new Executor(), result);
    expect(body.request.generationConfig).toMatchObject({ responseMimeType: "application/json", responseSchema: {
      type: "object", properties: { message: { type: "string" }, Message: { type: "boolean", nullable: true } }, required: ["Message", "message"],
    } });
    expect(body.request.generationConfig).not.toHaveProperty("responseJsonSchema");
    expect(body.request.systemInstruction).toBeUndefined();
    expect(input).toEqual(before);
  });
  it.each(["oneOf", "anyOf"])("sends one typed responseSchema for a non-strict %s nullable JSON Schema, preserving siblings and limits", async key => {
    const schema = { type: "OBJECT", properties: { Items: { description: "A < B & C", minItems: 2,
      [key]: [{ type: "NULL" }, { type: "ARRAY", items: { type: 3 }, minItems: 1, maxItems: 4 }] },
      items: { type: ["string", "null"] } }, required: ["Items"], propertyOrdering: ["items", "Items"] };
    const source = { request: request({ generation_config: { response_json_schema: schema,
      response_mime_type: "application/json", max_output_tokens: 11 } }) };
    const { body } = await wire(new Executor(), source);
    expect(body.request.generationConfig).toEqual({ responseMimeType: "application/json", maxOutputTokens: 11,
      responseSchema: { type: "object", properties: { Items: { type: "array", nullable: true, description: "A < B & C",
        minItems: 2, maxItems: 4, items: { type: "integer" } }, items: { type: "string", nullable: true } },
        required: ["Items"], propertyOrdering: ["items", "Items"] } });
  });

  it("sends validated native aliases on the final wire and retains a disjoint outer generation control", async () => {
    const source = { generationConfig: { responseMimeType: "application/json" }, request: request({ generation_config: {
      max_output_tokens: 127, response_schema: { type: 6, property_ordering: ["type"], required: ["type"],
        properties: { type: { type: 5, min_items: "1", items: { type: 1 } } } },
    } }) };
    const { body } = await wire(new Executor(), source);
    expect(body).not.toHaveProperty("generationConfig");
    expect(body.request.generationConfig).toEqual({ maxOutputTokens: 127, responseMimeType: "application/json",
      responseSchema: { type: "object", propertyOrdering: ["type"], required: ["type"],
        properties: { type: { type: "array", minItems: 1, items: { type: "string" } } } } });
  });

  it.each([
    { type: "object", strict: true }, { type: "object", additionalProperties: false },
    { type: "object", properties: { Value: { type: 1 } }, required: ["value"] },
    { type: "object", properties: { Value: { type: 1 } }, propertyOrdering: ["value"] },
    { type: "integer", minimum: 1.2, maximum: 1.9 }, { type: "object", $ref: "#/unavailable" },
    { anyOf: [{ type: "string" }, { type: "integer" }] },
    { oneOf: [{ type: "string", nullable: true }, { type: "null" }] },
    { oneOf: [{ type: "integer", maximum: 1 }, { type: "null" }], minimum: 3 },
    { anyOf: [{ type: "string" }, { type: "null" }], pattern: "^keep$" },
    { type: ["string", "null"], enum: ["no"] }, { type: [1, "STRING"] },
  ])("refuses unrepresentable schema %j before HTTP dispatch", async responseJsonSchema => {
    const input = { request: request({ generationConfig: { responseMimeType: "application/json", responseJsonSchema } }) };
    const before = structuredClone(input);
    let dispatched = false;
    await expect(new Executor().execute({ model, body: input, stream: false, credentials: credentials(),
      transport: { async fetch() { dispatched = true; throw new Error("Unexpected dispatch"); } } }))
      .rejects.toMatchObject({ ...invalid, param: "request.generationConfig.responseJsonSchema" });
    expect(dispatched).toBe(false);
    expect(input).toEqual(before);
  });

  it("shares a projection budget across small independent declarations instead of expanding a full budget per tool", () => {
    const schema = { $defs: { item: { type: "string", description: "x".repeat(32768) } },
      properties: Object.fromEntries(Array.from({ length: 18 }, (_, i) => [`field${i}`, { $ref: "#/$defs/item" }])) };
    const declaration = name => ({ name, parametersJsonSchema: schema });
    const executor = new Executor();
    const names = ["a", "b", "c", "d"];
    const body = { request: request({ tools: tools(...names.map(declaration)) }) };
    const chat = { messages: [{ role: "user", content: "Inspect" }], tools: names.map(name => ({
      type: "function", function: { name, parameters: schema },
    })) };
    const models = provider === F.ANTIGRAVITY ? [model, "claude-sonnet-4-6"] : [model];
    for (const selected of models) {
      expect(() => translateRequest(F.OPENAI, provider, selected, chat, false, credentials(), provider))
        .toThrow(expect.objectContaining({ ...invalid, param: "tools" }));
    }
    expect(() => executor.transformRequest(model, body, false, credentials())).toThrow(expect.objectContaining({ ...invalid, param: "tools" }));
    const fresh = { request: request({ tools: tools(declaration("a")) }) };
    const projected = executor.transformRequest(model, fresh, false, credentials()).request.tools[0].functionDeclarations[0];
    expect(projected.parameters.properties.field17).toEqual(schema.$defs.item);
    expect(projected).not.toHaveProperty("parametersJsonSchema");
    expect(schema.properties.field17).toEqual({ $ref: "#/$defs/item" });
  });
});

describe("Google controls and tool identity", () => {
  it.each([model, "claude-sonnet-4-6"])("omits disabled functions on the final %s wire, preserving signed history and independent search", async selected => {
    const signature = Buffer.from("original history").toString("base64");
    const contents = [prompt,
      { role: "model", parts: [{ thoughtSignature: signature, functionCall: { id: "Search1", name: "Search", args: literal } }] },
      { role: "user", parts: [{ functionResponse: { id: "Search1", name: "Search", response: literal } }] }];
    const search = { excludeDomains: ["example.invalid"] };
    const userTools = tools({ name: "Search" });
    const config = { function_calling_config: { mode: " 3 " } };
    for (const list of [undefined, [], userTools, [...userTools, { google_search: search }]]) {
      const { body } = await wire(new AntigravityExecutor(), { request: { contents, tools: list, tool_config: config } }, selected);
      expect(body.request.contents).toEqual(contents);
      expect(body.request.toolConfig).toEqual({ functionCallingConfig: { mode: "NONE" } });
      if (list?.length === 2) expect(body.request.tools).toEqual([{ googleSearch: search }]);
      else expect(body.request).not.toHaveProperty("tools");
    }
    const enabled = await wire(new AntigravityExecutor(), { request: { contents, tools: userTools, tool_config: { function_calling_config: { mode: "AUTO" } } } }, selected);
    expect(enabled.body.request.tools[0].functionDeclarations[0].name).toBe("Search");
    expect(enabled.body.request.toolConfig.functionCallingConfig.mode).toBe("AUTO");
    const input = { contents, tools: userTools, tool_config: config };
    expect(translate(input).tools).toEqual(userTools);
    expect(translate(input, F.VERTEX).tools).toEqual(userTools);
  });

  it.each([
    [F.OPENAI, "none"], [F.OPENAI, { type: "none" }], [F.OPENAI_RESPONSES, "none"], [F.CLAUDE, { type: "none" }],
  ])("withholds disabled function declarations via %s (%j) before Antigravity dispatch", async (from, tool_choice) => {
    const fn = { name: "Read", parameters: { type: "object", properties: { file: { type: "string" } } } };
    const input = { tool_choice, ...(from === F.OPENAI_RESPONSES ? { input: "Answer.", tools: [{ type: "function", ...fn }] } : {
      messages: [{ role: "user", content: "Answer." }], tools: from === F.CLAUDE
        ? [{ name: fn.name, input_schema: fn.parameters }] : [{ type: "function", function: fn }],
    }) };
    const before = structuredClone(input);
    const { body } = await wire(new AntigravityExecutor(), translate(input, F.ANTIGRAVITY, from));
    expect(body.request.toolConfig.functionCallingConfig.mode).toBe("NONE");
    expect(body.request).not.toHaveProperty("tools");
    expect(input).toEqual(before);
  });

  it("keeps case-sensitive names on declarations, signed history and selections after alias collisions", () => {
    const names = ["read", "Read", "Read/File", "Read_File", "3" + "long".repeat(20)];
    const signed = Buffer.from("opaque signed history").toString("base64");
    const source = { tools: [{ function_declarations: names.map(name => ({ name })) }],
      tool_config: { function_calling_config: { mode: " 2 ", allowed_function_names: names.slice(1), stream_function_call_arguments: false } },
      contents: [prompt, { role: "model", parts: names.map((name, i) => ({ ...(i === 0 && { thoughtSignature: signed }),
        functionCall: { name, id: `Call${i}`, args: literal } })) }, { role: "user", parts: names.map((name, i) => ({
        functionResponse: { name, id: `Call${i}`, response: literal } })) }] };
    const before = structuredClone(source);
    const out = translate(source);
    const actual = out.tools[0].function_declarations.map(fn => fn.name);
    expect(actual[0]).toBe("read");
    expect(actual[1]).toBe("Read");
    expect(actual[3]).toBe("Read_File");
    expect(new Set(actual).size).toBe(names.length);
    for (const name of actual) expect(name).toMatch(/^[a-zA-Z_][a-zA-Z0-9_.:-]{0,63}$/);
    expect(out.toolConfig.functionCallingConfig).toEqual({ mode: "ANY", allowedFunctionNames: actual.slice(1), streamFunctionCallArguments: false });
    expect(out.contents[1].parts[0].thoughtSignature).toBe(signed);
    expect(out.contents[1].parts.map(p => p.functionCall)).toEqual(actual.map((name, i) => ({ name, id: `Call${i}`, args: literal })));
    expect(out.contents[2].parts.map(p => p.functionResponse)).toEqual(actual.map((name, i) => ({ name, id: `Call${i}`, response: literal })));
    const reply = { candidates: [{ content: out.contents[1], finishReason: "STOP" }] };
    const restored = translateResponse(F.GEMINI, F.GEMINI, reply, { toolNameMap: out._toolNameMap })[0];
    expect(restored.candidates[0].content).toEqual(source.contents[1]);
    expect(source).toEqual(before);
  });

  it.each([[2, "ANY"], [" 2 ", "ANY"], [" ANY ", "ANY"], [4, "VALIDATED"], ["4", "VALIDATED"], [" validated ", "VALIDATED"]])(
    "retains mode %j and exact names without downgrading structured Claude intent", async (value, mode) => {
      const source = { request: request({ tools: tools({ name: "Read", parameters: { type: "object", properties: { file: { type: "string" } } } }, { name: "read" }),
        tool_config: { function_calling_config: { mode: value, allowed_function_names: ["Read"] } } }) };
      const { body } = await wire(new AntigravityExecutor(), source);
      expect(body.request.toolConfig.functionCallingConfig).toEqual({ mode, allowedFunctionNames: ["Read"] });
      const generation_config = { response_mime_type: "application/json", response_json_schema: { type: "string" } };
      for (const selected of ["claude-sonnet-5-5", "claude-fable-5-1"]) {
        expect(() => new AntigravityExecutor().transformRequest(selected, { ...source, generation_config }, false, credentials()))
          .toThrow(expect.objectContaining({ ...invalid, param: "request.generationConfig.responseSchema" }));
      }
    });

  it("keeps null optional sampling controls absent, with real zero and candidate count intact at the Chat pivot", () => {
    const body = request({ generation_config: { top_k: null, top_p: 0, candidate_count: 2, seed: 0, temperature: null } });
    const out = translate(body, F.OPENAI);
    expect(out).toMatchObject({ top_p: 0, n: 2, seed: 0 });
    expect(out).not.toHaveProperty("top_k");
    expect(out).not.toHaveProperty("temperature");
  });

  it.each([
    { request: request({}), toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["missing"] } } },
    { request: request({ tools: tools({ name: "Read" }) }), tool_config: { function_calling_config: { mode: 2, allowed_function_names: ["read"] } } },
    { request: request({ tools: tools({ name: "dup" }, { name: "dup", parameters: { type: "OBJECT" } }) }) },
    { request: request({ tools: tools({ name: "read", response_json_schema: false }) }) },
    { request: request({ tools: tools({ name: "read", strict: true }) }) },
    { request: request({ tools: tools({ name: "read", description: false }) }) },
    { request: request({ tools: [], toolConfig: { functionCallingConfig: { mode: "VALIDATED" } } }) },
    { request: request({ tools: tools({ name: "read" }) }), tools: tools({ name: "Read" }) },
    { request: request({ tool_config: { function_calling_config: { stream_function_call_arguments: "false" } } }) },
    { request: request({ response_format: { type: "json_object" } }) },
    { request: request({ text: { format: { type: "json_schema", schema: {}, strict: true } } }) },
    { request: request({ output_config: { format: { type: "json_schema", schema: {} } } }) },
    { request: request({ generation_config: { response_schema: { type: "string" }, response_json_schema: { type: "boolean" }, response_mime_type: "application/json" } }) },
    { request: request({ generation_config: { response_schema: { type: "string" } } }), generationConfig: { responseSchema: { type: "object" } } },
    { request: request({ generation_config: { response_json_schema: { type: "string" }, response_mime_type: "text/plain" } }) },
    { request: request({ generationConfig: { candidateCount: 0 } }) },
    { request: request({ generationConfig: { stop_sequences: ["stop", 0] } }) },
    { request: request({ generationConfig: { temperature: false } }) },
  ])("rejects ambiguous or invalid inputs before sending the request: %#", async source => {
    let sent = false;
    await expect(new AntigravityExecutor().execute({ model, stream: false, credentials: credentials(), body: source,
      transport: { async fetch() { sent = true; return new Response(null); } } }))
      .rejects.toMatchObject(invalid);
    expect(sent).toBe(false);
  });

  it("rejects constraints that would otherwise disappear from the simplified image request", () => {
    const body = request({ generationConfig: { responseMimeType: "application/json", responseJsonSchema: { type: "object" } } });
    expect(() => new AntigravityExecutor().transformRequest("gemini-3.1-flash-image", body, false, credentials()))
      .toThrow(expect.objectContaining({ ...invalid, param: "generationConfig.responseMimeType" }));
  });

  it("does not let disjoint envelope controls erase an explicit null token cap", () => {
    const body = { request: request({ generation_config: { max_output_tokens: null } }), generationConfig: { temperature: 0 } };
    expect(() => new AntigravityExecutor().transformRequest(model, body, false, credentials()))
      .toThrow(expect.objectContaining({ code: "invalid_output_budget", param: "max_output_tokens" }));
  });

  it("counts control-character expansion in the structured output budget", () => {
    const body = request({ generationConfig: { responseMimeType: "application/json",
      responseJsonSchema: { type: "string", description: "\u0001".repeat(48 * 1024) } } });
    expect(() => translate(body, F.ANTIGRAVITY)).toThrow(expect.objectContaining({ ...invalid, param: "generationConfig.responseJsonSchema" }));
  });

  it("deduplicates only equal declarations while preserving other groups and their case-sensitive names", () => {
    const body = request({ tools: [...tools({ name: "Read", description: "x" }), ...tools({ description: "x", name: "Read" }),
      ...tools({ name: "read" }), { googleSearch: {} }] });
    expect(translate(body).tools).toEqual([...tools({ name: "Read", description: "x" }), ...tools({ name: "read" }), { googleSearch: {} }]);
  });
});

describe("Antigravity instruction and nested schema projection", () => {
  it("omits empty instruction parts while retaining literal markup, order and whitespace on the serialized wire", async () => {
    const text = '<example a="one & two">3 < 4</example>';
    const source = { system_instruction: { parts: [{}, { text }, { text: "" }, { text: "\n" }, { text: "Next > 0" }] },
      request: request({ systemInstruction: null }) };
    const { body, raw } = await wire(new AntigravityExecutor(), source);
    expect(body).not.toHaveProperty("system_instruction");
    expect(body.request.systemInstruction.parts).toEqual([{ text }, { text: "\n" }, { text: "Next > 0" }]);
    expect(raw).toContain("one & two");
    expect(raw).toContain("3 < 4</example>");
    expect(raw).not.toMatch(/\\u00(?:3c|3e|26)/i);
  });

  it.each([null, {}, { parts: [] }, { role: "user", parts: [{}] }, { parts: [{ text: " " }, { text: null }] }])(
    "omits a truly empty instruction %j rather than manufacturing a role-only content", async system_instruction => {
      const source = request({ system_instruction });
      const { body } = await wire(new AntigravityExecutor(), source);
      expect(body.request).not.toHaveProperty("systemInstruction");
      expect(body.request).not.toHaveProperty("system_instruction");
      expect(body.request.contents).toEqual([prompt]);
    });

  it.each([{ parts: [null, { text: "Keep me" }] }, { parts: [false] }, { parts: [{ text: 0 }] }, { parts: { text: "invalid" } }])(
    "rejects malformed instruction parts before they can be lost at a Chat pivot: %j", systemInstruction => {
      expect(() => translate(request({ systemInstruction }), F.OPENAI)).toThrow(expect.objectContaining({ ...invalid, param: "systemInstruction.parts" }));
    });

  it.each(["anyOf", "oneOf"])("merges nested %s choices into a shared parent without narrowing open fields", async keyword => {
    const parent = { type: "object", properties: { Tenant: { type: "string" }, Mode: { type: "string" } }, required: ["Tenant"] };
    const branch = (action, name) => ({ properties: { Payload: { type: "object", properties: {
      Action: { const: action }, Mode: { const: action }, [name]: { type: "string" },
    }, required: ["Action", name] } } });
    const parameters = { type: "object", properties: { Payload: parent }, [keyword]: [branch("Read", "Path"), branch("read", "Content")] };
    const { body } = await wire(new AntigravityExecutor(), request({ tools: tools({ name: "Inspect", parameters }) }), "claude-sonnet-4-6");
    const out = body.request.tools[0].functionDeclarations[0].parameters;
    expect(out.properties.Payload).toEqual({ type: "object", required: ["Tenant", "Action"], properties: {
      ...parent.properties, Action: { type: "string", enum: ["Read", "read"] }, Path: { type: "string" }, Content: { type: "string" },
    } });
  });

  it("repairs typed nested MCP property maps, not defaults or arbitrary example records", async () => {
    const parameters = { type: "object", properties: {
      data: { parent: { type: "string", required: true }, insert_after: { type: "string" }, insert_before: { type: "string" } },
      opts: { opt_fields: { type: "string" } }, example: { default: { type: "boolean" } },
    } };
    const input = request({ tools: tools({ name: "update", parameters }) });
    const { body } = await wire(new AntigravityExecutor(), input);
    const expected = {
      data: { type: "object", required: ["parent"], properties: { parent: { type: "string" }, insert_after: { type: "string" }, insert_before: { type: "string" } } },
      opts: { type: "object", properties: { opt_fields: { type: "string" } } },
    };
    expect(body.request.tools[0].functionDeclarations[0].parameters.properties).toEqual({ ...expected, example: { type: "string" } });
    expect(translate(input).tools[0].functionDeclarations[0].parameters.properties).toEqual({ ...expected, example: parameters.properties.example });
  });

  it("bounds JSON and protobuf schema traversals without traversing literal data as schemas", () => {
    let deep = { type: "STRING" };
    for (let i = 0; i < 70; i++) deep = { type: "ARRAY", items: deep };
    for (const key of ["parameters", "parametersJsonSchema"]) {
      const source = request({ tools: tools({ name: "Inspect", [key]: deep }) });
      expect(() => translate(source, F.OPENAI)).toThrow(expect.objectContaining({ ...invalid, param: "tools" }));
    }
    const schema = { type: "object", default: deep, examples: [deep] };
    expect(translate(request({ tools: tools({ name: "Inspect", parametersJsonSchema: schema }) })).tools[0].functionDeclarations[0].parametersJsonSchema).toEqual(schema);
  });
});
