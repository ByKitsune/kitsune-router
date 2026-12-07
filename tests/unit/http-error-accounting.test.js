import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ execute: vi.fn(), enqueue: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({ trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {}, enqueueRequestUsage: io.enqueue, saveRequestUsage: io.enqueue }));
vi.mock("open-sse/executors/index.js", () => ({ getExecutor: () => ({ noAuth: true, execute: io.execute }) }));
vi.mock("open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({ logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logProviderResponse() {}, logConvertedResponse() {}, logError() {} }) }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: async () => { throw new Error("Unexpected network"); } }));

import { handleChatCore } from "open-sse/handlers/chatCore.js";
import { UPSTREAM_ACCOUNT_POLICY_DENIED, UPSTREAM_ERROR_BODY_TIMEOUT_MS } from "open-sse/config/errorConfig.js";
import { MAX_UPSTREAM_ACCOUNTING_BYTES, MAX_UPSTREAM_ERROR_BYTES, parseUpstreamError } from "open-sse/utils/error.js";
import { calculateCostBreakdown } from "open-sse/providers/pricing.js";
import { hasInvalidUsageCounters } from "open-sse/translator/concerns/usage.js";
import { extractUsageFromResponse } from "open-sse/handlers/chatCore/requestDetail.js";

beforeEach(() => { io.execute.mockReset(); io.enqueue.mockReset().mockImplementation(async entry => ({ accepted: true, eventId: entry.eventId })); });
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

  it("stops reading after the accounting cap and releases the reader before upstream cancellation settles", async () => {
    let pulls = 0;
    const cancel = vi.fn(() => new Promise(() => {}));
    const stream = new ReadableStream({ pull(controller) { pulls++; controller.enqueue(new Uint8Array(4096).fill(120)); }, cancel }, { highWaterMark: 0 });
    const observed = vi.fn();
    await parseUpstreamError(new Response(stream, { status: 500 }), null, observed);
    expect(pulls).toBe(MAX_UPSTREAM_ACCOUNTING_BYTES / 4096);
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
