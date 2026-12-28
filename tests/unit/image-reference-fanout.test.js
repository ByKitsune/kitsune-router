import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const net = vi.hoisted(() => ({ lookup: vi.fn(), image: vi.fn(), access: vi.fn(), post: vi.fn() }));
vi.mock("node:dns/promises", async original => ({ ...await original(), lookup: net.lookup }));
vi.mock("undici/index.js", async original => ({ ...await original(), fetch: net.image }));
vi.mock("open-sse/services/projectId.js", () => ({ verifyGoogleAccess: net.access, blockGoogleAccess: vi.fn() }));
vi.mock("open-sse/executors/index.js", () => ({ getExecutor: () => ({
  execute: async ({ body }) => ({ response: await net.post(body) }),
}) }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: async (_url, init) => net.post(JSON.parse(init.body)),
}));
vi.mock("open-sse/config/mediaConfig.js", async original => ({
  ...await original(), MAX_IMAGE_BYTES: 24, MAX_IMAGE_REFERENCE_BYTES: 40, MAX_IMAGE_RESPONSE_BYTES: 512,
}));

import { handleImageGenerationCore } from "open-sse/handlers/imageGenerationCore.js";
import { IMAGE_REFERENCE_CONCURRENCY, MAX_IMAGE_REFERENCES, IMAGE_RESPONSE_BODY_TIMEOUT_MS, MEDIA_ERROR_BODY_TIMEOUT_MS } from "open-sse/config/mediaConfig.js";
import { MAX_UPSTREAM_ERROR_BYTES } from "open-sse/utils/error.js";

const ag = "antigravity";
const cf = "cloudflare-ai";
const url = n => `https://images.example/${n}`;
const png = n => Buffer.from([137, 80, 78, 71, n]);
const jpeg = Buffer.from([255, 216, 255, 224]);
const output = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQWQAAAAASUVORK5CYII=";
const success = provider => provider === ag
  ? { candidates: [{ content: { parts: [{ inlineData: { data: output } }] } }] }
  : { result: { image: output } };

function generate(provider, body = {}, extra = {}) {
  return handleImageGenerationCore({
    modelInfo: { provider, model: provider === ag ? "gemini-3.1-flash-image" : "@cf/runwayml/stable-diffusion-v1-5-inpainting" },
    credentials: { apiKey: "synthetic-key", accessToken: "synthetic-access", providerSpecificData: { accountId: "synthetic-account" } },
    body: { prompt: "Draw a square", ...body }, ...extra,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  // The mask-wire fixture predates the Workers AI inpainting shutdown.
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-01T00:00:00Z"));
  net.lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  net.access.mockResolvedValue({ eligible: true, projectId: "synthetic-project" });
  net.post.mockImplementation(async body => Response.json(success(body.contents ? ag : cf)));
  vi.stubGlobal("fetch", () => { throw new Error("Unexpected direct image egress"); });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function gateDownloads(count) {
  const gates = Array.from({ length: count }, () => ({ started: Promise.withResolvers(), reply: Promise.withResolvers() }));
  net.image.mockImplementation((target, { signal }) => {
    const gate = gates[Number(new URL(target).pathname.slice(1))];
    gate.started.resolve(signal);
    signal.addEventListener("abort", () => gate.reply.reject(signal.reason), { once: true });
    return gate.reply.promise;
  });
  return gates;
}

describe("reference downloads before submission", () => {
  it("overlaps a bounded number after access, refills a released slot and preserves mixed reference order", async () => {
    const access = Promise.withResolvers();
    net.access.mockReturnValueOnce(access.promise);
    const count = IMAGE_REFERENCE_CONCURRENCY + 1;
    const gates = gateDownloads(count);
    const urls = gates.map((_, i) => url(i));
    const inline = `data:image/png;base64,${jpeg.toString("base64")}`;
    const pending = generate(ag, { images: [urls[0], inline], image: urls.slice(1) });
    expect(net.access).toHaveBeenCalledOnce();
    expect(net.lookup).not.toHaveBeenCalled();
    access.resolve({ eligible: true, projectId: "synthetic-project" });
    await Promise.all(gates.slice(0, -1).map(gate => gate.started.promise));
    expect(net.image.mock.calls.length).toBeGreaterThan(1);
    expect(net.lookup).toHaveBeenCalledTimes(IMAGE_REFERENCE_CONCURRENCY);
    gates[1].reply.resolve(new Response(png(1)));
    await gates.at(-1).started.promise;
    expect(net.post).not.toHaveBeenCalled();
    for (let i = count - 1; i >= 0; i--) if (i !== 1) gates[i].reply.resolve(new Response(png(i)));
    expect((await pending).success).toBe(true);
    expect(net.post).toHaveBeenCalledOnce();
    const parts = net.post.mock.calls[0][0].contents[0].parts;
    const expected = urls.map((_, i) => ({ mimeType: "image/png", data: png(i).toString("base64") }));
    expected.splice(1, 0, { mimeType: "image/jpeg", data: jpeg.toString("base64") });
    expect(parts.slice(0, -1).map(part => part.inlineData)).toEqual(expected);
    expect(parts.at(-1).text).toContain(`Use all ${expected.length} attached reference images`);
    for (const [, init] of net.image.mock.calls) {
      expect(init.redirect).toBe("manual");
      expect(init.dispatcher).toBeDefined();
    }
  });

  it.each(["codex", "gemini", "openai"])("refuses a combined %s edit exceeding the retained-image budget before submission", async provider => {
    const bytes = Buffer.concat([png(1), Buffer.alloc(16)]).toString("base64");
    const result = await generate(provider, { images: [bytes], image: bytes }, {
      modelInfo: { provider, model: provider === "gemini" ? "gemini-3.1-flash-image" : "gpt-image-2" },
    });
    expect(result.status).toBe(400);
    expect(await result.response.text()).toContain("size limit");
    expect(net.post).not.toHaveBeenCalled();
  });

  it("shares repeated reference downloads within one edit without changing occurrence order or sharing later attempts", async () => {
    const inputs = [url(0), url(0), url(1), url(0)];
    const gates = gateDownloads(2);
    const sent = generate(ag, { images: inputs });
    await Promise.all(gates.map(gate => gate.started.promise));
    expect(net.image).toHaveBeenCalledTimes(2);
    gates[1].reply.resolve(new Response(png(1)));
    gates[0].reply.resolve(new Response(png(0)));
    expect((await sent).success).toBe(true);
    const parts = net.post.mock.calls[0][0].contents[0].parts;
    expect(parts.slice(0, -1).map(part => part.inlineData.data)).toEqual([0, 0, 1, 0].map(i => png(i).toString("base64")));
    expect(inputs).toEqual([url(0), url(0), url(1), url(0)]);
    net.image.mockResolvedValueOnce(new Response(png(8)));
    expect((await generate(ag, { image: url(0) })).success).toBe(true);
    expect(net.image).toHaveBeenCalledTimes(3);
    expect(net.post.mock.calls[1][0].contents[0].parts[0].inlineData.data).toBe(png(8).toString("base64"));
  });

  it("charges every duplicate toward the decoded limit, including a separate mask slot", async () => {
    net.image.mockImplementation(async () => new Response(Buffer.concat([png(1), Buffer.alloc(16)])));
    const result = await generate(cf, { image: url(0), mask: url(0) });
    expect(result.status).toBe(400);
    expect(await result.response.text()).toContain("size limit");
    expect(net.image).toHaveBeenCalledOnce();
    expect(net.post).not.toHaveBeenCalled();
  });

  it.each([ag, cf])("does not submit %s after admission closes during an image download", async provider => {
    const [gate] = gateDownloads(1);
    let eligible = true;
    const pending = generate(provider, { image: url(0) }, { checkAdmission: async () => eligible });
    await gate.started.promise;
    eligible = false;
    gate.reply.resolve(new Response(png(0)));
    const result = await pending;
    expect(result).toMatchObject({ success: false, status: 503, localFailure: true });
    expect(net.post).not.toHaveBeenCalled();
  });

  it("prepares the Cloudflare mask concurrently without swapping image and mask bytes", async () => {
    const gates = gateDownloads(2);
    const pending = generate(cf, { image: url(0), maskImage: url(1) });
    await gates[1].started.promise;
    gates[1].reply.resolve(new Response(jpeg));
    expect(net.post).not.toHaveBeenCalled();
    gates[0].reply.resolve(new Response(png(0)));
    expect((await pending).success).toBe(true);
    expect(net.post).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      image: [...png(0)], image_b64: png(0).toString("base64"),
      mask: [...jpeg], mask_image: [...jpeg], mask_b64: jpeg.toString("base64"),
    }));
  });

  it.each([ag, cf])("refuses %s references before DNS on denied access or missing route", async provider => {
    net.access.mockResolvedValueOnce({ eligible: false, httpStatus: 403 });
    const extra = provider === cf ? { credentials: { apiKey: "synthetic" } } : {};
    expect((await generate(provider, { image: url(0) }, extra)).status).toBe(provider === ag ? 403 : 400);
    expect(net.lookup).not.toHaveBeenCalled();
    expect(net.post).not.toHaveBeenCalled();
  });

  it.each([ag, cf])("refuses %s remote references on a required proxy without direct downloads", async provider => {
    const result = await generate(provider, { image: url(0) }, { proxyOptions: { strictProxy: true } });
    expect(result).toMatchObject({ status: 502, localFailure: true });
    expect(net.lookup).not.toHaveBeenCalled();
    expect(net.post).not.toHaveBeenCalled();
  });

  it("rejects unsupported multipart references instead of spending a prompt-only submission", async () => {
    const result = await generate(cf, { image: url(0) }, {
      modelInfo: { provider: cf, model: "@cf/black-forest-labs/flux-2-dev" },
    });
    expect(result.status).toBe(400);
    expect(net.lookup).not.toHaveBeenCalled();
    expect(net.post).not.toHaveBeenCalled();
  });

  it("stops a blocked download on caller abort even if the transport delivers a late image", async () => {
    const started = Promise.withResolvers();
    const late = Promise.withResolvers();
    const caller = new AbortController();
    net.image.mockImplementationOnce((_url, { signal }) => { started.resolve(signal); return late.promise; });
    const pending = generate(cf, { image: url(0) }, { clientSignal: caller.signal });
    const signal = await started.promise;
    caller.abort(new Error("caller left"));
    try {
      expect((await pending).status).toBe(499);
      expect(signal.aborted).toBe(true);
    } finally {
      late.resolve(new Response(png(0)));
    }
    expect(net.post).not.toHaveBeenCalled();
  });

  it("bounds reference count before DNS and total retained bytes across downloads", async () => {
    const tooMany = await generate(ag, { images: Array(MAX_IMAGE_REFERENCES).fill(url(0)), image: url(1) });
    expect(tooMany.status).toBe(400);
    expect(net.lookup).not.toHaveBeenCalled();
    const bytes = Buffer.concat([png(1), Buffer.alloc(16)]);
    net.image.mockImplementation(async () => new Response(bytes));
    const tooLarge = await generate(ag, { images: [url(0), url(1)] });
    expect(tooLarge.status).toBe(400);
    expect(await tooLarge.response.text()).toContain("size limit");
    expect(net.post).not.toHaveBeenCalled();
  });
});

describe.each([ag, cf])("%s image lifecycle", provider => {
  it.each(["disconnect", "redirect"])("aborts sibling downloads and never submits on %s", async outcome => {
    const caller = new AbortController();
    const count = provider === ag ? IMAGE_REFERENCE_CONCURRENCY : 2;
    const gates = gateDownloads(count);
    const inputs = provider === ag ? { images: Array.from({ length: count + 1 }, (_, i) => url(i)) } : { image: url(0), mask: url(1) };
    const pending = generate(provider, inputs, { clientSignal: caller.signal });
    const signals = await Promise.all(gates.map(gate => gate.started.promise));
    if (outcome === "disconnect") caller.abort(new Error("client left"));
    else gates[1].reply.resolve(new Response(null, { status: 302, headers: { location: "http://127.0.0.1/private" } }));
    const result = await pending;
    expect(result.status).toBe(outcome === "disconnect" ? 499 : 400);
    expect(signals[0].aborted).toBe(true);
    expect(net.lookup).toHaveBeenCalledTimes(count);
    expect(net.image).toHaveBeenCalledTimes(count);
    expect(net.post).not.toHaveBeenCalled();
    expect(await result.response.text()).not.toMatch(/images\.example|127\.0\.0\.1|client left/);
  });

  it("accepts complete JSON at the exact limit and keeps measured usage once", async () => {
    const payload = { ...success(provider), usage: { input_tokens: 2, output_tokens: 5 } };
    net.post.mockResolvedValueOnce(new Response(JSON.stringify(payload).padEnd(512)));
    const onUsage = vi.fn();
    const result = await generate(provider, {}, { onUsage });
    expect((await result.response.json()).data).toEqual([{ b64_json: output }]);
    expect(onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt_tokens: 2, completion_tokens: 5 }), { status: "success" });
    expect(net.post).toHaveBeenCalledOnce();
  });

  it("keeps a complete pre-work rejection eligible for fallback without exposing credentials", async () => {
    const error = { error: { message: "Rate limit exceeded; Bearer SYNTHETIC_CANARY" } };
    net.post.mockResolvedValueOnce(new Response(JSON.stringify(error).padEnd(MAX_UPSTREAM_ERROR_BYTES), { status: 429 }));
    const result = await generate(provider);
    expect(result).toMatchObject({ status: 429, allowAccountFallback: true });
    const message = (await result.response.json()).error.message;
    expect(message).toContain("Rate limit exceeded");
    expect(message).not.toContain("SYNTHETIC_CANARY");
    expect(net.post).toHaveBeenCalledOnce();
  });

  it.each([200, 429])("rejects oversized HTTP %s including a valid JSON prefix without replay", async status => {
    const limit = status === 200 ? 512 : MAX_UPSTREAM_ERROR_BYTES;
    const cancel = vi.fn(() => new Promise(() => {}));
    const response = new Response(new ReadableStream({ start(stream) {
      const prefix = { ...success(provider), usage: { input_tokens: 2, output_tokens: 5 } };
      stream.enqueue(Buffer.from(JSON.stringify(prefix).padEnd(limit)));
      stream.enqueue(Uint8Array.of(32));
    }, cancel }), { status });
    net.post.mockResolvedValueOnce(response);
    const onUsage = vi.fn();
    const result = await generate(provider, {}, { onUsage });
    expect(result).toMatchObject({ success: false, status: status === 200 ? 502 : 429, allowAccountFallback: false });
    expect(cancel).toHaveBeenCalledOnce();
    expect(response.body.locked).toBe(false);
    expect(onUsage).not.toHaveBeenCalled();
    expect(net.post).toHaveBeenCalledOnce();
  });

  it.each([200, 429])("does not mistake cancellation of a stalled HTTP %s body for EOF", async status => {
    vi.useFakeTimers({ now: new Date("2026-11-01T00:00:00Z") });
    const cancel = vi.fn(() => new Promise(() => {}));
    const prefix = status === 200 ? success(provider) : { error: { message: "rate limit" } };
    net.post.mockResolvedValueOnce(new Response(new ReadableStream({ start(stream) {
      stream.enqueue(Buffer.from(JSON.stringify(prefix)));
    }, cancel }), { status }));
    const pending = generate(provider);
    await vi.advanceTimersByTimeAsync(status === 200 ? IMAGE_RESPONSE_BODY_TIMEOUT_MS : MEDIA_ERROR_BODY_TIMEOUT_MS);
    const result = await pending;
    expect(result.status).toBe(status === 200 ? 408 : 429);
    expect(result.allowAccountFallback).not.toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
    expect(net.post).toHaveBeenCalledOnce();
  });

  it("hides malformed JSON fragments and does not repeat accepted work", async () => {
    net.post.mockResolvedValueOnce(new Response('{"private":"SYNTHETIC_CANARY",invalid}'));
    const result = await generate(provider);
    expect(result).toMatchObject({ status: 502, allowAccountFallback: false });
    expect(await result.response.text()).not.toContain("SYNTHETIC_CANARY");
    expect(net.post).toHaveBeenCalledOnce();
  });
});

it.each(["declared", "streamed"])("rejects %s Cloudflare binary overflow before reporting success", async mode => {
  const cancel = vi.fn(() => new Promise(() => {}));
  const headers = { "content-type": "image/png" };
  if (mode === "declared") headers["content-length"] = "513";
  const response = new Response(new ReadableStream({
    start(stream) { stream.enqueue(Buffer.alloc(512)); stream.enqueue(Uint8Array.of(1)); }, cancel,
  }), { headers });
  net.post.mockResolvedValueOnce(response);
  const result = await generate(cf);
  expect(result).toMatchObject({ status: 502, allowAccountFallback: false });
  expect(cancel).toHaveBeenCalledOnce();
  expect(response.body.locked).toBe(false);
  expect(net.post).toHaveBeenCalledOnce();
});

it("retains bare Cloudflare JSON and exact binary bytes but rejects an incomplete binary response", async () => {
  net.post.mockResolvedValueOnce(Response.json(output));
  expect((await (await generate(cf)).response.json()).data).toEqual([{ b64_json: output }]);
  const bytes = Buffer.concat([jpeg, Buffer.alloc(512 - jpeg.length)]);
  for (const length of [512, 511]) {
    net.post.mockResolvedValueOnce(new Response(bytes.subarray(0, length), { headers: { "content-type": "image/jpeg", "content-length": "512" } }));
    const result = await generate(cf);
    if (length === 512) expect((await result.response.json()).data).toEqual([{ b64_json: bytes.toString("base64") }]);
    else expect(result).toMatchObject({ status: 502, allowAccountFallback: false });
  }
  expect(net.post).toHaveBeenCalledTimes(3);
});
