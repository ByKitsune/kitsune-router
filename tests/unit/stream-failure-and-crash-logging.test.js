// P10-B / P10-C regression gate — mid-stream failover and unhandled-failure logging.
//
// P10-B: `markAccountUnavailable` was called ONLY on the pre-stream error path
// (src/sse/handlers/chat.js). Once an upstream returned 200 + SSE, a failure
// inside the stream body (Codex `response.failed`, quota exhausted
// mid-generation) was merely recorded. The account therefore stayed "healthy"
// and kept being selected: every request returned 200 with truncated content
// and no failover ever happened — an outage that status-based monitoring
// cannot see, because everything looks like 200.
//
// P10-C: `catch {}` in src/sse/handlers/chat.js and
// src/app/api/v1/responses/route.js swallowed every unexpected exception. The
// client still received a `serverRequestId`, but nothing in the server log
// contained that id, so the correlation it was meant to enable did not exist.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureExpectedDiagnostics } from "../helpers/expectedDiagnostics.js";
vi.mock("@/lib/usageDb.js", () => ({
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
  saveRequestDetail: vi.fn(async () => {}),
  appendRequestLog: vi.fn(async () => {}),
  trackPendingRequest: vi.fn(),
}));

import { buildOnStreamComplete } from "../../open-sse/handlers/chatCore/streamingHandler.js";
import { saveRequestDetail, enqueueRequestUsage } from "@/lib/usageDb.js";

let diagnostics;
beforeEach(() => { diagnostics = captureExpectedDiagnostics(); });
afterEach(() => diagnostics.verify());

function makeComplete(overrides = {}) {
  const onStreamFailed = vi.fn();
  const callbacks = buildOnStreamComplete({
    provider: "codex",
    model: "gpt-6-luna",
    connectionId: "conn-1",
    apiKey: "sk-test",
    requestStartTime: Date.now(),
    body: {},
    stream: true,
    finalBody: null,
    translatedBody: null,
    clientRawRequest: null,
    pxpipe: null,
    reqTag: "T",
    log: null,
    onStreamFailed,
    ...overrides,
  });
  return { ...callbacks, onStreamFailed };
}

describe("mid-stream failure marks the account unavailable (P10-B)", () => {
  it("invokes onStreamFailed when the stream body reports failure", async () => {
    const { onStreamComplete, onStreamFailed } = makeComplete();
    await onStreamComplete(
      { content: "partial", thinking: "" },
      { prompt_tokens: 10, completion_tokens: 5 },
      Date.now(),
      { failed: true, error: "quota exhausted mid-generation" },
    );

    expect(onStreamFailed).toHaveBeenCalledTimes(1);
    const arg = onStreamFailed.mock.calls[0][0];
    expect(arg.error).toBe("quota exhausted mid-generation");
    expect(arg.status).toBe(502);
  });

  it.each(["complete", "aborted"])("records the same native Claude prompt in the terminal detail and usage event on %s", async phase => {
    const { onStreamComplete, onStreamAborted } = makeComplete({ provider: "claude" });
    const usage = { prompt_tokens: 14, cache_read_input_tokens: 60, cache_creation_input_tokens: 26,
      completion_tokens: 12, reasoning_tokens: 7 };
    if (phase === "complete") await onStreamComplete({}, usage, Date.now(), { failed: true, status: 403, requestScoped: true });
    else await onStreamAborted({ usage }, "client_closed");
    const detail = saveRequestDetail.mock.lastCall[0];
    const recorded = enqueueRequestUsage.mock.lastCall[0];
    expect(recorded.tokens).toMatchObject({ prompt_tokens: 100, cached_tokens: 60, cache_creation_input_tokens: 26,
      completion_tokens: 12, reasoning_tokens: 7, total_tokens: 112 });
    expect(detail.tokens).toEqual(recorded.tokens);
    if (phase === "complete") expect(detail).toMatchObject({ status: "failed", httpStatus: 403 });
  });

  it("does not mark the account on a successful stream", async () => {
    const { onStreamComplete, onStreamFailed } = makeComplete();
    await onStreamComplete(
      { content: "all good", thinking: "" },
      { prompt_tokens: 10, completion_tokens: 5 },
      Date.now(),
      { failed: false },
    );

    expect(onStreamFailed).not.toHaveBeenCalled();
  });

  it("supplies a fallback error message when the upstream gives none", async () => {
    const { onStreamComplete, onStreamFailed } = makeComplete();
    await onStreamComplete({ content: "x" }, null, Date.now(), { failed: true });

    expect(onStreamFailed).toHaveBeenCalledTimes(1);
    expect(onStreamFailed.mock.calls[0][0].error).toBe("upstream stream failed");
  });

  it("still claims persistence once (no double accounting)", async () => {
    const { onStreamComplete, onStreamFailed } = makeComplete();
    const winner = onStreamComplete({ content: "x" }, null, Date.now(), { failed: true, error: "boom" });
    expect(onStreamComplete({ content: "x" }, null, Date.now(), { failed: true, error: "boom again" })).toBe(winner);

    expect(onStreamFailed).toHaveBeenCalledTimes(1);
    await winner;
    expect(onStreamFailed).toHaveBeenCalledTimes(1);
  });

  it("never throws out of the completion callback when the handler fails", async () => {
    diagnostics.expectError("[ChatCore] onStreamFailed failed:", "handler exploded");
    // Accounting must not break the response path.
    const onStreamFailed = vi.fn(() => { throw new Error("handler exploded"); });
    const { onStreamComplete } = makeComplete({ onStreamFailed });
    let acceptance;
    expect(() => { acceptance = onStreamComplete({ content: "x" }, null, Date.now(), { failed: true }); }).not.toThrow();
    await expect(acceptance).resolves.toBeUndefined();
  });

  it("handles a rejected asynchronous account health write without failing accounting", async () => {
    diagnostics.expectError("[ChatCore] onStreamFailed failed:", "handler rejected");
    const onStreamFailed = vi.fn(async () => { throw new Error("handler rejected"); });
    const { onStreamComplete } = makeComplete({ onStreamFailed });
    await expect(onStreamComplete({ content: "x" }, null, Date.now(), { failed: true })).resolves.toBeUndefined();
  });

  it("tolerates a missing onStreamFailed callback", async () => {
    const callbacks = buildOnStreamComplete({
      provider: "codex", model: "m", connectionId: "c", apiKey: "k",
      requestStartTime: Date.now(), body: {}, stream: true,
      finalBody: null, translatedBody: null, clientRawRequest: null,
      pxpipe: null, reqTag: "T", log: null,
    });
    let acceptance;
    expect(() => { acceptance = callbacks.onStreamComplete({ content: "x" }, null, Date.now(), { failed: true }); }).not.toThrow();
    await expect(acceptance).resolves.toBeUndefined();
  });
});

describe("a client disconnect is not an account fault (P10-B)", () => {
  it("keeps abort and completion mutually exclusive", async () => {
    // onStreamAborted claims persistence first, so a disconnect can never reach
    // the failed-stream branch and mark the account.
    const { onStreamComplete, onStreamAborted, onStreamFailed } = makeComplete();
    const winner = onStreamAborted({ content: "partial", usage: null, ttftAt: null }, "client_aborted");
    expect(onStreamComplete({ content: "partial" }, null, Date.now(), { failed: true, error: "should not count" })).toBe(winner);

    expect(onStreamFailed).not.toHaveBeenCalled();
    await winner;
    expect(onStreamFailed).not.toHaveBeenCalled();
  });

  it("does not let a later disconnect supersede an accepted failure", async () => {
    const callbacks = makeComplete();
    const failure = callbacks.onStreamComplete({}, null, Date.now(), { failed: true, error: "wire error" });
    expect(callbacks.onStreamAborted({}, "client_aborted")).toBe(failure);
    await failure;
    expect(callbacks.onStreamFailed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ error: "wire error" }));
  });
});
