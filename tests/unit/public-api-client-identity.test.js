import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn(), getEnvProxyUrl: () => null }));
vi.mock("@/shared/utils/ssrfGuard.js", () => ({ fetchPublic: (...args) => fetch(...args) }));
vi.mock("@/models", () => ({ getProviderNodeById: vi.fn() }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: vi.fn() }));

import appPackage from "../../package.json" with { type: "json" };
import { BRAND } from "../../branding/identity.mjs";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { POST } from "../../src/app/api/providers/validate/route.js";
import { testApiKeyConnection } from "../../src/app/api/providers/[id]/test/testUtils.js";

import openaiTts from "../../open-sse/handlers/ttsProviders/openai.js";
import { getEmbeddingAdapter } from "../../open-sse/handlers/embeddingProviders/index.js";
import { handleSttCore } from "../../open-sse/handlers/sttCore.js";
import { PROVIDER_MEDIA } from "../../open-sse/providers/index.js";

const apiKey = "public-api-fixture";
const clientHeaders = { "user-agent": "some-sdk/1.2.3", "x-goog-api-client": "other-sdk/3.2.1", "x-stainless-package-version": "7.3.1" };

beforeEach(() => {
  proxyAwareFetch.mockReset();
  proxyAwareFetch.mockResolvedValue(Response.json({ data: [{ id: "fixture" }] }));
  vi.stubGlobal("fetch", proxyAwareFetch);
});
afterEach(() => vi.unstubAllGlobals());

describe.each(["initial", "saved"])("%s public API-key credential probes", mode => {
  async function probe(provider, key) {
    if (mode === "saved") return testApiKeyConnection({ provider, apiKey: key });
    const response = await POST(new Request("http://localhost/api/providers/validate", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider, apiKey: key }),
    }));
    expect(response.status).toBe(200);
    return response.json();
  }

  it.each([
    ["openai", "https://api.openai.com/v1/models", "authorization", "Bearer "],
    ["anthropic", "https://api.anthropic.com/v1/models", "x-api-key", ""],
    ["gemini", "https://generativelanguage.googleapis.com/v1beta/models", "x-goog-api-key", ""],
    ["xai", "https://api.x.ai/v1/models", "authorization", "Bearer "],
  ])("puts %s credentials in the documented field and identifies the gateway", async (provider, endpoint, authHeader, prefix) => {
    const key = "synthetic-key?not-for-urls&";
    expect((await probe(provider, key)).valid).toBe(true);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    const [url, init] = proxyAwareFetch.mock.calls[0];
    expect(url).toBe(endpoint);
    expect(init.redirect).toBe("error");
    const headers = new Headers(init.headers);
    expect(headers.get(authHeader)).toBe(`${prefix}${key}`);
    expect(headers.get("user-agent")).toBe(`${BRAND.binary}/${appPackage.version}`);
    expect(headers.has("x-stainless-package-version")).toBe(false);
    expect(headers.has("x-goog-api-client")).toBe(false);
  });

  it("does not infer key validity or a credit balance from an ambiguous xAI 403", async () => {
    proxyAwareFetch.mockResolvedValueOnce(new Response("{}", { status: 403 }));
    expect(await probe("xai", apiKey)).toMatchObject({ valid: false, inconclusive: true, statusCode: 403 });
  });
});

describe("public API executor product identity", () => {
  it("drops stale client metadata from the configured transport while retaining API feature headers", async () => {
    const endpoint = "https://api.openai.com/v1/responses";
    const headers = {
      "USER-AGENT": "old-client/1.2.3",
      "X-Goog-Api-Client": "other-sdk/3.2.1",
      "X-OpenAI-Client-User-Agent": "other-product",
      "X-Stainless-Package-Version": "7.3.1",
      "X-Claude-Code-Session-ID": "other-session",
      "OpenAI-Organization": "org-fixture",
    };
    const credentials = { apiKey, runtimeTransport: { format: "openai-responses", baseUrl: endpoint, headers } };
    await new DefaultExecutor("openai").execute({ model: "gpt-6.2-sol", body: {}, stream: false, credentials });
    const request = new Headers(proxyAwareFetch.mock.calls[0][1].headers);
    expect(Object.fromEntries(request)).toMatchObject({
      authorization: `Bearer ${apiKey}`,
      "openai-organization": "org-fixture",
      "user-agent": `${BRAND.binary}/${appPackage.version}`,
    });
    for (const header of ["x-goog-api-client", "x-openai-client-user-agent", "x-stainless-package-version", "x-claude-code-session-id"]) {
      expect(request.has(header), header).toBe(false);
    }
    expect(headers["X-Stainless-Package-Version"]).toBe("7.3.1");
  });

  it("does not follow an upstream redirect carrying public API credentials", async () => {
    proxyAwareFetch.mockResolvedValueOnce(new Response(null, {
      status: 307, headers: { Location: "https://other.example/v1/responses" },
    }));
    await expect(new DefaultExecutor("openai").execute({
      model: "gpt-6.2-sol", body: {}, stream: false, credentials: { apiKey },
    })).rejects.toMatchObject({ code: "ACCOUNT_REDIRECT_REFUSED" });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(proxyAwareFetch.mock.calls[0][1].redirect).toBe("manual");
  });

  it.each([
    ["openai", "gpt-6.2-sol", "openai", "https://api.openai.com/v1/chat/completions", "authorization", `Bearer ${apiKey}`],
    ["openai", "gpt-6.2-sol", "openai-responses", "https://api.openai.com/v1/responses", "authorization", `Bearer ${apiKey}`],
    ["gemini", "gemini-4-neon", "gemini", "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent", "x-goog-api-key", apiKey],
    ["xai", "grok-4.7", "openai", "https://api.x.ai/v1/chat/completions", "authorization", `Bearer ${apiKey}`],
  ])("identifies Kitsune on %s %s (%s)", async (provider, model, format, endpoint, authHeader, authValue) => {
    const runtimeTransport = format === "openai-responses" ? { format, baseUrl: endpoint, headers: { "user-agent": "previous-sdk/1.2.3" } } : undefined;
    const credentials = { apiKey, rawHeaders: clientHeaders, runtimeTransport };
    await new DefaultExecutor(provider).execute({ model, body: { model }, stream: false, credentials });
    const [url, init] = proxyAwareFetch.mock.calls[0];
    expect(url).toBe(endpoint);
    const headers = new Headers(init.headers);
    expect(headers.get("user-agent")).toBe(`${BRAND.binary}/${appPackage.version}`);
    expect(headers.get(authHeader)).toBe(authValue);
    expect(headers.has("x-stainless-package-version")).toBe(false);
    expect(headers.has("x-goog-api-client")).toBe(false);
  });

  it.each([
    ["openai", "https://api.openai.com.other.example/v1/responses", { apiKey }],
    ["openai", "http://api.openai.com/v1/responses", { apiKey }],
    ["openai", "https://api.openai.com:8443/v1/responses", { apiKey }],
    ["openai", "https://api.openai.com/v1/responses", { accessToken: "private-fixture" }],
    ["xai", "https://api.x.ai/v1/responses", { accessToken: "private-fixture" }],
    ["openai-compatible-node", "https://api.openai.com/v1/responses", { apiKey }],
    ["codex", "https://chatgpt.com/backend-api/codex/responses", { accessToken: "private-fixture" }],
  ])("does not add the public API identity to %s at %s", (provider, endpoint, authorization) => {
    const headers = new Headers(new DefaultExecutor(provider).buildHeaders({
      ...authorization, rawHeaders: clientHeaders, runtimeTransport: { headers: {} },
    }, false, endpoint, "gpt-6.2-sol"));
    expect(headers.has("user-agent")).toBe(false);
  });
});

describe("OpenAI API-key audio and embedding identity", () => {
  const userAgent = `${BRAND.binary}/${appPackage.version}`;

  it.each([
    ["https://api.openai.com", true], ["https://api.openai.com:443", true],
    ["https://api.openai.com.other.example", false], ["http://api.openai.com", false],
  ])("uses the resolved speech and transcription destination %s", async (baseUrl, branded) => {
    const credentials = { apiKey, baseUrl };
    const speechFetch = vi.fn().mockResolvedValue(new Response(Uint8Array.of(1, 2)));
    await openaiTts.synthesize("sample", "tts-1/alloy", credentials, "json", { fetch: speechFetch });
    expect(new Headers(speechFetch.mock.calls[0][1].headers).get("user-agent")).toBe(branded ? userAgent : null);

    const formData = new FormData();
    formData.set("file", new File(["audio"], "fixture.wav", { type: "audio/wav" }));
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ text: "fixture transcript" }));
    const result = await handleSttCore({
      provider: "openai", model: "whisper-1", formData,
      credentials: { apiKey },
      sttConfig: { ...PROVIDER_MEDIA.openai.sttConfig, baseUrl: `${baseUrl}/v1/audio/transcriptions` },
    });
    expect(result.success).toBe(true);
    expect(proxyAwareFetch.mock.calls[0][0]).toBe(`${baseUrl}/v1/audio/transcriptions`);
    expect(new Headers(proxyAwareFetch.mock.calls[0][1].headers).get("user-agent")).toBe(branded ? userAgent : null);
  });

  it("identifies direct API-key embeddings while preserving compatible and OAuth headers", () => {
    const openai = getEmbeddingAdapter("openai");
    expect(new Headers(openai.buildHeaders({ apiKey })).get("user-agent")).toBe(userAgent);
    expect(new Headers(openai.buildHeaders({ accessToken: "fixture" })).has("user-agent")).toBe(false);
    expect(new Headers(getEmbeddingAdapter("nvidia").buildHeaders({ apiKey })).has("user-agent")).toBe(false);
  });
});
