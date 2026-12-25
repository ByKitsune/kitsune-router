import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { parseUpstreamError } from "../../open-sse/utils/error.js";
import { extractUsageFromResponse } from "../../open-sse/handlers/chatCore/requestDetail.js";
import { clearZedCaches } from "../../open-sse/shared/zedAuth.js";
import { clearQoderCatalog } from "../../open-sse/services/qoderModels.js";
import { getExecutor } from "../../open-sse/executors/index.js";
import { _resetGrokCliTurnStore, GrokCliExecutor } from "../../open-sse/executors/grok-cli.js";
import { OllamaLocalExecutor } from "../../open-sse/executors/ollama-local.js";
import ZedExecutor from "../../open-sse/executors/zed.js";
import { retryVetoResponses } from "../../open-sse/config/accountTransport.js";

const records = vi.hoisted(() => ({ usage: [], details: [] }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestUsage: async () => {},
  saveRequestDetail: async entry => { records.details.push(entry); },
  enqueueRequestUsage: async entry => { records.usage.push(entry); return { accepted: true, eventId: entry.eventId }; },
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {}, appendProviderChunk() {}, appendClientChunk() {},
}) }));

const encoder = new TextEncoder();
const user = { role: "user", content: "Continue" };
const credentials = () => ({ accessToken: "synthetic-proof", connectionId: "adapter-wire", providerSpecificData: {
  userId: "fixture-user", organizationId: "fixture-org", deviceId: "fixture-device",
} });
const sent = () => JSON.parse(proxyAwareFetch.mock.calls.at(-1)[1].body);
const usage = { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 };
const completion = { model: "fixture", choices: [{ index: 0, message: { role: "assistant", content: "answer" }, finish_reason: "stop" }], usage };
const chunks = text => text.split(/\r?\n/).filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
const event = value => `data: ${JSON.stringify(value)}\n\n`;
const sse = text => new Response(text, { headers: { "content-type": "text/event-stream" } });
const lines = (data, type = "application/x-ndjson") => {
  const wire = encoder.encode(data.map(record => JSON.stringify(record)).join("\r\n"));
  let i = 0;
  return new Response(new ReadableStream({ pull(controller) {
    if (i < wire.length) controller.enqueue(wire.subarray(i, ++i));
    else controller.close();
  } }), { headers: { "content-type": type } });
};

async function request(provider, model, params, source = F.OPENAI, extra = {}) {
  const body = { model, stream: false, ...params };
  const before = structuredClone(body);
  const result = await handleChatCore({ body, modelInfo: { provider, model }, credentials: credentials(), connectionId: "adapter-wire",
    sourceFormatOverride: source, log: { debug() {}, info() {}, warn() {}, error() {} },
    clientRawRequest: { body, endpoint: source === F.CLAUDE ? "/v1/messages" : source === F.OPENAI_RESPONSES ? "/v1/responses" : "/v1/chat/completions", headers: {} },
    ...extra,
  });
  expect(body).toEqual(before);
  return result;
}

beforeEach(() => {
  records.usage.length = records.details.length = 0;
  proxyAwareFetch.mockReset().mockImplementation(() => { throw new Error("Unexpected provider request"); });
  clearZedCaches();
  _resetGrokCliTurnStore();
});
afterEach(() => { clearZedCaches(); clearQoderCatalog(); _resetGrokCliTurnStore(); vi.restoreAllMocks(); });

describe("non-OK native accounting", () => {
  it.each([
    ["ollama", { prompt_eval_count: "11", eval_count: 3, prompt_eval_cached_count: "7" }, { ...usage, cached_tokens: 7 }],
    ["ollama-local", { eval_count: "3" }, { completion_tokens: 3, token_counts_partial: true }],
    ["qoder", { statusCodeValue: 403, body: JSON.stringify({ usage, content: "private trace" }) }, usage],
    ["zed", { event: { type: "response.failed", response: { usage: { input_tokens: 11, output_tokens: 3 }, debug: "private trace" } } }, usage],
  ])("retains only %s counters and vetoes a second attempt", async (provider, evidence, expected) => {
    const response = Response.json({ ...evidence, error: "busy", messages: [{ role: "user", content: "private trace" }] }, { status: 503 });
    const observed = vi.fn();
    await parseUpstreamError(response, { provider }, observed);
    const projection = observed.mock.calls[0][0];
    expect(extractUsageFromResponse(projection)).toMatchObject(expected);
    expect(JSON.stringify(projection)).not.toContain("private trace");
    expect(retryVetoResponses.has(response)).toBe(true);
  });

  it("does not infer generation from request examples, unrelated fields or quoted diagnostic JSON", async () => {
    const example = { done: true, prompt_eval_count: 100, eval_count: 20, usage };
    const response = Response.json({ error: { message: JSON.stringify(example) }, request: example, tools: [{ arguments: example }] }, { status: 503 });
    const observed = vi.fn();
    await parseUpstreamError(response, { provider: "ollama" }, observed);
    expect(extractUsageFromResponse(observed.mock.calls[0][0])).toBeNull();
    expect(retryVetoResponses.has(response)).toBe(false);
  });
});

it("sends Qoder's explicit effort under the actual selected catalog key through chat core", async () => {
  const model = "qmodel_latest";
  const config = { key: model, is_reasoning: true, is_vl: true, max_output_tokens: 4000 };
  proxyAwareFetch.mockResolvedValueOnce(Response.json({ chat: [config] })).mockResolvedValueOnce(sse(
    event({ statusCodeValue: 200, body: JSON.stringify({ choices: [{ delta: { content: "done" }, finish_reason: "stop" }], usage }) }) + "data: [DONE]\n\n"));
  const dispatch = vi.spyOn(getExecutor("qoder"), "execute");
  const result = await request("qoder", model + "(max)", { messages: [user], reasoning_effort: "low", max_completion_tokens: 76 });
  expect(result.success, result.error).toBe(true);
  expect((await result.response.json()).choices[0].message.content).toBe("done");
  expect((await dispatch.mock.results[0].value).transformedBody).toMatchObject({
    model_config: config, parameters: { max_tokens: 76, reasoning_effort: "max" },
  });
  expect(proxyAwareFetch.mock.calls.at(-1)[1].headers["X-Model-Key"]).toBe(model);
  expect(records.usage).toMatchObject([{ tokens: usage }]);
});

const zedModel = "claude-sonnet-5-5";
function zedFixture(response, provider = "anthropic") {
  proxyAwareFetch.mockResolvedValueOnce(Response.json({ token: "synthetic-llm" }))
    .mockResolvedValueOnce(Response.json({ models: [{ id: zedModel, provider }] }))
    .mockResolvedValueOnce(response);
}
const start = { event: { type: "message_start", message: { id: "msg_wire", model: zedModel, usage: { input_tokens: 7, cache_read_input_tokens: 4 } } } };
const delta = { event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "雪" } } };
const finish = { event: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } } };
const stop = { event: { type: "message_stop" } };
const ended = { status: "stream_ended" };
const tool = id => ({ type: "function", id, function: { name: "read", arguments: "{}" } });

describe("Zed Hosted AI adapter", () => {
  it.each([F.OPENAI, F.CLAUDE])("keeps real and literal tool errors distinct after the %s Chat pivot", async source => {
    const messages = source === F.OPENAI ? [user,
      { role: "assistant", tool_calls: [tool("call-a"), tool("call-b")] },
      { role: "tool", tool_call_id: "call-a", content: "[tool_error] literal" },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "call-b", status: "error", content: "denied" }] },
    ] : [user,
      { role: "assistant", content: ["call-a", "call-b"].map(id => ({ type: "tool_use", id, name: "read", input: {} })) },
      { role: "user", content: [
        { type: "tool_result", tool_use_id: "call-a", is_error: false, content: "[tool_error] literal" },
        { type: "tool_result", tool_use_id: "call-b", is_error: true, content: "denied" },
      ] },
    ];
    zedFixture(lines([start, delta, finish, stop, ended]));
    const result = await request("zed", zedModel, { messages, max_tokens: 120, tools: [source === F.CLAUDE
      ? { name: "read", input_schema: { type: "object", properties: {} } }
      : { type: "function", function: { name: "read", parameters: { type: "object", properties: {} } } }] }, source);
    expect(result.success).toBe(true);
    const wire = sent().provider_request;
    expect(wire).not.toHaveProperty("_toolNameMap");
    const blocks = wire.messages.flatMap(message => message.content);
    expect(blocks.filter(block => block.type === "tool_use").map(block => block.id)).toEqual(["call-a", "call-b"]);
    expect(blocks.filter(block => block.type === "tool_result")).toMatchObject([
      { tool_use_id: "call-a", is_error: false, content: "[tool_error] literal" }, { tool_use_id: "call-b", is_error: true },
    ]);
    expect(await result.response.text()).toContain("雪");
    expect(records.usage).toMatchObject([{ tokens: { ...usage, cached_tokens: 4 } }]);
  });

  it("keeps a tool image attached and disambiguates IDs at the final Messages boundary", async () => {
    const src = { messages: [user, { role: "assistant", tool_calls: [tool("a:b"), tool("ab")] },
      { role: "tool", tool_call_id: "a:b", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] },
      { role: "tool", tool_call_id: "ab", content: "second", is_error: true }] };
    const body = translateRequest(F.OPENAI, F.OPENAI, zedModel, src, true, null, "zed");
    zedFixture(lines([start, delta, finish, stop]));
    const result = await new ZedExecutor().execute({ model: zedModel, body, stream: true, credentials: credentials() });
    const [_, assistant, reply] = sent().provider_request.messages;
    const ids = assistant.content.map(call => call.id);
    expect(new Set(ids).size).toBe(2);
    expect(reply.content).toMatchObject([
      { type: "tool_result", tool_use_id: ids[0], content: [{ type: "image", source: { data: "AAAA" } }] },
      { type: "tool_result", tool_use_id: ids[1], is_error: true },
    ]);
    expect(src.messages[1].tool_calls[0].id).toBe("a:b");
    await result.response.body.cancel();
  });

  it("does not leak the intermediate flag on a final Chat wire", async () => {
    const body = translateRequest(F.OPENAI, F.OPENAI, zedModel, { messages: [user, { role: "assistant", tool_calls: [tool("a")] },
      { role: "tool", tool_call_id: "a", content: "denied", is_error: true }] }, true, null, "zed");
    zedFixture(lines([{ event: { choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] } }, ended]), "xai");
    const result = await new ZedExecutor().execute({ model: zedModel, body, stream: true, credentials: credentials() });
    expect(sent().provider_request.messages.at(-1)).toEqual({ role: "tool", tool_call_id: "a", content: "[tool_error] denied" });
    await result.response.body.cancel();
  });

  it.each(["failed", "eof"])("records a %s after a provisional Messages stop as a failed, metered stream", async outcome => {
    const failed = { status: { failed: { status: 429, message: "Quota exhausted", debug: "private trace" } } };
    zedFixture(lines([start, delta, finish, ...(outcome === "failed" ? [failed, stop, ended] : [])]));
    const onStreamFailed = vi.fn();
    const result = await request("zed", zedModel, { messages: [user], stream: true }, F.OPENAI, { onStreamFailed });
    const text = await result.response.text();
    expect(text).toContain("雪");
    expect(text).not.toMatch(/\[Zed error\]|private trace|"finish_reason":"stop"/);
    expect(chunks(text).some(chunk => chunk.error)).toBe(true);
    expect(records.usage).toMatchObject([{ status: "error", tokens: { ...usage, cached_tokens: 4 } }]);
    expect(records.details.at(-1).status).not.toBe("success");
    expect(onStreamFailed).toHaveBeenCalledWith(expect.objectContaining({ status: outcome === "failed" ? 429 : 502 }));
    expect(proxyAwareFetch).toHaveBeenCalledTimes(3);
  });

  it("returns an initial failed status as HTTP and cancels the unread response without a second attempt", async () => {
    const cancel = vi.fn();
    const source = new ReadableStream({ start(controller) {
      controller.enqueue(encoder.encode(event({ status: { failed: { status_code: 503, message: "busy", debug: "private trace" } } })));
    }, cancel });
    zedFixture(new Response(source, { headers: { "content-type": "text/event-stream", "retry-after": "38" } }));
    const { response } = await new ZedExecutor().execute({ model: zedModel, body: { messages: [user] }, credentials: credentials() });
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("38");
    expect(await response.json()).toMatchObject({ error: { message: "busy" } });
    expect(cancel).toHaveBeenCalledOnce();
    expect(source.locked).toBe(false);
  });

  it.each(["advisory", "incurred", "veto"])("will not repeat a POST after %s evidence", async reason => {
    const original = reason === "advisory" ? lines([start, delta, finish, stop, ended]) : Response.json({
      error: { message: "expired" }, ...(reason === "incurred" ? { event: delta.event } : {}),
    }, { status: 401 });
    original.headers.set("x-zed-outdated-token", "1");
    if (reason === "veto") original.headers.set("x-should-retry", "false");
    zedFixture(original);
    const { response } = await new ZedExecutor().execute({ model: zedModel, body: { messages: [user] }, credentials: credentials() });
    expect(response.status).toBe(reason === "advisory" ? 200 : 401);
    if (reason === "advisory") expect(await response.text()).toContain("雪");
    else await response.body.cancel();
    expect(proxyAwareFetch).toHaveBeenCalledTimes(3);
  });

  it("respects disabled inference retries even on a complete 401 challenge", async () => {
    zedFixture(Response.json({ error: "Expired" }, { status: 401 }));
    const { response } = await new ZedExecutor().execute({ model: zedModel, body: { messages: [user] }, credentials: credentials(),
      attemptBudget: { expired: () => false, canRetry: () => false } });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Expired" });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(3);
  });

  it("cancels a pending initial read with the caller's ordinary Error", async () => {
    const started = Promise.withResolvers();
    const cancel = vi.fn();
    const source = new ReadableStream({ pull() { started.resolve(); }, cancel }, { highWaterMark: 0 });
    zedFixture(new Response(source));
    const caller = new AbortController();
    const pending = new ZedExecutor().execute({ model: zedModel, body: { messages: [user] }, credentials: credentials(), signal: caller.signal });
    await started.promise;
    const reason = new Error("caller stopped");
    caller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(cancel).toHaveBeenCalledExactlyOnceWith(reason);
    expect(source.locked).toBe(false);
  });
});

const ollama = { model: "gemma4:31b", done: true, done_reason: "stop", message: { role: "assistant", content: "雪", thinking: "plan" },
  prompt_eval_count: "11", prompt_eval_cached_count: "7", eval_count: "3" };

describe("native Ollama local and cloud wires", () => {
  it.each([["ollama", false, "application/json"], ["ollama-local", true, "application/json"],
    ["ollama-local", false, "application/ndjson"], ["ollama", true, "application/x-ndjson"]])(
    "%s stream=%s on %s keeps actual content, prior thinking and cache-inclusive accounting", async (provider, stream, type) => {
      proxyAwareFetch.mockResolvedValueOnce(type === "application/json" ? new Response(JSON.stringify(ollama, null, 2), { headers: { "content-type": type } }) : lines([ollama], type));
      const result = await request(provider, ollama.model, {
        stream, think: false, response_format: { type: "json_object" }, seed: 0, stop: "END", max_completion_tokens: 11,
        messages: [user, { role: "assistant", reasoning_content: "prior thought", content: "prior result" }, user],
      });
      expect(sent()).toMatchObject({ stream, format: "json", think: false, options: { seed: 0, stop: ["END"], num_predict: 11 } });
      expect(sent().messages[1]).toEqual({ role: "assistant", thinking: "prior thought", content: "prior result" });
      expect(result.success).toBe(true);
      const wire = await result.response.text();
      const converted = stream ? chunks(wire) : [JSON.parse(wire)];
      expect(converted.map(chunk => chunk.choices[0].delta || chunk.choices[0].message)).toContainEqual(expect.objectContaining({ content: "雪", reasoning_content: "plan" }));
      expect(converted.at(-1).usage).toMatchObject({ ...usage, prompt_tokens_details: { cached_tokens: 7 } });
      expect(records.usage).toMatchObject([{ tokens: { ...usage, cached_tokens: 7 } }]);
    });

  it.each([false, true])("keeps local Chat JSON from a compatible relay (stream=%s)", async stream => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json(completion));
    const result = await request("ollama-local", "local-model", { stream, messages: [user] });
    const wire = await result.response.text();
    expect(wire).toContain("answer");
    expect(records.usage).toMatchObject([{ tokens: usage }]);
  });

  it.each([false, undefined, "true"])("rejects a native JSON reply without a true terminal (done=%s) without replay", async done => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ ...ollama, done }));
    const result = await request("ollama-local", ollama.model, { messages: [user] });
    expect(result.status).toBe(502);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(await result.response.text()).not.toContain("雪");
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("keeps parallel calls distinct on repeated indices and doesn't turn a length terminal into a tool success", async () => {
    const call = name => ({ id: `id-${name}`, function: { index: 0, name, arguments: { name } } });
    proxyAwareFetch.mockResolvedValueOnce(lines([
      { done: false, message: { tool_calls: [call("one")] } },
      { ...ollama, message: { tool_calls: [call("two")] }, done_reason: "length" },
    ]));
    const result = await request("ollama-local", ollama.model, { messages: [user] });
    const choice = (await result.response.json()).choices[0];
    expect(choice.finish_reason).toBe("length");
    expect(choice.message.tool_calls.map(call => call.id)).toEqual(["id-one", "id-two"]);
  });

  it("retains IDs, empty replies, errors and the right name for IDs reused in a later turn", () => {
    const call = name => ({ ...tool("same"), function: { name, arguments: "{}" } });
    const body = { messages: [user, { role: "assistant", tool_calls: [call("read"), tool("other")] },
      { role: "tool", tool_call_id: "same", content: "" }, { role: "tool", tool_call_id: "other", status: "error", content: "denied" },
      { role: "assistant", tool_calls: [call("write")] }, { role: "tool", tool_call_id: "same", content: "OK" }] };
    const result = translateRequest(F.OPENAI, F.OLLAMA, ollama.model, body, true, null, "ollama");
    expect(result.messages[1].tool_calls.map(tc => [tc.id, tc.function.index])).toEqual([["same", 0], ["other", 1]]);
    expect(result.messages.filter(msg => msg.role === "tool")).toMatchObject([
      { tool_name: "read", tool_call_id: "same", content: "" }, { tool_name: "read", tool_call_id: "other", content: "[tool_error] denied" },
      { tool_name: "write", tool_call_id: "same", content: "OK" },
    ]);
  });

  it.each([{ eval_count: "4" }, { message: { role: "assistant", thinking: "unfinished" } }, { message: { role: "assistant", tool_calls: [tool("one")] } }])(
    "does not resubmit HTTP 503 after native work %j", async evidence => {
      const executor = new OllamaLocalExecutor();
      executor.config = { ...executor.config, retry: { 503: { attempts: 1, delayMs: 0 } } };
      proxyAwareFetch.mockResolvedValueOnce(Response.json({ error: "busy", ...evidence }, { status: 503 }));
      const { response } = await executor.execute({ model: ollama.model, credentials: credentials(), body: { messages: [user] } });
      expect(retryVetoResponses.has(response)).toBe(true);
      expect(await response.json()).toMatchObject(evidence);
      expect(proxyAwareFetch).toHaveBeenCalledOnce();
    });
});

const grokModel = "grok-4.7";
const grokFunction = (name, strict) => ({ type: "function", name, strict, parameters: { type: "object", properties: { metadata: { type: "string" } } } });

describe("Grok CLI subscription wire", () => {
  it("keeps per-account turn counters separate without changing the sender's conversation ID", async () => {
    const executor = new GrokCliExecutor();
    proxyAwareFetch.mockImplementation(async () => sse("data: [DONE]\n\n"));
    const turn = async connectionId => {
      const result = await executor.execute({ model: grokModel, credentials: { ...credentials(), connectionId },
        body: { metadata: { session_id: "same-session" }, input: [user] } });
      await result.response.body.cancel();
      expect(result.headers["x-grok-conv-id"]).toBe("same-session");
      return result.headers["x-grok-turn-idx"];
    };
    expect(await Promise.all([turn("A"), turn("B"), turn("A"), turn("B")])).toEqual(["1", "1", "2", "2"]);
  });
  it("uses metadata locally, promotes incremental declarations and narrows allowed tools without mutating caller history", async () => {
    const body = { metadata: { session_id: "thread-abc" }, max_output_tokens: 73, reasoning: { effort: "low" }, include: [],
      tools: [grokFunction("existing", false), { type: "web_search" }],
      input: [user, { type: "additional_tools", tools: [grokFunction("existing", true), { type: "custom", name: "raw", format: { type: "text" } }] },
        { type: "web_search_call", status: "completed" }, { type: "message", role: "user", content: "again" }],
      tool_choice: { type: "allowed_tools", mode: "required", tools: [{ type: "function", name: "existing" }, { type: "custom", name: "raw" }] },
      parallel_tool_calls: false };
    const before = structuredClone(body);
    proxyAwareFetch.mockResolvedValueOnce(sse("data: [DONE]\n\n"));
    const result = await new GrokCliExecutor().execute({ model: grokModel, body, stream: true, credentials: credentials() });
    expect(result.headers["x-grok-conv-id"]).toBe("thread-abc");
    const wire = sent();
    expect(wire).not.toHaveProperty("metadata");
    expect(wire.input).toEqual([user, body.input.at(-1)]);
    expect(wire.tools).toMatchObject([grokFunction("existing", true), { type: "function", name: "raw", parameters: { required: ["input"] } }]);
    expect(wire.tools[1]).not.toHaveProperty("format");
    expect(wire).toMatchObject({ parallel_tool_calls: false, tool_choice: "required", max_output_tokens: 73, reasoning: { effort: "low" } });
    expect(body).toEqual(before);
    await result.response.body.cancel();
  });

  it("keeps tool failures, typed media and call identity behind all parallel replies", () => {
    const image = { type: "input_image", image_url: "data:image/png;base64,AAAA" };
    const body = { input: [user, ...["x", "y"].map(call_id => ({ type: "function_call", call_id, name: "read", arguments: "{}" })),
      { type: "function_call_output", call_id: "x", output: [image] },
      { type: "function_call_output", call_id: "y", is_error: true, output: "denied" }, user], parallel_tool_calls: false };
    const out = new GrokCliExecutor().transformRequest(grokModel, body, true, credentials());
    expect(out.input.slice(3)).toEqual([
      { type: "function_call_output", call_id: "x", output: "" },
      { type: "function_call_output", call_id: "y", output: "[tool_error] denied" },
      { type: "message", role: "user", content: [image] }, user,
    ]);
    expect(out).not.toHaveProperty("parallel_tool_calls");
  });

  it("rejects conflicting incremental names rather than retyping or broadening the choice", async () => {
    await expect(new GrokCliExecutor().execute({ model: grokModel, credentials: credentials(), body: {
      input: [user, { type: "additional_tools", tools: [{ type: "custom", name: "read" }] }], tools: [grokFunction("read", true)],
    } })).rejects.toMatchObject({ code: "unsupported_parameter" });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it.each([false, true])("classifies only the complete Grok prompt refusal as request-scoped (nested=%s)", async nested => {
    const refusal = { code: "permission-denied", message: "I’m sorry, I can’t help with that request." };
    const body = nested ? { error: refusal } : { code: refusal.code, error: refusal.message };
    const parse = (provider, value) => parseUpstreamError(Response.json(value, { status: 403 }), provider);
    const executor = new GrokCliExecutor();
    expect(await parse(executor, body)).toMatchObject({ statusCode: 403, requestScoped: true, noReplay: true, code: "upstream_request_blocked" });
    expect((await parse({ provider: "openai" }, body)).requestScoped).not.toBe(true);
    expect((await parse(executor, { code: refusal.code, error: "Access to the chat endpoint is denied" })).requestScoped).not.toBe(true);
    expect((await parse(executor, { code: refusal.code, error: "Rejected: " + refusal.message })).requestScoped).not.toBe(true);
  });

  it("omits top-level metadata but keeps a schema field named metadata on native Responses", async () => {
    const response = { object: "response", id: "resp_wire", status: "completed", output: [
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] },
    ], usage: { input_tokens: 11, output_tokens: 3, total_tokens: 14 } };
    proxyAwareFetch.mockResolvedValueOnce(sse(event({ type: "response.completed", response })));
    const result = await request("grok-cli", grokModel, {
      metadata: {}, input: [user, { type: "additional_tools", tools: [grokFunction("read", false)] }],
    }, F.OPENAI_RESPONSES);
    expect(result.success).toBe(true);
    expect(sent()).not.toHaveProperty("metadata");
    expect(sent().tools).toEqual([grokFunction("read", false)]);
    expect(sent().input).toEqual([user]);
  });

  it("does not refresh or repeat a refused turn when a refresh token exists", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ code: "permission-denied", error: "I'm sorry, I can't help with that request." }, { status: 403 }));
    const result = await request("grok-cli", grokModel, { input: [user] }, F.OPENAI_RESPONSES, { credentials: { ...credentials(), refreshToken: "unused-test-value" } });
    expect(result.status).toBe(403);
    expect(result.diagnostics).toMatchObject({ requestScoped: true, noReplay: true });
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("leaves a real quota deadline with the router without an early fixed-delay retry", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ error: "busy" }, { status: 429, headers: { "retry-after": "90" } }));
    const executor = new GrokCliExecutor();
    executor.config = { ...executor.config, retry: { 429: { attempts: 1, delayMs: 0 } } };
    const result = await executor.execute({ model: grokModel, body: { input: [user] }, credentials: credentials() });
    expect(result.skipAccountRetry).toBe(true);
    expect(result.response.headers.get("retry-after")).toBe("90");
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("keeps actual usage and the retry veto on a failed Responses terminal for a JSON client", async () => {
    const failed = { type: "response.failed", response: { id: "resp_failure", status: "failed", error: { code: "rate_limit_exceeded", status: 429, message: "limit" },
      usage: { input_tokens: 11, output_tokens: 3, total_tokens: 14 } } };
    proxyAwareFetch.mockResolvedValueOnce(sse(event({ type: "response.created", response: { id: "resp_failure", status: "in_progress" } }) + event(failed)));
    const result = await request("grok-cli", grokModel, { input: [user] }, F.OPENAI_RESPONSES);
    expect(result.status).toBe(429);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(records.usage).toMatchObject([{ status: "error", tokens: usage }]);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });
});
