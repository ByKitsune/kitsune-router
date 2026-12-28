import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FORMATS as F } from "open-sse/translator/formats.js";
import { requestLogContext } from "open-sse/utils/requestLogContext.js";
import { buildOnStreamComplete, handleStreamingResponse } from "open-sse/handlers/chatCore/streamingHandler.js";
import { handleNonStreamingResponse } from "open-sse/handlers/chatCore/nonStreamingHandler.js";
import { handleForcedSSEToJson } from "open-sse/handlers/chatCore/sseToJsonHandler.js";
import { createStreamController } from "open-sse/utils/streamHandler.js";
import { enqueueRequestUsage, saveRequestDetail } from "@/lib/usageDb.js";

vi.hoisted(() => {
  vi.stubEnv("KITSUNE_ROUTER_STREAM_DIAGNOSTICS", "1");
  vi.stubEnv("KITSUNE_ROUTER_STREAM_PREFLIGHT_MS", "0");
  vi.stubEnv("STREAM_FIRST_CHUNK_TIMEOUT_MS", "100");
});
vi.mock("@/lib/usageDb.js", () => ({
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
  saveRequestDetail: vi.fn(async () => {}), appendRequestLog: vi.fn(async () => {}), trackPendingRequest() {},
}));

const frame = value => `data: ${JSON.stringify(value)}\n\n`;
const encoder = new TextEncoder();
const usage = { input_tokens: 8, output_tokens: 2, total_tokens: 10 };
const chatUsage = { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 };
const delta = { type: "response.output_text.delta", item_id: "msg_private-id", output_index: 0, delta: "private-answer" };
const start = { type: "response.created", response: { id: "resp_private", status: "in_progress" } };
const log = { line: vi.fn(), info: vi.fn(), errorLine: vi.fn(), warn: vi.fn() };
const failed = vi.fn(), disconnect = vi.fn(), succeeded = vi.fn();
function context(body, targetFormat, sourceFormat = F.OPENAI_RESPONSES) {
  const streamController = createStreamController({ log, onDisconnect: disconnect });
  return {
    body: { model: "fixture", messages: [{ role: "user", content: "private-prompt" }] },
    providerResponse: new Response(body, { headers: { "content-type": "text/event-stream", "x-request-id": "private-id" } }),
    provider: targetFormat === F.OPENAI_RESPONSES ? "codex" : targetFormat, targetFormat, sourceFormat,
    model: "fixture", streamController, connectionId: "private-account", apiKey: "private-key", log, requestStartTime: Date.now(),
    stream: true, onStreamFailed: failed, onRequestSuccess: succeeded, appendLog() {},
    reqLogger: { logProviderResponse() {}, logConvertedResponse() {} },
  };
}
async function live(...args) {
  const ctx = context(...args);
  const { response } = await requestLogContext.run({ requestId: "gateway-termination", attempt: 3 }, async () =>
    handleStreamingResponse({ ...ctx, ...buildOnStreamComplete(ctx) }));
  return { ...ctx, response };
}
function receipt() {
  const lines = log.info.mock.calls.filter(([tag]) => tag === "STREAM");
  expect(lines).toHaveLength(1);
  expect(JSON.stringify([lines, log.errorLine.mock.calls])).not.toMatch(/private-|resp_private|127\.0\.0\.1|example\.invalid/);
  expect(lines[0][1].length).toBeLessThan(1024);
  return JSON.parse(lines[0][1]);
}
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.useRealTimers());

describe("bounded stream termination evidence", () => {
  it("distinguishes a clean EOF without a terminal from an accepted response without disclosing provider data", async () => {
    const raw = frame(start) + frame(delta) + frame({ type: "private-extension", data: "private-data" });
    const { response } = await live(raw, F.OPENAI_RESPONSES);
    const text = await response.text();
    expect(text).toContain("response.failed");
    expect(text).not.toContain("response.completed");
    expect(receipt()).toMatchObject({ requestId: "gateway-termination", attempt: 3, transport: "http-sse", upstreamStatus: 200,
      outcome: "failed", cause: "clean_eof", lastEvent: "other", bytes: encoder.encode(raw).length, events: 3,
      terminalReceived: false, terminalEnqueued: true, callerCancelled: false, failureStatus: 502,
      firstByteMs: expect.any(Number), sinceEventMs: expect.any(Number), sinceByteMs: expect.any(Number) });
    expect(failed).not.toHaveBeenCalled();
    expect(succeeded).not.toHaveBeenCalled();
    expect(saveRequestDetail.mock.lastCall[0]).toMatchObject({ status: "failed" });
  });

  it.each([["ECONNRESET", "connection_reset"], ["ERR_HTTP2_STREAM_ERROR", "http2_stream_error"],
    ["ERR_STREAM_PREMATURE_CLOSE", "unexpected_eof"], ["ETIMEDOUT", "read_timeout"], ["private-error", "read_error"]])(
    "keeps a %s read failure distinct from a client cancellation", async (code, expected) => {
      const raw = frame(start) + frame(delta);
      let sent = false;
      const source = new ReadableStream({ pull(controller) {
        if (!sent) { sent = true; controller.enqueue(encoder.encode(raw)); return; }
        controller.error(Object.assign(new Error("private-origin https://example.invalid/path"), { code }));
      } }, { highWaterMark: 0 });
      const { response } = await live(source, F.OPENAI_RESPONSES);
      const text = await response.text();
      expect(text).toContain("response.failed");
      expect(text).not.toMatch(/example\.invalid|private-origin/);
      expect(receipt()).toMatchObject({ cause: expected, outcome: "failed", events: 2, lastEvent: delta.type,
        terminalReceived: false, terminalEnqueued: true, callerCancelled: false });
      expect(failed).not.toHaveBeenCalled();
      expect(source.locked).toBe(false);
    });

  it("classifies first-byte timeout without fabricating first-byte or event times", async () => {
    vi.useFakeTimers();
    const stream = new ReadableStream({});
    const { response } = await live(stream, F.OPENAI_RESPONSES);
    const text = response.text();
    await vi.advanceTimersByTimeAsync(101);
    expect(await text).toContain("response.failed");
    expect(receipt()).toMatchObject({ cause: "stream_first_byte_timeout", firstByteMs: null, sinceByteMs: null, sinceEventMs: null,
      outcome: "failed", events: 0, lastEvent: null, terminalEnqueued: true });
    expect(stream.locked).toBe(false);
  });

  it("records confirmed upstream faults, not local truncation or a second terminal", async () => {
    const { response } = await live(frame(start) + frame({ type: "response.failed", response: { id: "resp_private", status: "failed",
      usage, error: { code: "rate_limit_exceeded", status: 429, message: "Rate limited" } } }), F.OPENAI_RESPONSES);
    await response.text();
    expect(receipt()).toMatchObject({ cause: "provider_error", outcome: "failed", terminalReceived: true,
      terminalEnqueued: true, lastEvent: "response.failed", failureStatus: 429 });
    expect(failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: 429 }));
    expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining(chatUsage) }));
  });

  it("separates cancellation before a terminal and ignores untrusted reason strings", async () => {
    const source = new ReadableStream({ start(controller) { controller.enqueue(encoder.encode(frame(start))); } });
    const { response } = await live(source, F.OPENAI_RESPONSES);
    const reader = response.body.getReader();
    await reader.read();
    await reader.cancel("private-cancel-reason");
    expect(receipt()).toMatchObject({ outcome: "cancelled", cause: "caller_cancelled", terminalReceived: false,
      terminalEnqueued: false, callerCancelled: true });
    expect(failed).not.toHaveBeenCalled();
    expect(succeeded).not.toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(source.locked).toBe(false);
  });
});

const google = frame({ candidates: [{ content: { role: "model", parts: [{ text: "Answer" }] }, finishReason: "STOP" }],
  usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 2, totalTokenCount: 10 } });
const anthropic = [{ type: "message_start", message: { id: "msg_test", role: "assistant", usage: { input_tokens: 8 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Answer" } },
  { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
  { type: "message_stop" }].map(frame).join("");

it.each([[F.GEMINI, google], [F.VERTEX, google], [F.ANTIGRAVITY, google], [F.CLAUDE, anthropic],
  [F.OPENAI_RESPONSES, frame(start) + frame({ type: "response.completed", response: { id: "resp_private", status: "completed", output: [], usage } })]])(
  "keeps a metered %s success when the Responses consumer closes at the terminal without waiting for EOF", async (target, raw) => {
    const source = new ReadableStream({ start(controller) { controller.enqueue(encoder.encode(raw)); } });
    const { response, streamController } = await live(source, target);
    const reader = response.body.getReader();
    let wire = "";
    while (!wire.includes("response.completed")) {
      const { done, value } = await reader.read();
      if (done) break;
      wire += new TextDecoder().decode(value);
    }
    expect(wire).toContain("response.completed");
    await reader.cancel("caller read completion");
    expect(streamController.signal.aborted).toBe(false);
    expect(disconnect).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    expect(succeeded).toHaveBeenCalledOnce();
    expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "ok", tokens: expect.objectContaining(chatUsage) }));
    expect(receipt()).toMatchObject({ outcome: "completed", terminalReceived: true, terminalEnqueued: true });
    expect(source.locked).toBe(false);
  });

it.each([F.GEMINI, F.VERTEX, F.OPENAI, F.OPENAI_RESPONSES])(
  "does not mark a healthy %s account or resubmit a locally detected truncated stream", async target => {
    const raw = target === F.OPENAI ? frame({ choices: [{ index: 0, delta: { content: "partial" } }] })
      : target === F.OPENAI_RESPONSES ? frame(start) + frame(delta) : frame({ candidates: [{ content: { parts: [{ text: "partial" }] } }] });
    const { response } = await live(raw, target);
    expect(await response.text()).toContain("response.failed");
    expect(failed).not.toHaveBeenCalled();
    expect(succeeded).not.toHaveBeenCalled();
    for (const handler of [handleNonStreamingResponse, handleForcedSSEToJson]) {
      const result = await handler({ ...context(raw, target), stream: false });
      expect(result.response.status).toBe(502);
      expect(result.response.headers.get("x-should-retry")).toBe("false");
      expect(succeeded).not.toHaveBeenCalled();
    }
  });
