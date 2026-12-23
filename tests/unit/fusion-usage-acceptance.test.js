import { describe, expect, it, vi } from "vitest";
import { handleFusionChat } from "../../open-sse/services/combo.js";
import { errorResponse } from "../../open-sse/utils/error.js";

const answer = () => Response.json({ choices: [{ message: { content: "panel answer" } }] });
const failure = () => errorResponse(503, "Usage accounting could not be accepted", { code: "usage_acceptance_failed" });
const options = {
  body: { messages: [{ role: "user", content: "fixture" }], stream: false },
  models: ["fixture/one", "fixture/two"],
  log: { info() {}, warn() {} },
  tuning: { minPanel: 2, stragglerGraceMs: 5, panelHardTimeoutMs: 100 },
};

describe("fusion terminal accounting acceptance", () => {
  it.each([false, true])("does not regenerate or judge after a failed ACK, other panel success=%s", async otherSucceeds => {
    const handleSingleModel = vi.fn(async (_body, model) => model === "fixture/one" ? failure() : otherSucceeds ? answer() : failure());
    const result = await handleFusionChat({ ...options, handleSingleModel });
    expect(result.status).toBe(503);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect((await result.json()).error.code).toBe("usage_acceptance_failed");
    expect(handleSingleModel).toHaveBeenCalledTimes(2);
    expect(handleSingleModel.mock.calls.every(([, , panel]) => panel === true)).toBe(true);
  });

  it("aborts a stalled sibling and retains the exact terminal response", async () => {
    let sibling;
    const terminal = failure();
    const handleSingleModel = vi.fn(async (_body, model, _panel, signal) => {
      if (model === "fixture/one") return terminal;
      sibling = signal;
      return new Promise(resolve => signal.addEventListener("abort", () => resolve(new Response(null, { status: 499 })), { once: true }));
    });
    const result = await handleFusionChat({ ...options, handleSingleModel });
    expect(result).toBe(terminal);
    expect(sibling.aborted).toBe(true);
    expect(handleSingleModel).toHaveBeenCalledTimes(2);
    await result.body.cancel();
  });

  it("releases a sibling response arriving after terminal cancellation without launching another request", async () => {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const cancel = vi.fn();
    const handleSingleModel = vi.fn(async (_body, model) => model === "fixture/one" ? failure() : pending);
    const result = await handleFusionChat({ ...options, handleSingleModel });
    expect(result.status).toBe(503);
    release(new Response(new ReadableStream({ cancel })));
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    expect(handleSingleModel).toHaveBeenCalledTimes(2);
    await result.body.cancel();
  });

  it.each(["grace", "caller", "deadline"])("awaits a cancelled panel's failed ACK before any judge or regeneration: %s", async reason => {
    const caller = new AbortController();
    let release;
    let aborted;
    const abortObserved = new Promise(resolve => { aborted = resolve; });
    const acceptance = new Promise(resolve => { release = resolve; });
    const terminal = failure();
    const handleSingleModel = vi.fn(async (_body, model, panel, signal) => {
      if (!panel) return answer();
      if (model !== "fixture/slow") return answer();
      await new Promise(resolve => signal.addEventListener("abort", () => { aborted(); resolve(); }, { once: true }));
      await acceptance;
      return terminal;
    });
    const pending = handleFusionChat({ ...options, signal: caller.signal,
      models: ["fixture/one", "fixture/two", "fixture/slow"], handleSingleModel,
      tuning: { minPanel: 2, stragglerGraceMs: reason === "grace" ? 5 : 1000, panelHardTimeoutMs: reason === "deadline" ? 15 : 1000 },
    });
    if (reason === "caller") caller.abort(new Error("fixture caller cancellation"));
    await abortObserved;
    await new Promise(resolve => setTimeout(resolve, 15));
    expect(handleSingleModel).toHaveBeenCalledTimes(3);
    release();
    const result = await pending;
    expect(result).toBe(terminal);
    expect(result.status).toBe(503);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect((await result.json()).error.code).toBe("usage_acceptance_failed");
    expect(handleSingleModel.mock.calls.every(([, , panel]) => panel === true)).toBe(true);
  });

  it("does not let an unresponsive sibling hide a terminal ACK during settlement", async () => {
    vi.useFakeTimers();
    const hung = Promise.withResolvers();
    try {
      const terminal = failure();
      const handleSingleModel = vi.fn(async (_body, model, panel, signal) => {
        if (panel && model === "fixture/hung") return hung.promise;
        if (panel && model === "fixture/late") {
          await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
          return terminal;
        }
        return answer();
      });
      const pending = handleFusionChat({ ...options, handleSingleModel,
        models: [...options.models, "fixture/late", "fixture/hung"],
        tuning: { ...options.tuning, panelSettlementMs: 25 },
      });
      await vi.advanceTimersByTimeAsync(100);
      expect(await pending).toBe(terminal);
      expect(handleSingleModel).toHaveBeenCalledTimes(4);
      await terminal.body.cancel();
    } finally {
      hung.resolve(new Response(null, { status: 499 }));
      vi.useRealTimers();
    }
  });

  it("stops admission and discards even a late terminal sibling after the first terminal response", async () => {
    const late = Promise.withResolvers();
    const cancelled = Promise.withResolvers();
    const terminal = failure();
    const handleSingleModel = vi.fn(async (_body, model, _panel, signal) => {
      if (model === "fixture/one") return terminal;
      if (model === "fixture/two") return late.promise;
      await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      return new Response(null, { status: 499 });
    });
    const result = await handleFusionChat({ ...options, models: [...options.models, "fixture/a", "fixture/b", "fixture/queued"], handleSingleModel });
    expect(result).toBe(terminal);
    expect(handleSingleModel.mock.calls.map(([, model]) => model)).toEqual([...options.models, "fixture/a", "fixture/b"]);
    late.resolve(new Response(new ReadableStream({ cancel: cancelled.resolve }), { status: 503, headers: { "x-should-retry": "false" } }));
    await cancelled.promise;
    await terminal.body.cancel();
  });

  it("bounds the accounting barrier so an unsettled straggler cannot stall the judge", async () => {
    const handleSingleModel = vi.fn(async (_body, model, panel) => {
      if (!panel) return answer("judged");
      if (model === "fixture/slow") return new Promise(() => {});
      return answer("panel answer");
    });
    const started = Date.now();
    const result = await handleFusionChat({ ...options, models: ["fixture/one", "fixture/two", "fixture/slow"], handleSingleModel,
      tuning: { minPanel: 2, stragglerGraceMs: 5, panelHardTimeoutMs: 1000, panelSettlementMs: 25 },
    });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(result.status).toBe(200);
    expect(handleSingleModel).toHaveBeenCalledTimes(4);
    expect(handleSingleModel.mock.calls.at(-1)[2]).toBeUndefined();
    await result.body.cancel();
  });

  it.each([false, undefined])("returns an equivalent lone answer intact without another generation (stream=%s)", async stream => {
    const wire = '{"id":"initial", "choices":[{"message":{"content":"answer"}}],"usage":{"total_tokens":42}}';
    const handleSingleModel = vi.fn(async (_body, model) => model === "fixture/one" ? new Response(null, { status: 503 })
      : new Response(wire, { headers: { "content-type": "application/json", "x-fixture": "winner" } }));
    const result = await handleFusionChat({ ...options, body: { ...options.body, stream }, handleSingleModel });
    expect(result.status).toBe(200);
    expect(await result.text()).toBe(wire);
    expect(result.headers.get("x-fixture")).toBe("winner");
    expect(handleSingleModel).toHaveBeenCalledTimes(2);
  });

  it.each([
    { stream: true },
    { tools: [{ type: "function", function: { name: "lookup" } }] },
    { messages: [{ role: "tool", content: "previous result" }] },
  ])("keeps a distinct final turn for the original caller contract %j", async extra => {
    const handleSingleModel = vi.fn(async (_body, model, panel) => panel && model === "fixture/one" ? new Response(null, { status: 503 }) : answer());
    const result = await handleFusionChat({ ...options, body: { ...options.body, ...extra }, handleSingleModel });
    expect(handleSingleModel.mock.calls.at(-1)[0]).toMatchObject(extra);
    expect(result.status).toBe(200);
    expect(handleSingleModel).toHaveBeenCalledTimes(3);
    expect(handleSingleModel.mock.calls.at(-1)[1]).toBe("fixture/two");
    expect(handleSingleModel.mock.calls.at(-1)[2]).toBeUndefined();
    await result.body.cancel();
  });
});
