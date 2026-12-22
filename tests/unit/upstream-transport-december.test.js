import { afterEach, describe, expect, it, vi } from "vitest";

import { CodexExecutor } from "../../open-sse/executors/codex.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { applyThinking } from "../../open-sse/translator/concerns/thinkingUnified.js";
import { stripCodexUnsupportedPatterns } from "../../open-sse/utils/codexToolSchema.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
afterEach(() => vi.clearAllMocks());

async function dispatch(executor, body) {
  proxyAwareFetch.mockResolvedValueOnce(Response.json({ id: "fixture" }));
  await executor.execute({
    model: body.model, body, stream: true,
    credentials: { accessToken: "fixture", apiKey: "fixture" },
  });
  expect(proxyAwareFetch).toHaveBeenCalledOnce();
  return JSON.parse(proxyAwareFetch.mock.calls[0][1].body);
}

describe("Codex schema lowering (#6040)", () => {
  it.each(["^(?!bad)", "foo(?=bar)", "(?<=pre)name", "(?<!pre)name", "^(?!(?:x|y)$)", "\\\\(?=suffix)"])(
    "omits unsupported lookaround %s", pattern => {
      const input = { type: "string", pattern, minLength: 2 };
      expect(stripCodexUnsupportedPatterns(input)).toEqual({ type: "string", minLength: 2 });
      expect(input.pattern).toBe(pattern);
    },
  );

  it.each(["^\\(?!", "\\(?<=name)", "[(?=x)]", "[a\\](?<!b)]", "(?:abc|def)", "(?<name>text)", "^[a-z]+$"])(
    "does not strip compatible or escaped pattern %s", pattern => {
      const input = { type: "string", pattern };
      expect(stripCodexUnsupportedPatterns(input)).toBe(input);
    },
  );

  it("distinguishes schema maps from literals and keyword-like field names", () => {
    const literal = { pattern: "(?=data)", uniqueItems: true };
    const properties = JSON.parse('{"__proto__":{"type":"boolean"},"pattern":{"type":"string","pattern":"(?=field)"},"uniqueItems":{"type":"string"}}');
    const schema = { $defs: properties, dependentSchemas: properties, properties, definitions: properties,
      patternProperties: properties, default: literal, const: literal, enum: [literal], examples: [literal],
      allOf: [{ anyOf: [{ type: "array", items: { type: "string", pattern: "(?<!bad)" }, uniqueItems: true }] }] };
    const stats = { removed: 0 };
    const result = stripCodexUnsupportedPatterns(schema, stats);
    expect(result.allOf).toEqual([{ anyOf: [{ type: "array", items: { type: "string" } }] }]);
    for (const key of ["$defs", "dependentSchemas", "properties", "definitions", "patternProperties"]) {
      expect(result[key].uniqueItems).toEqual({ type: "string" });
      expect(result[key].pattern).toEqual({ type: "string" });
      expect(Object.hasOwn(result[key], "__proto__")).toBe(true);
    }
    for (const key of ["const", "default", "examples", "enum"]) expect(result[key]).toBe(schema[key]);
    expect(stats.removed).toBe(7);
    expect(schema.properties.pattern.pattern).toBe("(?=field)");
  });

  it.each(["gpt-6.2-sol", "gpt-6.2-astra"])("lowers deferred tools inside native input and top-level declarations on %s", async model => {
    const fn = { type: "function", name: "deploy", strict: false, defer_loading: true,
      parameters: { type: "object", properties: { name: { type: "string", pattern: "^(?!test).*" } } } };
    const group = { type: "namespace", name: "cloud", tools: [fn] };
    const raw = { model, input: [
      { type: "additional_tools", role: "developer", tools: [group] },
      { type: "tool_search_output", call_id: "c", execution: "client", status: "completed", tools: [fn] },
      { type: "function_call_output", call_id: "previous", output: JSON.stringify(fn) },
      { type: "message", role: "user", content: "test" },
    ], tools: [fn], tool_choice: { type: "function", name: "deploy" } };
    const source = structuredClone(raw);
    const wire = await dispatch(new CodexExecutor(), raw);
    expect(wire.input[0].tools[0].name).toBe("cloud");
    for (const tool of [wire.input[0].tools[0].tools[0], wire.input[1].tools[0], wire.tools[0]]) {
      expect(tool).toMatchObject({ name: "deploy", strict: false, defer_loading: true });
      expect(tool.parameters.properties.name).toEqual({ type: "string" });
    }
    expect(wire.tool_choice).toEqual(raw.tool_choice);
    expect(wire.input[2].output).toBe(raw.input[2].output);
    expect(raw).toEqual(source);
  });
});

describe("Usage-bearing and model-scoped transport options", () => {
  it("adds include_usage without replacing unrelated caller options or changing retry input (#6101)", () => {
    const executor = new DefaultExecutor("openai-compatible-chat-fixture");
    const stream_options = Object.freeze({ include_obfuscation: false });
    const request = Object.freeze({ messages: [{ role: "user", content: "probe" }], stream_options });
    const wire = executor.transformRequest("model", request, true, null);
    expect(wire.stream_options).toEqual({ include_obfuscation: false, include_usage: true });
    expect(request.stream_options).toEqual({ include_obfuscation: false });
    const withoutOptions = Object.freeze({ messages: request.messages });
    expect(executor.transformRequest("model", withoutOptions, true, null).stream_options).toEqual({ include_usage: true });
    expect(withoutOptions).not.toHaveProperty("stream_options");
  });

  it.each(["openai", "openai-responses"])("never invents minimal effort for disabled thinking on a fixed model in %s (#6136)", format => {
    const result = applyThinking(format, "gemini-4-hydrogen", { reasoning_effort: "none" }, "openai-compatible-chat-fixture");
    expect(result.reasoning_effort).toBeUndefined();
    expect(result.reasoning?.effort).toBeUndefined();
  });

  const nimModel = "nvidia/nemotron-3.5-lightning-30b-a3b";
  it("opts into nonempty content on the affected NVIDIA wire, preserving other flags", async () => {
    const chat_template_kwargs = { enable_thinking: true };
    const body = { model: nimModel, messages: [{ role: "user", content: "hello" }], chat_template_kwargs };
    const wire = await dispatch(new DefaultExecutor("nvidia"), body);
    expect(wire.chat_template_kwargs).toEqual({ enable_thinking: true, force_nonempty_content: true });
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: true });
  });

  it("leaves other routes, explicit opt-outs and models untouched", () => {
    const model = "nvidia/nemotron-3.5-bolt-e4b";
    const nim = new DefaultExecutor("nvidia");
    const custom = new DefaultExecutor("openai-compatible-chat-fixture");
    expect(nim.transformRequest(model, { model })).not.toHaveProperty("chat_template_kwargs");
    expect(custom.transformRequest(nimModel, { model: nimModel })).not.toHaveProperty("chat_template_kwargs");
    const configured = { model: nimModel, chat_template_kwargs: { force_nonempty_content: false } };
    expect(nim.transformRequest(nimModel, configured).chat_template_kwargs.force_nonempty_content).toBe(false);
  });
});
