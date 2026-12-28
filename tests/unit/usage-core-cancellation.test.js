import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../../open-sse/services/projectId.js", () => ({
  verifyGoogleAccess: async () => ({ eligible: true, projectId: "synthetic-image-project" }),
  blockGoogleAccess: vi.fn(),
}));
import { createServer } from "node:http";

const fixture = vi.hoisted(() => ({ executor: null, policy: {}, health: [], entries: [], provider: "codex" }));
vi.mock("../../open-sse/executors/index.js", () => ({ getExecutor: () => fixture.executor }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: (...args) => globalThis.fetch(...args) }));
vi.mock("@/lib/localDb", () => ({ getSettings: async () => ({}), isApiKeyRequired: () => false }));
vi.mock("@/lib/usageDb.js", () => ({ enqueueRequestUsage: async entry => { fixture.entries.push(structuredClone(entry)); return { accepted: true, eventId: entry.eventId }; } }));
vi.mock("@/sse/services/model.js", () => ({ getModelInfo: async () => ({ provider: fixture.provider, model: fixture.provider === "codex" ? "gpt-5.5-image" : "fixture" }), getComboModels: async () => null }));
vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: async () => ({ connectionId: "fixture", accessToken: "synthetic-token", apiKey: "synthetic-key", providerSpecificData: fixture.policy }),
  extractApiKey: () => null, isValidApiKey: async () => true,
  clearAccountError: async (...args) => { fixture.health.push(["clear", ...args]); },
  markAccountUnavailable: async (...args) => { fixture.health.push(args); return { shouldFallback: false }; },
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({ checkAndRefreshToken: async (_provider, credentials) => credentials, updateProviderCredentials: async () => false }));

import { handleImageGenerationCore } from "../../open-sse/handlers/imageGenerationCore.js";
import { handleEmbeddingsCore } from "../../open-sse/handlers/embeddingsCore.js";
import codex from "../../open-sse/handlers/imageProviders/codex.js";
import { MAX_UPSTREAM_ERROR_BYTES } from "../../open-sse/utils/error.js";
import { handleImageGeneration } from "@/sse/handlers/imageGeneration.js";
import { handleEmbeddings } from "@/sse/handlers/embeddings.js";
import * as imageDownload from "../../open-sse/translator/concerns/image.js";

const tokens = { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 };
const nativeUsage = { input_tokens: 3, output_tokens: 5, total_tokens: 8 };
const metadata = { promptTokenCount: 3, candidatesTokenCount: 5, totalTokenCount: 8 };
const log = { debug() {}, info() {}, warn() {}, error() {} };
const servers = [];
const encoder = new TextEncoder();
const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const usageEvent = event("response.completed", { response: { usage: nativeUsage } });
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQWQAAAAASUVORK5CYII=";
const imageEvent = event("response.output_item.done", { item: { type: "image_generation_call", result: png } });
const imageModel = provider => ({
  antigravity: "gemini-3.1-flash-image", nanobanana: "nanobanana-flash", runwayml: "gen4_image",
})[provider] ?? "fixture-image";
const imageOptions = extra => ({ body: { prompt: "fixture" }, modelInfo: { provider: "codex", model: "gpt-5.5-image" }, credentials: { accessToken: "synthetic" }, log, ...extra });
const embeddingOptions = extra => ({ body: { input: "fixture" }, modelInfo: { provider: "openai", model: "embedding" }, credentials: { apiKey: "synthetic" }, log, ...extra });

beforeEach(() => {
  fixture.executor = { noAuth: true }; fixture.policy = {}; fixture.health = []; fixture.entries = []; fixture.provider = "codex";
});
afterEach(async () => {
  vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers();
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

function source(text, { close = false } = {}) {
  let controller;
  const cancel = vi.fn();
  const stream = new ReadableStream({ start(value) { controller = value; if (text) value.enqueue(encoder.encode(text)); if (close) value.close(); }, cancel }, { highWaterMark: 0 });
  return { stream, cancel, response: new Response(stream, { headers: { "content-type": "text/event-stream" } }), end: () => controller.close(), fail: () => controller.error(new Error("upstream failed")) };
}

async function loopback(handler) {
  const server = createServer(handler); servers.push(server);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

function request(path, body, signal) {
  return new Request(`http://127.0.0.1${path}`, { method: "POST", body: JSON.stringify(body), signal });
}

// Use the actual reader boundary: the response is one naturally closed chunk,
// and the caller leaves only after the last data/EOF read or reader cleanup.
function completeEmbeddingResponse(caller, boundary = "data", status = 200) {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(JSON.stringify({ data: [], usage: { prompt_tokens: 3, total_tokens: 3 } })));
      controller.close();
    },
  }, { highWaterMark: 0 });
  const response = new Response(stream, { status, headers: { "content-type": "application/json" } });
  const getReader = stream.getReader.bind(stream);
  stream.getReader = () => {
    const reader = getReader();
    const read = reader.read.bind(reader);
    const release = reader.releaseLock.bind(reader);
    let aborted = false;
    reader.read = async () => {
      const result = await read();
      if (!aborted && (boundary === "data" ? !result.done : boundary === "eof" && result.done)) {
        // Awaiting closed guarantees the body has naturally ended, not merely
        // that a complete-looking JSON fragment happened to arrive.
        await reader.closed;
        aborted = true;
        caller.abort(new Error("client left"));
      }
      return result;
    };
    reader.releaseLock = () => {
      release();
      if (boundary === "cleanup") caller.abort(new Error("client left"));
    };
    return reader;
  };
  return { response, stream };
}

function openEmbeddingResponse(text, status = 200) {
  let pulled;
  let controller;
  const waiting = new Promise(resolve => { pulled = resolve; });
  const cancel = vi.fn();
  const stream = new ReadableStream({
    start(value) { controller = value; value.enqueue(encoder.encode(text)); },
    pull() { pulled(); },
    cancel,
  }, { highWaterMark: 0 });
  return { response: new Response(stream, { status, headers: { "content-type": "application/json" } }), stream, waiting, cancel, end: () => controller.close() };
}

describe("Codex image reader terminal ownership", () => {
  it.each([false, true])("accepts positive failed/no-image usage exactly once (stream=%s)", async streamToClient => {
    const upstream = source(event("response.failed", { response: { usage: nativeUsage, error: { message: "failed" } } }) + usageEvent, { close: true });
    const onUsage = vi.fn();
    const pending = codex.parseResponse(upstream.response, { streamToClient, onUsage });
    if (streamToClient) {
      const text = await (await pending).sseResponse.text();
      expect(text).toContain("event: error"); expect(text).not.toContain("event: done");
    } else await expect(pending).rejects.toThrow("completed image");
    expect(onUsage).toHaveBeenCalledExactlyOnceWith(tokens, { status: "error" });
    expect(upstream.stream.locked).toBe(false);
  });

  it("retains usage already buffered after a partial-image frame when downstream cancels", async () => {
    const upstream = source(event("response.image_generation_call.partial_image", { partial_image_b64: png }) + usageEvent);
    const onUsage = vi.fn();
    const { sseResponse } = await codex.parseResponse(upstream.response, { streamToClient: true, onUsage });
    const reader = sseResponse.body.getReader(); await reader.read();
    await reader.cancel("client left");
    expect(onUsage).toHaveBeenCalledExactlyOnceWith(tokens, { status: "aborted" });
    expect(upstream.stream.locked).toBe(false);
  });

  it("preserves exact cache TTL counts and delivered tier without estimating image tokens", async () => {
    const raw = { ...nativeUsage, input_tokens_details: { cached_tokens: 1, cache_write_tokens: 1, cache_write_tokens_details: { ttl_30m_tokens: 1, ttl_12h_tokens: 0 } } };
    const upstream = source(imageEvent + event("response.completed", { response: { usage: raw, service_tier: "priority" } }), { close: true });
    const onUsage = vi.fn();
    await codex.parseResponse(upstream.response, { onUsage });
    expect(onUsage).toHaveBeenCalledExactlyOnceWith({ ...tokens, cached_tokens: 1, cache_write_tokens: 1, cache_write_30m_tokens: 1, cache_write_12h_tokens: 0, actualServiceTier: "priority" });
  });

  it("does not read eagerly or run past downstream backpressure", async () => {
    let reads = 0;
    const chunks = [event("response.image_generation_call.partial_image", { partial_image_b64: png, partial_image_index: 0 }), imageEvent + usageEvent];
    const stream = new ReadableStream({ pull(controller) { reads++; if (chunks.length) controller.enqueue(encoder.encode(chunks.shift())); else controller.close(); } }, { highWaterMark: 0 });
    const onUsage = vi.fn();
    const { sseResponse } = await codex.parseResponse(new Response(stream, { headers: { "Content-Type": "text/event-stream" } }), { streamToClient: true, onUsage });
    await new Promise(resolve => setImmediate(resolve));
    expect(reads).toBe(0);
    const reader = sseResponse.body.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("partial_image");
    const stoppedAt = reads;
    await new Promise(resolve => setImmediate(resolve));
    expect(reads).toBe(stoppedAt);
    await reader.cancel("client left");
    expect(stream.locked).toBe(false);
    expect(onUsage).not.toHaveBeenCalled();
  });

  it.each(["abort", "cancel", "error"])("releases/cancels upstream with measured usage when %s accounting rejects", async terminal => {
    const upstream = source(usageEvent);
    const caller = new AbortController();
    const onUsage = vi.fn(async () => { throw Object.assign(new Error("accounting rejected"), { code: "usage_acceptance_failed" }); });
    const { sseResponse } = await codex.parseResponse(upstream.response, { streamToClient: true, clientSignal: caller.signal, onUsage });
    const reader = sseResponse.body.getReader();
    await reader.read();
    if (terminal === "cancel") await expect(reader.cancel("client left")).rejects.toMatchObject({ code: "usage_acceptance_failed" });
    else {
      const pending = reader.read();
      if (terminal === "abort") {
        const observed = expect(pending).rejects.toMatchObject({ code: "usage_acceptance_failed" });
        caller.abort(new Error("client left")); await observed;
      } else {
        upstream.fail();
        const frame = new TextDecoder().decode((await pending).value);
        expect(frame).toContain("event: error"); expect(frame).not.toContain("event: done");
      }
    }
    expect(onUsage).toHaveBeenCalledExactlyOnceWith(tokens, { status: terminal === "error" ? "error" : "aborted" });
    expect(upstream.stream.locked).toBe(false);
    if (terminal !== "error") expect(upstream.cancel).toHaveBeenCalledOnce();
  });

  it("releases upstream before a slow abort acknowledgment and never emits done", async () => {
    const upstream = source(usageEvent);
    const caller = new AbortController();
    let accept;
    const onUsage = vi.fn(() => new Promise(resolve => { accept = resolve; }));
    const { sseResponse } = await codex.parseResponse(upstream.response, { streamToClient: true, clientSignal: caller.signal, onUsage });
    const reader = sseResponse.body.getReader(); await reader.read();
    const pending = reader.read(); const observed = expect(pending).rejects.toThrow("client left");
    caller.abort(new Error("client left"));
    try { await vi.waitFor(() => { expect(accept).toBeTypeOf("function"); expect(upstream.stream.locked).toBe(false); expect(upstream.cancel).toHaveBeenCalledOnce(); }); }
    finally { accept?.(); await observed; }
  });
});

describe("image core cancellation and exact provider usage", () => {
  it("forwards caller signal into actual loopback fetch and closes its socket", async () => {
    let started, closed;
    const seen = new Promise(resolve => { started = resolve; }); const disconnected = new Promise(resolve => { closed = resolve; });
    const base = await loopback((_req, res) => { res.on("close", closed); res.setHeader("content-type", "text/event-stream"); res.write(usageEvent); started(); });
    const nativeFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (_url, init) => nativeFetch(base, init));
    const caller = new AbortController(); const onUsage = vi.fn();
    const result = await handleImageGenerationCore(imageOptions({ clientSignal: caller.signal, streamToClient: true, onUsage }));
    await seen; const reader = result.response.body.getReader(); await reader.read();
    const pending = reader.read(); const observed = expect(pending).rejects.toThrow("client left");
    caller.abort(new Error("client left")); await observed;
    await expect(disconnected).resolves.toBeUndefined();
    expect(onUsage).toHaveBeenCalledExactlyOnceWith(tokens, { status: "aborted" });
  });

  it.each(["openai", "gemini", "antigravity", "cloudflare-ai"])("accepts exact reported %s usage before normalized success without duplicates", async provider => {
    const wire = provider === "openai" ? { data: [{ b64_json: png }], usage: tokens }
      : provider === "cloudflare-ai" ? { result: { image: png, usage: tokens } }
      : { candidates: [{ content: { parts: [{ inlineData: { data: png } }] } }], usageMetadata: metadata };
    fixture.executor = { noAuth: true, execute: vi.fn(async () => ({ response: Response.json(wire) })) };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(wire)));
    let accept; const onUsage = vi.fn(() => new Promise(resolve => { accept = resolve; }));
    const pending = handleImageGenerationCore(imageOptions({ modelInfo: { provider, model: imageModel(provider) }, credentials: { apiKey: "synthetic", providerSpecificData: { accountId: "synthetic" } }, onUsage }));
    await vi.waitFor(() => expect(accept).toBeTypeOf("function"));
    expect(onUsage).toHaveBeenCalledOnce(); accept();
    expect((await pending).success).toBe(true);
    expect(onUsage.mock.calls[0][0]).toMatchObject(tokens);
  });

  it("retains executor-measured usage when normalization fails and propagates the caller signal", async () => {
    const caller = new AbortController();
    fixture.executor = { noAuth: true, execute: vi.fn(async () => ({ response: Response.json({ usageMetadata: metadata, candidates: [] }) })) };
    const onUsage = vi.fn();
    const result = await handleImageGenerationCore(imageOptions({ modelInfo: { provider: "antigravity", model: "gemini-3.1-flash-image" }, clientSignal: caller.signal, onUsage }));
    expect(result.success).toBe(false); expect(onUsage).toHaveBeenCalledOnce();
    expect(onUsage.mock.calls[0]).toEqual([expect.objectContaining(tokens), { status: "error" }]);
    expect(fixture.executor.execute.mock.calls[0][0].signal).toBe(caller.signal);
  });

  it.each(["image", "embedding"])("releases bounded %s HTTP-error reader while retaining exact usage", async kind => {
    const usage = kind === "image" ? tokens : { prompt_tokens: 3, total_tokens: 3 };
    const upstream = Response.json({ error: { message: "quota" }, usage }, { status: 429 });
    vi.stubGlobal("fetch", vi.fn(async () => upstream));
    const onUsage = vi.fn();
    const result = kind === "image"
      ? await handleImageGenerationCore(imageOptions({ modelInfo: { provider: "openai", model: "fixture" }, onUsage }))
      : await handleEmbeddingsCore(embeddingOptions());
    expect(result.status).toBe(429); expect(upstream.body.locked).toBe(false);
    if (kind === "image") expect(onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(tokens), { status: "error" });
    else expect(result.usage).toEqual(usage);
  });

  it.each(["image", "embedding"])("cancels a stalled %s HTTP error body", async kind => {
    const caller = new AbortController();
    const usage = kind === "image" ? tokens : { prompt_tokens: 3, total_tokens: 3 };
    const cancel = vi.fn(); let pulled;
    const read = new Promise(resolve => { pulled = resolve; });
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(encoder.encode(JSON.stringify({ usage, error: { message: "quota" } }))); },
      pull() { pulled(); }, cancel,
    }, { highWaterMark: 0 });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(stream, { status: 429 })));
    const onUsage = vi.fn();
    const pending = kind === "image"
      ? handleImageGenerationCore(imageOptions({ modelInfo: { provider: "openai", model: "fixture" }, clientSignal: caller.signal, onUsage }))
      : handleEmbeddingsCore(embeddingOptions({ clientSignal: caller.signal }));
    await read; caller.abort(new Error("client left"));
    const result = await pending;
    expect(result.status).toBe(499); expect(stream.locked).toBe(false); expect(cancel).toHaveBeenCalledOnce();
    if (kind === "image") expect(onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(tokens), { status: "aborted" });
    else expect(result.usage).toBeNull();
  });

  it.each(["invalid-json", "short-transfer"])("never infers image usage from %s on disconnect", async kind => {
    const caller = new AbortController();
    const data = JSON.stringify({ usage: tokens, error: { message: "quota" } });
    const upstream = openEmbeddingResponse(kind === "invalid-json" ? data.slice(0, -1) : data, 429);
    if (kind === "short-transfer") upstream.response.headers.set("content-length", String(data.length + 1));
    vi.stubGlobal("fetch", vi.fn(async () => upstream.response));
    const onUsage = vi.fn();
    const pending = handleImageGenerationCore(imageOptions({
      modelInfo: { provider: "openai", model: "fixture" }, clientSignal: caller.signal, onUsage,
    }));
    await upstream.waiting;
    caller.abort(new Error("client left"));
    expect((await pending).status).toBe(499);
    expect(upstream.cancel).toHaveBeenCalledOnce();
    expect(upstream.stream.locked).toBe(false);
    expect(onUsage).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("cancels a Cloudflare reference download before provider dispatch", async () => {
    const caller = new AbortController(); let began;
    const entered = new Promise(resolve => { began = resolve; });
    vi.stubGlobal("fetch", vi.fn());
    const download = vi.spyOn(imageDownload, "fetchImageAsBase64").mockImplementation(async (_url, init) => {
      began();
      return new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }));
    });
    const pending = handleImageGenerationCore(imageOptions({ modelInfo: { provider: "cloudflare-ai", model: "@cf/runwayml/stable-diffusion-v1-5-img2img" },
      body: { prompt: "fixture", image: "https://public-image.example/reference" }, credentials: { apiKey: "synthetic", providerSpecificData: { accountId: "fixture" } }, clientSignal: caller.signal }));
    await entered; caller.abort(new Error("client left"));
    expect((await pending).status).toBe(499); expect(download).toHaveBeenCalledOnce(); expect(fetch).not.toHaveBeenCalled();
  });

  it("reports failed partial image usage through the app exactly once", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(event("response.incomplete", { response: { usage: nativeUsage } }), { headers: { "Content-Type": "text/event-stream" } })));
    const response = await handleImageGeneration(request("/v1/images/generations", { model: "fixture", prompt: "fixture" }));
    expect(response.status).toBe(502);
    expect(fixture.entries).toHaveLength(1);
    expect(fixture.entries[0]).toMatchObject({ status: "error", tokens });
  });

  it.each([null, {}, { prompt_tokens: 0, completion_tokens: 0 }, { ...tokens, estimated: true }, { prompt_tokens: "3", completion_tokens: 5 }])("never invents provider image counters %#", async usage => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ created: 1, data: [{ b64_json: png }], usage })));
    const onUsage = vi.fn();
    const result = await handleImageGenerationCore(imageOptions({ modelInfo: { provider: "openai", model: "fixture" }, onUsage }));
    expect(result.success).toBe(true); expect(onUsage).not.toHaveBeenCalled();
  });

  it.each(["black-forest-labs", "fal-ai", "nanobanana", "runwayml"])("cancels %s polling delay before any next fetch", async provider => {
    const caller = new AbortController();
    const submit = { polling_url: "https://api.bfl.ai/poll", status_url: "https://queue.fal.run/poll", response_url: "https://queue.fal.run/result", code: 200, data: { taskId: "fixture" }, id: "fixture" };
    const fetch = vi.fn(async () => Response.json(submit)); vi.stubGlobal("fetch", fetch);
    const pending = handleImageGenerationCore(imageOptions({ modelInfo: { provider, model: imageModel(provider) }, clientSignal: caller.signal }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce()); caller.abort(new Error("client left"));
    expect((await pending).status).toBe(499); expect(fetch).toHaveBeenCalledOnce();
  });

  it.each(["black-forest-labs", "fal-ai", "nanobanana", "runwayml"])("retains exact %s polling HTTP-error usage without another dispatch", async provider => {
    const submit = { polling_url: "https://api.bfl.ai/poll", status_url: "https://queue.fal.run/poll", response_url: "https://queue.fal.run/result", code: 200, data: { taskId: "fixture" }, id: "fixture" };
    let errorResponse;
    const onUsage = vi.fn();
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json(submit))
      .mockImplementationOnce(async () => {
        errorResponse = Response.json({ error: { message: "quota" }, usage: tokens }, { status: 429 });
        return errorResponse;
      }));
    const result = await handleImageGenerationCore(imageOptions({ modelInfo: { provider, model: imageModel(provider) }, onUsage }));
    expect(result.status).toBe(429); expect(fetch).toHaveBeenCalledTimes(2);
    expect(errorResponse.body.locked).toBe(false);
    expect(onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(tokens), { status: "error" });
  });

  it("does not dispatch a replacement image account on cancellation", async () => {
    const caller = new AbortController();
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
      caller.abort(new Error("client left"));
    })));
    const response = await handleImageGeneration(request("/v1/images/generations", { model: "fixture", prompt: "fixture" }, caller.signal));
    expect(response.status).toBe(499); expect(fixture.health).toEqual([]); expect(fetch).toHaveBeenCalledOnce();
  });
});

describe("embedding incurred usage survives terminal cancellation/error", () => {
  it("keeps parsed positive usage if caller aborts before core return", async () => {
    const caller = new AbortController();
    const upstream = completeEmbeddingResponse(caller, "data");
    const onRequestSuccess = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => upstream.response));
    const result = await handleEmbeddingsCore(embeddingOptions({ clientSignal: caller.signal, onRequestSuccess }));
    expect(result.status).toBe(499); expect(result.usage).toEqual({ prompt_tokens: 3, total_tokens: 3 });
    expect(upstream.stream.locked).toBe(false); expect(onRequestSuccess).not.toHaveBeenCalled(); expect(fetch).toHaveBeenCalledOnce();
  });

  it("durably admits embedding usage received just before caller abort without account health mutation", async () => {
    fixture.provider = "openai";
    const caller = new AbortController();
    const upstream = completeEmbeddingResponse(caller, "data");
    vi.stubGlobal("fetch", vi.fn(async () => upstream.response));
    const response = await handleEmbeddings(request("/v1/embeddings", { model: "fixture", input: "fixture" }, caller.signal));
    expect(response.status).toBe(499); expect(fixture.entries).toHaveLength(1);
    expect(fixture.entries[0]).toMatchObject({ status: "aborted", tokens: { prompt_tokens: 3, completion_tokens: 0, total_tokens: 3 } });
    expect(fixture.health).toEqual([]); expect(upstream.stream.locked).toBe(false); expect(fetch).toHaveBeenCalledOnce();
  });

  it.each(["eof", "cleanup"])("retains exact usage when cancellation follows the complete %s boundary", async boundary => {
    const caller = new AbortController();
    const upstream = completeEmbeddingResponse(caller, boundary);
    const onRequestSuccess = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => upstream.response));
    const result = await handleEmbeddingsCore(embeddingOptions({ clientSignal: caller.signal, onRequestSuccess }));
    expect(result.status).toBe(499); expect(result.usage).toEqual({ prompt_tokens: 3, total_tokens: 3 });
    expect(upstream.stream.locked).toBe(false); expect(onRequestSuccess).not.toHaveBeenCalled();
  });

  it.each([401, 404, 429])("retains complete HTTP %s error usage on cancellation without retry", async status => {
    const caller = new AbortController();
    const upstream = completeEmbeddingResponse(caller, "data", status);
    fixture.executor = { noAuth: false, refreshCredentials: vi.fn() };
    vi.stubGlobal("fetch", vi.fn(async () => upstream.response));
    const result = await handleEmbeddingsCore(embeddingOptions({ clientSignal: caller.signal }));
    expect(result.status).toBe(499); expect(result.usage).toEqual({ prompt_tokens: 3, total_tokens: 3 });
    expect(fixture.executor.refreshCredentials).not.toHaveBeenCalled();
    expect(upstream.stream.locked).toBe(false); expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([200, 429])("retains complete HTTP %s usage when the response deadline fires after the final read", async status => {
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    const upstream = completeEmbeddingResponse(deadline, "data", status);
    const onRequestSuccess = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => upstream.response));
    const result = await handleEmbeddingsCore(embeddingOptions({ onRequestSuccess }));
    expect(result.status).toBe(502); expect(result.usage).toEqual({ prompt_tokens: 3, total_tokens: 3 });
    expect(upstream.stream.locked).toBe(false); expect(onRequestSuccess).not.toHaveBeenCalled(); expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    ["valid-looking JSON", JSON.stringify({ data: [], usage: { prompt_tokens: 3, total_tokens: 3 } })],
    ["truncated JSON", '{"data":[],"usage":{"prompt_tokens":3,"total_tokens":3},"tail":'],
  ])("never accepts usage from an open, incomplete %s body", async (_label, text) => {
    fixture.provider = "openai";
    const caller = new AbortController();
    const upstream = openEmbeddingResponse(text);
    vi.stubGlobal("fetch", vi.fn(async () => upstream.response));
    const pending = handleEmbeddings(request("/v1/embeddings", { model: "fixture", input: "fixture" }, caller.signal));
    await upstream.waiting;
    caller.abort(new Error("client left"));
    expect((await pending).status).toBe(499);
    expect(upstream.cancel).toHaveBeenCalledOnce(); expect(upstream.stream.locked).toBe(false);
    expect(fixture.entries).toEqual([]); expect(fixture.health).toEqual([]); expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([401, 404, 429])("does not admit valid-looking usage from an open HTTP %s error body", async status => {
    fixture.provider = "openai";
    fixture.executor = { noAuth: false, refreshCredentials: vi.fn() };
    const caller = new AbortController();
    const upstream = openEmbeddingResponse(JSON.stringify({ error: "fixture", usage: { prompt_tokens: 3, total_tokens: 3 } }), status);
    vi.stubGlobal("fetch", vi.fn(async () => upstream.response));
    const pending = handleEmbeddings(request("/v1/embeddings", { model: "fixture", input: "fixture" }, caller.signal));
    await upstream.waiting;
    caller.abort(new Error("client left"));
    expect((await pending).status).toBe(499);
    expect(upstream.cancel).toHaveBeenCalledOnce(); expect(upstream.stream.locked).toBe(false);
    expect(fixture.executor.refreshCredentials).not.toHaveBeenCalled();
    expect(fixture.entries).toEqual([]); expect(fixture.health).toEqual([]); expect(fetch).toHaveBeenCalledOnce();
  });

  it("does not accept a valid-looking HTTP error prefix truncated at the diagnostic limit", async () => {
    const prefix = JSON.stringify({ error: "fixture", usage: { prompt_tokens: 3, total_tokens: 3 } });
    const text = prefix.padEnd(MAX_UPSTREAM_ERROR_BYTES, " ") + '{"extra":true}';
    vi.stubGlobal("fetch", vi.fn(async () => new Response(text, { status: 429 })));
    const result = await handleEmbeddingsCore(embeddingOptions());
    expect(result.status).toBe(429); expect(result.usage).toBeNull(); expect(fetch).toHaveBeenCalledOnce();
  });

  it("does not treat a valid JSON prefix as complete when a closed stream still has queued bytes", async () => {
    const caller = new AbortController();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(JSON.stringify({ data: [], usage: { prompt_tokens: 3, total_tokens: 3 } })));
        controller.enqueue(encoder.encode('{"extra":true}'));
        controller.close();
      },
    }, { highWaterMark: 0 });
    const response = new Response(stream);
    const getReader = stream.getReader.bind(stream);
    stream.getReader = () => {
      const reader = getReader();
      const read = reader.read.bind(reader);
      reader.read = async () => { const result = await read(); caller.abort(new Error("client left")); return result; };
      return reader;
    };
    vi.stubGlobal("fetch", vi.fn(async () => response));
    const onRequestSuccess = vi.fn();
    const result = await handleEmbeddingsCore(embeddingOptions({ clientSignal: caller.signal, onRequestSuccess }));
    expect(result.status).toBe(499); expect(result.usage).toBeNull();
    expect(stream.locked).toBe(false); expect(onRequestSuccess).not.toHaveBeenCalled(); expect(fetch).toHaveBeenCalledOnce();
  });

  it("retains all chunks when cancellation follows the final read of a complete response", async () => {
    const caller = new AbortController();
    const bytes = encoder.encode(JSON.stringify({ data: [], model: "é", usage: { prompt_tokens: 3, total_tokens: 3 } }));
    const split = bytes.indexOf(0xc3) + 1; // Split the two-byte model character across chunks.
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(bytes.subarray(0, split)); controller.enqueue(bytes.subarray(split)); controller.close(); },
    }, { highWaterMark: 0 });
    const response = new Response(stream);
    const getReader = stream.getReader.bind(stream);
    stream.getReader = () => {
      const reader = getReader();
      const read = reader.read.bind(reader);
      let count = 0;
      reader.read = async () => {
        const result = await read();
        if (!result.done && ++count === 2) { await reader.closed; caller.abort(new Error("client left")); }
        return result;
      };
      return reader;
    };
    const onRequestSuccess = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => response));
    const result = await handleEmbeddingsCore(embeddingOptions({ clientSignal: caller.signal, onRequestSuccess }));
    expect(result.status).toBe(499); expect(result.usage).toEqual({ prompt_tokens: 3, total_tokens: 3 });
    expect(stream.locked).toBe(false); expect(onRequestSuccess).not.toHaveBeenCalled(); expect(fetch).toHaveBeenCalledOnce();
  });

  it("does not mistake a stream closed by an abort listener for a complete response", async () => {
    fixture.provider = "openai";
    const caller = new AbortController();
    const upstream = openEmbeddingResponse(JSON.stringify({ data: [], usage: { prompt_tokens: 3, total_tokens: 3 } }));
    caller.signal.addEventListener("abort", upstream.end, { once: true });
    vi.stubGlobal("fetch", vi.fn(async () => upstream.response));
    const pending = handleEmbeddings(request("/v1/embeddings", { model: "fixture", input: "fixture" }, caller.signal));
    await upstream.waiting;
    caller.abort(new Error("client left"));
    expect((await pending).status).toBe(499);
    expect(upstream.stream.locked).toBe(false); expect(fixture.entries).toEqual([]);
    expect(fixture.health).toEqual([]); expect(fetch).toHaveBeenCalledOnce();
  });

  it("returns promptly without waiting for a stalled reader cancellation acknowledgment", async () => {
    const caller = new AbortController();
    let pulled, releaseCancel;
    const waiting = new Promise(resolve => { pulled = resolve; });
    const cancel = vi.fn(() => new Promise(resolve => { releaseCancel = resolve; }));
    const stream = new ReadableStream({ pull() { pulled(); }, cancel }, { highWaterMark: 0 });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(stream)));
    let settled = false;
    const pending = handleEmbeddingsCore(embeddingOptions({ clientSignal: caller.signal })).then(result => { settled = true; return result; });
    await waiting;
    caller.abort(new Error("client left"));
    try {
      await vi.waitFor(() => expect(settled).toBe(true), { timeout: 500 });
      expect(cancel).toHaveBeenCalledOnce(); expect(stream.locked).toBe(false);
      expect((await pending).status).toBe(499); expect(fetch).toHaveBeenCalledOnce();
    } finally { releaseCancel?.(); await pending; }
  });

  it("returns promptly if the caller aborts as response headers arrive", async () => {
    const caller = new AbortController();
    let releaseCancel;
    const cancel = vi.fn(() => new Promise(resolve => { releaseCancel = resolve; }));
    const stream = new ReadableStream({ cancel });
    vi.stubGlobal("fetch", vi.fn(async () => { caller.abort(new Error("client left")); return new Response(stream); }));
    let settled = false;
    const pending = handleEmbeddingsCore(embeddingOptions({ clientSignal: caller.signal })).then(result => { settled = true; return result; });
    try {
      await vi.waitFor(() => expect(settled).toBe(true), { timeout: 500 });
      expect(cancel).toHaveBeenCalledOnce(); expect(stream.locked).toBe(false);
      expect((await pending).status).toBe(499); expect(fetch).toHaveBeenCalledOnce();
    } finally { releaseCancel?.(); await pending; }
  });

  it("persists embedding HTTP error usage once through the app without changing upstream diagnostics", async () => {
    fixture.provider = "openai";
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { message: "quota" }, usage: { prompt_tokens: 3, total_tokens: 3 } }, { status: 429 })));
    const response = await handleEmbeddings(request("/v1/embeddings", { model: "fixture", input: "fixture" }));
    expect(response.status).toBe(429); expect(fixture.entries).toHaveLength(1);
    expect(fixture.entries[0]).toMatchObject({ status: "error", tokens: { prompt_tokens: 3, completion_tokens: 0, total_tokens: 3 } });
  });

  it.each(["image", "embedding"])("does not hide an incurred %s authorization failure inside a refreshed retry", async kind => {
    const usage = kind === "image" ? tokens : { prompt_tokens: 3, total_tokens: 3 };
    fixture.executor = { noAuth: false, refreshCredentials: vi.fn(async () => ({ accessToken: "new" })) };
    const upstream = Response.json({ error: { message: "expired" }, usage }, { status: 401 });
    vi.stubGlobal("fetch", vi.fn(async () => upstream));
    const onUsage = vi.fn();
    const result = kind === "image"
      ? await handleImageGenerationCore(imageOptions({ modelInfo: { provider: "openai", model: "fixture" }, onUsage }))
      : await handleEmbeddingsCore(embeddingOptions());
    expect(result.status).toBe(401); expect(fetch).toHaveBeenCalledOnce();
    expect(fixture.executor.refreshCredentials).not.toHaveBeenCalled();
    expect(upstream.body.locked).toBe(false);
    if (kind === "image") expect(onUsage).toHaveBeenCalledOnce();
    else expect(result.usage).toEqual(usage);
  });

  it.each(["image", "embedding"])("returns local stale %s fence failure without mutating credentials or cooling a replacement", async kind => {
    const credentials = { accessToken: "old", apiKey: "synthetic" };
    fixture.executor = { noAuth: false, refreshCredentials: vi.fn(async () => ({ accessToken: "new" })) };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { message: "expired" } }, { status: 401 })));
    const onCredentialsRefreshed = async () => { throw Object.assign(new Error("stale"), { code: "STALE_CONNECTION_WRITE" }); };
    const result = kind === "image"
      ? await handleImageGenerationCore(imageOptions({ credentials, onCredentialsRefreshed }))
      : await handleEmbeddingsCore(embeddingOptions({ credentials, onCredentialsRefreshed }));
    expect(result.status).toBe(503); expect(result.localFailure).toBe(true);
    expect((await result.response.json()).error.code).toBe("STALE_CONNECTION_WRITE");
    expect(credentials.accessToken).toBe("old"); expect(fetch).toHaveBeenCalledOnce();
  });
});
