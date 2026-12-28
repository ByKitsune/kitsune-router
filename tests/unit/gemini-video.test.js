import { beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({
  fetch: vi.fn(), select: vi.fn(), admit: vi.fn(), check: vi.fn(), refresh: vi.fn(),
  enqueue: vi.fn(), clear: vi.fn(), mark: vi.fn(),
}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));
vi.mock("open-sse/services/tokenRefresh.js", () => ({ refreshTokenByProvider: io.refresh }));
vi.mock("@/sse/services/tokenRefresh.js", () => ({ checkAndRefreshToken: io.check, updateProviderCredentials: vi.fn() }));
vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: io.select, revalidateAccountAdmission: io.admit,
  clearAccountError: io.clear, markAccountUnavailable: io.mark,
  extractApiKey: request => request.headers.get("x-api-key"), isValidApiKey: async () => true,
}));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({}), isApiKeyRequired: () => false, getComboByName: async () => null,
  getModelAliases: async () => ({ movie: "gemini/gemini-omni-1.2-flash" }), getProviderNodes: async () => [],
}));
vi.mock("@/lib/usageDb.js", () => ({ enqueueRequestUsage: io.enqueue }));
vi.mock("@/lib/rateLimit/inferenceLimit.js", () => ({ withInferenceLimit: (_req, _key, run) => run() }));
vi.mock("@/sse/utils/logger.js", () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() }));

import { handleVideoCreate, handleVideoGet } from "@/sse/handlers/videoGeneration.js";
import { handleVideoProxyCore } from "open-sse/handlers/videoCore.js";
import { prepareGeminiVideoRequest } from "open-sse/handlers/videoProviders/gemini.js";
import { PROVIDER_MEDIA, PROVIDER_MODELS } from "open-sse/providers/index.js";
import { isModelRetired } from "open-sse/providers/modelLifecycle.js";

const model = "gemini-omni-1.2-flash";
const input = { model: `gemini/${model}`, prompt: "synthetic private prompt" };
const key = { connectionId: "fixture-key", authType: "apikey", apiKey: "fixture-secret", _healthWriteFence: {} };
const account = provider => ({ ...key, connectionId: provider === "xai" ? "fixture-xai" : key.connectionId });
// Structural fixture only: ISO BMFF box headers and dummy bytes, not media.
const data = Buffer.from("000000106674797069736f6d000000000000000c6d6f6f76000000000000000c6d64617400000000", "hex").toString("base64");
const video = { type: "video", mime_type: "video/mp4", data };
const step = (...content) => ({ type: "model_output", content });
const completed = { object: "interaction", id: "v1_private-id", status: "completed", model, steps: [step(video)] };
const create = (body = input, { action = "generations", signal, headers } = {}) => handleVideoCreate(new Request(
  `http://localhost/v1/videos/${action}`, {
    method: "POST", signal, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  }), action);

beforeEach(() => {
  vi.resetAllMocks();
  io.select.mockImplementation(async provider => account(provider));
  io.check.mockImplementation(async (_provider, selected) => selected);
  io.admit.mockResolvedValue(true);
  io.mark.mockResolvedValue({ shouldFallback: true });
});

describe("direct Gemini Developer API video generation", () => {
  it("publishes the paid video selector, sends a stateless inline request, and returns only model-output bytes and measured counters", async () => {
    expect(PROVIDER_MEDIA.gemini.serviceKinds).toContain("video");
    expect(PROVIDER_MODELS.gemini.find(row => row.id === model)?.kind).toBe("video");
    io.select.mockResolvedValueOnce({ ...key, accessToken: "unused-bearer", providerSpecificData: {
      connectionProxyEnabled: true, connectionProxyUrl: "http://fixture.invalid:8888", strictProxy: true,
    } });
    io.fetch.mockResolvedValueOnce(Response.json({ ...completed, steps: [
      { type: "user_input", content: [{ type: "text", text: input.prompt }] },
      { type: "thought", content: [{ type: "thought", text: "synthetic private thought" }] }, step(video),
    ], usage: {
      total_input_tokens: 7, total_cached_tokens: 0, total_output_tokens: 23, total_thought_tokens: 49,
      total_tool_use_tokens: 0, total_tokens: 79, output_tokens_by_modality: [{ modality: "video", tokens: 23 }],
      debug: input.prompt, cost: 999,
    } }));
    const response = await create({ ...input, duration: 4, aspect_ratio: "9:16", resolution: "360p" }, {
      headers: { "x-connection-id": key.connectionId, "x-api-key": "client-key", Authorization: "Bearer client-secret" },
    });
    expect(io.select).toHaveBeenCalledWith("gemini", expect.any(Set), model, expect.objectContaining({
      service: "video", requiredConnectionId: key.connectionId,
    }));
    expect(io.admit).toHaveBeenCalledOnce();
    expect(io.fetch).toHaveBeenCalledOnce();
    const [url, init, policy] = io.fetch.mock.calls[0];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
    expect(policy).toMatchObject({ strictProxy: true, connectionProxyUrl: "http://fixture.invalid:8888" });
    expect(init).toMatchObject({ method: "POST", redirect: "manual", cache: "no-store" });
    expect(init.headers).toEqual({ Accept: "application/json", "Content-Type": "application/json", "x-goog-api-key": key.apiKey });
    expect(JSON.parse(init.body)).toEqual({
      model, input: input.prompt, store: false, stream: false, background: false,
      response_format: { type: "video", delivery: "inline", duration: "4s", aspect_ratio: "9:16", resolution: "360p" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(response.headers.has("x-kitsune-router-connection-id")).toBe(false);
    const usage = { prompt_tokens: 7, completion_tokens: 72, total_tokens: 79,
      prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 49, video_tokens: 23 } };
    expect(await response.json()).toEqual({ model: input.model, status: "completed", store: false,
      data: [{ url: `data:video/mp4;base64,${data}` }], usage });
    expect(io.enqueue).toHaveBeenCalledOnce();
    const [entry] = io.enqueue.mock.calls[0];
    expect(entry).toMatchObject({ provider: "gemini", model, status: "success", connectionId: key.connectionId });
    expect(entry.tokens).toEqual(usage);
    expect(JSON.stringify(entry)).not.toMatch(/private|fixture-secret|base64/);
  });

  it("retains but never prices an undivided output count or a requested clip duration as video tokens", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ ...completed, usage: { total_input_tokens: 7, total_output_tokens: 23, total_tokens: 30 } }));
    const response = await create({ ...input, duration: 3 });
    expect(response.status).toBe(200);
    expect(io.enqueue.mock.calls[0][0].tokens).toMatchObject({
      prompt_tokens: 7, completion_tokens: 23, total_tokens: 30, video_pricing_unavailable: true,
    });
  });

  it.each([model, "movie"])("keeps the %s client selector and an unknown bill, not a synthetic duration or zero usage", async selector => {
    io.fetch.mockResolvedValueOnce(Response.json(completed));
    const response = await create({ ...input, model: selector });
    expect((await response.json()).model).toBe(selector);
    expect(JSON.parse(io.fetch.mock.calls[0][1].body).response_format).toEqual({ type: "video", delivery: "inline" });
    expect(io.enqueue.mock.calls[0][0].tokens).toEqual({ token_counts_missing: true, video_pricing_unavailable: true });
  });

  it.each(["veo-3.1-generate-preview", "veo-3.1-fast-generate-preview", "veo-3.1-lite-generate-preview"])("retires only Developer API video %s without migrating it", async id => {
    for (const selector of [id, `gemini/${id}`]) {
      const response = await create({ ...input, model: selector });
      expect(response.status).toBe(410);
      expect(response.headers.get("x-should-retry")).toBe("false");
      expect((await response.json()).error.code).toBe("model_retired");
    }
    expect(isModelRetired("gemini", id, Date.parse("2026-10-20T00:00Z"), "video")).toBe(false);
    expect(isModelRetired("gemini", id, undefined, "llm")).toBe(false);
    expect(isModelRetired("vertex", id, undefined, "video")).toBe(false);
    expect(PROVIDER_MODELS.gemini.some(row => row.id === id)).toBe(false);
    expect(io.select).not.toHaveBeenCalled();
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it.each([
    { model: "gemini/gemini-omni-1.1-flash" }, { model: "gemini/gemini-3.8-flash" }, { model: `gemini-cli/${model}` },
    { model: `vertex/${model}` }, { model: "veo-unlisted" }, { prompt: ["text"] }, { prompt: " " },
    { duration: 2 }, { duration: "4s" }, { duration: 11 }, { aspect_ratio: "1:1" }, { resolution: "1080p" },
    { image: { url: "https://fixture.invalid/file" } }, { reference_images: [] }, { size: "720x1280" },
    { store: true }, { previous_interaction_id: "v1_private" }, { callback: "https://fixture.invalid" }, { unknown: false },
  ])("rejects unsupported selector or content before account admission (%#)", async options => {
    expect((await create({ ...input, ...options })).status).toBe(400);
    expect(io.select).not.toHaveBeenCalled();
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it("refuses oversize UTF-8 prompts, edits, extensions, idempotency and non-JSON selectors without leaking to xAI", async () => {
    expect((await create({ ...input, prompt: "猫".repeat(2800) })).status).toBe(413);
    for (const action of ["edits", "extensions"]) expect((await create(input, { action })).status).toBe(400);
    expect((await create(input, { headers: { "Idempotency-Key": "synthetic" } })).status).toBe(400);
    expect((await create(input, { headers: { "Content-Type": "text/plain" } })).status).toBe(415);
    const form = new FormData(); form.set("model", input.model); form.set("prompt", input.prompt);
    const multipart = new Request("http://localhost/v1/videos/generations", { method: "POST", body: form });
    expect((await handleVideoCreate(multipart, "generations")).status).toBe(415);
    expect(io.select).not.toHaveBeenCalled();
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it("will not renew an OAuth grant, bypass a relay or send a stale selection", async () => {
    io.select.mockResolvedValueOnce({ ...key, authType: "oauth", accessToken: "unused", refreshToken: "unused" });
    expect((await create()).status).toBe(400);
    expect(io.check).not.toHaveBeenCalled();
    io.select.mockResolvedValueOnce({ ...key, providerSpecificData: { vercelRelayUrl: "https://fixture.invalid" } });
    expect((await create()).status).toBe(400);
    io.admit.mockResolvedValueOnce(false);
    expect((await create()).status).toBe(503);
    expect(io.fetch).not.toHaveBeenCalled();
    expect(io.refresh).not.toHaveBeenCalled();
  });

  it.each([
    { status: "failed" }, { status: "in_progress" }, { status: "incomplete" }, { errors: [{ message: input.prompt }] },
    { model: "substituted-model" }, { steps: [], output_video: video }, { steps: [step(video, video)] },
    { steps: [{ type: "user_input", content: [video] }] }, { steps: [step({ ...video, data: "not base64" })] },
    { steps: [step({ ...video, data: "A".repeat(64) })] }, { steps: [step({ ...video, mime_type: "text/html" })] },
    { steps: [step({ type: "video", mime_type: "video/mp4", uri: "https://fixture.invalid/private" })] },
  ])("rejects incomplete or untrusted outputs and keeps one partial error receipt (%#)", async patch => {
    io.fetch.mockResolvedValueOnce(Response.json({ ...completed, ...patch, usage: { total_tokens: 79 } }));
    const response = await create();
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.text()).not.toMatch(/fixture|private|base64/);
    expect(io.select).toHaveBeenCalledOnce();
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.clear).not.toHaveBeenCalled();
    expect(io.enqueue).toHaveBeenCalledOnce();
    expect(io.enqueue.mock.calls[0][0]).toMatchObject({ status: "error",
      tokens: { total_tokens: 79, token_counts_partial: true, video_pricing_unavailable: true } });
  });

  it.each([400, 401, 429, 503])("does not echo or replay a private HTTP %i failure", async status => {
    io.fetch.mockResolvedValueOnce(Response.json({ error: {
      code: status === 429 ? "quota_exceeded" : "invalid_parameter", message: `${input.prompt} ${key.apiKey}`,
    } }, { status }));
    const response = await create();
    expect(response.status).toBe(status);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.text()).not.toMatch(/private|fixture-secret/);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.select).toHaveBeenCalledOnce();
    expect(io.mark).not.toHaveBeenCalled();
    expect(io.refresh).not.toHaveBeenCalled();
  });

  it("retains measured zeroes on an HTTP denial without exposing the private diagnostic", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ error: { message: input.prompt, usage: {
      total_input_tokens: 0, total_output_tokens: 0, total_tokens: 0, debug: input.prompt,
    } } }, { status: 403 }));
    const response = await create();
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain(input.prompt);
    expect(io.enqueue.mock.calls[0][0].tokens).toEqual({
      prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, video_pricing_unavailable: true,
    });
    expect(io.mark).not.toHaveBeenCalled();
  });

  it("bounds the response stream even when cancellation cleanup never settles", async () => {
    const chunk = new Uint8Array(64 * 1024).fill(32);
    const cancel = vi.fn(() => new Promise(() => {}));
    let reads = 0;
    const stream = new ReadableStream({ pull(controller) {
      if (++reads > 100) controller.error(new Error("unbounded response"));
      else controller.enqueue(chunk);
    }, cancel }, { highWaterMark: 0 });
    io.fetch.mockResolvedValueOnce(new Response(stream));
    const response = await create();
    expect(response.status).toBe(502);
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.enqueue).not.toHaveBeenCalled();
  });

  it.each(["caller", "deadline"])("terminates pending response reads on %s cancellation", async source => {
    const entered = Promise.withResolvers();
    const cancel = vi.fn();
    io.fetch.mockResolvedValueOnce(new Response(new ReadableStream({ pull: () => entered.resolve(), cancel }, { highWaterMark: 0 })));
    const controller = new AbortController();
    const pending = source === "caller" ? create(input, { signal: controller.signal }) : handleVideoProxyCore({
      provider: "gemini", action: "generations", credentials: key, deadline: controller.signal,
      geminiRequest: prepareGeminiVideoRequest(input, model, "generations").request,
    }).then(result => result.response);
    await entered.promise;
    controller.abort(new Error("ordinary stop"));
    expect((await pending).status).toBe(source === "caller" ? 499 : 408);
    expect(cancel).toHaveBeenCalledOnce();
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.clear).not.toHaveBeenCalled();
  });

  it("never replays a redirect, ambiguous delivery or rejected accounting receipt", async () => {
    io.fetch.mockResolvedValueOnce(new Response(null, { status: 307, headers: { location: "https://fixture.invalid" } }))
      .mockRejectedValueOnce(new Error("private delivery failure")).mockResolvedValueOnce(Response.json(completed));
    io.enqueue.mockRejectedValueOnce(new Error("private accounting failure"));
    expect((await create()).status).toBe(502);
    expect((await create()).status).toBe(502);
    const response = await create();
    expect(response.status).toBe(503);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error.code).toBe("usage_acceptance_failed");
    expect(io.select).toHaveBeenCalledTimes(3);
    expect(io.fetch).toHaveBeenCalledTimes(3);
    expect(io.clear).not.toHaveBeenCalled();
  });

  it("never turns an Interaction into a pollable job or rebinds a colliding xAI job", async () => {
    const id = "synthetic-cross-provider-video";
    io.fetch.mockResolvedValueOnce(Response.json({ request_id: id })).mockResolvedValueOnce(Response.json({ ...completed, id }))
      .mockResolvedValueOnce(Response.json({ status: "pending", request_id: id }));
    expect((await create({ ...input, model: "xai/grok-imagine-video" })).status).toBe(200);
    const inline = await create();
    expect(inline.status).toBe(200);
    expect(await inline.text()).not.toContain(id);
    expect((await handleVideoProxyCore({ provider: "gemini", requestId: id, credentials: key })).status).toBe(400);
    expect((await handleVideoGet(new Request(`http://localhost/v1/videos/${id}?provider=gemini`), id)).status).toBe(400);
    const poll = connection => handleVideoGet(new Request(`http://localhost/v1/videos/${id}`, {
      headers: { "x-connection-id": connection },
    }), id);
    expect((await poll(key.connectionId)).status).toBe(409);
    expect((await poll("fixture-xai")).status).toBe(200);
    expect(io.fetch).toHaveBeenCalledTimes(3);
    expect(io.fetch.mock.calls[2][0]).toBe(`https://api.x.ai/v1/videos/${id}`);
  });
});
