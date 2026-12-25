import { describe, expect, it } from "vitest";
import { translateRequest } from "../../open-sse/translator/index.js";
import { normalizeClaudePassthrough } from "../../open-sse/translator/formats/claude.js";
import { openaiToClaudeRequest } from "../../open-sse/translator/request/openai-to-claude.js";

const model = "claude-opus-5-5";
const text = text => ({ type: "text", text });
const use = id => ({ type: "tool_use", id, name: "read", input: {} });
const result = (id, content) => ({ type: "tool_result", tool_use_id: id, content });
const reply = content => ({ role: "user", content });
const assistant = content => ({ role: "assistant", content });
const asClaude = (source, body, provider = "anthropic") => translateRequest(source, "claude", model, body, false, null, provider);
const paths = [
  ["native", body => normalizeClaudePassthrough(structuredClone(body), model, null, "anthropic")],
  ["prepared", body => asClaude("claude", body)],
];
const signed = [{ type: "thinking", thinking: "", signature: "opaque-signature" }, { type: "redacted_thinking", data: "opaque-redaction" }];
const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } };

describe.each(paths)("Claude typed history: %s", (_path, prepare) => {
  it("removes zero-length text and empty turns, preserves significant spacing, effort updates, signed reasoning and mixed results", () => {
    const input = { model, max_tokens: 64, system: [text(""), text("Keep")], messages: [
      assistant([]), reply("Question"), assistant([text("")]), { role: "system", content: [text("")] },
      assistant([...signed, text(""), text("First"), text("  "), text("Second"), use("a"), text("After"), use("b"), text("")]),
      reply([text("Next"), result("b", [text(""), image]), result("a", null), text("")]),
      { role: "system", content: [], output_config: { effort: "low" } },
    ] };
    const original = structuredClone(input);
    const sent = prepare(input);
    expect(sent.system.map(b => b.text)).toEqual(["Keep"]);
    expect(sent.messages.map(m => m.role)).toEqual(["user", "assistant", "user", "system"]);
    expect(sent.messages[1].content.map(({ cache_control, ...block }) => block)).toEqual([
      ...signed, text("First"), text("  "), text("Second"), use("a"), text("After"), use("b"),
    ]);
    expect(sent.messages[2].content).toEqual([result("b", [image]), result("a", ""), text("Next")]);
    expect(sent.messages.at(-1)).toEqual(input.messages.at(-1));
    expect(input).toEqual(original);
  });

  it("drops unsigned-only history left empty by filtering but never skips a malformed active signature behind empty turns", () => {
    const unsigned = { type: "thinking", thinking: "not signed", signature: "" };
    const unrelated = prepare({ model, messages: [assistant([unsigned]), reply("Question")] });
    expect(unrelated.messages.map(m => m.role)).toEqual(["user"]);
    const body = { model, messages: [assistant([unsigned, use("a")]), reply([result("a", "ok")]), assistant([]), reply([text("")])] };
    expect(() => prepare(body)).toThrow(expect.objectContaining({ code: "invalid_thought_signature", param: "messages.0.content.0.signature" }));
  });

  it("protects a signed active turn even when a separate user follow-up will be merged with the results", () => {
    const broken = { type: "thinking", thinking: "original", signature: null };
    const body = { model, messages: [assistant([broken, use("a")]), reply([result("a", "ok")]), reply("More")] };
    expect(() => prepare(body)).toThrow(expect.objectContaining({ code: "invalid_thought_signature", param: "messages.0.content.0.signature" }));
  });

  it("validates signed thinking on interrupted tool calls before completing them with errors", () => {
    const body = { model, messages: [reply("Run it"), assistant([{ type: "thinking", thinking: "partial", signature: "" }, use("a")])] };
    expect(() => prepare(body)).toThrow(expect.objectContaining({ code: "invalid_thought_signature", param: "messages.1.content.0.signature" }));
    const sent = prepare({ model, messages: [reply("Run it"), assistant([...signed, use("a"), use("b")])] });
    expect(sent.messages.at(-1).content.map(block => [block.tool_use_id, block.is_error])).toEqual([["a", true], ["b", true]]);
  });

  it("does not cache invalid thinking markers or a turn-scoped update", () => {
    const marked = block => ({ ...block, cache_control: { type: "ephemeral", ttl: "1h" } });
    const sent = prepare({ model, messages: [assistant([...signed.map(marked), use("a")]), reply([result("a", "done")]),
      { role: "system", clear_at: "next_user_message", content: [marked(text("Temporary"))] }] });
    expect(sent.messages[0].content.slice(0, 2)).toEqual(signed);
    expect(sent.messages.at(-1).content).toEqual([text("Temporary")]);
  });
});

it("continues signed text after a media-only prompt on Claude 5.6 without relaxing malformed or hidden-only prefills", () => {
  const send = blocks => translateRequest("claude", "claude", "claude-opus-5-6",
    { messages: [reply([image]), assistant(blocks)] }, false, null, "anthropic");
  const sent = send([...signed, text("Partial")]);
  expect(sent.messages[1].content.slice(0, 2)).toEqual(signed);
  expect(sent.messages[1].content[2].text).toBe("Partial");
  expect(sent.messages.at(-1).role).toBe("user");
  for (const blocks of [signed, [{ ...signed[0], signature: "" }, text("Partial")]]) {
    expect(() => send(blocks)).toThrow(expect.objectContaining({ code: "unsupported_parameter", param: "messages.1.role" }));
  }
});

describe("Claude tool-result boundaries", () => {
  it("keeps reversed parallel results ahead of split user prose and media at the Chat destination", () => {
    const request = { messages: [assistant([use("a"), use("b")]),
      reply([text("First note"), result("b", [text("B"), image])]), reply([result("a", null), text("Second note")])] };
    const before = structuredClone(request);
    const sent = translateRequest("claude", "openai", "gpt-4o", request, false, null, "openai");
    expect(sent.messages.map(m => m.role)).toEqual(["assistant", "tool", "tool", "user", "user", "user"]);
    expect(sent.messages.slice(1, 3).map(m => [m.tool_call_id, m.content])).toEqual([["b", "B"], ["a", ""]]);
    expect(sent.messages[3].content[0].image_url.url).toBe(`data:image/png;base64,${image.source.data}`);
    expect(sent.messages.slice(-2).map(m => m.content)).toEqual(["First note", "Second note"]);
    expect(request).toEqual(before);
  });

  it.each(["openai", "claude"])("rejects missing base64 media_type before a %s translation can guess one", target => {
    const malformed = { type: "image", source: { type: "base64", data: "YWJj" } };
    const body = { messages: [assistant([use("a")]), reply([result("a", [malformed])])] };
    expect(() => translateRequest("claude", target, model, body, false, null, target === "claude" ? "anthropic" : "openai"))
      .toThrow(expect.objectContaining({ code: "unsupported_parameter", param: "messages.1.content.0.content.0.source.media_type" }));
  });

  it("keeps nested tool images typed on the official API and preserves null output as an empty result", () => {
    const body = { messages: [{ role: "assistant", tool_calls: ["a", "b"].map(id => ({ id, type: "function", function: { name: "read", arguments: "" } })) },
      { role: "tool", tool_call_id: "b", content: [text(""), { type: "image_url", image_url: { url: `data:image/png;base64,${image.source.data}` } }] },
      { role: "tool", tool_call_id: "a", content: null, is_error: true }] };
    const sent = asClaude("openai", body);
    expect(sent.messages[0].content.map(b => b.input)).toEqual([{}, {}]);
    expect(sent.messages[1].content.map(({ cache_control, ...block }) => block)).toEqual([
      { ...result("b", [image]), is_error: false }, { ...result("a", ""), is_error: true },
    ]);
  });

  it.each(["{bad", "[]", "null", '"scalar"'])("refuses non-object or corrupt tool arguments %j instead of inventing a call", args => {
    const body = { messages: [{ role: "assistant", tool_calls: [{ id: "a", type: "function", function: { name: "read", arguments: args } }] }] };
    expect(() => asClaude("openai", body)).toThrow(expect.objectContaining({ code: "unsupported_parameter", param: "messages.0.tool_calls.0.function.arguments" }));
  });
});

describe("Claude tool schema boundaries", () => {
  const opaque = { minLength: "08", required: null, maximum: "9007199254740993" };
  const schema = { type: "object", required: null, allOf: [{ type: "object", required: [], properties: {
    text: { type: "string", minLength: "1", maxLength: "200", examples: [opaque], default: opaque },
    ["__proto__"]: { type: "number", minimum: "-0.5", multipleOf: "0.25" },
  } }], $defs: { nested: { type: "array", minItems: "0", items: { type: "object", required: null, maxProperties: "2" } } } };

  it.each(["openai", "claude"])("normalizes only schema positions on %s tool declarations, including custom and null aliases", source => {
    const request = { tools: [
      { type: "custom", name: "custom_lookup", input_schema: schema, strict: false },
      { name: "lookup", input_schema: null, parameters: schema },
    ], messages: [reply("Look")] };
    const before = structuredClone(request);
    const sent = asClaude(source, request);
    for (const tool of sent.tools) {
      expect(tool).not.toHaveProperty("parameters");
      expect(tool.input_schema).not.toHaveProperty("required");
      const props = tool.input_schema.allOf[0].properties;
      expect(tool.input_schema.allOf[0].required).toEqual([]);
      expect(props.text).toMatchObject({ minLength: 1, maxLength: 200, examples: [opaque], default: opaque });
      expect(Object.hasOwn(props, "__proto__")).toBe(true);
      expect(props.__proto__).toEqual({ type: "number", minimum: -0.5, multipleOf: 0.25 });
      expect(tool.input_schema.$defs.nested).toEqual({ type: "array", minItems: 0, items: { type: "object", maxProperties: 2 } });
    }
    expect(sent.tools[0].strict).toBe(false);
    expect(request).toEqual(before);
  });

  it("normalizes numeric strings in direct Zed-style conversion without relaxing the original branches", () => {
    const sent = openaiToClaudeRequest(model, { messages: [reply("Ask")], tools: [
      { type: "function", function: { name: "lookup", parameters: schema } },
    ] }, false);
    const normalized = sent.tools[0].input_schema;
    expect(normalized.properties.text.minLength).toBe(1);
    expect(normalized.allOf[0].properties.text.maxLength).toBe(200);
    expect(schema.allOf[0].properties.text.maxLength).toBe("200");
  });

  it.each([{ minimum: "9007199254740993" }, { minimum: "1.0000000000000001" }, { minItems: "-2" }, { minLength: "1.5" },
    { multipleOf: "1e-900" }, { required: "name" }, { required: [null] }])(
    "fails closed on an unsafe schema constraint %j", constraint => {
      const body = { messages: [reply("Question")], tools: [{ type: "custom", name: "bad", input_schema: { type: "object", ...constraint } }] };
      expect(() => asClaude("claude", body)).toThrow(expect.objectContaining({ code: "unsupported_parameter", param: "tools.0.input_schema" }));
    });

  it.each(["openai", "claude"])("refuses a declared non-object schema rather than silently changing its meaning on %s", source => {
    const body = { messages: [reply("Look")], tools: [{ name: "lookup", input_schema: { type: "array", items: { type: "string" } } }] };
    expect(() => asClaude(source, body)).toThrow(expect.objectContaining({ code: "unsupported_parameter", param: "tools.0.input_schema" }));
  });

  it("uses fallback parameters when a native declaration has input_schema:null at the Chat pivot", () => {
    const parameters = { type: "object", properties: {}, additionalProperties: false };
    const body = { messages: [reply("Question")], tools: [{ name: "ping", input_schema: null, parameters }] };
    const sent = translateRequest("claude", "openai", "gpt-4o", body, false, null, "openai");
    expect(sent.tools[0].function.parameters).toEqual(parameters);
  });
});

it.each(["alicode", "alicode-intl"])("retains selected Claude text cache markers only on supporting %s Chat destinations", provider => {
  const marked = { ...text("fixed"), cache_control: { type: "ephemeral" } };
  const body = { system: [marked, text("suffix")], messages: [reply([marked, text("more")])] };
  const sent = translateRequest("claude", "openai", "qwen3-coder-plus", body, false, null, provider);
  expect(sent.messages[0].content).toEqual(body.system);
  expect(sent.messages[1].content).toEqual(body.messages[0].content);
  const strict = translateRequest("claude", "openai", "gpt-4o", body, false, null, "openai");
  expect(JSON.stringify(strict)).not.toContain("cache_control");
});
