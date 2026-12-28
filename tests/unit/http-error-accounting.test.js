import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ execute: vi.fn(), refresh: vi.fn(), enqueue: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({ trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {}, enqueueRequestUsage: io.enqueue, saveRequestUsage: io.enqueue }));
vi.mock("open-sse/executors/index.js", () => ({ getExecutor: provider => ({
  provider, execute: io.execute, canRefreshCredentials: credentials => !!credentials.refreshToken, refreshCredentials: io.refresh,
}) }));
vi.mock("open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({ logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logProviderResponse() {}, logConvertedResponse() {}, logError() {} }) }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: async () => { throw new Error("Unexpected network"); } }));

import { handleChatCore } from "open-sse/handlers/chatCore.js";
import { retryVetoed } from "open-sse/config/accountTransport.js";
import { UPSTREAM_ACCOUNT_POLICY_DENIED, UPSTREAM_ERROR_BODY_TIMEOUT_MS } from "open-sse/config/errorConfig.js";
import { MAX_UPSTREAM_ACCOUNTING_BYTES, MAX_UPSTREAM_ERROR_BYTES, parseUpstreamError } from "open-sse/utils/error.js";
import { calculateCostBreakdown } from "open-sse/providers/pricing.js";
import { hasInvalidUsageCounters } from "open-sse/translator/concerns/usage.js";
import { extractUsageFromResponse } from "open-sse/handlers/chatCore/requestDetail.js";

beforeEach(() => {
  io.execute.mockReset();
  io.refresh.mockReset().mockResolvedValue({ accessToken: "renewed-fixture-token" });
  io.enqueue.mockReset().mockImplementation(async entry => ({ accepted: true, eventId: entry.eventId }));
});
afterEach(() => { vi.restoreAllMocks(); });

function dispatch(extra = {}) {
  return handleChatCore({ body: { stream: false, messages: [{ role: "user", content: "fixture" }] },
    modelInfo: { provider: "openai", model: "gpt-5.5" }, credentials: { apiKey: "synthetic" }, connectionId: "fixture-account",
    log: { debug() {}, info() {}, warn() {}, error() {}, line() {} }, ...extra });
}
function executorResponse(body, status = 500) {
  return { response: Response.json(body, { status }), url: "http://127.0.0.1/upstream", headers: {}, transformedBody: {} };
}

describe("bounded private HTTP-error accounting", () => {
  it.each([
    ["truncated", "{}", { "content-length": "32" }],
    ["range", "{}", { "content-range": "bytes 0-1/12" }],
    ["oversized declaration", "{}", { "content-length": "67108865" }],
    ["invalid UTF-8", new Uint8Array([123, 34, 0xff, 34, 58, 48, 125]), {}],
    ["malformed success", '{"private-account-echo":', {}],
    ["non-envelope", "null", {}],
  ])("stops on a %s JSON success without attempting another account or retaining raw bytes", async (_name, text, headers) => {
    const response = new Response(text, { headers: { ...headers, "content-type": "application/json" } });
    io.execute.mockResolvedValueOnce({ ...executorResponse({}), response });
    const result = await dispatch();
    expect(result.response.status).toBe(502);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(await result.response.text()).not.toContain("private-account-echo");
    expect(response.body.locked).toBe(false);
    expect(io.enqueue).not.toHaveBeenCalled();
  });

  it("cancels a blocked JSON success at the total body deadline without waiting for hostile cleanup", async () => {
    const { UPSTREAM_JSON_TIMEOUT_MS } = await import("open-sse/config/runtimeConfig.js");
    vi.useFakeTimers();
    const cancel = vi.fn(() => new Promise(() => {}));
    const reading = Promise.withResolvers();
    const stream = new ReadableStream({ pull() { reading.resolve(); }, cancel }, { highWaterMark: 0 });
    io.execute.mockResolvedValueOnce({ ...executorResponse({}), response: new Response(stream, { headers: { "content-type": "application/json" } }) });
    try {
      const pending = dispatch();
      await reading.promise;
      await vi.advanceTimersByTimeAsync(UPSTREAM_JSON_TIMEOUT_MS);
      const result = await pending;
      expect(result.status).toBe(504);
      expect(result.response.headers.get("x-should-retry")).toBe("false");
      expect(cancel).toHaveBeenCalledOnce();
      expect(stream.locked).toBe(false);
      expect(io.enqueue).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it.each(["direct", "native"])("distinguishes %s response-header timeouts from unknown delivery", async origin => {
    const { UpstreamHeadersTimeout } = await import("open-sse/config/accountTransport.js");
    const timeout = new UpstreamHeadersTimeout();
    io.execute.mockRejectedValueOnce(origin === "direct" ? timeout : Object.assign(new TypeError("fetch failed"), {
      cause: { code: "UND_ERR_HEADERS_TIMEOUT" },
    }));
    const result = await dispatch();
    expect(result.status).toBe(504);
    expect((await result.response.json()).error).toMatchObject({ code: "upstream_headers_timeout", type: "timeout_error" });
    io.execute.mockRejectedValueOnce(Object.assign(new Error("private delivery detail"), {
      code: "UPSTREAM_DELIVERY_UNCONFIRMED", cause: timeout,
    }));
    const uncertain = await dispatch();
    expect(uncertain.response.status).toBe(502);
    expect(uncertain.response.headers.get("x-should-retry")).toBe("false");
    expect((await uncertain.response.json()).error.code).toBe("upstream_delivery_unconfirmed");
    expect(io.enqueue).not.toHaveBeenCalled();
  });

  it.each(["UPSTREAM_QUEUE_LIMIT", "UPSTREAM_POOL_LIMIT", "UPSTREAM_POOL_CLOSED"])(
    "does not blame a provider or instruct the router to retry local %s", async code => {
      io.execute.mockRejectedValueOnce(Object.assign(new TypeError("private-canary"), { cause: { code } }));
      const result = await dispatch();
      expect(result.localRoutingFailure).toBe(true);
      expect(result.response.status).toBe(503);
      expect(result.response.headers.get("x-should-retry")).toBe("false");
      const data = await result.response.json();
      expect(data.error.code).toBe("upstream_capacity_unavailable");
      expect(JSON.stringify(data)).not.toContain("private-canary");
      expect(io.enqueue).not.toHaveBeenCalled();
    },
  );

  it("rejects failed executor image preparation without echoing a signed URL or recording generation", async () => {
    io.execute.mockRejectedValueOnce(Object.assign(new Error("private-canary https://private.invalid/image"), { code: "image_prefetch_failed" }));
    const result = await dispatch();
    expect(result.status).toBe(400);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    const payload = await result.response.json();
    expect(payload.error.code).toBe("image_prefetch_failed");
    expect(JSON.stringify(payload)).not.toContain("private");
    expect(io.enqueue).not.toHaveBeenCalled();
  });

  it("keeps the public/parser diagnostic limit at 8KiB while reading a separate bounded accounting body", async () => {
    const privateBody = { error: { message: "private-long-diagnostic".repeat(500), details: { privateData: "hidden" } }, usage: { input_tokens: 3, output_tokens: 5 } };
    const observed = vi.fn(); let diagnosticBytes;
    const response = Response.json(privateBody, { status: 500 });
    const parsed = await parseUpstreamError(response, { parseError(_response, text) { diagnosticBytes = Buffer.byteLength(text); return null; } }, observed);
    expect(MAX_UPSTREAM_ERROR_BYTES).toBe(8192); expect(MAX_UPSTREAM_ACCOUNTING_BYTES).toBe(128 * 1024);
    expect(diagnosticBytes).toBeLessThanOrEqual(MAX_UPSTREAM_ERROR_BYTES);
    expect(observed).toHaveBeenCalledExactlyOnceWith({ error: {}, usage: privateBody.usage }, { complete: true, uncertain: false });
    expect(JSON.stringify(observed.mock.calls)).not.toContain("private-long-diagnostic");
    expect(JSON.stringify(parsed)).not.toContain("private-long-diagnostic");
    expect(JSON.stringify(parsed)).not.toContain("privateData");
    expect(response.body.locked).toBe(false);
  });

  it("keeps a refusal beyond 8 KiB terminal without exposing its accounting-only diagnostics", async () => {
    const errorLine = vi.fn();
    io.execute.mockResolvedValueOnce(executorResponse({
      padding: "x".repeat(9 * 1024), privateKey: "private-value",
      error: { code: "invalid_prompt", message: "private-accounting-only", request_id: "private-request", param: "private-param",
        usage: { input_tokens: 9, output_tokens: 2, note: "private-usage" } },
    }, 503));
    const result = await dispatch({ log: { debug() {}, info() {}, warn() {}, error() {}, line() {}, errorLine } });
    expect(result.response.status).toBe(400);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    const { error } = await result.response.json();
    expect(error).toEqual({ code: "invalid_prompt", type: "invalid_request_error",
      message: "The upstream service refused this prompt.", request_id: result.response.headers.get("x-request-id") });
    expect(result.diagnostics.requestScoped).toBe(true);
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(io.enqueue.mock.calls[0][0]).toMatchObject({ status: "error", tokens: { prompt_tokens: 9, completion_tokens: 2, total_tokens: 11 } });
    expect(JSON.stringify([error, result.diagnostics, io.enqueue.mock.calls, errorLine.mock.calls])).not.toContain("private");
  });

  it.each([true, false])("requires EOF before trusting an exact-size accounting document (complete=%s)", async complete => {
    const usage = { input_tokens: 1, output_tokens: 2 };
    const prefix = JSON.stringify({ error: "denied", usage }).padEnd(MAX_UPSTREAM_ACCOUNTING_BYTES);
    const observed = vi.fn();
    const response = new Response(new ReadableStream({ start(controller) {
      controller.enqueue(Buffer.from(prefix));
      if (!complete) controller.enqueue(Buffer.from("x"));
      controller.close();
    } }), { status: 429 });
    const result = await parseUpstreamError(response, null, observed);
    expect(observed).toHaveBeenCalledExactlyOnceWith({ usage, error: {} }, { complete, uncertain: !complete });
    if (!complete) expect(result.noReplay).toBe(true);
    expect(response.body.locked).toBe(false);
  });

  it("stops reading after the accounting cap and releases the reader before upstream cancellation settles", async () => {
    let pulls = 0;
    const cancel = vi.fn(() => new Promise(() => {}));
    const stream = new ReadableStream({ pull(controller) { pulls++; controller.enqueue(new Uint8Array(4096).fill(120)); }, cancel }, { highWaterMark: 0 });
    const observed = vi.fn();
    await parseUpstreamError(new Response(stream, { status: 500 }), null, observed);
    // One extra read can distinguish a full final chunk from a prefix.
    expect(pulls).toBeLessThanOrEqual(MAX_UPSTREAM_ACCOUNTING_BYTES / 4096 + 1);
    expect(observed).toHaveBeenCalledExactlyOnceWith(null, { complete: false, uncertain: true });
    expect(cancel).toHaveBeenCalledOnce(); expect(stream.locked).toBe(false);
  });

  it("marks a valid-looking capped JSON prefix uncertain and projects only accounting metadata", async () => {
    const text = JSON.stringify({ usage: { input_tokens: 2, output_tokens: 3 }, error: { message: "private" } });
    const prefix = text + " ".repeat(MAX_UPSTREAM_ACCOUNTING_BYTES - Buffer.byteLength(text));
    const observed = vi.fn();
    await parseUpstreamError(new Response(prefix + " trailing data", { status: 500 }), null, observed);
    expect(observed).toHaveBeenCalledExactlyOnceWith({ usage: { input_tokens: 2, output_tokens: 3 }, error: {} }, { complete: false, uncertain: true });
  });

  it("keeps malformed JSON accounting uncertain instead of inferring a free request", async () => {
    const observed = vi.fn();
    await parseUpstreamError(new Response('{"error": {"message":"bad"},"usage":', { status: 500 }), null, observed);
    expect(observed).toHaveBeenCalledExactlyOnceWith(null, { complete: true, uncertain: true });
  });

  it("retains actionable ordinary text errors without manufacturing accounting", async () => {
    const observed = vi.fn();
    const parsed = await parseUpstreamError(new Response("Invalid request: max_tokens must be at least 1", { status: 400 }), null, observed);
    expect(parsed.message).toContain("max_tokens must be at least 1");
    expect(observed).toHaveBeenCalledExactlyOnceWith(null, { complete: true, uncertain: false });
  });

  it.each([
    { input_tokens_details: { cached_tokens: [] } },
    { prompt_tokens_details: { cached_tokens: { privateDetail: "hidden" } } },
    { output_tokens_details: { reasoning_tokens: [] } },
    { completion_tokens_details: { reasoning_tokens: { privateDetail: "hidden" } } },
    { cache_creation: { ephemeral_1h_input_tokens: [] } },
    { input_tokens_details: { cache_write_tokens_details: { ttl_12h_tokens: [] } } },
  ])("keeps nested invalid accounting uncertain through the public parser and pricing: %j", async details => {
    const observed = vi.fn();
    const parsed = await parseUpstreamError(Response.json({
      error: { message: "Invalid request", privateDetail: "hidden" },
      usage: { input_tokens: 5, output_tokens: 2, ...details, usage_invalid: false },
    }, { status: 400 }), null, observed);
    expect(parsed).toMatchObject({ statusCode: 400, message: "Invalid request" });
    const evidence = observed.mock.calls[0][0];
    expect(evidence.usage).toMatchObject({ input_tokens: 5, output_tokens: 2, usage_invalid: true });
    expect(hasInvalidUsageCounters(evidence.usage)).toBe(true);
    const tokens = extractUsageFromResponse(evidence);
    expect(tokens).toMatchObject({ prompt_tokens: 5, completion_tokens: 2, usage_invalid: true });
    expect(calculateCostBreakdown(tokens, { input: 1, output: 2, cached: 0.5 }).totalCost).toBeNull();
    expect(JSON.stringify(observed.mock.calls)).not.toContain("privateDetail");
    expect(JSON.stringify(parsed)).not.toContain("privateDetail");
  });

  it("finishes after caller abort without awaiting asynchronous cancellation", async () => {
    let entered; let finishCleanup;
    const ready = new Promise(resolve => { entered = resolve; });
    const cleanup = new Promise(resolve => { finishCleanup = resolve; });
    const cancel = vi.fn(() => cleanup);
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"error":{"message":"')); },
      pull() { entered(); }, cancel,
    }, { highWaterMark: 0 });
    const abort = new AbortController();
    const observed = vi.fn();
    const pending = parseUpstreamError(new Response(stream, { status: 400 }), null, observed, { signal: abort.signal });
    try {
      await ready;
      abort.abort(new Error("caller left during diagnostic"));
      expect(await pending).toMatchObject({ statusCode: 400 });
      expect(cancel).toHaveBeenCalledExactlyOnceWith(abort.signal.reason);
      expect(observed).toHaveBeenCalledExactlyOnceWith(null, { complete: true, uncertain: true });
      expect(stream.locked).toBe(false);
    } finally { finishCleanup(); await pending; }
  });

  it("bounds a stalled error read even when a valid JSON prefix is already available", async () => {
    vi.useFakeTimers();
    try {
      const usage = { prompt_tokens: 3, completion_tokens: 5, cost: 0 };
      const cancel = vi.fn(() => new Promise(() => {}));
      const stream = new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode(JSON.stringify({ usage }))); },
        cancel,
      }, { highWaterMark: 0 });
      const observed = vi.fn();
      const pending = parseUpstreamError(new Response(stream, { status: 502 }), null, observed);
      await vi.advanceTimersByTimeAsync(UPSTREAM_ERROR_BODY_TIMEOUT_MS - 1);
      expect(observed).not.toHaveBeenCalled();
      expect(cancel).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toMatchObject({ statusCode: 502 });
      expect(observed).toHaveBeenCalledExactlyOnceWith({ usage, error: {} }, { complete: false, uncertain: true });
      expect(cancel).toHaveBeenCalledOnce();
      expect(stream.locked).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it.each([
    { usage: { total_tokens: 37 } },
    { response: { usage: { total_tokens: 37 } } },
    { x_groq: { usage: { total_tokens: 37 }, id: "private-canary" } },
  ])("does not invent an input/output split or replay a measured total-only failure %#", async evidence => {
    io.execute.mockResolvedValueOnce(executorResponse({ ...evidence, error: { message: "Unavailable" } }, 503));
    const result = await dispatch();
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(io.enqueue).toHaveBeenCalledOnce();
    const { tokens } = io.enqueue.mock.calls[0][0];
    expect(tokens).toMatchObject({ total_tokens: 37, token_counts_partial: true });
    expect(tokens).not.toHaveProperty("prompt_tokens");
    expect(tokens).not.toHaveProperty("completion_tokens");
    expect(JSON.stringify(tokens)).not.toContain("private-canary");
  });

  it.each([
    [{ input_tokens_details: { cache_write_tokens_details: { ttl_30m_tokens: 13 } } }, { cache_write_tokens: 13, cache_write_30m_tokens: 13 }],
    [{ output_tokens_details: { reasoning_tokens: 21 } }, { reasoning_tokens: 21 }],
    [{ cache_creation: { ephemeral_1h_input_tokens: 34 } }, { cache_creation_input_tokens: 34, cache_creation_1h_tokens: 34 }],
  ])("retains a metered subset without fabricating a free split %#", async (usage, expected) => {
    io.execute.mockResolvedValueOnce(executorResponse({ usage, error: { message: "Unavailable" } }, 503));
    const result = await dispatch();
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(io.enqueue).toHaveBeenCalledOnce();
    const { tokens } = io.enqueue.mock.calls[0][0];
    expect(tokens).toMatchObject({ ...expected, token_counts_partial: true });
    expect(tokens).not.toHaveProperty("prompt_tokens");
    expect(tokens).not.toHaveProperty("completion_tokens");
    expect(tokens).not.toHaveProperty("total_tokens");
  });

  it.each(["usage", "totalUsage"])('preserves a Command Code failure receipt in error.%s only once', async name => {
    const native = { inputTokens: 12, outputTokens: 7, totalTokens: 19, inputTokenDetails: { cacheReadTokens: 4 },
      outputTokenDetails: { reasoningTokens: 3 }, extra: "private-canary" };
    const observed = vi.fn();
    const failure = await parseUpstreamError(Response.json({ error: { isRetryable: false, [name]: native } }, { status: 503 }),
      { provider: "commandcode" }, observed);
    expect(failure.noReplay).toBe(true);
    expect(observed).toHaveBeenCalledOnce();
    const projection = observed.mock.calls[0][0];
    expect(extractUsageFromResponse(projection)).toMatchObject({ prompt_tokens: 12, completion_tokens: 7,
      total_tokens: 19, cached_tokens: 4, reasoning_tokens: 3 });
    expect(JSON.stringify(projection)).not.toContain("private-canary");
  });

  it.each(["error", "response.error"])("projects only %s accounting, not echoed input or private fields", async location => {
    const usage = { input_tokens: 9, output_tokens: 7, note: "private", output_tokens_details: { thinking_tokens: 4, debug: "private" } };
    const error = { usage, request: { usage: { input_tokens: 999 } }, message: "private" };
    const body = location === "error" ? { error } : { response: { status: "failed", usage: {}, error } };
    const observed = vi.fn();
    await parseUpstreamError(Response.json(body, { status: 502 }), { provider: "claude" }, observed);
    expect(observed).toHaveBeenCalledOnce();
    expect(extractUsageFromResponse(observed.mock.calls[0][0])).toMatchObject({ prompt_tokens: 9, completion_tokens: 7,
      reasoning_tokens: 4, total_tokens: 16 });
    expect(JSON.stringify(observed.mock.calls)).not.toMatch(/999|private/);
  });

  it.each([
    [401, "token_expired", 401],
    [503, "invalid_prompt", 400],
  ])("settles response.error.usage once without refreshing or replaying HTTP %i %s", async (status, code, expected) => {
    const upstream = executorResponse({ type: "response.failed", response: { status: "failed", error: {
      code, message: "Request declined", request: { usage: { input_tokens: 999 } },
      usage: { input_tokens: 9, output_tokens: 2, private: "not-a-counter",
        input_tokens_details: { cached_tokens: 5, private: "not-a-counter" } },
    } } }, status);
    io.execute.mockResolvedValueOnce(upstream);
    const result = await dispatch({ credentials: { accessToken: "fixture", refreshToken: "renewable-fixture" } });
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.execute).toHaveBeenCalledOnce();
    expect(retryVetoed(upstream.response)).toBe(true);
    expect(result.response.status).toBe(expected);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    const { error } = await result.response.json();
    expect(error.code).toBe(code);
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(io.enqueue.mock.calls[0][0]).toMatchObject({ status: "error",
      tokens: { prompt_tokens: 9, completion_tokens: 2, cached_tokens: 5, total_tokens: 11 } });
    expect(JSON.stringify([error, io.enqueue.mock.calls])).not.toMatch(/not-a-counter|private/);
  });

  it("prefers a native Responses receipt over envelope and error-local copies, including measured zero", async () => {
    io.execute.mockResolvedValueOnce(executorResponse({
      type: "response.failed", usage: { input_tokens: 12, output_tokens: 5 },
      response: { status: "failed", usage: { input_tokens: 7, output_tokens: 0 },
        error: { code: "invalid_prompt", usage: { input_tokens: 9, output_tokens: 2 } } },
    }, 503));
    const result = await dispatch();
    expect(result.response.status).toBe(400);
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(io.enqueue.mock.calls[0][0]).toMatchObject({ status: "error", tokens: { prompt_tokens: 7, completion_tokens: 0, total_tokens: 7 } });
  });

  it.each([
    ["UPSTREAM_QUEUE_LIMIT", 503, "upstream_capacity_unavailable"],
    ["UPSTREAM_DELIVERY_UNCONFIRMED", 502, "upstream_delivery_unconfirmed"],
    ["UND_ERR_HEADERS_TIMEOUT", 504, "upstream_headers_timeout"],
    ["ECONNRESET", 502, "upstream_delivery_unconfirmed"],
  ])("reports %s during the renewed send, not the preceding 401", async (code, status, publicCode) => {
    const credentials = Object.freeze(Object.defineProperty({ accessToken: "expired-token", refreshToken: "old-proof" },
      "_writeFence", { value: { importRevision: "5" } }));
    const committed = vi.fn(async () => true);
    io.execute.mockResolvedValueOnce(executorResponse({ error: { message: "expired" } }, 401))
      .mockRejectedValueOnce(Object.assign(new Error("private transport detail"), { code }));
    const result = await dispatch({ credentials, onCredentialsRefreshed: committed });
    expect(result.response.status).toBe(status);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    const json = await result.response.json();
    expect(json.error.code).toBe(publicCode);
    expect(JSON.stringify(json)).not.toContain("private transport detail");
    expect(committed).toHaveBeenCalledOnce();
    expect(io.execute).toHaveBeenCalledTimes(2);
    expect(io.refresh.mock.calls[0][0]._writeFence).toBe(credentials._writeFence);
    expect(Object.keys(io.refresh.mock.calls[0][0])).not.toContain("_writeFence");
    expect(credentials.accessToken).toBe("expired-token");
    expect(io.execute.mock.calls[1][0].credentials.accessToken).toBe("renewed-fixture-token");
    expect(io.enqueue).not.toHaveBeenCalled();
  });

  it("still renews a rejected 401 when only an echoed request contains an example receipt", async () => {
    io.execute.mockResolvedValueOnce(executorResponse({ type: "response.failed", response: { status: "failed",
      error: { code: "token_expired", request: { response: { error: { usage: { input_tokens: 999 } } } } },
    } }, 401)).mockResolvedValueOnce(executorResponse({ error: { code: "invalid_parameter", message: "Unsupported parameter" } }, 400));
    const result = await dispatch({ credentials: { accessToken: "fixture", refreshToken: "renewable-fixture" } });
    expect(io.refresh).toHaveBeenCalledOnce();
    expect(io.execute).toHaveBeenCalledTimes(2);
    expect(io.execute.mock.calls[1][0].credentials.accessToken).toBe("renewed-fixture-token");
    expect(result.response.status).toBe(400);
    expect((await result.response.json()).error.code).toBe("invalid_parameter");
    expect(io.enqueue).not.toHaveBeenCalled();
  });

  it("will not replay a nominal success that returned a metered, incomplete batch of choices", async () => {
    io.execute.mockResolvedValueOnce({ ...executorResponse({ choices: [{ index: 0, message: { role: "assistant", content: "only one choice" } }],
      usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } }, 200), transformedBody: { n: 2 } });
    const result = await dispatch({ modelInfo: { provider: "openai", model: "gpt-4o" }, sourceFormatOverride: "openai",
      body: { messages: [{ role: "user", content: "fixture" }], stream: false, n: 2 } });
    expect(result.response.status).toBe(502);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(io.enqueue.mock.calls[0][0]).toMatchObject({ status: "error", tokens: { total_tokens: 5 } });
  });
  it.each(["abort", "transport", "rejected receipt"])("settles measured native work before a lost handoff (%s)", async mode => {
    const caller = new AbortController();
    io.execute.mockImplementationOnce(async ({ onUsageObserved }) => {
      onUsageObserved({ prompt_tokens: 13, completion_tokens: 2 });
      onUsageObserved({ prompt_tokens: 13, completion_tokens: 7 });
      if (mode !== "transport") caller.abort(new Error("client gone"));
      throw new Error("private preflight details");
    });
    if (mode === "rejected receipt") io.enqueue.mockResolvedValueOnce({ accepted: false });
    const result = await dispatch({ modelInfo: { provider: "trae", model: "fixture" }, clientSignal: caller.signal });
    expect(result.response.status).toBe(mode === "rejected receipt" ? 503 : mode === "transport" ? 502 : 499);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(await result.response.text()).not.toContain("private preflight details");
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(io.enqueue.mock.calls[0][0]).toMatchObject({ status: mode === "transport" ? "error" : "aborted",
      tokens: { prompt_tokens: 13, completion_tokens: 7, total_tokens: 20 } });
  });

  it("retains a Groq error trailer without retaining vendor diagnostics", async () => {
    const trailer = { usage: { prompt_tokens: 17, completion_tokens: 9 }, id: "private-canary" };
    io.execute.mockResolvedValueOnce(executorResponse({ usage: {}, x_groq: trailer, error: { message: "Overloaded" } }, 503));
    const result = await dispatch();
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(io.enqueue.mock.calls[0][0]).toMatchObject({ tokens: { prompt_tokens: 17, completion_tokens: 9 } });
    expect(JSON.stringify(io.enqueue.mock.calls)).not.toContain("private-canary");
  });

  it("preserves a bound early Google receipt, but never borrows a later generation's usage or cost", async () => {
    const observed = vi.fn();
    const response = Response.json([
      { response_id: "first", cpa_usage_metadata: { prompt_token_count: 6, candidates_token_count: 2, private: "private" } },
      { response: { responseId: "first", error: { code: 503, status: "UNAVAILABLE" } } },
      { responseId: "second", usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 4, cost: 5 } },
    ], { status: 503 });
    await parseUpstreamError(response, { provider: "gemini" }, observed);
    const [payload, evidence] = observed.mock.calls[0];
    expect(evidence.uncertain).toBe(true);
    expect(extractUsageFromResponse(payload)).toMatchObject({ prompt_tokens: 6, completion_tokens: 2, total_tokens: 8 });
    expect(JSON.stringify(payload)).not.toMatch(/private|second|cost/);
  });

  it("retains the one error-local receipt in a bounded Google HTTP batch", async () => {
    const observed = vi.fn();
    const response = Response.json([{ response: { error: { code: 503, status: "UNAVAILABLE",
      usage: { input_tokens: 6, output_tokens: 2, extra: "private" } } } }], { status: 503 });
    const parsed = await parseUpstreamError(response, { provider: "gemini" }, observed);
    expect(parsed.noReplay).toBe(true);
    expect(observed).toHaveBeenCalledOnce();
    expect(extractUsageFromResponse(observed.mock.calls[0][0])).toMatchObject({ prompt_tokens: 6, completion_tokens: 2, total_tokens: 8 });
    expect(JSON.stringify(observed.mock.calls)).not.toContain("private");
  });

  it("keeps envelope-level Google usage aliases in the accounting projection", async () => {
    const observed = vi.fn();
    const usageMetadata = { prompt_token_count: 70, candidates_token_count: 5, cached_content_token_count: 11, total_token_count: 75 };
    await parseUpstreamError(Response.json({ response: { usage_metadata: { ...usageMetadata, ignored: "private" } } }, { status: 429 }), null, observed);
    const [body] = observed.mock.calls[0];
    expect(body).toMatchObject({ response: { usage_metadata: usageMetadata } });
    expect(body.response.usage_metadata).not.toHaveProperty("ignored");
    expect(extractUsageFromResponse(body)).toMatchObject({ prompt_tokens: 70, completion_tokens: 5, cached_tokens: 11, total_tokens: 75 });
  });
});

describe("HTTP-error delivered tier provenance", () => {
  it.each([0, 0.03125])("retains provider charge %j for durable accounting without publishing it in the error", async cost => {
    io.execute.mockResolvedValueOnce(executorResponse({
      error: { message: "Invalid request" }, usage: { input_tokens: 3, output_tokens: 5, cost },
    }, 400));
    const result = await dispatch();
    expect(result.status).toBe(400);
    expect(await result.response.json()).toEqual({ error: expect.any(Object) });
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(io.enqueue.mock.calls[0][0]).toMatchObject({ status: "error", tokens: { prompt_tokens: 3, completion_tokens: 5, cost } });
  });

  it.each([null, -1, "0.03125", { amount: 0.03125 }])("omits invalid provider charge %j without invalidating counters", async cost => {
    const observed = vi.fn();
    await parseUpstreamError(Response.json({ usage: { input_tokens: 3, output_tokens: 5, cost } }, { status: 429 }), null, observed);
    expect(observed).toHaveBeenCalledExactlyOnceWith({ usage: { input_tokens: 3, output_tokens: 5 }, error: {} }, { complete: true, uncertain: false });
  });

  it.each(["priority", "default", "auto", "future-premium"])("freezes the delivered %s tier from the error body before acceptance", async tier => {
    const responseBody = { error: { message: "Invalid request" }, service_tier: tier,
      usage: { input_tokens: 3, output_tokens: 5, input_tokens_details: { cached_tokens: 1 } } };
    io.execute.mockResolvedValueOnce(executorResponse(responseBody, 400));
    const result = await dispatch(); expect(result.status).toBe(400);
    expect(io.enqueue).toHaveBeenCalledOnce();
    const entry = io.enqueue.mock.calls[0][0];
    expect(entry.tokens).toMatchObject({ prompt_tokens: 3, completion_tokens: 5, cached_tokens: 1, actualServiceTier: tier,
      serviceTierCostStatus: tier === "default" ? "standard" : tier === "auto" ? "unconfirmed" : "unpriced" });
    const cost = calculateCostBreakdown(entry.tokens, { input: 1, output: 2, cached: 0.5 });
    if (tier === "default") expect(cost.totalCost).toBeGreaterThan(0);
    else expect(cost.totalCost).toBeNull();
  });

  it("retains nested delivered tier independently of the requested standard selection", async () => {
    io.execute.mockResolvedValueOnce(executorResponse({ error: { message: "Invalid request" }, response: { service_tier: "priority", usage: { input_tokens: 2, output_tokens: 3 } } }, 400));
    const result = await dispatch({ body: { service_tier: "default", stream: false, messages: [{ role: "user", content: "fixture" }] } });
    expect(result.status).toBe(400);
    expect(io.enqueue.mock.calls[0][0].tokens).toMatchObject({ requestedServiceTier: "default", actualServiceTier: "priority", serviceTierCostStatus: "unpriced" });
  });
});

describe("bounded Antigravity OAuth policy denial evidence", () => {
  const errorInfo = {
    "@type": "type.googleapis.com/google.rpc.ErrorInfo",
    domain: "cloudcode-pa.googleapis.com",
    reason: "TOS_VIOLATION",
    metadata: { appeal_url: "https://example.invalid/account/private-id" },
  };

  it.each([false, true])("normalizes a policy denial in HTTP-200 JSON with caller streaming=%s", async stream => {
    const onStreamFailed = vi.fn();
    io.execute.mockResolvedValueOnce(executorResponse({ response: {
      error: { code: 7, status: "PERMISSION_DENIED", details: [errorInfo] },
      usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 0, totalTokenCount: 3 },
    } }, 200));
    const result = await dispatch({ body: { stream, messages: [{ role: "user", content: "fixture" }] },
      modelInfo: { provider: "antigravity", model: "gemini-3-flash" }, credentials: { accessToken: "fixture", projectId: "fixture-project" }, onStreamFailed });
    expect(result.status).toBe(403);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    const body = await result.response.json();
    expect(body.error.code).toBe(UPSTREAM_ACCOUNT_POLICY_DENIED);
    expect(JSON.stringify(body)).not.toContain("private-id");
    expect(io.execute).toHaveBeenCalledOnce();
    expect(onStreamFailed).not.toHaveBeenCalled();
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(io.enqueue.mock.calls[0][0]).toMatchObject({ tokens: { prompt_tokens: 3, completion_tokens: 0 }, status: "error" });
  });

  it.each(["TOS_VIOLATION", "TOS_VIOLATION_CONTACT_SUPPORT", "WORKSPACE_TOS_VIOLATION_CONTACT_SUPPORT"])(
    "treats exact typed %s as terminal despite a concurrent scope indication", async reason => {
      const usage = { input_tokens: 3, output_tokens: 5, cost: 0 };
      const observed = vi.fn();
      const response = Response.json({ response: {
        error: { code: 7, status: "PERMISSION_DENIED", details: [
          { ...errorInfo, reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }, { ...errorInfo, reason },
        ] }, usage,
      } }, { status: 403, headers: { "x-request-id": "fixture-request-1" } });
      const result = await parseUpstreamError(response, { provider: "antigravity" }, observed);
      expect(result).toMatchObject({ statusCode: 403, code: UPSTREAM_ACCOUNT_POLICY_DENIED, request_id: "fixture-request-1" });
      expect(JSON.stringify([result, observed.mock.calls])).not.toContain("private-id");
      expect(observed.mock.calls[0][0]).toMatchObject({ response: { usage } });
    },
  );

  it.each([
    ["foreign domain", 403, "antigravity", { ...errorInfo, domain: "example.invalid" }],
    ["partial reason match", 403, "antigravity", { ...errorInfo, reason: "OTHER_TOS_VIOLATION" }],
    ["untyped detail", 403, "antigravity", { ...errorInfo, "@type": undefined }],
    ["ordinary quota status", 429, "antigravity", errorInfo],
    ["unrelated provider", 403, "openai", errorInfo],
  ])("retains ordinary routing for %s", async (_label, status, provider, detail) => {
    const response = Response.json({ error: {
      status: "PERMISSION_DENIED", code: status, details: [detail],
    } }, { status });
    const result = await parseUpstreamError(response, { provider });
    expect(result.statusCode).toBe(status);
    expect(result.code).not.toBe(UPSTREAM_ACCOUNT_POLICY_DENIED);
  });

  it("does not trust the gateway's reserved policy code in a message-only upstream error", async () => {
    const response = Response.json({ error: { code: UPSTREAM_ACCOUNT_POLICY_DENIED, message: "Permission denied" } }, { status: 403 });
    const result = await parseUpstreamError(response, { provider: "antigravity" });
    expect(result.code).toBeUndefined();
  });
});
