import { afterEach, describe, expect, it, vi } from "vitest";
import { checkFallbackError, isRequestValidationError } from "../../open-sse/services/accountFallback.js";
import { getAttemptBudget } from "../../open-sse/services/attemptBudget.js";
import { handleComboChat, handleFusionChat } from "../../open-sse/services/combo.js";
import { createErrorResult, errorResponse, parseUpstreamError, unavailableResponse } from "../../open-sse/utils/error.js";
import { unconfirmedDelivery } from "../../open-sse/config/accountTransport.js";

const log = { info() {}, warn() {} };
const base = { body: { messages: [{ role: "user", content: "Keep this complete" }] }, models: ["a/one", "b/two"], log };
const answer = () => Response.json({ choices: [{ message: { content: "accepted" } }] });
const events = wire => new Response(wire, { headers: { "content-type": "text/event-stream" } });
const mixed = "Temporary capacity and usage limits are both blocking requests. Please try again shortly.";
const quota = seconds => errorResponse(429, "Usage limit reached", { code: "usage_limit_reached" }, seconds);
const overload = seconds => errorResponse(503, "Insufficient temporary capacity", { code: "server_is_overloaded" }, seconds);
const run = (handleSingleModel, extra) => handleComboChat({ ...base, ...extra, handleSingleModel });

afterEach(() => vi.useRealTimers());

describe("availability aggregation across model boundaries", () => {
  it.each(["quota-first", "overload-first", "nested"])('retains both blockers and the earliest valid retry (%s)', async order => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const responses = order === "nested"
      ? [unavailableResponse(503, mixed, new Date(Date.now() + 23000).toISOString(), "retry later"), quota(50)]
      : order === "quota-first" ? [quota(23), overload(50)] : [overload(50), quota(23)];
    const result = await run(() => responses.shift());
    expect(result.status).toBe(503);
    expect(result.headers.get("retry-after")).toBe("23");
    const { error } = await result.json();
    expect(error).toMatchObject({ code: "service_unavailable", message: `${mixed} (retry after 23s)` });
    expect(result.headers.get("x-request-id")).toBe(error.request_id);
    expect(error.message).not.toMatch(/a\/one|b\/two|account|provider/);
  });

  it("returns the earliest-opening 429 with its own diagnostic and signed-date HTTP hint", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-20T00:00:00Z"));
    const first = Response.json({ error: { message: "Quota exceeded. Retry in 8 seconds.", code: "usage_limit_reached" } }, {
      status: 429, headers: { "retry-after": "Fri, 20 Nov 2026 00:00:08 GMT", "x-request-id": "first_attempt" },
    });
    const result = await run((_body, id) => id === "a/one" ? first : quota(60));
    expect(result.status).toBe(429);
    expect(result.headers.get("x-request-id")).toBe("first_attempt");
    expect(result.headers.get("retry-after")).toBe("8");
    expect((await result.json()).error.message).toContain("8 seconds");
  });

  it("does not invent capacity from a local disabled seat or treat its retry time as eligible", async () => {
    const disabled = Response.json({ error: { code: "model_disabled", message: "Disabled by operator" } }, { status: 403, headers: { "retry-after": "1" } });
    const result = await run((_body, id) => id === "a/one" ? quota(30) : disabled);
    expect(result.status).toBe(429);
    expect(result.headers.get("retry-after")).toBe("30");
    expect((await result.json()).error.code).toBe("usage_limit_reached");
  });

  it.each(["-6", "0", "99999999999999999999", "soon", "Fri, 10 Jul 2020 12:00:00 GMT"])("removes an unusable final retry delay: %s", async value => {
    const result = await run(() => Response.json({ error: { message: "Rate limited" } }, { status: 429, headers: { "retry-after": value } }));
    expect(result.status).toBe(429);
    expect(result.headers.get("retry-after")).toBeNull();
  });

  it("keeps a neutral local wait consistent with an earlier quota deadline without guessing a capacity failure", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const locked = unavailableResponse(503, "The requested model is temporarily unavailable. Please try again shortly.",
      new Date(Date.now() + 72000).toISOString(), "later");
    const result = await run((_body, id) => id === "a/one" ? quota(8) : locked);
    expect(result.status).toBe(503);
    expect(result.headers.get("retry-after")).toBe("8");
    expect((await result.json()).error.message).toBe("The requested model is temporarily unavailable. Please try again shortly. (retry after 8s)");
  });

  it("does not attribute somebody else's reset to local budget exhaustion", async () => {
    const result = await run((_body, id) => id === "a/one" ? quota(40)
      : errorResponse(503, "Account attempt budget exhausted", { code: "attempt_budget_exhausted" }));
    expect(result.headers.get("retry-after")).toBeNull();
    expect((await result.json()).error.code).toBe("attempt_budget_exhausted");
  });

  it("does not turn an explicit final quota refusal into a multi-hour retry or an implicit replay", async () => {
    const error = { code: "usage_limit_reached", type: "usage_limit_reached", message: "Usage limit reached", retryable: false };
    const dispatch = vi.fn(() => Response.json({ error }, { status: 429, headers: { "retry-after": "506177" } }));
    const result = await run(dispatch);
    expect(dispatch).toHaveBeenCalledOnce();
    expect(result.status).toBe(429);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(result.headers.has("retry-after")).toBe(false);
    expect((await result.json()).error).toEqual(error);
  });

  it("advances past a quota rejection wrapped as a member 503 without sleeping through a lock", async () => {
    vi.useFakeTimers();
    const dispatch = vi.fn().mockResolvedValueOnce(errorResponse(503, "Quota exceeded", {}, 222)).mockResolvedValueOnce(answer());
    const pending = run(dispatch);
    await vi.advanceTimersByTimeAsync(0);
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect((await (await pending).json()).choices[0].message.content).toBe("accepted");
  });

  it("does not let a local terminal failure pick up an earlier provider's delay", async () => {
    const result = await run((_body, id) => id === "a/one" ? quota(55) : Response.json({ error: { code: "usage_acceptance_failed" } }, {
      status: 503, headers: { "retry-after": "80", "retry-after-ms": "80000" },
    }));
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(result.headers.get("retry-after")).toBeNull();
    expect(result.headers.get("retry-after-ms")).toBeNull();
    expect((await result.json()).error.code).toBe("usage_acceptance_failed");
  });
});

describe("paid and terminal outcomes are not fallback invitations", () => {
  it.each([
    { usage: { cost: 0.0004 } },
    { usage: { completion_tokens_details: { reasoning_tokens: 3 } } },
    { usage: { input_tokens_details: { cache_write_tokens_details: { ttl_12h_tokens: 4 } } } },
    { usage: { inputTokenDetails: { cacheWriteTokens: 7 } } },
    { usage: { cache_creation: { ephemeral_5m_input_tokens: 3 } } },
    { usage_metadata: { tool_use_prompt_token_count: 3 } },
    { response: { usage_metadata: { thoughts_token_count: 3 } } },
    { message: { usage: { cache_creation_input_tokens: 1 } } },
    { x_groq: { usage: { prompt_tokens: 8 } } },
    { usage: { cache_write_invalid: true } },
    { usage: { outputTokens: 2 } },
    { usage: { usage_invalid: true } },
  ])("preserves the complete charged stream including its terminal: %j", async frame => {
    const wire = `data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`;
    const dispatch = vi.fn(() => events(wire));
    const result = await run(dispatch);
    expect(await result.text()).toBe(wire);
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it.each([
    { choices: [{ message: { content: "snapshot answer" }, finish_reason: "stop" }] },
    { choices: [{ delta: { content: [{ type: "text", text: "typed output" }] } }] },
    { choices: [{ error: { code: "upstream_failure" }, finish_reason: "stop" }] },
    { choices: [{ delta: {}, finish_reason: "content_filter" }] },
    { choices: [{ delta: {}, finish_reason: "length" }] },
    { type: "content_block_start", content_block: { type: "text", text: "native opener" } },
    { type: "message_delta", delta: { stop_reason: "refusal" } },
    { type: "response.output_item.done", item: { type: "reasoning", encrypted_content: "opaque" } },
    { response: { error: { message: "interrupted" } } },
    { response: { candidates: [{ content: { parts: [{ fileData: { mimeType: "image/png", fileUri: "gs://fixture/image" } }] } }] } },
    { promptFeedback: { blockReason: "SAFETY" } },
  ])("forwards nonempty, failed and refused events instead of treating the sentinel as an empty success: %j", async frame => {
    const wire = `event: message\r\ndata: ${JSON.stringify(frame)}\r\n\r\ndata: [DONE]\r\n\r\n`;
    const dispatch = vi.fn(() => events(wire));
    const result = await run(dispatch);
    expect(await result.text()).toBe(wire);
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it.each(["", "\r\n\r\n"])("keeps a fragmented JSON document behind an SSE label when the client omitted stream (separator %j)", async separator => {
    const json = JSON.stringify({ choices: [{ message: { content: "answer" }, finish_reason: "stop" }] });
    const chunks = [" \r\n", json.slice(0, 12), json.slice(12), `${separator}data: [DONE]\r\n\r\n`];
    const source = new ReadableStream({ start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    } });
    const dispatch = vi.fn().mockResolvedValueOnce(events(source)).mockResolvedValueOnce(answer());
    const result = await run(dispatch);
    expect(await result.text()).toBe(chunks.join(""));
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it("still advances on uncharged provisional choices followed by a genuinely empty terminal", async () => {
    const wire = 'data: {"choices":[{"delta":{},"finish_reason":"in_progress"}],"usage":{"cost":0,"total_tokens":0}}\n\ndata: [DONE]\n\n';
    const dispatch = vi.fn().mockResolvedValueOnce(events(wire)).mockResolvedValueOnce(answer());
    const result = await run(dispatch);
    expect((await result.json()).choices[0].message.content).toBe("accepted");
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it("does not peek or resubmit an explicitly non-retryable live stream", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const attempt = vi.fn(() => new Response(new ReadableStream({ cancel }), { headers: {
      "Content-Type": "text/event-stream", "X-Should-Retry": "FALSE",
    } }));
    let result;
    const pending = run(attempt).then(r => { result = r; });
    await vi.advanceTimersByTimeAsync(0);
    expect(result?.status).toBe(200);
    await result.body.cancel();
    expect(cancel).toHaveBeenCalledOnce();
    await pending;
  });

  it("hands a slow live stream through nested combos within one peek window", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    let response;
    const leaf = vi.fn(() => events(new ReadableStream({ cancel })));
    const pending = run(() => run(() => run(leaf))).then(result => { response = result; });
    await vi.advanceTimersByTimeAsync(175);
    expect(response?.status).toBe(200);
    await response.body.cancel();
    expect(cancel).toHaveBeenCalledOnce();
    expect(leaf).toHaveBeenCalledOnce();
    await pending;
  });

  it.each([
    { usage: { cost: 0.02 } },
    { error: { usage: { input_tokens: 5 } } },
    { usage: { outputTokenDetails: { reasoningTokens: 4 } } },
    { response: { output: [{ type: "message", content: [{ type: "output_text", text: "generated" }] }] } },
    { data: { response: { usage_metadata: { total_token_count: 7 } } } },
    { usage: { usage_invalid: true } },
    { error: { retryable: false } },
  ])("vetoes a charged or explicit terminal HTTP failure before status rewriting: %j", async extra => {
    const failure = { ...extra, error: { message: "Quota exhausted", ...extra.error } };
    const attempt = vi.fn(() => Response.json(failure, { status: 500, headers: { "retry-after": "40" } }));
    const result = await run(attempt);
    expect(attempt).toHaveBeenCalledOnce();
    expect(result.status).toBe(500);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(result.headers.has("retry-after")).toBe(false);
    expect(await result.json()).toEqual(failure);
  });

  it("does not treat rejected inputs, arbitrary nested examples or zero charges as payment", async () => {
    const attempt = vi.fn().mockResolvedValueOnce(Response.json({
      error: { message: "Quota exceeded", input: { usage: { cost: 99 } } },
      usage: { cost: 0, prompt_tokens: 0 }, request: { max_tokens: 80 },
    }, { status: 429 })).mockResolvedValueOnce(answer());
    expect((await (await run(attempt)).json()).choices[0].message.content).toBe("accepted");
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it.each([unconfirmedDelivery(), Object.assign(new Error("internal details"), { code: "usage_acceptance_failed" })])("stops on a thrown local replay veto", async error => {
    const attempt = vi.fn(() => { throw error; });
    const result = await run(attempt);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(await result.text()).not.toContain(error.message);
    expect(attempt).toHaveBeenCalledOnce();
  });

  it("cancels the error body reader, not just a clone, when the caller leaves", async () => {
    const caller = new AbortController();
    const started = Promise.withResolvers();
    const cancel = vi.fn(() => new Promise(() => {}));
    const source = new ReadableStream({ pull: () => started.resolve(), cancel }, { highWaterMark: 0 });
    const attempt = vi.fn(() => new Response(source, { status: 503 }));
    const pending = run(attempt, { signal: caller.signal });
    await started.promise;
    caller.abort(new DOMException("caller deadline", "TimeoutError"));
    expect((await pending).status).toBe(499);
    expect(attempt).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledWith(caller.signal.reason);
    expect(source.locked).toBe(false);
  });

  it("bounds stalled and incomplete JSON inspection without authorizing a second request", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const source = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"usage":')); }, cancel });
    const attempt = vi.fn(() => new Response(source, { status: 503, headers: { "content-type": "application/json" } }));
    const pending = run(attempt);
    await vi.advanceTimersByTimeAsync(11000);
    const result = await pending;
    expect(result.status).toBe(503);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(cancel).toHaveBeenCalledOnce();
    expect(attempt).toHaveBeenCalledOnce();
  });
});

describe("exact provider context ceilings (#4796)", () => {
  it.each([
    { message: "prompt is too long: 233153 tokens > 200000 maximum" },
    { message: "the request exceeds the available context size" },
    { message: "Input token exceed the limit", code: "quota_limit_reached" },
  ])("advances only the destination, never the credential: $message", async error => {
    const parsed = await parseUpstreamError(Response.json({ error: { type: "invalid_request_error", ...error } }, { status: 400, headers: { "Retry-After": "80" } }));
    expect(isRequestValidationError(400, parsed)).toBe(true);
    expect(checkFallbackError(400, parsed)).toEqual({ shouldFallback: false, cooldownMs: 0 });
    const rejection = createErrorResult(400, `[400]: ${parsed.message}`, parsed.resetsAtMs, parsed).response;
    const dispatch = vi.fn().mockResolvedValueOnce(rejection).mockResolvedValueOnce(answer());
    const result = await run(dispatch);
    expect(result.status).toBe(200);
    expect(dispatch.mock.calls.map(([body, id]) => [body, id])).toEqual(base.models.map(id => [base.body, id]));
  });

  it.each([
    { message: "prompt is too long: 50 tokens > 200000 maximum" },
    { message: "prompt is too long: 240000 tokens > 200000 maximum", code: "invalid_parameter" },
    { message: "Invalid role 'the request exceeds the available context size'" },
    { message: "the request exceeds the available context size", code: "invalid_value" },
    { message: "Input token exceed the limit", code: "quota_limit_reached", type: "invalid_argument" },
  ])("does not replay contradictory or quoted rejections: $message", async error => {
    const dispatch = vi.fn(() => Response.json({ error }, { status: 400 }));
    expect((await run(dispatch)).status).toBe(400);
    expect(dispatch).toHaveBeenCalledOnce();
  });
});

it("shares account and time limits across declared model synonyms without merging distinct models (#6203)", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const context = { settings: { providerAttemptBudget: { deepseek: { maxAttempts: 1, maxWindowMs: 25 } }, comboAttemptBudget: { nested: { retry: false } } } };
  const dispatch = vi.fn(() => answer());
  const result = await handleFusionChat({ ...base, models: ["deepseek-v4-flash", "deepseek-flash", "custom-flash"],
    handleSingleModel(_body, model, panel) {
      if (!panel) return answer();
      const budget = getAttemptBudget(context, "deepseek", model, ["nested"]);
      if (budget.atLimit()) return errorResponse(503, "Account attempt budget exhausted", { code: "attempt_budget_exhausted" });
      budget.admit();
      return dispatch(model);
    },
  });
  expect(result.status).toBe(200);
  expect(dispatch.mock.calls).toEqual([["deepseek-v4-flash"], ["custom-flash"]]);
  vi.setSystemTime(Date.now() + 25);
  const late = getAttemptBudget(context, "deepseek", "deepseek-v4.1-flash");
  expect(late.expired()).toBe(true);
  expect(late.canRetry(503)).toBe(false);
});
