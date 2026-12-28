import { beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ fetch: vi.fn(), refresh: vi.fn(), success: vi.fn() }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));
vi.mock("open-sse/executors/index.js", () => ({ getExecutor: () => ({ refreshCredentials: io.refresh }) }));
import { handleEmbeddingsCore } from "open-sse/handlers/embeddingsCore.js";

const row = (index, embedding = [0.5, -0.25]) => ({ index, embedding, object: "embedding" });
const receipt = { prompt_tokens: 4, total_tokens: 4, cost: 0.12 };
const response = (...data) => Response.json({ object: "list", data, usage: receipt });
const bodyAt = (index = 0) => JSON.parse(io.fetch.mock.calls[index][1].body);
function embed(body, provider = "openai", model = "text-embedding-3-small", options = {}) {
  return handleEmbeddingsCore({
    body, modelInfo: { provider, model }, credentials: { apiKey: "synthetic", refreshToken: "fixture-refresh" },
    onRequestSuccess: io.success, ...options,
  });
}

beforeEach(() => { io.fetch.mockReset(); io.refresh.mockReset(); io.success.mockReset(); });

describe("embedding inputs and request controls", () => {
  it.each([
    ["openai", { input: ["", "b"] }], ["openai", { input: [1, "2"] }], ["openai", { input: [1.5] }],
    ["openai", { input: [-1] }], ["openai", { input: [Number.MAX_SAFE_INTEGER + 1] }],
    ["openai", { input: [[1], []] }], ["openai", { input: [[1], "two"] }], ["openai", { input: [null] }],
    ["openai", { input: "x", dimensions: 2.5 }], ["openai", { input: "x", dimensions: "2" }],
    ["openai", { input: "x", dimensions: 0 }], ["openai", { input: "x", encoding_format: "binary" }],
    ["openai", { input: "x", input_type: "query" }], ["gemini", { input: [1, 2] }],
    ["github", { input: [[0], [1]] }], ["voyage-ai", { input: "x", input_type: "passage" }],
    ["voyage-ai", { input: "x", output_dimension: 256, dimensions: 512 }],
    ["nvidia", { input: "x", input_type: "document" }], ["nvidia", { input: "x", modality: ["text", "image"] }],
    ["openrouter", { input: [{ type: "image_url", image_url: {} }] }],
    ["openrouter", { input: [["doc"]], input_type: "query" }],
  ])("rejects unsupported %s input before dispatch (%#)", async (provider, body) => {
    const result = await embed(body, provider);
    expect(result.status).toBe(400);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it("distinguishes a token sequence from a token batch and restores input order by index", async () => {
    io.fetch.mockResolvedValueOnce(response(row(0))).mockResolvedValueOnce(response(row(1, [2]), row(0, [1])));
    const single = await embed({ input: [0, 5, 3] });
    const batch = await embed({ input: [[0, 5], [3]] });
    expect((await single.response.json()).data).toEqual([row(0)]);
    expect((await batch.response.json()).data).toEqual([row(0, [1]), row(1, [2])]);
    expect(bodyAt().input).toEqual([0, 5, 3]);
    expect(bodyAt(1).input).toEqual([[0, 5], [3]]);
  });

  it("keeps NIM retrieval mode, explicit modality and truncation across one verified renewal", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ error: "expired" }, { status: 401 })).mockResolvedValueOnce(response(row(0), row(1)));
    io.refresh.mockResolvedValueOnce({ apiKey: "renewed" });
    const model = "nvidia/nemotron-3.5-embed-8b";
    const params = { input: ["document A", "document B"], input_type: "passage", modality: ["text", "text"], truncate: "NONE", dimensions: 2 };
    const result = await embed({ ...params, unknown_extension: "private", baseUrl: "https://not-a-target.invalid" }, "nvidia", model);
    expect(result.success).toBe(true);
    expect(bodyAt()).toEqual({ ...params, model, encoding_format: "float" });
    expect(bodyAt(1)).toEqual(bodyAt());
    expect(io.fetch.mock.calls.map(([url, init]) => [url, init.headers.Authorization])).toEqual([
      ["https://integrate.api.nvidia.com/v1/embeddings", "Bearer synthetic"],
      ["https://integrate.api.nvidia.com/v1/embeddings", "Bearer renewed"],
    ]);
  });

  it.each([
    [{}, "input_type"], [{ input_type: "query", modality: "image" }, "modality"],
    [{ input_type: "passage", truncate: "START" }, "truncate"],
    [{ input_type: "query", dimensions: 4097 }, "dimensions"],
  ])("requires valid explicit controls for the asymmetric NIM route (%#)", async (params, field) => {
    const result = await embed({ input: "query", ...params }, "nvidia", "nvidia/nemotron-3.5-embed-8b");
    expect(result.status).toBe(400);
    expect((await result.response.json()).error.param).toBe(field);
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it("checks the documented native NIM width without injecting a dimensions override", async () => {
    io.fetch.mockResolvedValueOnce(response(row(0)));
    const body = { input: "query", input_type: "query" };
    const model = "nvidia/nemotron-3.5-embed-8b";
    expect(await embed(body, "nvidia", model)).toMatchObject({ success: false, status: 502, usage: receipt });
    expect(bodyAt()).toEqual({ ...body, model, encoding_format: "float" });
  });

  it("forwards a NIM query without injecting a role into symmetric or unrelated models", async () => {
    io.fetch.mockImplementation(async () => response(row(0)));
    await embed({ input: "query", input_type: "query" }, "nvidia", "nvidia/nv-embedqa-e5-v5");
    await embed({ input: "plain" }, "nvidia", "nvidia/nvclip");
    await embed({ input: "plain" }, "openai");
    expect(bodyAt().input_type).toBe("query");
    expect(bodyAt(1)).not.toHaveProperty("input_type");
    expect(bodyAt(2)).not.toHaveProperty("input_type");
  });

  it("uses native Voyage output_dimension, input_type and false truncation, omitting the invalid float encoding", async () => {
    io.fetch.mockResolvedValueOnce(response(row(0, Array(256).fill(0.125))));
    const model = "voyage-4";
    const result = await embed({ input: "text", dimensions: 256, input_type: "document", truncation: false }, "voyage-ai", model);
    expect(result.success).toBe(true);
    expect(bodyAt()).toEqual({ model, input: "text", output_dimension: 256, input_type: "document", truncation: false });
    expect((await embed({ input: "text", dimensions: 513 }, "voyage-ai", model)).status).toBe(400);
    expect(io.fetch).toHaveBeenCalledOnce();
  });

  it("maps dimension and encoding names without conflating a typed Jina batch with a single document", async () => {
    io.fetch.mockResolvedValueOnce(response(row(0))).mockResolvedValueOnce(response(row(0), row(1)));
    const result = await embed({ input: "code", dimensions: 2 }, "mistral", "codestral-embed-2505");
    expect(result.success).toBe(true);
    expect(bodyAt()).toEqual({ model: "codestral-embed-2505", input: "code", output_dimension: 2, encoding_format: "float" });
    const input = [{ text: "caption" }, { image: "https://fixture.invalid/image.png" }];
    const jina = await embed({ input, dimensions: 2, encoding_format: "base64", task: "retrieval.passage" }, "jina-ai", "jina-embeddings-v4");
    expect((await jina.response.json()).data.map(item => item.embedding)).toEqual(["AAAAPwAAgL4=", "AAAAPwAAgL4="]);
    expect(bodyAt(1)).toEqual({ model: "jina-embeddings-v4", input, dimensions: 2, embedding_type: "base64", task: "retrieval.passage" });
  });

  it("groups flat OpenRouter text/image parts as one vector, preserving already grouped batches", async () => {
    const model = "nvidia/llama-nemotron-embed-vl-1b-v2:free";
    const parts = [{ type: "text", text: "caption" }, { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }];
    const batch = [{ content: parts }, { content: [parts[1]] }];
    io.fetch.mockResolvedValueOnce(response(row(0))).mockResolvedValueOnce(response(row(0), row(1)));
    expect((await embed({ input: parts, input_type: "search_document" }, "openrouter", model)).success).toBe(true);
    expect(bodyAt()).toEqual({ model, input: [{ content: parts }], input_type: "search_document", encoding_format: "float" });
    expect((await embed({ input: batch }, "openrouter", model)).success).toBe(true);
    expect(bodyAt(1).input).toEqual(batch);
  });

  it("checks OpenRouter contextual results against the original document and global chunk index", async () => {
    const input = [["one", "two"], ["three"]];
    const model = "perplexity/pplx-embed-context-v1-4b";
    const rows = [0, 0, 1].map((document_index, index) => ({ ...row(index), document_index }));
    io.fetch.mockResolvedValueOnce(response(...rows)).mockResolvedValueOnce(response(rows[0], { ...rows[1], document_index: 1 }, rows[2]));
    const request = { input, input_type: "document" };
    expect((await embed(request, "openrouter", model)).success).toBe(true);
    expect(bodyAt().input).toEqual(input);
    expect((await embed(request, "openrouter", model)).status).toBe(502);
    expect(io.success).toHaveBeenCalledOnce();
  });
});

describe("Workers AI account-scoped OpenAI embeddings", () => {
  const model = "@cf/baai/bge-base-en-v1.5";
  const invoke = (body = {}, accountId = "fixture-account", options = {}) => embed({ input: "test", ...body },
    "cloudflare-ai", model, { credentials: { apiKey: "fixture", providerSpecificData: { accountId } }, ...options });

  it.each(["", "bad/account", "../other", "account?query", "#fragment", ["not-a-string"]])(
    "never sends an account credential for an invalid account identifier (%#)", async id => {
      const result = await invoke({}, id);
      expect(result).toMatchObject({ status: 400, localFailure: true });
      expect(io.fetch).not.toHaveBeenCalled();
    });

  it.each([{ input: [101, 102] }, { dimensions: 256 }, { input_type: "query" }, { pooling: "cls" }])(
    "refuses incompatible embedding controls before dialing (%#)", async controls => {
      expect((await invoke(controls)).status).toBe(400);
      expect(io.fetch).not.toHaveBeenCalled();
    });

  it.each([
    { data: [row(0)] },
    { model: "other", data: [row(0, Array(768).fill(0))] },
    { errors: [{ code: 1010 }], data: [row(0, Array(768).fill(0))] },
    { result: { data: [Array(768).fill(0)] } },
  ])("retains the bill on a wrong-width, conflicting or failed envelope (%#)", async data => {
    io.fetch.mockResolvedValueOnce(Response.json({ ...data, usage: receipt }));
    const result = await invoke();
    expect(result).toMatchObject({ success: false, status: 502, usage: receipt });
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(io.success).not.toHaveBeenCalled();
    expect(io.fetch).toHaveBeenCalledOnce();
  });

  it("refuses an ambiguous unindexed batch rather than attaching vectors to the wrong text", async () => {
    io.fetch.mockResolvedValueOnce(response({ embedding: Array(768).fill(0) }, { embedding: Array(768).fill(1) }));
    expect(await invoke({ input: ["one", "two"] })).toMatchObject({ status: 502, usage: receipt });
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.success).not.toHaveBeenCalled();
  });

  it("keeps the configured proxy, refuses redirects, and cancels a stalled Workers AI read", async () => {
    const caller = new AbortController();
    const started = Promise.withResolvers();
    const cancel = vi.fn();
    const proxyOptions = { strictProxy: true, connectionProxyUrl: "http://fixture.invalid" };
    io.fetch.mockResolvedValueOnce(new Response(new ReadableStream({
      pull() { started.resolve(); }, cancel,
    }, { highWaterMark: 0 })));
    const pending = invoke({}, "fixture-account", { clientSignal: caller.signal, proxyOptions });
    await started.promise;
    caller.abort(new Error("caller left"));
    expect(await pending).toMatchObject({ success: false, status: 499 });
    const [url, init, policy] = io.fetch.mock.calls[0];
    expect(url).toBe("https://api.cloudflare.com/client/v4/accounts/fixture-account/ai/v1/embeddings");
    expect(policy).toBe(proxyOptions);
    expect(init.redirect).toBe("error");
    expect(init.signal.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
    expect(io.success).not.toHaveBeenCalled();
    expect(io.fetch).toHaveBeenCalledOnce();
  });
});

describe("embedding vector integrity", () => {
  it.each([
    ["wrong width", { dimensions: 3 }, [row(0)]],
    ["unequal widths", { input: ["x", "y"] }, [row(0), row(1, [1])]],
    ["repeated row", { input: ["x", "y"] }, [row(0), row(0)]],
    ["unindexed row", { input: ["x", "y"] }, [row(0), { embedding: [1, 2] }]],
    ["malformed row", { input: ["x", "y"] }, [row(0), null]],
    ["row error", {}, [{ ...row(0), error: { message: "not a vector" } }]],
    ["failed row", {}, [{ ...row(0), status: "failed" }]],
    ["float32 overflow", {}, [row(0, [1e100])]],
    ["wrong encoding", {}, [row(0, "AAAAPw==")]],
    ["mixed encodings", { input: ["x", "y"], encoding_format: "base64" }, [row(0, "AAAAPw=="), row(1, [1])]],
    ["trailing partial float", { encoding_format: "base64" }, [row(0, "AQID")]],
    ["noncanonical padding", { encoding_format: "base64" }, [row(0, "AAAAPx==")]],
    ["nonfinite binary", { encoding_format: "base64" }, [row(0, "AACAfw==")]],
    ["wrong decoded width", { dimensions: 2, encoding_format: "base64" }, [row(0, "AAAAPw==")]],
  ])("rejects %s without discarding the bill or replaying", async (_label, extra, data) => {
    io.fetch.mockResolvedValueOnce(response(...data));
    const result = await embed({ input: "test", ...extra });
    expect(result).toMatchObject({ success: false, status: 502, usage: receipt });
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(io.success).not.toHaveBeenCalled();
    expect(io.fetch).toHaveBeenCalledOnce();
  });

  it("does not confirm an incomplete envelope containing apparently valid rows", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ data: [row(0)], status: "pending", usage: receipt }));
    const result = await embed({ input: "text" });
    expect(result).toMatchObject({ status: 502, success: false, usage: receipt });
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(io.success).not.toHaveBeenCalled();
  });

  it("delivers little-endian base64 from native numeric Gemini values and preserves already encoded OpenAI vectors", async () => {
    const expected = "AAAAPwAAgL4=";
    io.fetch.mockResolvedValueOnce(Response.json({ embedding: { values: [0.5, -0.25] } })).mockResolvedValueOnce(response(row(0, expected)));
    const request = { input: "test", dimensions: 2, encoding_format: "base64" };
    for (const [provider, model] of [["gemini", "gemini-embedding-2"], ["openai", "text-embedding-3-small"]]) {
      const result = await embed(request, provider, model);
      expect((await result.response.json()).data).toEqual([row(0, expected)]);
    }
    expect(bodyAt().outputDimensionality).toBe(2);
    expect(bodyAt()).not.toHaveProperty("encoding_format");
    expect(bodyAt(1).encoding_format).toBe("base64");
  });

  it("bounds a stalled header wait and discards its late body without another attempt", async () => {
    const deadline = new AbortController();
    const pending = Promise.withResolvers();
    io.fetch.mockReturnValueOnce(pending.promise);
    const request = embed({ input: "test" }, "openai", "text-embedding-3-small", { deadline: deadline.signal });
    deadline.abort(new Error("expired"));
    const result = await request;
    expect(result.status).toBe(502);
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    const cancel = vi.fn();
    pending.resolve(new Response(new ReadableStream({ cancel })));
    await pending.promise;
    expect(cancel).toHaveBeenCalledOnce();
    expect(io.fetch).toHaveBeenCalledOnce();
  });
});
