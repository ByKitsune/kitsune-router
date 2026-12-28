import { beforeEach, describe, expect, it, vi } from "vitest";
import { enqueueRequestUsage } from "@/lib/usageDb.js";
import { handleChatCore } from "open-sse/handlers/chatCore.js";
import { getDeclaredModelCaps } from "open-sse/providers/declaredCaps.js";
import { FORMATS as F } from "open-sse/translator/formats.js";
import { translateRequest } from "open-sse/translator/index.js";
import { openaiResponsesObjectToCompletion } from "open-sse/translator/response/openai-responses.js";
import { buildToolCallId } from "open-sse/translator/concerns/thoughtSignature.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";

vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
vi.mock("open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
}));
vi.mock("open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
  appendProviderChunk() {}, appendConvertedChunk() {}, flush() {},
}) }));

const compatible = "openai-compatible-chat-wire";
const customBase = "https://compat.invalid/v1";
const astra = "gpt-6.3-astra";
const sol = "gpt-6.1-sol";
const user = { role: "user", content: "Continue" };
const fn = { type: "function", name: "lookup", parameters: { type: "object", properties: {} } };
const custom = { type: "custom", name: "edit", format: { type: "text" } };
const call = (call_id, args = "{}") => ({ type: "function_call", name: "lookup", call_id, arguments: args });
const reply = (call_id, output = "done") => ({ type: "function_call_output", call_id, output });
const summary = text => ({ type: "reasoning", summary: [{ type: "summary_text", text }] });
const sent = () => JSON.parse(proxyAwareFetch.mock.calls.at(-1)[1].body);
const url = () => proxyAwareFetch.mock.calls.at(-1)[0];
const sse = event => new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
  headers: { "Content-Type": "text/event-stream" },
});

// Stub only the network and side effects. Exercise endpoint selection, both
// translator hops, final provider preparation and the serialized request body.
beforeEach(() => {
  getDeclaredModelCaps.mockReset();
  enqueueRequestUsage.mockClear();
  proxyAwareFetch.mockReset().mockImplementation(async (endpoint, init) => {
    const { stream, model } = JSON.parse(init.body);
    if (endpoint.endsWith("/responses")) {
      const response = { id: "resp_wire", object: "response", model, status: "completed", service_tier: "default",
        output: [{ id: "msg_reply", type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }],
        usage: { input_tokens: 8, output_tokens: 2, total_tokens: 10 } };
      return stream ? sse({ type: "response.completed", response }) : Response.json(response);
    }
    const response = { id: "chatcmpl-wire", object: stream ? "chat.completion.chunk" : "chat.completion", model,
      service_tier: "default", usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 },
      choices: [{ index: 0, [stream ? "delta" : "message"]: { role: "assistant", content: "ok" }, finish_reason: "stop" }] };
    return stream ? sse(response) : Response.json(response);
  });
});

async function send(payload, { provider = compatible, model = sol, apiType = "chat", baseUrl = customBase, forceStream = false } = {}) {
  const body = { stream: false, model, ...payload };
  const before = structuredClone(body);
  const credentials = provider === compatible
    ? { apiKey: "fixture", providerSpecificData: { baseUrl, apiType, forceStream } }
    : provider === "codex" ? { accessToken: "fixture", connectionId: "offline-responses" } : { apiKey: "fixture" };
  const result = await handleChatCore({ body, credentials, modelInfo: { provider, model },
    sourceFormatOverride: Object.hasOwn(payload, "input") ? F.OPENAI_RESPONSES : F.OPENAI,
    connectionId: "offline-responses", log: { debug() {}, info() {}, warn() {}, error() {} },
  });
  expect(body).toEqual(before);
  return result;
}

async function dispatch(payload, route) {
  const result = await send(payload, route);
  const response = await result.response.text();
  expect(result.success, response).toBe(true);
  return sent();
}

describe("explicit processing speed and selected compatibility wire", () => {
  it.each([[false, false], [true, false], [false, true]])("retains Ultrafast and records the actual downgrade (stream=%s, forced=%s)", async (stream, forceStream) => {
    const wire = await dispatch({ input: "test", stream, service_tier: "ultrafast", reasoning: { effort: "high" },
      tools: [fn], tool_choice: { type: "function", name: fn.name }, parallel_tool_calls: false }, { forceStream });
    expect(url()).toBe(`${customBase}/chat/completions`);
    expect(wire).toMatchObject({ model: sol, stream: stream || forceStream, service_tier: "ultrafast", reasoning_effort: "high",
      messages: [{ role: "user", content: "test" }], tools: [{ function: { name: fn.name } }],
      tool_choice: { type: "function", function: { name: fn.name } }, parallel_tool_calls: false });
    expect(wire).not.toHaveProperty("reasoning");
    expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tokens: expect.objectContaining({
      requestedServiceTier: "ultrafast", actualServiceTier: "default", serviceTierCostStatus: "standard",
    }) }));
  });

  it("retains a paid selection on an incurred error without inventing delivery or allowing replay", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ error: { code: "invalid_request_error", message: "failed" },
      usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } }, { status: 400 }));
    const result = await send({ input: "continue", service_tier: "ultrafast" });
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(sent().service_tier).toBe("ultrafast");
    expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining({
      requestedServiceTier: "ultrafast", actualServiceTier: null, serviceTierCostStatus: "unconfirmed",
    }) }));
    for (const service_tier of ["  ", { ignored: true }]) {
      const invalid = await send({ input: "test", service_tier });
      expect(invalid.diagnostics).toMatchObject({ code: "invalid_service_tier", param: "service_tier" });
    }
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each([false, true])("uses the configured native Responses endpoint for reasoning, calls and raw replay (stream=%s)", async stream => {
    const input = [user, { ...summary("plan"), content: [{ type: "reasoning_text", text: "prior step" }] },
      call("old", '{ "a":1 }'), reply("old")];
    const wire = await dispatch({ input, stream, tools: [fn], service_tier: "priority", reasoning: { effort: "high", summary: null },
      max_output_tokens: 77 }, { apiType: "responses" });
    expect(url()).toBe(`${customBase}/responses`);
    expect(wire).toMatchObject({ input, stream, tools: [fn], service_tier: "priority", reasoning: { effort: "high", summary: null }, max_output_tokens: 77 });
    expect(wire).not.toHaveProperty("reasoning_effort");
    expect(wire).not.toHaveProperty("messages");
  });

  it.each([false, true])("matches a declared model to the client without moving other models on the node (stream=%s)", async stream => {
    getDeclaredModelCaps.mockImplementation(async (_, id) => id === "vendor/example" ? { upstreamApi: "match", reasoning: true } : undefined);
    const node = { model: "vendor/example" };
    const wire = await dispatch({ input: "Call lookup.", tools: [fn], reasoning: { effort: "high" }, stream }, node);
    expect(url()).toBe(customBase + "/responses");
    expect(wire).toMatchObject({ model: node.model, tools: [fn], input: "Call lookup.", reasoning: { effort: "high" } });
    expect(wire).not.toHaveProperty("reasoning_effort");
    const chat = await dispatch({ messages: [user], stream }, { ...node, apiType: "responses" });
    expect(url()).toBe(customBase + "/chat/completions");
    expect(chat.messages).toEqual([user]);
    await dispatch({ input: "another model", upstreamApi: "responses", stream }, { model: "vendor/other" });
    expect(url()).toBe(customBase + "/chat/completions");
    expect(proxyAwareFetch).toHaveBeenCalledTimes(3);
  });

  it.each([[false, true], [true, false], [false, false]])("translates a Chat tool follow-up on a Responses-only model (stream=%s, forced=%s)", async (stream, forceStream) => {
    getDeclaredModelCaps.mockResolvedValue({ upstreamApi: "responses", reasoning: true });
    const result = await send({ messages: [user, { role: "assistant", tool_calls: [
      { type: "function", id: "call_1", function: { name: "lookup", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "call_1", content: "found" }], stream, max_completion_tokens: 81,
      reasoning_effort: "high", tools: [{ type: "function", function: { name: "lookup", parameters: fn.parameters } }] },
    { model: "vendor/only", forceStream });
    expect(result.response.status).toBe(200);
    expect(await result.response.text()).toContain("ok");
    expect(url()).toBe(customBase + "/responses");
    expect(sent()).toMatchObject({ stream: stream || forceStream, max_output_tokens: 81, reasoning: { effort: "high" },
      tools: [{ name: "lookup" }], input: [expect.anything(), call("call_1"), reply("call_1", "found")] });
    expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tokens: expect.objectContaining({ prompt_tokens: 8, completion_tokens: 2 }) }));
  });

  it("isolates same-account parallel destinations, preserves the configured origin and never replays an incurred failure", async () => {
    getDeclaredModelCaps.mockImplementation(async (_, id) => ({ upstreamApi: id === "a" ? "responses" : "chat" }));
    const credentials = Object.freeze({ apiKey: "fixture", providerSpecificData: Object.freeze({ baseUrl: customBase, apiType: "chat" }) });
    const submit = async model => handleChatCore({ modelInfo: { provider: compatible, model }, sourceFormatOverride: F.OPENAI,
      body: { model, messages: [user], stream: false }, credentials, connectionId: "same" });
    const results = await Promise.all([submit("a"), submit("b")]);
    for (const result of results) expect((await result.response.json()).choices[0].message.content).toBe("ok");
    for (const [endpoint, init] of proxyAwareFetch.mock.calls) {
      expect(endpoint).toBe(customBase + (JSON.parse(init.body).model === "a" ? "/responses" : "/chat/completions"));
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer fixture");
    }
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ error: { type: "server_error", message: "failed" },
      usage: { input_tokens: 4, output_tokens: 1 } }, { status: 400 }));
    expect((await submit("a")).response.headers.get("x-should-retry")).toBe("false");
    expect(proxyAwareFetch).toHaveBeenCalledTimes(3);
    expect(credentials.providerSpecificData.apiType).toBe("chat");
  });

  it("fills only an absent compatible Responses text format while preserving verbosity and schemas", async () => {
    const node = { apiType: "responses" };
    const text = { verbosity: "medium" };
    expect((await dispatch({ input: "ping", text }, node)).text).toEqual({ ...text, format: { type: "text" } });
    const format = { type: "json_schema", name: "answer", schema: { type: "object", properties: {} } };
    expect((await dispatch({ input: "ping", text: { ...text, format } }, node)).text).toEqual({ ...text, format });
    expect(await dispatch({ input: "ping" }, node)).not.toHaveProperty("text");
  });

  it("preserves declared reasoning with function tools on a custom native Responses model", async () => {
    getDeclaredModelCaps.mockResolvedValueOnce({ reasoning: true });
    const wire = await dispatch({ input: "Call lookup.", tools: [fn], reasoning: { effort: "high" } },
      { model: "example-model", apiType: "responses" });
    expect(url()).toBe(`${customBase}/responses`);
    expect(wire).toMatchObject({ input: "Call lookup.", tools: [fn], reasoning: { effort: "high" } });
    expect(wire).not.toHaveProperty("reasoning_effort");
  });

  it.each([compatible, "codex"])("keeps Chat controls and tool replay on the %s Responses wire", async provider => {
    const wire = await dispatch({ messages: [user, { role: "assistant", content: "", tool_calls: [
      { type: "function", id: "tool", function: { name: fn.name, arguments: "{}" } }] },
      { role: "tool", tool_call_id: "tool", content: "found" }], tools: [{ type: "function", function: { name: fn.name, parameters: fn.parameters } }],
      service_tier: "priority", reasoning_effort: "high", parallel_tool_calls: false,
      tool_choice: { type: "function", function: { name: fn.name } },
    }, { apiType: "responses", provider });
    expect(wire).toMatchObject({ reasoning: { effort: "high" }, tool_choice: { type: "function", name: fn.name }, parallel_tool_calls: false,
      service_tier: "priority", tools: [{ type: "function", name: fn.name }], input: [
        { role: "user", content: [{ type: "input_text", text: user.content }] }, call("tool"), reply("tool", "found"),
      ] });
    expect(wire).not.toHaveProperty("reasoning_effort");
  });

  it("does not enable a paid tier or send controls for absent tools during compaction", async () => {
    const wire = await dispatch({ input: [user], tools: [], tool_choice: "auto", parallel_tool_calls: false });
    for (const key of ["tools", "tool_choice", "parallel_tool_calls", "service_tier"]) expect(wire).not.toHaveProperty(key);
    const next = await dispatch({ input: [user], instructions: null, tools: [fn], tool_choice: null, parallel_tool_calls: null, service_tier: "auto" });
    expect(next.messages).toEqual([user]);
    expect(next.service_tier).toBe("auto");
    expect(next).not.toHaveProperty("tool_choice");
    expect(next).not.toHaveProperty("parallel_tool_calls");
  });
});

describe("GPT-6.3 Astra inline recordings on the selected transport", () => {
  const audio = { type: "input_audio", input_audio: { data: "UklGRgAAAABXQVZF", format: "wav" } };
  const text = { type: "text", text: "Transcribe" };
  const image = { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=", detail: "high" } };
  const messages = [{ role: "user", content: [text, image, audio, text] }];
  const publicBase = "https://api.openai.com/v1";
  const regional = "https://eu.api.openai.com/v1";
  it.each([false, true])("keeps exact WAV bytes and the two modalities in order (stream=%s)", async stream => {
    for (const [provider, baseUrl, expected] of [
      ["openai", null, `${publicBase}/responses`], ["codex", null, "https://chatgpt.com/backend-api/codex/responses"],
      [compatible, publicBase, `${publicBase}/responses`], [compatible, `${regional}/responses/`, `${regional}/responses`],
    ]) {
      const wire = await dispatch({ messages, stream }, { provider, baseUrl, apiType: "responses", model: astra });
      expect(url()).toBe(expected);
      expect(wire.input[0].content).toEqual([
        { type: "input_text", text: text.text }, { type: "input_image", image_url: image.image_url.url, detail: "high" },
        { type: "input_audio", audio_url: `data:audio/wav;base64,${audio.input_audio.data}` }, { type: "input_text", text: text.text },
      ]);
      expect(wire).not.toHaveProperty("messages");
    }
    const chat = await dispatch({ messages, stream }, { model: astra });
    expect(url()).toBe(`${customBase}/chat/completions`);
    expect(chat.messages[0].content[2]).toEqual(audio);
  });

  it.each([customBase, "https://api.openai.com.example.invalid/v1", "https://proxy.api.openai.com/v1", "https://api.openai.com:8443/v1",
    "http://eu.api.openai.com/v1", "https://api.openai.com/other/v1"])("does not guess an audio mapping for %s", async baseUrl => {
    const result = await send({ messages }, { model: astra, apiType: "responses", baseUrl });
    expect(result.diagnostics).toMatchObject({ code: "unsupported_parameter", param: "messages.0.content.2" });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("rejects conflicting media fields, tool attachments, explicit denials and unverified models before inference", async () => {
    for (const [part, role] of [[{ ...audio, file_id: "conflict" }, "user"], [audio, "tool"],
      [{ ...audio, input_audio: { data: "not-base64", format: "wav" } }, "user"]]) {
      const result = await send({ messages: [{ role, content: [text, part] }] }, { model: astra, provider: "openai" });
      expect(result.diagnostics).toMatchObject({ code: "unsupported_parameter", param: "messages.0.content.1" });
    }
    for (const provider of ["openai", compatible]) {
      getDeclaredModelCaps.mockResolvedValueOnce({ audioInput: false });
      expect((await send({ messages }, { provider, model: astra, apiType: "responses", baseUrl: publicBase })).status).toBe(400);
    }
    expect((await send({ messages }, { apiType: "responses", baseUrl: publicBase })).status).toBe(400);
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });
});

describe("Responses tool history on the actual dispatch wire", () => {
  it("keeps reasoning and commentary on the tool batch, not on a subsequent handoff", async () => {
    const wire = await dispatch({ input: [user, { ...summary("plan"), encrypted_content: "private-proof" },
      { role: "assistant", phase: "commentary", content: [{ type: "output_text", text: "Checking" }] }, call("a", "  "),
      { type: "reasoning", content: [{ type: "reasoning_text", text: "parallel" }] }, call("b", '{ "b":2 }'),
      reply("b", { type: "input_image", image_url: "data:image/png;base64,iVBORw0KGgo=", detail: "high" }),
      { role: "developer", content: "resize notice" }, reply("a"), summary("stale"),
      { type: "agent_message", role: "developer", author: "worker", content: [
        { type: "input_text", text: "NEW_TASK" }, { type: "encrypted_content", encrypted_content: "private-agent" },
      ] }, { role: "assistant", content: "Next" }], tools: [fn] });
    expect(wire.messages[1]).toMatchObject({ role: "assistant", content: "Checking", reasoning_content: "plan\nparallel",
      tool_calls: [{ id: "a", function: { arguments: "{}" } }, { id: "b", function: { arguments: '{ "b":2 }' } }] });
    expect(wire.messages.slice(2)).toEqual([
      { role: "tool", tool_call_id: "b", content: "" }, { role: "tool", tool_call_id: "a", content: "done" },
      { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=", detail: "high" } }] },
      { role: "system", content: "resize notice" }, { role: "user", content: "Sender: worker\nNEW_TASK" }, { role: "assistant", content: "Next" },
    ]);
    expect(JSON.stringify(wire)).not.toMatch(/private-|stale/);
  });

  it("preserves a typed handoff as user context without escalating a role or reusing stale reasoning", async () => {
    const wire = await dispatch({ input: [user, summary("stale"),
      { type: "agent_message", role: "system", author: "lead", recipient: "worker",
        content: { type: "input_text", text: "NEW_TASK", encrypted_content: "private" } },
      { type: "agent_message", content: { type: "encrypted_content", text: "opaque-alias" } }, call("next"), reply("next")] });
    expect(wire.messages.map(message => message.role)).toEqual(["user", "user", "assistant", "tool"]);
    expect(wire.messages[1].content).toBe("Sender: lead\nRecipient: worker\nNEW_TASK");
    expect(JSON.stringify(wire)).not.toMatch(/stale|private|opaque-alias|reasoning_content/);
  });

  it("does not promote incomplete tool inputs or route a denied singleton image as JSON text", async () => {
    const result = await send({ input: [user, { ...call("partial", ""), status: "incomplete" }] });
    expect(result.diagnostics).toMatchObject({ code: "unsupported_parameter", param: "input.1.status" });
    getDeclaredModelCaps.mockResolvedValueOnce({ vision: false });
    const denied = await send({ input: [user, call("a"), reply("a", { type: "input_image", image_url: "data:image/png;base64,iVBORw0KGgo=" })] });
    expect(denied.diagnostics).toMatchObject({ code: "unsupported_parameter", param: "input.2.output.0" });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    const partial = { ...call("partial", ""), status: "incomplete" };
    const native = await dispatch({ input: [user, partial] }, { provider: "openai" });
    expect(native.input[1]).toEqual(partial);
  });

  it("does not pair whitespace or item IDs as supplied call IDs, even on a generated-name collision", async () => {
    const collision = "call_msg0_tc0_lookup";
    const wire = await dispatch({ input: [user, { ...reply(" \t", "unpaired"), id: "fco_orphan" }, call("  ", ""), call(collision),
      { ...reply("  ", "generated"), id: "fco_output" }, reply(collision, "explicit"), user], tools: [fn] });
    const [first, second] = wire.messages[1].tool_calls;
    expect(first.id).not.toBe(collision);
    expect(first.function.arguments).toBe("{}");
    expect(second.id).toBe(collision);
    expect(wire.messages.slice(2, 4)).toMatchObject([{ tool_call_id: first.id, content: "generated" }, { tool_call_id: collision, content: "explicit" }]);
    expect(JSON.stringify(wire)).not.toMatch(/fco_|unpaired/);
  });

  it.each(["openai", "codex", "opencode-go"])("normalizes only the paired native %s call IDs and parameterless function arguments", async provider => {
    const first = "tool_" + "repeat".repeat(13);
    const other = first + "2";
    const input = [user, { ...summary("ok"), encrypted_content: "opaque" }, call(first, "\n "),
      { type: "custom_tool_call", call_id: other, input: " \n", name: custom.name },
      { type: "custom_tool_call_output", call_id: other, output: first }, reply(first, '{ "arguments": " " }')];
    const route = { provider, model: provider === "opencode-go" ? "gpt-6-luna" : sol };
    const wire = await dispatch({ input, tools: [fn, custom] }, route);
    const [, reasoning, ordinary, free, freeResult, result] = wire.input;
    expect(reasoning).toEqual(input[1]);
    expect(ordinary.arguments).toBe("{}");
    expect(free.input).toBe(" \n");
    expect(ordinary.call_id).toHaveLength(64);
    expect(free.call_id).toHaveLength(64);
    expect(ordinary.call_id).not.toBe(free.call_id);
    expect(result).toMatchObject({ call_id: ordinary.call_id, output: input.at(-1).output });
    expect(freeResult).toMatchObject({ call_id: free.call_id, output: first });
    const id = buildToolCallId("lookup", 0, Buffer.from("signature without a portable representation").toString("base64"), "native");
    const failure = await send({ input: [user, call(id), reply(id)] }, route);
    expect(failure.diagnostics).toMatchObject({ code: "unsupported_parameter", param: "input.1.call_id" });
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each([false, true])("replays a Responses freeform tool projected as a Chat function, with the matching output family (stream=%s)", async stream => {
    const name = "make_a_patch_".repeat(8);
    const raw = 'first line\n{"nested":true}\n二';
    const assistant = openaiResponsesObjectToCompletion({ object: "response", status: "completed", output: [
      { type: "custom_tool_call", name, call_id: "edit1", input: raw }, call("other", '{ "input":"also data" }'),
    ] }).choices[0].message;
    const tools = [{ type: "custom", custom: { name, format: { type: "text" } } }, { type: "function", function: { name: fn.name } }];
    const payload = { stream, tools, messages: [user, assistant,
      { role: "tool", tool_call_id: "other", content: "plain" }, { role: "tool", tool_call_id: "edit1", content: "edited" }, user] };
    const wire = await dispatch(payload, { provider: "codex" });
    const alias = wire.tools[0].name;
    expect(alias).not.toBe(name);
    expect(wire.input.filter(item => item.call_id)).toEqual([
      { type: "custom_tool_call", name: alias, call_id: "edit1", input: raw }, call("other", '{ "input":"also data" }'),
      reply("other", "plain"), { type: "custom_tool_call_output", call_id: "edit1", output: "edited" },
    ]);
    const ordinary = await dispatch({ ...payload, tools: [{ type: "function", function: { name } }, tools[1]] }, { provider: "codex" });
    expect(ordinary.input.find(item => item.call_id === "edit1")).toMatchObject({ type: "function_call", arguments: JSON.stringify({ input: raw }) });
  });

  it("rejects conflicting namespace selectors rather than broadening a restriction", async () => {
    const tools = [{ type: "namespace", name: "fs", tools: [fn] }];
    const selector = { type: "function", namespace: "fs", name: fn.name };
    for (const tool_choice of [{ type: "namespace", name: "fs" }, { ...selector, mode: "auto", tools: [] },
      { type: "allowed_tools", mode: "required", tools: [selector], function: { name: "other" } }]) {
      const result = await send({ input: [user], tools, tool_choice });
      expect(result.diagnostics).toMatchObject({ code: "unsupported_parameter", param: "tool_choice" });
    }
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    const updated = { ...fn, description: "latest" };
    const wire = await dispatch({ tools, tool_choice: selector, input: [user, { type: "additional_tools", tools: [
      { ...tools[0], tools: [updated] }] }, { ...call("turn"), namespace: "fs" }, reply("turn")] });
    expect(wire.tools).toMatchObject([{ function: { description: "latest" } }]);
    expect(wire.tool_choice.function.name).toBe(wire.tools[0].function.name);
    expect(wire.messages[1].tool_calls[0].function.name).toBe(wire.tools[0].function.name);
    expect(wire).not.toHaveProperty("_toolNameMap");
  });

  it.each([["groq", "openai/gpt-oss-120b"], ["cerebras", "gpt-oss-120b"], ["mistral", "codestral-latest"]])(
    "keeps the answer and tool history without unsupported replay fields at %s", async (provider, model) => {
      const wire = await dispatch({ input: [user, summary("prior step"), { role: "assistant", content: "checking" }, call("old"), reply("old")],
        tools: [fn] }, { provider, model });
      expect(wire.messages[1]).toMatchObject({ role: "assistant", content: "checking", tool_calls: [{ id: "old" }] });
      expect(wire.messages[1]).not.toHaveProperty("reasoning_content");
      expect(wire.messages[2]).toMatchObject({ role: "tool", tool_call_id: "old", content: "done" });
    });
});

describe("typed media, tool status and private reasoning", () => {
  it("keeps a singleton document in its incomplete Claude tool result, not as base64 prose", () => {
    const pdf = { type: "input_file", filename: "result.pdf", file_data: "JVBERi0xLjQ=" };
    const input = [user, call("a"), { ...reply("a", pdf), status: "incomplete" }];
    const sendClaude = value => translateRequest(F.OPENAI_RESPONSES, F.CLAUDE, "claude-sonnet-4-6", { input: value }, false, null, "anthropic");
    const result = sendClaude(input).messages.flatMap(message => message.content).find(part => part.type === "tool_result");
    expect(result).toMatchObject({ tool_use_id: "a", is_error: true, content: [
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: pdf.file_data } },
    ] });
    expect(() => sendClaude([user, call("a"), { ...reply("a"), status: "in_progress" }]))
      .toThrow(expect.objectContaining({ code: "unsupported_parameter", param: "input.2.status" }));
    expect(() => sendClaude([user, call("a"), reply("a", { ...pdf, file_data: "bm90LXBkZg==" })]))
      .toThrow(expect.objectContaining({ code: "unsupported_parameter", param: "input.2.output.0" }));
  });

  it("keeps a parallel batch together on Google, with the notice and handoff still present", () => {
    const input = [user, call("first"), call("second"), reply("second", "two"),
      { role: "developer", content: "image resized" }, reply("first", "one"),
      { type: "agent_message", author: "worker", content: { type: "input_text", text: "Finished" } }];
    const google = translateRequest(F.OPENAI_RESPONSES, F.GEMINI, "gemini-2.5-flash", { input, tools: [fn] }, false, null, "gemini");
    const results = google.contents.filter(turn => turn.parts.some(part => part.functionResponse));
    expect(results.map(turn => turn.parts.filter(part => part.functionResponse).map(part => part.functionResponse.id)))
      .toEqual([["first", "second"]]);
    expect(google.systemInstruction.parts).toContainEqual({ text: "image resized" });
    expect(google.contents.at(-1).parts.map(part => part.text).join(" ")).toContain("Finished");
    const claude = translateRequest(F.OPENAI_RESPONSES, F.CLAUDE, "claude-sonnet-4-6", { input, tools: [fn] }, false, null, "anthropic");
    const text = claude.messages.flatMap(message => message.content.map(part => part.text)).join(" ");
    expect(text).toContain("Sender: worker");
    expect(text).toContain("Finished");
  });

  it("does not turn tool data or an agent handoff into a cache boundary on the Claude pivot", () => {
    const marker = { type: "ephemeral", ttl: "5m" };
    const untrusted = { type: "ephemeral", ttl: "1h" };
    const explicit = { prompt_cache_breakpoint: { mode: "explicit" } };
    const input = [{ role: "user", content: [{ type: "input_text", text: "Check", cache_control: null, ...explicit }] },
      call("a"), { ...reply("a", [{ type: "text", text: "result", cache_control: untrusted, ...explicit }]), cache_control: marker },
      { type: "agent_message", content: [{ type: "text", text: "handoff", cache_control: untrusted, ...explicit }] }];
    const body = { tools: [{ ...fn, cache_control: marker }], input };
    const before = structuredClone(body);
    const claude = translateRequest(F.OPENAI_RESPONSES, F.CLAUDE, "claude-sonnet-4-6", { ...body, cache_control: { type: "ephemeral" } },
      false, null, "anthropic");
    expect(claude.tools[0].cache_control).toEqual(marker);
    const blocks = claude.messages.flatMap(message => message.content);
    expect(blocks.find(block => block.text === "Check").cache_control).toEqual({ type: "ephemeral" });
    expect(blocks.find(block => block.type === "tool_result")).toMatchObject({ tool_use_id: "a", cache_control: marker });
    expect(blocks.find(block => block.text === "handoff")).not.toHaveProperty("cache_control");
    expect(JSON.stringify(blocks)).not.toMatch(/"1h"|prompt_cache_breakpoint/);
    const chat = translateRequest(F.OPENAI_RESPONSES, F.OPENAI, sol, body, false, null, compatible);
    expect(JSON.stringify(chat)).not.toContain("cache_control");
    expect(body).toEqual(before);
  });

  it("keeps a visible summary but never exposes an opaque detail's text alias to Responses", async () => {
    const wire = await dispatch({ messages: [user, { role: "assistant", content: "Earlier reply", reasoning_details: [
      { type: "reasoning.encrypted", text: "private-text", data: "private-bytes" },
      { type: "reasoning.summary", summary: "visible" },
    ] }, user] }, { apiType: "responses" });
    expect(wire.input[1]).toEqual(summary("visible"));
    expect(JSON.stringify(wire)).not.toContain("private-");
  });
});
