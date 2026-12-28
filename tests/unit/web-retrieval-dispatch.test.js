import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Agent } from "undici/index.js";
import { handleSearch } from "@/sse/handlers/search.js";
import { handleFetch } from "@/sse/handlers/fetch.js";
import { resetRateLimiter } from "@/lib/rateLimit/v1Limiter.js";

// Exercise the actual app, combo, guard, wire adapter, bounded decoder and
// account outcome. Replace only external I/O and use no live network routes.
const io = vi.hoisted(() => ({
  dns: vi.fn(), pinned: vi.fn(), chat: vi.fn(), select: vi.fn(), refresh: vi.fn(),
  clear: vi.fn(), mark: vi.fn(), update: vi.fn(), record: vi.fn(), combos: vi.fn(),
}));
vi.mock("node:dns", async original => {
  const actual = await original();
  return { ...actual, default: { ...actual.default, promises: { ...actual.default.promises, lookup: io.dns } } };
});
vi.mock("undici/index.js", async original => ({ ...await original(), fetch: io.pinned }));
vi.mock("open-sse/utils/proxyFetch.js", async original => ({ ...await original(), proxyAwareFetch: io.chat }));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({}), getCombos: io.combos, isApiKeyRequired: () => false, updateProviderConnection: io.update,
}));
vi.mock("@/lib/usageDb.js", () => ({ enqueueRequestUsage: io.record }));
vi.mock("@/sse/services/auth.js", () => ({
  extractApiKey: () => null, isValidApiKey: vi.fn(), getProviderCredentials: io.select,
  clearAccountError: io.clear, markAccountUnavailable: io.mark,
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({ checkAndRefreshToken: io.refresh }));
vi.mock("@/sse/utils/logger.js", () => ({
  debug: vi.fn(), info: vi.fn(), request: vi.fn(), warn: vi.fn(), error: vi.fn(), maskKey: vi.fn(),
}));

const page = "https://example.org/source";
const fixture = { connectionId: "synthetic-account", apiKey: "fixture-search" };
function web(kind, model, fields = {}, headers) {
  const search = kind === "search";
  const body = { model, ...(search ? { query: "Recent results" } : { url: page }), ...fields };
  const request = new Request(`http://localhost/v1/${search ? "search" : "web/fetch"}`, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  return search ? handleSearch(request) : handleFetch(request);
}
function combo(kind, first, fields) {
  io.combos.mockResolvedValue([{ name: "retrieval", models: [first, "exa"] }]);
  return web(kind, "retrieval", fields);
}
async function expectTerminal(response, status, dispatch = io.pinned) {
  expect(response.status).toBe(status);
  expect(response.headers.get("x-should-retry")).toBe("false");
  expect(response.headers.get("retry-after")).toBeNull();
  expect(await response.text()).not.toContain("private fixture");
  expect(dispatch).toHaveBeenCalledOnce();
  expect(io.mark).not.toHaveBeenCalled();
  expect(io.clear).not.toHaveBeenCalled();
  expect(io.update).not.toHaveBeenCalled();
}

beforeEach(() => {
  resetRateLimiter();
  vi.resetAllMocks();
  io.select.mockImplementation(async (_provider, excluded) => excluded.size ? null : fixture);
  io.refresh.mockImplementation(async (_provider, account) => account);
  io.mark.mockResolvedValue({ shouldFallback: true });
  io.record.mockResolvedValue({ accepted: true });
  io.combos.mockResolvedValue([]);
  io.dns.mockImplementation(async host => [{ family: 4, address: host === "localhost" ? "127.0.0.1" : "93.184.216.34" }]);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected direct HTTP"); }));
});
afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  resetRateLimiter();
});

describe("single page extraction", () => {
  it.each(["text/html; charset=iso-8859-1", "application/pdf", "text/plain"])("decodes Ollama's JSON once under the page type %s", async type => {
    io.pinned.mockResolvedValueOnce(new Response(JSON.stringify({ title: "Title", content: "  A\u{1d11e}BC  ",
      links: ["https://example.org/ok", "file:///abc", "http://localhost/private", "https://name:pass@example.org/a"] }),
    { headers: { "content-type": type } }));
    const response = await web("fetch", "ollama/fetch", { max_characters: 4 });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ provider: "ollama", url: page, title: "Title", links: ["https://example.org/ok"],
      content: { format: "markdown", text: "  A", length: 3 } });
    const [url, init] = io.pinned.mock.calls[0];
    expect(url.href).toBe("https://ollama.com/api/web_fetch");
    expect(init.dispatcher).toBeInstanceOf(Agent);
    expect(init.redirect).toBe("manual");
    expect(init.headers.get("authorization")).toBe(`Bearer ${fixture.apiKey}`);
    expect(JSON.parse(init.body)).toEqual({ url: page });
    expect(io.clear).toHaveBeenCalledExactlyOnceWith(fixture.connectionId, fixture, "webfetch:ollama");
  });

  it.each(["{", "<html>private fixture</html>", '{}', '{"content":null}', '{"content":""}', '{"content":"  \\r\\n\\t"}',
    '{"content":"private fixture","status":"failed"}', '{"content":"private fixture","error":"invalid"}'])(
    "rejects a blank or malfunctioning Ollama 200 without paid fallback %#", async body => {
    io.pinned.mockResolvedValueOnce(new Response(body, { headers: { "content-type": "text/html" } }));
    await expectTerminal(await combo("fetch", "ollama/fetch"), 502);
  });

  it.each([
    ["tavily", { results: [{ url: "https://example.org/other", raw_content: "private fixture" }] }, 502],
    ["exa", { statuses: [{ id: "https://example.org/other", status: "success" }], results: [{ text: "private fixture" }] }, 502],
    ["firecrawl", { success: true, data: { markdown: "private fixture", metadata: { sourceURL: page, statusCode: 404 } } }, 422],
  ])("does not present mismatched or failed %s results as the requested page", async (provider, payload, status) => {
    io.pinned.mockResolvedValueOnce(Response.json(payload));
    await expectTerminal(await combo("fetch", provider), status);
  });

  it("accepts equivalent echoed origins and retains the native Tavily title and credit units", async () => {
    io.pinned.mockResolvedValueOnce(Response.json({ results: [{ title: "Native", url: "https://EXAMPLE.org:443/source", raw_content: "text" }],
      usage: { credits: 2 } }));
    const response = await web("fetch", "tavily", { url: `${page}#part` });
    expect(await response.json()).toMatchObject({ title: "Native", url: `${page}#part`, content: { text: "text" },
      usage: { provider_credits_used: 2 } });
  });

  it("keeps a measured zero Exa extraction cost above an estimated rate", async () => {
    io.pinned.mockResolvedValueOnce(Response.json({ results: [{ url: page, text: "text" }], costDollars: { total: 0 } }));
    expect(await (await web("fetch", "exa")).json()).toMatchObject({ usage: { fetch_cost_usd: 0 } });
  });
});

describe("guarded web errors and account ownership", () => {
  it.each([
    ["search", { stream: true }], ["search", { max_results: 0 }],
    ["search", { provider_options: { tavily: { include_image_descriptions: true } } }],
    ["fetch", { max_characters: -1 }], ["fetch", { stream: true }],
  ])("rejects invalid %s controls before credential selection or refresh %#", async (kind, fields) => {
    const response = await web(kind, "tavily", fields);
    expect(response.status).toBe(400);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(io.select).not.toHaveBeenCalled();
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.pinned).not.toHaveBeenCalled();
  });

  it.each([
    ["search", "tavily", { usage: { credits: 2 } }], ["search", "exa", { costDollars: { total: 0.04 } }],
    ["search", "tavily", { results: [{ url: page }] }], ["fetch", "ollama", { content: "partial" }],
    ["fetch", "firecrawl", { data: { metadata: { creditsUsed: 1 } } }], ["fetch", "ollama", { usage: { total_tokens: 9 } }],
    ["fetch", "ollama", { should_retry: false }],
  ])("prevents replay for mixed %s error and work envelopes from %s %#", async (kind, provider, work) => {
    io.pinned.mockResolvedValueOnce(Response.json({ error: { message: "private fixture" }, ...work },
      { status: 503, headers: { "retry-after": "100" } }));
    await expectTerminal(await combo(kind, provider), 503);
    expect(io.select).toHaveBeenCalledOnce();
    expect(io.record).not.toHaveBeenCalled();
  });

  it.each(["search", "fetch"])("keeps an explicit %s HTTP veto and status even under a page MIME type", async kind => {
    io.pinned.mockResolvedValueOnce(new Response('{"error":"private fixture"}', {
      status: 429, headers: { "content-type": "text/html", "x-should-retry": "true, FALSE", "retry-after": "15" },
    }));
    await expectTerminal(await combo(kind, "tavily"), 429);
  });

  it.each([
    () => Response.json({ error: { code: "account_suspended" } }, { status: 403, headers: { "content-length": "4000" } }),
    () => new Response('{"error":', { status: 429, headers: { "content-type": "application/json" } }),
    () => new Response("private fixture", { status: 502 }),
  ])("keeps malformed or incomplete failure evidence terminal %#", async makeResponse => {
    const upstream = makeResponse();
    io.pinned.mockResolvedValueOnce(upstream);
    await expectTerminal(await combo("fetch", "ollama"), upstream.status);
  });

  it.each([["search", 503], ["fetch", 429]])("preserves a measured reset through exhausted %s accounts", async (kind, status) => {
    vi.useFakeTimers();
    const reset = Date.now() + 19_000;
    io.pinned.mockResolvedValueOnce(Response.json({ error: { message: "Rate limit" } },
      { status, headers: { "retry-after": "19", "x-request-id": "fixture-request" } }));
    const response = await web(kind, "tavily");
    expect(response.status).toBe(status);
    expect(response.headers.get("retry-after")).toBe("19");
    expect(response.headers.get("x-request-id")).toBe("fixture-request");
    expect(io.mark.mock.calls[0].slice(3, 6)).toEqual(["tavily", `web${kind}:tavily`, reset]);
    expect(io.pinned).toHaveBeenCalledOnce();
  });

  it("distinguishes GLM's balance denial from a fresh rate-limit window", async () => {
    io.pinned.mockResolvedValueOnce(Response.json({ error: { code: "1113", message: "余额不足或无可用资源包,请充值。" } }, { status: 429 }));
    const response = await web("search", "glm");
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBeNull();
    expect((await response.json()).error.code).toBe("insufficient_credits");
    expect(io.mark.mock.calls[0].slice(1, 5)).toEqual([503, "Insufficient balance", "glm", "websearch:glm"]);
  });

  it.each(["search", "fetch"])("does not replay a completed %s on a failed health write", async kind => {
    io.clear.mockRejectedValueOnce(new Error("private fixture"));
    io.pinned.mockResolvedValueOnce(Response.json({ results: [{ url: page, raw_content: "done", content: "done" }] }));
    const response = await combo(kind, "tavily");
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("done");
    expect(io.pinned).toHaveBeenCalledOnce();
  });

  it("uses the linked Ollama credential only when the search account is absent, without touching its chat scope", async () => {
    io.select.mockResolvedValueOnce(null);
    io.pinned.mockResolvedValueOnce(Response.json({ results: [{ url: page, title: "Result" }] }));
    const response = await web("search", "ollama-search/search", { max_results: 45 });
    expect(response.status).toBe(200);
    expect(io.select.mock.calls.map(([provider]) => provider)).toEqual(["ollama-search", "ollama"]);
    expect(io.pinned.mock.calls[0][0].href).toBe("https://ollama.com/api/web_search");
    expect(JSON.parse(io.pinned.mock.calls[0][1].body).max_results).toBe(10);
    expect(io.clear).toHaveBeenCalledExactlyOnceWith(fixture.connectionId, fixture, "websearch:ollama-search");
  });
});

describe("dedicated account egress and operator-only private search", () => {
  const excluded = { connectionProxyEnabled: true, connectionProxyUrl: "http://127.0.0.1:9", proxyPoolId: "selected",
    connectionNoProxy: "other.example, .tavily.com" };

  it("honors an explicit non-strict account exclusion only through the pinned registered search endpoint", async () => {
    io.select.mockResolvedValueOnce({ ...fixture, providerSpecificData: excluded });
    io.pinned.mockResolvedValueOnce(Response.json({ results: [{ url: page }] }));
    const response = await web("search", "tavily");
    expect(response.status).toBe(200);
    const [url, init] = io.pinned.mock.calls[0];
    expect(url.href).toBe("https://api.tavily.com/search");
    expect(io.dns).toHaveBeenCalledExactlyOnceWith("api.tavily.com", { all: true, verbatim: true });
    expect(init.dispatcher).toBeInstanceOf(Agent);
    expect(init.redirect).toBe("manual");
    expect(io.chat).not.toHaveBeenCalled();
  });

  it.each([
    [{ connectionNoProxy: "somewhere.example" }], [{ strictProxy: true }], [{ connectionProxyUrl: "" }],
    [{ vercelRelayUrl: "https://relay.example/" }], [{ baseUrl: "https://operator.example/search" }],
    [{}, { provider_options: { baseUrl: "https://api.tavily.com/custom" } }],
  ])("fails closed before refresh outside the confirmed static exclusion %#", async (overrides, fields) => {
    io.select.mockResolvedValueOnce({ ...fixture, providerSpecificData: { ...excluded, ...overrides } });
    const response = await combo("search", "tavily", fields);
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.dns).not.toHaveBeenCalled();
    expect(io.pinned).not.toHaveBeenCalled();
    expect(io.mark).not.toHaveBeenCalled();
  });

  it("keeps SearXNG local-only, distinguishes unavailable engines from empty matches and preserves its reported count", async () => {
    vi.stubEnv("KITSUNE_ROUTER_PEER_TOKEN", "retrieval-test-peer");
    const headers = { "x-kitsune-router-peer-token": "retrieval-test-peer", "x-kitsune-router-real-ip": "127.0.0.1" };
    io.pinned.mockResolvedValueOnce(Response.json({ results: [], unresponsive_engines: [["engine", "private fixture"]] }))
      .mockResolvedValueOnce(Response.json({ results: [], unresponsive_engines: [], number_of_results: 0 }))
      .mockResolvedValueOnce(Response.json({ results: [{ url: page }], number_of_results: 51 }));
    await expectTerminal(await web("search", "searxng", {}, headers), 502);
    const empty = await web("search", "searxng", {}, headers);
    expect(await empty.json()).toMatchObject({ results: [], metrics: { total_results_available: 0 } });
    const ok = await web("search", "searxng", { search_type: "news", language: "en", offset: 10, max_results: 5 }, headers);
    expect((await ok.json()).metrics.total_results_available).toBe(51);
    const [url, init] = io.pinned.mock.calls[2];
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ categories: "news", language: "en", pageno: "3", format: "json" });
    expect(init.redirect).toBe("manual");
    expect(init.dispatcher).toBeInstanceOf(Agent);
    expect((await web("search", "searxng", { trustedLocal: true }, { ...headers, "x-kitsune-router-via-proxy": "1" })).status).toBe(502);
    expect((await web("search", "searxng", { provider_options: { baseUrl: "http://localhost:8888" } }, headers)).status).toBe(400);
    expect(io.pinned).toHaveBeenCalledTimes(3);
    expect(io.select).not.toHaveBeenCalled();
  });
});

describe("grounded answer and citation integrity", () => {
  it("binds snake-case UTF-8 segments to visible parts without quoting hidden or mismatched text", async () => {
    const quote = "東京";
    const visible = `Uncited sentence. 雪 ${quote} and more.`;
    const start = Buffer.byteLength("雪 ");
    const end = start + Buffer.byteLength(quote);
    io.chat.mockResolvedValueOnce(Response.json({
      candidates: null, usageMetadata: null,
      response: { candidates: [{ finish_reason: "STOP", content: { role: "model", parts: [
        { text: "private fixture", thought: true }, { text: "Uncited sentence. " }, { text: `雪 ${quote} and more.` },
      ] }, grounding_metadata: {
        grounding_chunks: [{ web: { uri: "http://localhost/hidden" } }, { web: { uri: page, title: "Source" } }, { web: { uri: page } }],
        grounding_supports: [
          { segment: { part_index: 0, text: "private fixture" }, grounding_chunk_indices: [1] },
          { segment: { part_index: 1, text: "Uncited sentence." }, grounding_chunk_indices: [99] },
          { segment: { part_index: 2, start_index: start, end_index: end }, grounding_chunk_indices: [0, 2] },
          { segment: { part_index: 2, start_index: start + 1, end_index: end }, grounding_chunk_indices: [1] },
          { segment: { part_index: 2, start_index: start, end_index: end, text: "more" }, grounding_chunk_indices: [1] },
        ],
      } }], usage_metadata: { total_token_count: 19 } },
    }));
    const response = await web("search", "gemini", { max_results: 1 });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.answer.text).toBe(visible);
    expect(data.results).toHaveLength(1);
    expect(data.results[0]).toMatchObject({ url: page, title: "Source", snippet: quote, content: visible, citation: { rank: 1 } });
    expect(data.usage.llm_tokens).toBe(19);
    expect(JSON.stringify(data)).not.toContain("private fixture");
    expect(io.record).toHaveBeenCalledOnce();
    expect(io.record.mock.calls[0][0]).toMatchObject({ provider: "gemini", status: "ok", tokens: { total_tokens: 19 } });
    expect(io.pinned).not.toHaveBeenCalled();
  });

  it.each([
    [{ finish_reason: "MAX_TOKENS" }, {}, 502],
    [{ finishReason: "MALFORMED_FUNCTION_CALL" }, {}, 502],
    [{ finish_reason: "SAFETY" }, {}, 400],
    [{ finishReason: "STOP" }, { prompt_feedback: { block_reason: "BLOCKLIST" } }, 400],
    [{ finish_reason: "STOP" }, { status: "incomplete" }, 502],
  ])("keeps failed Google terminals request-scoped and accounts once for prior usage %#", async (finish, extra, status) => {
    io.chat.mockResolvedValueOnce(Response.json({ response: { ...extra, candidates: [{ ...finish,
      content: { parts: [{ text: "private fixture" }] }, groundingMetadata: { groundingChunks: [{ web: { uri: page } }] } }],
      usage_metadata: { prompt_token_count: 5, candidates_token_count: 2, total_token_count: 7 } } }));
    await expectTerminal(await combo("search", "gemini"), status, io.chat);
    expect(io.record).toHaveBeenCalledOnce();
    expect(io.record.mock.calls[0][0]).toMatchObject({ provider: "gemini", status: "error", tokens: { total_tokens: 7 } });
    expect(io.pinned).not.toHaveBeenCalled();
  });

  it.each([
    [503, "UNAVAILABLE", [], { "retry-after": "17" }],
    [503, "UNAVAILABLE", [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "17s" }], {}],
    [429, "RESOURCE_EXHAUSTED", [], { "retry-after": "17" }],
  ])("preserves a confirmed Google %i reset on the search lock and final response %#", async (status, name, details, headers) => {
    vi.useFakeTimers();
    const deadline = Date.now() + 17_000;
    io.chat.mockResolvedValueOnce(Response.json({ error: { code: status, status: name, message: "Temporarily unavailable", details } },
      { status, headers }));
    const response = await web("search", "gemini");
    expect(response.status).toBe(status);
    expect(response.headers.get("retry-after")).toBe("17");
    expect(io.mark.mock.calls[0].slice(3, 6)).toEqual(["gemini", "websearch:gemini", deadline]);
    expect(io.record).not.toHaveBeenCalled();
    expect(io.chat).toHaveBeenCalledOnce();
  });

  it.each([
    ["openai", { incomplete_details: { reason: "max_output_tokens" }, output: [
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "private fixture" }] }] }],
    ["openai", { output: [{ type: "web_search_call", action: { sources: [{ type: "url", url: page }] } },
      { type: "message", role: "assistant", content: [{ type: "refusal", refusal: "private fixture" }] }] }],
    ["perplexity", { choices: [{ finish_reason: "length", message: { content: "private fixture" } }], citations: [page] }],
    ["kimi", { choices: [{ finish_reason: "tool_calls", message: { content: "private fixture",
      tool_calls: [{ function: { name: "unrelated", arguments: JSON.stringify({ results: [{ url: page }] }) } }] } }] }],
    ["kimi", { choices: [{ finish_reason: "tool_calls", message: { content: "private fixture",
      tool_calls: [{ function: { name: "$web_search", arguments: "{}" } }] } }] }],
  ])("does not treat truncated, refused or pending %s search output as completed %#", async (provider, data) => {
    io.chat.mockResolvedValueOnce(Response.json({ ...data, usage: { total_tokens: 3 } }));
    await expectTerminal(await combo("search", provider), 502, io.chat);
    expect(io.record).toHaveBeenCalledOnce();
    expect(io.record.mock.calls[0][0]).toMatchObject({ provider, status: "error", tokens: { total_tokens: 3 } });
    expect(io.pinned).not.toHaveBeenCalled();
  });

  it("keeps Responses item, action and root source receipts after quoted annotations without reading tool or reasoning text", async () => {
    io.chat.mockResolvedValueOnce(Response.json({ status: "completed", results: [{ url: `${page}/outside` }], output: [
      { type: "reasoning", results: [{ url: `${page}/reasoning` }] },
      { type: "web_search_call", status: "completed", results: [{ url: page }, { url: `${page}/inside`, title: "Item" }],
        action: { sources: [{ type: "url", url: `${page}/action` }, { type: "url", url: "http://localhost/" }] } },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Answer", annotations: [
        { type: "url_citation", url: page, title: "Quoted" },
      ] }] },
    ] }));
    const response = await web("search", "xai");
    const data = await response.json();
    expect(data.results.map(({ url, title, position }) => [url, title, position])).toEqual([
      [page, "Quoted", 1], [`${page}/inside`, "Item", 2], [`${page}/action`, "", 3], [`${page}/outside`, "", 4],
    ]);
    expect(io.chat).toHaveBeenCalledOnce();
    expect(io.pinned).not.toHaveBeenCalled();
  });

  it("uses only native search results and output annotations for Agent search", async () => {
    io.chat.mockResolvedValueOnce(Response.json({ status: "completed", output: [
      { type: "reasoning", results: [{ url: `${page}/reasoning`, snippet: "private fixture" }] },
      { type: "search_results", status: "completed", results: [{ url: `${page}/secondary`, snippet: "Secondary" }] },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Answer", annotations: [
        { type: "url_citation", url: page, title: "Primary", content: "private fixture" },
      ] }] },
    ] }));
    const response = await web("search", "perplexity-agent/perplexity/sonar");
    const data = await response.json();
    expect(data.results.map(({ url, snippet }) => [url, snippet])).toEqual([[page, ""], [`${page}/secondary`, "Secondary"]]);
    expect(data.answer.model).toBe("perplexity/sonar");
    expect(JSON.stringify(data)).not.toContain("private fixture");
    expect(io.chat).toHaveBeenCalledOnce();
    expect(io.pinned).not.toHaveBeenCalled();
  });

  it("joins Sonar citations to out-of-order source metadata by URL and retains unquoted sources", async () => {
    io.chat.mockResolvedValueOnce(Response.json({
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Answer" } }],
      citations: [page, page, "http://localhost/invalid"],
      search_results: [{ url: `${page}/second`, title: "Second" }, { url: page, date: "2026-10-01", title: "First", snippet: "Extract" }],
    }));
    const response = await web("search", "perplexity", { content_options: { snippet: false } });
    const data = await response.json();
    expect(data.results.map(({ url, title, snippet, published_at }) => [url, title, snippet, published_at])).toEqual([
      [page, "First", "", "2026-10-01"], [`${page}/second`, "Second", "", null],
    ]);
    expect(io.chat).toHaveBeenCalledOnce();
  });
});
