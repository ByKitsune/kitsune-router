import { afterEach, describe, expect, it, vi } from "vitest";
import { AI_PROVIDERS } from "@/shared/constants/providers.js";
import { handleSearchCore } from "open-sse/handlers/search/index.js";
import { WEB_RESPONSE_MAX_BYTES } from "open-sse/config/mediaConfig.js";

const guarded = vi.hoisted(() => vi.fn());
vi.mock("@/shared/utils/ssrfGuard.js", async original => ({ ...await original(), fetchPublic: guarded }));

const query = "Recent news";
function search(id, options = {}, extra = {}) {
  const provider = AI_PROVIDERS[id];
  return handleSearchCore({ provider, providerConfig: provider.searchConfig, credentials: { apiKey: "test-search-key" },
    body: { query, ...options }, ...extra });
}

afterEach(() => {
  guarded.mockReset();
  vi.useRealTimers();
});

describe("provider-native JSON search controls", () => {
  it("sends current Exa contents and generic filters without mutating nested options or leaking another branch", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-03-31T10:00:00Z"));
    const options = {
      max_results: 2, time_range: "month", country: "GB", search_type: "news",
      domain_filter: ["example.com", "-other.example"], content_options: { max_characters: 6 },
      provider_options: { tavily: { include_answer: true }, exa: {
        type: "deep", category: "company", moderation: false, userLocation: "US",
        additionalQueries: ["News today"], startPublishedDate: "2023-01-01T00:00:00Z",
        contents: { summary: { query: "headline" }, extras: { links: 2 }, maxAgeHours: 0 },
      } },
    };
    const before = structuredClone(options);
    guarded.mockResolvedValueOnce(Response.json({ costDollars: { total: 0.038 }, results: [
      { title: "One", url: "https://example.com/1", id: "item", text: "Article text", highlights: ["News"],
        summary: "A summary", private: "not forwarded", extras: { links: ["https://example.com/2", "file:///etc/passwd"] } },
    ] }));
    const result = await search("exa", options);
    expect(result.success).toBe(true);
    const [url, init, policy] = guarded.mock.calls[0];
    expect(url).toBe("https://api.exa.ai/search");
    expect(init.headers["x-api-key"]).toBe("test-search-key");
    expect(policy.maxRedirects).toBe(0);
    expect(JSON.parse(init.body)).toEqual({
      query, numResults: 2, type: "deep", category: "news", moderation: false, userLocation: "GB",
      additionalQueries: ["News today"], startPublishedDate: "2024-02-29T10:00:00.000Z",
      includeDomains: ["example.com"], excludeDomains: ["other.example"],
      contents: { text: { maxCharacters: 6 }, highlights: true, summary: { query: "headline" }, extras: { links: 2 }, maxAgeHours: 0 },
    });
    expect(options).toEqual(before);
    expect(result.data.usage.search_cost_usd).toBe(0.038);
    expect(result.data.results[0]).toMatchObject({ snippet: "News", content: { text: "Articl", length: 6 } });
    expect(result.data.results[0].provider_raw).toEqual({ id: "item", highlights: ["News"], summary: "A summary", extras: { links: ["https://example.com/2"] } });
  });

  it("keeps Tavily finance, explicit false settings, native answer, usage and safe ranked citations", async () => {
    guarded.mockResolvedValueOnce(Response.json({ answer: "Reported figures", usage: { credits: 2 },
      images: [{ url: "https://example.org/news.png", description: "News" }, { url: "http://localhost/admin" }],
      results: [
        { url: "http://[::1]/admin" }, { url: "https://user:pw@example.org/" },
        { url: "https://example.org/a", raw_content: "Plain extract", favicon: "https://example.org/favicon.ico", images: ["https://example.org/i.png"] },
        { url: "https://example.org/a" }, { url: "https://example.org/b" },
      ],
    }));
    const result = await search("tavily", {
      max_results: 2, search_type: "finance", time_range: "week", language: "en", domain_filter: ["example.org"],
      content_options: { full_page: true, format: "text" },
      provider_options: { tavily: { language: "de", search_depth: "advanced", chunks_per_source: 2,
        include_answer: true, include_raw_content: false, include_domains_mode: "restrict", include_images: true,
        include_favicon: true, include_usage: true, exact_match: false, filter_by_language: true, safe_search: true } },
    });
    const [url, init] = guarded.mock.calls[0];
    expect(url).toBe("https://api.tavily.com/search");
    expect(JSON.parse(init.body)).toEqual({ query, max_results: 2, topic: "finance", time_range: "week", language: "en",
      include_domains: ["example.org"], search_depth: "advanced", chunks_per_source: 2, include_answer: true,
      include_raw_content: "text", include_domains_mode: "restrict", include_images: true, include_favicon: true,
      include_usage: true, exact_match: false, filter_by_language: true, safe_search: true });
    const data = await result.response.json();
    expect(data.usage).toEqual({ queries_used: 1, search_cost_usd: null, provider_credits_used: 2 });
    expect(data.answer).toEqual({ source: "tavily", text: "Reported figures" });
    expect(data.images).toEqual([{ url: "https://example.org/news.png", description: "News" }]);
    expect(data.results.map(item => [item.url, item.citation.rank, item.position])).toEqual([
      ["https://example.org/a", 1, 1], ["https://example.org/b", 2, 2],
    ]);
    expect(data.results[0]).toMatchObject({ content: { format: "text", text: "Plain extract" },
      provider_raw: { images: ["https://example.org/i.png"], favicon: "https://example.org/favicon.ico" } });
  });

  it.each([
    ["exa", { provider_options: { exa: { stream: true } } }],
    ["exa", { provider_options: { exa: { startPublishedDate: "2026-02-30T00:00:00Z" } } }],
    ["exa", { provider_options: { exa: { startPublishedDate: "2026-02-10T00:00:00Z", endPublishedDate: "2026-02-09T19:00:00Z" } } }],
    ["exa", { content_options: { format: "markdown" } }],
    ["exa", { provider_options: { exa: { contents: { text: { headers: { authorization: "unexpected" } } } } } }],
    ["tavily", { provider_options: { tavily: { baseUrl: "https://other.example/" } } }],
    ["tavily", { provider_options: { tavily: { include_answer: "maybe" } } }],
    ["tavily", { provider_options: { baseUrl: "https://other.example/search" } }],
    ["tavily", { provider_options: { proxyPoolId: "user-pick" } }],
    ["tavily", { domain_filter: [{ domain: "other.example" }] }],
    ["tavily", { provider_options: { tavily: { safe_search: true, search_depth: "fast" } } }],
    ["tavily", { provider_options: { tavily: { filter_by_language: true } } }],
    ["exa", { provider_options: { exa: { additionalQueries: ["another"] } } }],
    ["tavily", { max_results: -2 }], ["tavily", { search_type: "video" }],
    ["ollama-search", { search_type: "news" }], ["gemini", { domain_filter: ["example.org"] }],
  ])("rejects invalid or unsupported controls on %s before egress %#", async (id, options) => {
    const result = await search(id, options);
    expect(result).toMatchObject({ success: false, status: 400, localFailure: true, errorScope: "request" });
    expect(result.response.headers.get("x-should-retry")).toBe("false");
    expect(guarded).not.toHaveBeenCalled();
  });
});

describe("native details and result counts", () => {
  it("keeps native Exa text and highlight controls when generic switches enable them", async () => {
    const url = "https://example.org/source";
    const contents = {
      text: { maxCharacters: 73 }, highlights: { maxCharacters: 50, query: "Financial results" },
      summary: { query: "Highlights" }, extras: { links: 1, imageLinks: 2 },
      subpages: 2, subpageTarget: ["investors"], livecrawlTimeout: 1500, maxAgeHours: -1,
    };
    const native = {
      type: "deep", category: "financial report", userLocation: { country: "US", latitude: 0, longitude: 0 },
      moderation: false, objective: "Source comparison", systemPrompt: "Use official filings", compliance: "hipaa",
      startPublishedDate: "2026-10-01T00:00:00Z", endPublishedDate: "2026-11-01T00:00:00Z", contents,
    };
    guarded.mockResolvedValueOnce(Response.json({ results: [{
      url, title: "Example", text: "Complete", highlights: ["Revenue", "Expenses"], highlightScores: [0.9, 0.8],
      entities: [{ id: "entity", type: "company", properties: { name: "Example", url, private: "ignored", image: "file:///root" } }],
      subpages: [{ url: `${url}/investors`, summary: "Summary", text: "Statement", private: "ignored" }, { url: "http://localhost/" }],
      extras: { links: [url], imageLinks: ["javascript:bad", `${url}/image`] },
    }] }));
    const result = await search("exa", { content_options: { full_page: true, snippet: true }, provider_options: { exa: native } });
    expect(JSON.parse(guarded.mock.calls[0][1].body)).toMatchObject({ query, ...native });
    expect(result.data.results[0].provider_raw).toEqual({
      highlights: ["Revenue", "Expenses"], highlightScores: [0.9, 0.8],
      entities: [{ id: "entity", type: "company", properties: { name: "Example", url } }],
      subpages: [{ url: `${url}/investors`, title: null, publishedDate: null, summary: "Summary", text: "Statement" }],
      extras: { links: [url], imageLinks: [`${url}/image`] },
    });
    expect(result.data.metrics.total_results_available).toBeNull();
  });

  it("does not turn Tavily text into markdown on a generic full-page opt-in", async () => {
    guarded.mockResolvedValueOnce(Response.json({ results: [{ url: "https://example.org/", raw_content: "plain" }],
      usage: { credits: 0 } }));
    const result = await search("tavily", { content_options: { full_page: true }, provider_options: {
      tavily: { include_raw_content: "text", include_images: true, include_image_descriptions: true,
        include_usage: true, auto_parameters: false, exact_match: false, safe_search: false },
    } });
    expect(JSON.parse(guarded.mock.calls[0][1].body)).toMatchObject({ include_raw_content: "text", include_images: true,
      include_image_descriptions: true, include_usage: true, auto_parameters: false, exact_match: false, safe_search: false });
    expect(result.data.results[0].content).toEqual({ format: "text", text: "plain", length: 5 });
    expect(result.data.usage.provider_credits_used).toBe(0);
  });

  it("validates JSON-RPC ownership before presenting GLM tool results", async () => {
    const item = { title: "Result", link: "https://example.org/", content: "Source" };
    const reply = id => Response.json({ id, jsonrpc: "2.0", result: { content: [{ type: "text", text: JSON.stringify([item]) }] } });
    guarded.mockImplementationOnce((_url, init) => {
      const body = JSON.parse(init.body);
      expect(body.params).toEqual({ name: "web_search_prime", arguments: { search_query: query, count: 3 } });
      return reply(body.id);
    }).mockResolvedValueOnce(reply("other-request"));
    const first = await search("glm", { max_results: 3 });
    expect(first.data.results[0]).toMatchObject({ title: "Result", url: item.link, snippet: "Source" });
    const stale = await search("glm");
    expect(stale).toMatchObject({ success: false, status: 502, localFailure: true });
    expect(stale.response.headers.get("x-should-retry")).toBe("false");
  });

  it.each([
    ["serper", { message: "no results field" }], ["brave-search", { web: {} }],
    ["google-pse", { searchInformation: { totalResults: "7" } }], ["searchapi", { search_metadata: { status: "Processing" }, organic_results: [] }],
    ["jina-reader", { code: 429, data: [] }], ["youcom", { results: { news: [] } }],
    ["tavily", { status: "failed", results: [] }], ["exa", { results: [{ title: "missing source" }] }],
  ])("distinguishes a broken %s reply from an actual zero-result page", async (provider, payload) => {
    guarded.mockResolvedValueOnce(Response.json(payload));
    const result = await search(provider, provider === "google-pse" ? { provider_options: { cx: "cx-id" } } : {});
    expect(result).toMatchObject({ success: false, status: 502, localFailure: true });
    expect(result.response.headers.get("x-should-retry")).toBe("false");
  });

  it.each([
    ["google-pse", { searchInformation: { totalResults: "0" } }, 0],
    ["searchapi", { search_metadata: { status: "Success" }, organic_results: [], search_information: { total_results: "72" } }, 72],
    ["brave-search", { web: { results: [], totalCount: -1 } }, null],
    ["serper", { organic: [], searchParameters: { totalResults: 1.5 } }, null],
    ["tavily", { results: [] }, null],
  ])("keeps only a reported valid total for %s", async (provider, payload, expected) => {
    guarded.mockResolvedValueOnce(Response.json(payload));
    const result = await search(provider, provider === "google-pse" ? { provider_options: { cx: "cx-id" } } : {});
    expect(result.data).toMatchObject({ results: [], metrics: { total_results_available: expected } });
  });

  it("charges returned Xquik rows independently of the safe, deduplicated page", async () => {
    guarded.mockResolvedValueOnce(Response.json({ tweets: [{ id: "11" }, { id: "11" }, { id: "12" }, { id: "13" }] }));
    const result = await search("xquik", { max_results: 2 });
    expect(result.data.results.map(item => item.url)).toEqual(["https://x.com/i/web/status/11", "https://x.com/i/web/status/12"]);
    expect(result.data.usage.provider_credits_used).toBe(4);
    expect(result.data.metrics.total_results_available).toBeNull();
  });
});

describe("dedicated response ownership", () => {
  it("enforces the provider deadline on a body that ignores the transport signal", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    guarded.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
    const pending = search("tavily");
    await vi.advanceTimersByTimeAsync(AI_PROVIDERS.tavily.searchConfig.timeoutMs);
    expect(await pending).toMatchObject({ status: 504, localFailure: true });
    expect(cancel).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    () => Response.json({ results: [], error: "sensitive private upstream detail" }),
    () => Response.json({ results: [] }, { status: 206 }),
    () => Response.json({ results: [] }, { headers: { "content-length": "4321" } }),
    () => Response.json({ results: [] }, { headers: { "content-length": String(WEB_RESPONSE_MAX_BYTES + 1) } }),
    () => new Response(Uint8Array.from([0xff])),
  ])("refuses incomplete, malformed, oversized or failed success bodies without leaking upstream details %#", async makeResponse => {
    guarded.mockResolvedValueOnce(makeResponse());
    const result = await search("exa");
    expect(result).toMatchObject({ success: false, status: 502, localFailure: true });
    expect(await result.response.text()).not.toContain("private upstream");
    expect(guarded).toHaveBeenCalledOnce();
  });
});
