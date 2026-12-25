import { describe, expect, it } from "vitest";
import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";

const model = "gemini-2.5-pro";
const credentials = { projectId: "projection-fixture" };
const invalid = expect.objectContaining({
  status: 400, type: "invalid_request_error", code: "unsupported_parameter", param: "tools",
});

function chat(schema, target) {
  const body = { messages: [{ role: "user", content: "Inspect" }], tools: [
    { type: "function", function: { name: "inspect", parameters: schema } },
  ] };
  return translateRequest(F.OPENAI, target, model, body, false, credentials, target);
}

function legacy(schema, native = false) {
  const body = native ? { request: {
    contents: [{ role: "user", parts: [{ text: "Inspect" }] }],
    tools: [{ functionDeclarations: [{ name: "inspect", parameters: schema }] }],
  } } : chat(schema, F.ANTIGRAVITY);
  const serialized = JSON.stringify(new AntigravityExecutor().transformRequest(model, body, false, credentials));
  return JSON.parse(serialized).request.tools[0].functionDeclarations[0].parameters;
}

describe("Cloud Code tool schema projection", () => {
  it("expands a root pointer and encoded/escaped names without reordering or cross-contaminating shared definitions", () => {
    const schema = {
      $ref: "#/%24defs/Input%20%5Bv1%5D", required: ["extra", "z"],
      properties: { extra: { type: "string" }, z: { maximum: 9 } },
      $defs: {
        "Input [v1]": { type: "OBJECT", required: ["z", "items"], properties: {
          z: { $ref: "#/definitions/a~1b~0c", minimum: 1, description: "<A & B>" },
          items: { type: "ARRAY", items: { $ref: "#/definitions/a~1b~0c", maximum: 6 } },
          allOf: { $ref: "#/definitions/%CE%B2" },
          ["__proto__"]: { $ref: "#/$defs/constructor" },
        } },
        constructor: { type: "string", const: "own" },
      },
      definitions: {
        "a/b~c": { type: "integer", minimum: 2, maximum: 20 },
        "\u03b2": { type: "string", enum: ["", "snow"] },
        unused: { $ref: "#" },
      },
    };
    const before = structuredClone(schema);
    for (const native of [true, false]) {
      const out = legacy(schema, native);
      expect(Object.keys(out.properties)).toEqual(["z", "items", "allOf", "__proto__", "extra"]);
      expect(out).toEqual({ type: "object", required: ["z", "items", "extra"], properties: {
        z: { type: "integer", minimum: 2, maximum: 9, description: "<A & B>" },
        items: { type: "array", items: { type: "integer", minimum: 2, maximum: 6 } },
        allOf: { type: "string", enum: ["snow"] }, ["__proto__"]: { type: "string", enum: ["own"] },
        extra: { type: "string" },
      } });
    }
    expect(schema).toEqual(before);
  });

  it("resolves native defs, array-index pointers and boolean true as an identity, not a string constraint", () => {
    const schema = {
      type: "OBJECT", required: ["type", "required", "ref"],
      defs: { Cell: { type: 5, min_items: "1", items: { type: 3 } } },
      $defs: { Any: true, Choices: { anyOf: [{ type: "number" }, { const: "selected" }] } },
      properties: {
        type: { ref: "#/defs/Cell", maxItems: 4 }, required: { $ref: "#/$defs/Any", type: "boolean" },
        ref: { $ref: "#/$defs/Choices/anyOf/1" },
      },
    };
    expect(legacy(schema, true)).toEqual({ type: "object", required: ["type", "required", "ref"], properties: {
      type: { type: "array", minItems: 1, maxItems: 4, items: { type: "integer" } },
      required: { type: "boolean" }, ref: { type: "string", enum: ["selected"] },
    } });
  });

  it("keeps the tighter reference sibling, selects intersecting types and ignores impossible alternatives", () => {
    const schema = {
      $defs: {
        ShortName: { type: "string", minLength: 3, maxLength: 12, pattern: "^[a-z]+$" },
        Scalar: { type: ["STRING", "INTEGER"] }, Never: false,
      },
      properties: {
        id: { $ref: "#/$defs/ShortName", minLength: 1, maxLength: 8 },
        size: { $ref: "#/$defs/Scalar", allOf: [{ type: "number", minimum: 3 }] },
        owner: { anyOf: [{ $ref: "#/$defs/Never" }, { const: "self" }] },
        role: { anyOf: [{ type: ["string", "null"] }, { const: "editor" }] },
        data: { type: ["string", "array"], items: { $ref: "#/$defs/ShortName" } },
      },
    };
    expect(legacy(schema).properties).toEqual({
      id: { type: "string", minLength: 3, maxLength: 8, pattern: "^[a-z]+$" },
      size: { type: "integer", minimum: 3 }, owner: { type: "string", enum: ["self"] },
      role: { type: "string", nullable: true }, data: { type: "array", items: schema.$defs.ShortName },
    });
  });

  it("intersects nested allOf and nullable siblings without losing child fields, requirements or ordering", () => {
    const schema = {
      type: "object", properties: { params: { type: "object", required: ["id"], properties: {
        id: { minLength: 3, pattern: "^[a-z]+$", anyOf: [{ type: "string", minLength: 1, maxLength: 8 }, { type: ["NULL"] }] },
        count: { minimum: 2, maximum: 14 },
      } } },
      required: null, allOf: [{ required: [], allOf: [{ properties: {
        params: { properties: { count: { type: "integer", minimum: 0, maximum: 10 }, mode: { enum: ["slow", "fast"] } },
          required: ["mode", "id", 7, null] },
        optional: { type: "object", properties: null, required: null },
      } }] }, { properties: { params: { properties: { mode: { const: "fast" } } } } }],
    };
    const expected = { type: "object", properties: {
      params: { type: "object", required: ["id", "mode"], properties: {
        id: { type: "string", minLength: 3, maxLength: 8, pattern: "^[a-z]+$", nullable: true },
        count: { type: "integer", minimum: 2, maximum: 10 }, mode: { type: "string", enum: ["fast"] },
      } }, optional: { type: "object", properties: { reason: { type: "string" } } },
    } };
    expect(legacy(schema)).toEqual(expected);
    expect(chat(schema, F.GEMINI_CLI).request.tools[0].functionDeclarations[0].parameters).toEqual(expected);
  });

  it.each(["oneOf", "anyOf"])("keeps every discriminator after nested %s and reference projection", key => {
    const schema = { type: "object", required: ["tenant"], properties: { tenant: { type: "string" }, mode: { type: "string" } },
      $defs: { Read: { allOf: [{ properties: {
        action: { anyOf: [{ const: "read" }, { const: "inspect" }] }, path: { type: "string" },
        mode: { const: "a" }, language: { const: "id" }, context: { type: ["string", "null"] },
      }, required: ["action", "path"] }] } },
      [key]: [{ $ref: "#/$defs/Read" }, { type: "OBJECT", properties: {
        action: { type: "string", enum: ["read", "write"] }, text: { type: "string" },
        mode: { const: "b" }, language: { type: "string" }, context: { type: "string" },
      }, required: ["action", "text"] }],
    };
    expect(legacy(schema)).toEqual({ type: "object", required: ["tenant", "action"], properties: {
      action: { type: "string", enum: ["read", "inspect", "write"] }, tenant: { type: "string" },
      path: { type: "string" }, text: { type: "string" }, mode: { type: "string" }, language: { type: "string" },
      context: { type: "string", nullable: true },
    } });
  });

  it("infers primitive choices and keeps caller names separate from schema slots", () => {
    const schema = { type: "object", required: ["type", "required", "const", "enum"], properties: {
      type: ["STRING", "NULL"], required: { type: "array", items: { type: "string" } },
      enum: { enum: [4, 3, 3, 2] }, const: { const: 0 }, ratio: { const: 0.25 }, enabled: { enum: [false, true] },
      choice: { const: "chosen", enum: ["chosen", "unused"] },
      count: { type: ["null", "string", "number"], const: 2 },
    } };
    expect(legacy(schema, true)).toEqual({ type: "object", required: schema.required, properties: {
      type: { type: "string", nullable: true }, required: { type: "array", items: { type: "string" } },
      enum: { type: "integer", minimum: 2, maximum: 4 }, const: { type: "integer", minimum: 0, maximum: 0 },
      ratio: { type: "number", minimum: 0.25, maximum: 0.25 }, enabled: { type: "boolean" },
      choice: { type: "string", enum: ["chosen"] },
      count: { type: "number", minimum: 2, maximum: 2 },
    } });
  });

  it.each([
    { $ref: "#" },
    { $defs: { A: { $ref: "#/$defs/B" }, B: { $ref: "#/$defs/A" } }, $ref: "#/$defs/A" },
    { $defs: { Invalid: false }, $ref: "#/$defs/Invalid" },
    { $defs: {}, $ref: "#/$defs/constructor" },
    { $ref: "#/properties/%ZZ" }, { $ref: "#/properties/a~3b" },
    { $ref: "#/default", default: { type: "object" } },
    { $ref: "https://example.invalid/external" },
    { type: "string", allOf: [{ type: "integer" }] },
    { $defs: { positive: { minimum: 1 } }, $ref: "#/$defs/positive", type: "integer", maximum: 0 },
    { type: "string", pattern: "a", allOf: [{ pattern: "b" }] },
    { type: "string", enum: ["one"], allOf: [{ const: "two" }] },
    { type: "integer", enum: [12], minimum: 1, maximum: 10 },
    { type: "number", maximum: 4, allOf: [{ const: 5 }] },
    { anyOf: [{ type: "NULL" }, { type: ["null"] }] },
  ])("refuses an unrepresentable schema without modifying its source: %j", schema => {
    const before = structuredClone(schema);
    expect(() => legacy(schema)).toThrow(invalid);
    expect(() => legacy(schema, true)).toThrow(invalid);
    expect(schema).toEqual(before);
  });

  it("bounds depth, repeated payload size and expanding acyclic references", () => {
    let deep = { type: "string" };
    for (let i = 0; i < 80; i++) deep = { type: "array", items: deep };
    const $defs = { 0: { type: "string" } };
    for (let i = 1; i <= 16; i++) {
      const ref = { $ref: `#/$defs/${i - 1}` };
      $defs[i] = { type: "object", properties: { a: ref, b: ref } };
    }
    const large = { $defs: { entry: { type: "string", description: "x".repeat(65536) } },
      properties: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [i, { $ref: "#/$defs/entry" }])) };
    for (const schema of [deep, large, { $defs, $ref: "#/$defs/16" }]) {
      expect(() => legacy(schema, true)).toThrow(/large or deeply nested/);
    }
  });

  it.each([F.GEMINI, F.VERTEX])("does not apply legacy ref or enum rules to public %s JSON Schema", target => {
    const literal = { $ref: "#", properties: { type: ["user", "data"] }, items: [1, false], pattern: "[" };
    const schema = { type: "object", properties: { child: { $ref: "#" }, value: { const: false },
      options: { enum: [null, "", literal] } }, default: literal, examples: [literal], additionalProperties: false };
    const before = structuredClone(schema);
    const result = chat(schema, target);
    const wire = JSON.parse(JSON.stringify(result.request || result));
    expect(wire.tools[0].functionDeclarations[0].parametersJsonSchema).toEqual(before);
    expect(schema).toEqual(before);
  });
});
