import { beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ connection: null, body: null, proxy: {}, fetch: vi.fn() }));
vi.mock("@/models", () => ({ getProviderConnectionById: async () => io.connection }));
vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: async () => true, isAuthenticated: async () => false }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: async () => io.proxy }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));
vi.mock("@/sse/services/tokenRefresh", () => ({ refreshGoogleToken: vi.fn(), refreshCodexToken: vi.fn(), updateProviderCredentials: vi.fn() }));
import { GET } from "@/app/api/providers/[id]/models/route.js";
import { clearProviderLiveModelsCache, fetchProviderLiveModels } from "@/shared/utils/providerLiveModels.js";
import { KITSUNE_API_USER_AGENT } from "open-sse/config/clientVersions.js";

beforeEach(() => {
  clearProviderLiveModelsCache();
  io.fetch.mockReset();
  io.proxy = {};
});
const response = signal => GET({ nextUrl: new URL("http://localhost/api/providers/native-fixture/models?refresh=1"), signal }, {
  params: Promise.resolve({ id: "native-fixture" }),
});
const connect = provider => { io.connection = { id: "native-fixture", provider, apiKey: "synthetic-native-key", accessToken: "not-an-api-key" }; };

describe("native API model-list dashboard and public parser parity", () => {
  it.each([
    ["anthropic", { data: [{ id: "new-anthropic", type: "model", max_input_tokens: 240000, max_tokens: 32000 }], has_more: false }, "new-anthropic", "x-api-key", "synthetic-native-key"],
    ["gemini", { models: [{ name: "models/gemini-next", inputTokenLimit: 240000, outputTokenLimit: 32000, supportedGenerationMethods: ["generateContent"] }] }, "gemini-next", "x-goog-api-key", "synthetic-native-key"],
    ["mistral", { data: [{ id: "new-mistral", type: "base", max_context_length: 240000, capabilities: { completion_chat: true, function_calling: false } }] }, "new-mistral", "Authorization", "Bearer synthetic-native-key"],
  ])("normalizes %s through its actual native API-key contract and selected egress", async (provider, body, id, header, auth) => {
    connect(provider);
    io.proxy = { strictProxy: true, connectionProxyEnabled: true, connectionProxyUrl: "http://synthetic-proxy.invalid" };
    io.fetch.mockResolvedValueOnce(Response.json(body));
    const result = await response();
    expect(result.status).toBe(200);
    const data = await result.json();
    expect(data.models).toHaveLength(1);
    expect(data.models[0].id).toBe(id);
    expect(data.models[0].kind || "llm").toBe("llm");
    expect(data.models[0]).not.toHaveProperty("type");
    const [url, options, proxy] = io.fetch.mock.calls[0];
    expect(options.headers[header]).toBe(auth);
    expect(options.redirect).toBe("error");
    expect(proxy).toStrictEqual(io.proxy);
    if (provider === "mistral") expect(options.headers["User-Agent"]).toBeUndefined();
    else expect(options.headers["User-Agent"]).toBe(KITSUNE_API_USER_AGENT);
    expect(new URL(url).searchParams.has("key")).toBe(false);
    expect(JSON.stringify(options.headers)).not.toContain("not-an-api-key");
    if (provider === "mistral") expect(data.models[0].capabilities).toMatchObject({ contextWindow: 240000, tools: false });
    else expect(data.models[0].capabilities).toMatchObject({ maxInput: 240000, maxOutput: 32000 });
  });

  it.each(["anthropic", "gemini", "mistral"])("returns an explicit complete empty %s list without inventing native models", async provider => {
    connect(provider);
    io.fetch.mockResolvedValueOnce(Response.json(provider === "gemini" ? { models: [] } : { data: [] }));
    const result = await response();
    expect(result.status).toBe(200);
    expect((await result.json()).models).toEqual([]);
  });

  it.each(["anthropic", "gemini", "mistral"])("rejects an unverified %s body instead of treating it as a complete empty list", async provider => {
    connect(provider);
    io.fetch.mockResolvedValueOnce(Response.json({}));
    const result = await response();
    expect(result.status).toBe(502);
    expect((await result.json()).models).toBeUndefined();
  });

  it.each(["anthropic", "gemini", "mistral"])("never substitutes an OAuth proof for a missing native %s API key", async provider => {
    connect(provider); io.connection.apiKey = undefined;
    expect((await response()).status).toBe(401);
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it.each([401, 403, 429])("retains native HTTP %s without exposing an upstream error body", async status => {
    connect("anthropic");
    io.fetch.mockResolvedValueOnce(Response.json({ error: "private-upstream-proof" }, { status }));
    const result = await response();
    expect(result.status).toBe(status);
    expect(await result.text()).not.toContain("private-upstream-proof");
  });
});

describe("saved declarative model catalogs", () => {
  it.each(["openai-compatible-fixture", "anthropic-compatible-fixture"])("keeps %s listing limits, names and native metadata without turning estimates into evidence", async provider => {
    connect(provider);
    io.connection.providerSpecificData = { baseUrl: "https://node.invalid/v1" };
    io.fetch.mockResolvedValueOnce(Response.json({ models: [
      { id: "loaded", label: "Loaded", contextLength: 1000000, context_length: 1000000, contextLengthEstimated: true,
        max_model_len: "8192", max_input_tokens: 6000, capabilities: { tools: false } },
      { id: "unknown", contextLength: 1000000, contextLengthEstimated: true },
      { id: "aliased", contextLength: "unknown", context_length: "12345", context_window: 54321 },
      "literal/model",
    ] }));
    const result = await response();
    expect(result.status).toBe(200);
    expect((await result.json()).models).toMatchObject([
      { id: "loaded", name: "Loaded", contextLength: 8192, context_length: 8192, contextLengthEstimated: false,
        max_input_tokens: 6000, capabilities: { tools: false } },
      { id: "unknown", contextLength: 1000000, contextLengthEstimated: true },
      { id: "aliased", contextLength: 12345, context_length: 12345 },
      { id: "literal/model", name: "literal/model" },
    ]);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.fetch.mock.calls[0][0]).toBe("https://node.invalid/v1/models");
  });

  it.each([
    ["not a listing", {}],
    ["bad row", { data: [{ id: "valid" }, { id: "" }] }],
    ["partial pagination", { data: [{ id: "partial" }], links: { next: "https://other.invalid" } }],
    ["application error", { data: [], error: "untrusted error" }],
  ])("rejects %s instead of invalidating a good public catalog on a failed dashboard refresh", async (_reason, body) => {
    connect("openai");
    const read = () => fetchProviderLiveModels("openai", io.connection.apiKey);
    io.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: "verified" }] })).mockResolvedValueOnce(Response.json(body));
    expect((await read())[0].id).toBe("verified");
    const result = await response();
    expect(result.status).toBe(502);
    expect((await result.json()).models).toBeUndefined();
    expect((await read())[0].id).toBe("verified");
    expect(io.fetch).toHaveBeenCalledTimes(2);
  });

  it("accepts a real empty compatible list, not a malformed or partial success", async () => {
    connect("openai-compatible-fixture");
    io.connection.providerSpecificData = { baseUrl: "https://node.invalid/v1" };
    io.fetch.mockResolvedValueOnce(Response.json({ data: [] }))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({ models: [{ id: "partial" }] }, { status: 206 }));
    expect((await (await response()).json()).models).toEqual([]);
    expect((await response()).status).toBe(502);
    expect((await response()).status).toBe(502);
    expect(io.fetch).toHaveBeenCalledTimes(3);
  });

  it("releases a dashboard wait on timeout and cancels late headers without a second request", async () => {
    vi.useFakeTimers();
    try {
      connect("openai");
      const late = Promise.withResolvers();
      io.fetch.mockReturnValueOnce(late.promise);
      const pending = response();
      await vi.advanceTimersByTimeAsync(0);
      expect(io.fetch).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await pending).status).toBe(504);
      expect(io.fetch.mock.calls[0][1].signal.aborted).toBe(true);
      const cancel = vi.fn();
      late.resolve(new Response(new ReadableStream({ cancel })));
      await vi.advanceTimersByTimeAsync(0);
      expect(cancel).toHaveBeenCalledOnce();
      expect(io.fetch).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses only the selected provider's API key and does not follow a catalog redirect", async () => {
    connect("openai");
    io.connection.providerSpecificData = { copilotToken: "unrelated-copilot-proof" };
    const cancel = vi.fn();
    io.fetch.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), {
      status: 307, headers: { location: "https://catalog.example/models" },
    }));
    const result = await response();
    expect(result.status).toBe(502);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.fetch.mock.calls[0]).toEqual([
      "https://api.openai.com/v1/models",
      expect.objectContaining({
        redirect: "error", cache: "no-store",
        headers: expect.objectContaining({
          "Authorization": "Bearer synthetic-native-key", "User-Agent": KITSUNE_API_USER_AGENT,
        }),
      }),
      io.proxy,
    ]);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("cancels a pending catalog body when the dashboard caller leaves", async () => {
    connect("openai");
    const caller = new AbortController();
    const cancel = vi.fn();
    io.fetch.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
    const pending = response(caller.signal);
    await vi.waitFor(() => expect(io.fetch).toHaveBeenCalledOnce());
    caller.abort(new Error("dashboard caller disconnected"));
    expect((await pending).status).toBe(500);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("preserves the GitHub-specific Copilot catalog credential", async () => {
    connect("github");
    io.connection.providerSpecificData = { copilotToken: "selected-copilot-proof" };
    io.fetch.mockResolvedValueOnce(Response.json({ data: [
      { id: "fixture-copilot", capabilities: { type: "chat" } },
    ] }));
    expect((await response()).status).toBe(200);
    expect(io.fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer selected-copilot-proof");
  });

  it("preserves an access-token-only catalog connection without the API-key identity", async () => {
    connect("openai");
    delete io.connection.apiKey;
    io.fetch.mockResolvedValueOnce(Response.json({ data: [] }));
    expect((await response()).status).toBe(200);
    expect(io.fetch.mock.calls[0][1].headers).toMatchObject({ Authorization: "Bearer not-an-api-key" });
    expect(io.fetch.mock.calls[0][1].headers["User-Agent"]).toBeUndefined();
  });
});
