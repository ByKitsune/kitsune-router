import { afterEach, describe, expect, it, vi } from "vitest";
import { handleComboChat, handleFusionChat, resetComboRotation, stripMultimodalContent } from "../../open-sse/services/combo.js";
import { checkAttemptWindow, AttemptWindowExpired, getAttemptBudget } from "../../open-sse/services/attemptBudget.js";
import { getActiveAdapterStrategy, getCapacityAdapterModels, stripHistoryForContext } from "../../open-sse/services/capacityAdapter.js";
import { errorResponse, modelRetiredResponse } from "../../open-sse/utils/error.js";
import { UpstreamHeadersTimeout } from "../../open-sse/config/accountTransport.js";

const log = { info() {}, warn() {} };
const body = { messages: [{ role: "user", content: "Reply" }] };
const models = ["fixture/a", "fixture/b"];
const combo = (handleSingleModel, options) => handleComboChat({ log, body, models, ...options, handleSingleModel });
const fusion = (handleSingleModel, options) => handleFusionChat({ log, body, models, ...options, handleSingleModel });
const json = (value, status = 200, headers) => Response.json(value, { status, headers });
const answer = (text, usage) => json({ choices: [{ message: { role: "assistant", content: text }, finish_reason: "stop" }], usage });
const sse = (wire, headers) => new Response(wire, { headers: { "content-type": "text/event-stream", ...headers } });
const encoder = new TextEncoder();
const zero = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
const hollow = { choices: [{ message: { role: "assistant", content: "" }, finish_reason: "in_progress" }], usage: zero };
const quota = seconds => errorResponse(429, "Usage limit reached", { code: "usage_limit_reached" }, seconds);
const overload = seconds => errorResponse(503, "Server overloaded", { code: "server_is_overloaded" }, seconds);
const credit = seconds => errorResponse(503, "Insufficient credits", { code: "insufficient_credits" }, seconds);

afterEach(() => {
  resetComboRotation();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("JSON and SSE combo admission", () => {
  it.each([false, undefined])("retains exact native JSON bytes when stream=%s, including split UTF-8", async stream => {
    const wire = '{ "choices": [{"message":{"role":"assistant","content":"答"},"finish_reason":"stop"}] }';
    const bytes = encoder.encode(wire);
    const split = bytes.indexOf(0xe7) + 1;
    const response = new Response(new ReadableStream({ start(c) {
      c.enqueue(bytes.subarray(0, split)); c.enqueue(bytes.subarray(split)); c.close();
    } }), { headers: { "content-type": "application/json; charset=utf-8", "x-request-id": "first" } });
    const dispatch = vi.fn().mockReturnValueOnce(response).mockImplementation(() => quota(90));
    const result = await combo(dispatch, { body: { ...body, stream } });
    expect(result.headers.get("x-request-id")).toBe("first");
    expect(await result.text()).toBe(wire);
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it.each([hollow, { text: "" }, { choices: [{ delta: { role: "assistant" }, finish_reason: null }], usage: zero }])(
    "advances only on a recognized empty JSON shell: %j", async empty => {
      const dispatch = vi.fn().mockImplementationOnce(() => json(empty)).mockImplementationOnce(() => answer("fallback"));
      const result = await combo(dispatch);
      expect((await result.json()).choices[0].message.content).toBe("fallback");
      expect(dispatch.mock.calls.map(([, id]) => id)).toEqual(models);
    });

  it("never reports an all-empty JSON run as HTTP 200", async () => {
    const result = await combo(() => json(hollow));
    expect(result.status).toBe(502);
    expect((await result.json()).error.code).toBe("empty_response");
  });

  it.each([
    { choices: [{ message: { content: "" }, finish_reason: "stop" }] },
    { choices: [], text: "answer" },
    { choices: [{ message: { content: "", thinking: "internal" }, finish_reason: null }] },
    { choices: [{ message: { content: { text: "opaque" } }, finish_reason: "in_progress" }] },
    { choices: [{ message: { reasoning: { encrypted: "token" } }, finish_reason: null }] },
    { choices: [{ message: { content: "", tool_calls: [{ id: "foo" }] } }] },
    { choices: [{ message: { content: "", images: [{ image_url: "image" }] } }] },
    { choices: [{ message: { role: "assistant" } }, { message: { content: "second choice" } }] },
    { ...hollow, usage: { cost: 0.002 } },
    { ...hollow, totalUsage: { outputTokenDetails: { reasoningTokens: 7 } } },
    { ...hollow, usage: { input_tokens: "unreported" } },
    { ...hollow, response: { error: { code: "reported", usage: { total_tokens: 1 } } } },
    { ...hollow, error: { code: "partial", usage: { cost: 0.1 } } },
    { type: "message", content: [{ type: "thinking", thinking: "collected", signature: "signed" }], stop_reason: "end_turn" },
    { object: "response", status: "incomplete", output: [], error: { code: "content_filter" } },
    { object: "response", output: [{ type: "custom_tool_call", input: "" }] },
    { response: { candidates: [{ finishReason: "STOP", content: { parts: [{ inlineData: { data: "image" } }] } }] } },
  ])("does not replace a native result or a receipt with another attempt: %j", async payload => {
    const dispatch = vi.fn(() => json(payload));
    const result = await combo(dispatch);
    expect(await result.json()).toEqual(payload);
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it.each([
    ["soft error", () => json({ error: { status: 429, code: "quota_exceeded", message: "Quota exceeded", debug: "private" } }), 429],
    ["flat error", () => json({ type: "error", code: "invalid_request_error", message: "Invalid input" }), 400],
    ["truncated JSON", () => new Response('{"usage":', { headers: { "content-type": "application/json" } }), 502],
    ["empty 200", () => new Response(null), 502],
    ["empty SSE", () => sse(""), 502],
    ["HTML behind SSE", () => sse("<html>Bad gateway</html>"), 502],
    ["partial SSE", () => sse("data: [DONE]\n\n", { "content-length": "2000" }), 502],
    ["error list", () => json({ errors: [{ message: "private" }] }), 502],
    ["paid error", () => json({ error: { code: "server_error", message: "Interrupted" }, usage: { cost: 5 } }), 502],
    ["invalid UTF-8", () => new Response(new Uint8Array([0xff]), { headers: { "content-type": "application/json" } }), 502],
    ["partial representation", () => json(hollow, 200, { "content-range": "bytes 0-22/90" }), 502],
    ["truncated failure", () => json({ error: { message: "overloaded" } }, 503, { "content-length": "9000" }), 503],
    ["headers deadline", () => { throw new UpstreamHeadersTimeout(20); }, 503],
  ])("stops a nested chain on %s", async (_name, get, status) => {
    const inner = vi.fn(get);
    const outer = vi.fn(() => combo(inner));
    const result = await combo(outer);
    expect(result.status).toBe(status);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(await result.text()).not.toContain("private");
    expect(inner).toHaveBeenCalledOnce();
    expect(outer).toHaveBeenCalledOnce();
  });

  it.each([
    '\uFEFF{"choices":[{"message":{"content":"text"}}]}\n\n',
    ': keepalive\n\n{"type":"message","content":[{"type":"text","text":"ok"}]}\r\n',
    '  data: {"choices":[{"delta":{"reasoning":"visible"}}]}\r\n\r\n',
    'data: {"type":"response.reasoning_summary_part.done","part":{"type":"summary_text","text":"observed"}}\n\n',
    'data: {"choices":[{"delta":{"thinking":"thought"},"finish_reason":"stop"}]}\n\n',
    'data: {"choices":[],"totalUsage":{"totalTokens":4}}\n\n',
    'data: {"choices":[],"usageMetadata":{"promptTokenCount":"invalid"}}\n\n',
    'data: {"choices":[],"usage":{"cost":"0.03"}}\n\n',
    'data: {"choices":[],"data":{"response":{"error":{"usage":{"input_tokens":4}}}}}\n\n',
    'data: {"output_text":"answer"}\n\n',
    'event: error\n\n',
    'event: response.failed\n\n',
    'data: {"type":"content_block_start","content_block":{"type":"web_search_tool_result","content":[]}}\n\n',
  ])("keeps an entire stream before the sentinel: %s", async first => {
    const wire = first + "data: [DONE]\n\n";
    const dispatch = vi.fn(() => sse(wire));
    expect(await (await combo(dispatch)).text()).toBe(wire.replace(/^\uFEFF/, ""));
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it("releases a Messages opening event without waiting for the first thought or the peek deadline", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const wire = 'event: message_start\ndata: {"type":"message_start","message":{"content":[]}}\n\n';
    const source = new ReadableStream({ start(c) { c.enqueue(encoder.encode(wire)); }, cancel });
    let first;
    const pending = combo(() => sse(source)).then(result => { first = result; });
    await vi.advanceTimersByTimeAsync(0);
    expect(first?.status).toBe(200);
    await first.body.cancel();
    expect(cancel).toHaveBeenCalledOnce();
    await pending;
  });

  it("cancels a silent JSON candidate before committing headers and sends nothing to the backup", async () => {
    const started = Promise.withResolvers();
    const caller = new AbortController();
    const cancel = vi.fn();
    const source = new ReadableStream({ pull: () => started.resolve(), cancel }, { highWaterMark: 0 });
    const dispatch = vi.fn(() => new Response(source, { headers: { "content-type": "application/json" } }));
    const pending = combo(dispatch, { signal: caller.signal });
    await started.promise;
    caller.abort(new Error("caller left"));
    expect((await pending).status).toBe(499);
    expect(cancel).toHaveBeenCalledWith(caller.signal.reason);
    expect(source.locked).toBe(false);
    expect(dispatch).toHaveBeenCalledOnce();
  });
});

describe("terminal failures and cooldown attribution", () => {
  it.each([
    { data: { error: { usage: { cost: 0.5 } } } },
    { data: { response: { error: { code: "usage_acceptance_failed" } } } },
    { response: { output_text: "work already generated" } },
    { type: "message", content: [{ type: "redacted_thinking", data: "opaque" }] },
    { data: { response: { error: { retryable: false } } } },
    { data: [{ response: { usageMetadata: { totalTokenCount: 6 } } }] },
    { response: { error: { usageMetadata: { total_token_count: "bad" } } } },
    { usage: { cost: "0.005" } },
    { totalUsage: { totalTokens: -1 } },
    { event: { response: { usage: { token_counts_partial: true } } } },
  ])("keeps a nested paid, uncertain or vetoed HTTP failure: %j", async extra => {
    const payload = { error: { message: "Quota exceeded" }, ...extra };
    const dispatch = vi.fn(() => json(payload, 503, { "retry-after": "50" }));
    const result = await combo(dispatch);
    expect(result.status).toBe(503);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(result.headers.get("retry-after")).toBeNull();
    expect(await result.json()).toEqual(payload);
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it.each(["serial", "fusion"])("keeps credit waits out of mixed quota/capacity evidence (%s)", async mode => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const failures = [credit(2), quota(31), overload(60)];
    const options = { models: [...models, "fixture/c"] };
    const response = await (mode === "serial" ? combo : fusion)(() => failures.shift(), options);
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("31");
    expect((await response.json()).error.message).toContain("capacity and usage limits");
  });

  it("keeps a credit wait and its own reason together on pure quota then credit failures", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const result = await combo((_, id) => id === models[0] ? quota(3) : credit(50));
    expect(result.headers.get("retry-after")).toBe("50");
    expect((await result.json()).error.code).toBe("insufficient_credits");
  });

  it("does not replace a live quota deadline with a retired final seat", async () => {
    const result = await combo((_, id) => id === models[0] ? quota(30) : modelRetiredResponse());
    expect(result.status).toBe(429);
    expect(result.headers.get("retry-after")).toBe("30");
    expect((await result.json()).error.code).toBe("usage_limit_reached");
  });
});

describe("nested dispatch and adapter admission", () => {
  it("does not advance the eligible rotation twice when a deferred degraded branch also rotates", async () => {
    const text = ["fixture/x", "fixture/y"];
    const facts = new Map([...models.map(id => [id, { vision: true }]), ...text.map(id => [id, { vision: false }])]);
    const options = { comboName: "pool", comboStrategy: "round-robin", requiredCapabilities: new Set(["vision"]), modelCapabilities: facts };
    const attempted = [];
    const send = (_, id) => { attempted.push(id); return answer(id); };
    for (let i = 0; i < 2; i++) {
      await combo(send, options);
      await combo(send, { ...options, models: text });
    }
    expect(attempted).toEqual([models[0], text[0], models[1], text[1]]);
  });

  it("does not replay a degraded sibling if a cancelled panel publishes another branch late", async () => {
    const attempted = [];
    const delayed = [];
    const run = (_, id) => {
      attempted.push(id);
      if (id === "nested") delayed.push({ model: "earlier", run });
      if (id === "degraded" && attempted.length === 3) delayed.push({ model: "late", run });
      return id === "last" ? answer("accepted") : quota(30);
    };
    const response = await combo(run, { models: ["nested", "degraded", "last"], requiredCapabilities: new Set(["vision"]),
      modelCapabilities: new Map([["nested", { vision: true }], ["degraded", {}], ["last", {}]]), deferredAttempts: delayed });
    expect(response.status).toBe(200);
    expect(attempted).toEqual(["nested", "earlier", "degraded", "last"]);
  });

  it("applies declared provider aliases to the same counter, window and retry veto", () => {
    vi.useFakeTimers();
    const ctx = { settings: { providerAttemptBudget: { cx: { maxAttempts: 1, maxWindowMs: 40 }, codex: { retry: false } } } };
    const first = getAttemptBudget(ctx, "codex", "gpt-5.4-fast");
    first.admit();
    const sibling = getAttemptBudget(ctx, "cx", "gpt-5.4");
    expect(sibling.atLimit()).toBe(true);
    expect(sibling.canRetry(503)).toBe(false);
    expect(sibling.expired(40)).toBe(true);
    expect(getAttemptBudget(ctx, "cx", "other").atLimit()).toBe(false);
    vi.setSystemTime(Date.now() - 5000);
    vi.advanceTimersByTime(40);
    expect(() => checkAttemptWindow(sibling)).toThrow(AttemptWindowExpired);
  });

  it("uses pool order rather than attachment order and never opts a malformed pool into a default provider", () => {
    const settings = { capacityAdapter: { vision: { models, roundRobin: true }, audioInput: { models: ["fixture/mixed"] }, pdf: { enabled: true, models: {} } } };
    expect(getCapacityAdapterModels(settings, ["pdf"])).toEqual([]);
    expect(getActiveAdapterStrategy(new Set(["audioInput", "vision"]), settings)).toBe("round-robin");
    expect(getActiveAdapterStrategy(new Set(["vision", "audioInput"]), settings)).toBe("round-robin");
  });

  it("keeps adjacent ID-less Gemini calls in the same atomic group as their parallel responses", () => {
    const exchange = [
      { role: "model", parts: [{ function_call: { name: "first", args: {} } }] },
      { role: "model", parts: [{ function_call: { name: "second", args: {} } }] },
      { role: "user", parts: [{ function_response: { name: "second", response: {} } }, { function_response: { name: "first", response: {} } }] },
    ];
    const original = { contents: [{ role: "model", parts: [{ text: "x".repeat(4000) }] }, ...exchange] };
    expect(stripHistoryForContext(original, 300).contents).toEqual(exchange);
  });
});

describe("Fusion response ownership and request shape", () => {
  it.each(["panel", "judge"])("does not silently replay a %s that lost its accepted result", async stage => {
    const child = vi.fn((_, model, isPanel) => {
      if (stage === "panel") return model === models[0] ? new Response(null, { status: 200 }) : answer(model);
      return isPanel ? answer(model, { input_tokens: 2 }) : json(hollow);
    });
    const root = vi.fn(() => fusion(child));
    const result = await combo(root);
    expect(result.status).toBe(502);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(root).toHaveBeenCalledOnce();
    expect(child).toHaveBeenCalledTimes(stage === "panel" ? 2 : 3);
  });

  it("marks ambiguous panel timeout terminal across an enclosing ordered combo", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const parent = vi.fn(() => fusion((_, id) => id === models[0] ? new Response(new ReadableStream({ cancel })) : quota(90),
      { tuning: { panelHardTimeoutMs: 10, panelSettlementMs: 50 } }));
    const pending = combo(parent);
    await vi.advanceTimersByTimeAsync(12);
    const result = await pending;
    expect(result.status).toBe(503);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(result.headers.has("retry-after")).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
    expect(parent).toHaveBeenCalledOnce();
  });

  it("inspects an unflagged accounting failure sent by a cancelled nested seat within settlement", async () => {
    vi.useFakeTimers();
    const late = Promise.withResolvers();
    const inner = vi.fn(() => late.promise);
    const dispatch = vi.fn((_, id, _panel, signal) => id === "slow" ? combo(inner, { signal, panelSeat: true }) : answer(id));
    const pending = fusion(dispatch, { models: [...models, "slow"], tuning: { stragglerGraceMs: 10, panelSettlementMs: 50 } });
    await vi.advanceTimersByTimeAsync(11);
    late.resolve(json({ error: { code: "usage_acceptance_failed" } }, 503));
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect((await result.json()).error.code).toBe("usage_acceptance_failed");
    expect(inner).toHaveBeenCalledOnce();
    expect(dispatch).toHaveBeenCalledTimes(3);
  });

  it("cancels a late failure reader at the barrier instead of holding an otherwise complete panel open", async () => {
    vi.useFakeTimers();
    const late = Promise.withResolvers();
    const cancel = vi.fn();
    const source = new ReadableStream({ cancel });
    const dispatch = vi.fn((_, id) => id === "slow" ? late.promise : answer(id));
    const pending = fusion(dispatch, { models: [...models, "slow"], tuning: { stragglerGraceMs: 10, panelSettlementMs: 50 } });
    await vi.advanceTimersByTimeAsync(11);
    late.resolve(new Response(source, { status: 503 }));
    await vi.advanceTimersByTimeAsync(55);
    expect((await pending).status).toBe(200);
    expect(source.locked).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
    expect(dispatch).toHaveBeenCalledTimes(4);
  });

  it("does not cut short the Fusion settlement window while peeking inside an ordered seat", async () => {
    vi.useFakeTimers();
    const ack = Promise.withResolvers();
    const cancel = vi.fn(() => ack.promise);
    const stream = new ReadableStream({ cancel });
    const dispatch = vi.fn((_, id, _panel, signal) => id === "slow"
      ? combo(() => sse(stream), { signal, panelSeat: true }) : answer(id));
    const pending = fusion(dispatch, { models: [...models, "slow"], tuning: { stragglerGraceMs: 5, panelSettlementMs: 220 } });
    await vi.advanceTimersByTimeAsync(180);
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
    expect(dispatch).toHaveBeenCalledTimes(3);
    ack.reject(Object.assign(new Error("redacted"), { code: "usage_acceptance_failed" }));
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(result.status).toBe(503);
    expect((await result.json()).error.code).toBe("usage_acceptance_failed");
    expect(dispatch).toHaveBeenCalledTimes(3);
  });

  it("marks an empty judge terminal even when no enclosing combo inspects it", async () => {
    const result = await fusion((_, id, isPanel) => isPanel ? answer(id) : json(hollow));
    expect(result.status).toBe(502);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect((await result.json()).error.code).toBe("empty_response");
  });

  it("waits for a late body cancellation acknowledgment before judging", async () => {
    vi.useFakeTimers();
    const late = Promise.withResolvers();
    const cancel = vi.fn(() => Promise.reject(Object.assign(new Error("private"), { code: "usage_acceptance_failed" })));
    const dispatch = vi.fn((_, id) => id === "slow" ? late.promise : answer(id));
    const pending = fusion(dispatch, { models: [...models, "slow"], tuning: { stragglerGraceMs: 10, panelSettlementMs: 50 } });
    await vi.advanceTimersByTimeAsync(11);
    late.resolve(new Response(new ReadableStream({ cancel })));
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect((await result.json()).error.code).toBe("usage_acceptance_failed");
    expect(cancel).toHaveBeenCalledOnce();
    expect(dispatch).toHaveBeenCalledTimes(3);
  });

  it.each(["direct", "judge"])("owns the %s stream after headers until downstream cancellation", async stage => {
    const caller = new AbortController();
    const cancel = vi.fn();
    const result = await fusion((_, id, panel) => panel ? answer(id) : sse(new ReadableStream({ cancel })), {
      models: stage === "direct" ? [models[0]] : models, body: { ...body, stream: true }, signal: caller.signal,
    });
    const read = result.body.getReader().read().catch(e => e);
    caller.abort(new Error("caller disconnected"));
    expect(await read).toBe(caller.signal.reason);
    expect(cancel).toHaveBeenCalledWith(caller.signal.reason);
  });

  it.each([
    { messages: [{ role: "user", content: "Q" }, { role: "assistant", content: "prefill" }] },
    { messages: [{ role: "assistant", function_call: { name: "read", arguments: "{}" } }, { role: "function", name: "read", content: "result" }], functions: [{ name: "read" }], function_call: "auto" },
    { contents: [{ role: "model", parts: [{ text: "prefill" }] }] },
    { request: { contents: [{ role: "model", parts: [{ text: "prefill" }] }] } },
    { input: [{ type: "custom_tool_call", call_id: "a", name: "read", input: "" }, { type: "custom_tool_call_output", call_id: "a", output: "text" }] },
  ])("sends a user-terminated prose panel while retaining the original judge history (%j)", async request => {
    const original = structuredClone(request);
    const dispatch = vi.fn((_, id) => answer(id));
    await fusion(dispatch, { body: request });
    const turns = b => b.messages ?? b.contents ?? b.request?.contents ?? b.input;
    const expert = dispatch.mock.calls[0][0];
    expect(turns(expert).at(-1).role).toBe("user");
    expect(JSON.stringify(expert)).not.toMatch(/"(?:functions|function_call|custom_tool_call|custom_tool_call_output)"/);
    expect(turns(dispatch.mock.calls.at(-1)[0]).slice(0, -1)).toEqual(turns(original));
    expect(request).toEqual(original);
  });

  it("retains typed tool-result media for capable panel members and the capable judge", async () => {
    const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "synthetic" } };
    const input = { messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "read", content: [image] }] }] };
    const dispatch = vi.fn((_, id) => answer(id));
    await fusion(dispatch, { body: input, modelCapabilities: new Map(models.map(id => [id, { vision: true }])) });
    expect(dispatch.mock.calls[0][0].messages[0].content).toContainEqual(image);
    expect(dispatch.mock.calls.at(-1)[0].messages[0]).toEqual(input.messages[0]);
    expect(dispatch.mock.calls).toHaveLength(3);
  });

  it("uses native snake-case tool media to rank the nested primary, but strips it for a text-only judge", async () => {
    const audio = { inline_data: { data: "fixture", mime_type: "audio/wav" } };
    const record = { id: "ordinary", ...audio };
    const source = { request: { contents: [{ role: "user", parts: [{ function_response: { name: "clip", response: { result: [audio, record] } } }] }] } };
    const dispatch = vi.fn(() => answer("ok"));
    await combo(dispatch, { body: source, models: ["text", "pool"], modelCapabilities: new Map([["text", {}], ["pool", { audioInput: true }]]) });
    expect(dispatch.mock.calls[0][1]).toBe("pool");
    expect(stripMultimodalContent(source).request.contents[0].parts[0].function_response.response.result).toEqual([record]);
    expect(source.request.contents[0].parts[0].function_response.response.result).toEqual([audio, record]);
  });

  it("uses the first genuine assistant output, not opaque or quoted Responses text, as judge prose", async () => {
    const expert = { object: "response", output: [
      { type: "reasoning", content: [{ text: "hidden" }] },
      { type: "message", role: "user", content: [{ type: "output_text", text: "quoted" }] },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "usable" }, { type: "reasoning_text", text: "internal" }] },
    ] };
    const dispatch = vi.fn((_, id, isPanel) => isPanel ? json(expert) : answer(id));
    await fusion(dispatch);
    const prompt = dispatch.mock.calls.at(-1)[0].messages.at(-1).content;
    expect(prompt).toContain("usable");
    expect(prompt).not.toMatch(/hidden|quoted|internal\b/);
  });

  it("never feeds a partial Responses refusal or opaque reasoning to the judge", async () => {
    const refusal = { object: "response", status: "incomplete", incomplete_details: { reason: "content_filter" }, output: [
      { type: "message", content: [{ type: "output_text", text: "partial" }] },
    ] };
    const dispatch = vi.fn((_, id) => id === models[0] ? json(refusal) : answer(id));
    const result = await fusion(dispatch);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(await result.json()).toEqual(refusal);
    expect(dispatch).toHaveBeenCalledTimes(2);
  });
});
