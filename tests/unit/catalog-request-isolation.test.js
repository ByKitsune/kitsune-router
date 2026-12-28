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
    expect((await first)[0].id).toBe("fresh");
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
    { proxyPoolId: 12 },
    { vercelRelayUrl: new URL("https://relay.invalid") },
  ])("does not satisfy a configured transport with the direct cache: %j", async proxyOptions => {
    request.mockResolvedValueOnce(response("direct"));
    await load();
    request.mockResolvedValueOnce(response("isolated"));
    expect((await load("A", { proxyOptions }))[0].id).toBe("isolated");
    expect((await load())[0].id).toBe("direct");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("shares cold and warm reads only within the same effective account route", async () => {
    const policy = { connectionProxyEnabled: true, connectionProxyUrl: "https://one.invalid", proxyPoolId: "pool-a", strictProxy: true };
    const same = { enabled: true, url: policy.connectionProxyUrl, connectionProxyPoolId: "pool-a", strictProxy: true };
    const read = proxyOptions => load("A", { proxyOptions });
    const finish = holdRequest();
    const burst = Promise.all([read(policy), read(same), read({ ...policy })]);
    expect(request).toHaveBeenCalledOnce();
    finish(response("pool-a"));
    const [leader, follower] = await burst;
    leader[0].capabilities.tools = false;
    expect(follower[0].capabilities.tools).toBe(true);
    const warm = await Promise.all(Array.from({ length: 20 }, () => read(same)));
    expect(warm.every(rows => rows[0].capabilities.tools)).toBe(true);
    expect(request).toHaveBeenCalledOnce();

    const changes = [
      { proxyPoolId: "pool-b" }, { connectionNoProxy: "api.tokenrouter.com" },
      { strictProxy: false }, { connectionProxyUrl: "https://two.invalid" }, { vercelRelayUrl: "https://relay.invalid" },
    ];
    for (const [index, change] of changes.entries()) {
      request.mockResolvedValueOnce(response(`other-${index}`));
      expect((await read({ ...policy, ...change }))[0].id).toBe(`other-${index}`);
    }
    expect((await read(policy))[0].id).toBe("pool-a");
    expect(request).toHaveBeenCalledTimes(1 + changes.length);
  });

  it("fences every pool for an invalidated key without aborting a sibling proof or publishing late data", async () => {
    const read = (key, pool, options) => load(key, { proxyOptions: { proxyPoolId: pool, strictProxy: true }, ...options });
    request.mockResolvedValueOnce(response("warm"));
    await read("A", "warm");
    const finishOne = holdRequest();
    const one = read("A", "first");
    const shared = read("A", "first");
    const finishTwo = holdRequest();
    const two = read("A", "second", { useCache: false });
    const finishOther = holdRequest();
    const other = read("B", "second");
    invalidateApiKeyCatalog("tokenrouter", "A");
    expect(request.mock.calls.slice(1).map(([, init]) => init.signal.aborted)).toEqual([true, true, false]);
    expect(await Promise.all([one, shared, two])).toEqual([null, null, null]);
    finishOther(response("sibling"));
    finishOne(response("discarded-one"));
    finishTwo(response("discarded-two"));
    expect((await other)[0].id).toBe("sibling");
    for (const pool of ["warm", "first", "second"]) {
      request.mockResolvedValueOnce(response(`current-${pool}`));
      expect((await read("A", pool))[0].id).toBe(`current-${pool}`);
    }
    expect((await read("B", "second"))[0].id).toBe("sibling");
    expect(request).toHaveBeenCalledTimes(7);
  });

  it("detaches one proxied dashboard reader and cancels the shared GET only after the last leaves", async () => {
    const proxyOptions = { vercelRelayUrl: "https://relay.invalid", strictProxy: true };
    const first = new AbortController();
    const second = new AbortController();
    const finish = holdRequest();
    const cancelled = load("A", { proxyOptions, signal: first.signal });
    const other = load("A", { proxyOptions: { ...proxyOptions }, signal: second.signal });
    first.abort(new Error("closed"));
    await expect(cancelled).rejects.toBe(first.signal.reason);
    expect(request.mock.calls[0][1].signal.aborted).toBe(false);
    second.abort(new Error("navigated"));
    await expect(other).rejects.toBe(second.signal.reason);
    expect(request.mock.calls[0][1].signal.aborted).toBe(true);
    expect(request).toHaveBeenCalledOnce();
    finish(response("too-late"));
    request.mockResolvedValueOnce(response("current"));
    expect((await load("A", { proxyOptions }))[0].id).toBe("current");
  });

  it("stops pagination when inherited proxy policy changes and scopes the replacement cache", async () => {
    const read = () => fetchProviderLiveModels("anthropic", "synthetic-catalog-key");
    vi.stubEnv("HTTPS_PROXY", "https://first.invalid");
    try {
      const finish = holdRequest();
      const original = read();
      vi.stubEnv("HTTPS_PROXY", "https://second.invalid");
      finish(Response.json({ data: [{ id: "discarded" }], has_more: true, last_id: "discarded" }));
      expect(await original).toBeNull();
      expect(request).toHaveBeenCalledOnce();
      request.mockResolvedValueOnce(response("second"));
      expect((await read())[0].id).toBe("second");
      vi.stubEnv("HTTPS_PROXY", "https://third.invalid");
      request.mockResolvedValueOnce(response("third"));
      expect((await read())[0].id).toBe("third");
    } finally {
      vi.unstubAllEnvs();
    }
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

  it("does not substitute a passive cooldown for a caller-owned interactive request", async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 429 })).mockResolvedValueOnce(response("available"));
    expect(await load()).toBeNull();
    const interactive = await load("A", { signal: new AbortController().signal });
    expect(interactive[0].id).toBe("available");
    expect((await load())[0].id).toBe("available");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("respects bounded retry hints for passive requests and keeps valid results after a transient manual failure", async () => {
    vi.useFakeTimers();
    request.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "90" } }));
    expect(await load()).toBeNull();
    await vi.advanceTimersByTimeAsync(89_999);
    expect(await load()).toBeNull();
    expect(request).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    request.mockResolvedValueOnce(response("available"));
    expect((await load())[0].id).toBe("available");
    request.mockResolvedValueOnce(new Response(null, { status: 503, headers: { "Retry-After": "3600" } }));
    await expect(load("A", { useCache: false, throwHttpErrors: true })).rejects.toMatchObject({ status: 503 });
    expect((await load())[0].id).toBe("available");
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("rechecks a positive fenced listing near expiry, never extending its lifetime through a rate limit", async () => {
    vi.useFakeTimers();
    const connection = { provider: "tokenrouter", id: "one", apiKey: "A", credentialEpoch: "first" };
    const read = () => load("A", { connection, isCurrent: () => true });
    request.mockResolvedValueOnce(response("known"))
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "retry-after": "90" } }))
      .mockResolvedValueOnce(response("recovered"));
    expect((await read())[0].id).toBe("known");
    await vi.advanceTimersByTimeAsync(MODEL_CATALOG_CACHE_TTL_MS - MODEL_CATALOG_ERROR_COOLDOWN_MS - 1);
    expect((await read())[0].id).toBe("known");
    expect(request).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    const [first, follower] = await Promise.all([read(), read()]);
    first[0].capabilities.tools = false;
    expect(follower[0]).toMatchObject({ id: "known", capabilities: { tools: true } });
    expect((await read())[0].capabilities.tools).toBe(true);
    await vi.advanceTimersByTimeAsync(MODEL_CATALOG_ERROR_COOLDOWN_MS);
    expect(await read()).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(90_000 - MODEL_CATALOG_ERROR_COOLDOWN_MS);
    expect((await read())[0].id).toBe("recovered");
  });

  it.each(["import", "registration", "expiry"])("does not hand out an in-flight fallback after %s", async change => {
    vi.useFakeTimers();
    const connection = { provider: "tokenrouter", id: "one", apiKey: "A", credentialEpoch: "first" };
    const checked = Promise.withResolvers();
    const release = Promise.withResolvers();
    let checking = false;
    const isCurrent = () => {
      if (!checking) return true;
      checked.resolve();
      return release.promise;
    };
    const read = () => load("A", { connection, isCurrent });
    request.mockResolvedValueOnce(response("previous")).mockImplementationOnce(async () => {
      checking = true;
      return new Response(null, { status: 503 });
    });
    await read();
    await vi.advanceTimersByTimeAsync(MODEL_CATALOG_CACHE_TTL_MS - MODEL_CATALOG_ERROR_COOLDOWN_MS);
    const blocked = read();
    await checked.promise;
    if (change === "import") advanceDbImportGeneration();
    if (change === "registration") connection.credentialEpoch = "second";
    if (change === "expiry") await vi.advanceTimersByTimeAsync(MODEL_CATALOG_ERROR_COOLDOWN_MS);
    release.resolve(true);
    expect(await blocked).toBeNull();
  });

  it("recovers a lost later-page dial once at the same cursor, never replaying the previous page", async () => {
    request.mockResolvedValueOnce(Response.json({ data: [{ id: "start" }], has_more: true, last_id: "start" }))
      .mockRejectedValueOnce(Object.assign(new TypeError("connection failed"), { cause: { code: "ECONNRESET" } }))
      .mockResolvedValueOnce(Response.json({ data: [{ id: "finish" }], has_more: false }));
    const result = await fetchProviderLiveModels("anthropic", "page-proof");
    expect(result.map(row => row.id)).toEqual(["start", "finish"]);
    expect(request.mock.calls.map(([url]) => new URL(url).searchParams.get("after_id"))).toEqual([null, "start", "start"]);
  });

  it("does not retry a dial when the registration has changed or the transport vetoed replay", async () => {
    const connection = { provider: "tokenrouter", id: "one", apiKey: "A" };
    request.mockImplementationOnce(async () => {
      connection.isActive = false;
      throw Object.assign(new Error("transient"), { code: "ECONNRESET" });
    });
    expect(await load("A", { connection, isCurrent: () => true })).toBeNull();
    request.mockRejectedValueOnce(Object.assign(new Error("veto"), { code: "ECONNRESET", retryable: false }));
    expect(await load("B")).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not convert a chained routing miss into a long-lived negative catalog", async () => {
    request.mockResolvedValueOnce(Response.json({ error: { code: "model_not_found", message: "unknown provider for model fixture" } }, { status: 400 }))
      .mockResolvedValueOnce(response("restored-route"));
    expect(await load()).toBeNull();
    expect((await load())[0].id).toBe("restored-route");
    expect(request).toHaveBeenCalledTimes(2);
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
