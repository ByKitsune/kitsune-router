import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import TraeExecutor from "../../open-sse/executors/trae.js";
import WindsurfExecutor from "../../open-sse/executors/windsurf.js";
import ZedExecutor from "../../open-sse/executors/zed.js";
import { clearZedCaches } from "../../open-sse/shared/zedAuth.js";
import { STREAM_FIRST_CHUNK_TIMEOUT_MS } from "../../open-sse/config/runtimeConfig.js";
import { SSE_COMPLETION_GRACE_MS } from "../../open-sse/utils/sse.js";

const { fetch, accept } = vi.hoisted(() => ({ fetch: vi.fn(), accept: vi.fn() }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fetch }));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestUsage: async () => {},
  saveRequestDetail: async () => {}, enqueueRequestUsage: accept,
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));

const model = "fixture";
const messages = [{ role: "user", content: "question" }];
const credentials = { accessToken: "synthetic", providerSpecificData: { userId: "fixture", organizationId: "org" } };
const options = { model, body: { messages }, credentials, stream: true };
const frames = text => text.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
const lines = (...values) => new Response(values.map(value => JSON.stringify(value)).join("\n"), { headers: { "content-type": "application/x-ndjson" } });
const chat = (delta, finish_reason = null, index = 0) => ({ event: { choices: [{ index, delta, finish_reason }] } });
const ended = { status: "stream_ended" };
function zed(response, provider = "xai") {
  fetch.mockResolvedValueOnce(Response.json({ token: "llm" }))
    .mockResolvedValueOnce(Response.json({ models: [{ id: model, provider }] }))
    .mockResolvedValueOnce(response);
}
const session = () => Response.json({ code: 0, data: { chat_session_id: "s", message_id: "m" } });
const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const plan = (id, thought) => event("plan_item", { id, thought });
const gateway = (stream, extra) => handleChatCore({ modelInfo: { provider: "zed", model }, credentials, connectionId: "fixture",
  body: { messages, model, stream }, sourceFormatOverride: "openai", ...extra });

beforeEach(() => {
  clearZedCaches();
  fetch.mockReset().mockImplementation(() => { throw new Error("Unexpected request"); });
  accept.mockReset().mockImplementation(async entry => ({ accepted: true, eventId: entry.eventId }));
});
afterEach(() => { clearZedCaches(); vi.useRealTimers(); });

describe("Zed native and outer completion boundaries", () => {
  it.each([true, false])("preserves the real failure and one corrected receipt after a provisional Chat stop (stream=%s)", async stream => {
    const first = chat({ content: "prefix" }, "stop");
    first.event.usage = { prompt_tokens: 6, completion_tokens: 7, total_tokens: 13 };
    zed(lines(first, { status: { failed: { status_code: 429, error: { code: "rate_limit_exceeded", message: "busy", debug: "private" },
      usage: { completion_tokens: 0, cost: 0 } } } }, ended));
    const result = await gateway(stream);
    const wire = await result.response.text();
    if (stream) {
      expect(wire).toContain("prefix");
      expect(frames(wire).at(-1).error.code).toBe("rate_limit_exceeded");
    } else expect(result.response.status).toBe(429);
    expect(wire).not.toMatch(/private|"finish_reason":"stop"/);
    expect(accept).toHaveBeenCalledOnce();
    expect(accept.mock.calls[0][0]).toMatchObject({ status: "error", tokens: { prompt_tokens: 6, completion_tokens: 0, total_tokens: 6, cost: 0 } });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("accepts an empty repeated finish as a usage correction, never as a second client stop", async () => {
    const repeated = chat({}, "stop");
    repeated.event.usage = { prompt_tokens: 4, completion_tokens: 1 };
    zed(lines(chat({ content: "first" }, "stop"), repeated, ended));
    const { response } = await new ZedExecutor().execute(options);
    const chunks = frames(await response.text());
    expect(chunks.flatMap(chunk => chunk.choices).map(choice => choice.delta.content).join("")).toBe("first");
    expect(chunks.filter(chunk => chunk.choices.some(choice => choice.finish_reason))).toMatchObject([
      { usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 }, choices: [{ finish_reason: "stop" }] },
    ]);
  });

  it("passes measured work to the stream owner before a client disconnects mid-answer", async () => {
    const first = chat({ content: "visible" });
    first.event.usage = { prompt_tokens: 13, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 5 } };
    const cancel = vi.fn();
    zed(new Response(new ReadableStream({
      start(controller) { controller.enqueue(Buffer.from(`${JSON.stringify(first)}\n`)); }, cancel,
    })));
    const recorded = Promise.withResolvers();
    accept.mockImplementationOnce(async entry => { recorded.resolve(entry); return { accepted: true, eventId: entry.eventId }; });
    const { response } = await gateway(true);
    const reader = response.body.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("visible");
    await reader.cancel("caller closed");
    expect(await recorded.promise).toMatchObject({ status: "aborted", tokens: { prompt_tokens: 13, completion_tokens: 2, cached_tokens: 5 } });
    expect(cancel).toHaveBeenCalledOnce();
    expect(accept).toHaveBeenCalledOnce();
  });

  it("does not convert a hidden native generation failure into a stop before the first output", async () => {
    zed(lines({ event: { choices: [{ index: 0, delta: {}, finish_reason: "stop", native_finish_reason: "error" }],
      usage: { total_tokens: 7 } } }, ended));
    const { response } = await new ZedExecutor().execute(options);
    expect(response.status).toBe(502);
    expect((await response.json()).usage).toMatchObject({ total_tokens: 7, token_counts_partial: true });
  });

  it("does not treat a provider tool prefix or unfinished sibling as a completed generation", async () => {
    const start = chat({ tool_calls: [{ index: 0, id: "a", type: "function", function: { name: "read", arguments: '{"name":' } }] });
    zed(lines(start, chat({ content: "sibling" }, "stop", 1), ended));
    const { response } = await new ZedExecutor().execute(options);
    const wire = await response.text();
    expect(frames(wire).at(-1).error).toMatchObject({ code: "stream_disconnected", status: 502 });
    expect(wire).not.toMatch(/"finish_reason":"(?:stop|tool_calls)"/);
  });

  it("accepts a split tool call once and folds a later measured usage trailer into its finish", async () => {
    const call = { index: 0, id: "a", type: "function", function: { name: "read", arguments: '{"q":' } };
    zed(lines(chat({ tool_calls: [call] }), chat({ tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] }, "tool_calls"),
      { event: { choices: [], usage: { prompt_tokens: 4, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 3, debug: "private" } } } }, ended));
    const { response } = await new ZedExecutor().execute({ ...options, stream: false });
    expect(JSON.parse(fetch.mock.calls[2][1].body).provider_request.stream).toBe(true);
    const wire = await response.text();
    const chunks = frames(wire);
    const calls = chunks.flatMap(chunk => chunk.choices[0].delta.tool_calls || []);
    expect(calls.filter(tool => tool.id).map(tool => tool.id)).toEqual(["a"]);
    expect(calls.map(tool => tool.function.arguments).join("")).toBe('{"q":"x"}');
    expect(chunks.filter(chunk => chunk.choices[0].finish_reason)).toMatchObject([
      { choices: [{ finish_reason: "tool_calls" }], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6, cached_tokens: 3 } },
    ]);
    expect(wire).not.toContain("private");
    expect(wire.match(/data: \[DONE\]/g)).toHaveLength(1);
  });

  it.each([
    ["open_ai", { type: "response.completed", response: { output: [{ type: "message", content: [{ type: "output_text", text: "visible" }] }], usage: { input_tokens: 4, output_tokens: 1 } } }],
    ["google", { candidates: [{ content: { parts: [{ text: "visible" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 1 } }],
  ])("keeps a late failure authoritative after the %s terminal", async (provider, terminal) => {
    zed(lines({ event: terminal }, { status: "stream_ended", error: { status: 503, message: "overloaded" } }), provider);
    const { response } = await new ZedExecutor().execute(options);
    const wire = await response.text();
    expect(wire).toContain("visible");
    expect(wire).not.toContain('"finish_reason":"stop"');
    expect(frames(wire).at(-1)).toMatchObject({ error: { status: 503 }, usage: { prompt_tokens: 4, completion_tokens: 1 } });
  });

  it("carries late cached input through the Chat pivot into exactly one Messages terminal", async () => {
    const first = chat({}, "stop");
    first.event.usage = { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 };
    const trailer = { event: { choices: [], usage: { prompt_tokens: 10, completion_tokens: 3,
      prompt_tokens_details: { cached_tokens: 6 } } } };
    zed(lines(chat({ content: "answer" }), first, trailer, ended));
    const { response } = await gateway(true, { sourceFormatOverride: "claude", body: { model, messages, max_tokens: 64, stream: true } });
    const output = frames(await response.text());
    expect(output.filter(frame => frame.type === "message_delta")).toMatchObject([
      { usage: { input_tokens: 4, output_tokens: 3, cache_read_input_tokens: 6 } },
    ]);
    expect(output.filter(frame => frame.type === "message_stop")).toHaveLength(1);
    expect(output.at(-1).type).toBe("message_stop");
    expect(accept).toHaveBeenCalledOnce();
    expect(accept.mock.calls[0][0].tokens).toMatchObject({ prompt_tokens: 10, completion_tokens: 3, cached_tokens: 6 });
  });

  it("ends a Responses client with one failure, not response.completed, when Zed rejects after a nested finish", async () => {
    zed(lines(chat({ content: "prefix" }, "stop"), { status: { failed: { status_code: 503, message: "busy",
      usage: { prompt_tokens: 7, completion_tokens: 1 } } } }, ended));
    const { response } = await gateway(true, { sourceFormatOverride: "openai-responses",
      body: { model, input: [{ role: "user", content: "question" }], stream: true } });
    const wire = await response.text();
    expect(wire).not.toContain("response.completed");
    expect(frames(wire).filter(frame => frame.type === "response.failed")).toMatchObject([
      { response: { status: "failed", error: { message: expect.any(String), code: expect.any(String) } } },
    ]);
    expect(accept).toHaveBeenCalledOnce();
    expect(accept.mock.calls[0][0]).toMatchObject({ status: "error", tokens: { prompt_tokens: 7, completion_tokens: 1 } });
  });

  it("holds role-only preflight and merges a failed Messages usage leg before the first content", async () => {
    zed(lines({ event: { type: "message_start", message: { id: "m", usage: { input_tokens: 3, cache_read_input_tokens: 2 } } } },
      { event: { type: "error", error: { status: 503, message: "busy" }, usage: { output_tokens: 0 } } }), "anthropic");
    const { response } = await new ZedExecutor().execute(options);
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.json()).toMatchObject({ usage: { prompt_tokens: 5, completion_tokens: 0, total_tokens: 5, cached_tokens: 2 } });
  });

  it("reports a malformed tail in-band with previously observed counters, without reflecting the line", async () => {
    const prefix = chat({ content: "visible" });
    prefix.event.usage = { total_tokens: 17 };
    zed(new Response(`${JSON.stringify(prefix)}\n{private broken line`));
    const { response } = await new ZedExecutor().execute(options);
    const wire = await response.text();
    expect(frames(wire).at(-1)).toMatchObject({ error: { status: 502 }, usage: { total_tokens: 17, token_counts_partial: true } });
    expect(wire).not.toMatch(/private|"finish_reason":"stop"/);
  });

  it.each(["[DONE]", '{"status":"stream_ended"}'])("refuses an empty outer-only terminal %s", async line => {
    zed(new Response(line));
    const { response } = await new ZedExecutor().execute(options);
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error.code).toBe("stream_disconnected");
  });

  it("rechecks admission after token renewal and never sends a stale retry", async () => {
    zed(Response.json({ error: "expired" }, { status: 401 }));
    fetch.mockResolvedValueOnce(Response.json({ token: "replacement" }));
    const checkAdmission = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(new ZedExecutor().execute({ ...options, checkAdmission })).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(["/client/llm_tokens", "/models", "/completions", "/client/llm_tokens"]);
  });

  it("records a preflight receipt exactly once when cancellation ends the native read", async () => {
    const caller = new AbortController();
    const source = Promise.withResolvers();
    const cancel = vi.fn();
    const start = { event: { type: "message_start", message: { id: "m", usage: { input_tokens: 5, output_tokens: 0 } } } };
    zed(new Response(new ReadableStream({ start(controller) { controller.enqueue(Buffer.from(`${JSON.stringify(start)}\n`)); },
      pull() { source.resolve(); }, cancel }, { highWaterMark: 0 })), "anthropic");
    const pending = gateway(true, { clientSignal: caller.signal });
    await source.promise;
    caller.abort(new Error("caller left"));
    expect((await pending).response.status).toBe(499);
    expect(accept).toHaveBeenCalledOnce();
    expect(accept.mock.calls[0][0]).toMatchObject({ status: "aborted", tokens: { prompt_tokens: 5, completion_tokens: 0 } });
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe("SOLO cumulative plans", () => {
  it.each([true, false])("keeps interleaved progress and cumulative cache counters consistent (stream=%s)", async stream => {
    fetch.mockResolvedValueOnce(session()).mockResolvedValueOnce(new Response(
      plan(1, "a") + plan(2, "b") + plan(1, "ac") + plan(1, "a") +
      event("token_usage", { input_tokens: 4, cache_read_input_tokens: 3 }) + event("done", { usage: { output_tokens: 0 } })));
    const { response } = await new TraeExecutor().execute({ ...options, stream });
    const chunks = stream ? frames(await response.text()) : [await response.json()];
    expect(chunks.flatMap(chunk => chunk.choices).map(choice => (choice.delta ?? choice.message).content).join("")).toBe("abc");
    expect(chunks.at(-1).usage).toMatchObject({ prompt_tokens: 7, completion_tokens: 0, total_tokens: 7 });
  });

  it.each([true, false])("rejects a failed done event and preserves the outer HTTP status (stream=%s)", async stream => {
    fetch.mockResolvedValueOnce(session()).mockResolvedValueOnce(new Response(plan(1, "partial") +
      event("done", { status: "failed", status_code: 429, error: { message: "private" }, usage: { total_tokens: 3 } })));
    const { response } = await new TraeExecutor().execute({ ...options, stream });
    const wire = await response.text();
    const problem = stream ? frames(wire).at(-1) : JSON.parse(wire);
    expect(stream ? problem.error.status : response.status).toBe(429);
    expect(problem.usage).toMatchObject({ total_tokens: 3, token_counts_partial: true });
    expect(wire).not.toMatch(/private|"finish_reason":"stop"/);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("retains complementary counters from the envelope and the nested refusal", async () => {
    fetch.mockResolvedValueOnce(session()).mockResolvedValueOnce(new Response(event("error", {
      status_code: 503, error: { message: "private", usage: { prompt_tokens: 8 } }, usage: { completion_tokens: 0 },
    })));
    const { response } = await new TraeExecutor().execute(options);
    expect(response.status).toBe(503);
    expect((await response.json()).usage).toEqual({ prompt_tokens: 8, completion_tokens: 0, total_tokens: 8 });
  });

  it.each([plan(1, "b"), event("done", { status: "failed" })])("does not silently complete a contradictory or rejected snapshot", async ending => {
    fetch.mockResolvedValueOnce(session()).mockResolvedValueOnce(new Response(plan(1, "a") + ending + event("done", {})));
    const { response } = await new TraeExecutor().execute({ ...options, stream: false });
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).choices).toBeUndefined();
  });
});

// Hand-encoded uncompressed gRPC-web content, usage and trailer frames.
const text = Buffer.from([0, 0, 0, 0, 6, 10, 4, 10, 2, 111, 107]);
const usage = Buffer.from([0, 0, 0, 0, 8, 26, 6, 10, 4, 8, 3, 16, 0]);
const trailer = Buffer.concat([Buffer.from([128, 0, 0, 0, 16]), Buffer.from("grpc-status: 0\r\n")]);

describe("gRPC-web finality", () => {
  it("rejects a whitespace-only zero-output turn rather than manufacturing a successful stop", async () => {
    const whitespace = Buffer.from([0, 0, 0, 0, 5, 10, 3, 10, 1, 32]);
    fetch.mockResolvedValueOnce(new Response(Buffer.concat([whitespace, usage, trailer])));
    const { response } = await new WindsurfExecutor().execute(options);
    const wire = await response.text();
    expect(frames(wire).at(-1)).toMatchObject({ error: { status: 502 }, usage: { prompt_tokens: 3, completion_tokens: 0 } });
    expect(wire).not.toContain('"finish_reason":"stop"');
  });

  it("refuses trailing data in the next packet, with the measured zero and no stop", async () => {
    fetch.mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) {
      for (const bytes of [text, usage, trailer, text]) controller.enqueue(bytes);
      controller.close();
    } })));
    const { response } = await new WindsurfExecutor().execute(options);
    const wire = await response.text();
    expect(frames(wire).at(-1)).toMatchObject({ error: { status: 502 }, usage: { prompt_tokens: 3, completion_tokens: 0 } });
    expect(wire).not.toContain('"finish_reason":"stop"');
  });

  it("bounds a terminal status without EOF by the completion grace, not the entire idle timeout", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    fetch.mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { controller.enqueue(Buffer.concat([text, trailer])); }, cancel })));
    const { response } = await new WindsurfExecutor().execute(options);
    const reading = response.text();
    await vi.advanceTimersByTimeAsync(SSE_COMPLETION_GRACE_MS + 1);
    expect(frames(await reading).at(-1).error.status).toBe(504);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("does not let a partial frame reset the first-output deadline", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    let input;
    fetch.mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { input = controller; }, cancel })));
    const reading = new WindsurfExecutor().execute(options).then(({ response }) => response.text());
    await vi.advanceTimersByTimeAsync(STREAM_FIRST_CHUNK_TIMEOUT_MS / 2);
    input.enqueue(text.subarray(0, 2));
    await vi.advanceTimersByTimeAsync(STREAM_FIRST_CHUNK_TIMEOUT_MS / 2 + 2);
    expect(frames(await reading).at(-1).error.status).toBe(504);
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe.each([TraeExecutor, WindsurfExecutor])("%s text-only dispatch", Executor => {
  it.each([
    [{ messages, tools: [{ type: "function", function: { name: "read" } }] }, "tools"],
    [{ messages, tool_choice: "required" }, "tool_choice"],
    [{ messages: [{ role: "assistant", tool_calls: [{ id: "a" }], content: "" }] }, "messages.0"],
    [{ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] }] }, "messages.0.content.0"],
  ])("refuses unsupported intent before submitting a paid turn (%s)", async (body, param) => {
    await expect(new Executor().execute({ ...options, body })).rejects.toMatchObject({ code: "unsupported_parameter", param });
    expect(fetch).not.toHaveBeenCalled();
  });
});
