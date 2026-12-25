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
