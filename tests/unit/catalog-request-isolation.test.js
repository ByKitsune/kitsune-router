import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const request = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: request }));
import { clearProviderLiveModelsCache, fetchProviderLiveModels } from "@/shared/utils/providerLiveModels.js";
import { MODEL_CATALOG_ERROR_COOLDOWN_MS, MODEL_CATALOG_TIMEOUT_MS } from "open-sse/config/modelCatalog.js";

const load = (key = "A", options) => fetchProviderLiveModels("tokenrouter", key, options);
const response = id => Response.json({ data: [{ id, capabilities: { tools: true } }] });

beforeEach(() => {
  request.mockReset();
  clearProviderLiveModelsCache();
});
afterEach(() => {
  clearProviderLiveModelsCache();
  vi.useRealTimers();
});

describe("bounded live-catalog requests (#6201)", () => {
  it("shares only same-credential reads and returns separately owned results", async () => {
    request.mockImplementation(async (_url, init) => response(init.headers.Authorization.slice(7)));
    const [first, second, third] = await Promise.all([load(), load(), load("B")]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(first[0].id).toBe("A");
    expect(third[0].id).toBe("B");
    first[0].capabilities.tools = false;
    expect(second[0].capabilities.tools).toBe(true);
    expect((await load())[0].capabilities.tools).toBe(true);
    expect((await load("B"))[0].id).toBe("B");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("separates a strict proxy, a caller-owned signal and a newer forced refresh", async () => {
    let finish;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const first = load();
    const proxyOptions = { strictProxy: true, vercelRelayUrl: "https://proxy.invalid" };
    request.mockResolvedValueOnce(response("proxy"));
    expect((await load("A", { proxyOptions }))[0].id).toBe("proxy");
    expect(request.mock.calls[1][2]).toBe(proxyOptions);
    const controller = new AbortController();
    request.mockImplementationOnce((_url, { signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    const cancelled = load("A", { signal: controller.signal });
    const reason = new Error("client stopped");
    controller.abort(reason);
    await expect(cancelled).rejects.toBe(reason);
    request.mockResolvedValueOnce(response("fresh"));
    expect((await load("A", { useCache: false }))[0].id).toBe("fresh");
    finish(response("stale"));
    await first;
    expect((await load())[0].id).toBe("fresh");
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("discards owner and follower results across a reset without losing the new flight", async () => {
    let finish;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const old = Promise.all([load(), load()]);
    clearProviderLiveModelsCache();
    request.mockResolvedValueOnce(response("fresh"));
    const fresh = load();
    finish(response("stale"));
    expect(await old).toEqual([null, null]);
    expect((await fresh)[0].id).toBe("fresh");
    expect((await load())[0].id).toBe("fresh");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("applies each caller's policy to an empty shared response", async () => {
    request.mockResolvedValueOnce(Response.json({ data: [] }));
    const results = await Promise.all([load(), load("A", { allowEmptyCatalog: true })]);
    expect(results).toEqual([null, []]);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([429, 503])("backs off on HTTP %s by credential and allows an explicit refresh", async status => {
    vi.useFakeTimers();
    request.mockResolvedValueOnce(new Response("private failure", { status }));
    expect(await Promise.all([load(), load()])).toEqual([null, null]);
    expect(await load()).toBeNull();
    request.mockResolvedValueOnce(response("other"));
    expect((await load("B"))[0].id).toBe("other");
    request.mockResolvedValueOnce(response("recovered"));
    expect((await load("A", { useCache: false }))[0].id).toBe("recovered");
    expect((await load())[0].id).toBe("recovered");
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("times out a stalled body once and retries after cooldown", async () => {
    vi.useFakeTimers();
    request.mockResolvedValueOnce(new Response(new ReadableStream()));
    const work = Promise.all([load(), load()]);
    await vi.advanceTimersByTimeAsync(MODEL_CATALOG_TIMEOUT_MS);
    expect(await work).toEqual([null, null]);
    expect(await load()).toBeNull();
    request.mockResolvedValueOnce(response("recovered"));
    await vi.advanceTimersByTimeAsync(MODEL_CATALOG_ERROR_COOLDOWN_MS);
    expect((await load())[0].id).toBe("recovered");
    expect(request).toHaveBeenCalledTimes(2);
  });
});
