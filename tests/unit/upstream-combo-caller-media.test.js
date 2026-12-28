import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The image route uses the real image core, Codex reader and combo. Persistence,
// provider transport and the unrelated shared TTS core are synthetic.
const io = vi.hoisted(() => ({
  combo: null, fetch: vi.fn(), unexpectedDb: vi.fn(), enqueue: vi.fn(),
  getCredentials: vi.fn(), markUnavailable: vi.fn(), clearError: vi.fn(),
  ttsCore: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
}));
vi.mock("@/lib/localDb", () => ({ getSettings: async () => ({}), isApiKeyRequired: () => false }));
vi.mock("@/lib/db/driver.js", () => ({ getAdapter: io.unexpectedDb, getAdapterSync: io.unexpectedDb }));
vi.mock("@/lib/rateLimit/inferenceLimit.js", () => ({ withInferenceLimit: async (_request, _key, run) => run() }));
vi.mock("@/lib/usageDb.js", () => ({ enqueueRequestUsage: io.enqueue }));
vi.mock("@/sse/services/auth.js", () => ({
  extractApiKey: () => null, isValidApiKey: async () => true, getProviderCredentials: io.getCredentials,
  markAccountUnavailable: io.markUnavailable, clearAccountError: io.clearError,
}));
vi.mock("@/sse/services/model.js", () => ({
  getComboModels: async name => name === "fixture-combo" ? io.combo : null,
  getModelInfo: async value => {
    const slash = value.indexOf("/");
    return slash < 0 ? { provider: null, model: value } : { provider: value.slice(0, slash), model: value.slice(slash + 1) };
  },
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_provider, credentials) => credentials, updateProviderCredentials: vi.fn(async () => true),
}));
vi.mock("@/sse/utils/logger.js", () => ({
  request: vi.fn(), debug: vi.fn(), info: io.info, warn: io.warn, error: io.error, maskKey: vi.fn(() => "synthetic"),
}));
vi.mock("../../open-sse/executors/index.js", () => ({ getExecutor: () => ({ noAuth: true }) }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: (url, options) => globalThis.fetch(url, options) }));
vi.mock("open-sse/handlers/ttsCore.js", () => ({ handleTtsCore: io.ttsCore }));

import { POST as imageRoute } from "@/app/api/v1/images/generations/route.js";
import { POST as speechRoute } from "@/app/api/v1/audio/speech/route.js";

const privateDetail = "synthetic private database detail";
const encoder = new TextEncoder();
const nativeUsage = { input_tokens: 3, output_tokens: 5, total_tokens: 8 };
const preview = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

function request(path, body, signal, headers = {}) {
  return new Request(`http://localhost${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body), signal });
}
function imageRequest(signal, stream = false) {
  return request("/v1/images/generations", { model: "fixture-combo", prompt: "synthetic private prompt" }, signal,
    stream ? { accept: "text/event-stream" } : {});
}
function speechRequest(signal) {
  return request("/v1/audio/speech", { model: "fixture-combo", input: "synthetic speech" }, signal);
}

beforeEach(() => {
  vi.clearAllMocks();
  io.combo = null;
  io.fetch.mockReset().mockImplementation(() => { throw new Error("Unexpected network request"); });
  io.unexpectedDb.mockReset().mockImplementation(() => { throw new Error("Unexpected database request"); });
  io.enqueue.mockReset().mockResolvedValue({ accepted: true });
  io.getCredentials.mockReset().mockResolvedValue({ connectionId: "fixture", accessToken: "synthetic-token", apiKey: "synthetic-key", providerSpecificData: {} });
  io.markUnavailable.mockReset().mockResolvedValue({ shouldFallback: false });
  io.clearError.mockReset().mockResolvedValue();
  io.ttsCore.mockReset();
  io.info.mockReset();
  io.warn.mockReset();
  vi.stubGlobal("fetch", io.fetch);
});
afterEach(() => {
  try { expect(io.unexpectedDb).not.toHaveBeenCalled(); }
  finally { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); }
});

describe("public image combo caller cancellation", () => {
  it("preserves completed Codex image SSE and exact usage through a combo", async () => {
    io.combo = ["codex/gpt-5.5-image", "openai/gpt-image-1"];
    const wire = event("response.image_generation_call.partial_image", { partial_image_b64: preview, partial_image_index: 0 })
      + event("response.output_item.done", { item: { type: "image_generation_call", result: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQWQAAAAASUVORK5CYII=" } })
      + event("response.completed", { response: { usage: nativeUsage } });
    io.fetch.mockResolvedValueOnce(new Response(wire, { headers: { "content-type": "text/event-stream" } }));
    const response = await imageRoute(imageRequest(undefined, true));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const text = await response.text();
    expect(text).toContain("event: partial_image");
    expect(text).toContain(`"b64_json":"${preview}"`);
    expect(text).toContain("event: done");
    expect(text).toContain('"b64_json":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQWQAAAAASUVORK5CYII="');
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(io.enqueue.mock.calls[0][0]).toMatchObject({ status: "success", tokens: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 } });
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.markUnavailable).not.toHaveBeenCalled();
  });

  it("aborts streaming image dispatch before provider headers and discards a late response without replay", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    io.combo = ["codex/gpt-5.5-image", "openai/gpt-image-1"];
    const headers = Promise.withResolvers();
    io.fetch.mockReturnValueOnce(headers.promise);
    const caller = new AbortController();
    const pending = imageRoute(imageRequest(caller.signal, true));
    await vi.advanceTimersByTimeAsync(0);
    expect(io.fetch).toHaveBeenCalledOnce();
    const signal = io.fetch.mock.calls[0][1].signal;
    expect(signal.aborted).toBe(false);
    caller.abort(new Error("caller closed"));
    const response = await pending;
    expect(response.status).toBe(499);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error.code).toBe("client_aborted");
    expect(signal.aborted).toBe(true);
    const cancel = vi.fn();
    headers.resolve(new Response(new ReadableStream({ cancel }), { headers: { "content-type": "text/event-stream" } }));
    await vi.advanceTimersByTimeAsync(200);
    expect(cancel).toHaveBeenCalledOnce();
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.getCredentials).toHaveBeenCalledOnce();
    expect(io.enqueue).not.toHaveBeenCalled();
    expect(io.markUnavailable).not.toHaveBeenCalled();
    expect(io.clearError).not.toHaveBeenCalled();
  });

  it.each([
    ["buffered", "accepted"], ["buffered", "rejected"],
    ["streaming", "accepted"], ["streaming", "rejected"],
  ])("aborts %s Codex image delivery and observes %s late accounting", async (delivery, outcome) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    io.combo = ["codex/gpt-5.5-image", "openai/gpt-image-1"];
    const acceptance = Promise.withResolvers();
    io.enqueue.mockReturnValueOnce(acceptance.promise);
    const pull = vi.fn().mockImplementationOnce(controller => {
      controller.enqueue(encoder.encode(event("response.in_progress", { response: { usage: nativeUsage } })));
    });
    const cancel = vi.fn();
    const source = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
    io.fetch.mockResolvedValueOnce(new Response(source, { headers: { "content-type": "text/event-stream" } }));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const caller = new AbortController();
    const reason = new Error("caller closed");
    const stream = delivery === "streaming";
    let response;
    const pending = imageRoute(imageRequest(caller.signal, stream)).then(result => { response = result; });
    await vi.advanceTimersByTimeAsync(0);
    let reader, reading;
    if (stream) {
      // An accepted image stream is terminal: the combo must not peek or
      // retry it. Only downstream demand starts the provider body read.
      expect(response?.status).toBe(200);
      expect(response.headers.get("x-should-retry")).toBe("false");
      expect(pull).not.toHaveBeenCalled();
      reader = response.body.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: progress");
      reading = expect(reader.read()).rejects.toBe(reason);
      await vi.advanceTimersByTimeAsync(0);
    } else {
      // Buffered delivery consumes the same SSE before committing headers.
      expect(response).toBeUndefined();
    }
    expect(pull).toHaveBeenCalledTimes(2);
    expect(io.enqueue).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    caller.abort(reason);
    if (stream) {
      await reading;
      reader.releaseLock();
    } else {
      await pending;
      expect(response.status).toBe(499);
      expect(response.headers.get("x-should-retry")).toBe("false");
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(source.locked).toBe(false);
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(io.enqueue.mock.calls[0][0]).toMatchObject({ status: "aborted", tokens: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 } });
    if (outcome === "rejected") acceptance.reject(Object.assign(new Error(privateDetail), { code: "SQLITE_FULL" }));
    else acceptance.resolve({ accepted: true });
    await vi.advanceTimersByTimeAsync(200);
    if (outcome === "rejected") expect(io.error).toHaveBeenCalledWith("IMAGE", "Durable usage acceptance failed");
    else expect(io.error).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.fetch.mock.calls[0][1].signal.aborted).toBe(true);
    expect(io.getCredentials).toHaveBeenCalledOnce();
    expect(io.markUnavailable).not.toHaveBeenCalled();
    expect(io.clearError).not.toHaveBeenCalled();
    expect(JSON.stringify([...io.error.mock.calls, ...consoleError.mock.calls])).not.toContain(privateDetail);
    expect(io.info.mock.calls.some(([scope, message]) => scope === "COMBO" && message.includes("Trying model 2/"))).toBe(false);
  });

  it("reports a late real acceptance failure from a no-auth image attempt", async () => {
    io.combo = ["sdwebui/fixture-image", "openai/gpt-image-1"];
    let accepting, rejectAcceptance;
    const acceptanceStarted = new Promise(resolve => { accepting = resolve; });
    io.fetch.mockResolvedValueOnce(Response.json({ images: [preview], usage: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 } }));
    io.enqueue.mockImplementation(() => new Promise((_resolve, reject) => { rejectAcceptance = reject; accepting(); }));
    const caller = new AbortController();
    const pending = imageRoute(imageRequest(caller.signal));
    await acceptanceStarted;
    caller.abort(new Error("caller closed"));
    expect((await pending).status).toBe(499);
    rejectAcceptance(Object.assign(new Error(privateDetail), { code: "SQLITE_FULL" }));
    await vi.waitFor(() => expect(io.error).toHaveBeenCalledWith("IMAGE", "Durable usage acceptance failed after client cancellation"));
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.getCredentials).not.toHaveBeenCalled();
    expect(io.markUnavailable).not.toHaveBeenCalled();
    expect(JSON.stringify(io.error.mock.calls)).not.toContain(privateDetail);
  });

  it("does not retry or cool an account when real image usage acceptance fails without cancellation", async () => {
    io.combo = ["openai/gpt-image-2.5-flare", "openai/gpt-image-2.5-sunburst"];
    io.fetch.mockImplementation(async () => Response.json({ data: [{ b64_json: preview }],
      usage: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 } }));
    io.enqueue.mockRejectedValue(Object.assign(new Error(privateDetail), { code: "SQLITE_FULL" }));
    const response = await imageRoute(imageRequest());
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    const text = await response.text();
    expect(JSON.parse(text).error.code).toBe("usage_acceptance_failed");
    expect(text).not.toContain(privateDetail);
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.markUnavailable).not.toHaveBeenCalled();
    expect(io.clearError).not.toHaveBeenCalled();
  });

  it("cancels a combo handoff after a real pre-work image rejection without starting a replacement", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    io.combo = ["openai/gpt-image-2.5-flare", "openai/gpt-image-2.5-sunburst"];
    const caller = new AbortController();
    // A pre-work quota rejection has no transient backoff. Cancel when the
    // combo receives the exhausted member's status, before its next selection.
    io.warn.mockImplementation((scope, _message, details) => {
      if (scope === "COMBO" && details?.status === 429) caller.abort(new Error("caller closed"));
    });
    io.getCredentials
      .mockResolvedValueOnce({ connectionId: "fixture", apiKey: "synthetic-key", providerSpecificData: {} })
      .mockResolvedValue({ allRateLimited: true, lastErrorCode: "429", lastError: "rate limit exceeded" });
    io.markUnavailable.mockResolvedValue({ shouldFallback: true });
    io.fetch.mockImplementation(async () => Response.json({ error: { message: "rate limit exceeded" } }, { status: 429 }));
    const response = await imageRoute(imageRequest(caller.signal));
    expect(response.status).toBe(499);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.fetch.mock.calls[0][1].method).toBe("POST");
    expect(io.getCredentials).toHaveBeenCalledTimes(2);
    expect(io.getCredentials.mock.calls[1][1].has("fixture")).toBe(true);
    expect(io.markUnavailable).toHaveBeenCalledOnce(); // the preceding provider failure, not the abort
    expect(io.markUnavailable.mock.calls[0][1]).toBe(429);
    await vi.advanceTimersByTimeAsync(6000);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.markUnavailable).toHaveBeenCalledOnce();
    expect(io.info.mock.calls.some(([scope, message]) => scope === "COMBO" && message.includes("Trying model 2/"))).toBe(false);
  });
});

describe("public TTS combo caller cancellation", () => {
  it("interrupts the helper's backoff as well as the existing outer abort race", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    io.combo = ["openai/tts-1", "openai/tts-1-hd"];
    let waiting;
    const inBackoff = new Promise(resolve => { waiting = resolve; });
    io.info.mockImplementation((scope, message) => { if (scope === "COMBO" && message.includes("transient 502, waiting")) waiting(); });
    io.ttsCore.mockResolvedValue({ success: false, status: 502, error: "request not allowed",
      response: Response.json({ error: { message: "request not allowed" } }, { status: 502 }) });
    const caller = new AbortController();
    const pending = speechRoute(speechRequest(caller.signal));
    await inBackoff;
    expect(io.ttsCore).toHaveBeenCalledOnce();
    expect(io.markUnavailable).toHaveBeenCalledOnce();
    caller.abort(new Error("caller closed"));
    expect((await pending).status).toBe(499);
    await vi.advanceTimersByTimeAsync(6000);
    expect(io.ttsCore).toHaveBeenCalledOnce();
    expect(io.markUnavailable).toHaveBeenCalledOnce();
    expect(io.info.mock.calls.some(([scope, message]) => scope === "COMBO" && message.includes("Trying model 2/"))).toBe(false);
  });

  it("does not dispatch another model after abort while a legacy TTS provider is still finishing", async () => {
    io.combo = ["openai/tts-1", "openai/tts-1-hd"];
    let started, finish;
    const running = new Promise(resolve => { started = resolve; });
    io.ttsCore.mockImplementation(() => new Promise(resolve => { finish = resolve; started(); }));
    const caller = new AbortController();
    const pending = speechRoute(speechRequest(caller.signal));
    await running;
    caller.abort(new Error("caller closed"));
    expect((await pending).status).toBe(499);
    // This core has no signal contract: resolving it proves its late result
    // cannot start a replacement or change account health after cancellation.
    finish({ success: true, response: new Response("synthetic audio") });
    await new Promise(resolve => setImmediate(resolve));
    expect(io.ttsCore).toHaveBeenCalledOnce();
    expect(io.markUnavailable).not.toHaveBeenCalled();
    expect(io.fetch).not.toHaveBeenCalled();
  });
});
