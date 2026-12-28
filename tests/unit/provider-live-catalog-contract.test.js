import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));
vi.mock("open-sse/config/modelCatalog.js", async importOriginal => ({
  ...await importOriginal(), MODEL_CATALOG_MAX_CACHE_ENTRIES: 2, MODEL_CATALOG_MAX_CACHE_BYTES: 1024,
}));
import { clearProviderLiveModelsCache, fetchProviderLiveModels, normalizeLiveModel } from "@/shared/utils/providerLiveModels.js";
import { BRAND } from "../../branding/identity.mjs";
import appPackage from "../../package.json" with { type: "json" };

beforeEach(() => { io.fetch.mockReset(); clearProviderLiveModelsCache(); });
afterEach(() => { vi.useRealTimers(); clearProviderLiveModelsCache(); });

const native = (id, extra = {}) => ({ id, type: "model", display_name: `Native ${id}`, ...extra });

describe("provider-owned live catalog contracts", () => {
  it("does not dispatch credentials to public suggestion sources or unresolved account placeholders", async () => {
    for (const provider of ["opencode", "cloudflare-ai"]) {
      expect(await fetchProviderLiveModels(provider, "synthetic")).toBeNull();
    }
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it("uses authoritative context aliases rather than guessed display limits, preserving unverified estimates only as such", async () => {
    const row = { id: "runtime", contextLength: 1000000, context_length: 1000000, contextLengthEstimated: true };
    const live = { ...row, context_window: "invalid", max_model_len: "8192", max_completion_tokens: 0, max_output_tokens: "2048",
      capabilities: { tools: false, maxOutput: "not-a-limit" } };
    expect(normalizeLiveModel("openai", live)).toMatchObject({ contextLength: 8192, context_length: 8192, contextLengthEstimated: false });
    expect(normalizeLiveModel("openai", row)).toMatchObject(row);
    expect(live.contextLength).toBe(1000000);
    io.fetch.mockResolvedValueOnce(Response.json({ data: [live, { ...row, id: "estimate-only" }] }));
    const [actual, estimated] = await fetchProviderLiveModels("openai", "synthetic");
    expect(actual).toMatchObject({ context_length: 8192, max_completion_tokens: 2048,
      capabilities: { contextWindow: 8192, maxOutput: 2048, tools: false } });
    expect(estimated).not.toHaveProperty("context_length");
    expect(estimated.capabilities?.contextWindow).toBeUndefined();
  });

  it("keeps explicit capability and parameter metadata across overlapping pages and isolates later readers", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "shared", capabilities: { tools: false },
      architecture: { input_modalities: ["text"] } }], has_more: true, last_id: "shared" }));
    io.fetch.mockResolvedValueOnce(Response.json({ data: [
      { id: "shared", display_name: "New model", max_tokens: 32768, supported_parameters: ["temperature", "max_tokens"],
        architecture: { output_modalities: ["text"] }, capabilities: { tools: true, vision: false } },
      { id: "second" },
    ], has_more: false }));
    const read = () => fetchProviderLiveModels("anthropic", "synthetic-overlap");
    const [first, other] = await Promise.all([read(), read()]);
    expect(first.map(row => row.id)).toEqual(["shared", "second"]);
    expect(first[0]).toMatchObject({ name: "New model", capabilities: { tools: false, vision: false, maxOutput: 32768 },
      architecture: { input_modalities: ["text"], output_modalities: ["text"] }, supported_parameters: ["temperature", "max_tokens"] });
    first[0].supported_parameters.pop();
    first[0].architecture.output_modalities.push("image");
    expect(other[0].supported_parameters).toEqual(["temperature", "max_tokens"]);
    expect((await read())[0].architecture.output_modalities).toEqual(["text"]);
    expect(io.fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps exact OpenRouter variant efforts and controls without inventing them for another tier", async () => {
    const id = "vendor/model";
    const levels = ["minimal", "low", "medium", "high", "xhigh", "max"];
    io.fetch.mockResolvedValueOnce(Response.json({ data: [
      { id: `${id}:free`, reasoning: { supported_efforts: ["none", ...levels, "max", "private-value"], mandatory: true },
        supported_parameters: ["tools", "temperature", "structured_outputs"], capabilities: { tools: false } },
      { id },
    ] }));
    const [free, paid] = await fetchProviderLiveModels("openrouter", "synthetic-openrouter");
    expect(free).toMatchObject({ id: `${id}:free`, capabilities: { thinkingEfforts: levels, reasoning: true,
      thinkingCanDisable: false, thinkingEffortSupported: true, temperature: true, structuredOutput: true, tools: false } });
    expect(JSON.stringify(free)).not.toContain("private-value");
    expect(paid.capabilities?.thinkingEfforts).toBeUndefined();
    expect(paid.capabilities?.reasoning).toBeUndefined();
  });

  it("follows native snake-case Gemini pagination when camel-case optionals are null", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ models: [{ name: "models/chat", supportedGenerationMethods: null,
      supported_generation_methods: ["generateContent"], input_token_limit: "64000" }], nextPageToken: null, next_page_token: "next" }));
    io.fetch.mockResolvedValueOnce(Response.json({ models: [{ name: "models/embed", supported_generation_methods: ["embedContent"] }] }));
    const models = await fetchProviderLiveModels("gemini", "synthetic-pages");
    expect(models).toMatchObject([{ id: "chat", kind: "llm", max_input_tokens: 64000 }, { id: "embed", kind: "embedding" }]);
    expect(new URL(io.fetch.mock.calls[1][0]).searchParams.get("pageToken")).toBe("next");
  });

  it.each([
    ["partial status", () => Response.json({ data: [] }, { status: 206 })],
    ["partial content", () => Response.json({ data: [] }, { headers: { "Content-Range": "bytes 0-10/1024" } })],
    ["short declaration", () => Response.json({ data: [] }, { headers: { "Content-Length": "1" } })],
    ["error envelope", () => Response.json({ error: { message: "not available" }, data: [] })],
    ["unknown cursor", () => Response.json({ data: [{ id: "partial" }], has_more: true })],
    ["partial success", () => Response.json({ data: [], partial: true })],
    ["negative completion", () => Response.json({ data: [], complete: false })],
    ["inconsistent flags", () => Response.json({ data: [], has_more: false, hasMore: true })],
    ["nested continuation", () => Response.json({ data: [], pagination: { nextCursor: "untrusted" } })],
    ["HTTP next relation", () => Response.json({ data: [] }, { headers: { Link: '<https://other.invalid/>; rel="next"' } })],
  ])("does not replace verified availability with a %s", async (_reason, invalid) => {
    const read = options => fetchProviderLiveModels("openai", "synthetic-complete", { allowEmptyCatalog: true, ...options });
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "verified" }] })).mockResolvedValueOnce(invalid());
    expect((await read())[0].id).toBe("verified");
    expect(await read({ useCache: false })).toBeNull();
    expect((await read())[0].id).toBe("verified");
    expect(io.fetch).toHaveBeenCalledTimes(2);
  });

  it("uses native Anthropic API authentication and typed model facts without claiming an OAuth client", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ data: [native("new-native-model", {
      max_input_tokens: 900000, max_tokens: 64000,
      capabilities: { image_input: { supported: false }, pdf_input: { supported: true },
        thinking: { supported: true }, structured_outputs: { supported: false } },
    })], has_more: false }));
    const models = await fetchProviderLiveModels("anthropic", "synthetic-native-key", { useCache: false });
    const [url, options] = io.fetch.mock.calls[0];
    expect(new URL(url).origin + new URL(url).pathname).toBe("https://api.anthropic.com/v1/models");
    expect(options.headers["x-api-key"]).toBe("synthetic-native-key");
    expect(options.headers["anthropic-version"]).toBe("2023-06-01");
    expect(options.headers.Authorization).toBeUndefined();
    expect(options.redirect).toBe("error");
    const headers = new Headers(options.headers);
    expect(headers.get("user-agent")).toBe(`${BRAND.binary}/${appPackage.version}`);
    expect(headers.has("anthropic-beta")).toBe(false);
    expect(headers.has("x-stainless-package-version")).toBe(false);
    expect(models[0]).toMatchObject({ id: "new-native-model", name: "Native new-native-model",
      capabilities: { maxInput: 900000, maxOutput: 64000, vision: false, pdf: true, reasoning: true, structuredOutput: false } });
    expect(models[0]).not.toHaveProperty("context_length");
    expect(models[0].kind || "llm").toBe("llm");
    expect(models[0]).not.toHaveProperty("type");
  });

  it("collects complete cursor pages under the same authenticated origin and deduplicates overlap", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ data: [native("first")], has_more: true, last_id: "first" }));
    io.fetch.mockResolvedValueOnce(Response.json({ data: [native("first"), native("second")], has_more: false, last_id: "second" }));
    const models = await fetchProviderLiveModels("anthropic", "synthetic-pages");
    expect(models.map(model => model.id)).toEqual(["first", "second"]);
    expect(io.fetch).toHaveBeenCalledTimes(2);
    const next = new URL(io.fetch.mock.calls[1][0]);
    expect(next.origin).toBe("https://api.anthropic.com");
    expect(next.searchParams.get("after_id")).toBe("first");
    expect(io.fetch.mock.calls[1][1].headers["x-api-key"]).toBe("synthetic-pages");
  });

  it("keeps a paginated request on its initial transport when the caller changes options", async () => {
    const proxyOptions = { connectionProxyEnabled: true, connectionProxyUrl: "http://first.invalid" };
    const first = Promise.withResolvers();
    io.fetch.mockReturnValueOnce(first.promise);
    io.fetch.mockResolvedValueOnce(Response.json({ data: [native("second")], has_more: false }));
    const read = fetchProviderLiveModels("anthropic", "synthetic-policy", { proxyOptions });
    proxyOptions.connectionProxyUrl = "http://replacement.invalid";
    first.resolve(Response.json({ data: [native("first")], has_more: true, last_id: "first" }));
    expect((await read).map(model => model.id)).toEqual(["first", "second"]);
    expect(io.fetch.mock.calls[1][2].connectionProxyUrl).toBe("http://first.invalid");
  });

  it("rejects incomplete pagination rather than caching a partial availability list", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ data: [native("first")], has_more: true }));
    expect(await fetchProviderLiveModels("anthropic", "synthetic-incomplete")).toBeNull();
    io.fetch.mockResolvedValueOnce(Response.json({ data: [native("complete")], has_more: false }));
    expect((await fetchProviderLiveModels("anthropic", "synthetic-incomplete"))[0].id).toBe("complete");
    expect(io.fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    { data: [{ id: "continued" }] },
    { data: [{ id: "continued" }], has_more: true, last_id: "wrong" },
    { data: [{ id: "start" }], has_more: true, last_id: "start" },
    { data: [{ id: "continued" }], has_more: false, partial: true },
  ])("never replaces a known catalog with a broken cursor chain ending in %j", async tail => {
    const read = extra => fetchProviderLiveModels("anthropic", "synthetic-broken-chain", extra);
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "known" }], has_more: false }))
      .mockResolvedValueOnce(Response.json({ data: [{ id: "start" }], has_more: true, last_id: "start" }))
      .mockResolvedValueOnce(Response.json(tail));
    await read();
    expect(await read({ useCache: false })).toBeNull();
    expect((await read()).map(row => row.id)).toEqual(["known"]);
    expect(io.fetch).toHaveBeenCalledTimes(3);
  });

  it("does not replace an entire listing with an apparent empty result from malformed method metadata", async () => {
    const read = options => fetchProviderLiveModels("gemini", "synthetic-malformed-methods", { allowEmptyCatalog: true, ...options });
    io.fetch.mockResolvedValueOnce(Response.json({ models: [{ name: "models/current", supportedGenerationMethods: ["generateContent"] }] }))
      .mockResolvedValueOnce(Response.json({ models: [{ name: "models/incomplete" }] }));
    await read();
    expect(await read({ useCache: false })).toBeNull();
    expect((await read()).map(row => row.id)).toEqual(["current"]);
  });

  it("keeps bearer credentials scoped to an OpenAI-style provider", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "vendor/model", capabilities: { vision: false } }] }));
    expect((await fetchProviderLiveModels("bykitsune", "synthetic-bykitsune"))[0]).toMatchObject({ id: "vendor/model", capabilities: { vision: false } });
    expect(io.fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer synthetic-bykitsune");
    expect(io.fetch.mock.calls[0][1].headers["x-api-key"]).toBeUndefined();
  });

  it("separates registry-owned OAuth and API-key catalog authentication and cached results", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ data: [native("oauth-model")], has_more: false }));
    expect((await fetchProviderLiveModels("claude", "synthetic-shared-proof", { authProfile: "oauth" }))[0].id).toBe("oauth-model");
    const oauth = io.fetch.mock.calls[0][1].headers;
    expect(oauth.Authorization).toBe("Bearer synthetic-shared-proof");
    expect(oauth["x-api-key"]).toBeUndefined();
    expect(oauth["anthropic-beta"]).toContain("oauth-2025-04-20");
    expect(oauth["User-Agent"]).toMatch(/^claude-cli\//);
    io.fetch.mockResolvedValueOnce(Response.json({ data: [native("api-key-model")], has_more: false }));
    expect((await fetchProviderLiveModels("claude", "synthetic-shared-proof"))[0].id).toBe("api-key-model");
    const keyed = io.fetch.mock.calls[1][1].headers;
    expect(keyed["x-api-key"]).toBe("synthetic-shared-proof");
    expect(keyed.Authorization).toBeUndefined();
    expect(io.fetch).toHaveBeenCalledTimes(2);
  });

  it("does not accept an unregistered authentication profile or dispatch its credentials", async () => {
    expect(await fetchProviderLiveModels("bykitsune", "synthetic-bad-profile", { authProfile: "unregistered" })).toBeNull();
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it("reads native Gemini API-key pages without using OAuth credentials or treating input as context", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ models: [{ name: "models/gemini-catalog-next", displayName: "Native Gemini",
      inputTokenLimit: 900000, outputTokenLimit: 64000, thinking: false, supportedGenerationMethods: ["generateContent"] }],
      nextPageToken: "opaque-page-token" }));
    io.fetch.mockResolvedValueOnce(Response.json({ models: [{ name: "models/opaque-embedding", inputTokenLimit: 2048,
      supportedGenerationMethods: ["embedContent"] }] }));
    const models = await fetchProviderLiveModels("gemini", "synthetic-gemini-key");
    expect(models.map(model => model.id)).toEqual(["gemini-catalog-next", "opaque-embedding"]);
    expect(models[0]).toMatchObject({ name: "Native Gemini", kind: "llm",
      capabilities: { maxInput: 900000, maxOutput: 64000, reasoning: false } });
    expect(models[0]).not.toHaveProperty("context_length");
    expect(models[1].kind).toBe("embedding");
    const first = new URL(io.fetch.mock.calls[0][0]);
    const next = new URL(io.fetch.mock.calls[1][0]);
    expect(first.origin + first.pathname).toBe("https://generativelanguage.googleapis.com/v1beta/models");
    expect(first.searchParams.has("key")).toBe(false);
    expect(next.origin).toBe(first.origin);
    expect(next.searchParams.get("pageToken")).toBe("opaque-page-token");
    expect(io.fetch.mock.calls[0][1].headers["x-goog-api-key"]).toBe("synthetic-gemini-key");
    expect(io.fetch.mock.calls[0][1].headers.Authorization).toBeUndefined();
  });

  it("keeps Gemini media kinds and excludes unsupported prediction/interaction-only model surfaces", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ models: [
      { name: "models/gemini-3.1-flash-lite-image", supportedGenerationMethods: ["generateContent"] },
      { name: "models/opaque-embed", supportedGenerationMethods: ["embedContent"] },
      { name: "models/imagen-predict-only", supportedGenerationMethods: ["predict"] },
      { name: "models/veo-long-running", supportedGenerationMethods: ["predictLongRunning"] },
      { name: "models/deep-research-interactions-only", supportedGenerationMethods: ["interact"] },
    ] }));
    const models = await fetchProviderLiveModels("gemini", "synthetic-gemini-kinds");
    expect(models.map(model => [model.id, model.kind])).toEqual([
      ["gemini-3.1-flash-lite-image", "image"], ["opaque-embed", "embedding"],
    ]);
  });

  it("retains Mistral's native context/tool facts while ignoring its object-type discriminator", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "opaque-mistral-native", type: "base", max_context_length: 262144,
      capabilities: { completion_chat: true, function_calling: false, vision: false, reasoning: true } }] }));
    const [model] = await fetchProviderLiveModels("mistral", "synthetic-mistral");
    expect(model).toMatchObject({ id: "opaque-mistral-native", context_length: 262144,
      capabilities: { contextWindow: 262144, tools: false, vision: false, reasoning: true } });
    expect(model).not.toHaveProperty("type");
    expect(model).not.toHaveProperty("max_completion_tokens");
  });

  it("keeps native Mistral embeddings but does not advertise unsupported audio/FIM cards as chat", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ data: [
      { id: "mistral-embed-new", type: "base", capabilities: { completion_chat: false } },
      { id: "opaque-audio-only", type: "base", capabilities: { completion_chat: false, audio_transcription: true } },
      { id: "opaque-fim-only", type: "base", capabilities: { completion_chat: false, completion_fim: true } },
      { id: "opaque-chat", type: "base", capabilities: { completion_chat: true } },
    ] }));
    const models = await fetchProviderLiveModels("mistral", "synthetic-mistral-kinds");
    expect(models.map(model => model.id)).toEqual(["mistral-embed-new", "opaque-chat"]);
    expect(models[0].kind).toBe("embedding");
  });

  it("bounds cached provider catalogs and evicts the least recently used identity", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "old-openai" }] }));
    await fetchProviderLiveModels("openai", "synthetic-lru");
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "bykitsune" }] }));
    await fetchProviderLiveModels("bykitsune", "synthetic-lru");
    io.fetch.mockResolvedValueOnce(Response.json({ data: [native("anthropic")], has_more: false }));
    await fetchProviderLiveModels("anthropic", "synthetic-lru");
    expect((await fetchProviderLiveModels("bykitsune", "synthetic-lru"))[0].id).toBe("bykitsune");
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "fresh-openai" }] }));
    expect((await fetchProviderLiveModels("openai", "synthetic-lru"))[0].id).toBe("fresh-openai");
    expect(io.fetch).toHaveBeenCalledTimes(4);
  });

  it("reclaims each cancelled reader's slot while the original catalog is still in flight", async () => {
    const gate = Promise.withResolvers();
    io.fetch.mockReturnValueOnce(gate.promise);
    const read = signal => fetchProviderLiveModels("openai", "shared-proof", { signal, throwHttpErrors: true });
    const original = read();
    for (let i = 0; i < 6; i++) {
      const caller = new AbortController();
      const pending = read(caller.signal);
      caller.abort(new Error("departed caller"));
      await expect(pending).rejects.toBe(caller.signal.reason);
    }
    const follower = read();
    await expect(read()).rejects.toMatchObject({ status: 503 });
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.fetch.mock.calls[0][1].signal.aborted).toBe(false);
    gate.resolve(Response.json({ data: [{ id: "surviving-model" }] }));
    expect(await Promise.all([original, follower])).toMatchObject([[{ id: "surviving-model" }], [{ id: "surviving-model" }]]);
  });

  it("bounds active GETs, preserves existing subscribers and releases capacity after failure", async () => {
    const load = (key, options) => fetchProviderLiveModels("openai", key, options);
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    io.fetch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const ordinary = load("A");
    const forced = load("A", { useCache: false });
    const joined = load("A");
    expect(await load("B")).toBeNull();
    await expect(load("B", { throwHttpErrors: true })).rejects.toMatchObject({ status: 503 });
    await expect(load("B", { proxyOptions: { strictProxy: true } })).rejects.toMatchObject({ status: 503 });
    expect(io.fetch).toHaveBeenCalledTimes(2);
    second.resolve(new Response(null, { status: 503 }));
    expect(await forced).toBeNull();
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "other" }] }));
    expect((await load("B"))[0].id).toBe("other");
    first.resolve(Response.json({ data: [{ id: "shared" }] }));
    expect((await ordinary)[0].id).toBe("shared");
    expect((await joined)[0].id).toBe("shared");
    expect((await load("A"))[0].id).toBe("shared");
    expect(io.fetch).toHaveBeenCalledTimes(3);
  });

  it("does not republish an older flight after the newer catalog has been evicted", async () => {
    const load = (key, options) => fetchProviderLiveModels("openai", key, options);
    const slow = Promise.withResolvers();
    io.fetch.mockReturnValueOnce(slow.promise);
    const old = load("A");
    for (const key of ["A", "B", "C"]) {
      io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: `new-${key}` }] }));
      expect((await load(key, { useCache: false }))[0].id).toBe(`new-${key}`);
    }
    slow.resolve(Response.json({ data: [{ id: "obsolete" }] }));
    await old;
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "next" }] }));
    expect((await load("A"))[0].id).toBe("next");
    expect(io.fetch).toHaveBeenCalledTimes(5);
  });

  it("does not let a returned model list mutate another request's cached facts", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "private-cache-model", capabilities: { vision: false },
      architecture: { input_modalities: ["text"] } }] }));
    const first = await fetchProviderLiveModels("bykitsune", "synthetic-cache-ownership");
    first[0].capabilities.vision = true;
    first[0].architecture.input_modalities.push("image");
    first.push({ id: "injected" });
    const second = await fetchProviderLiveModels("bykitsune", "synthetic-cache-ownership");
    expect(second).toHaveLength(1);
    expect(second[0]).toMatchObject({ id: "private-cache-model", capabilities: { vision: false }, architecture: { input_modalities: ["text"] } });
    second[0].id = "changed";
    expect((await fetchProviderLiveModels("bykitsune", "synthetic-cache-ownership"))[0].id).toBe("private-cache-model");
    expect(io.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not retain a catalog larger than its serialized cache budget", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "not-cached", name: "x".repeat(1500) }] }));
    expect((await fetchProviderLiveModels("openai", "synthetic-cache-size"))[0].id).toBe("not-cached");
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "fresh" }] }));
    expect((await fetchProviderLiveModels("openai", "synthetic-cache-size"))[0].id).toBe("fresh");
    expect(io.fetch).toHaveBeenCalledTimes(2);
  });

  it("does not include private upstream JSON or invalid UTF-8 in propagated parser errors", async () => {
    io.fetch.mockResolvedValueOnce(new Response("private-upstream-account-token not-json"));
    await expect(fetchProviderLiveModels("openai", "synthetic-parse", { proxyOptions: { strictProxy: true } }))
      .rejects.toThrow(/^Invalid model catalog JSON$/);
    io.fetch.mockResolvedValueOnce(new Response(new Uint8Array([0x7b, 0xff, 0x7d])));
    await expect(fetchProviderLiveModels("openai", "synthetic-utf8", { proxyOptions: { strictProxy: true } }))
      .rejects.toThrow(/^Invalid model catalog UTF-8$/);
  });

  it("keeps the deadline active while catalog response bytes are stalled", async () => {
    vi.useFakeTimers();
    let stream;
    const cancelled = vi.fn();
    io.fetch.mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { stream = controller; }, cancel: cancelled })));
    let value = "pending";
    const pending = fetchProviderLiveModels("openai", "synthetic-stalled").then(result => { value = result; });
    await vi.advanceTimersByTimeAsync(5001);
    try {
      expect(value).toBeNull();
      expect(cancelled).toHaveBeenCalled();
    } finally {
      try { stream.close(); } catch {}
      await pending;
    }
  });

  it("rejects an oversized body before exposing or caching its model rows", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "too-large" }], padding: "x".repeat(8 * 1024 * 1024) }));
    expect(await fetchProviderLiveModels("openai", "synthetic-large")).toBeNull();
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "bounded" }] }));
    expect((await fetchProviderLiveModels("openai", "synthetic-large"))[0].id).toBe("bounded");
    expect(io.fetch).toHaveBeenCalledTimes(2);
  });

  it("does not publish fractional or unsafe token ceilings from live metadata", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "invalid-limits", context_length: 1.5,
      max_input_tokens: Number.MAX_SAFE_INTEGER + 1, max_output_tokens: "100.5", capabilities: { maxOutput: -1 } }] }));
    const [model] = await fetchProviderLiveModels("openai", "synthetic-invalid-limits");
    for (const field of ["context_length", "max_input_tokens", "max_completion_tokens"]) expect(model).not.toHaveProperty(field);
    for (const field of ["contextWindow", "maxInput", "maxOutput"]) expect(model.capabilities || {}).not.toHaveProperty(field);
  });
});
