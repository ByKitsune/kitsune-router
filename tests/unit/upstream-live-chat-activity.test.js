import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../translator/registerAll.js";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { trackPendingRequest } from "@/lib/usageDb.js";

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("../../open-sse/executors/index.js", () => ({ getExecutor: () => ({ noAuth: true, execute }) }));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("@/lib/usageDb.js", async () => ({
  trackPendingRequest: (await import("@/lib/db/repos/usageRepo.js")).trackPendingRequest,
  appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  enqueueRequestUsage: async entry => ({ accepted: true, eventId: entry.eventId }),
}));

const model = "gpt-4o";
const provider = "openai";
const account = "fixture";
const modelKey = `${model} (${provider})`;
const count = () => globalThis._pendingRequests.byAccount[account]?.[modelKey] || 0;
const encoder = new TextEncoder();
const done = 'data: {"id":"result","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
const delta = 'data: {"id":"result","choices":[{"index":0,"delta":{"content":"ok"}}]}\n\n';

function request(stream, clientSignal) {
  const body = { model, messages: [{ role: "user", content: "test" }], stream };
  return handleChatCore({
    body, modelInfo: { provider, model }, credentials: { apiKey: "fixture" },
    sourceFormatOverride: "openai", connectionId: account, clientSignal,
    clientRawRequest: { endpoint: "/v1/chat/completions", body, headers: {} },
  });
}

function heldResponse(type = "text/event-stream") {
  let controller;
  const stream = new ReadableStream({ start(value) { controller = value; } });
  execute.mockResolvedValueOnce({ response: new Response(stream, { headers: { "content-type": type } }) });
  return { write: data => controller.enqueue(encoder.encode(data)), end: () => controller.close() };
}

beforeEach(() => { execute.mockReset(); vi.useFakeTimers(); });
afterEach(() => {
  for (const timer of Object.values(globalThis._pendingTimers)) clearTimeout(timer);
  for (const key of Object.keys(globalThis._pendingTimers)) delete globalThis._pendingTimers[key];
  for (const key of ["byModel", "byAccount"]) globalThis._pendingRequests[key] = {};
  for (const key of Object.keys(globalThis._statsEmitTimers)) {
    clearTimeout(globalThis._statsEmitTimers[key]);
    globalThis._statsEmitTimers[key] = null;
  }
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("live chat activity (9router 0856cac)", () => {
  it("expires only the idle sibling and ignores late or repeated completion", async () => {
    const start = () => trackPendingRequest(model, provider, account, { owned: true });
    const stalled = start(), active = start();
    await vi.advanceTimersByTimeAsync(14 * 60_000);
    expect(count()).toBe(2);
    active.touch();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(count()).toBe(1);
    stalled.finish();
    expect(count()).toBe(1);
    expect(JSON.parse(JSON.stringify(globalThis._pendingRequests))).toEqual({
      byModel: { [modelKey]: 1 }, byAccount: { [account]: { [modelKey]: 1 } },
    });
    const next = start();
    active.finish();
    active.finish();
    expect(count()).toBe(1);
    next.finish();
    expect(count()).toBe(0);
    await vi.advanceTimersByTimeAsync(500);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retains a streaming sibling when another request aborts during dispatch", async () => {
    const active = heldResponse();
    const reader = (await request(true)).response.body.getReader();
    const caller = new AbortController();
    execute.mockImplementationOnce(({ signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    const cancellation = request(true, caller.signal);
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
    expect(count()).toBe(2);
    caller.abort();
    expect((await cancellation).status).toBe(499);
    expect(count()).toBe(1);
    active.write(delta + done);
    while (!(await reader.read()).done) { /* consume through the terminal event */ }
    expect(count()).toBe(0);
  });

  it.each(["application/json", "text/event-stream"])("keeps buffered %s pending while waiting for the body", async type => {
    const source = heldResponse(type);
    const result = request(false);
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(65_000);
    expect(count()).toBe(1);
    source.write(type === "text/event-stream" ? delta + done : JSON.stringify({
      id: "result", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
    }));
    source.end();
    expect((await result).success).toBe(true);
    expect(count()).toBe(0);
  });

  it("renews chat SSE during JSON buffering until the terminal event", async () => {
    const source = heldResponse();
    const result = request(false);
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
    for (let i = 0; i < 16; i++) {
      source.write(delta);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(count()).toBe(1);
    }
    source.write(done);
    expect((await result).success).toBe(true);
    expect(count()).toBe(0);
  });

  it("renews a live stream from incoming chunks and clears it before upstream EOF", async () => {
    const source = heldResponse();
    const reader = (await request(true)).response.body.getReader();
    for (let i = 0; i < 16; i++) {
      const next = reader.read();
      source.write(delta);
      expect((await next).done).toBe(false);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(count()).toBe(1);
    }
    source.write(done);
    while (!(await reader.read()).done) { /* consume through the terminal event */ }
    expect(count()).toBe(0);
  });
});
