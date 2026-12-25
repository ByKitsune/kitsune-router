import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const network = vi.hoisted(() => ({ lookup: vi.fn(), image: vi.fn(), inference: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup: (...args) => network.lookup(...args) }));
vi.mock("undici/index.js", async (original) => ({ ...await original(), fetch: network.image }));
vi.mock("../../open-sse/config/mediaConfig.js", async original => ({
  ...await original(), MAX_IMAGE_REFERENCE_BYTES: 64,
}));
vi.mock("../../open-sse/utils/proxyFetch.js", async (original) => ({ ...await original(), proxyAwareFetch: network.inference }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(), appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}), saveRequestUsage: vi.fn(async () => {}),
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
}));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));

import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { prefetchRemoteImages } from "../../open-sse/translator/concerns/prefetch.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { IMAGE_REFERENCE_CONCURRENCY, MAX_IMAGE_REFERENCES } from "../../open-sse/config/mediaConfig.js";

const publicDns = [{ address: "93.184.216.34", family: 4 }];
const png = Buffer.from("iVBORw0KGgo=", "base64");
const inline = "data:image/png;base64,iVBORw0KGgo=";
const firstUrl = "https://images.example/first.png";
const secondUrl = "https://images.example/second.png";
const batchUrls = Array.from({ length: IMAGE_REFERENCE_CONCURRENCY + 1 }, (_, i) => `https://images.example/${i}.png?secret-fixture`);

beforeEach(() => {
  vi.clearAllMocks();
  network.lookup.mockReset().mockResolvedValue(publicDns);
  network.image.mockReset().mockImplementation(async () => new Response(png));
  network.inference.mockReset().mockImplementation(async (_url, init) => {
    init.signal?.throwIfAborted();
    return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" }] });
  });
  vi.stubGlobal("fetch", () => { throw new Error("image lifecycle tests are offline"); });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function gateBatch() {
  const gates = batchUrls.map(() => ({ started: Promise.withResolvers(), reply: Promise.withResolvers() }));
  network.image.mockImplementation((url, { signal }) => {
    const gate = gates[batchUrls.indexOf(url)];
    gate.started.resolve(signal);
    return gate.reply.promise;
  });
  return gates;
}

function dispatch(body, signal, { provider = "gemini", model = "gemini-3.8-flash", source = FORMATS.OPENAI } = {}) {
  return handleChatCore({
    body: { ...body, model, stream: false },
    modelInfo: { provider, model },
    credentials: { apiKey: "synthetic-image-lifecycle", projectId: "fixture-project" }, connectionId: "image-lifecycle",
    clientSignal: signal, sourceFormatOverride: source,
    log: { debug() {}, info() {}, warn() {}, error() {} },
  });
}

function imageBody(urls = [firstUrl, secondUrl]) {
  return { messages: [{ role: "user", content: urls.map(url => ({ type: "image_url", image_url: { url } })) }] };
}

describe("image prefetch lifecycle through real entrypoints", () => {
  it("Core passes the client abort into pending DNS and sends no image HTTP or upstream inference", async () => {
    vi.useFakeTimers();
    const dns = Promise.withResolvers();
    const dnsStarted = Promise.withResolvers();
    network.lookup.mockImplementation(() => { dnsStarted.resolve(); return dns.promise; });
    const controller = new AbortController();
    let settled = false;
    const execution = dispatch(imageBody(batchUrls), controller.signal).then(value => { settled = true; return value; });
    try {
      await dnsStarted.promise;
      controller.abort(new Error("caller stopped while resolving"));
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(true);
      const result = await execution;
      expect(result.success).toBe(false);
      expect(result.response.status).toBe(499);
      expect(network.image).not.toHaveBeenCalled();
      expect(network.inference).not.toHaveBeenCalled();
    } finally {
      dns.resolve(publicDns);
      await vi.advanceTimersByTimeAsync(15000);
      await execution;
    }
    expect(network.lookup).toHaveBeenCalledTimes(IMAGE_REFERENCE_CONCURRENCY);
    expect(network.image).not.toHaveBeenCalled();
  });

  it("starts no other HTTP requests when the first download aborts the caller synchronously", async () => {
    const controller = new AbortController();
    const urls = [];
    network.image.mockImplementationOnce(async (url) => {
      urls.push(url);
      controller.abort();
      throw controller.signal.reason;
    });
    network.image.mockImplementation(async (url) => { urls.push(url); return new Response(png); });
    const body = imageBody(batchUrls);
    expect(await prefetchRemoteImages(body, FORMATS.OPENAI, FORMATS.GEMINI, { signal: controller.signal })).toBe(0);
    expect(urls).toEqual([batchUrls[0]]);
    expect(body).toEqual(imageBody(batchUrls));
    expect(network.lookup).toHaveBeenCalledTimes(IMAGE_REFERENCE_CONCURRENCY);
  });

  it("refills a free slot out of order, deduplicates in-flight URLs and commits all occurrences together", async () => {
    const gates = gateBatch();
    const urls = [batchUrls[0], ...batchUrls];
    const body = imageBody(urls);
    const expected = batchUrls.map((_, i) => Buffer.from([137, 80, 78, 71, i]));
    const operation = prefetchRemoteImages(body, FORMATS.OPENAI, FORMATS.GEMINI, { required: true });
    await Promise.all(gates.slice(0, -1).map(gate => gate.started.promise));
    expect(network.image.mock.calls.map(([url]) => url)).toEqual(batchUrls.slice(0, -1));
    expect(network.lookup).toHaveBeenCalledTimes(IMAGE_REFERENCE_CONCURRENCY);
    gates[1].reply.resolve(new Response(expected[1]));
    await gates.at(-1).started.promise;
    expect(body).toEqual(imageBody(urls));
    for (let i = gates.length - 1; i >= 0; i--) if (i !== 1) gates[i].reply.resolve(new Response(expected[i]));
    expect(await operation).toBe(urls.length);
    expect(network.image).toHaveBeenCalledTimes(batchUrls.length);
    expect(body.messages[0].content.map(part => part.image_url.url)).toEqual(
      urls.map(url => `data:image/png;base64,${expected[batchUrls.indexOf(url)].toString("base64")}`),
    );
  });

  it("Core cancels active siblings, discards late responses and never dispatches inference after a required failure", async () => {
    vi.useFakeTimers();
    const gates = gateBatch();
    const body = imageBody(batchUrls);
    const lateCancel = vi.fn();
    const caller = new AbortController();
    let outcome;
    const operation = dispatch(body, caller.signal).then(result => { outcome = result; });
    const signals = await Promise.all(gates.slice(0, -1).map(gate => gate.started.promise));
    try {
      gates[1].reply.resolve(new Response("private-upstream-body", { status: 302, headers: { location: "http://localhost/private" } }));
      await vi.advanceTimersByTimeAsync(0);
      expect(outcome?.response.status).toBe(400);
      const error = (await outcome.response.json()).error;
      expect(error).toMatchObject({ code: "image_prefetch_failed", param: "messages.0.content.1.image_url" });
      expect(JSON.stringify(error)).not.toMatch(/secret-fixture|images[.]example|localhost|private-upstream-body/);
      expect(caller.signal.aborted).toBe(false);
      expect(signals.every(signal => signal.aborted)).toBe(true);
    } finally {
      for (const [i, gate] of gates.entries()) {
        if (i !== 1) gate.reply.resolve(new Response(new ReadableStream({ cancel: lateCancel })));
      }
      await vi.advanceTimersByTimeAsync(0);
      await operation;
    }
    expect(lateCancel).toHaveBeenCalledTimes(IMAGE_REFERENCE_CONCURRENCY - 1);
    expect(network.lookup).toHaveBeenCalledTimes(IMAGE_REFERENCE_CONCURRENCY);
    expect(network.inference).not.toHaveBeenCalled();
    expect(body).toEqual(imageBody(batchUrls));
  });

  it("rejects excessive occurrences before DNS, including duplicate references", async () => {
    const result = await dispatch(imageBody(Array(MAX_IMAGE_REFERENCES + 1).fill(firstUrl)));
    expect(result.response.status).toBe(400);
    expect((await result.response.json()).error).toMatchObject({
      code: "image_prefetch_failed", param: `messages.0.content.${MAX_IMAGE_REFERENCES}.image_url`,
    });
    expect(network.lookup).not.toHaveBeenCalled();
    expect(network.inference).not.toHaveBeenCalled();
  });

  it.each([
    ["one repeated image", Array(9).fill(firstUrl)],
    ["concurrent groups", [...Array(4).fill(firstUrl), ...Array(5).fill(secondUrl)]],
  ])("rejects expanded bytes above the aggregate cap for %s without inference", async (_label, urls) => {
    const body = imageBody(urls);
    const result = await dispatch(body);
    expect(result.response.status).toBe(400);
    expect((await result.response.json()).error.code).toBe("image_prefetch_failed");
    expect(network.image).toHaveBeenCalledTimes(new Set(urls).size);
    expect(network.inference).not.toHaveBeenCalled();
    expect(body).toEqual(imageBody(urls));
  });

  it("admits repeated images exactly at the aggregate cap without counting Base64 padding as data", async () => {
    const result = await dispatch(imageBody(Array(8).fill(firstUrl)));
    expect(result.success).toBe(true);
    expect(network.image).toHaveBeenCalledOnce();
    const sent = JSON.parse(network.inference.mock.calls[0][1].body);
    expect(sent.contents[0].parts.map(part => part.inlineData.data)).toEqual(Array(8).fill("iVBORw0KGgo="));
  });

  it("serializes typed Chat variants on Gemini with MIME from bytes, not a wildcard or URL extension", async () => {
    const body = imageBody();
    const parts = body.messages[0].content;
    parts[0].image_url = "  HTTPS://images.example/frame.jpg  ";
    parts[1].image_url.mime_type = "image/*";
    parts.push(
      { type: "input_image", image_url: secondUrl },
      { type: "image", source: { type: "url", url: secondUrl } },
      { file_data: { mime_type: "image/jpeg", file_uri: secondUrl } },
    );
    const original = structuredClone(body);
    const result = await dispatch(body);
    expect(result.success).toBe(true);
    const sent = JSON.parse(network.inference.mock.calls.at(-1)[1].body);
    expect(sent.contents.flatMap(item => item.parts).map(part => ({
      mime: part.inlineData.mimeType || part.inlineData.mime_type, data: part.inlineData.data,
    }))).toEqual(parts.map(() => ({ mime: "image/png", data: "iVBORw0KGgo=" })));
    expect(network.image).toHaveBeenCalledTimes(2);
    expect(body).toEqual(original);
  });

  it("keeps image-only and mixed Responses output bytes out of Gemini's result JSON", async () => {
    const ids = ["first", "second"];
    const body = { input: [
      { role: "user", content: "Compare" },
      ...ids.map(call_id => ({ type: "function_call", call_id, name: "view", arguments: "{}" })),
      { type: "function_call_output", call_id: ids[0], output: [{ type: "input_image", image_url: firstUrl }] },
      { type: "function_call_output", call_id: ids[1], output: [
        { type: "input_text", text: "Screenshot" }, { type: "input_image", image_url: firstUrl },
      ] },
    ] };
    await dispatch(body, undefined, { source: FORMATS.OPENAI_RESPONSES, model: "gemini-2.5-flash" });
    expect(network.image).toHaveBeenCalledOnce();
    const sent = JSON.parse(network.inference.mock.calls[0][1].body);
    const parts = sent.contents.flatMap(turn => turn.parts);
    const outputs = parts.filter(part => part.functionResponse).map(part => part.functionResponse);
    expect(outputs.map(part => part.id)).toEqual(ids);
    expect(outputs[1].response).toEqual({ result: "Screenshot" });
    expect(JSON.stringify(outputs)).not.toMatch(/base64|iVBOR|images[.]example/);
    expect(parts.filter(part => part.inlineData).map(part => part.inlineData.data)).toEqual(["iVBORw0KGgo=", "iVBORw0KGgo="]);
  });

  it.each([FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES])("keeps %s tool images typed under their Claude result, not in prose", async source => {
    network.inference.mockResolvedValueOnce(Response.json({ id: "msg-fixture", type: "message", role: "assistant",
      content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" }));
    const body = source === FORMATS.OPENAI ? { messages: [
      { role: "user", content: "Look" },
      { role: "assistant", content: null, tool_calls: [{ id: "capture", type: "function", function: { name: "view", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "capture", content: [
        { type: "text", text: "Screenshot" }, { type: "image_url", image_url: { url: firstUrl } },
      ] },
    ] } : { input: [
      { role: "user", content: "Look" },
      { type: "function_call", call_id: "capture", name: "view", arguments: "{}" },
      { type: "function_call_output", call_id: "capture", output: [
        { type: "input_text", text: "Screenshot" }, { type: "input_image", image_url: firstUrl },
      ] },
    ] };
    const original = structuredClone(body);
    await dispatch(body, undefined, { provider: "anthropic", model: "claude-sonnet-4-6", source });
    expect(network.image).toHaveBeenCalledOnce();
    const sent = JSON.parse(network.inference.mock.calls[0][1].body);
    expect(sent.messages.flatMap(message => message.content).find(part => part.type === "tool_result")).toMatchObject({
      tool_use_id: "capture", content: [
        { type: "text", text: "Screenshot" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
      ],
    });
    expect(body).toEqual(original);
  });

  it("retains user and tool occurrences as separate typed parts across the Antigravity Claude bridge", async () => {
    const body = { messages: [
      { role: "user", content: [{ type: "image_url", image_url: { url: firstUrl } }] },
      { role: "assistant", content: null, tool_calls: [{ id: "capture", type: "function", function: { name: "view", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "capture", content: [
        { type: "text", text: "Screenshot" }, { type: "image_url", image_url: { url: firstUrl } },
      ] },
    ] };
    network.inference.mockResolvedValueOnce(Response.json({ response: {
      candidates: [{ content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" }],
    } }));
    const outcome = await dispatch(body, undefined, { provider: "antigravity", model: "claude-sonnet-4-6" });
    expect(outcome.success, outcome.error).toBe(true);
    expect(network.image).toHaveBeenCalledOnce();
    const sent = JSON.parse(network.inference.mock.calls[0][1].body);
    const parts = sent.request.contents.flatMap(turn => turn.parts);
    const images = parts.filter(part => part.inlineData);
    expect(images.map(({ inlineData }) => inlineData.data)).toEqual(["iVBORw0KGgo=", "iVBORw0KGgo="]);
    const result = parts.find(part => part.functionResponse).functionResponse;
    expect(result).toMatchObject({ id: "capture", name: "view", response: { result: "Screenshot" } });
    expect(JSON.stringify(result.response)).not.toMatch(/base64|iVBOR|images[.]example/);
  });

  it("typed Responses output prefetch preserves literal tool JSON while inlining declared images", async () => {
    const ordinary = { image_url: firstUrl, content: [{ type: "input_image", image_url: secondUrl }] };
    const body = { input: [{ type: "function_call_output", call_id: "call_images", output: [
      { type: "input_text", text: JSON.stringify(ordinary) }, { type: "input_image", image_url: firstUrl },
    ] }] };
    expect(await prefetchRemoteImages(body, FORMATS.OPENAI_RESPONSES, FORMATS.GEMINI)).toBe(1);
    expect(body.input[0].output).toEqual([
      { type: "input_text", text: JSON.stringify(ordinary) }, { type: "input_image", image_url: inline },
    ]);
    expect(network.image).toHaveBeenCalledTimes(1);
  });
});
