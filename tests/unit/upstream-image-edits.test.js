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
    ["openai/dall-e-3", { image: pngUrl }], ["sdwebui/sdxl-base", { image: pngUrl }],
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

describe("Cloudflare model wire formats", () => {
  it.each(["dev", "klein-4b", "klein-9b"])("emits readable FLUX.2 %s multipart through a separate Undici implementation", async suffix => {
    const route = `cloudflare-ai/@cf/black-forest-labs/flux-2-${suffix}`;
    io.post.mockResolvedValueOnce(Response.json({ result: { image: png }, success: true }));
    expect((await generate(request({ model: route, prompt, size: "1792x1024" }, "generations"))).status).toBe(200);
    const [url, init] = io.post.mock.calls[0];
    const wire = new UndiciRequest(url, { ...init, signal: undefined });
    expect(Object.fromEntries(await wire.formData())).toEqual({ prompt, width: "1792", height: "1024" });
  });

  it("does not send rejected width or height properties for fixed-size Schnell", async () => {
    const route = "cloudflare-ai/@cf/black-forest-labs/flux-1-schnell";
    await generate(request({ model: route, prompt, size: "1024x1024" }, "generations"));
    expect(outbound(0)).toEqual({ prompt });
    expect((await generate(request({ model: route, prompt, size: "1792x1024" }, "generations"))).status).toBe(400);
    expect(io.post).toHaveBeenCalledOnce();
  });
});
