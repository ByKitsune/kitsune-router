// Locks BaseExecutor.execute retry/fallback behavior (docs 04 GAP #1, docs 11 §7).
import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the network layer so we can script upstream responses.
const fetchMock = vi.fn();
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
}));

const { BaseExecutor } = await import("../../open-sse/executors/base.js");
const { AntigravityExecutor } = await import("../../open-sse/executors/antigravity.js");
const { DefaultExecutor } = await import("../../open-sse/executors/default.js");
const { MAX_UPSTREAM_ACCOUNTING_BYTES } = await import("../../open-sse/utils/error.js");
const { RETRY_INSPECTION, retryVetoResponses } = await import("../../open-sse/config/accountTransport.js");

function res(status) {
  return new Response(null, { status });
}

function makeExec(config) {
  const ex = new BaseExecutor("test", config);
  // make headers trivial; credentials empty
  return ex;
}

const creds = { apiKey: "k" };
const refusal = "This content was flagged for possible cybersecurity risk.";

beforeEach(() => fetchMock.mockReset());

describe("BaseExecutor.execute — retry by status (config-driven)", () => {
  it("returns an OpenCode retry deadline without replaying the request before it", async () => {
    const ex = new BaseExecutor("opencode-zen", { baseUrl: "https://x/api", retry: { 503: { attempts: 1, delayMs: 0 } } });
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503, headers: { "retry-after-ms": "", "retry-after": "60" } }));
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(out.response.status).toBe(503);
    expect(out.response.headers.get("retry-after")).toBe("60");
    expect(retryVetoResponses.has(out.response)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [503, "application/json", JSON.stringify({ error: { code: "moderation_blocked" } })],
    [502, "application/json", JSON.stringify({ error: { message: refusal } })],
    [503, "application/json", JSON.stringify({ error: refusal })],
    [429, "text/plain", "We've limited access to this content for safety reasons."],
  ])("does not resubmit an HTTP %i prompt refusal to this or another URL (case %#)", async (status, type, body) => {
    const ex = makeExec({ baseUrls: ["https://a.test/api", "https://b.test/api"], retry: { [status]: { attempts: 2, delayMs: 0 } } });
    fetchMock.mockResolvedValueOnce(new Response(body, { status, headers: { "content-type": type } })).mockResolvedValue(res(200));
    const { response } = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(retryVetoResponses.has(response)).toBe(true);
    expect(await response.text()).toBe(body);
  });

  it.each([
    [503, "server_error"],
    [429, "quota_exceeded"],
  ])("honors HTTP %i code %s over refusal wording in a string error", async (status, code) => {
    const ex = makeExec({ baseUrl: "https://a.test/api", retry: { [status]: { attempts: 1, delayMs: 0 } } });
    fetchMock.mockResolvedValueOnce(Response.json({ code, error: refusal }, { status })).mockResolvedValueOnce(res(200));
    const { response } = await ex.execute({ model: "m", body: {}, credentials: creds });
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    [502, {}],
    [503, { "content-type": "text/plain" }],
    [429, {}],
  ])("preserves a partial HTTP %i refusal across the gateway inspection deadline", async (status, headers) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const ex = makeExec({ baseUrls: ["https://a.test/api", "https://b.test/api"], retry: { [status]: { attempts: 2, delayMs: 0 } } });
      const encoder = new TextEncoder();
      let source;
      const original = new Response(new ReadableStream({
        start(controller) {
          source = controller;
          controller.enqueue(encoder.encode("This content was flagged for possible"));
        },
      }), { status, headers });
      fetchMock.mockResolvedValueOnce(original).mockResolvedValue(res(200));
      const pending = ex.execute({ model: "m", body: {}, credentials: creds });
      await vi.advanceTimersByTimeAsync(RETRY_INSPECTION.untypedTimeoutMs);
      const result = await pending;
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(result.skipAccountRetry).toBe(true);
      expect(result.response).toBe(original);
      expect(retryVetoResponses.has(original)).toBe(true);
      await vi.advanceTimersByTimeAsync(50);
      source.enqueue(encoder.encode(" cybersecurity risk."));
      source.close();
      expect(await result.response.text()).toBe(refusal);
    } finally { vi.useRealTimers(); }
  });

  it.each(["", "busy"])("keeps status retries for a stalled gateway with only %j", async text => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const ex = makeExec({ baseUrl: "https://a.test/api", retry: { 503: { attempts: 1, delayMs: 0 } } });
      const body = new ReadableStream({
        start(controller) { if (text) controller.enqueue(new TextEncoder().encode(text)); },
      });
      fetchMock.mockResolvedValueOnce(new Response(body, { status: 503, headers: { "content-type": "text/plain" } })).mockResolvedValueOnce(res(200));
      const pending = ex.execute({ model: "m", body: {}, credentials: creds });
      await vi.advanceTimersByTimeAsync(RETRY_INSPECTION.untypedTimeoutMs + 1);
      expect((await pending).response.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it("checks account eligibility again before spending a retry", async () => {
    const ex = makeExec({ baseUrl: "https://example.invalid", retry: { 502: { attempts: 1, delayMs: 0 } } });
    let active = true;
    fetchMock.mockImplementationOnce(async () => { active = false; return res(502); }).mockResolvedValue(res(200));
    await expect(ex.execute({ model: "m", body: {}, credentials: creds, checkAdmission: async () => active }))
      .rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("retries 502 `attempts` times then succeeds", async () => {
    const ex = makeExec({ baseUrl: "https://x/api", retry: { 502: { attempts: 3, delayMs: 0 } } });
    fetchMock
      .mockResolvedValueOnce(res(502))
      .mockResolvedValueOnce(res(502))
      .mockResolvedValueOnce(res(200));
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(out.response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("stops after exhausting 502 attempts on a single url and throws", async () => {
    const ex = makeExec({ baseUrl: "https://x/api", retry: { 502: { attempts: 2, delayMs: 0 } } });
    fetchMock.mockResolvedValue(res(502));
    // single url: 1 initial + 2 retries = 3 calls, then returns the 502 response (no fallback url)
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(out.response.status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe("BaseExecutor.execute — baseUrls fallback", () => {
  it.each([
    { name: "long deadline", deadlines: ["37s"] },
    { name: "new short deadline after consuming the retry budget", deadlines: ["0.000001s", "1s"] },
  ])("defers Antigravity $name before dialing another origin with the same account", async ({ deadlines }) => {
    const ex = new AntigravityExecutor();
    ex.config = { ...ex.config, baseUrls: ["https://a.example.test", "https://b.example.test"], retry: { 429: { attempts: 1 } } };
    for (const retry_delay of deadlines) {
      fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retry_delay },
      ] } }, { status: 429 }));
    }
    const out = await ex.execute({ model: "gemini-3.1-pro", body: { request: { contents: [{ role: "user", parts: [{ text: "fixture" }] }] } },
      stream: false, credentials: { projectId: "synthetic-project", accessToken: "synthetic-token" } });
    expect(out.response.status).toBe(429);
    expect((await out.response.json()).error.details[0].retry_delay).toBe(deadlines.at(-1));
    expect(fetchMock).toHaveBeenCalledTimes(deadlines.length);
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).origin)).toEqual(deadlines.map(() => "https://a.example.test"));
  });

  it("falls over to the next url on 429 (shouldRetry)", async () => {
    const ex = makeExec({ baseUrls: ["https://a/api", "https://b/api"], retry: { 429: { attempts: 0 } } });
    fetchMock
      .mockResolvedValueOnce(res(429)) // url[0] → fallback
      .mockResolvedValueOnce(res(200)); // url[1] ok
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(out.response.status).toBe(200);
    expect(out.url).toBe("https://b/api");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("an HTTP error can still be an incurred submission", () => {
  it.each([
    [503, { usage: { input_tokens: 27, output_tokens: 0 } }],
    [502, { response: { usage: { cost: 0.07 } } }],
    [429, { usageMetadata: { promptTokenCount: 23 } }],
    [504, { usage: { total_tokens: "2" } }],
    [503, { usage_metadata: { tool_use_prompt_token_count: 35 } }],
    [502, { usageMetadata: { toolUsePromptTokenCount: 6 } }],
    [503, { usage: { outputTokenDetails: { reasoningTokens: 14 } } }],
    [502, { usage: { input_tokens_details: { cache_write_tokens_details: { ttl_30m_tokens: 28 } } } }],
    [502, { usage: { cache_creation: { ephemeral_1h_input_tokens: 50 } } }],
    [503, { usage: { cache_write_12h_tokens: 30 } }],
    [503, { x_groq: { usage: { prompt_tokens: 7 } } }],
    [502, { choices: [{ message: { role: "assistant", content: "accepted" } }] }],
    [503, { response: { output: [{ type: "function_call", name: "sent" }] } }],
    [429, { usage: { prompt_tokens_details: { cached_tokens: 9 }, prompt_tokens: 0 } }],
  ])("returns HTTP %i and its unmodified accounting body before any retry or URL change: %j", async (status, evidence) => {
    const executor = makeExec({ baseUrls: ["https://first.invalid", "https://next.invalid"], retry: { [status]: { attempts: status === 429 ? 0 : 2, delayMs: 0 } } });
    const text = JSON.stringify({ error: { message: "overloaded" }, diagnostic: "x".repeat(10000), ...evidence });
    const response = new Response(text, { status, headers: { "content-type": "application/json", "x-request-id": "one-attempt" } });
    fetchMock.mockResolvedValueOnce(response).mockResolvedValueOnce(res(200));
    const result = await executor.execute({ model: "fixture", body: {}, credentials: creds });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(result.response).toBe(response);
    expect(result.skipAccountRetry).toBe(true);
    expect(retryVetoResponses.has(result.response)).toBe(true);
    expect(Object.fromEntries(result.response.headers)).toEqual({ "content-type": "application/json", "x-request-id": "one-attempt" });
    expect(await result.response.text()).toBe(text);
  });

  it.each([
    '{"usage":{"input_tokens":20}',
    JSON.stringify({ error: "retry", detail: "x".repeat(MAX_UPSTREAM_ACCOUNTING_BYTES), usage: { cost: 1 } }),
  ])("does not replay an incomplete or oversized accounting document", async text => {
    const executor = makeExec({ baseUrl: "https://first.invalid", retry: { 503: { attempts: 1, delayMs: 0 } } });
    fetchMock.mockResolvedValueOnce(new Response(text, { status: 503 })).mockResolvedValueOnce(res(200));
    const result = await executor.execute({ model: "fixture", body: {}, credentials: creds });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(retryVetoResponses.has(result.response)).toBe(true);
    expect(await result.response.text()).toBe(text);
  });

  it("still retries a complete transient rejection with a zero accounting snapshot and quoted tokens", async () => {
    const executor = makeExec({ baseUrl: "https://first.invalid", retry: { 503: { attempts: 1, delayMs: 0 } } });
    fetchMock.mockResolvedValueOnce(Response.json({
      error: { message: 'overload: example {\"usage\":{\"input_tokens\":30}}' },
      usage: { prompt_tokens: 0, completion_tokens: 0, cost: 0 },
    }, { status: 503 })).mockResolvedValueOnce(res(200));
    const result = await executor.execute({ model: "fixture", body: {}, credentials: creds });
    expect(result.response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each(["usage", "explicit veto"])("preserves the Claude beta rejection and does not poison future requests after %s", async variant => {
    const model = "claude-sonnet-4.5";
    const beta = "interleaved-thinking-2025-05-14";
    const rejection = { error: { message: `Unexpected value(s) \`${beta}\` for the \`anthropic-beta\` header` } };
    if (variant === "usage") rejection.usage = { input_tokens: 4, output_tokens: 1 };
    const executor = new DefaultExecutor("claude");
    const request = {
      model, credentials: { ...creds, connectionId: `accounting-${variant}` }, stream: false,
      body: { model, messages: [{ role: "user", content: "fixture" }], max_tokens: 4096,
        tools: [{ name: "probe", input_schema: { type: "object" } }], thinking: { type: "enabled", budget_tokens: 1024 } },
    };
    fetchMock.mockResolvedValueOnce(Response.json(rejection, {
      status: 400, headers: variant === "explicit veto" ? { "x-should-retry": "false" } : {},
    })).mockResolvedValueOnce(res(200));
    const result = await executor.execute(request);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(await result.response.json()).toEqual(rejection);
    await executor.execute(request);
    for (const [, init] of fetchMock.mock.calls) expect(new Headers(init.headers).get("anthropic-beta")).toContain(beta);
  });

  it("cancels a held JSON inspection and upstream body on an ordinary caller abort", async () => {
    const controller = new AbortController();
    const reason = new Error("caller cancelled during accounting inspection");
    const cancel = vi.fn();
    const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"usage":')); }, cancel });
    const executor = makeExec({ baseUrls: ["https://first.invalid", "https://second.invalid"] });
    fetchMock.mockResolvedValueOnce(new Response(body, { status: 429, headers: { "content-type": "application/json" } }));
    const request = executor.execute({ model: "fixture", body: {}, credentials: creds, signal: controller.signal });
    const failure = expect(request).rejects.toBe(reason);
    await new Promise(resolve => setImmediate(resolve));
    controller.abort(reason);
    await failure;
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

describe("BaseExecutor.execute — network error retry/fallback", () => {
  it("maps network exception to 502 retry config", async () => {
    const ex = makeExec({ baseUrl: "https://x/api", retry: { 502: { attempts: 1, delayMs: 0 } } });
    fetchMock
      .mockImplementationOnce(async () => { throw new Error("ECONNRESET"); })
      .mockResolvedValueOnce(res(200));
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(out.response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("throws when the only url fails with network error and no retries left", async () => {
    const ex = makeExec({ baseUrl: "https://x/api", retry: { 502: { attempts: 0 } } });
    // mockImplementationOnce (not persistent) avoids vitest flagging a reused rejection.
    fetchMock.mockImplementationOnce(async () => { throw new Error("boom"); });
    let thrown = null;
    try {
      await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    } catch (e) {
      thrown = e;
    }
    expect(thrown?.message).toBe("boom");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("BaseExecutor.execute — computeRetryDelay hook veto", () => {
  it("only invokes computeRetryDelay when status has retry config", async () => {
    const ex = makeExec({ baseUrl: "https://x/api", retry: { 503: { attempts: 1, delayMs: 0 } } });
    ex.computeRetryDelay = vi.fn().mockResolvedValue(0);
    fetchMock.mockResolvedValueOnce(res(500));
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(out.response.status).toBe(500);
    expect(ex.computeRetryDelay).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("hook returning false skips retry (uses fallback path)", async () => {
    const ex = makeExec({ baseUrl: "https://x/api", retry: { 429: { attempts: 5, delayMs: 0 } } });
    ex.computeRetryDelay = vi.fn().mockResolvedValue(false);
    fetchMock.mockResolvedValueOnce(res(429));
    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    // hook vetoes retry → no fallback url → returns the 429 response as-is
    expect(out.response.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("per-request retry overrides (#6203)", () => {
  it.each([
    { retry: false }, { retry: { 503: { attempts: 0 } } }, { maxWindowMs: 900 },
  ])("returns the original response before retry delays or URL fallback for %j", async policy => {
    const { getAttemptBudget } = await import("../../open-sse/services/attemptBudget.js");
    const attemptBudget = getAttemptBudget({ settings: { providerAttemptBudget: { test: policy } } }, "test", "m");
    const ex = makeExec({ baseUrls: ["https://first", "https://next"] });
    const response = new Response("original", { status: 503 });
    fetchMock.mockResolvedValueOnce(response).mockResolvedValueOnce(res(200));
    const out = await ex.execute({ model: "m", body: {}, credentials: creds, attemptBudget });
    expect(out.skipAccountRetry).toBe(true);
    expect(await out.response.text()).toBe("original");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([429, 503])("does not retry or change URLs after an explicit HTTP %i no-retry decision", async status => {
    const ex = makeExec({ baseUrls: ["https://first", "https://next"], retry: { [status]: { attempts: 1, delayMs: 0 } } });
    const response = new Response("terminal", { status, headers: { "x-should-retry": "false" } });
    fetchMock.mockResolvedValueOnce(response).mockResolvedValueOnce(res(200));
    const result = await ex.execute({ model: "m", body: {}, credentials: creds });
    expect(result.response).toBe(response);
    expect(await result.response.text()).toBe("terminal");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not enter transport when preparing the body consumed the window", async () => {
    const { getAttemptBudget, AttemptWindowExpired } = await import("../../open-sse/services/attemptBudget.js");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const attemptBudget = getAttemptBudget({ settings: { providerAttemptBudget: { test: { maxWindowMs: 10 } } } }, "test", "m");
      const ex = makeExec({ baseUrls: ["https://first", "https://next"] });
      const body = { toJSON() { vi.setSystemTime(Date.now() + 10); return { messages: [] }; } };
      fetchMock.mockResolvedValue(res(200));
      await expect(ex.execute({ model: "m", body, credentials: creds, attemptBudget })).rejects.toBeInstanceOf(AttemptWindowExpired);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("does not leak a disabled retry setting into a shared executor", async () => {
    const { getAttemptBudget } = await import("../../open-sse/services/attemptBudget.js");
    const attemptBudget = getAttemptBudget({ settings: { providerAttemptBudget: { test: { retry: false } } } }, "test", "m");
    const ex = makeExec({ baseUrl: "https://first", retry: { 502: { attempts: 1, delayMs: 0 } } });
    fetchMock.mockRejectedValueOnce(Error("offline")).mockResolvedValueOnce(res(502)).mockResolvedValueOnce(res(200));
    const args = { model: "m", body: {}, credentials: creds };
    await expect(ex.execute({ ...args, attemptBudget })).rejects.toThrow("offline");
    expect((await ex.execute(args)).response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
