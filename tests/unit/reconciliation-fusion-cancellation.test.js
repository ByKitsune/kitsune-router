import { afterEach, describe, expect, it, vi } from "vitest";
import { handleFusionChat } from "../../open-sse/services/combo.js";

const log = { info() {}, warn() {} };
const base = {
  body: { model: "fusion", messages: [{ role: "user", content: "answer" }], stream: false },
  models: ["fixture/fast-a", "fixture/fast-b", "fixture/slow"],
  log, comboName: "synthetic-fusion", tuning: { minPanel: 2, stragglerGraceMs: 10, panelHardTimeoutMs: 80 },
};
const answer = text => Response.json({ choices: [{ message: { role: "assistant", content: text }, finish_reason: "stop" }] });
afterEach(() => vi.restoreAllMocks());

describe("fusion owns the cancellation of discarded panel attempts", () => {
  it("aborts a grace-window straggler without aborting the caller or judge", async () => {
    const caller = new AbortController();
    const attempts = [];
    let slowSignal;
    const response = await handleFusionChat({ ...base, signal: caller.signal,
      handleSingleModel(body, model, panel, signal) {
        attempts.push({ model, panel, signal });
        if (!panel) return Promise.resolve(answer("judged"));
        if (model !== "fixture/slow") return Promise.resolve(answer("panel response"));
        slowSignal = signal;
        return new Promise(resolve => signal?.addEventListener("abort", () => resolve(new Response(null, { status: 499 })), { once: true }));
      },
    });
    expect(slowSignal?.aborted).toBe(true);
    expect(caller.signal.aborted).toBe(false);
    expect(attempts.at(-1).panel).not.toBe(true);
    expect(attempts.at(-1).signal?.aborted).toBe(false);
    expect(await response.json()).toMatchObject({ choices: [{ message: { content: "judged" } }] });
  });

  it("stops all panel attempts promptly on ordinary-Error caller abort and never launches a judge", async () => {
    const caller = new AbortController();
    const signals = [];
    let judges = 0;
    let markLaunched;
    const started = new Promise(resolve => { markLaunched = resolve; });
    const pending = handleFusionChat({ ...base, signal: caller.signal,
        tuning: { minPanel: 2, panelHardTimeoutMs: 1000, stragglerGraceMs: 1000 },
        handleSingleModel(_body, _model, panel, signal) {
          if (!panel) { judges++; return answer("should not run"); }
          signals.push(signal);
          return new Promise(done => {
            signal?.addEventListener("abort", () => done(new Response(null, { status: 499 })), { once: true });
            if (signals.length === 3) markLaunched();
          });
        },
    });
    // Resolve a separate launch barrier, never wait for the operation being aborted.
    await started;
    caller.abort(new Error("synthetic caller cancellation"));
    const outcome = await Promise.race([pending, new Promise(resolve => setTimeout(() => resolve(null), 100))]);
    expect(outcome?.status).toBe(499);
    expect(signals.every(signal => signal?.aborted)).toBe(true);
    expect(judges).toBe(0);
  });

  it("includes streamed body consumption within the panel deadline", async () => {
    const signals = [];
    const result = handleFusionChat({ ...base, models: ["fixture/a", "fixture/b"],
      tuning: { minPanel: 2, panelHardTimeoutMs: 30, stragglerGraceMs: 10 },
      handleSingleModel(_body, _model, _panel, signal) {
        signals.push(signal);
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) { signal?.addEventListener("abort", () => controller.error(signal.reason), { once: true }); },
        }), { headers: { "Content-Type": "application/json" } }));
      },
    });
    const response = await Promise.race([result, new Promise(resolve => setTimeout(() => resolve(null), 150))]);
    expect(response?.status).toBe(503);
    expect(signals.every(signal => signal?.aborted)).toBe(true);
  });

  it("admits new seats as slots free up and numbers answers in panel order", async () => {
    vi.useFakeTimers();
    const models = Array.from({ length: 9 }, (_, i) => `fixture/${i}`);
    const gates = models.map(() => Promise.withResolvers());
    const launches = [];
    let prompt;
    try {
      const pending = handleFusionChat({ ...base, models, judgeModel: "fixture/judge",
        tuning: { minPanel: models.length, panelHardTimeoutMs: 1000 },
        async handleSingleModel(body, model, panel) {
          if (!panel) {
            prompt = body.messages.at(-1).content;
            return answer("judged");
          }
          launches.push(model);
          await gates[models.indexOf(model)].promise;
          return answer(`from ${model}`);
        },
      });
      expect(launches).toEqual(models.slice(0, 4));
      let completed = 0;
      for (const i of [3, 2, 1, 0, 7, 6, 5, 4, 8]) {
        gates[i].resolve();
        await vi.advanceTimersByTimeAsync(0);
        expect(launches).toEqual(models.slice(0, 4 + ++completed));
      }
      expect(await (await pending).json()).toMatchObject({ choices: [{ message: { content: "judged" } }] });
      expect(prompt).toContain(models.map((id, i) => `[Source ${i + 1}]\nfrom ${id}`).join("\n\n"));
    } finally {
      for (const gate of gates) gate.resolve();
      vi.useRealTimers();
    }
  });

  it("stops launching immediately when a seat synchronously aborts the caller", async () => {
    const caller = new AbortController();
    const dispatch = vi.fn(() => {
      caller.abort(new Error("left during dispatch"));
      return new Response(null, { status: 499 });
    });
    const response = await handleFusionChat({ ...base, signal: caller.signal, handleSingleModel: dispatch });
    expect(response.status).toBe(499);
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it("checks the absolute hard deadline before dispatch even when timers have not run", async () => {
    vi.useFakeTimers();
    try {
      const dispatch = vi.fn(() => {
        vi.setSystemTime(Date.now() + base.tuning.panelHardTimeoutMs);
        return answer("too late");
      });
      const response = await handleFusionChat({ ...base, handleSingleModel: dispatch });
      expect(response.status).toBe(503);
      expect(dispatch).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it("does not start even a single-model panel after an already-aborted caller", async () => {
    const caller = new AbortController(); caller.abort(new Error("cancelled"));
    const handleSingleModel = vi.fn();
    const result = await handleFusionChat({ ...base, models: ["fixture/a"], signal: caller.signal, handleSingleModel });
    expect(result).toMatchObject({ status: 499 });
    expect(handleSingleModel).not.toHaveBeenCalled();
  });
});
