import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenCodeExecutor } from "../../open-sse/executors/opencode.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { resolveTransport } from "../../open-sse/services/provider.js";

const schema = { name: "Read", description: "Read the selected document", parameters: { type: "object", properties: {} } };
const executor = new OpenCodeExecutor();
let received;

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (_url, options) => {
    received = JSON.parse(options.body);
    return Response.json({});
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe.each([
  ["big-pickle", { messages: [{ role: "user", content: "hi" }] }, { type: "function", function: schema }],
  ["muse-spark-1.3-contributor-free", { input: "hi" }, { type: "function", ...schema }],
])("OpenCode tools on %s", (model, input, tool) => {
  it.each([[undefined], [[]], [[tool]]])("preserves the tools actually declared by the caller: %j", async tools => {
    const options = tools === undefined ? {} : { tools, tool_choice: "none" };
    await executor.execute({ model, body: { model, ...input, ...options }, credentials: {}, stream: false });
    expect(received.tools).toEqual(tools);
    expect(received.tool_choice).toBe(options.tool_choice);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

it("preserves adaptive reasoning defaults, explicit display controls and stateless Responses input", async () => {
  const model = "muse-ember-1.1-free";
  const body = Object.freeze({ input: "fixture", reasoning: { effort: "auto", summary: "detailed" }, max_tokens: 321 });
  await executor.execute({ model, body, credentials: {}, stream: false });
  expect(received).toEqual({
    model, input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "fixture" }] }],
    reasoning: { summary: "detailed" }, max_output_tokens: 321, stream: true, store: false,
  });
  expect(body.reasoning.effort).toBe("auto");
});

it("rejects an unsupported MiMo forced selection without changing which tool may be called", async () => {
  const model = "mimo-v2.6-flash-free";
  const body = { messages: [{ role: "user", content: "fixture" }], tools: [{ type: "function", function: schema }] };
  for (const tool_choice of ["required", "none", { type: "function", function: { name: "Read" } }]) {
    await expect(executor.execute({ model, body: { ...body, tool_choice }, credentials: {} }))
      .rejects.toMatchObject({ code: "unsupported_parameter", param: "tool_choice" });
  }
  expect(fetch).not.toHaveBeenCalled();
  await executor.execute({ model, body: { ...body, tool_choice: "auto" }, credentials: {} });
  expect(received).toMatchObject({ tools: body.tools, tool_choice: "auto" });
  await executor.execute({ model: "flint-v1.1-free", body: { ...body, tool_choice: "required" }, credentials: {} });
  expect(received).toMatchObject({ tools: body.tools, tool_choice: "required" });
});

it("keeps the legacy Messages wire free of Chat-specific reasoning placeholders", async () => {
  const messages = [{ role: "assistant", content: "previous answer" }, { role: "user", content: "next" }];
  const result = await executor.execute({ model: "union-alpha", body: { messages, max_tokens: 321 }, credentials: {} });
  expect(result.url).toBe("https://opencode.ai/inference/v1/messages");
  expect(result.headers).toMatchObject({ "anthropic-version": "2023-06-01", Authorization: "Bearer public" });
  expect(received).toEqual({ model: "union-alpha", messages, max_tokens: 321, stream: true });
});

it.each([
  ["opencode", "muse-ember-1.1-free"],
  ["opencode-go", "gpt-6-luna"],
  ["opencode-zen", "gpt-6.2-sol"],
])("normalizes mixed Responses tool history without breaking parallel associations or caller ownership on %s", async (provider, model) => {
  const wire = provider === "opencode" ? executor : new DefaultExecutor(provider);
  const credentials = { apiKey: "fixture", runtimeTransport: resolveTransport(provider, "openai-responses", model) };
  const a = `call_${"same-prefix".repeat(8)}-a`, b = a.slice(0, -1) + "b";
  const image = { type: "input_image", image_url: "data:image/png;base64,iVBORw0KGgo=" };
  const body = {
    model, input: [
      { type: "reasoning", encrypted_content: "opaque", summary: [] },
      { type: "function_call", name: "Read", call_id: a, arguments: { file: "a" } },
      { type: "function_call", name: "Read", call_id: b, arguments: '{ "file": "b" }' },
      { type: "function_call_output", call_id: b, output: [image] },
      { type: "function_call_output", call_id: a, output: { ok: true } },
    ],
    tools: [{ type: "function", function: { name: "Read", strict: true, parameters: { type: "object" } } }, { type: "web_search" }],
    tool_choice: { type: "function", function: { name: "Read" } }, max_completion_tokens: 123, max_tokens: 42,
  };
  const before = structuredClone(body);
  await wire.execute({ model, body, stream: false, credentials });
  expect(body).toEqual(before);
  expect(received).toMatchObject({
    tools: [{ type: "function", name: "Read", strict: true, parameters: { type: "object", properties: {} } }, { type: "web_search" }],
    tool_choice: { type: "function", name: "Read" }, max_output_tokens: 123,
  });
  expect(received.tools[0]).not.toHaveProperty("function");
  expect(received).not.toHaveProperty("max_tokens");
  expect(received).not.toHaveProperty("max_completion_tokens");
  const [reason, first, second, secondOutput, firstOutput] = received.input;
  expect(reason).toEqual(before.input[0]);
  expect(first.call_id).not.toBe(second.call_id);
  expect(first.call_id).toHaveLength(64);
  expect(second.call_id).toHaveLength(64);
  expect(first.arguments).toBe('{"file":"a"}');
  expect(second.arguments).toBe('{ "file": "b" }');
  expect(secondOutput).toMatchObject({ call_id: second.call_id, output: [image] });
  expect(firstOutput).toMatchObject({ call_id: first.call_id, output: '{"ok":true}' });
});

it("retains explicit summary suppression, rejects conflicting selectors and refuses to truncate signed IDs", async () => {
  const model = "muse-ember-1.1-free";
  const body = { input: "hi", reasoning: { effort: "high", summary: null } };
  await executor.execute({ model, body, credentials: {} });
  expect(received.reasoning).toEqual(body.reasoning);
  const tools = [{ type: "function", function: schema }];
  await expect(executor.execute({ model, body: { ...body, tools, tool_choice: { type: "function", function: { name: "Unknown" } } } }))
    .rejects.toMatchObject({ code: "unsupported_parameter", param: "tool_choice" });
  const call_id = `call_${"a".repeat(60)}_TSIG_YzJsbkxXOXlhV2RwYm1Gcw`;
  const input = [{ type: "function_call", name: "Read", call_id, arguments: "{}" }];
  await expect(executor.execute({ model, body: { ...body, tools, input } }))
    .rejects.toMatchObject({ code: "unsupported_parameter", param: "input.0.call_id" });
  expect(fetch).toHaveBeenCalledOnce();
});
