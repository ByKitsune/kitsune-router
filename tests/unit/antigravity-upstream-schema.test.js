import { describe, expect, it, vi } from "vitest";
import { cleanJSONSchemaForAntigravity } from "../../open-sse/translator/formats/gemini.js";
import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";
import { openaiToAntigravityRequest } from "../../open-sse/translator/request/openai-to-gemini.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

// Only I/O is replaced. Core, translator registration, the executor and all
// schema passes stay real; unexpected provider dispatch fails instead of dialing.
const io = vi.hoisted(() => ({ fetch: vi.fn(async () => { throw new Error("Unexpected provider dispatch"); }) }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {},
  saveRequestDetail: async () => {}, saveRequestUsage: async () => {},
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
}));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));

// The sanitizer intentionally mutates its private working schema; production
// callers clone parameters first. Assert nonmutation at that public boundary.
const clean = schema => cleanJSONSchemaForAntigravity(structuredClone(schema));
const credentials = { projectId: "schema-test-project", connectionId: "schema-test-connection" };
const model = "gemini-2.5-pro";

function nativeRequest(parameters) {
  return {
    request: {
      contents: [{ role: "user", parts: [{ text: "Use the tool." }] }],
      tools: [{ functionDeclarations: [{ name: "schema_probe", parameters }] }],
    },
  };
}

function nativeParameters(body, requestedModel = model) {
  const outbound = new AntigravityExecutor().transformRequest(requestedModel, body, false, credentials);
  // Inspect the JSON wire representation, not only the intermediate JS object.
  return JSON.parse(JSON.stringify(outbound)).request.tools[0].functionDeclarations[0].parameters;
}

describe("selected Antigravity upstream tool-schema fixes", () => {
  // Adapted from 9Router 8db1f4ae, retaining Kitsune's schema-map handling.
  it("enforces Gemini type predicates without corrupting reserved property names", () => {
    const schema = {
      type: "object",
      properties: {
        items: { type: ["null", "boolean", "object", "array", "number", "string"], items: {} },
        properties: {
          type: "object",
          properties: {
            items: { type: "string", items: { type: "number" } },
            required: { type: "boolean", properties: { unwanted: { type: "string" } }, required: ["unwanted"] },
          },
          required: ["items", "required"],
        },
        rows: { type: "array", items: { type: "integer" }, properties: { unwanted: { type: "string" } }, required: ["unwanted"] },
      },
      required: ["items", "properties", "rows"],
    };
    const expected = {
      type: "object",
      properties: {
        items: { type: "string", nullable: true },
        properties: {
          type: "object",
          properties: { items: { type: "string" }, required: { type: "boolean" } },
          required: ["items", "required"],
        },
        rows: { type: "array", items: { type: "integer" } },
      },
      required: ["items", "properties", "rows"],
    };
    expect(clean(schema)).toEqual(expected);
    const body = nativeRequest(schema);
    const original = structuredClone(body);
    expect(nativeParameters(body)).toEqual(expected);
    expect(body).toEqual(original);
  });

  it.each(["anyOf", "oneOf"])("retains every legacy object branch and common requirement in %s", keyword => {
    const schema = {
      [keyword]: [
        { type: "object", properties: { action: { type: "string", const: "read" }, path: { type: "string" } }, required: ["action", "path"] },
        { type: "object", properties: { action: { type: "string", const: "write" }, text: { type: "string" } }, required: ["action", "text"] },
      ],
    };
    const expected = { type: "object", properties: {
      action: { type: "string", enum: ["read", "write"] }, path: { type: "string" }, text: { type: "string" },
    }, required: ["action"] };
    expect(clean(schema)).toEqual(expected);
    expect(nativeParameters(nativeRequest(schema))).toEqual(expected);
    expect(clean({ ...schema, type: "object", properties: { action: { type: "string" }, tenant: { type: "string" } }, required: ["tenant"] }))
      .toEqual({ ...expected, properties: { ...expected.properties, action: { type: "string" }, tenant: { type: "string" } }, required: ["tenant", "action"] });
  });

  it("rejects conflicts that have no compatible legacy object projection", () => {
    const schema = { oneOf: [
      { type: "object", properties: { data: { type: "string" } } },
      { type: "object", properties: { data: { type: "object", properties: { nested: { type: "string" } } } } },
    ] };
    expect(() => clean(schema)).toThrow(/incompatible property schemas/);
    expect(() => nativeParameters(nativeRequest(schema))).toThrow(/incompatible property schemas/);
  });

  it("prefers a structural union branch when its schema supplies real structure", () => {
    const schema = {
      type: "object",
      properties: {
        record: { type: ["boolean", "object", "string"], properties: { x: { type: "string" } } },
        list: { type: ["boolean", "array", "string"], items: { type: "number" } },
      },
    };
    expect(clean(schema)).toEqual({
      type: "object",
      properties: {
        record: { type: "object", properties: { x: { type: "string" } } },
        list: { type: "array", items: { type: "number" } },
      },
    });
  });

  it.each(["translated Chat", "native passthrough"])("sends a valid predicate-safe schema through Core for %s", async route => {
    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
    const schema = {
      type: "object",
      properties: { items: { type: ["boolean", "string"], items: { type: "string" } } },
      required: ["items"],
    };
    const native = route === "native passthrough";
    const body = native ? { ...nativeRequest(schema), userAgent: "antigravity", stream: false } : {
      messages: [{ role: "user", content: "Use the tool." }], stream: false,
      tools: [{ type: "function", function: { name: "schema_probe", parameters: schema } }],
    };
    const original = structuredClone(body);
    io.fetch.mockReset();
    io.fetch.mockImplementation(async () => Response.json({ response: {
      candidates: [{ content: { role: "model", parts: [{ text: "Offline schema fixture" }] }, finishReason: "STOP" }],
    } }));
    try {
      const result = await handleChatCore({
        body, modelInfo: { provider: "antigravity", model }, credentials: { ...credentials },
        sourceFormatOverride: native ? FORMATS.ANTIGRAVITY : FORMATS.OPENAI,
        clientRawRequest: { endpoint: "/v1/chat/completions", body, headers: native ? { "user-agent": "antigravity/schema-fixture" } : {} },
        connectionId: credentials.connectionId, log: { debug() {}, info() {}, warn() {} },
      });
      expect(result.success).toBe(true);
      expect(io.fetch).toHaveBeenCalledTimes(1);
      const wire = JSON.parse(io.fetch.mock.calls[0][1].body);
      expect(wire.request.tools[0].functionDeclarations[0].parameters).toEqual({
        type: "object", properties: { items: { type: "string" } }, required: ["items"],
      });
      expect(body).toEqual(original);
    } finally {
      io.fetch.mockReset();
    }
  });

  it("omits unsupported blank enum values on the final legacy wire (#4973, CLIProxyAPI #8571)", () => {
    const schema = {
      type: "object",
      properties: {
        calendarId: { type: "string", enum: ["", " \t", "primary", " secondary "] },
        emptyEnum: { type: "string", enum: [] },
        emptyConst: { type: "string", const: "" },
        nullConst: { type: "string", const: null },
        noValues: { type: "string", enum: ["", "\n", null, undefined] },
      },
    };
    const expected = {
      type: "object",
      properties: {
        calendarId: { type: "string", enum: ["primary", " secondary "] },
        emptyEnum: { type: "string" },
        emptyConst: { type: "string" },
        nullConst: { type: "string" },
        noValues: { type: "string" },
      },
    };
    expect(clean(schema)).toEqual(expected);
    const body = nativeRequest(schema);
    const original = structuredClone(body);
    expect(nativeParameters(body)).toEqual(expected);
    expect(body).toEqual(original);
  });

  it("normalizes homogeneous draft-4/7 tuple items to one native Schema (#4798)", () => {
    const schema = {
      type: "object",
      properties: {
        coordinates: {
          type: "array",
          items: [
            { type: "number", minimum: 0 },
            { minimum: 0, type: "number" },
          ],
        },
        matrix: {
          type: "array",
          items: {
            type: "array",
            items: [{ type: "string" }, { type: "string" }],
          },
        },
      },
    };
    const expected = {
      type: "object",
      properties: {
        coordinates: { type: "array", items: { type: "number", minimum: 0 } },
        matrix: { type: "array", items: { type: "array", items: { type: "string" } } },
      },
    };
    expect(clean(schema)).toEqual(expected);
    const body = nativeRequest(schema);
    const original = structuredClone(body);
    expect(nativeParameters(body)).toEqual(expected);
    expect(body).toEqual(original);
  });

  it.each([
    [{ type: "string" }, { type: "number" }],
    [{ type: "string", enum: ["read"] }, { type: "string", enum: ["write"] }],
    [{ type: "string", minLength: 1 }, { type: "string", minLength: 2 }],
    [{ const: 0 }, { const: "0" }],
    [{ type: "null" }, { type: "string" }],
    [{ $ref: "#/$defs/First" }, { $ref: "#/$defs/Second" }],
  ])("rejects heterogeneous tuple items locally without dropping a variant: %j / %j", (first, second) => {
    const schema = { type: "object", properties: { pair: { type: "array", items: [first, second] } } };
    const diagnostic = expect.objectContaining({
      code: "unsupported_parameter", param: "tools",
    });
    expect(() => clean(schema)).toThrowError(diagnostic);
    const body = nativeRequest(schema);
    const original = structuredClone(body);
    expect(() => nativeParameters(body)).toThrowError(diagnostic);
    expect(body).toEqual(original);
  });

  it("rejects heterogeneous prefixItems instead of falling through selectBest", () => {
    const schema = { type: "array", prefixItems: [{ type: "string" }, { type: "number" }] };
    const diagnostic = expect.objectContaining({
      code: "unsupported_parameter", param: "tools",
    });
    expect(() => clean(schema)).toThrowError(diagnostic);
    expect(() => nativeParameters(nativeRequest(schema))).toThrowError(diagnostic);
  });

  describe.each([
    { draft: "draft-7", tuple: { items: [{ type: "string" }], additionalItems: { type: "number" } } },
    { draft: "2020-12", tuple: { prefixItems: [{ type: "string" }], items: { type: "number" } } },
    { draft: "2020-12 empty-array-tail", tuple: { prefixItems: [{ type: "string" }], items: [] } },
    { draft: "2020-12 homogeneous-array-tail", tuple: { prefixItems: [{ type: "string" }], items: [{ type: "string" }] } },
  ])("incompatible explicit $draft tuple tails", ({ tuple }) => {
    const schema = { type: "object", properties: { values: { type: "array", ...tuple } } };
    const diagnostic = expect.objectContaining({
      code: "unsupported_parameter", type: "invalid_request_error", status: 400, param: "tools",
    });

    it("sanitizer rejects positional tail differences before lossy normalization", () => {
      expect(() => clean(schema)).toThrowError(diagnostic);
    });

    it("native wire rejects positional tail differences without mutating the source", () => {
      const body = nativeRequest(schema);
      const original = structuredClone(body);
      expect(() => nativeParameters(body)).toThrowError(diagnostic);
      expect(body).toEqual(original);
    });

    it("executor rejects positional tail differences before credentials or dispatch", async () => {
      const executor = new AntigravityExecutor();
      const headers = vi.spyOn(executor, "buildHeaders").mockImplementation(() => {
        throw new Error("Unexpected dispatch");
      });
      const body = nativeRequest(schema);
      const original = structuredClone(body);
      io.fetch.mockClear();
      await expect(executor.execute({ model, body, stream: false, credentials })).rejects.toMatchObject({
        code: "unsupported_parameter", type: "invalid_request_error", status: 400, param: "tools",
      });
      expect(headers).not.toHaveBeenCalled();
      expect(io.fetch).not.toHaveBeenCalled();
      expect(body).toEqual(original);
    });

    it.each(["translated Chat", "native passthrough"])("Core rejects %s positional tail differences with local HTTP 400", async route => {
      const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
      const native = route === "native passthrough";
      const body = native ? { ...nativeRequest(schema), userAgent: "antigravity", stream: false } : {
        messages: [{ role: "user", content: "Use the tool." }], stream: false,
        tools: [{ type: "function", function: { name: "schema_probe", parameters: schema } }],
      };
      const original = structuredClone(body);
      const debug = vi.fn();
      // Guard the I/O boundary even during RED. Core and executor stay real.
      const headers = vi.spyOn(AntigravityExecutor.prototype, "buildHeaders").mockImplementation(() => {
        throw new Error("Unexpected dispatch");
      });
      io.fetch.mockClear();
      try {
        const result = await handleChatCore({
          body, modelInfo: { provider: "antigravity", model }, credentials: { ...credentials },
          sourceFormatOverride: native ? FORMATS.ANTIGRAVITY : FORMATS.OPENAI,
          clientRawRequest: { endpoint: "/v1/chat/completions", body, headers: native ? { "user-agent": "antigravity/schema-fixture" } : {} },
          connectionId: credentials.connectionId, log: { debug, info() {}, warn() {} },
        });
        expect(debug.mock.calls.some(([tag]) => tag === "PASSTHROUGH")).toBe(native);
        expect(result.success).toBe(false);
        expect(result.response.status).toBe(400);
        expect((await result.response.json()).error).toMatchObject({
          type: "invalid_request_error", code: "unsupported_parameter", param: "tools",
        });
        expect(headers).not.toHaveBeenCalled();
        expect(io.fetch).not.toHaveBeenCalled();
        expect(body).toEqual(original);
      } finally {
        headers.mockRestore();
      }
    });
  });

  it.each([
    { draft: "draft-7", keyword: "items", tailKeyword: "additionalItems" },
    { draft: "2020-12", keyword: "prefixItems", tailKeyword: "items" },
  ])("retains matching $draft tuple tails and unrelated schema fields on the wire", ({ keyword, tailKeyword }) => {
    const item = { type: "number", minimum: 0, description: "Nonnegative coordinate" };
    const reordered = { description: "Nonnegative coordinate", minimum: 0, type: "number" };
    const schema = {
      type: "object", description: "Preserve the surrounding schema",
      properties: {
        values: { type: "array", description: "Coordinates", [keyword]: [item, reordered], [tailKeyword]: reordered },
        count: { type: "integer", minimum: 0, maximum: 9 },
      },
      required: ["values", "count"],
    };
    const expected = {
      type: "object", description: "Preserve the surrounding schema",
      properties: {
        values: { type: "array", description: "Coordinates", items: item },
        count: { type: "integer", minimum: 0, maximum: 9 },
      },
      required: ["values", "count"],
    };
    expect(clean(schema)).toEqual(expected);
    const body = nativeRequest(schema);
    const original = structuredClone(body);
    expect(nativeParameters(body)).toEqual(expected);
    expect(body).toEqual(original);
    const source = {
      messages: [{ role: "user", content: "Use the tool." }],
      tools: [{ type: "function", function: { name: "schema_probe", parameters: schema } }],
    };
    const originalSource = structuredClone(source);
    const translated = openaiToAntigravityRequest(model, source, false, credentials);
    expect(nativeParameters(translated)).toEqual(expected);
    expect(source).toEqual(originalSource);
  });

  it.each([
    { draft: "draft-7 omitted-tail", tuple: { items: ["string", "string"] } },
    { draft: "draft-7 matching-tail", tuple: { items: ["string", { type: "string" }], additionalItems: "string" } },
    { draft: "2020-12 omitted-tail", tuple: { prefixItems: ["string", "string"] } },
    { draft: "2020-12 matching-tail", tuple: { prefixItems: ["string", { type: "string" }], items: "string" } },
  ])("applies existing string-schema shorthand expansion to homogeneous $draft tuple members", ({ tuple }) => {
    const schema = { type: "array", ...tuple };
    const expected = { type: "array", items: { type: "string" } };
    expect(clean(schema)).toEqual(expected);
    const body = nativeRequest(schema);
    const original = structuredClone(body);
    expect(nativeParameters(body)).toEqual(expected);
    expect(body).toEqual(original);
  });

  it("preserves an ordinary items schema when prefixItems has no positions", () => {
    const schema = { type: "array", prefixItems: [], items: { type: "number", minimum: 0 } };
    const expected = { type: "array", items: { type: "number", minimum: 0 } };
    expect(clean(schema)).toEqual(expected);
    const body = nativeRequest(schema);
    const original = structuredClone(body);
    expect(nativeParameters(body)).toEqual(expected);
    expect(body).toEqual(original);
  });

  describe.each([
    { draft: "draft-7", keyword: "items", tailKeyword: "additionalItems" },
    { draft: "2020-12", keyword: "prefixItems", tailKeyword: "items" },
  ])("tuple compatibility controls for $draft", ({ keyword, tailKeyword }) => {
    it.each([true, false, {}, null, 7, [], "number"].map(tail => [tail]))(
      "rejects an explicit tail that cannot share the string prefix schema: %j", tail => {
        const schema = { type: "array", [keyword]: [{ type: "string" }], [tailKeyword]: tail };
        const diagnostic = expect.objectContaining({
          code: "unsupported_parameter", type: "invalid_request_error", status: 400, param: "tools",
        });
        expect(() => clean(schema)).toThrowError(diagnostic);
        const body = nativeRequest(schema);
        const original = structuredClone(body);
        expect(() => nativeParameters(body)).toThrowError(diagnostic);
        expect(body).toEqual(original);
      },
    );

    it.each([
      [{ type: "string", enum: ["read"] }, { type: "string", enum: ["write"] }],
      [{ type: "string", minLength: 1 }, { type: "string", minLength: 2 }],
      [{ const: 0 }, { const: "0" }],
      [{ type: "object", properties: { flag: true } }, { type: "object", properties: { flag: false } }],
    ])("compares the explicit tail before lossy conversions: %j / %j", (prefix, tail) => {
      const schema = { type: "array", [keyword]: [prefix], [tailKeyword]: tail };
      const diagnostic = expect.objectContaining({ code: "unsupported_parameter", param: "tools" });
      expect(() => clean(schema)).toThrowError(diagnostic);
      expect(() => nativeParameters(nativeRequest(schema))).toThrowError(diagnostic);
    });

    it.each([null, true, false, 0, 42, []].map(member => [member]))("rejects malformed tuple members with the typed diagnostic: %j", member => {
      const schema = { type: "array", [keyword]: [member, member] };
      const diagnostic = expect.objectContaining({
        code: "unsupported_parameter", type: "invalid_request_error", status: 400, param: "tools",
      });
      expect(() => clean(schema)).toThrowError(diagnostic);
      expect(() => nativeParameters(nativeRequest(schema))).toThrowError(diagnostic);
    });

    it("does not require a fabricated argument for empty tuple elements", () => {
      const schema = { type: "array", [keyword]: [{}, {}], [tailKeyword]: {} };
      const expected = { type: "array", items: {
        type: "object", properties: { reason: { type: "string" } },
      } };
      expect(clean(schema)).toEqual(expected);
      const body = nativeRequest(schema);
      const original = structuredClone(body);
      expect(nativeParameters(body)).toEqual(expected);
      expect(body).toEqual(original);
    });
  });

  it.each(["read", null, false, 7, { read: true }])("keeps existing non-array enum cleanup without changing explicit types: %j", invalidEnum => {
    const schema = { type: "object", properties: {
      inferred: { enum: invalidEnum }, explicit: { type: "integer", enum: invalidEnum },
    } };
    const expected = { type: "object", properties: { inferred: { type: "string" }, explicit: { type: "integer" } } };
    expect(clean(schema)).toEqual(expected);
    const body = nativeRequest(schema);
    const original = structuredClone(body);
    expect(nativeParameters(body)).toEqual(expected);
    expect(body).toEqual(original);
  });

  it("uses the existing bare-array fallback for empty tuple items", () => {
    const schema = { type: "object", properties: { values: { type: "array", items: [] } } };
    const expected = { type: "object", properties: { values: { type: "array", items: { type: "string" } } } };
    expect(clean(schema)).toEqual(expected);
    expect(nativeParameters(nativeRequest(schema))).toEqual(expected);
  });

  it.each(["enum", "const", "type", "properties", "items", "additionalItems", "required", "$defs", "definitions", "anyOf", "oneOf", "allOf", "prefixItems", "title", "default", "x-custom"])(
    "preserves a property named %s while sanitizing its enum", name => {
      const schema = {
        type: "object",
        properties: { [name]: { type: "string", enum: ["", null, 0, false, " ", "value"] } },
        required: [name, "missing"],
      };
      const expected = {
        type: "object",
        properties: { [name]: { type: "string", enum: ["0", "false", "value"] } },
        required: [name],
      };
      expect(clean(schema)).toEqual(expected);
      const body = nativeRequest(schema);
      const original = structuredClone(body);
      expect(nativeParameters(body)).toEqual(expected);
      expect(body).toEqual(original);
    },
  );

  it("filters unknown MCP fields only at schema positions and keeps typed non-string enums off the legacy wire (#5915, #6225)", () => {
    const schema = {
      type: "object", vendorMetadata: { type: "string" }, propertyOrdering: ["required", "missing", "required", "newField"],
      properties: {
        required: { type: "integer", enum: [12], vendorMetadata: 2, pattern: "^a" },
        newField: { type: "array", items: { type: "number", enum: [1, 2], minimum: 0, maximum: 5, note: "ignored" } },
        vendorMetadata: { type: "boolean", enum: [false], description: "keep me" },
        properties: { type: "object", properties: { propertyOrdering: { type: "STRING", pattern: "^okay$", maximum: 3 } },
          propertyOrdering: ["missing", "propertyOrdering"] },
        items: { type: "string", required: ["required"], unrecognized: "ignore" },
      },
      required: ["required", "missing", "vendorMetadata", "properties"],
    };
    const expected = {
      type: "object", propertyOrdering: ["required", "newField"],
      properties: {
        required: { type: "integer", minimum: 12, maximum: 12 },
        newField: { type: "array", items: { type: "number", minimum: 0, maximum: 5 } },
        vendorMetadata: { type: "boolean", description: "keep me" },
        properties: { type: "object", properties: { propertyOrdering: { type: "string", pattern: "^okay$" } },
          propertyOrdering: ["propertyOrdering"] },
        items: { type: "string" },
      },
      required: ["required", "vendorMetadata", "properties"],
    };
    const original = structuredClone(schema);
    expect(clean(schema)).toEqual(expected);
    expect(clean(expected)).toEqual(expected);
    expect(nativeParameters(nativeRequest(schema))).toEqual(expected);
    const body = {
      messages: [{ role: "user", content: "Inspect fields" }],
      tools: [{ type: "function", function: { name: "inspect", parameters: schema } }],
    };
    const wire = translateRequest(FORMATS.OPENAI, FORMATS.GEMINI, model, body, false, null, "gemini");
    expect(wire.tools[0].functionDeclarations[0].parametersJsonSchema).toEqual(original);
    expect(schema).toEqual(original);
  });

  describe("Google function JSON Schema → Antigravity (#6225)", () => {
    const schema = {
      type: "object",
      properties: {
        count: { type: "integer", default: "12", minimum: 0, maximum: 40 },
        default: { type: "string", enum: ["12", "other"] },
        parametersJsonSchema: { type: "array", items: { type: "integer", enum: ["12"] } },
        parameters_json_schema: { type: "integer", enum: [12, 9], minimum: 1, maximum: 10 },
      },
      required: ["count", "default", "parametersJsonSchema", "parameters_json_schema"],
      examples: [{ items: [1, 2], parameters_json_schema: { default: "12" } }],
    };
    const projected = {
      type: "object",
      properties: {
        count: { type: "integer", minimum: 0, maximum: 40 },
        default: { type: "string", enum: ["12", "other"] },
        parametersJsonSchema: { type: "array", items: { type: "integer", minimum: 12, maximum: 12 } },
        parameters_json_schema: { type: "integer", minimum: 9, maximum: 9 },
      },
      required: ["count", "default", "parametersJsonSchema", "parameters_json_schema"],
    };
    const prompt = { role: "user", parts: [{ text: "Update steps." }] };

    it("serializes one projected carrier per tool and leaves literal call and result data alone", async () => {
      const literal = { parametersJsonSchema: { type: "integer", default: "12" }, function_declarations: ["data"] };
      const output = { type: "object", properties: { done: { type: "boolean", default: false } }, additionalProperties: false };
      const body = { request: {
        systemInstruction: { parts: [Object.freeze({ text: "Keep the answer short." })] },
        contents: [
          prompt,
          { role: "model", parts: [{ functionCall: { name: "update_steps", args: literal } }] },
          { role: "user", parts: [{ functionResponse: { name: "update_steps", response: literal } }] },
        ],
        tools: [
          { functionDeclarations: [{ name: "update_steps", description: "Set count", parametersJsonSchema: schema, responseJsonSchema: output }] },
          { functionDeclarations: null, function_declarations: [
            { name: "update/other", parametersJsonSchema: null, parameters_json_schema: schema, parameters: {} },
            { name: "legacy", parameters_json_schema: null, parameters: { type: "OBJECT", properties: { id: { type: "INTEGER", default: "12" } } } },
            { name: "no_args" },
          ] },
        ],
        generationConfig: { maxOutputTokens: 90000 },
      } };
      const before = structuredClone(body);
      let wire;
      await new AntigravityExecutor().execute({
        model: "gpt-oss-120b-medium", stream: true, body, credentials,
        transport: { async fetch(_url, init) { wire = JSON.parse(init.body); return new Response(null); } },
      });
      expect(wire.request.tools).toEqual([
        { functionDeclarations: [{ name: "update_steps", description: "Set count", parameters: projected, responseJsonSchema: output }] },
        { functionDeclarations: [{ name: "update_other", parameters: projected }] },
        { functionDeclarations: [{ name: "legacy", parameters: { type: "object", properties: { id: { type: "integer" } } } }] },
        { functionDeclarations: [{ name: "no_args", parameters: { type: "object", properties: {} } }] },
      ]);
      expect(wire.request.contents).toEqual(before.request.contents);
      expect(wire.request.generationConfig.maxOutputTokens).toBe(65536);
      expect(body).toEqual(before);
    });

    it.each([
      [FORMATS.ANTIGRAVITY, true, true, "functionDeclarations", "parametersJsonSchema", model],
      [FORMATS.GEMINI, true, false, "function_declarations", "parameters_json_schema", model],
      [FORMATS.GEMINI, false, false, "functionDeclarations", "parameters_json_schema", model],
      [FORMATS.GEMINI_CLI, false, true, "function_declarations", "parametersJsonSchema", "claude-sonnet-4-6"],
    ])("keeps %s parameters on the final Core wire (native=%s, wrapped=%s)", async (source, native, wrapped, list, key, target) => {
      const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
      const request = {
        contents: [wrapped ? prompt : { parts: prompt.parts }], generationConfig: { maxOutputTokens: 73 },
        tools: [{ [list]: [{ name: "update_steps", description: "Set count", [key]: schema, parameters: { minItems: "invalid" } }] }],
      };
      const body = { ...(wrapped ? { request } : request), ...(native && { userAgent: "antigravity" }), stream: false };
      const before = structuredClone(body);
      const debug = vi.fn();
      io.fetch.mockClear();
      io.fetch.mockResolvedValueOnce(Response.json({ response: {
        candidates: [{ content: { role: "model", parts: [{ text: "Updated." }] }, finishReason: "STOP" }],
      } }));
      try {
        const result = await handleChatCore({
          body, modelInfo: { provider: "antigravity", model: target }, credentials: { ...credentials },
          sourceFormatOverride: source, connectionId: credentials.connectionId, log: { debug, info() {}, warn() {} },
        });
        expect(result.success).toBe(true);
        await result.response.text();
        expect(debug.mock.calls.some(([tag]) => tag === "PASSTHROUGH")).toBe(native);
        expect(io.fetch).toHaveBeenCalledOnce();
        const wire = JSON.parse(io.fetch.mock.calls[0][1].body);
        expect(wire).not.toHaveProperty("tools");
        expect(wire).not.toHaveProperty("contents");
        expect(wire.request.contents).toEqual([prompt]);
        expect(wire.request.tools).toEqual([{ functionDeclarations: [
          { name: "update_steps", description: "Set count", parameters: projected },
        ] }]);
        expect(wire.request.generationConfig.maxOutputTokens).toBe(73);
        expect(body).toEqual(before);
      } finally {
        io.fetch.mockReset();
      }
    });

    it.each([
      { functionDeclarations: [{ name: "bad", parametersJsonSchema: false, parameters: {} }] },
      { function_declarations: [{ name: "bad", parameters_json_schema: [] }] },
      { functionDeclarations: [{ name: "bad", parametersJsonSchema: schema, parameters_json_schema: {} }] },
      { functionDeclarations: [], function_declarations: [{ name: "ambiguous", parameters_json_schema: schema }] },
      { function_declarations: [{ name: "tuple", parameters: {}, parameters_json_schema: {
        type: "object", properties: { pair: { type: "array", items: ["integer", "string"] } },
      } }] },
    ])("rejects unrepresentable or ambiguous declarations before dispatch: %j", async tool => {
      const request = { contents: [prompt], tools: [tool] };
      const before = structuredClone(request);
      const diagnostic = { code: "unsupported_parameter", status: 400, param: "tools" };
      io.fetch.mockClear();
      await expect(new AntigravityExecutor().execute({ model, body: { request }, credentials, stream: false }))
        .rejects.toMatchObject(diagnostic);
      expect(() => translateRequest(FORMATS.GEMINI, FORMATS.ANTIGRAVITY, model, request, false))
        .toThrow(expect.objectContaining(diagnostic));
      expect(io.fetch).not.toHaveBeenCalled();
      expect(request).toEqual(before);
    });

    it("does not project native tool schemas on the public Gemini route", () => {
      const request = { contents: [prompt], tools: [
        { functionDeclarations: [{ name: "update_steps", parametersJsonSchema: schema }] },
        { function_declarations: [{ name: "other", parameters_json_schema: schema }] },
      ] };
      const before = structuredClone(request);
      const wire = translateRequest(FORMATS.GEMINI, FORMATS.GEMINI, model, request, false, null, "gemini");
      expect(wire.tools).toEqual(before.tools);
      expect(request).toEqual(before);
    });
  });

  it("retains explicit zero/false types and cleans nested anyOf/allOf schemas", () => {
    const schema = {
      type: "object",
      $defs: { Choice: { type: "string", enum: ["", "choice"] } },
      properties: {
        zero: { type: "integer", const: 0 },
        disabled: { type: "boolean", const: false },
        reference: { $ref: "#/$defs/Choice" },
        composed: {
          anyOf: [
            { type: "null" },
            {
              type: "object",
              allOf: [
                { properties: { const: { const: "" } }, required: ["const"] },
                { properties: { items: { type: "array", items: { enum: ["", "keep"] } } } },
              ],
            },
          ],
        },
      },
    };
    const original = structuredClone(schema);
    const out = clean(schema);
    expect(out.properties.zero).toEqual({ type: "integer", minimum: 0, maximum: 0 });
    expect(out.properties.disabled).toEqual({ type: "boolean" });
    expect(out.properties.composed).toEqual({
      type: "object", nullable: true,
      properties: { const: { type: "string" }, items: { type: "array", items: { type: "string", enum: ["keep"] } } },
      required: ["const"],
    });
    // The closed Schema wire keeps the referenced choices, not the $defs map.
    expect(out).not.toHaveProperty("$defs");
    expect(out.properties.reference).toEqual({ type: "string", enum: ["choice"] });
    expect(schema).toEqual(original);
    const body = nativeRequest(schema);
    const source = structuredClone(body);
    expect(nativeParameters(body)).toEqual(out);
    expect(body).toEqual(source);
  });

  it("keeps metadata-only array items optional but refuses missing item definitions", () => {
    for (const item of [{}, { title: "Legacy item", default: [] }]) {
      const schema = { type: "array", items: { type: "array", items: item } };
      const out = clean(schema);
      expect(out.items.items).toEqual({ type: "object", properties: { reason: { type: "string" } } });
      expect(nativeParameters(nativeRequest(schema))).toEqual(out);
    }
    const schema = { type: "array", items: { type: "array", items: { $ref: "#/$defs/Legacy" } } };
    expect(() => nativeParameters(nativeRequest(schema))).toThrow(expect.objectContaining({
      code: "unsupported_parameter", status: 400, param: "tools",
    }));
  });

  it.each(["gemini-2.5-pro", "claude-sonnet-4-6"])(
    "preserves source input through the real Chat translator and final %s envelope", requestedModel => {
      const source = {
        messages: [{ role: "user", content: "Use the tool." }],
        tools: [{
          type: "function",
          function: {
            name: "schema_probe",
            parameters: {
              type: "object",
              properties: {
                enum: { type: "string", enum: ["", "ready"] },
                const: { const: false },
                coordinates: { type: "array", items: [{ type: "number" }, { type: "number" }] },
              },
            },
          },
        }],
      };
      const original = structuredClone(source);
      const translated = openaiToAntigravityRequest(requestedModel, source, false, credentials);
      const beforeExecutor = structuredClone(translated);
      const wire = nativeParameters(translated, requestedModel);
      expect(wire.properties).toEqual({
        enum: { type: "string", enum: ["ready"] },
        const: { type: "boolean" },
        coordinates: { type: "array", items: { type: "number" } },
      });
      expect(source).toEqual(original);
      expect(translated).toEqual(beforeExecutor);
    },
  );

  it.each([
    ["translated Chat", { pair: { type: "array", items: [{ type: "string" }, { type: "number" }] } }],
    ["native passthrough", { pair: { type: "array", items: [{ type: "string" }, { type: "number" }] } }],
    ["translated Chat", { child: { $ref: "#" } }],
    ["native passthrough", { child: { $ref: "https://example.invalid/untrusted" } }],
  ])("Core returns scoped HTTP 400 before dispatch for %s schema %j", async (route, properties) => {
    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
    const schema = { type: "object", properties };
    const native = route === "native passthrough";
    const body = native ? { ...nativeRequest(schema), userAgent: "antigravity", stream: false } : {
      messages: [{ role: "user", content: "Use the tool." }], stream: false,
      tools: [{ type: "function", function: { name: "schema_probe", parameters: schema } }],
    };
    const original = structuredClone(body);
    const debug = vi.fn();
    io.fetch.mockClear();
    const result = await handleChatCore({
      body, modelInfo: { provider: "antigravity", model }, credentials: { ...credentials },
      sourceFormatOverride: native ? FORMATS.ANTIGRAVITY : FORMATS.OPENAI,
      clientRawRequest: { endpoint: "/v1/chat/completions", body, headers: native ? { "user-agent": "antigravity/schema-fixture" } : {} },
      connectionId: credentials.connectionId, log: { debug, info() {}, warn() {} },
    });
    expect(debug.mock.calls.some(([tag]) => tag === "PASSTHROUGH")).toBe(native);
    expect(result.success).toBe(false);
    expect(result.response.status).toBe(400);
    const { error } = await result.response.json();
    expect(error).toMatchObject({
      type: "invalid_request_error", code: "unsupported_parameter", param: "tools",
    });
    expect(error.message).not.toContain("example.invalid");
    expect(io.fetch).not.toHaveBeenCalled();
    expect(body).toEqual(original);
  });

  describe("schema-only tuple traversal", () => {
    const base = { type: "object", properties: { items: { type: "array", items: { type: "integer" } } } };
    const literal = { items: [1, 2], prefixItems: [1, 2] };
    const cases = [
      { name: "default", schema: { ...base, default: { items: [1, 2] } }, expected: base },
      { name: "examples", schema: { ...base, examples: [{ prefixItems: [1, 2] }] }, expected: base },
      { name: "example", schema: { ...base, example: literal }, expected: base },
      { name: "object enum", schema: { ...base, enum: [literal] }, expected: base },
      { name: "object const", schema: { ...base, const: literal }, expected: base },
      { name: "vendor extension", schema: { ...base, "x-custom": { nested: [literal] } }, expected: base },
      { name: "property dependencies", schema: { ...base, dependencies: { items: ["items", "prefixItems"] } }, expected: base },
    ];

    function mockResponse() {
      io.fetch.mockReset();
      io.fetch.mockImplementation(async () => Response.json({ response: {
        candidates: [{ content: { role: "model", parts: [{ text: "Offline schema fixture" }] }, finishReason: "STOP" }],
      } }));
    }

    describe.each(cases)("$name literal data", ({ schema, expected }) => {
      it("sanitizer and native wire keep the existing compatibility output without tuple rejection", () => {
        expect(clean(schema)).toEqual(expected);
        const body = nativeRequest(schema);
        const original = structuredClone(body);
        expect(nativeParameters(body)).toEqual(expected);
        expect(body).toEqual(original);
      });

      it("real executor accepts literal data and serializes the expected schema without source mutation", async () => {
        const body = nativeRequest(schema);
        const original = structuredClone(body);
        mockResponse();
        try {
          const result = await new AntigravityExecutor().execute({ model, body, stream: false, credentials });
          expect(result.response.status).toBe(200);
          expect(io.fetch).toHaveBeenCalledTimes(1);
          const wire = JSON.parse(io.fetch.mock.calls[0][1].body);
          expect(wire.request.tools[0].functionDeclarations[0].parameters).toEqual(expected);
          expect(body).toEqual(original);
        } finally {
          io.fetch.mockReset();
        }
      });

      it.each(["translated Chat", "native passthrough"])("Core accepts %s literal data with the expected outbound schema", async route => {
        const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
        const native = route === "native passthrough";
        const body = native ? { ...nativeRequest(schema), userAgent: "antigravity", stream: false } : {
          messages: [{ role: "user", content: "Use the tool." }], stream: false,
          tools: [{ type: "function", function: { name: "schema_probe", parameters: schema } }],
        };
        const original = structuredClone(body);
        const debug = vi.fn();
        mockResponse();
        try {
          const result = await handleChatCore({
            body, modelInfo: { provider: "antigravity", model }, credentials: { ...credentials },
            sourceFormatOverride: native ? FORMATS.ANTIGRAVITY : FORMATS.OPENAI,
            clientRawRequest: { endpoint: "/v1/chat/completions", body, headers: native ? { "user-agent": "antigravity/schema-fixture" } : {} },
            connectionId: credentials.connectionId, log: { debug, info() {}, warn() {} },
          });
          expect(debug.mock.calls.some(([tag]) => tag === "PASSTHROUGH")).toBe(native);
          expect(result.response.status).toBe(200);
          expect(result.success).toBe(true);
          await result.response.json();
          expect(io.fetch).toHaveBeenCalledTimes(1);
          const wire = JSON.parse(io.fetch.mock.calls[0][1].body);
          expect(wire.request.tools[0].functionDeclarations[0].parameters).toEqual(expected);
          expect(body).toEqual(original);
        } finally {
          io.fetch.mockReset();
        }
      });
    });

    it.each([
      ...["properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependencies"].map(key =>
        [key, tuple => ({ [key]: { items: tuple } })]),
      ...["anyOf", "oneOf", "allOf"].map(key =>
        [key, tuple => ({ [key]: [{ type: "object" }, { properties: { prefixItems: tuple } }] })]),
      ...["items", "additionalItems", "contains", "if", "then", "else", "not", "propertyNames", "unevaluatedItems", "contentSchema", "additionalProperties", "unevaluatedProperties"].map(key =>
        [key, tuple => ({ [key]: { properties: { prefixItems: tuple } } })]),
    ])("still rejects heterogeneous real schemas under %s before lossy passes", (_name, wrap) => {
      for (const keyword of ["items", "prefixItems"]) {
        const schema = { ...base, ...wrap({ type: "array", [keyword]: [{ type: "string" }, { type: "number" }] }) };
        const diagnostic = expect.objectContaining({
          code: "unsupported_parameter", type: "invalid_request_error", status: 400, param: "tools",
        });
        expect(() => clean(schema)).toThrowError(diagnostic);
        const body = nativeRequest(schema);
        const original = structuredClone(body);
        expect(() => nativeParameters(body)).toThrowError(diagnostic);
        expect(body).toEqual(original);
      }
    });
  });

  it("rejects unsupported tuples before credentials or network dispatch", async () => {
    const executor = new AntigravityExecutor();
    // A fail-fast dispatch guard keeps the RED-capable test offline even if
    // tuple rejection regresses; the real sanitizer/execute path still runs.
    const headers = vi.spyOn(executor, "buildHeaders").mockImplementation(() => {
      throw new Error("Unexpected dispatch");
    });
    const body = nativeRequest({ type: "array", items: [{ type: "string" }, { type: "number" }] });
    const original = structuredClone(body);
    await expect(executor.execute({ model, body, stream: false, credentials })).rejects.toMatchObject({
      code: "unsupported_parameter", type: "invalid_request_error", status: 400, param: "tools",
    });
    expect(headers).not.toHaveBeenCalled();
    expect(body).toEqual(original);
  });
});
