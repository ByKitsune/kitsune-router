import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Request as UndiciRequest } from "undici/index.js";

const io = vi.hoisted(() => ({
  post: vi.fn(), select: vi.fn(), refresh: vi.fn(), valid: vi.fn(), required: false,
  mark: vi.fn(), clear: vi.fn(), usage: vi.fn(), access: vi.fn(), execute: vi.fn(),
  loadImage: vi.fn(), combo: null,
}));
vi.mock("@/lib/localDb", () => ({ getSettings: async () => ({}), isApiKeyRequired: () => io.required }));
vi.mock("@/lib/usageDb.js", () => ({ enqueueRequestUsage: io.usage }));
vi.mock("@/sse/services/auth.js", () => ({
  extractApiKey: request => request.headers.get("x-api-key"), isValidApiKey: io.valid,
  getProviderCredentials: io.select, markAccountUnavailable: io.mark, clearAccountError: io.clear,
}));
vi.mock("@/sse/services/model.js", () => ({
  getComboModels: async () => io.combo,
  getModelInfo: async name => ({ provider: name.split("/")[0], model: name.slice(name.indexOf("/") + 1) }),
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({ checkAndRefreshToken: io.refresh, updateProviderCredentials: vi.fn() }));
vi.mock("open-sse/services/projectId.js", () => ({ verifyGoogleAccess: io.access, blockGoogleAccess: vi.fn() }));
vi.mock("open-sse/executors/index.js", () => ({ getExecutor: () => ({ noAuth: true, execute: io.execute }) }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.post }));
vi.mock("open-sse/translator/concerns/image.js", async original => ({ ...await original(), fetchImageAsBase64: io.loadImage }));

import { POST as edit, OPTIONS } from "@/app/api/v1/images/edits/route.js";
import { POST as generate } from "@/app/api/v1/images/generations/route.js";
import { handleImageGenerationCore } from "open-sse/handlers/imageGenerationCore.js";
import * as imageHelpers from "open-sse/handlers/imageProviders/_base.js";
import { MAX_IMAGE_REFERENCES, IMAGE_REFERENCE_CONCURRENCY } from "open-sse/config/mediaConfig.js";
import { REQUEST_BODY_LIMITS } from "@/shared/constants/requestBodyConfig.js";
import { resetRateLimiter } from "@/lib/rateLimit/v1Limiter.js";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQWQAAAAASUVORK5CYII=";
const jpeg = Buffer.from("ffd8ffe000104a46494600010101", "hex").toString("base64");
const pngUrl = `data:image/png;base64,${png}`;
const jpegUrl = `data:image/jpeg;base64,${jpeg}`;
const model = "codex/gpt-image-2";
const prompt = "Combine the references";
const measured = { input_tokens: 3, output_tokens: 5, total_tokens: 8 };
const image = { created: 1, data: [{ b64_json: png }], usage: measured };
const googleImage = { candidates: [{ content: { parts: [{ inline_data: { mime_type: "image/png", data: png } }] } }],
  usage_metadata: { prompt_token_count: 3, candidates_token_count: 5, total_token_count: 8 } };
const account = { connectionId: "synthetic-id", accessToken: "synthetic-credential", providerSpecificData: { accountId: "synthetic-account" } };
const request = (body, path = "edits", headers = {}) => new Request(`http://localhost/v1/images/${path}`, {
  method: "POST", body: body instanceof FormData ? body : JSON.stringify(body), headers,
});
const outbound = index => JSON.parse(io.post.mock.calls[index][1].body);
const file = base64 => new Blob([Buffer.from(base64, "base64")], { type: "application/octet-stream" });

beforeEach(() => {
  vi.resetAllMocks();
  resetRateLimiter();
  io.required = false;
  io.combo = null;
  io.select.mockResolvedValue(account);
  io.refresh.mockImplementation(async (_provider, selected) => selected);
  io.usage.mockResolvedValue({ accepted: true });
  io.mark.mockResolvedValue({ shouldFallback: true });
  io.access.mockResolvedValue({ eligible: true, projectId: "synthetic-project" });
  io.post.mockImplementation(async () => Response.json(image));
  vi.stubGlobal("fetch", () => { throw new Error("Unexpected unguarded fetch"); });
});
afterEach(() => { resetRateLimiter(); vi.unstubAllGlobals(); });

describe("OpenAI-compatible edit admission and wire translation", () => {
  it("authenticates before reading any upload and uses ordinary OPTIONS and rate controls", async () => {
    io.required = true;
    const form = new FormData();
    form.append("image", file(png), "input.png");
    const denied = request(form);
    expect((await edit(denied)).status).toBe(401);
    expect(denied.bodyUsed).toBe(false);
    expect(io.select).not.toHaveBeenCalled();
    expect((await OPTIONS()).headers.get("access-control-allow-methods")).toContain("POST");
    io.valid.mockResolvedValue(true);
    const res = await edit(request({ model, prompt }, "edits", { "x-api-key": "synthetic-client" }));
    expect(res.status).toBe(400);
    expect(res.headers.has("x-ratelimit-remaining")).toBe(true);
    expect(io.select).not.toHaveBeenCalled();
    expect(io.post).not.toHaveBeenCalled();
  });

  it("carries ordered SDK uploads through a Codex JSON edit and reports exact usage once in a streamed reply", async () => {
    const form = new FormData();
    form.append("model", model);
    form.append("prompt", prompt);
    form.append("image[]", file(png), "first.png");
    form.append("image", file(jpeg), "second.jpg");
    form.append("size", "auto");
    form.append("quality", "auto");
    form.append("n", "1");
    form.append("stream", "true");
    const response = await edit(request(form));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(io.post.mock.calls[0][0]).toBe("https://chatgpt.com/backend-api/codex/images/edits");
    expect(outbound(0)).toEqual({ model: "gpt-image-2", prompt, n: 1, size: "auto", quality: "auto",
      images: [{ image_url: pngUrl }, { image_url: jpegUrl }] });
    expect(await response.text()).toBe(`event: done\ndata: ${JSON.stringify(image)}\n\n`);
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: "success", endpoint: "/v1/images/edits", connectionId: account.connectionId,
      tokens: expect.objectContaining({ prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 }),
    }));
    expect(io.clear).toHaveBeenCalledOnce();
    expect(io.mark).not.toHaveBeenCalled();
  });

  it("accepts a multi-megabyte base64 reference under the existing JSON route budget", async () => {
    const bytes = Buffer.alloc(1500 * 1024);
    bytes.set(Buffer.from(png, "base64"));
    const input = `data:image/png;base64,${bytes.toString("base64")}`;
    const response = await generate(request({ model, prompt, image: input }, "generations"));
    expect(response.status).toBe(200);
    expect(outbound(0).images[0].image_url).toBe(input);
    expect(io.post.mock.calls[0][0]).toMatch(/\/images\/edits$/);
  });

  it("forwards an OpenAI native JSON mask while treating null SDK fields as omitted", async () => {
    const native = { model: "openai/gpt-image-2", prompt, images: [{ image_url: pngUrl, file_id: null }] };
    for (const mask of [{ image_url: pngUrl, file_id: null }, { image_url: null, file_id: null }]) {
      const reply = await edit(request({ ...native, mask }));
      expect(reply.status).toBe(200);
    }
    expect(io.post.mock.calls.map(([url]) => url)).toEqual(Array(2).fill("https://api.openai.com/v1/images/edits"));
    expect(outbound(0)).toEqual({ model: "gpt-image-2", prompt, n: 1, size: "auto", images: [{ image_url: pngUrl }], mask: { image_url: pngUrl } });
    expect(outbound(1)).not.toHaveProperty("mask");
    expect((await edit(request({ ...native, mask: { file_id: "file-unsupported" } }))).status).toBe(400);
    expect(io.post).toHaveBeenCalledTimes(2);
  });

  it("uses the selected provider, not a shared model ID, for the Gemini and compatible JSON protocols", async () => {
    const id = "gemini-nano-banana-3";
    io.post.mockResolvedValueOnce(Response.json(googleImage)).mockResolvedValueOnce(Response.json(image));
    const mixed = { model: `gemini/${id}`, prompt, images: [{ image_url: pngUrl }], image: [jpeg, png] };
    const result = await edit(request(mixed));
    expect((await result.json()).data).toEqual(image.data);
    expect(io.post.mock.calls[0][0]).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${id}:generateContent`);
    expect(outbound(0).contents[0].parts).toEqual([
      { inlineData: { mimeType: "image/png", data: png } }, { inlineData: { mimeType: "image/jpeg", data: jpeg } },
      { inlineData: { mimeType: "image/png", data: png } }, { text: prompt },
    ]);
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tokens: expect.objectContaining({ prompt_tokens: 3, completion_tokens: 5 }),
    }));
    const response = await generate(request({ model: `openai/${id}`, prompt }, "generations"));
    expect((await response.json()).data).toEqual(image.data);
    expect(io.post.mock.calls[1][0]).toBe("https://api.openai.com/v1/images/generations");
    expect(outbound(1)).toEqual({ model: id, prompt, n: 1, size: "1024x1024" });
  });

  it("accepts typed Google references through the gated Antigravity image executor without mutating input", async () => {
    io.execute.mockResolvedValue({ response: Response.json(googleImage) });
    const body = { prompt, images: [{ image_url: pngUrl }], image: [jpeg] };
    const original = structuredClone(body);
    const result = await handleImageGenerationCore({ modelInfo: { provider: "antigravity", model: "gemini-3.1-flash-image" }, body, credentials: account });
    expect(result.success).toBe(true);
    expect(io.execute.mock.calls[0][0].body.contents[0].parts.slice(0, 2)).toEqual([
      { inlineData: { mimeType: "image/png", data: png } }, { inlineData: { mimeType: "image/jpeg", data: jpeg } },
    ]);
    expect(body).toEqual(original);
  });

  it.each([
    ["gemini/gemini-nano-banana-3", { images: [pngUrl, "https://example.invalid/private"] }],
    ["gemini/gemini-nano-banana-3", { image: [pngUrl, "data:image/png;base64,bm90LWltYWdl"] }],
    ["antigravity/gemini-3.1-flash-image", { images: Array(MAX_IMAGE_REFERENCES + 1).fill(pngUrl) }],
    ["antigravity/gemini-3.1-flash-image", { image: ["https://example.invalid/photo", false] }],
    ["antigravity/gemini-nano-banana-3", { image: pngUrl }],
    ["fal-ai/fal-image", { image: "not an image" }],
    ["nanobanana/nanobanana-flash", { images: ["https://example.invalid/image", "file:///private"] }],
    [model, { image: pngUrl, mask: pngUrl }], [model, { images: [] }],
    [model, { image: { file_id: "file-one", image_url: pngUrl } }],
    [model, { image_url: pngUrl, image: jpeg }], [model, { reference_images: [pngUrl] }],
    ["openai/unsupported-edit-model", { image: pngUrl }], ["sdwebui/sdxl-base", { image: pngUrl }],
    ["cloudflare-ai/@cf/black-forest-labs/flux-2-klein-9b", { images: [pngUrl] }],
    ["cloudflare-ai/@cf/runwayml/stable-diffusion-v1-5-img2img", { image: pngUrl, mask: pngUrl }],
    ["fal-ai/fal-image", { image: [pngUrl, jpegUrl] }],
  ])("rejects invalid or unsupported %s edits without a paid prompt-only request %#", async (route, input) => {
    io.combo = [route, model];
    const response = await generate(request({ model: "image-combo", prompt, ...input }, "generations"));
    expect(response.status).toBe(400);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(io.post).not.toHaveBeenCalled();
    expect(io.loadImage).not.toHaveBeenCalled();
    expect(io.access).not.toHaveBeenCalled();
    expect(io.execute).not.toHaveBeenCalled();
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.usage).not.toHaveBeenCalled();
  });

  it("enforces upload bounds, file signatures and duplicate fields before account selection", async () => {
    const form = new FormData();
    form.append("model", model);
    form.append("prompt", prompt);
    form.append("image", new Blob(["text disguised as an image"], { type: "image/png" }), "photo.png");
    expect((await edit(request(form))).status).toBe(400);
    form.set("image", file(png), "photo.png");
    form.append("prompt", "second prompt");
    expect((await edit(request(form))).status).toBe(400);
    expect((await edit(request(form, "edits", { "content-length": String(REQUEST_BODY_LIMITS.maxWireBytes + 1) }))).status).toBe(413);
    expect(io.select).not.toHaveBeenCalled();
    expect(io.post).not.toHaveBeenCalled();
  });

  it("bounds parallel Codex downloads, admits the next slot on completion and preserves the wire order", async () => {
    const gates = Array.from({ length: IMAGE_REFERENCE_CONCURRENCY + 1 }, () => ({ started: Promise.withResolvers(), result: Promise.withResolvers() }));
    io.loadImage.mockImplementation(url => {
      const gate = gates[Number(url.slice(-1))];
      gate.started.resolve();
      return gate.result.promise;
    });
    const images = gates.map((_, i) => `https://image.example/${i}`);
    const pending = edit(request({ model, prompt, images, image: { file_id: "file-end" } }));
    await Promise.all(gates.slice(0, -1).map(gate => gate.started.promise));
    expect(io.loadImage).toHaveBeenCalledTimes(IMAGE_REFERENCE_CONCURRENCY);
    gates[1].result.resolve({ url: jpegUrl });
    await gates.at(-1).started.promise;
    expect(io.post).not.toHaveBeenCalled();
    for (const gate of gates) gate.result.resolve({ url: pngUrl });
    expect((await pending).status).toBe(200);
    expect(outbound(0).images).toEqual([...images.map((_, i) => ({ image_url: i === 1 ? jpegUrl : pngUrl })), { file_id: "file-end" }]);
  });
});

describe("the selected image model and account own the complete attempt", () => {
  it.each([
    "codex/gpt-5.6-sol-image", "codex/gpt-6.2-luna-image", "codex/gpt-90-made-up-image",
    "antigravity/gemini-2.5-flash", "antigravity/made-up-image", "antigravity/gemini-nano-banana-3",
    "runwayml/gen4_turbo", "nanobanana/nanobanana-pro", "nanobanana/unknown",
  ])("never substitutes a different model or type of job for %s", async route => {
    io.combo = [route, model];
    const response = await generate(request({ model: "image-combo", prompt }, "generations"));
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("model_not_supported");
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(io.select).toHaveBeenCalledOnce();
    expect(io.access).not.toHaveBeenCalled();
    expect(io.execute).not.toHaveBeenCalled();
    expect(io.post).not.toHaveBeenCalled();
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.usage).not.toHaveBeenCalled();
  });

  it("sends the resolved native model, not a client alias or a text bridge model", async () => {
    io.combo = ["codex/gpt-image-2.6-flare", "openai/gpt-image-2"];
    const response = await edit(request({ model: "image-combo", prompt, image: pngUrl, size: "1024x1536", background: "transparent", output_format: "png" }));
    expect(response.status).toBe(200);
    expect(io.post).toHaveBeenCalledOnce();
    expect(io.post.mock.calls[0][0]).toMatch(/\/codex\/images\/edits$/);
    expect(outbound(0)).toEqual({
      model: "gpt-image-2.6-flare", prompt, n: 1, images: [{ image_url: pngUrl }],
      size: "1024x1536", background: "transparent", output_format: "png",
    });
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: "gpt-image-2.6-flare", status: "success" }));
  });

  it("uses one aspect suffix for a gated image request and verifies the actual base model", async () => {
    const route = "antigravity/gemini-3.1-flash-image-3x4";
    io.execute.mockResolvedValueOnce({ response: Response.json(googleImage) });
    const res = await edit(request({ model: route, prompt, image: pngUrl, size: "768x1024" }));
    expect(res.status).toBe(200);
    expect(io.access.mock.calls[0][0].model).toBe("gemini-3.1-flash-image");
    expect(io.execute.mock.calls[0][0]).toMatchObject({ model: "gemini-3.1-flash-image-3x4", stream: false });
    for (const aspect_ratio of ["1:1", "0:0", "4x3-extra"]) {
      expect((await edit(request({ model: route, prompt, image: pngUrl, aspect_ratio }))).status).toBe(400);
    }
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.access).toHaveBeenCalledOnce();
  });

  it.each(["cloudflare-ai/@cf/runwayml/stable-diffusion-v1-5-inpainting", "openai/dall-e-3"])(
    "does not spend a request or advance the combo for a retired %s", async route => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-28T00:00:00Z") });
      try {
        io.combo = [route, model];
        const response = await generate(request({ model: "retired-combo", prompt }, "generations"));
        expect(response.status).toBe(410);
        expect((await response.json()).error.code).toBe("model_retired");
        expect(response.headers.get("x-should-retry")).toBe("false");
        expect(io.select).not.toHaveBeenCalled();
        expect(io.post).not.toHaveBeenCalled();
        expect(io.usage).not.toHaveBeenCalled();
      } finally { vi.useRealTimers(); }
    });

  it("authenticates before retiring Stability image routes and never sends or re-routes a retired request", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-12T00:00:00Z"));
      io.required = true;
      const noKey = request({ model: "stability-ai/stable-image-core", prompt }, "generations");
      expect((await generate(noKey)).status).toBe(401);
      expect(noKey.bodyUsed).toBe(false);
      io.valid.mockResolvedValue(true);
      for (const id of ["stable-image-core", "stable-image-ultra", "sd3.5-large", "sd3.5-large-turbo", "sd3.5-medium", "custom"]) {
        io.combo = [`stability-ai/${id}`, model];
        const res = await generate(request({ model: "retired-combo", prompt }, "generations", { "x-api-key": "synthetic" }));
        expect(res.status).toBe(410);
        expect(res.headers.get("x-should-retry")).toBe("false");
        expect((await res.json()).error.code).toBe("model_retired");
        const result = await handleImageGenerationCore({ body: { prompt }, modelInfo: { provider: "stability-ai", model: id }, credentials: account });
        expect(result).toMatchObject({ success: false, status: 410, allowAccountFallback: false });
        expect((await result.response.json()).error.code).toBe("model_retired");
      }
      expect(io.select).not.toHaveBeenCalled();
      expect(io.post).not.toHaveBeenCalled();
      expect(io.usage).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it.each([
    ["openai/gpt-image-2", { mask: jpegUrl }],
    ["openai/gpt-image-2", { mask: { image_url: pngUrl, file_id: "file-unsupported" } }],
    ["fal-ai/fal-ai/flux/schnell", {}], ["black-forest-labs/flux-dev", {}],
    ["xai/grok-imagine-image-2.0", { mask: pngUrl }], ["xai/grok-imagine-image-2.0", { image: [pngUrl, pngUrl] }],
    [model, { response_format: "url" }], [model, { output_compression: 55 }],
    ["gemini/gemini-nano-banana-3", { n: 2 }], ["gemini/gemini-nano-banana-3", { stream: true }],
  ])("rejects unsupported or conflicting %s edit controls before a POST %#", async (route, extra) => {
    expect((await edit(request({ model: route, prompt, image: pngUrl, ...extra }))).status).toBe(400);
    expect(io.post).not.toHaveBeenCalled();
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.usage).not.toHaveBeenCalled();
  });
});

describe("xAI image requests and measured charges", () => {
  const id = "grok-imagine-image-2.0";
  const route = `xai/${id}`;
  it.each(["generation", "JSON edit", "multipart edit"])("keeps quality, ratio and native image inputs on a %s", async operation => {
    const size = operation === "generation" ? "20:9" : "9:20";
    const fields = { model: route, prompt, quality: " medium ", resolution: "1k", size, response_format: "b64_json" };
    let body = fields;
    if (operation === "multipart edit") {
      body = new FormData();
      for (const [key, value] of Object.entries(fields)) body.append(key, value);
      body.append("image", file(png), "source.png");
    } else if (operation === "JSON edit") body = { ...fields, image: { type: "image_url", url: pngUrl } };
    const generation = operation === "generation";
    const charge = { cost_in_usd_ticks: 700_000_000, debug: "private accounting details" };
    io.post.mockResolvedValueOnce(Response.json({ ...image, usage: charge }));
    const reply = generation ? await generate(request(body, "generations")) : await edit(request(body));
    expect(reply.status).toBe(200);
    expect(io.post.mock.calls[0][0]).toBe(`https://api.x.ai/v1/images/${generation ? "generations" : "edits"}`);
    expect(outbound(0)).toEqual({
      model: id, prompt, n: 1, quality: "medium", resolution: "1k", aspect_ratio: size, response_format: "b64_json",
      ...(!generation && { image: { type: "image_url", url: pngUrl } }),
    });
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: "success", provider: "xai", model: id, tokens: { cost_in_usd_ticks: 700_000_000, cost: 0.07, token_counts_missing: true },
    }));
  });

  it.each([200, 429])("retains the actual charge after HTTP %i fails without disclosing an error's private receipt", async status => {
    const usage = { cost_in_usd_ticks: 400_000_000, input_tokens: null, output_tokens: null, debug: "private receipt" };
    io.post.mockResolvedValueOnce(Response.json({ error: { code: "invalid_value", message: "Invalid parameter", usage } }, { status }));
    const response = await generate(request({ model: route, prompt }, "generations"));
    expect(response.status).toBe(status === 200 ? 400 : 429);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.text()).not.toContain("private receipt");
    expect(io.post).toHaveBeenCalledOnce();
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: "error", tokens: { cost: 0.04, cost_in_usd_ticks: 400_000_000, token_counts_missing: true },
    }));
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.mark).not.toHaveBeenCalled();
  });
});

describe("images are completed artifacts rather than draft or error frames", () => {
  it.each(["gemini/gemini-nano-banana-3", "antigravity/gemini-3.1-flash-image"])("filters thought drafts and non-image parts on %s", async route => {
    const payload = { ...googleImage, candidates: [{ content: { parts: [
      { thought: true, inlineData: { mimeType: "image/jpeg", data: jpeg } },
      { inlineData: { mimeType: "audio/wav", data: jpeg } },
      { inline_data: { mime_type: "image/png", data: png } },
    ] } }] };
    if (route.startsWith("antigravity/")) io.execute.mockResolvedValueOnce({ response: Response.json({ response: payload }) });
    else io.post.mockResolvedValueOnce(Response.json(payload));
    const options = route.startsWith("gemini/") ? { resolution: "2k" } : {};
    const res = await generate(request({ model: route, prompt, size: "768x1024", ...options }, "generations"));
    expect((await res.json()).data).toEqual([{ b64_json: png }]);
    if (route.startsWith("gemini/")) expect(outbound(0).generationConfig.imageConfig).toEqual({ aspectRatio: "3:4", imageSize: "2K" });
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "success" }));
  });

  it.each([
    [{ promptFeedback: { blockReason: "SAFETY" } }, 400, "upstream_request_blocked"],
    [{ candidates: [{ finishReason: "IMAGE_SAFETY", content: { parts: [{ inlineData: { data: png } }] } }] }, 400, "content_filter"],
    [{ candidates: [{ content: { parts: [{ thought: true, inlineData: { data: png } }] } }] }, 502, "image_not_returned"],
    [{ error: { code: 400, status: "INVALID_ARGUMENT", message: "Unsupported parameter" } }, 400, "400"],
  ])("rejects a blocked, failed or draft-only Google response %#", async (value, status, code) => {
    io.post.mockResolvedValueOnce(Response.json({ ...value, usageMetadata: {
      promptTokenCount: 3, toolUsePromptTokenCount: 1, thoughtsTokenCount: 2, candidatesTokenCount: 5, totalTokenCount: 11,
    } }));
    const res = await generate(request({ model: "gemini/gemini-nano-banana-3", prompt }, "generations"));
    expect(res.status).toBe(status);
    expect((await res.json()).error.code).toBe(code);
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: "error", tokens: expect.objectContaining({ prompt_tokens: 4, completion_tokens: 7, total_tokens: 11, reasoning_tokens: 2 }),
    }));
    if (status === 400) expect(io.mark).not.toHaveBeenCalled();
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.post).toHaveBeenCalledOnce();
  });

  it.each([
    { data: [{ b64_json: "dW51c2FibGUgcGxhaW4gdGV4dA==" }] },
    { data: [{ url: "data:text/plain,not an image" }] },
    { data: [{ url: "not an URL" }] }, { data: [{ url: "https://user:pass@example.invalid/output" }] },
    { data: [{ b64_json: png, url: "https://example.invalid/output.png" }] },
    { data: [{ b64_json: png }, { b64_json: png }] },
    { data: [{ b64_json: png, generation_id: "same" }, { b64_json: jpeg, generation_id: "same" }] },
    { data: [{ b64_json: png, status: "failed" }] },
    { ...image, status: "incomplete" }, { ...image, response: { status: "failed" } },
  ])("rejects an invalid or duplicate native result with a measured partial split %#", async value => {
    io.post.mockResolvedValueOnce(Response.json({ ...value, usage: { input_tokens: 3, total_tokens: 8 } }));
    const response = await generate(request({ model: "openai/gpt-image-2", prompt }, "generations"));
    expect(response.status).toBe(502);
    expect((await response.json()).error.code).toBe("image_not_returned");
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.post).toHaveBeenCalledOnce();
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: "error", tokens: expect.objectContaining({ token_counts_partial: true, prompt_tokens: 3, total_tokens: 8 }),
    }));
    expect(io.usage.mock.calls[0][0].tokens).not.toHaveProperty("completion_tokens");
  });

  it.each([
    ["svg", "PHN2Zy8+"], ["gif", "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="],
  ])("retains supported %s output as encoded JSON data only", async (output_format, b64_json) => {
    const body = { model: "openai/gpt-image-2.6-flare", prompt, output_format };
    io.post.mockResolvedValueOnce(Response.json({ created: 1, data: [{ b64_json }] }));
    const response = await generate(request(body, "generations"));
    expect((await response.json()).data).toEqual([{ b64_json }]);
    expect(outbound(0).output_format).toBe(output_format);
    if (output_format === "svg") {
      expect((await generate(request(body, "generations?response_format=binary"))).status).toBe(400);
      expect(io.post).toHaveBeenCalledOnce();
    }
  });

  it("does not replace explicitly measured zero totals with missing counters", async () => {
    io.post.mockResolvedValueOnce(Response.json({ ...image, usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } }));
    expect((await generate(request({ model, prompt }, "generations"))).status).toBe(200);
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: "success", tokens: expect.objectContaining({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }),
    }));
    expect(io.usage.mock.calls[0][0].tokens).not.toHaveProperty("token_counts_missing");
  });

  it.each(["JSON", "raw JPEG", "octet-stream"])("labels a Cloudflare %s response by its bytes, not the claimed PNG type", async mode => {
    const bytes = Buffer.from(jpeg, "base64");
    io.post.mockResolvedValueOnce(mode === "JSON" ? Response.json({ success: true, result: { image: jpeg } })
      : new Response(bytes, { headers: { "content-type": mode === "raw JPEG" ? "image/png" : "application/octet-stream" } }));
    const response = await generate(request({
      model: "cloudflare-ai/@cf/black-forest-labs/flux-1-schnell", prompt, size: "1024x1024", steps: 4, seed: 0,
    }, "generations?response_format=binary"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("content-disposition")).toContain("image.jpg");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    expect(outbound(0)).toEqual({ prompt, steps: 4, seed: 0 });
  });
});

describe("the poll and optional result GET belong to the paid submission", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(imageHelpers, "sleep").mockImplementation(ms => new Promise(resolve => setTimeout(resolve, ms)));
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it("preserves a typed end-of-job rejection with the observed charge and never starts the next combo member", async () => {
    io.combo = ["fal-ai/fal-ai/flux/dev", model];
    io.post.mockResolvedValueOnce(Response.json({
      status_url: "https://queue.fal.run/status", response_url: "https://queue.fal.run/result",
    })).mockResolvedValueOnce(Response.json({ status: "COMPLETED", usage: measured }))
      .mockResolvedValueOnce(Response.json({ error: { message: "Unsupported parameter", code: "unsupported_parameter", param: "size" } }, { status: 422 }));
    const pending = generate(request({ model: "image-combo", prompt }, "generations"));
    await vi.advanceTimersByTimeAsync(imageHelpers.POLL_INTERVAL_MS);
    const response = await pending;
    expect(response.status).toBe(422);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error).toMatchObject({ code: "unsupported_parameter", param: "size" });
    expect(io.post.mock.calls.map(([, init]) => init.method ?? "GET")).toEqual(["POST", "GET", "GET"]);
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining({ total_tokens: 8 }) }));
  });

  it("does not return the original input instead of the generated asset", async () => {
    io.post.mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: "job" } }))
      .mockResolvedValueOnce(Response.json({ data: { successFlag: 1, response: { originImageUrl: "https://example.invalid/input" }, usage: measured } }));
    const pending = edit(request({ model: "nanobanana/nanobanana-flash", prompt, image: pngUrl }));
    await vi.advanceTimersByTimeAsync(imageHelpers.POLL_INTERVAL_MS);
    const response = await pending;
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("example.invalid/input");
    expect(io.post).toHaveBeenCalledTimes(2);
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error" }));
  });

  it("interrupts an outstanding poll at the poll deadline and cancels a late body", async () => {
    const late = Promise.withResolvers();
    io.post.mockResolvedValueOnce(Response.json({ id: "job", usage: measured })).mockReturnValueOnce(late.promise);
    const pending = generate(request({ model: "runwayml/gen4_image", prompt, size: "1920x1080" }, "generations?response_format=binary"));
    await vi.advanceTimersByTimeAsync(imageHelpers.POLL_TIMEOUT_MS);
    const response = await pending;
    expect(response.status).toBe(504);
    expect((await response.json()).error.code).toBe("upstream_timeout");
    expect(io.post.mock.calls[0][0]).toMatch(/\/text_to_image$/);
    expect(outbound(0)).toMatchObject({ model: "gen4_image", ratio: "1920:1080" });
    expect(io.post.mock.calls[1][1].signal.aborted).toBe(true);
    const cancel = vi.fn();
    late.resolve(new Response(new ReadableStream({ cancel })));
    await vi.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalledOnce();
    expect(io.post).toHaveBeenCalledTimes(2);
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.usage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error", tokens: expect.objectContaining({ total_tokens: 8 }) }));
  });
});

describe("Cloudflare model wire formats", () => {
  it.each(["dev", "klein-4b", "klein-9b"])("emits readable FLUX.2 %s multipart through a separate Undici implementation", async suffix => {
    const route = `cloudflare-ai/@cf/black-forest-labs/flux-2-${suffix}`;
    io.post.mockResolvedValueOnce(Response.json({ result: { image: png }, success: true }));
    expect((await generate(request({ model: route, prompt, size: "1792x1024" }, "generations"))).status).toBe(200);
    const [url, init] = io.post.mock.calls[0];
    const wire = new UndiciRequest(url, { ...init, signal: undefined });
    expect(Object.fromEntries(await wire.formData())).toEqual({ prompt, width: "1792", height: "1024" });
  });

  it("keeps a Workers AI bad-input code request-scoped rather than cooling the selected account", async () => {
    io.post.mockResolvedValueOnce(Response.json({ success: false, result: {}, errors: [{ code: 5006, message: "private bad image input" }] }, { status: 400 }));
    const response = await generate(request({ model: "cloudflare-ai/@cf/leonardo/phoenix-1.0", prompt }, "generations"));
    expect(response.status).toBe(400);
    const { error } = await response.json();
    expect(error.code).toBe("invalid_argument");
    expect(error.message).not.toContain("private");
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.usage).not.toHaveBeenCalled();
    expect(io.post).toHaveBeenCalledOnce();
  });

  it("does not send rejected width or height properties for fixed-size Schnell", async () => {
    const route = "cloudflare-ai/@cf/black-forest-labs/flux-1-schnell";
    await generate(request({ model: route, prompt, size: "1024x1024" }, "generations"));
    expect(outbound(0)).toEqual({ prompt });
    for (const extra of [
      { size: "1792x1024" }, { size: "1024x1024", width: 512 }, { size: "auto", guidance: 2 },
    ]) expect((await generate(request({ model: route, prompt, ...extra }, "generations"))).status).toBe(400);
    expect(io.post).toHaveBeenCalledOnce();
  });
});
