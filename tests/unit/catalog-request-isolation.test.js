import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const request = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: request }));
import { clearProviderLiveModelsCache, fetchProviderLiveModels, invalidateApiKeyCatalog } from "@/shared/utils/providerLiveModels.js";
import { advanceDbImportGeneration } from "@/lib/db/helpers/importGeneration.js";
import { MODEL_CATALOG_CACHE_TTL_MS, MODEL_CATALOG_ERROR_COOLDOWN_MS, MODEL_CATALOG_TIMEOUT_MS } from "open-sse/config/modelCatalog.js";

const load = (key = "A", options) => fetchProviderLiveModels("tokenrouter", key, options);
const response = id => Response.json({ data: [{ id, capabilities: { tools: true } }] });

function holdRequest() {
  const { promise, resolve } = Promise.withResolvers();
  request.mockReturnValueOnce(promise);
  return resolve;
}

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

  it.each(["before", "after"])("retains a manual refresh when discovery fails %s publication at expiry", async order => {
    vi.useFakeTimers();
    request.mockResolvedValueOnce(response("previous"));
    await load();
    await vi.advanceTimersByTimeAsync(MODEL_CATALOG_CACHE_TTL_MS - 1);
    const finishRefresh = holdRequest();
    const refresh = load("A", { useCache: false, throwHttpErrors: true });
    expect((await load())[0].id).toBe("previous");
    await vi.advanceTimersByTimeAsync(1);
    const finishDiscovery = holdRequest();
    const discovery = load();
    if (order === "before") {
      finishDiscovery(new Response(null, { status: 503 }));
      expect(await discovery).toBeNull();
    }
    finishRefresh(response("refreshed"));
    expect((await refresh)[0].id).toBe("refreshed");
    if (order === "after") {
      finishDiscovery(new Response(null, { status: 503 }));
      expect(await discovery).toBeNull();
    }
    expect((await load())[0].id).toBe("refreshed");
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("keeps discovery coalesced through a cancelled refresh in another route bundle", async () => {
    const dashboard = await import("../../src/shared/utils/providerLiveModels.js?dashboard");
    const finish = holdRequest();
    const first = load();
    const controller = new AbortController();
    const finishRefresh = holdRequest();
    const refresh = dashboard.fetchProviderLiveModels("tokenrouter", "A", { useCache: false, signal: controller.signal });
    const follower = load();
    controller.abort(new Error("cancelled refresh"));
    await expect(refresh).rejects.toBe(controller.signal.reason);
    finishRefresh(response("discarded"));
    finish(response("discovered"));
    expect((await first)[0].id).toBe("discovered");
    expect((await follower)[0].id).toBe("discovered");
    expect((await dashboard.fetchProviderLiveModels("tokenrouter", "A"))[0].id).toBe("discovered");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("keeps the most recent successful refresh despite a newer failure and older late response", async () => {
    const refresh = () => load("A", { useCache: false, throwHttpErrors: true });
    const finishOld = holdRequest();
    const old = refresh();
    const finishNew = holdRequest();
    const newer = refresh();
    request.mockResolvedValueOnce(new Response("not for logs", { status: 401 }));
    await expect(refresh()).rejects.toMatchObject({ status: 401, message: "Model catalog request failed (401)" });
    finishNew(response("newer"));
    expect((await newer)[0].id).toBe("newer");
    finishOld(response("older"));
    await old;
    expect((await load())[0].id).toBe("newer");
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("detaches one interactive caller without cancelling the other caller's transport", async () => {
    const first = new AbortController();
    const second = new AbortController();
    const finish = holdRequest();
    const cancelled = load("A", { signal: first.signal, throwHttpErrors: true });
    const survivor = load("A", { signal: second.signal, throwHttpErrors: true });
    first.abort(new Error("closed dashboard"));
    await expect(cancelled).rejects.toBe(first.signal.reason);
    expect(request.mock.calls[0][1].signal.aborted).toBe(false);
    finish(response("retained"));
    const models = await survivor;
    expect(models[0].id).toBe("retained");
    models[0].capabilities.tools = false;
    expect((await load())[0].capabilities.tools).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("aborts a shared read only when the last subscriber leaves and rejects a late body", async () => {
    const first = new AbortController();
    const second = new AbortController();
    const finish = holdRequest();
    const cancelled = load("A", { signal: first.signal });
    const other = load("A", { signal: second.signal });
    first.abort(new Error("first stopped"));
    second.abort(new Error("second stopped"));
    await Promise.all([
      expect(cancelled).rejects.toBe(first.signal.reason),
      expect(other).rejects.toBe(second.signal.reason),
    ]);
    expect(request.mock.calls[0][1].signal.aborted).toBe(true);
    request.mockResolvedValueOnce(response("replacement"));
    const next = load("A", { signal: new AbortController().signal });
    const cancel = vi.fn();
    finish(new Response(new ReadableStream({ cancel })));
    expect((await next)[0].id).toBe("replacement");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect((await load())[0].id).toBe("replacement");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("applies HTTP errors per interactive subscriber without cooling down discovery", async () => {
    request.mockResolvedValueOnce(new Response("private upstream error", { status: 429 }));
    const quiet = load("A", { signal: new AbortController().signal });
    const strict = load("A", { throwHttpErrors: true });
    await Promise.all([
      expect(quiet).resolves.toBeNull(),
      expect(strict).rejects.toMatchObject({ status: 429, message: "Model catalog request failed (429)" }),
    ]);
    request.mockResolvedValueOnce(response("available"));
    expect((await load())[0].id).toBe("available");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([
    { enabled: true, url: "http://proxy.invalid" },
    { proxyPoolId: "unavailable" },
    { connectionProxyPoolId: "unavailable" },
  ])("does not satisfy a configured transport with the direct cache: %j", async proxyOptions => {
    request.mockResolvedValueOnce(response("direct"));
    await load();
    request.mockResolvedValueOnce(response("isolated"));
    expect((await load("A", { proxyOptions }))[0].id).toBe("isolated");
    expect((await load())[0].id).toBe("direct");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("fences only the invalidated API key, including its joined readers", async () => {
    const finish = holdRequest();
    const stale = Promise.all([load(), load()]);
    const finishOther = holdRequest();
    const other = load("B");
    invalidateApiKeyCatalog("tokenrouter", "A");
    expect(request.mock.calls[0][1].signal.aborted).toBe(true);
    expect(request.mock.calls[1][1].signal.aborted).toBe(false);
    const finishFresh = holdRequest();
    const fresh = load();
    finish(response("discarded"));
    expect(await stale).toEqual([null, null]);
    const follower = load();
    finishFresh(response("current"));
    finishOther(response("independent"));
    expect((await fresh)[0].id).toBe("current");
    expect((await follower)[0].id).toBe("current");
    expect((await other)[0].id).toBe("independent");
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("stops pagination with pre-import credentials even before a replacement read", async () => {
    const read = () => fetchProviderLiveModels("anthropic", "same-key");
    const finish = holdRequest();
    const stale = Promise.all([read(), read()]);
    advanceDbImportGeneration();
    finish(Response.json({ data: [{ id: "discarded" }], has_more: true, last_id: "discarded" }));
    expect(await stale).toEqual([null, null]);
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce(response("imported"));
    expect((await read())[0].id).toBe("imported");
    expect(request).toHaveBeenCalledTimes(2);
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

  it("releases waiters at the deadline even when a transport returns late headers", async () => {
    vi.useFakeTimers();
    const finish = holdRequest();
    const reads = Promise.all([load(), load()]);
    await vi.advanceTimersByTimeAsync(MODEL_CATALOG_TIMEOUT_MS);
    expect(await reads).toEqual([null, null]);
    expect(await load()).toBeNull();
    request.mockResolvedValueOnce(response("other"));
    expect((await load("B"))[0].id).toBe("other");
    request.mockResolvedValueOnce(response("recovered"));
    expect((await load("A", { useCache: false }))[0].id).toBe("recovered");
    const cancel = vi.fn();
    finish(new Response(new ReadableStream({ cancel })));
    await vi.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalledTimes(1);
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
