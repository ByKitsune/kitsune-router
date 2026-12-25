import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MODEL_SUGGESTION_TIMEOUT_MS } from "@/shared/constants/modelSuggestions.js";
import { fetchSuggestedModels } from "@/shared/utils/providerModelsFetcher.js";
import { GET } from "@/app/api/providers/suggested-models/route.js";

const upstream = vi.hoisted(() => vi.fn());
vi.mock("@/shared/utils/ssrfGuard.js", () => ({ fetchPublic: upstream, fetchTrustedLocal: vi.fn() }));
vi.mock("@/dashboardGuard", () => ({ isLocalRequest: () => false }));
const listing = name => ({ url: `https://catalog.invalid/${name}`, type: "openrouter-free" });
const free = id => ({ id, name: id, pricing: { prompt: "0", completion: "0" }, context_length: 240000 });
const get = (path, options) => GET(new Request(new URL(path, "https://router.invalid"), options));

beforeEach(() => {
  upstream.mockReset();
  vi.stubGlobal("fetch", vi.fn(get));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("provider page suggestions", () => {
  it("shares a URL/filter flight and warm data but not caller-owned results or another filter", async () => {
    const config = listing("shared");
    const pending = Promise.withResolvers();
    upstream.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(Response.json({ data: [{ id: "other-free" }] }));
    const first = fetchSuggestedModels(config);
    const second = fetchSuggestedModels({ ...config });
    const other = await fetchSuggestedModels({ ...config, type: "opencode-free" });
    expect(other.map(row => row.id)).toEqual(["other-free"]);
    pending.resolve(Response.json({ data: [free("openrouter")] }));
    (await first)[0].name = "changed";
    expect((await second)[0].name).toBe("openrouter");
    expect((await fetchSuggestedModels(config))[0].name).toBe("openrouter");
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("does not make speculative suggestion requests for authenticated or inherited filter names", async () => {
    const config = listing("unsupported");
    for (const type of ["openai", "constructor", "__proto__"]) {
      expect(await fetchSuggestedModels({ ...config, type })).toEqual([]);
      const response = await get(`/api/providers/suggested-models?${new URLSearchParams({ ...config, type })}`);
      expect(response.status).toBe(400);
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
  });

  it("does not retain failed or partial listings as a successful empty catalog", async () => {
    const config = listing("retry");
    upstream.mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ data: [free("partial")], has_more: true }))
      .mockResolvedValueOnce(Response.json({ data: [free("verified")] }));
    expect(await fetchSuggestedModels(config)).toEqual([]);
    expect(await fetchSuggestedModels(config)).toEqual([]);
    expect((await fetchSuggestedModels(config))[0].id).toBe("verified");
    expect(upstream).toHaveBeenCalledTimes(3);
  });

  it("keeps a confirmed empty list until expiry", async () => {
    vi.useFakeTimers();
    const config = listing("empty");
    upstream.mockResolvedValueOnce(Response.json({ data: [] })).mockResolvedValueOnce(Response.json({ data: [free("new")] }));
    expect(await fetchSuggestedModels(config)).toEqual([]);
    expect(await fetchSuggestedModels(config)).toEqual([]);
    expect(upstream).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(600_000);
    expect((await fetchSuggestedModels(config))[0].id).toBe("new");
  });

  it("detaches a single cancelled reader without cancelling another page waiting for the same listing", async () => {
    const config = listing("cancel");
    const first = new AbortController();
    const pending = Promise.withResolvers();
    upstream.mockReturnValueOnce(pending.promise);
    const abandoned = fetchSuggestedModels(config, { signal: first.signal });
    const current = fetchSuggestedModels(config);
    first.abort();
    expect(await abandoned).toEqual([]);
    expect(upstream.mock.calls[0][1].signal.aborted).toBe(false);
    pending.resolve(Response.json({ data: [free("survivor")] }));
    expect((await current)[0].id).toBe("survivor");
    expect(upstream).toHaveBeenCalledOnce();
  });

  it("abandons the final reader's request and rejects a late response without replacing a newer result", async () => {
    const config = listing("obsolete");
    const controller = new AbortController();
    const pending = Promise.withResolvers();
    upstream.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(Response.json({ data: [free("replacement")] }));
    const abandoned = fetchSuggestedModels(config, { signal: controller.signal });
    controller.abort(new Error("provider changed"));
    expect(await abandoned).toEqual([]);
    expect(upstream.mock.calls[0][1].signal.aborted).toBe(true);
    expect((await fetchSuggestedModels(config))[0].id).toBe("replacement");
    const cancel = vi.fn();
    pending.resolve(new Response(new ReadableStream({ cancel })));
    await pending.promise;
    expect(cancel).toHaveBeenCalledOnce();
    expect((await fetchSuggestedModels(config))[0].id).toBe("replacement");
  });

  it("bounds the entire suggestion read even when stream disposal never completes", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn(() => new Promise(() => {}));
    upstream.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
    const request = get(`/api/providers/suggested-models?${new URLSearchParams(listing("stalled"))}`);
    await vi.advanceTimersByTimeAsync(MODEL_SUGGESTION_TIMEOUT_MS);
    expect((await request).status).toBe(504);
    expect(cancel).toHaveBeenCalledOnce();
  });
});
