import { afterEach, describe, expect, it, vi } from "vitest";
import { detectRequiredCapabilities, handleComboChat, handleFusionChat, stripMultimodalContent } from "../../open-sse/services/combo.js";
import { augmentModelsWithCapacityAdapter, getCapacityAdapterModels, stripHistoryForContext } from "../../open-sse/services/capacityAdapter.js";
import { errorResponse } from "../../open-sse/utils/error.js";

const log = { info() {}, warn() {} };
const models = ["fixture/a", "fixture/b", "fixture/c"];
const base = { models, log, body: { messages: [{ role: "user", content: "Discuss this" }], stream: false } };
const answer = (text = "panel answer", usage) => Response.json({ choices: [{ message: { content: text } }], usage });
const panel = (handleSingleModel, options) => handleFusionChat({ ...base, ...options, handleSingleModel });
afterEach(() => vi.useRealTimers());

describe("Fusion panel ownership", () => {
  it.each(["deadline", "quorum", "caller"])('cancels and releases independent body readers at the %s boundary', async boundary => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const cancel = vi.fn();
    const stream = new ReadableStream({ cancel });
    const dispatch = vi.fn((_body, id, isPanel) => id === models[2]
      ? new Response(stream, { headers: { "content-type": "application/json" } })
      : answer(isPanel ? id : "judged"));
    const pending = panel(dispatch, { signal: caller.signal, tuning: {
      panelHardTimeoutMs: "75", minPanel: 2, stragglerGraceMs: boundary === "quorum" ? "10" : 1000,
    } });
    await vi.advanceTimersByTimeAsync(0);
    expect(stream.locked).toBe(true);
    if (boundary === "caller") caller.abort(new Error("client disconnected"));
    await vi.advanceTimersByTimeAsync(boundary === "deadline" ? 75 : 10);
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
    const response = await pending;
    expect(response.status).toBe(boundary === "caller" ? 499 : 200);
    expect(dispatch).toHaveBeenCalledTimes(boundary === "caller" ? 3 : 4);
  });

  it("does not let a cancelled body hide a delayed failed usage acknowledgment", async () => {
    vi.useFakeTimers();
    const ack = Promise.withResolvers();
    const dispatch = vi.fn((_body, id) => id === models[2] ? new Response(new ReadableStream({ cancel: () => ack.promise })) : answer());
    const pending = panel(dispatch, { tuning: { stragglerGraceMs: 5, panelSettlementMs: 50 } });
    await vi.advanceTimersByTimeAsync(10);
    expect(dispatch).toHaveBeenCalledTimes(3);
    ack.reject(Object.assign(new Error("internal accounting info"), { code: "usage_acceptance_failed" }));
    await vi.advanceTimersByTimeAsync(0);
    const result = await pending;
    expect(result.status).toBe(503);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect((await result.json()).error.code).toBe("usage_acceptance_failed");
    expect(dispatch).toHaveBeenCalledTimes(3);
  });

  it("caps a supplied worker count and stops queued seats at zero quorum grace", async () => {
    vi.useFakeTimers();
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    const attempts = [];
    const pending = panel(async (_body, id, isPanel, signal) => {
      if (!isPanel) return answer("judgment");
      attempts.push(id);
      if (id === "seat0") { await first.promise; return answer(id); }
      if (id === "seat1") { await second.promise; return answer(id); }
      await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      return new Response(null, { status: 499 });
    }, { models: Array.from({ length: 12 }, (_, n) => `seat${n}`), panelSlots: 999,
      tuning: { minPanel: 2, stragglerGraceMs: 0, panelHardTimeoutMs: 100 } });
    expect(attempts).toEqual(["seat0", "seat1", "seat2", "seat3"]);
    first.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toEqual(["seat0", "seat1", "seat2", "seat3", "seat4"]);
    second.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect((await pending).status).toBe(200);
    expect(attempts).not.toContain("seat5");
  });

  it.each(["direct", "survivor", "judge"])("owns cancellation of a stalled %s turn and releases a late body", async stage => {
    const late = Promise.withResolvers();
    const started = Promise.withResolvers();
    const cancelled = Promise.withResolvers();
    const caller = new AbortController();
    const pending = panel((_body, id, isPanel) => {
      if (isPanel) return stage === "survivor" && id !== models[1] ? new Response(null, { status: 500 }) : answer();
      started.resolve();
      return late.promise;
    }, { models: stage === "direct" ? [models[0]] : models, body: { ...base.body, stream: true }, signal: caller.signal });
    await started.promise;
    caller.abort(new Error("caller gone"));
    expect((await pending).status).toBe(499);
    late.resolve(new Response(new ReadableStream({ cancel: cancelled.resolve })));
    expect(await cancelled.promise).toBe(caller.signal.reason);
  });

  it("does not let a late flagged success replace caller cancellation", async () => {
    const late = Promise.withResolvers();
    const caller = new AbortController();
    const cancel = vi.fn();
    const pending = panel((_body, id) => id === models[0] ? late.promise : answer(), { signal: caller.signal });
    caller.abort(new Error("client left"));
    late.resolve(new Response(new ReadableStream({ cancel }), { headers: { "x-should-retry": "false" } }));
    expect((await pending).status).toBe(499);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each([
    [503, { error: { code: "usage_accounting_uncertain", message: "Uncertain" } }],
    [503, { error: { message: "Temporary failure" }, usage: { cost: 0.01 } }],
    [200, { error: { message: "Stream interrupted" }, choices: [{ message: { content: "partial" } }] }],
    [200, { choices: [{ message: { content: "" }, finish_reason: "content_filter" }] }],
    [200, { output: [{ type: "message", content: [{ type: "refusal", refusal: "Cannot comply." }] }] }],
    [200, { output: [{ type: "reasoning", content: [{ text: "opaque" }] }], usage: { cost: 0.1 } }],
  ])("stops before a judge or a fallback on a terminal panel response (%i, %j)", async (status, failure) => {
    const dispatch = vi.fn((_body, id) => id === models[0] ? Response.json(failure, { status }) : answer());
    const result = await panel(dispatch);
    expect(result.status).toBe(status);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(await result.json()).toEqual(failure);
    expect(dispatch).toHaveBeenCalledTimes(3);
  });

  it.each(["truncated", "disconnect"])("never retries a panel that lost an accepted response (%s)", async type => {
    const stream = new ReadableStream({ start(controller) {
      if (type === "disconnect") controller.error(new Error("connection closed"));
      else { controller.enqueue(new TextEncoder().encode('{"usage":{"cost":0.5}')); controller.close(); }
    } });
    const inner = vi.fn((_body, id) => id === models[0] ? new Response(stream) : answer());
    const outer = vi.fn((_body, id) => id === "panel" ? panel(inner) : answer("retry"));
    const response = await handleComboChat({ ...base, models: ["panel", "backup"], handleSingleModel: outer });
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(outer).toHaveBeenCalledOnce();
    expect(inner).toHaveBeenCalledTimes(3);
  });

  it("does not report panel-wide quota exhaustion when another member timed out", async () => {
    vi.useFakeTimers();
    const pending = panel((_body, id) => id === models[0] ? new Response(new ReadableStream())
      : errorResponse(429, "Too many requests", {}, 30), { tuning: { panelHardTimeoutMs: 10 } });
    await vi.advanceTimersByTimeAsync(10);
    const result = await pending;
    expect(result.status).toBe(503);
    expect((await result.json()).error.code).toBe("service_unavailable");
  });

  it("does not repeat a paid panel through an outer combo after its judge fails", async () => {
    const inner = vi.fn((_body, id, isPanel) => isPanel ? answer(id, { cost: 0.04 }) : errorResponse(503, "Judge failed", {}, 10));
    const dispatch = vi.fn((_body, id) => id === "panel" ? panel(inner) : answer("replayed"));
    const result = await handleComboChat({ ...base, models: ["panel", "backup"], handleSingleModel: dispatch });
    expect(result.status).toBe(503);
    expect(result.headers.get("x-should-retry")).toBe("false");
    expect(result.headers.has("retry-after")).toBe(false);
    expect(dispatch).toHaveBeenCalledOnce();
    expect(inner).toHaveBeenCalledTimes(4);
  });

  it.each([true, false])("keeps quota and capacity timing when no panel answer succeeds (mixed=%s)", async mixed => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const result = await panel((_body, id) => {
      if (id === models[0] && mixed) return errorResponse(503, "Server overloaded", {}, 90);
      if (id === models[2]) return errorResponse(403, "The requested model is not available right now.");
      return errorResponse(429, "Too many requests", {}, 45);
    });
    expect(result.status).toBe(mixed ? 503 : 429);
    expect(result.headers.get("retry-after")).toBe("45");
    const { error } = await result.json();
    expect(error.message).toContain(mixed ? "capacity and usage limits" : "Too many requests");
  });

  it("does not ask an unavailable default judge to repeat its failed seat", async () => {
    const dispatch = vi.fn((_body, id, isPanel) => id === models[0] ? errorResponse(429, "Rate limit exceeded", {}, 200) : answer(isPanel ? id : "judged"));
    const result = await panel(dispatch);
    expect((await result.json()).choices[0].message.content).toBe("judged");
    expect(dispatch.mock.calls.at(-1)[1]).toBe(models[1]);
  });

  it("synthesizes a Responses string input without losing the original request or changing format", async () => {
    const body = { input: "original", instructions: "keep the instructions" };
    const dispatch = vi.fn(() => answer());
    await panel(dispatch, { body });
    const judged = dispatch.mock.calls.at(-1)[0];
    expect(judged.messages).toBeUndefined();
    expect(judged.input[0]).toEqual({ role: "user", content: "original" });
    expect(judged.input[1].content).toContain("[Source 3]");
    expect(body.input).toBe("original");
  });

  it("keeps wrapped Gemini contents, native tools and private thought boundaries on the judge", async () => {
    const body = { request: { contents: [{ role: "user", parts: [{ text: "original" }] }], tools: [{ googleSearch: {} }], toolConfig: { mode: "AUTO" } } };
    const original = structuredClone(body);
    const dispatch = vi.fn((_request, id, isPanel) => isPanel ? Response.json({ response: { candidates: [{ content: {
      parts: [{ thought: true, text: "private thought" }, { text: `visible ${id}` }],
    } }] } }) : answer());
    await panel(dispatch, { body });
    expect(dispatch.mock.calls[0][0].request).not.toHaveProperty("tools");
    expect(dispatch.mock.calls[0][0].request).not.toHaveProperty("toolConfig");
    const judged = dispatch.mock.calls.at(-1)[0];
    expect(judged.request.tools).toEqual(original.request.tools);
    expect(judged.request.contents[0]).toEqual(original.request.contents[0]);
    expect(judged.request.contents[1].parts[0].text).toContain("visible fixture/b");
    expect(JSON.stringify(judged)).not.toContain("private thought");
    expect(judged.messages).toBeUndefined();
    expect(body).toEqual(original);
  });
});

describe("capacity routing across imported profiles", () => {
  it.each([false, true])("does not reenable disabled seats or inject a default for a disabled-only pool (legacy=%s)", legacy => {
    const rows = [{ model: "fixture/disabled", enabled: false }];
    const settings = { capacityAdapter: { vision: legacy ? rows : { enabled: true, roundRobin: true, models: rows } } };
    const capabilities = new Map([["fixture/disabled", { vision: true }], ["fixture/active", { vision: true }], ["fixture/original", { vision: false }]]);
    const original = ["fixture/original"];
    expect(getCapacityAdapterModels(settings, ["vision"])).toEqual([]);
    expect(augmentModelsWithCapacityAdapter(original, ["vision"], settings, capabilities)).toBe(original);
    rows.push({ model: "fixture/active", enabled: true });
    expect(augmentModelsWithCapacityAdapter(original, ["vision"], settings, capabilities)).toEqual(["fixture/active", "fixture/original"]);
  });

  it("recognizes only typed media in Gemini Struct output arrays, including on wrapped routes", async () => {
    const record = { id: 1, inlineData: { mimeType: "video/mp4", data: "literal" }, example: { type: "image" } };
    const textFile = { inlineData: { mimeType: "text/plain", data: "eA==" } };
    const media = { fileData: { mimeType: "IMAGE/PNG", fileUri: "gs://fixture/image" } };
    const body = { request: { contents: [{ role: "user", parts: [{ functionResponse: { response: { output: [record, media, textFile] } } }] }] } };
    const expected = structuredClone(body);
    const capabilities = new Map([["fixture/text", { vision: false }], ["nested", { vision: true }]]);
    const dispatch = vi.fn(() => answer());
    await handleComboChat({ body, log, modelCapabilities: capabilities, models: ["fixture/text", "nested"], handleSingleModel: dispatch });
    expect(dispatch.mock.calls[0][1]).toBe("nested");
    expect(detectRequiredCapabilities(body)).toEqual(new Set(["vision"]));
    const judge = stripMultimodalContent(body);
    expect(judge.request.contents[0].parts[0].functionResponse.response.output).toEqual([record, textFile]);
    expect(body).toEqual(expected);
  });

  it("uses inline Responses file MIME rather than assuming every generic file is a PDF", () => {
    expect(detectRequiredCapabilities({ input: [{ role: "user", content: [{ type: "input_file", file_data: "data:image/png;base64,YQ==" }] }] }))
      .toEqual(new Set(["vision"]));
  });

  it("keeps paired wrapped Gemini calls and trailing tool replies together when over budget", () => {
    const original = { request: { systemInstruction: { parts: [{ text: "stay" }] }, contents: [
      { role: "user", parts: [{ text: "start" }] },
      { role: "model", parts: [{ text: "old".repeat(1800) }] },
      { role: "model", parts: [{ function_call: { id: "a", name: "read" } }, { function_call: { id: "b", name: "write" } }] },
      { role: "user", parts: [{ function_response: { id: "b", response: { ok: true } } }, { function_response: { id: "a", response: { text: "reply" } } }] },
    ] } };
    const result = stripHistoryForContext(original, 300);
    expect(result.request.contents).toEqual([original.request.contents[0], ...original.request.contents.slice(2)]);
    expect(result.request.systemInstruction).toEqual(original.request.systemInstruction);
    expect(original.request.contents[1].parts[0].text).toContain("old");
  });

  it("does not orphan legacy Chat function responses or guess a window when no ceiling was supplied", () => {
    const messages = [{ role: "user", content: "start" }, { role: "assistant", content: "old".repeat(300000) },
      { role: "assistant", function_call: { name: "read", arguments: "{}" } }, { role: "function", name: "read", content: "ok" }];
    const source = { messages };
    expect(stripHistoryForContext(source, null)).toBe(source);
    expect(stripHistoryForContext(source, 300).messages).toEqual([messages[0], ...messages.slice(2)]);
  });
});
