import { describe, expect, it, vi } from "vitest";
import { normalizeToolSchemasForProvider } from "../../open-sse/utils/toolSchemaCompatibility.js";

const tools = [{
  type: "function",
  function: {
    name: "find_files",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", pattern: "^[a-z]+$" },
        nested: {
          type: "object",
          properties: { value: { type: "string", pattern: "[" } },
        },
      },
      required: ["pattern"],
    },
  },
}];

describe("normalizeToolSchemasForProvider", () => {
  it("removes malformed regex constraints for OpenRouter while preserving valid schemas", () => {
    const normalized = normalizeToolSchemasForProvider("openrouter", tools);
    const parameters = normalized[0].function.parameters;

    expect(parameters.required).toEqual(["pattern"]);
    expect(parameters.properties.pattern).toEqual({ type: "string", pattern: "^[a-z]+$" });
    expect(parameters.properties.nested.properties.value).toEqual({ type: "string" });
    expect(tools[0].function.parameters.properties.pattern.pattern).toBe("^[a-z]+$");
  });

  it("normalizes invalid patterns in array and composition schemas without mutating input", () => {
    const schemaTools = [{
      type: "function",
      function: {
        name: "search",
        parameters: {
          type: "object",
          properties: {
            filters: {
              type: "array",
              items: { type: "string", pattern: "[" },
            },
            alternatives: {
              anyOf: [
                { type: "string", pattern: "^ok$" },
                { type: "string", pattern: "(" },
              ],
            },
          },
        },
      },
    }];

    const normalized = normalizeToolSchemasForProvider("openrouter", schemaTools);
    const properties = normalized[0].function.parameters.properties;

    expect(properties.filters.items).toEqual({ type: "string" });
    expect(properties.alternatives.anyOf).toEqual([
      { type: "string", pattern: "^ok$" },
      { type: "string" },
    ]);
    expect(schemaTools[0].function.parameters.properties.filters.items.pattern).toBe("[");
    expect(schemaTools[0].function.parameters.properties.alternatives.anyOf[1].pattern).toBe("(");
  });

  it("retains a schema property named pattern while removing its invalid constraint", () => {
    const normalized = normalizeToolSchemasForProvider("openrouter", [{
      type: "function",
      function: {
        name: "find",
        parameters: {
          type: "object",
          properties: { pattern: { type: "string", pattern: "[" } },
        },
      },
    }]);

    expect(normalized[0].function.parameters.properties.pattern).toEqual({ type: "string" });
  });

  it("distinguishes nested schema maps and tuples from literal data and unrelated tools", () => {
    const literal = { pattern: "[", properties: { pattern: { pattern: "(" } } };
    const bad = { type: "string", pattern: "[" };
    const parameters = {
      type: "object", properties: { ["__proto__"]: bad, pattern: { default: literal }, required: { enum: [literal] } },
      $defs: { properties: bad }, definitions: { required: bad }, patternProperties: { properties: bad },
      dependencies: { pattern: ["name"], properties: bad }, dependentSchemas: { pattern: bad },
      prefixItems: [{ if: bad, then: { items: [bad] } }], additionalProperties: bad,
      examples: [literal], const: literal, "x-vendor": literal,
    };
    const original = structuredClone(parameters);
    const tools = [
      { type: "web_search" }, { type: "function", function: { name: "no_args" } },
      { type: "function", function: { name: "inspect", parameters } },
    ];
    const result = normalizeToolSchemasForProvider("openrouter", tools);
    const out = result[2].function.parameters;
    const valid = { type: "string" };
    expect(out).toEqual({
      ...original,
      properties: { ["__proto__"]: valid, pattern: { default: literal }, required: { enum: [literal] } },
      $defs: { properties: valid }, definitions: { required: valid }, patternProperties: { properties: valid },
      dependencies: { pattern: ["name"], properties: valid }, dependentSchemas: { pattern: valid },
      prefixItems: [{ if: valid, then: { items: [valid] } }], additionalProperties: valid,
    });
    expect(Object.hasOwn(out.properties, "__proto__")).toBe(true);
    expect(result[0]).toBe(tools[0]);
    expect(result[1]).toBe(tools[1]);
    expect(parameters).toEqual(original);
  });

  it("preserves a valid deeply nested schema without recursively rewriting or copying data", () => {
    const literal = { pattern: "(" };
    let schema = { type: "string", pattern: "^[a-z]+$", examples: [literal] };
    for (let i = 0; i < 4000; i++) schema = { type: "array", items: schema };
    const tools = [{ type: "function", function: { name: "nested", parameters: schema } }];
    const debug = vi.fn();
    expect(normalizeToolSchemasForProvider("openrouter", tools, { debug })).toBe(tools);
    expect(debug).not.toHaveBeenCalled();
  });

  it("does not relax an explicit strict contract or drop valid lookaround and Unicode patterns", () => {
    const properties = {
      output: { type: "string", pattern: "^(?!-$).+" },
      text: { type: "string", pattern: String.raw`^\p{L}+$` },
    };
    const explicit = { type: "function", function: { ...tools[0].function, strict: true } };
    const compatible = { type: "function", function: { name: "lookup", parameters: { type: "object", properties } } };
    const out = normalizeToolSchemasForProvider("openrouter", [explicit, compatible]);
    expect(out[0].function.parameters.properties.nested.properties.value.pattern).toBe("[");
    expect(out[1].function.parameters.properties).toEqual(properties);
  });

  it("does not modify schemas for other providers", () => {
    expect(normalizeToolSchemasForProvider("groq", tools)).toBe(tools);
  });

  it("handles a schema property literally named 'properties' without swallowing its own pattern", () => {
    // Regression case: a naive depth-tracking implementation can mistake a
    // property named "properties" for an actual JSON Schema properties map,
    // and skip validating a genuine `pattern` constraint one level below it.
    const normalized = normalizeToolSchemasForProvider("openrouter", [{
      type: "function",
      function: {
        name: "edit_css",
        parameters: {
          type: "object",
          properties: {
            properties: { type: "string", pattern: "[" },
            selector: { type: "string", pattern: "^[.#]?[a-z-]+$" },
          },
        },
      },
    }]);

    const props = normalized[0].function.parameters.properties;
    expect(props.properties).toEqual({ type: "string" });
    expect(props.selector).toEqual({ type: "string", pattern: "^[.#]?[a-z-]+$" });
  });

  it("logs a redacted count when patterns are removed, without leaking schema content", () => {
    const debug = vi.fn();
    normalizeToolSchemasForProvider("openrouter", [{
      type: "function",
      function: { name: "find", parameters: { type: "object", properties: { p: { type: "string", pattern: "[" } } } },
    }], { debug });

    expect(debug).toHaveBeenCalledTimes(1);
    const [tag, message] = debug.mock.calls[0];
    expect(tag).toBe("TOOLSCHEMA");
    expect(message).toContain("stripped 1 invalid pattern constraint");
    expect(message).not.toContain("[");
  });

  it("does not log when no patterns needed removal", () => {
    const debug = vi.fn();
    const validTools = [{
      type: "function",
      function: { name: "find", parameters: { type: "object", properties: { p: { type: "string", pattern: "^ok$" } } } },
    }];
    normalizeToolSchemasForProvider("openrouter", validTools, { debug });
    expect(debug).not.toHaveBeenCalled();
  });
});
