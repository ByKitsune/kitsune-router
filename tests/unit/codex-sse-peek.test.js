import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodexExecutor } from "../../open-sse/executors/codex.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { createErrorResult, parseUpstreamError } from "../../open-sse/utils/error.js";
import { classifyAvailabilityError } from "../../open-sse/services/accountFallback.js";
import { convertResponsesStreamToJson } from "../../open-sse/transformer/streamToJsonConverter.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

const encoder = new TextEncoder();
const openStreams = [];
const nativeStreaming = { sourceFormat: FORMATS.OPENAI_RESPONSES, clientWantsStream: true };
const opening = { response: { id: "resp_opening", status: "in_progress", output: [], usage: null } };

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
    fail(error) { closed = true; controller.error(error); },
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

  it.each([nativeStreaming, { sourceFormat: FORMATS.OPENAI }])(
    "distinguishes a buffered bootstrap billing rejection from an accepted $sourceFormat generation", async options => {
      const source = upstream(frame("response.created", opening));
      source.enqueue(frame("response.in_progress", opening));
      source.enqueue(frame("error", { error: { code: "billing_hard_limit_reached", type: "insufficient_quota" } }));
      vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
      const result = await execute(new CodexExecutor(), undefined, options);
      expect(result.response.status).toBe(402);
      expect((await result.response.json()).error.code).toBe("billing_hard_limit_reached");
      expect(result.skipAccountRetry).toBe(true);
      expect(proxyAwareFetch).toHaveBeenCalledOnce();
      expect(source.cancel).toHaveBeenCalledOnce();
    },
  );

  it("releases an empty native handshake without waiting for a later rejection", async () => {
    const prefix = frame("response.created", opening);
    const source = upstream(prefix);
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    let result;
    const request = execute(new CodexExecutor(), undefined, nativeStreaming).then(value => { result = value; });
    await vi.advanceTimersByTimeAsync(0);
    expect(result?.response.status).toBe(200);
    const late = frame("error", { error: { code: "credit_balance_exhausted" } });
    source.enqueue(late);
    source.close();
    await request;
    expect(await result.response.text()).toBe(prefix + late);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("recognizes a fragmented data-only queue prelude and typeless error with nested retry hints", async () => {
    const source = upstream(frame("response.created", opening, "\r\n") + ": keep-alive\r");
    source.response.headers.set("Retry-After", "15");
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const request = execute();
    await vi.advanceTimersByTimeAsync(450);
    const suffix = encoder.encode('\n\r\ndata: {"type":"keepalive"}\r\n \t\r\n'
      + 'data: {"type":"response.metadata","note":"等待"}\r\nevent: error\r\n'
      + 'data: {"error":{"code":"server_is_overloaded","message":"Busy",\r\n'
      + 'data: "headers":{"ReTrY-AfTeR-mS":"344100","private":"not-for-client"}}}\r\n\r\n');
    for (const byte of suffix) source.enqueue(Uint8Array.of(byte));
    const result = await request;
    expect(result.response.status).toBe(503);
    expect(result.skipAccountRetry).toBe(true);
    expect(result.response.headers.get("Retry-After")).toBe("345");
    expect(await result.response.json()).toEqual({ error: { message: "Busy", type: "server_error", code: "service_unavailable" } });
    expect(source.cancel).toHaveBeenCalledOnce();
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("matches the complete overload diagnostic, not text embedded in an unrelated refusal", async () => {
    const message = "Our servers are currently overloaded. Please try again later.";
    const exact = upstream(frame("response.failed", { response: { error: { message } } }));
    const nearMiss = frame("error", { error: { message: `Rejected text: "${message}"` } });
    const other = upstream(nearMiss);
    other.close();
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(exact.response).mockResolvedValueOnce(other.response);
    const first = await execute();
    expect(first.response.status).toBe(503);
    expect((await first.response.json()).error.message).toBe(message);
    expect(await (await execute()).response.text()).toBe(nearMiss);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["unknown output", frame("response.future.delta", { delta: "new data" })],
    ["nonempty whitespace text", frame("response.output_text.delta", { delta: " " })],
    ["hosted tool activity", frame("response.web_search_call.searching", { item_id: "search" })],
    ["partial image", frame("response.image_generation_call.partial_image", { partial_image_b64: "aQ==" })],
    ["generated reasoning opener", frame("response.output_item.added", { item: { type: "reasoning", summary: [{ text: "generated" }] } })],
    ["unreadable frame", 'data: {"type":"response.output_text.delta"\n\n'],
    ["cancelled response", frame("response.cancelled")],
    ["sentinel", "data:[DONE]\n\n"],
  ])("never resends or swallows %s before a retryable error", async (_name, output) => {
    const wire = output + frame("error", { error: { code: "credit_balance_exhausted" } });
    const source = upstream(wire);
    source.close();
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const { response } = await execute();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(wire);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each([
    [{ code: "account_deactivated", type: "usage_limit_reached" }, "account_deactivated", "account_deactivated"],
    [{ code: "workspace_deactivated" }, "workspace_deactivated", "account_deactivated"],
    [{ code: "account_suspended" }, "account_suspended", "account_suspended"],
    [{ error: "account_suspended", message: "This content was flagged for possible cybersecurity risk." }, "account_suspended", "account_suspended"],
    [{ code: "unsupported_country_region_territory" }, "unsupported_country_region_territory", undefined],
    [{ type: "forbidden_error", message: "This account only allows Codex official clients" }, "official_client_required", undefined],
    [{ code: "abuse_detected" }, "abuse_detected", undefined],
  ])("passes only verified native access evidence from an SSE %j to Core", async (error, code, reason) => {
    const source = upstream(frame("error", { error: {
      message: "private address", providerAccessFailure: "account_suspended", resets_in_seconds: 100,
      headers: { "retry-after": "315" }, ...error,
    } }));
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const executor = new CodexExecutor();
    const result = await execute(executor, undefined, nativeStreaming);
    expect(result.response.status).toBe(403);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(result.response.headers.has("retry-after")).toBe(false);
    const body = await result.response.clone().json();
    expect(body.error.code).toBe(code);
    expect(JSON.stringify(body)).not.toMatch(/private|providerAccessFailure|official clients|resets_in_seconds/);
    const parsed = await parseUpstreamError(result.response, executor);
    expect(parsed.statusCode).toBe(403);
    expect(parsed.code).toBe(reason ? "upstream_account_restricted" : "upstream_request_blocked");
    expect(parsed.noReplay).toBe(true);
    expect(parsed.providerAccessFailure).toBe(reason);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it.each([
    ["invalid_value", { code: "invalid_value", type: "usage_limit_reached",
      param: "input", message: "Audio input is not supported by this model." }],
    ["cyber_policy", { code: "cyber_policy", type: "invalid_request", message: "Policy refusal" }],
    ["content_policy_violation", { code: "content_policy_violation", type: "error", message: "Content declined" }],
  ])("preserves a %s request rejection rather than cooling the account", async (code, error) => {
    const source = upstream(frame("response.failed", { response: { status: "failed", error } }));
    source.response.headers.set("Retry-After", "120");
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const { response } = await execute();
    expect(response.status).toBe(400);
    expect(response.headers.has("retry-after")).toBe(false);
    if (code !== "invalid_value") expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error).toMatchObject({ code, ...(error.param && { param: error.param }) });
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("keeps a generic content denial terminal without disclosing the provider's opaque diagnostic", async () => {
    const source = upstream(frame("error", { error: { code: "content_policy_violation",
      message: "private address", providerAccessFailure: "account_suspended" } }));
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const { response } = await execute();
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toMatchObject({ code: "content_policy_violation", type: "invalid_request_error" });
    expect(JSON.stringify(body)).not.toMatch(/private|account_suspended/);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("does not turn a quoted refusal or untrusted access marker into a ban", async () => {
    const source = upstream(frame("error", { error: { code: "invalid_parameter", providerAccessFailure: "account_deactivated",
      message: 'Invalid value "This account only allows Codex official clients"', details: [{ code: "account_suspended" }] } }));
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const executor = new CodexExecutor();
    const { response } = await execute(executor);
    const parsed = await parseUpstreamError(response, executor);
    expect(parsed).toMatchObject({ statusCode: 400, code: "invalid_parameter" });
    expect(parsed.providerAccessFailure).toBeUndefined();
  });

  it.each([
    { retryable: false }, { headers: { "X-Should-Retry": "FALSE" } },
  ])("passes explicit embedded retry veto %j through the pre-admission boundary", async fields => {
    const source = upstream(frame("error", { error: { code: "server_is_overloaded", message: "Busy", ...fields } }));
    source.response.headers.set("retry-after", "210");
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const { response } = await execute();
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(response.headers.has("retry-after")).toBe(false);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("does not promote a retryable error on a partial response or an invalid UTF-8 frame", async () => {
    const text = frame("error", { error: { code: "insufficient_quota", message: "declined" } });
    const wire = encoder.encode(text);
    const damaged = wire.slice();
    damaged[text.indexOf("declined")] = 0xff;
    for (const [bytes, headers] of [[wire, { "Content-Length": String(wire.length + 1) }], [damaged, {}]]) {
      vi.mocked(proxyAwareFetch).mockResolvedValueOnce(new Response(bytes, {
        headers: { "content-type": "text/event-stream", ...headers },
      }));
      const { response } = await execute();
      expect(response.status).toBe(200);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    }
    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
  });

  it("never discards already queued metered work in a matching response.failed tail", async () => {
    const error = { type: "insufficient_quota", code: "credit_balance_exhausted" };
    const first = frame("response.created", opening) + frame("error", { error });
    const last = frame("response.failed", {
      response: { id: opening.response.id, status: "failed", error, usage: { input_tokens: 19, output_tokens: 7 } },
    });
    const source = upstream(first);
    source.enqueue(last);
    source.close();
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const { response } = await execute();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(first + last);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("passes a metered refusal read in two queued chunks through to the buffered collector once", async () => {
    const error = { code: "invalid_prompt", message: "Prompt declined." };
    const first = frame("error", { error });
    const usage = { input_tokens: 19, output_tokens: 2, total_tokens: 21 };
    const last = frame("response.failed", { response: { status: "failed", error, usage } });
    const source = upstream(first);
    source.enqueue(last);
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const { response } = await execute();
    expect(response.status).toBe(200);
    expect(await convertResponsesStreamToJson(response.body)).toMatchObject({ status: "failed", error, usage });
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    expect(source.cancel).toHaveBeenCalledOnce();
  });

  it("bounds an oversized prefix without classifying an error beyond the 256 KiB peek", async () => {
    const wire = `:${" ".repeat(256 * 1024)}\n\n` + frame("error", { error: { code: "insufficient_quota" } });
    const source = upstream(wire);
    source.close();
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const { response } = await execute();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(wire);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("preserves a broken upstream read after a handshake rather than repeating the POST", async () => {
    const prefix = frame("response.created", opening);
    const source = upstream(prefix);
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const pending = execute();
    await vi.advanceTimersByTimeAsync(0);
    const disconnect = new Error("synthetic upstream disconnected");
    source.fail(disconnect);
    const { response } = await pending;
    const reader = response.body.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(prefix);
    await expect(reader.read()).rejects.toBe(disconnect);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
    expect(source.response.body.locked).toBe(false);
  });

  it("hands off a stalled split prelude at one second, preserving the pending read and later abort", async () => {
    const source = upstream("event: response.metadata\r");
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const abort = new AbortController();
    let response;
    const request = execute(new CodexExecutor(), abort.signal).then(value => { response = value.response; });
    await vi.advanceTimersByTimeAsync(999);
    expect(response).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await request;
    const reader = response.body.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("event: response.metadata\r");
    const continuation = '\ndata: {"type":"response.metadata"}\r\n\r\n';
    source.enqueue(continuation);
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(continuation);
    const tail = reader.read();
    abort.abort(new Error("offline caller left"));
    await expect(tail).rejects.toBe(abort.signal.reason);
    expect(source.cancel).toHaveBeenCalledExactlyOnceWith(abort.signal.reason);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("keeps HTTP and in-band reset epochs in their native units and rejects impossible epochs", async () => {
    const now = 1_900_000_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      for (const resets_at of [now / 1000 + 60, now + 60_000, Number.MAX_SAFE_INTEGER]) {
        const error = { type: "usage_limit_reached", resets_at, resets_in_seconds: 20, headers: { "retry-after-ms": "30500" } };
        const source = upstream(frame("error", { error }));
        vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
        const executor = new CodexExecutor();
        const { response } = await execute(executor);
        const expected = resets_at === Number.MAX_SAFE_INTEGER ? 31 : 60;
        expect(response.headers.get("retry-after")).toBe(String(expected));
        const parsed = await parseUpstreamError(response, executor);
        expect(parsed).toMatchObject({ code: "usage_limit_reached", statusCode: 429, resetsAtMs: now + expected * 1000 });
        const raw = await parseUpstreamError(Response.json({ error }, { status: 400 }), executor);
        expect(raw).toMatchObject({ code: "usage_limit_reached", statusCode: 429, resetsAtMs: now + (expected === 31 ? 30_500 : 60_000) });
      }
    } finally {
      clock.mockRestore();
    }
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
    ["translated streaming", {}, ""],
    ["native Responses streaming", nativeStreaming, ""],
    ["only whitespace and queue comments", {}, " \t\r\n\r\n: keep-alive\r\n\r\n"],
  ])("falls back to the next account for a completely empty 200 stream (%s; decolua/9router#6031)", async (_name, options, wire) => {
    const source = upstream(wire);
    source.close();
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(source.response);
    const { response } = await execute(new CodexExecutor(), undefined, options);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { message: "Codex stream ended without output" } });
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });
});
