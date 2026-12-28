import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Exercise the versioned endpoint, key checks, limiter, bounded decoder,
// routing, translators and executors. Only storage and the HTTP edge are fake.
const io = vi.hoisted(() => ({
  send: vi.fn(), validate: vi.fn(async key => key === "fixture"),
  detail: vi.fn(async () => {}), accept: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
  unexpected: vi.fn(() => { throw new Error("Unexpected external I/O"); }),
}));
vi.mock("@/lib/localDb", () => {
  const connection = provider => ({ id: `fixture-${provider}`, provider, apiKey: "offline", authType: "apikey", isActive: true, providerSpecificData: {} });
  return {
    getSettings: async () => ({ requireApiKey: true, quotaAwareSelection: false, fallbackStrategy: "fill-first" }),
    isApiKeyRequired: settings => settings.requireApiKey, validateApiKey: io.validate,
    getProviderConnections: async ({ provider } = {}) => [connection(provider)],
    getProviderConnectionById: async id => connection(id.slice("fixture-".length)), updateProviderConnection: async () => null,
    getProxyPools: async () => [], getProviderNodes: async () => [], getModelAliases: async () => ({}), getComboByName: async () => null,
  };
});
vi.mock("@/lib/db/driver.js", () => ({ getAdapter: io.unexpected, getAdapterSync: io.unexpected }));
vi.mock("@/lib/db/repos/aliasRepo.js", () => ({ getCustomModels: async () => [] }));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledByProvider: async () => [] }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: async () => ({}), pickProxyPoolId: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(), appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: io.detail, saveRequestUsage: io.unexpected, enqueueRequestUsage: io.accept,
}));
vi.mock("open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("@/lib/pxpipe/loader.js", () => ({ getTransform: async () => null }));
vi.mock("@/lib/pxpipe/events.js", () => ({ appendPxpipeEvent() {} }));
vi.mock("@/sse/utils/logger.js", () => ({
  debug() {}, info() {}, warn() {}, error() {}, line() {}, errorLine() {},
  nextTag: () => "", tagForSession: () => "", fmtThink: () => "auto", maskKey: () => "offline",
}));
vi.mock("open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
  appendProviderChunk() {}, appendConvertedChunk() {}, appendOpenAIChunk() {}, flush() {},
}) }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.send }));

import { POST } from "@/app/api/v1/api/chat/route.js";
import { consume, rateLimitKey, resetRateLimiter, RATE_LIMIT_BURST, RATE_LIMIT_RPM } from "@/lib/rateLimit/v1Limiter.js";

const model = "ollama-local/gemma4:31b";
const user = { role: "user", content: "Hello" };
const counts = { prompt_eval_count: 19, prompt_eval_cached_count: 12, eval_count: 3 };
const call = (id, index, name) => ({ id, type: "function", function: { index, name, arguments: { count: 0, enabled: false } } });
const reply = { model: "gemma4:31b", message: { role: "assistant", content: "last", thinking: "step" }, done: true, done_reason: "stop", ...counts };
const sent = () => JSON.parse(io.send.mock.calls[0][1].body);
function request(body, headers, signal) {
  return new Request("http://localhost/v1/api/chat", { method: "POST", signal,
    headers: { "content-type": "application/json", authorization: "Bearer fixture", ...headers },
    body: Buffer.isBuffer(body) ? body : JSON.stringify({ model, messages: [user], ...body }),
  });
}
const records = async response => (await response.text()).trim().split("\n").map(line => JSON.parse(line));

beforeEach(() => {
  vi.clearAllMocks();
  resetRateLimiter();
  io.send.mockReset().mockImplementation(io.unexpected);
  vi.stubGlobal("fetch", io.unexpected);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetRateLimiter();
  expect(io.unexpected).not.toHaveBeenCalled();
});

describe("versioned Ollama chat admission and dispatch", () => {
  it("authenticates and spends the shared key budget before reading invalid compressed input", async () => {
    const bad = request(Buffer.from("invalid"), { authorization: "Bearer wrong", "content-encoding": "gzip" });
    const unauthorized = await POST(bad);
    expect(unauthorized.status).toBe(401);
    expect(await unauthorized.json()).toMatchObject({ error: "Invalid API key", request_id: unauthorized.headers.get("x-request-id") });
    expect(bad.bodyUsed).toBe(false);
    const key = rateLimitKey("fixture");
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    for (let i = 0; i < Math.min(RATE_LIMIT_BURST, RATE_LIMIT_RPM); i++) consume(key, now);
    const over = request(Buffer.from("invalid"), { "content-encoding": "gzip" });
    const limited = await POST(over);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await limited.json()).toMatchObject({ error: expect.stringMatching(/rate limit/i), code: "rate_limit_exceeded", request_id: limited.headers.get("x-request-id") });
    expect(over.bodyUsed).toBe(false);
    expect(io.send).not.toHaveBeenCalled();
  });

  it("defaults to NDJSON and preserves the final native message, reasoning, tools and receipt exactly once", async () => {
    const calls = [call("tool-a", 0, "read"), call("tool-b", 1, "inspect")];
    io.send.mockResolvedValueOnce(new Response([
      JSON.stringify({ message: { role: "assistant", content: "first ", thinking: "initial " }, done: false }),
      JSON.stringify({ ...reply, message: { ...reply.message, tool_calls: calls } }),
    ].join("\n"), { headers: { "content-type": "application/x-ndjson" } }));
    const response = await POST(request({ tools: calls.map(({ type, function: fn }) => ({ type, function: { name: fn.name,
      parameters: { type: "object", properties: {} } } })) }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/x-ndjson");
    expect(response.headers.get("x-ratelimit-remaining")).toBe(String(RATE_LIMIT_RPM - 1));
    const output = await records(response);
    expect(output.map(item => item.message?.content).join("")).toBe("first last");
    expect(output.map(item => item.message?.thinking).join("")).toBe("initial step");
    expect(output.filter(item => item.done)).toEqual([expect.objectContaining({ model, done_reason: "tool_calls", ...counts,
      message: { role: "assistant", content: "", tool_calls: calls } })]);
    expect(io.validate).toHaveBeenCalledOnce();
    expect(io.send).toHaveBeenCalledOnce();
    expect(sent()).toMatchObject({ stream: true, model: "gemma4:31b" });
    expect(io.accept).toHaveBeenCalledOnce();
    expect(io.accept.mock.calls[0][0]).toMatchObject({ endpoint: "/v1/api/chat", tokens: { prompt_tokens: 19, cached_tokens: 12, completion_tokens: 3 } });
    expect(io.detail.mock.calls.at(-1)[0]).toMatchObject({ status: "success", response: { content: "first last", thinking: "initial step" } });
  });

  it("decodes gzip once and round-trips stream:false, tool replies, schema, options and thinking over the native wire", async () => {
    const schema = { type: "object", properties: { answer: { type: "string" } } };
    const calls = [call("one", 0, "read"), call("two", 1, "inspect")];
    const body = { model, stream: false, format: schema, think: false, options: { temperature: 0, seed: 0, num_predict: 73, stop: ["END"] },
      messages: [user, { role: "assistant", content: "", thinking: "prior", tool_calls: calls },
        { role: "tool", tool_name: "inspect", content: "" }, { role: "tool", tool_call_id: "one", tool_name: "read", content: "data" }] };
    io.send.mockResolvedValueOnce(Response.json(reply));
    const response = await POST(request(gzipSync(JSON.stringify(body)), { "content-encoding": "gzip" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toMatchObject({ model, message: reply.message, done: true, done_reason: "stop", ...counts });
    expect(sent()).toMatchObject({ stream: false, format: schema, think: false, options: body.options, messages: [user, body.messages[1],
      { role: "tool", tool_call_id: "two", tool_name: "inspect", content: "" }, body.messages[3]] });
    expect(io.send).toHaveBeenCalledOnce();
    expect(io.accept).toHaveBeenCalledOnce();
  });

  it("takes the requested Chat usage trailer after null and zero preambles, including the final cache correction", async () => {
    const packet = (delta, finish_reason, usage) => ({ choices: [{ index: 0, delta, finish_reason }], usage });
    const final = { prompt_tokens: 19, completion_tokens: 3, total_tokens: 22, prompt_tokens_details: { cached_tokens: 12 } };
    const frames = [packet({ role: "assistant" }, null, null), packet({ content: "hello" }, null, { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }),
      packet({}, "stop", { prompt_tokens: 19, completion_tokens: 3 }), { choices: [], usage: final }];
    io.send.mockResolvedValueOnce(new Response(frames.map(item => `data: ${JSON.stringify(item)}\n\n`).join("") + "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } }));
    const response = await POST(request({ model: "openai/gpt-5.4" }));
    const output = await records(response);
    expect(output.at(-1)).toMatchObject({ done: true, ...counts });
    expect(sent()).toMatchObject({ stream: true, stream_options: { include_usage: true } });
    expect(io.send).toHaveBeenCalledOnce();
    expect(io.accept).toHaveBeenCalledOnce();
    expect(io.accept.mock.calls[0][0].tokens).toMatchObject({ prompt_tokens: 19, completion_tokens: 3, cached_tokens: 12 });
  });

  it("keeps typed text blocks in a nonstreaming Chat request and converts a provider SSE answer into one JSON object", async () => {
    const tool = call("todo", 0, "inspect");
    const frame = { choices: [{ index: 0, delta: { role: "assistant", content: "Hallo!", reasoning_content: "thought",
      tool_calls: [{ id: tool.id, index: 0, type: tool.type, function: { name: "inspect", arguments: JSON.stringify(tool.function.arguments) } }] }, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 19, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 12 } } };
    io.send.mockResolvedValueOnce(new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } }));
    const response = await POST(request({ model: "openai/gpt-5.4", stream: false, max_tokens: 512,
      messages: [{ role: "user", content: [{ type: "text", text: "Hallo!" }] }] }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ...counts, message: { role: "assistant", content: "Hallo!", thinking: "thought", tool_calls: [tool] }, done: true });
    // This provider forces SSE, independently of the downstream JSON mode.
    expect(sent()).toMatchObject({ stream: true, stream_options: { include_usage: true }, messages: [{ role: "user", content: "Hallo!" }] });
    expect(io.send).toHaveBeenCalledOnce();
    expect(io.accept).toHaveBeenCalledOnce();
  });

  it("keeps the Fabric-style typed prompt intact on a Messages destination and returns Ollama JSON", async () => {
    const model = "anthropic/claude-sonnet-4-6";
    io.send.mockResolvedValueOnce(Response.json({ type: "message", role: "assistant", model: "claude-sonnet-4-6", id: "msg_fixture",
      content: [{ type: "text", text: "Hallo!" }], stop_reason: "end_turn", usage: { input_tokens: 153, output_tokens: 93 } }));
    const response = await POST(request({ model, temperature: 0.7, max_tokens: 4096, stream: false,
      messages: [{ role: "user", content: [{ type: "text", text: "Reply in German. Hi" }] }] }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ model, message: { role: "assistant", content: "Hallo!" }, done: true,
      prompt_eval_count: 153, eval_count: 93 });
    expect(io.send).toHaveBeenCalledOnce();
    const message = sent().messages.find(item => item.role === "user");
    expect(typeof message.content === "string" ? message.content : message.content[0].text).toBe("Reply in German. Hi");
    expect(sent().max_tokens).toBe(4096);
  });

  it("preserves native inline images, including an image-only user turn", async () => {
    const images = ["iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAwMCAO+jR2QAAAAASUVORK5CYII="];
    io.send.mockResolvedValueOnce(Response.json(reply));
    const response = await POST(request({ stream: false, messages: [{ role: "user", content: "", images }] }));
    expect(response.status).toBe(200);
    expect(sent().messages).toEqual([{ role: "user", content: "", images }]);
    expect(io.send).toHaveBeenCalledOnce();
  });

  it("does not acknowledge a tool or dispatch again when durable stream accounting fails", async () => {
    io.accept.mockResolvedValueOnce({ accepted: false });
    const tool = call("no-replay", 0, "edit");
    io.send.mockResolvedValueOnce(new Response(JSON.stringify({ ...reply, message: { role: "assistant", tool_calls: [tool] } }) + "\n",
      { headers: { "content-type": "application/x-ndjson" } }));
    const response = await POST(request({}));
    const output = await records(response);
    expect(output).toEqual([expect.objectContaining({ code: "usage_acceptance_failed", error: expect.any(String), request_id: response.headers.get("x-request-id") })]);
    expect(output[0]).not.toHaveProperty("message");
    expect(output[0]).not.toHaveProperty("done");
    expect(io.send).toHaveBeenCalledOnce();
    expect(io.accept).toHaveBeenCalledOnce();
  });

  it("propagates a client close to a pending provider body and settles measured usage once", async () => {
    const cancel = vi.fn();
    const partial = { choices: [{ index: 0, delta: { content: "first" } }], usage: { prompt_tokens: 14, completion_tokens: 1 } };
    io.send.mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(partial)}\n\n`)); }, cancel,
    }), { headers: { "content-type": "text/event-stream" } }));
    const response = await POST(request({ model: "openai/gpt-5.4" }));
    const reader = response.body.getReader();
    const first = JSON.parse(new TextDecoder().decode((await reader.read()).value));
    expect(first).toMatchObject({ done: false, message: { content: "first" } });
    await reader.cancel("client closed");
    expect(cancel).toHaveBeenCalledOnce();
    expect(io.accept).toHaveBeenCalledOnce();
    expect(io.accept.mock.calls[0][0]).toMatchObject({ status: "aborted", tokens: { prompt_tokens: 14, completion_tokens: 1 } });
    expect(io.send).toHaveBeenCalledOnce();
  });

  it.each([
    [{ stream: "false" }, "stream"], [{ messages: [] }, "messages"], [{ options: { num_predict: 0 } }, "options.num_predict"],
    [{ options: { num_ctx: 1024 } }, "options"], [{ think: 2 }, "think"], [{ n: 2 }, "n"],
    [{ messages: [{ ...user, images: ["https://example.invalid/private"] }] }, "messages.0.images.0"],
    [{ messages: [{ role: "assistant", tool_calls: [{ function: { name: "read", arguments: "{" } }] }] }, "messages.0.tool_calls.0"],
  ])("rejects unsupported controls before dispatch: %j", async (body, param) => {
    const response = await POST(request(body));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.any(String), type: "invalid_request_error", code: "unsupported_parameter",
      param, request_id: response.headers.get("x-request-id") });
    expect(response.headers.get("x-ratelimit-remaining")).toBe(String(RATE_LIMIT_RPM - 1));
    expect(io.send).not.toHaveBeenCalled();
  });
});
