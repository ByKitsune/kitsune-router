import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureExpectedDiagnostics } from "../helpers/expectedDiagnostics.js";
const db = vi.hoisted(() => ({ enqueueRequestUsage: vi.fn(), saveRequestUsage: vi.fn(), saveRequestDetail: vi.fn(async () => {}), appendRequestLog: vi.fn(async () => {}), trackPendingRequest: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => db);
import { buildOnStreamComplete, handleStreamingResponse } from "../../open-sse/handlers/chatCore/streamingHandler.js";
import { handleNonStreamingResponse } from "../../open-sse/handlers/chatCore/nonStreamingHandler.js";
import { handleForcedSSEToJson } from "../../open-sse/handlers/chatCore/sseToJsonHandler.js";
import { createStreamController } from "../../open-sse/utils/streamHandler.js";
import { SSE_COMPLETION_GRACE_MS } from "../../open-sse/utils/sse.js";
import { FORMATS as F } from "../../open-sse/translator/formats.js";
const usage = { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 };
const encoder = new TextEncoder();
const frame = value => `data: ${JSON.stringify(value)}\n\n`;
const ctx = () => ({ provider: "offline", model: "offline", connectionId: "fixture", body: { messages: [] }, stream: true, requestStartTime: Date.now(), usageEventId: "attempt-one", usageTimestamp: "2026-10-26T01:00:00.000Z", sourceFormat: F.OPENAI_RESPONSES, targetFormat: F.OPENAI_RESPONSES, trackDone: vi.fn(), appendLog: vi.fn(), reqLogger: { logProviderResponse: vi.fn(), logConvertedResponse: vi.fn() } });
let diagnostics;
beforeEach(() => { diagnostics = captureExpectedDiagnostics(); vi.clearAllMocks(); db.enqueueRequestUsage.mockImplementation(async entry => ({ accepted: true, eventId: entry.eventId })); });
afterEach(() => { vi.useRealTimers(); diagnostics.verify(); });

describe("chat producers await durable acceptance only", () => {
  it("shares one synchronous terminal claim and stable identity across duplicate completion/abort callbacks", async () => {
    let accept;
    db.enqueueRequestUsage.mockImplementation(() => new Promise(resolve => { accept = resolve; }));
    const callbacks = buildOnStreamComplete(ctx());
    const first = callbacks.onStreamComplete({ content: "answer" }, usage);
    const second = callbacks.onStreamAborted({ content: "answer", usage }, "late cancel");
    const third = callbacks.onStreamComplete({ content: "answer" }, usage);
    expect(first).toBe(second); expect(first).toBe(third);
    expect(db.enqueueRequestUsage).toHaveBeenCalledTimes(1);
    expect(db.enqueueRequestUsage.mock.calls[0][0]).toMatchObject({ eventId: "attempt-one", timestamp: "2026-10-26T01:00:00.000Z", tokens: { prompt_tokens: 7, completion_tokens: 3 } });
    expect(db.saveRequestUsage).not.toHaveBeenCalled();
    accept({ accepted: true }); await first;
    const other = buildOnStreamComplete({ ...ctx(), usageEventId: "attempt-two" });
    const next = other.onStreamComplete({ content: "answer" }, usage); accept({ accepted: true }); await next;
    expect(db.enqueueRequestUsage).toHaveBeenCalledTimes(2);
    expect(db.enqueueRequestUsage.mock.calls[1][0].eventId).toBe("attempt-two");
  });
  it.each([false, true])("surfaces rejected acceptance rather than resolving success (acceptedFalse=%s)", async acceptedFalse => {
    if (!acceptedFalse) diagnostics.expectError("[USAGE] Persistence failed:", "Error");
    db.enqueueRequestUsage.mockImplementation(async () => { if (acceptedFalse) return { accepted: false }; throw new Error("private database path"); });
    const callbacks = buildOnStreamComplete(ctx());
    await expect(callbacks.onStreamComplete({ content: "answer" }, usage)).rejects.toMatchObject({ code: "usage_acceptance_failed", message: "Usage accounting could not be accepted" });
    await expect(callbacks.onStreamAborted({ usage }, "retry terminal")).rejects.toMatchObject({ code: "usage_acceptance_failed" });
    expect(db.enqueueRequestUsage).toHaveBeenCalledTimes(1);
  });
  it("withholds native terminal success until acceptance, without waiting for projection", async () => {
    let accept;
    db.enqueueRequestUsage.mockImplementation(() => new Promise(resolve => { accept = resolve; }));
    const onRequestSuccess = vi.fn();
    const context = { ...ctx(), onRequestSuccess };
    const native = { type: "response.completed", response: { id: "resp_fixture", status: "completed", output: [], usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 } } };
    const result = await handleStreamingResponse({ ...context, ...buildOnStreamComplete(context), streamController: createStreamController(), providerResponse: new Response(frame(native), { headers: { "content-type": "text/event-stream" } }) });
    let delivered = false;
    const text = result.response.text().then(value => { delivered = true; return value; });
    await vi.waitFor(() => expect(accept).toBeTypeOf("function")); expect(delivered).toBe(false);
    expect(onRequestSuccess).not.toHaveBeenCalled();
    expect(db.saveRequestDetail.mock.calls.map(([detail]) => detail.status)).toEqual(["streaming"]);
    accept({ accepted: true }); expect(await text).toContain("response.completed"); expect(db.saveRequestUsage).not.toHaveBeenCalled();
    expect(onRequestSuccess).toHaveBeenCalledOnce();
    expect(db.saveRequestDetail.mock.calls.map(([detail]) => detail.status)).toEqual(["streaming", "success"]);
  });
  it.each([false, true])("gates Chat finish on trailing usage acceptance (reject=%s)", async rejectAcceptance => {
    if (rejectAcceptance) diagnostics.expectError("[USAGE] Persistence failed:", "Error");
    let accept; let reject;
    db.enqueueRequestUsage.mockImplementation(() => new Promise((resolve, failed) => { accept = resolve; reject = failed; }));
    const context = { ...ctx(), sourceFormat: F.OPENAI, targetFormat: F.OPENAI }; const onStreamFailed = vi.fn();
    const input = new ReadableStream({ start(controller) { controller.enqueue(encoder.encode(frame({ choices: [{ index: 0, delta: { content: "answer" }, finish_reason: "stop" }] }) + frame({ choices: [], usage }) + "data: [DONE]\n\n")); } });
    const result = await handleStreamingResponse({ ...context, ...buildOnStreamComplete({ ...context, onStreamFailed }), streamController: createStreamController(), providerResponse: new Response(input, { headers: { "content-type": "text/event-stream" } }) });
    const reader = result.response.body.getReader(); let text = new TextDecoder().decode((await reader.read()).value);
    expect(text).toContain("answer"); expect(text).not.toContain('"finish_reason":"stop"');
    let delivered = false; const terminal = (async () => { for (;;) { const next = await reader.read(); if (next.done) return text; text += new TextDecoder().decode(next.value); if (text.includes('"finish_reason":"stop"')) delivered = true; } })();
    const observed = rejectAcceptance ? expect(terminal).rejects.toMatchObject({ code: "usage_acceptance_failed" }) : null;
    await vi.waitFor(() => expect(accept).toBeTypeOf("function")); expect(delivered).toBe(false); expect(db.enqueueRequestUsage.mock.calls[0][0].tokens).toMatchObject({ prompt_tokens: 7, completion_tokens: 3 });
    if (rejectAcceptance) { reject(new Error("private storage detail")); await observed; expect(delivered).toBe(false); }
    else { accept({ accepted: true }); expect(await terminal).toContain('"finish_reason":"stop"'); }
    expect(onStreamFailed).not.toHaveBeenCalled(); expect(db.enqueueRequestUsage).toHaveBeenCalledTimes(1); expect(input.locked).toBe(false);
  });
  it("fails the native terminal stream when durable acceptance rejects without poisoning the account", async () => {
    diagnostics.expectError("[USAGE] Persistence failed:", "Error");
    db.enqueueRequestUsage.mockRejectedValue(new Error("private storage details"));
    const onRequestSuccess = vi.fn();
    const context = { ...ctx(), onRequestSuccess }; const onStreamFailed = vi.fn();
    const input = new Response(frame({ type: "response.completed", response: { id: "resp_failed_accept", status: "completed", output: [], usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 } } }), { headers: { "content-type": "text/event-stream" } });
    const result = await handleStreamingResponse({ ...context, ...buildOnStreamComplete({ ...context, onStreamFailed }), streamController: createStreamController(), providerResponse: input });
    await expect(result.response.text()).rejects.toMatchObject({ code: "usage_acceptance_failed", message: "Usage accounting could not be accepted" });
    expect(db.enqueueRequestUsage).toHaveBeenCalledTimes(1); expect(onStreamFailed).not.toHaveBeenCalled(); expect(input.body.locked).toBe(false);
    expect(onRequestSuccess).not.toHaveBeenCalled();
    expect(db.saveRequestDetail.mock.calls.map(([detail]) => detail.status)).toEqual(["streaming", "failed"]);
  });
  it("retains partial native Responses output at EOF without marking the stream successful", async () => {
    const onRequestSuccess = vi.fn(), onStreamFailed = vi.fn();
    const context = { ...ctx(), onRequestSuccess, onStreamFailed };
    const input = new Response(frame({ type: "response.output_text.delta", delta: "kept" }), { headers: { "content-type": "text/event-stream" } });
    const result = await handleStreamingResponse({ ...context, ...buildOnStreamComplete(context), streamController: createStreamController(), providerResponse: input });
    const wire = await result.response.text();
    expect(wire).toContain("kept");
    expect(wire).toContain("stream_disconnected");
    // Incomplete transport evidence is not a provider health decision.
    expect(onStreamFailed).not.toHaveBeenCalled();
    expect(onRequestSuccess).not.toHaveBeenCalled();
    expect(db.saveRequestDetail.mock.calls.map(([detail]) => detail.status)).toEqual(["streaming", "failed"]);
  });
  it("caller signal cancellation releases upstream before rejecting failed acceptance", async () => {
    diagnostics.expectError("[USAGE] Persistence failed:", "Error");
    const context = { ...ctx(), sourceFormat: F.OPENAI, targetFormat: F.OPENAI }; const cancel = vi.fn(); const streamController = createStreamController();
    const input = new ReadableStream({ start(controller) { controller.enqueue(encoder.encode(frame({ choices: [{ index: 0, delta: { content: "partial" } }], usage }))); }, cancel });
    const result = await handleStreamingResponse({ ...context, ...buildOnStreamComplete(context), streamController, providerResponse: new Response(input, { headers: { "content-type": "text/event-stream" } }) });
    const reader = result.response.body.getReader(); await reader.read(); db.enqueueRequestUsage.mockRejectedValue(new Error("private database failure"));
    const read = reader.read(); const observed = expect(read).rejects.toMatchObject({ code: "usage_acceptance_failed" }); streamController.handleDisconnect("caller signal"); await observed;
    expect(cancel).toHaveBeenCalledTimes(1); expect(input.locked).toBe(false); expect(db.enqueueRequestUsage).toHaveBeenCalledTimes(1);
  });
  it("captures only this attempt's buffered usage on cancellation without another upstream read", async () => {
    const context = { ...ctx(), sourceFormat: F.OPENAI_RESPONSES, targetFormat: F.OPENAI }; const cancel = vi.fn(); const pull = vi.fn();
    const raw = frame({ choices: [{ index: 0, delta: { content: "partial" } }] }).repeat(8)
      + frame({ choices: [], usage }) + "data: [DONE]\n\n"
      + frame({ choices: [], usage: { prompt_tokens: 70, completion_tokens: 30 } });
    const input = new ReadableStream({ start(controller) { controller.enqueue(encoder.encode(raw)); }, pull, cancel }, { highWaterMark: 0 });
    const result = await handleStreamingResponse({ ...context, ...buildOnStreamComplete(context), streamController: createStreamController(), providerResponse: new Response(input, { headers: { "content-type": "text/event-stream" } }) });
    const reader = result.response.body.getReader(); let text = "";
    while (!text.includes("partial")) text += new TextDecoder().decode((await reader.read()).value);
    await reader.cancel("caller left");
    expect(db.enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      eventId: "attempt-one", status: "aborted", tokens: expect.objectContaining(usage),
    }));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(pull).not.toHaveBeenCalled();
    expect(input.locked).toBe(false);
  });
  it("cancels a locked upstream before awaiting slow cancel accounting and surfaces rejection", async () => {
    diagnostics.expectError("[USAGE] Persistence failed:", "Error");
    let accept;
    const cancel = vi.fn();
    const context = { ...ctx(), sourceFormat: F.OPENAI, targetFormat: F.OPENAI };
    const input = new ReadableStream({ start(controller) { controller.enqueue(encoder.encode(frame({ choices: [{ index: 0, delta: { content: "partial" } }], usage }))); }, cancel });
    const result = await handleStreamingResponse({ ...context, ...buildOnStreamComplete(context), streamController: createStreamController(), providerResponse: new Response(input, { headers: { "content-type": "text/event-stream" } }) });
    const reader = result.response.body.getReader(); await reader.read();
    db.enqueueRequestUsage.mockImplementation(() => new Promise((_, reject) => { accept = reject; }));
    const cancelled = reader.cancel("caller left"); const observed = expect(cancelled).rejects.toMatchObject({ code: "usage_acceptance_failed" });
    await vi.waitFor(() => { expect(accept).toBeTypeOf("function"); expect(cancel).toHaveBeenCalledTimes(1); expect(input.locked).toBe(false); });
    accept(new Error("private billing details")); await observed;
    expect(db.enqueueRequestUsage).toHaveBeenCalledTimes(1);
  });
});

describe.each([["forced", handleForcedSSEToJson], ["nonstream", handleNonStreamingResponse]])(
  "%s Chat choice aggregation", (_mode, handle) => {
    const choice = (index, content) => frame({ choices: [{ index, delta: { content }, finish_reason: "stop" }] });
    const request = (input, options = {}) => handle({
      ...ctx(), sourceFormat: F.OPENAI, targetFormat: F.OPENAI, body: { n: 2, messages: [] },
      finalBody: { n: 2 }, stream: false,
      providerResponse: new Response(input, { headers: { "content-type": "text/event-stream" } }), ...options,
    });

    it("retains a not-yet-started choice past trailer grace and records the final counters once", async () => {
      vi.useFakeTimers();
      let upstream;
      const cancel = vi.fn();
      const input = new ReadableStream({ start(controller) { upstream = controller; }, cancel });
      const pending = request(input);
      upstream.enqueue(encoder.encode(choice(1, "second") + choice(1, "")));
      await vi.advanceTimersByTimeAsync(SSE_COMPLETION_GRACE_MS + 1);
      expect(cancel).not.toHaveBeenCalled();
      expect(db.enqueueRequestUsage).not.toHaveBeenCalled();
      upstream.enqueue(encoder.encode(choice(0, "first") + frame({ choices: [], usage }) + "data: [DONE]\n\n"));
      const result = await pending;
      expect(result.success).toBe(true);
      expect(await result.response.json()).toMatchObject({
        choices: [{ index: 0, message: { content: "first" } }, { index: 1, message: { content: "second" } }], usage,
      });
      expect(db.enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        eventId: "attempt-one", status: "ok", tokens: expect.objectContaining(usage),
      }));
      expect(cancel).toHaveBeenCalledOnce();
      expect(input.locked).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each(["", "data: [DONE]\n\n"])("rejects incomplete paid choices without replay at tail %j", async tail => {
      const onRequestSuccess = vi.fn();
      const wire = choice(0, "first") + choice(2, "unexpected") + frame({ choices: [], usage }) + tail;
      const result = await request(wire, { onRequestSuccess });
      expect(result.response.status).toBe(502);
      expect(result.response.headers.get("x-should-retry")).toBe("false");
      expect((await result.response.json()).error.code).toBe("upstream_incomplete_choices");
      expect(onRequestSuccess).not.toHaveBeenCalled();
      expect(db.enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        eventId: "attempt-one", status: "error", tokens: expect.objectContaining(usage),
      }));
    });

    it("does not demand choices removed before upstream dispatch", async () => {
      const result = await request(choice(0, "single") + "data: [DONE]\n\n", { finalBody: { stream: true } });
      expect(result.success).toBe(true);
      expect((await result.response.json()).choices).toMatchObject([{ index: 0, message: { content: "single" } }]);
    });
  },
);

describe("aborted JSON aggregation retains observed usage", () => {
  it.each([F.OPENAI, F.CLAUDE, F.OPENAI_RESPONSES].flatMap(targetFormat => ["forced", "nonstream"].map(mode => [targetFormat, mode])))("settles %s %s before propagating caller cancellation", async (targetFormat, mode) => {
    const controller = new AbortController(); const cancel = vi.fn(); let accept;
    db.enqueueRequestUsage.mockImplementation(() => new Promise(resolve => { accept = resolve; }));
    const nativeUsage = { input_tokens: 7, output_tokens: 3, total_tokens: 10 };
    const chunk = targetFormat === F.OPENAI ? { choices: [{ index: 0, delta: { content: "partial" } }], usage }
      : targetFormat === F.CLAUDE ? { type: "message_start", message: { usage: nativeUsage } }
        : { type: "response.created", response: { usage: nativeUsage } };
    const input = new ReadableStream({ start(upstream) { upstream.enqueue(encoder.encode(frame(chunk))); }, pull() { controller.abort(new Error("caller left")); }, cancel }, { highWaterMark: 0 });
    const context = { ...ctx(), stream: false, sourceFormat: F.OPENAI, targetFormat, signal: controller.signal, providerResponse: new Response(input, { headers: { "content-type": "text/event-stream" } }) };
    let settled = false; const request = (mode === "forced" ? handleForcedSSEToJson(context) : handleNonStreamingResponse(context)).finally(() => { settled = true; });
    const observed = expect(request).rejects.toThrow("caller left");
    await vi.waitFor(() => expect(accept).toBeTypeOf("function")); expect(input.locked).toBe(false); expect(cancel).toHaveBeenCalledTimes(1); expect(settled).toBe(false);
    expect(db.enqueueRequestUsage.mock.calls[0][0]).toMatchObject({ eventId: "attempt-one", timestamp: "2026-10-26T01:00:00.000Z", tokens: { prompt_tokens: 7, completion_tokens: 3 } });
    accept({ accepted: true }); await observed; expect(db.enqueueRequestUsage).toHaveBeenCalledTimes(1);
  });
  it.each(["forced", "nonstream"])("does not swallow failed acceptance after %s cancellation", async mode => {
    diagnostics.expectError("[USAGE] Persistence failed:", "Error");
    const controller = new AbortController(); const cancel = vi.fn(); db.enqueueRequestUsage.mockRejectedValue(new Error("private storage detail"));
    const input = new ReadableStream({ start(upstream) { upstream.enqueue(encoder.encode(frame({ choices: [{ index: 0, delta: { content: "partial" } }], usage }))); }, pull() { controller.abort(new Error("caller left")); }, cancel }, { highWaterMark: 0 });
    const context = { ...ctx(), stream: false, sourceFormat: F.OPENAI, targetFormat: F.OPENAI, signal: controller.signal, providerResponse: new Response(input, { headers: { "content-type": "text/event-stream" } }) };
    const result = await (mode === "forced" ? handleForcedSSEToJson(context) : handleNonStreamingResponse(context));
    expect(result.response.status).toBe(503); expect((await result.response.json()).error.code).toBe("usage_acceptance_failed"); expect(db.enqueueRequestUsage).toHaveBeenCalledTimes(1); expect(cancel).toHaveBeenCalledTimes(1); expect(input.locked).toBe(false);
  });
});

describe("unsupported-media JSON producer boundary", () => {
  const google = { candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16", data: "private-media-bytes" } }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3, totalTokenCount: 10 } };
  it.each(["json", "forced", "nonstream-sse"])("rejects %s before lossy conversion while accepting incurred usage", async mode => {
    const context = { ...ctx(), stream: false, sourceFormat: F.OPENAI, targetFormat: F.GEMINI };
    const response = mode === "json" ? Response.json(google) : new Response(frame(google), { headers: { "content-type": "text/event-stream" } });
    const result = mode === "forced" ? await handleForcedSSEToJson({ ...context, providerResponse: response }) : await handleNonStreamingResponse({ ...context, providerResponse: response });
    expect(result.success).toBe(false); expect(result.response.status).toBe(502);
    const body = await result.response.json(); expect(body.error.code).toBe("unsupported_response_media"); expect(JSON.stringify(body)).not.toContain("private-media-bytes");
    expect(db.enqueueRequestUsage).toHaveBeenCalledTimes(1); expect(db.enqueueRequestUsage.mock.calls[0][0]).toMatchObject({ eventId: "attempt-one", tokens: { prompt_tokens: 7, completion_tokens: 3 } });
  });
  it("keeps prior incurred native usage when an unsupported later event has no usage", async () => {
    const context = { ...ctx(), sourceFormat: F.OPENAI, targetFormat: F.CLAUDE, stream: false };
    const raw = frame({ type: "message_start", message: { usage: { input_tokens: 7, output_tokens: 2 } } }) + frame({ type: "content_block_start", index: 0, content_block: { type: "image", source: { type: "base64", data: "private-media-bytes", media_type: "image/png" } } });
    const result = await handleForcedSSEToJson({ ...context, providerResponse: new Response(raw, { headers: { "content-type": "text/event-stream" } }) });
    expect(result.response.status).toBe(502); expect((await result.response.json()).error.code).toBe("unsupported_response_media");
    expect(db.enqueueRequestUsage).toHaveBeenCalledTimes(1); expect(db.enqueueRequestUsage.mock.calls[0][0].tokens).toMatchObject({ prompt_tokens: 7, completion_tokens: 2 });
  });
  it("returns a public 503 rather than a nonstream success when acceptance fails", async () => {
    diagnostics.expectError("[USAGE] Persistence failed:", "Error");
    db.enqueueRequestUsage.mockRejectedValue(new Error("private database path"));
    const result = await handleNonStreamingResponse({ ...ctx(), stream: false, sourceFormat: F.OPENAI, targetFormat: F.OPENAI, providerResponse: Response.json({ choices: [{ message: { content: "answer" }, finish_reason: "stop" }], usage }) });
    expect(result.response.status).toBe(503); const text = await result.response.text(); expect(text).toContain("usage_acceptance_failed"); expect(text).not.toContain("private database path");
  });
});
