import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { _resetGrokCliTurnStore, GrokCliExecutor } from "../../open-sse/executors/grok-cli.js";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { parseUpstreamError } from "../../open-sse/utils/error.js";
import { checkFallbackError } from "../../open-sse/services/accountFallback.js";

const receipts = vi.hoisted(() => []);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestUsage: async () => {}, saveRequestDetail: async () => {},
  enqueueRequestUsage: async value => { receipts.push(value); return { accepted: true, eventId: value.eventId }; },
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {}, appendProviderChunk() {}, appendConvertedChunk() {}, appendOpenAIChunk() {},
}) }));

const model = "grok-4.7";
const user = { role: "user", content: "Check" };
const incoming = { input_tokens: 11, output_tokens: 3, total_tokens: 14, input_tokens_details: { cached_tokens: 5 } };
const measured = { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 };
const reasoning = { type: "reasoning", summary: [{ type: "summary_text", text: "Not a final answer" }] };
const answer = { type: "message", role: "assistant", content: [{ type: "output_text", text: "Answer" }] };
const call = (name, args, id = "call_1") => ({ type: "function_call", call_id: id, name, arguments: args, status: "completed" });
const fn = name => ({ type: "function", name, parameters: { type: "object" } });
const response = (output, patch) => ({ id: "resp_fixture", object: "response", status: "completed", output, usage: incoming, ...patch });
const completed = (output, patch) => ({ type: "response.completed", response: response(output, patch) });
const event = value => `data: ${JSON.stringify(value)}\n\n`;
const sse = (...events) => new Response(events.map(event).join(""), { headers: { "content-type": "text/event-stream" } });
const wire = () => JSON.parse(proxyAwareFetch.mock.calls.at(-1)[1].body);
const frames = text => text.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
const onStreamFailed = vi.fn();
const onRequestSuccess = vi.fn();

async function request(upstream, params = {}, format = F.OPENAI_RESPONSES) {
  const native = format === F.OPENAI_RESPONSES;
  const body = { model, stream: false, ...(native ? { input: [user] } : { messages: [user] }), ...params };
  const previous = structuredClone(body);
  proxyAwareFetch.mockResolvedValueOnce(upstream);
  const result = await handleChatCore({ body, sourceFormatOverride: format, modelInfo: { provider: "grok-cli", model },
    credentials: { accessToken: "fixture", connectionId: "fixture-account" }, connectionId: "fixture-account",
    onStreamFailed, onRequestSuccess,
    clientRawRequest: { body, endpoint: native ? "/v1/responses" : format === F.CLAUDE ? "/v1/messages" : "/v1/chat/completions", headers: {} },
  });
  expect(body).toEqual(previous);
  return result;
}

beforeEach(() => {
  receipts.length = 0;
  onStreamFailed.mockClear(); onRequestSuccess.mockClear();
  proxyAwareFetch.mockReset().mockImplementation(() => { throw new Error("Unexpected request"); });
});
afterEach(() => { _resetGrokCliTurnStore(); });

function failureReceipt() {
  expect(receipts).toMatchObject([{ status: "error", tokens: measured }]);
  expect(onRequestSuccess).not.toHaveBeenCalled();
  expect(proxyAwareFetch).toHaveBeenCalledOnce();
}

describe("Grok CLI HTTP response outcome", () => {
  it.each([
    [{ type: "error", code: "invalid-argument", error: "Rejected value: 'quota exceeded'" }, 400, "invalid-argument"],
    [{ type: "error", status_code: "422", error: { message: "Invalid property" } }, 422, "invalid_argument"],
    [{ type: "error", code: "unauthenticated:bad-credentials", message: "Credential rejected" }, 401, "unauthenticated:bad-credentials"],
    [{ type: "response.failed", code: "resource-exhausted", response: { status: "failed", error: { type: "invalid_request_error", message: "No capacity" } } }, 429, "resource-exhausted"],
    [{ type: "response.failed", response: { status: "failed", error: { code: "unavailable", message: "Capacity unavailable" } } }, 503, "unavailable"],
    [{ type: "error", code: "200", message: "Invalid quoted data: quota exceeded", instructions: "401" }, 502, "bad_gateway"],
  ])("maps only structured error evidence in %j", async (error, status, code) => {
    const result = await request(sse({ ...error, usage: incoming }), {}, F.OPENAI);
    expect(result.status).toBe(status);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect((await result.response.json()).error).toMatchObject({ code });
    failureReceipt();
  });

  it.each(["", JSON.stringify({ type: "error", code: "invalid-argument" }), JSON.stringify({ error: "Input said quota exceeded" })])(
    "classifies bare HTTP validation as a request fault without a health penalty (%s)", async text => {
      const diagnostic = await parseUpstreamError(new Response(text, { status: 400 }), new GrokCliExecutor());
      expect(diagnostic).toMatchObject({ statusCode: 400, type: "invalid_request_error", code: "invalid_argument" });
      expect(checkFallbackError(400, diagnostic)).toEqual({ shouldFallback: false, cooldownMs: 0 });
    });

  it.each([false, true])("distinguishes empty EOF from lost terminal and never retries (frames=%s)", async hasData => {
    const result = await request(hasData ? sse({ type: "response.created", response: { status: "in_progress", usage: incoming } }) : sse());
    expect(result.status).toBe(502);
    expect(result.diagnostics).toMatchObject({ code: hasData ? "stream_disconnected" : "empty_stream", requestScoped: true });
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    if (hasData) failureReceipt();
    else expect(receipts).toEqual([]);
  });

  it.each([F.OPENAI, F.OPENAI_RESPONSES, F.CLAUDE])("returns the real max-token terminal, even without visible text: %s", async format => {
    const partial = response([reasoning], { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } });
    const result = await request(sse({ type: "response.incomplete", response: partial }),
      format === F.OPENAI_RESPONSES ? { max_output_tokens: 1 } : { max_tokens: 1 }, format);
    expect(result.success).toBe(true);
    const json = await result.response.json();
    if (format === F.OPENAI_RESPONSES) expect(json).toMatchObject({ status: "incomplete", incomplete_details: partial.incomplete_details });
    else if (format === F.CLAUDE) expect(json.stop_reason).toBe("max_tokens");
    else expect(json.choices[0]).toMatchObject({ finish_reason: "length" });
    expect(wire().max_output_tokens).toBe(1);
    expect(receipts).toMatchObject([{ status: "ok", tokens: measured }]);
  });

  it("retains a same-response companion receipt when the initial error has no code", async () => {
    const error = { message: "Rejected request" };
    const result = await request(sse({ type: "error", ...error, status: 400, response_id: "resp_fixture" },
      { type: "response.failed", response: response([], { status: "failed", error }) }));
    expect(result).toMatchObject({ status: 400, diagnostics: { code: "invalid_argument" } });
    failureReceipt();
  });

  it.each([false, true])("returns a partial tool as a token stop, not an executable empty tool (stream=%s)", async stream => {
    const partial = response([call("read", '{"path":')], { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } });
    const result = await request(sse({ type: "response.incomplete", response: partial }), { stream }, F.CLAUDE);
    expect(result.success).toBe(true);
    const data = stream ? frames(await result.response.text()) : [await result.response.json()];
    expect(JSON.stringify(data)).not.toContain('"type":"tool_use"');
    expect(JSON.stringify(data)).toContain('"stop_reason":"max_tokens"');
    expect(receipts).toMatchObject([{ status: "ok", tokens: measured }]);
  });

  it("accepts a Claude custom tool with an ordinary input schema instead of enforcing freeform syntax by name", async () => {
    const result = await request(sse(completed([call("apply_patch", '{"path":"record"}')])), {
      tools: [{ type: "custom", name: "apply_patch", input_schema: { type: "object", properties: { path: { type: "string" } } } }],
      messages: [{ role: "assistant", content: [{ type: "tool_use", id: "previous", name: "apply_patch", input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "previous", is_error: true, content: "Denied" }] }],
    }, F.CLAUDE);
    expect(wire().input.at(-1)).toMatchObject({ call_id: "previous", output: "[tool_error] Denied" });
    expect((await result.response.json()).content.at(-1)).toMatchObject({ type: "tool_use", name: "apply_patch", input: { path: "record" } });
  });

  it.each([false, true])("rejects reasoning-only success after receiving its usage trailer (stream=%s)", async stream => {
    const terminal = completed([reasoning], { usage: { input_tokens: 11 } });
    const result = await request(sse(terminal, { type: "response.usage", response_id: "resp_fixture", usage: { output_tokens: 3, total_tokens: 14 } }), { stream });
    if (stream) {
      const events = frames(await result.response.text());
      expect(events.at(-1)).toMatchObject({ type: "response.failed", response: { status: "failed", error: { code: "empty_response" } } });
      expect(events.some(item => item.type === "response.completed")).toBe(false);
      expect(onStreamFailed).not.toHaveBeenCalled();
    } else expect(result).toMatchObject({ status: 502, diagnostics: { code: "empty_response" } });
    failureReceipt();
  });

  it.each(["sse", "json", "stream"])('preserves real usage when the native freeform wrapper is invalid (%s)', async mode => {
    const item = call("apply_patch", "{}");
    const upstream = mode === "json" ? Response.json(response([item])) : sse(
      { type: "response.output_item.done", item, output_index: 0 }, completed([item]));
    const result = await request(upstream, { stream: mode === "stream", tools: [{ type: "custom", name: "apply_patch" }] });
    if (mode === "stream") {
      const events = frames(await result.response.text());
      expect(events.map(item => item.type)).toEqual(["response.failed"]);
      expect(events[0].response.error.code).toBe("malformed_function_call");
    } else expect(result).toMatchObject({ status: 502, diagnostics: { code: "malformed_function_call" } });
    failureReceipt();
  });

  it("accepts ordinary functions named like freeform tools and recovers completed items on response.done", async () => {
    const item = call("apply_patch", "{}");
    const result = await request(sse({ type: "response.output_item.done", output_index: 0, item },
      { type: "response.done", response: response([]) }), { tools: [fn("apply_patch")] });
    expect((await result.response.json()).output).toEqual([item]);
    expect(receipts).toMatchObject([{ status: "ok", tokens: measured }]);
  });

  it("blocks a repeated execution ID and allows a fresh ID with identical arguments", async () => {
    const previous = call("read", '{"file":"one"}');
    const body = { tools: [fn("read")], input: [user, previous, { type: "function_call_output", call_id: previous.call_id, output: "no", status: "failed" }] };
    const failed = await request(sse(completed([previous])), body);
    expect(failed).toMatchObject({ status: 502, diagnostics: { code: "malformed_function_call" } });
    expect(wire().input.at(-1)).toMatchObject({ output: "[tool_error] no" });
    failureReceipt();
    const next = { ...previous, call_id: "call_next" };
    const ok = await request(sse(completed([next])), body);
    expect((await ok.response.json()).output).toEqual([next]);
  });

  it("does not record a clean EOF after generated output as a successful stream", async () => {
    const result = await request(sse({ type: "response.output_text.delta", delta: "partial", usage: incoming }), { stream: true });
    const events = frames(await result.response.text());
    expect(events.at(-1)).toMatchObject({ type: "response.failed", response: { error: { code: "stream_disconnected" } } });
    failureReceipt();
    expect(onStreamFailed).not.toHaveBeenCalled();
  });

  it("cancels the upstream reader and records the measured aborted stream once", async () => {
    const cancel = vi.fn();
    const upstream = new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(event({ type: "response.output_text.delta", delta: "partial", usage: incoming })));
    }, cancel });
    const result = await request(new Response(upstream, { headers: { "content-type": "text/event-stream" } }), { stream: true });
    const reader = result.response.body.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("partial");
    await reader.cancel(new Error("caller closed"));
    await vi.waitFor(() => { expect(cancel).toHaveBeenCalledOnce(); expect(receipts).toMatchObject([{ status: "aborted", tokens: measured }]); });
    expect(onRequestSuccess).not.toHaveBeenCalled();
    expect(onStreamFailed).not.toHaveBeenCalled();
  });
});

describe("Grok CLI tool and history wire", () => {
  it.each([false, true])("scopes the web_search client function alias to the actual request (stream=%s)", async stream => {
    const alias = "clientfn_web_search_2";
    const tools = [fn("web_search"), fn("clientfn_web_search")];
    const input = [user, call("web_search", "{}", "old"), { type: "function_call_output", call_id: "old", output: "none" }];
    const item = call(alias, '{"q":"one"}');
    const result = await request(sse({ type: "response.output_item.done", output_index: 0, item }, completed([item])),
      { stream, tools, input, tool_choice: { type: "function", name: "web_search" } });
    const sent = wire();
    expect(sent.tools.map(tool => tool.name)).toEqual([alias, "clientfn_web_search"]);
    expect(sent.tool_choice).toEqual({ type: "function", name: alias });
    expect(sent.input[1].name).toBe(alias);
    expect(sent.parallel_tool_calls).toBe(false);
    const out = stream ? frames(await result.response.text()) : [{ response: await result.response.json() }];
    expect(out.at(-1).response.output[0]).toMatchObject({ ...item, name: "web_search" });
    if (stream) expect(out[0].item.name).toBe("web_search");
    const unrelated = await request(sse(completed([item])), { tools: [fn(alias)] });
    expect((await unrelated.response.json()).output[0].name).toBe(alias);
  });

  it("does not turn a hosted allowlist into permission to invoke adjacent local functions", async () => {
    await request(sse(completed([answer])), { tools: [fn("write"), { type: "web_search" }],
      tool_choice: { type: "allowed_tools", mode: "required", tools: [{ type: "web_search" }] } });
    expect(wire().tools).toEqual([{ type: "web_search" }]);
    expect(wire().tool_choice).toBe("required");
  });

  it("preserves parameterless function history and does not double-wrap freeform arguments", async () => {
    const input = [user, call("first", " \n ", "blank"),
      { type: "custom_tool_call", call_id: "wrapped", name: "edit", arguments: '{"input":"raw"}' },
      { type: "custom_tool_call", call_id: "text", name: "edit", input: '{"input":"raw"}' }];
    await request(sse(completed([answer])), { input });
    expect(wire().input.slice(1).map(item => JSON.parse(item.arguments))).toEqual([{}, { input: "raw" }, { input: '{"input":"raw"}' }]);
  });

  it("accepts a cache key but rejects unsupported TTLs before a Chat pivot can silently drop them", async () => {
    const body = { prompt_cache_key: "caller", prompt_cache_retention: null };
    await request(sse(completed([answer])), body, F.OPENAI);
    expect(wire().prompt_cache_key).toBe("caller");
    const invalid = await request(sse(completed([answer])), { ...body, prompt_cache_options: { ttl: "30m" } }, F.OPENAI);
    expect(invalid).toMatchObject({ status: 400, diagnostics: { param: "prompt_cache_options", code: "unsupported_parameter" } });
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each(["web_search", "image_generation"])("narrows a forced hosted %s to precisely its own declaration", async type => {
    const search = { type, filters: { allowed_domains: ["example.test"] }, user_location: { city: "London" } };
    const selected = type === "web_search" ? search : { type, action: "generate" };
    const tool = type === "web_search" ? { ...selected, search_context_size: "low", external_web_access: true } : selected;
    await request(sse(completed([answer])), { tools: [fn("web_search"), tool, fn("read")], tool_choice: { type }, parallel_tool_calls: true });
    expect(wire()).toMatchObject({ tool_choice: "required", parallel_tool_calls: true });
    expect(wire().tools).toEqual([selected]);
  });

  it("keeps root constraints while narrowing nullable and constraint-only parameter unions to objects", async () => {
    const crop = { type: "object", oneOf: [{ required: ["size"] }, { required: ["radius"] }], properties: { size: { type: "string" } }, additionalProperties: false };
    await request(sse(completed([answer])), { tools: [{ ...fn("crop"), parameters: crop },
      { ...fn("update"), strict: true, parameters: { oneOf: [{ type: "object", required: ["action"] }, { type: "null" }] } }] });
    expect(wire().tools).toEqual([
      { ...fn("crop"), parameters: { ...crop, oneOf: crop.oneOf.map(branch => ({ ...branch, type: "object" })) } },
      { ...fn("update"), strict: true, parameters: { type: "object", required: ["action"] } },
    ]);
  });

  it("keeps only public agent context as a user turn, not a system instruction or opaque text", async () => {
    await request(sse(completed([answer])), { input: [user, { type: "agent_message", role: "system", author: "worker", content: [
      { type: "input_text", text: "Visible" }, { type: "encrypted_content", encrypted_content: "private" },
    ] }] });
    expect(wire().input[1]).toEqual({ type: "message", role: "user", content: [
      { type: "input_text", text: "Sender: worker" }, { type: "input_text", text: "Visible" },
    ] });
  });

  it.each([
    [{ tools: [{ type: "web_search", external_web_access: false }] }, "tools.0.external_web_access"],
    [{ tools: Array.from({ length: 201 }, (_, i) => fn(`tool_${i}`)) }, "tools"],
    [{ input: [user, { type: "agent_message", content: [{ type: "encrypted_content", encrypted_content: "private" }] }] }, "input.1.content"],
    [{ input: [user, call("read", "{broken")] }, "input.1.arguments"],
    [{ input: [user, { ...call("read", "{}"), status: "incomplete" }] }, "input.1.status"],
    [{ tools: [fn("read")], tool_choice: { type: "custom", name: "read" } }, "tool_choice"],
    [{ tools: [fn("web_search")], tool_choice: { type: "web_search" } }, "tool_choice"],
    [{ input: [user, call("read", "{}"), call("write", "{}")] }, "input.2.call_id"],
    [{ input: [user, call("read", "{}"), { type: "function_call_output", call_id: "call_1", status: "in_progress" }] }, "input.2.status"],
    [{ prompt_cache_options: { ttl: "12h" } }, "prompt_cache_options"],
    [{ prompt_cache_retention: "24h" }, "prompt_cache_retention"],
  ])("fails an unrepresentable input before any provider call (%#)", async (data, param) => {
    const result = await request(sse(completed([answer])), data);
    expect(result).toMatchObject({ status: 400, diagnostics: { code: "unsupported_parameter", param } });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });
});
