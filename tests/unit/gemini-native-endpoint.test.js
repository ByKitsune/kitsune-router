import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gzipSync, zstdCompressSync } from "node:zlib";

const mocks = vi.hoisted(() => ({
  handleChat: vi.fn(),
  getSettings: vi.fn(),
  isValidApiKey: vi.fn(),
  getProviderCredentials: vi.fn(),
  markAccountUnavailable: vi.fn(),
  clearAccountError: vi.fn(),
}));

vi.mock("@/sse/handlers/chat.js", () => ({
  handleChat: mocks.handleChat,
}));

vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: mocks.getProviderCredentials,
  isValidApiKey: mocks.isValidApiKey,
  markAccountUnavailable: mocks.markAccountUnavailable,
  clearAccountError: mocks.clearAccountError,
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: mocks.getSettings,
  isApiKeyRequired: (s) => s?.requireApiKey === true,
}));

vi.mock("@/lib/db/index.js", () => ({
  getProviderConnections: async () => [{ provider: "gemini", isActive: true, authType: "apikey", apiKey: "fixture-only-key" }],
  getCustomModels: async () => [],
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/modelsResponseCache.js", () => ({ getCurrentModelsResponse: (_dataset, load) => load(Date.now()) }));

const { GET } = await import("../../src/app/api/v1beta/models/route.js");
const { GET: getModel, POST } = await import("../../src/app/api/v1beta/models/[...path]/route.js");

function makeGeminiRequest(path, body, headers = {}, signal) {
  return new Request(`https://router.test/v1beta/models/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer router-client-key",
      ...headers,
    },
    body: JSON.stringify(body),
    signal,
  });
}

function audioBody() {
  return {
    contents: [{ parts: [{ text: "Speak naturally: hello" }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: "Kore" },
        },
      },
      temperature: 0.01,
      seed: 123,
    },
  };
}

describe("Gemini native v1beta endpoint", () => {
  beforeEach(() => {
    // Several compatibility fixtures deliberately exercise preview models
    // before the publisher's December 18 shutdown date.
    vi.setSystemTime(new Date("2026-12-12T00:00:00Z"));
    // This suite supplies the terminal fetch, including synthetic network
    // errors. An inherited proxy would intentionally wrap those errors as
    // required-proxy failures instead of exercising the native timeout path.
    for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NO_PROXY", "no_proxy"]) {
      vi.stubEnv(name, "");
    }
    vi.clearAllMocks();
    mocks.getSettings.mockResolvedValue({ requireApiKey: true });
    mocks.isValidApiKey.mockResolvedValue(true);
    mocks.getProviderCredentials.mockResolvedValue({
      apiKey: "real-gemini-key",
      connectionId: "gemini-conn",
      connectionName: "Gemini Test",
      providerSpecificData: {},
    });
    mocks.markAccountUnavailable.mockResolvedValue({ shouldFallback: false });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    ));
    mocks.handleChat.mockResolvedValue(
      Response.json({ candidates: [{ content: { parts: [{ text: "chat" }] } }] })
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("lists Gemini TTS models using standard Google model names", async () => {
    const response = await GET();
    const body = await response.json();
    const names = body.models.map((model) => model.name);

    expect(names).not.toContain("models/gemini-3.1-flash-tts-preview");
    expect(names).toContain("models/gemini-3.8-flash-tts");
    expect(names).not.toContain("models/gemini-2.5-flash-preview-tts");
    expect(names).not.toContain("models/gemini-2.5-pro-preview-tts");
  });

  it("shares verified model metadata between list and detail and does not invent unknown limits", async () => {
    const { models } = await (await GET()).json();
    for (const id of ["gemini-3.8-flash", "gemini/gemini-3.8-flash", "gemini-4-neon"]) {
      const detail = await getModel(new Request(`https://router.test/v1beta/models/${id}`), { params: { path: id.split("/") } });
      expect(detail.status).toBe(200);
      expect(detail.headers.get("access-control-allow-origin")).toBe("*");
      expect(await detail.json()).toEqual(models.find(model => model.name === `models/${id}`));
    }
    expect(models.find(model => model.name === "models/gemini-3.8-flash")).toMatchObject({
      displayName: expect.any(String), description: expect.any(String),
      supportedGenerationMethods: ["generateContent", "streamGenerateContent", "countTokens"], inputTokenLimit: 1048576, outputTokenLimit: 65536,
    });
    expect(models.find(model => model.name === "models/gemini-4-neon")).not.toHaveProperty("inputTokenLimit");
  });

  it("exposes native embedding methods, never generation, in the list and both lookup forms", async () => {
    const { models } = await (await GET()).json();
    for (const id of ["gemini/gemini-embedding-2", "gemini-embedding-2", "gemini-embedding-001"]) {
      const detail = await getModel(new Request(`https://router.test/v1beta/models/${id}`), { params: { path: id.split("/") } });
      const row = await detail.json();
      expect(detail.status).toBe(200);
      expect(row).toEqual(models.find(model => model.name === `models/${id}`));
      expect(row.supportedGenerationMethods).toEqual(["countTokens", "embedContent", "batchEmbedContents"]);
    }
  });

  it("returns a canonical 404 for an unknown model or an unrelated provider's embedding selector", async () => {
    for (const id of ["missing-fixture", "openai/text-embedding-3-small"]) {
      const detail = await getModel(new Request(`https://router.test/v1beta/models/${id}`), { params: { path: id.split("/") } });
      expect(detail.status).toBe(404);
      expect(await detail.json()).toEqual({ error: { code: 404, message: "Model not found", status: "NOT_FOUND" } });
    }
  });

  it("passes Gemini AUDIO generateContent requests through to Google's native endpoint", async () => {
    const body = audioBody();
    const response = await POST(makeGeminiRequest("gemini-3.1-flash-tts-preview:generateContent", body), {
      params: Promise.resolve({ path: ["gemini-3.1-flash-tts-preview:generateContent"] }),
    });

    expect(response.status).toBe(200);
    expect(mocks.handleChat).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][0]).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-tts-preview:generateContent"
    );

    const options = global.fetch.mock.calls[0][1];
    expect(options.dispatcher, "synthetic native fetch must not use a host proxy dispatcher").toBeUndefined();
    expect(options.method).toBe("POST");
    expect(JSON.parse(options.body)).toEqual(body);
    expect(options.headers["x-goog-api-key"]).toBe("real-gemini-key");
    expect(options.headers["User-Agent"]).toMatch(/^kitsune-router\/\d+\.\d+\.\d+$/);
    expect(options.headers.Authorization).toBeUndefined();
  });

  it.each(["gzip", "x-gzip", "zstd"])("admits a %s Gemini request once and never forwards compressed framing", async encoding => {
    const path = "gemini-3.1-flash-tts-preview:generateContent";
    const body = audioBody();
    const bytes = (encoding === "zstd" ? zstdCompressSync : gzipSync)(JSON.stringify(body));
    const request = new Request(`https://router.test/v1beta/models/${path}`, {
      method: "POST", headers: { authorization: "Bearer fixture-client", "content-type": "application/json",
        "content-encoding": encoding, "content-length": String(bytes.length) }, body: bytes,
    });
    const response = await POST(request, { params: { path: [path] } });
    expect(response.status).toBe(200);
    expect(mocks.isValidApiKey).toHaveBeenCalledOnce();
    expect(global.fetch).toHaveBeenCalledOnce();
    const init = global.fetch.mock.calls[0][1];
    expect(JSON.parse(init.body)).toEqual(body);
    expect(new Headers(init.headers).has("content-encoding")).toBe(false);
    expect(new Headers(init.headers).has("content-length")).toBe(false);
  });

  it("accepts Google-style client keys without forwarding them upstream", async () => {
    const request = makeGeminiRequest(
      "gemini-2.5-flash-preview-tts:generateContent?key=query-router-key&access_token=client-request-token&fields=candidates",
      audioBody(),
      {
        Authorization: "",
        "x-goog-api-key": "client-router-key",
      }
    );
    await POST(request, {
      params: Promise.resolve({ path: ["gemini-2.5-flash-preview-tts:generateContent"] }),
    });

    expect(mocks.isValidApiKey).toHaveBeenCalledWith("client-router-key");
    expect(new URL(global.fetch.mock.calls[0][0]).search).toBe("?fields=candidates");
    expect(global.fetch.mock.calls[0][1].headers["x-goog-api-key"]).toBe("real-gemini-key");
    expect(global.fetch.mock.calls[0][1].headers["x-goog-api-key"]).not.toBe("client-router-key");
  });

  it("does not forward stale compression headers from native upstream responses", async () => {
    global.fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Content-Encoding": "gzip",
          "Content-Length": "123",
        },
      })
    );

    const response = await POST(makeGeminiRequest("gemini-3.1-flash-tts-preview:generateContent", audioBody()), {
      params: Promise.resolve({ path: ["gemini-3.1-flash-tts-preview:generateContent"] }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("content-length")).toBeNull();
  });

  it("falls back to the next Gemini credential when the connection times out before sending", async () => {
    const timeoutError = new TypeError("fetch failed");
    timeoutError.cause = { code: "UND_ERR_CONNECT_TIMEOUT", name: "ConnectTimeoutError" };

    mocks.getProviderCredentials
      .mockResolvedValueOnce({
        apiKey: "first-gemini-key",
        connectionId: "first-conn",
        connectionName: "First Gemini",
        providerSpecificData: {},
      })
      .mockResolvedValueOnce({
        apiKey: "second-gemini-key",
        connectionId: "second-conn",
        connectionName: "Second Gemini",
        providerSpecificData: {},
      });
    mocks.markAccountUnavailable.mockResolvedValueOnce({ shouldFallback: true });
    global.fetch
      .mockRejectedValueOnce(timeoutError)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { data: "pcm" } }] } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );

    const response = await POST(makeGeminiRequest("gemini-3.1-flash-tts-preview:generateContent", audioBody()), {
      params: Promise.resolve({ path: ["gemini-3.1-flash-tts-preview:generateContent"] }),
    });

    expect(response.status).toBe(200);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(global.fetch.mock.calls[0][1].headers["x-goog-api-key"]).toBe("first-gemini-key");
    expect(global.fetch.mock.calls[1][1].headers["x-goog-api-key"]).toBe("second-gemini-key");
    expect(mocks.markAccountUnavailable).toHaveBeenCalledWith(
      "first-conn",
      504,
      expect.stringContaining("UND_ERR_CONNECT_TIMEOUT"),
      "gemini",
      "gemini-3.1-flash-tts-preview"
    );
    expect(mocks.clearAccountError).not.toHaveBeenCalled();
    await response.json();
    expect(mocks.clearAccountError).toHaveBeenCalledWith(
      "second-conn",
      expect.objectContaining({ apiKey: "second-gemini-key" }),
      "gemini-3.1-flash-tts-preview", null, { preserveNewerHealth: true },
    );
  });

  it("does not rotate accounts or retain retry hints after a Gemini permission denial", async () => {
    const path = "gemini-3.1-flash-tts-preview:generateContent";
    mocks.markAccountUnavailable.mockResolvedValue({ shouldFallback: true });
    global.fetch.mockResolvedValueOnce(Response.json({ error: { code: 403, status: "PERMISSION_DENIED", message: "Access denied" } }, {
      status: 403, headers: { "Retry-After": "60" },
    }));
    const response = await POST(makeGeminiRequest(path, audioBody()), { params: { path: [path] } });
    expect(response.status).toBe(403);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(response.headers.has("retry-after")).toBe(false);
    expect((await response.json()).error.status).toBe("PERMISSION_DENIED");
    expect(global.fetch).toHaveBeenCalledOnce();
    expect(mocks.getProviderCredentials).toHaveBeenCalledOnce();
    expect(mocks.markAccountUnavailable).not.toHaveBeenCalled();
  });

  it("keeps a typed Gemini quota deadline distinct from a permission denial", async () => {
    const path = "gemini-3.1-flash-tts-preview:generateContent";
    global.fetch.mockResolvedValueOnce(Response.json({ error: { code: 403, status: "RESOURCE_EXHAUSTED", message: "Quota unavailable", details: [
      { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "37s" },
    ] } }, { status: 403 }));
    const response = await POST(makeGeminiRequest(path, audioBody()), { params: { path: [path] } });
    expect(response.status).toBe(403);
    expect(mocks.markAccountUnavailable.mock.calls[0].at(-1)).toBeGreaterThan(Date.now() + 36000);
  });

  it.each([
    ["ECONNRESET", 502],
    ["UND_ERR_SOCKET", 502],
    ["UND_ERR_HEADERS_TIMEOUT", 504],
    ["ETIMEDOUT", 504],
    [undefined, 502],
  ])("never repeats an uncertain speech upload or marks the account on %s", async (code, status) => {
    const path = "gemini-3.1-flash-tts-preview:generateContent";
    const error = new TypeError("private relay detail");
    error.cause = { code, message: "private transport detail" };
    mocks.markAccountUnavailable.mockResolvedValue({ shouldFallback: true });
    global.fetch.mockRejectedValueOnce(error);

    const response = await POST(makeGeminiRequest(path, audioBody()), { params: { path: [path] } });
    expect(response.status).toBe(status);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(response.headers.has("retry-after")).toBe(false);
    const body = await response.json();
    expect(body.error.request_id).toBe(response.headers.get("x-request-id"));
    if (code === "ECONNRESET" || code === "UND_ERR_SOCKET") {
      expect(body.error.message).toContain("Delivery could not be confirmed");
    }
    expect(JSON.stringify(body)).not.toMatch(/private|gemini-key|ProxyFetch/);
    expect(global.fetch).toHaveBeenCalledOnce();
    expect(mocks.getProviderCredentials).toHaveBeenCalledOnce();
    expect(mocks.markAccountUnavailable).not.toHaveBeenCalled();
    expect(mocks.clearAccountError).not.toHaveBeenCalled();
  });

  it("returns a safe 502 transport code on a refused connection when credential fallback is not allowed", async () => {
    const networkError = new TypeError("fetch failed");
    networkError.cause = { code: "ECONNREFUSED" };
    mocks.markAccountUnavailable.mockResolvedValueOnce({ shouldFallback: false });
    global.fetch.mockRejectedValueOnce(networkError);

    const response = await POST(makeGeminiRequest("gemini-3.1-flash-tts-preview:generateContent", audioBody()), {
      params: Promise.resolve({ path: ["gemini-3.1-flash-tts-preview:generateContent"] }),
    });
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body.error.message).toContain("ECONNREFUSED");
    expect(mocks.markAccountUnavailable).toHaveBeenCalledWith(
      "gemini-conn",
      502,
      expect.stringContaining("ECONNREFUSED"),
      "gemini",
      "gemini-3.1-flash-tts-preview"
    );
  });

  it("does not mark Gemini credentials unavailable when the native client aborts", async () => {
    const controller = new AbortController();
    controller.abort();
    global.fetch.mockRejectedValueOnce(new DOMException("The operation was aborted", "AbortError"));

    const response = await POST(
      makeGeminiRequest("gemini-3.1-flash-tts-preview:generateContent", audioBody(), {}, controller.signal),
      {
        params: Promise.resolve({ path: ["gemini-3.1-flash-tts-preview:generateContent"] }),
      }
    );

    expect(response.status).toBe(499);
    expect(mocks.markAccountUnavailable).not.toHaveBeenCalled();
  });

  it("keeps non-audio Gemini requests on the existing chat conversion path", async () => {
    const body = {
      contents: [{ parts: [{ text: "hello" }] }],
      generationConfig: { temperature: 0.3 },
    };

    await POST(makeGeminiRequest("gemini-2.5-flash:generateContent", body), {
      params: Promise.resolve({ path: ["gemini-2.5-flash:generateContent"] }),
    });

    expect(mocks.handleChat).toHaveBeenCalledTimes(1);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["openrouter/namespace/model:streamGenerateContent:generateContent", "openrouter/namespace/model:streamGenerateContent", false],
    ["openrouter/namespace/model:generateContent:streamGenerateContent", "openrouter/namespace/model:generateContent", true],
    ["gemini-ordinary", "gemini-ordinary", false],
  ])("selects the final action and forwards the full alias for %s", async (path, model, stream) => {
    const body = { contents: [{ parts: [{ text: "hello" }] }] };
    const request = makeGeminiRequest(path, body);
    const response = await POST(request, { params: { path: path.split("/") } });
    expect(response.status).toBe(200);
    expect(mocks.handleChat).toHaveBeenCalledOnce();
    expect(mocks.handleChat.mock.calls[0][0]).toBe(request);
    expect(mocks.handleChat.mock.calls[0][3].admission).toMatchObject({
      apiKey: "router-client-key", body: { ...body, model, stream }, rateLimit: { allowed: true },
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("rejects an unsupported action before entering the provider pipeline", async () => {
    const path = "model:streamGenerateContent:unsupported";
    const response = await POST(makeGeminiRequest(path, {}), { params: { path: [path] } });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: 404, status: "NOT_FOUND" } });
    expect(mocks.handleChat).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("does not hijack provider-prefixed non-Gemini audio requests", async () => {
    await POST(makeGeminiRequest("openai/gpt-4o-mini-tts:generateContent", audioBody()), {
      params: Promise.resolve({ path: ["openai", "gpt-4o-mini-tts:generateContent"] }),
    });

    expect(mocks.handleChat).toHaveBeenCalledTimes(1);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
