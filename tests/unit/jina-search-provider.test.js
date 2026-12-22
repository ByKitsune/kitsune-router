import { afterEach, describe, expect, it, vi } from "vitest";

const { guardedFetch } = vi.hoisted(() => ({ guardedFetch: vi.fn() }));
vi.mock("@/shared/utils/ssrfGuard.js", async (original) => ({ ...await original(), fetchPublic: guardedFetch }));

import { buildSearchRequest } from "../../open-sse/handlers/search/callers.js";
import { handleSearchCore } from "../../open-sse/handlers/search/index.js";
import { AI_PROVIDERS, getProvidersByKind } from "@/shared/constants/providers.js";

const provider = AI_PROVIDERS["jina-reader"];
const token = "fixture-jina";
const config = { id: "jina-reader", baseUrl: "https://s.jina.ai", ...provider.searchConfig };
const params = { query: "C++ / 東京? #2026", token, maxResults: 5, searchType: "web" };
function search(body = {}, credentials = { apiKey: token }) {
  return handleSearchCore({ provider, providerConfig: provider.searchConfig, credentials, body: { query: params.query, ...body } });
}

afterEach(() => guardedFetch.mockReset());

describe("Jina Search (#6199)", () => {
  it("publishes both services, preserving the separate reader endpoint", () => {
    for (const kind of ["webSearch", "webFetch"]) {
      expect(getProvidersByKind(kind).map(entry => entry.id)).toContain("jina-reader");
    }
    expect(provider.fetchConfig.baseUrl).toBe("https://r.jina.ai");
    expect(provider.searchConfig).toMatchObject({ baseUrl: "https://s.jina.ai", searchTypes: ["web", "news"] });
  });

  it("quotes the query as a single path component, never placing credentials in the URL", () => {
    const request = buildSearchRequest(config, params);
    const url = new URL(request.url);
    expect(url.origin + url.pathname).toBe("https://s.jina.ai/" + encodeURIComponent(params.query));
    expect([...url.searchParams]).toEqual([["num", "5"]]);
    expect(request.init).toMatchObject({ method: "GET", headers: { Authorization: "Bearer " + token, "X-Respond-With": "no-content" } });
    expect(request.init.body).toBeUndefined();
    expect(() => buildSearchRequest(config, { ...params, providerOptions: { baseUrl: "https://other.example" } })).toThrow(/origin/);
  });

  it("uses the guarded transport and maps news filters, rank, metadata and unknown cost", async () => {
    guardedFetch.mockResolvedValueOnce(Response.json({ data: [
      { url: "https://example.org/a", title: "A", description: "D", date: "2026-12-01" },
      { url: "https://example.com/b", title: "B" },
    ] }));
    const result = await search({ max_results: 1, search_type: "news", domain_filter: ["example.org", "example.com"], country: "ID", language: "id" });
    expect(result.success).toBe(true);
    const [url, init, policy] = guardedFetch.mock.calls[0];
    const qp = new URL(url).searchParams;
    expect(qp.getAll("site")).toEqual(["example.org", "example.com"]);
    expect(Object.fromEntries(qp)).toMatchObject({ gl: "id", hl: "id", type: "news", num: "1" });
    expect(init.headers.Accept).toBe("application/json");
    expect(policy.sameOriginRedirects).toBe(true);
    expect(result.data.results).toHaveLength(1);
    expect(result.data.results[0]).toMatchObject({ snippet: "D", published_at: "2026-12-01", citation: { provider: "jina-reader", rank: 1 } });
    expect(result.data.usage).toEqual({ queries_used: 1, search_cost_usd: null });
  });

  it("does not silently broaden excluded sites, send invalid parameters or search without a key", async () => {
    for (const body of [{ max_results: 0 }, { max_results: "3" }, { max_results: -1 }, { domain_filter: ["-example.com"] }, { search_type: "videos" }]) {
      expect((await search(body)).status).toBe(400);
    }
    expect((await search({}, {})).status).toBe(401);
    expect(guardedFetch).not.toHaveBeenCalled();
  });
});
