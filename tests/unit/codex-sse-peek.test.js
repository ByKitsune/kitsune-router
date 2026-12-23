import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodexExecutor } from "../../open-sse/executors/codex.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { createErrorResult, parseUpstreamError } from "../../open-sse/utils/error.js";
import { classifyAvailabilityError } from "../../open-sse/services/accountFallback.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

const encoder = new TextEncoder();
const openStreams = [];
const nativeStreaming = { sourceFormat: FORMATS.OPENAI_RESPONSES, clientWantsStream: true };

function frame(type, fields = {}, newline = "\n") {
  return `event: ${type}${newline}data: ${JSON.stringify({ type, ...fields })}${newline}${newline}`;
}

function upstream(prefix = "", contentType = "text/event-stream", acknowledgeCancel) {
  let controller;
  let closed = false;
  const cancel = vi.fn(() => {
    closed = true;
    return acknowledgeCancel?.();
  });
  const body = new ReadableStream({
    start(value) {
      controller = value;
      if (prefix) controller.enqueue(encoder.encode(prefix));
    },
    cancel,
  });
  const source = {
    response: new Response(body, { headers: { "Content-Type": contentType } }),
    cancel,
    enqueue(value) { controller.enqueue(typeof value === "string" ? encoder.encode(value) : value); },
    close() {
      if (!closed) {
        closed = true;
        controller.close();
      }
    },
  };
  openStreams.push(source);
  return source;
}

function execute(executor = new CodexExecutor(), signal, options = {}) {
  return executor.execute({
    model: "gpt-5.5",
    body: { input: "hello" },
    stream: true,
    credentials: { accessToken: "test-token" },
    signal,
    ...options,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.mocked(proxyAwareFetch).mockReset();
});

afterEach(() => {
  for (const source of openStreams.splice(0)) source.close();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("Codex preheader SSE inspection", () => {
  it.each(["response.created", "response.in_progress"])("releases a complete native %s without waiting for semantic output", async type => {
    const created = frame(type, { response: { id: "resp_startup", status: "in_progress" } }, "\r\n");
    const source = upstream(created.slice(0, -2));
    const translated = upstream(created);
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response).mockResolvedValueOnce(translated.response);
    let nativeResult, chatResult;
    const native = execute(new CodexExecutor(), undefined, nativeStreaming).then(result => { nativeResult = result; });
    await vi.advanceTimersByTimeAsync(0);
    expect(nativeResult).toBeUndefined();
    source.enqueue("\r\n");
    const chat = execute().then(result => { chatResult = result; });
    await vi.advanceTimersByTimeAsync(0);
    expect(nativeResult?.response.status).toBe(200);
    expect(chatResult).toBeUndefined();
    await native;
    const reader = nativeResult.response.body.getReader();
    const first = await reader.read();
    const second = await reader.read();
    expect(new TextDecoder().decode(first.value) + new TextDecoder().decode(second.value)).toBe(created);

    // The upstream's first content is deliberately delayed for 400 virtual ms.
    await vi.advanceTimersByTimeAsync(400);
    expect(chatResult).toBeUndefined();
    const semantic = frame("response.output_text.delta", { delta: "Answer" });
    source.enqueue(semantic);
    translated.enqueue(semantic);
    source.close();
    translated.close();
    await chat;
    expect(await chatResult.response.text()).toBe(created + semantic);
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(semantic);
    expect((await reader.read()).done).toBe(true);
  });

  it.each([true, false])("honors native startup and overload wire order in a single chunk (startup first: %s)", async startupFirst => {
    const created = frame("response.created", { response: { id: "resp_order", status: "in_progress" } });
    const overload = frame("error", { error: { code: "server_is_overloaded", message: "Busy" } });
    const wire = startupFirst ? created + overload : overload + created;
    const source = upstream(wire);
    source.close();
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const executor = new CodexExecutor();
    executor.config = { ...executor.config, retry: { 503: { attempts: 2, delayMs: 10 } } };
    const { response } = await execute(executor, undefined, nativeStreaming);
    expect(response.status).toBe(startupFirst ? 200 : 503);
    if (startupFirst) expect(await response.text()).toBe(wire);
    else expect(await response.json()).toMatchObject({ error: { message: "Busy" } });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["credit_balance_exhausted", "error", { type: "insufficient_quota", code: "credit_balance_exhausted" }, true],
    ["insufficient_quota", "response.failed", { type: "insufficient_quota" }, false],
  ])("hands off a structured precommit %s error as billing without a same-account retry", async (code, type, error, native) => {
    const fields = type === "error" ? { error } : { response: { status: "failed", error } };
    const source = upstream(frame(type, fields));
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const executor = new CodexExecutor();
    const { response } = await execute(executor, undefined, native ? nativeStreaming : {});
    expect(response.status).toBe(402);
    expect(await response.clone().json()).toMatchObject({ error: { type: "billing_error", code } });
    const { statusCode, message, resetsAtMs, ...diagnostics } = await parseUpstreamError(response, executor);
    const routed = createErrorResult(statusCode, message, resetsAtMs, diagnostics);
    expect(routed.status).toBe(503);
    expect(classifyAvailabilityError(routed.status, routed.error, routed.diagnostics).kind).toBe("billing");
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(source.cancel).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["native startup", frame("response.created", { response: { id: "resp_billing", status: "in_progress" } }), {}, true],
    ["translated chat startup", frame("response.created", { response: { id: "resp_billing", status: "in_progress" } }), {}, false],
    ["text snapshot", frame("response.output_text.done", { text: "Accepted" }), {}, false],
    ["completed output item", frame("response.output_item.done", { item: { type: "message", content: [{ type: "output_text", text: "Accepted" }] } }), {}, false],
    ["tool announcement", frame("response.output_item.added", { item: { type: "function_call", call_id: "call_once", name: "lookup" } }), {}, false],
    ["measured usage", "", { usage: { input_tokens: 7, output_tokens: 2 } }, false],
  ])("replays a later billing error after %s without another attempt", async (_case, prefix, metadata, native) => {
    const wire = prefix + frame("error", { error: { type: "insufficient_quota", code: "credit_balance_exhausted" }, ...metadata });
    const source = upstream(wire);
    source.close();
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const { response } = await execute(new CodexExecutor(), undefined, native ? nativeStreaming : {});
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(wire);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
  });

  it("does not treat a Responses JSON caller as a native streaming client", async () => {
    const created = frame("response.created", { response: { id: "resp_json", status: "in_progress" } });
    const source = upstream(created);
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    let result;
    const request = execute(new CodexExecutor(), undefined, { ...nativeStreaming, clientWantsStream: false }).then(value => { result = value; });
    await vi.advanceTimersByTimeAsync(0);
    expect(result).toBeUndefined();
    source.close();
    await request;
    expect(await result.response.text()).toBe(created);
  });

  it.each([false, true])("settles cancellation independently of upstream acknowledgement (after startup: %s)", async afterStartup => {
    const cancellation = Promise.withResolvers();
    const source = upstream(afterStartup ? frame("response.created", { response: { id: "resp_cancel", status: "in_progress" } }) : "",
      "text/event-stream", () => cancellation.promise);
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const controller = new AbortController();
    const reason = new DOMException("Client left", "AbortError");
    let outcome;
    const pending = execute(new CodexExecutor(), controller.signal, nativeStreaming).then(value => { outcome = value; }, error => { outcome = error; });
    try {
      await vi.advanceTimersByTimeAsync(0);
      if (afterStartup) {
        expect(outcome?.response.status).toBe(200);
        const reader = outcome.response.body.getReader();
        await reader.read();
        const next = reader.read();
        controller.abort(reason);
        await expect(next).rejects.toBe(reason);
      } else {
        controller.abort(reason);
        await vi.advanceTimersByTimeAsync(0);
        expect(outcome).toBe(reason);
      }
      expect(source.cancel).toHaveBeenCalledExactlyOnceWith(reason);
      expect(source.response.body.locked).toBe(false);
      expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    } finally {
      if (!controller.signal.aborted) controller.abort(reason);
      cancellation.resolve();
      await pending;
    }
  });

  it("returns during opening/reasoning silence and preserves the outstanding read exactly", async () => {
    const prefix = frame("response.created", { response: { id: "resp_1" } })
      + frame("response.reasoning_summary_text.delta", { delta: "Thinking..." });
    const source = upstream(prefix);
    vi.mocked(proxyAwareFetch).mockResolvedValue(source.response);
    let result;
    const pending = execute().then(value => { result = value; return value; });

    await vi.advanceTimersByTimeAsync(1000);
    expect(result?.response.status).toBe(200);

    const suffix = encoder.encode(frame("response.output_text.delta", { delta: "Hello 🌍" })
      + frame("response.completed", { response: { status: "completed" } }));
    const split = suffix.indexOf(0xf0) + 2;
    source.enqueue(suffix.slice(0, split));
    source.enqueue(suffix.slice(split));
    source.close();
    const bytes = new Uint8Array(await (await pending).response.arrayBuffer());
    expect(bytes).toEqual(encoder.encode(prefix + new TextDecoder().decode(suffix)));
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
  });

  it("keeps inspecting split frames and empty text/tool deltas until a pre-output failure", async () => {
    const source = upstream("event: response.output_text.delta\r");
    vi.mocked(proxyAwareFetch).mockResolvedValue(source.response);
    const pending = execute();
    await vi.advanceTimersByTimeAsync(0);
    source.enqueue('\ndata: {"type":"response.output_text.delta","delta":""}\r\n\r');
    await vi.advanceTimersByTimeAsync(0);
    source.enqueue("\n" + frame("response.function_call_arguments.delta", { delta: "" }, "\r\n")
      + 'event: response.failed\r\ndata: {"type":"response.failed",\r\ndata: "response":{"error":{"message":"Selected model is at capacity. Please try a different model."}}}\r\n\r\n');
    const result = await pending;

    expect(result.response.status).toBe(503);
    expect(await result.response.json()).toMatchObject({
      error: { message: "Selected model is at capacity. Please try a different model." },
    });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(source.cancel).toHaveBeenCalledTimes(1);
  });

  it.each(["response.output_text.delta", "response.function_call_arguments.delta"])(
    "does not retry %s content or a later failure after real output",
    async type => {
      const text = frame(type, { delta: "server_is_overloaded; response.failed; Selected model is at capacity" })
        + frame("response.failed", { response: { error: { message: "service_unavailable_error" } } });
      const source = upstream(text);
      source.close();
      vi.mocked(proxyAwareFetch).mockResolvedValue(source.response);
      const executor = new CodexExecutor();
      executor.config = { ...executor.config, retry: { 503: { attempts: 0, delayMs: 0 } } };
      const result = await execute(executor);

      expect(result.response.status).toBe(200);
      expect(await result.response.text()).toBe(text);
      expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["summary delta", "response.reasoning_summary_text.delta", { item_id: "rs_1", output_index: 0, delta: "Already reasoned" }],
    ["reasoning delta", "response.reasoning_text.delta", { item_id: "rs_1", output_index: 0, delta: "Already reasoned" }],
    ["summary snapshot", "response.reasoning_summary_text.done", { item_id: "rs_1", output_index: 0, text: "Already reasoned" }],
    ["reasoning snapshot", "response.reasoning_text.done", { item_id: "rs_1", output_index: 0, text: "Already reasoned" }],
    ["summary part", "response.reasoning_summary_part.done", { item_id: "rs_1", output_index: 0, part: { type: "summary_text", text: "Already reasoned" } }],
    ["summary item", "response.output_item.done", { output_index: 0, item: { id: "rs_1", type: "reasoning", summary: [{ type: "summary_text", text: "Already reasoned" }] } }],
    ["encrypted item", "response.output_item.done", { output_index: 0, item: { id: "rs_1", type: "reasoning", summary: [], encrypted_content: "opaque-generated-reasoning" } }],
    ["encrypted opener", "response.output_item.added", { output_index: 0, item: { id: "rs_1", type: "reasoning", summary: [], encrypted_content: "opaque-generated-reasoning" } }],
  ])("does not retry after generated %s", async (_name, type, fields) => {
    const text = frame(type, fields) + frame("response.failed", {
      response: { status: "failed", usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 },
        error: { message: "service_unavailable_error" } },
    });
    const source = upstream(text);
    source.close();
    vi.mocked(proxyAwareFetch).mockResolvedValue(source.response);
    const executor = new CodexExecutor();
    executor.config = { ...executor.config, retry: { 503: { attempts: 2, delayMs: 10 } } };
    const result = await execute(executor);
    expect(result.response.status).toBe(200);
    expect(await result.response.text()).toBe(text);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still treats an empty reasoning opener as pre-output when a failure follows", async () => {
    const source = upstream(frame("response.output_item.added", {
      output_index: 0, item: { id: "rs_1", type: "reasoning", summary: [], encrypted_content: "" },
    }) + frame("response.failed", { response: { error: { message: "service_unavailable_error" } } }));
    vi.mocked(proxyAwareFetch).mockResolvedValue(source.response);
    const result = await execute();
    expect(result.response.status).toBe(503);
    expect(source.cancel).toHaveBeenCalledTimes(1);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
  });

  it("does not consume or wait for a non-SSE successful JSON response", async () => {
    const source = upstream("", "application/json");
    vi.mocked(proxyAwareFetch).mockResolvedValue(source.response);
    let result;
    const pending = execute().then(value => { result = value; return value; });
    await vi.advanceTimersByTimeAsync(0);

    expect(result?.response).toBe(source.response);
    source.enqueue('{"output":[]}');
    source.close();
    expect(await (await pending).response.json()).toEqual({ output: [] });
  });

  it("cancels the outstanding upstream read when the replay body is cancelled", async () => {
    const source = upstream(frame("response.created"));
    vi.mocked(proxyAwareFetch).mockResolvedValue(source.response);
    let result;
    execute().then(value => { result = value; });
    await vi.advanceTimersByTimeAsync(1000);
    expect(result?.response.status).toBe(200);

    await result.response.body.cancel("client left");
    expect(source.cancel).toHaveBeenCalledWith("client left");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts a pending peek without waiting for the deadline or retrying", async () => {
    const source = upstream(frame("response.created"));
    vi.mocked(proxyAwareFetch).mockResolvedValue(source.response);
    const controller = new AbortController();
    let outcome;
    execute(new CodexExecutor(), controller.signal).then(
      () => { outcome = "resolved"; },
      error => { outcome = error; },
    );
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);

    expect(outcome?.name).toBe("AbortError");
    expect(source.cancel).toHaveBeenCalledTimes(1);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([{ retry: false }, { maxWindowMs: 900 }])("applies %j to SSE overload before admission", async policy => {
    const { getAttemptBudget } = await import("../../open-sse/services/attemptBudget.js");
    const attemptBudget = getAttemptBudget({ settings: { providerAttemptBudget: { codex: policy } } }, "codex", "m");
    const source = upstream(frame("error", { error: { code: "server_is_overloaded", message: "Busy" } }));
    source.close();
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const result = await execute(new CodexExecutor(), undefined, { attemptBudget });
    expect(result.response.status).toBe(503);
    expect(result.skipAccountRetry).toBe(true);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
  });

  it("leaves a terminal SSE overload intact rather than entering startup retry", async () => {
    const wire = frame("error", { error: { code: "server_is_overloaded", message: "Busy" } });
    const source = upstream(wire);
    source.response.headers.set("x-should-retry", "false");
    source.close();
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const result = await execute();
    expect(await result.response.text()).toBe(wire);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("retains the existing finite transient retry limit", async () => {
    const sources = [upstream(frame("error", { error: { code: "server_is_overloaded", message: "Busy" } })),
      upstream(frame("error", { error: { code: "server_is_overloaded", message: "Still busy" } }))];
    for (const source of sources) source.close();
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(sources[0].response).mockResolvedValueOnce(sources[1].response);
    const executor = new CodexExecutor();
    executor.config = { ...executor.config, retry: { 503: { attempts: 1, delayMs: 10 } } };
    const pending = execute(executor);
    await vi.advanceTimersByTimeAsync(10);
    const result = await pending;

    expect(result.response.status).toBe(503);
    expect(await result.response.json()).toMatchObject({ error: { message: "Still busy" } });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
  });

  it("interrupts transient retry backoff on client abort", async () => {
    const source = upstream(frame("error", { error: { code: "server_is_overloaded", message: "Busy" } }));
    source.close();
    vi.mocked(proxyAwareFetch).mockResolvedValue(source.response);
    const executor = new CodexExecutor();
    executor.config = { ...executor.config, retry: { 503: { attempts: 2, delayMs: 2000 } } };
    const controller = new AbortController();
    let outcome;
    execute(executor, controller.signal).then(
      () => { outcome = "resolved"; },
      error => { outcome = error; },
    );
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);

    expect(outcome?.name).toBe("AbortError");
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports a context overflow as 400, not a retryable 502/503", async () => {
    // Production: an over-long prompt produced context_length_exceeded inside the
    // 200-OK stream. The generic `response.failed` branch turned it into 503, the
    // client saw 502 (which ByKitsune treats as retryable), and every healthy
    // account was locked for 30s in turn for a request that could never succeed.
    const source = upstream(frame("response.failed", {
      response: {
        status: "failed",
        error: {
          code: "context_length_exceeded",
          message: "Your input exceeds the context window of this model. Please adjust your input and try again.",
        },
      },
    }));
    source.close();
    vi.mocked(proxyAwareFetch).mockResolvedValue(source.response);
    const result = await execute();

    expect(result.response.status).toBe(400);
    const body = await result.response.json();
    expect(body.error.code).toBe("context_length_exceeded");
    expect(body.error.message).toMatch(/exceeds the context window/i);
  });

  it("does not rotate accounts for a context overflow (no retry attempt)", async () => {
    const source = upstream(frame("error", {
      error: { code: "context_length_exceeded", message: "exceeds the context window" },
    }));
    source.close();
    vi.mocked(proxyAwareFetch).mockResolvedValue(source.response);
    const executor = new CodexExecutor();
    executor.config = { ...executor.config, retry: { 503: { attempts: 3, delayMs: 10 } } };
    const result = await execute(executor);

    expect(result.response.status).toBe(400);
    // A retry would have called the upstream again; the credential is healthy.
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still treats a genuine overload as a retryable transient error", async () => {
    // The client-error branch must not swallow real gateway faults.
    const source = upstream(frame("error", { error: { code: "server_is_overloaded", message: "Busy" } }));
    source.close();
    vi.mocked(proxyAwareFetch).mockResolvedValue(source.response);
    const executor = new CodexExecutor();
    executor.config = { ...executor.config, retry: { 503: { attempts: 0, delayMs: 10 } } };
    const result = await execute(executor);

    expect(result.response.status).toBe(503);
    const body = await result.response.json();
    expect(body.error.code).toBe("service_unavailable");
  });

  it.each(["HTTP", "SSE"])("honors an authoritative %s Retry-After before considering replay", async format => {
    const response = format === "HTTP"
      ? Response.json({ error: { code: "server_is_overloaded", message: "Busy" } }, { status: 503, headers: { "Retry-After": "75" } })
      : new Response(frame("error", { error: { code: "server_is_overloaded", message: "Busy" } }), {
        headers: { "Content-Type": "text/event-stream", "Retry-After": "75" },
      });
    vi.mocked(proxyAwareFetch).mockResolvedValue(response);
    const executor = new CodexExecutor();
    executor.config = { ...executor.config, retry: { 503: { attempts: 2, delayMs: 10 } } };
    const { response: result } = await execute(executor);
    expect(result.status).toBe(503);
    expect(result.headers.get("retry-after")).toBe("75");
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["ambiguous response.failed", frame("response.failed", { response: { error: { message: "Upstream work failed" } } })],
    ["untyped overloaded text", frame("error", { error: { message: "Unsupported diagnostic field", param: "server_is_overloaded" } })],
    ["accepted overload", frame("response.created", { response: { id: "resp_accepted", status: "in_progress" } })
      + frame("error", { error: { code: "server_is_overloaded", message: "Busy" } })],
  ])("retains the original stream for %s", async (_name, wire) => {
    const source = upstream(wire);
    source.close();
    vi.mocked(proxyAwareFetch).mockResolvedValue(source.response);
    const { response } = await execute();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(wire);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each([
    ["translated streaming", {}],
    ["native Responses streaming", nativeStreaming],
  ])("falls back to the next account for a completely empty 200 stream (%s; decolua/9router#6031)", async (_name, options) => {
    const source = upstream("");
    source.close();
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const { response } = await execute(new CodexExecutor(), undefined, options);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { message: "Codex stream ended without output" } });
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });
});
