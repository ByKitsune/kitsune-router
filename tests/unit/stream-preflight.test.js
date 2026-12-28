import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FORMATS as F } from "open-sse/translator/formats.js";
import { handleStreamingResponse, buildOnStreamComplete } from "open-sse/handlers/chatCore/streamingHandler.js";
import { handleNonStreamingResponse } from "open-sse/handlers/chatCore/nonStreamingHandler.js";
import { handleForcedSSEToJson } from "open-sse/handlers/chatCore/sseToJsonHandler.js";
import { createStreamController } from "open-sse/utils/streamHandler.js";
import { handleComboChat } from "open-sse/services/combo.js";
import { enqueueRequestUsage } from "@/lib/usageDb.js";

vi.hoisted(() => vi.stubEnv("KITSUNE_ROUTER_STREAM_PREFLIGHT_MS", "150"));
vi.mock("@/lib/usageDb.js", () => ({
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
  saveRequestDetail: vi.fn(async () => {}), appendRequestLog: async () => {}, trackPendingRequest() {},
}));

const encoder = new TextEncoder();
const usage = { prompt_tokens: 17, completion_tokens: 2, total_tokens: 19 };
const frame = value => `data:${JSON.stringify(value)}\r\n\r\n`;
const done = "data: [DONE]\r\n\r\n";
const role = frame({ choices: [{ delta: { role: "assistant", content: "" } }] });
const answer = frame({ choices: [{ index: 0, delta: { content: "hello" }, finish_reason: "stop" }], usage });
const stream = (raw, extra = {}) => new Response(raw, { headers: { "content-type": "text/event-stream; charset=UTF-8", ...extra } });
const logs = { debug() {}, info() {}, warn() {}, errorLine() {} };
const calls = vi.fn();
const success = vi.fn();
function context(providerResponse, target = F.OPENAI, source = F.OPENAI) {
  return { providerResponse, sourceFormat: source, targetFormat: target, provider: target === F.GEMINI ? "gemini" : "openai-compatible-fixture",
    body: { stream: true, messages: [] }, model: "fixture", stream: true, connectionId: "test-1", requestStartTime: Date.now(),
    onRequestSuccess: success, log: logs, appendLog() {}, reqLogger: { logProviderResponse() {}, logConvertedResponse() {} },
    onStreamFailed: calls, streamController: createStreamController({ log: logs }) };
}
function live(ctx) { return handleStreamingResponse({ ...ctx, ...buildOnStreamComplete(ctx) }); }
beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { vi.useRealTimers(); });

describe("bounded early SSE failures and empty upstream shells", () => {
  it.each([done, role + done, role + frame({ choices: [], usage: { prompt_tokens: 0, completion_tokens: 0 } }) + done])(
    "returns one pre-header empty-stream failure without a success callback (%#)", async raw => {
      const result = await live(context(stream(raw)));
      expect(result.status).toBe(502);
      expect(result.skipAccountRetry).toBe(true);
      expect((await result.response.json()).error.code).toBe("empty_stream");
      expect(result.response.headers.get("x-should-retry")).toBeNull();
      expect(calls).not.toHaveBeenCalled();
      expect(success).not.toHaveBeenCalled();
      expect(enqueueRequestUsage).not.toHaveBeenCalled();
    });

  it("lets a genuinely empty seat yield to one real completion but never repeats an accepted answer", async () => {
    const attempts = [];
    const response = await handleComboChat({ body: { stream: true, messages: [] }, models: ["one/empty", "two/ok", "three/unused"],
      comboName: "early-empty", autoSwitch: false, log: logs,
      handleSingleModel: async (_body, id) => {
        attempts.push(id);
        return (await live(context(stream((attempts.length === 1 ? role : answer) + done)))).response;
      } });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("hello");
    expect(attempts).toEqual(["one/empty", "two/ok"]);
    expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tokens: expect.objectContaining(usage), status: "ok" }));
  });

  it.each([F.OPENAI, F.GEMINI])("promotes a fragmented %s rejection before the HTTP status, not after [DONE]", async format => {
    const raw = ": alive\n\n" + frame({ error: { code: 503, status: "UNAVAILABLE", message: "Service temporarily unavailable", debug: "private-body" } }) + done;
    const source = new ReadableStream({ start(controller) {
      for (const byte of encoder.encode(raw)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    } });
    const result = await live(context(stream(source), format));
    expect(result.response.status).toBe(503);
    expect(await result.response.text()).not.toMatch(/private-body|\[DONE\]/);
    expect(source.locked).toBe(false);
    expect(enqueueRequestUsage).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
  });

  it.each([
    [role + frame({ choices: [], usage }) + done, 502],
    [frame({ error: { status: 429, message: "Try later" } }) + frame({ choices: [], usage }) + done, 429],
    [frame({ error: { code: "invalid_prompt", message: "Refused." }, usage }) + done, 400],
  ])("retains failed preflight usage and vetoes replay (%#)", async (wire, status) => {
    const result = await live(context(stream(wire)));
    expect(result.response.status).toBe(status);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(success).not.toHaveBeenCalled();
    expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining(usage) }));
  });

  it.each([stream(""), stream(": heartbeat\r\n\r\n"), stream(role), stream("<html>private diagnostic</html>"),
    stream(done, { "x-should-retry": "false" }), stream(frame({ choices: [], usage: { prompt_tokens: -1 } }) + done),
    stream(frame({ choices: [], usage: [] }) + done), stream(frame({ error: { status: 502, message: "Disconnected" } }) + done),
    stream(frame({ id: "chatcmpl-accepted", choices: [{ delta: { role: "assistant" } }] }) + done)])(
    "does not turn unconfirmed work or a retry veto into permission to replay (%#)", async response => {
      const result = await live(context(response));
      expect(result.status).toBe(502);
      expect(result.response.headers.get("x-should-retry")).toBe("false");
      expect(await result.response.text()).not.toContain("private diagnostic");
    });

  it("hands off a pending read once, preserving the first real answer and usage on the far side of the deadline", async () => {
    vi.useFakeTimers();
    const firstRead = Promise.withResolvers();
    let feeder;
    const source = new ReadableStream({ start(ctrl) { feeder = ctrl; ctrl.enqueue(encoder.encode(role)); },
      pull() { firstRead.resolve(); } }, { highWaterMark: 0 });
    const result = live(context(stream(source)));
    await firstRead.promise;
    await vi.advanceTimersByTimeAsync(151);
    const response = (await result).response;
    const text = response.text();
    feeder.enqueue(encoder.encode(answer + done));
    feeder.close();
    const wire = await text;
    expect(wire.match(/hello/g)).toHaveLength(1);
    expect(wire.match(/data: \[DONE\]/g)).toHaveLength(1);
    expect(enqueueRequestUsage).toHaveBeenCalledOnce();
    expect(source.locked).toBe(false);
  });

  it("does not hold generated text, tool calls or explicitly completed no-ops for a later failure", async () => {
    for (const delta of [{ content: "partial" }, { tool_calls: [{ index: 0, id: "c1", function: { name: "lookup", arguments: "{}" } }] }]) {
      const raw = frame({ choices: [{ delta }] }) + frame({ error: { code: 503, message: "Service unavailable" }, usage });
      const response = (await live(context(stream(raw)))).response;
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("Service unavailable");
    }
    const noOp = await live(context(stream(frame({ choices: [{ delta: {}, finish_reason: "stop" }] }) + done)));
    expect(noOp.response.status).toBe(200);
    expect(await noOp.response.text()).toContain('"finish_reason":"stop"');
  });

  it("separates a client cancellation from an empty response and settles already measured work", async () => {
    const waiting = Promise.withResolvers(), ack = Promise.withResolvers();
    const cancel = vi.fn(() => ack.promise);
    const body = new ReadableStream({ start(controller) { controller.enqueue(encoder.encode(frame({ choices: [], usage }))); },
      pull() { waiting.resolve(); }, cancel }, { highWaterMark: 0 });
    const ctx = context(stream(body));
    const result = live(ctx);
    try {
      await waiting.promise;
      ctx.streamController.handleDisconnect("caller left");
      expect((await result).status).toBe(499);
      expect(cancel).toHaveBeenCalledOnce();
      expect(body.locked).toBe(false);
      expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "aborted", tokens: expect.objectContaining(usage) }));
      expect(calls).not.toHaveBeenCalled();
    } finally { ack.resolve(); }
  });
});

describe("terminal evidence in HTTP 200 documents", () => {
  it.each([65536, 160 * 1024])("preserves the receipt at the end of a %i-byte JSON document without forwarding private text", async bytes => {
    const render = content => JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage });
    const payload = render("p".repeat(bytes - render("").length));
    const response = new Response(payload, { headers: { "content-type": "application/json", "content-length": String(bytes) } });
    const result = await live(context(response));
    expect(result.status).toBe(502);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(await result.response.text()).not.toContain("pppppppppp");
    expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining(usage) }));
    expect(response.body.locked).toBe(false);
  });

  it("does not mark credentials from a truncated problem document or accept its provisional receipt", async () => {
    const response = new Response(JSON.stringify({ error: { code: "account_on_hold" }, usage }), {
      headers: { "content-type": "application/problem+json", "content-length": "1234" },
    });
    const result = await live(context(response));
    expect(result.status).toBe(502);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(calls).not.toHaveBeenCalled();
    expect(enqueueRequestUsage).not.toHaveBeenCalled();
  });

  it("accounts for JSON returned for a streaming request and does not resubmit the unexpected paid answer", async () => {
    const result = await live(context(Response.json({ choices: [{ message: { content: "private-answer" }, finish_reason: "stop" }], usage })));
    expect(result.status).toBe(502);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(await result.response.text()).not.toContain("private-answer");
    expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining(usage) }));
  });

  it.each(["json", "sse", "forced"])("does not treat an errored sibling as a successful completion over %s", async mode => {
    const field = mode === "json" ? "message" : "delta";
    const payload = { choices: [
      { index: 0, [field]: { content: "private earlier choice" }, finish_reason: "stop" },
      { index: 1, error: { code: "invalid_prompt", message: "Refused.", input: "private input" }, finish_reason: "error" },
    ], usage };
    const ctx = context(mode === "json" ? Response.json(payload) : stream(frame(payload) + done));
    const result = await (mode === "forced" ? handleForcedSSEToJson : handleNonStreamingResponse)({ ...ctx, stream: false });
    expect(result.response.status).toBe(400);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(await result.response.text()).not.toContain("private");
    expect(success).not.toHaveBeenCalled();
    expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining(usage) }));
  });

  it.each(["delta", "message"])("never elevates an error in a single %s to a credential suspension", async field => {
    const payload = { choices: [{ index: 0, [field]: { error: { code: "account_suspended", status: 403 } } }], usage };
    const ctx = context(field === "delta" ? stream(frame(payload) + done) : Response.json(payload));
    const result = await (field === "delta" ? live(ctx) : handleNonStreamingResponse({ ...ctx, stream: false }));
    expect(result.response.status).toBe(403);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(result.diagnostics?.providerAccessFailure).toBeUndefined();
    expect(calls).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    expect(enqueueRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining(usage) }));
  });

  it.each([{}, { text: "" }, { choices: [], usage }, { object: "chat.completion", choices: null }])(
    "does not issue a successful Chat receipt for %j", async body => {
      const result = await handleNonStreamingResponse({ ...context(Response.json(body)), stream: false });
      expect(result.status).toBe(502);
      expect((await result.response.json()).error.code).toBe("empty_response");
      expect(success).not.toHaveBeenCalled();
      expect(enqueueRequestUsage).toHaveBeenCalledTimes(body.usage ? 1 : 0);
    });
});
