import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let temporary, sync, pricing;
const id = "runtime-refresh-canary";
const payload = input => ({ openrouter: { id: "openrouter", models: { [id]: { id, cost: { input, output: input * 2 }, modalities: { input: ["text"], output: ["text"] } } } } });
beforeEach(async () => {
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), "kitsune-pricing-sync-"));
  vi.resetModules();
  vi.stubEnv("DATA_DIR", temporary);
  vi.stubEnv("MODEL_CATALOG_SYNC", "off");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2030-02-01T12:00:00Z"));
  sync = await import("../../src/lib/modelCatalog/sync.js");
  pricing = await import("../../open-sse/providers/metadata/modelsDevPricing.js");
});
afterEach(async () => {
  await sync.stopModelCatalogSync();
  const { closeDb } = await import("../../src/lib/db/driver.js");
  await closeDb();
  pricing.setModelsDevPricingObservationSource(null);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  fs.rmSync(temporary, { recursive: true, force: true });
});

function useSchedulerClock() {
  const now = Date.now();
  vi.useRealTimers();
  vi.useFakeTimers({ now, toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.stubEnv("MODEL_CATALOG_SYNC", "on");
}

async function advanceSchedule(milliseconds) {
  await vi.advanceTimersByTimeAsync(milliseconds);
  // Join work already admitted by the clock, never trigger an extra fetch.
  if (sync.getSyncState().running) await sync.syncModelCatalog();
}

describe("public catalog sync and pricing publication", { timeout: 20_000 }, () => {
  it("recovers from cold and periodic failures on bounded backoff without replacing a good capture", async () => {
    useSchedulerClock();
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(new Response("{}"))
      .mockResolvedValueOnce(Response.json(payload(1)))
      .mockResolvedValueOnce(new Response(null, { status: 503, headers: { "Retry-After": "120" } }))
      .mockResolvedValueOnce(Response.json(payload(2)));
    vi.stubGlobal("fetch", fetch);
    sync.startModelCatalogSync();
    await advanceSchedule(59_999);
    expect(fetch).not.toHaveBeenCalled();
    await advanceSchedule(1);
    expect(fetch).toHaveBeenCalledOnce();
    await advanceSchedule(29_999);
    expect(fetch).toHaveBeenCalledOnce();
    await advanceSchedule(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    await advanceSchedule(59_999);
    expect(fetch).toHaveBeenCalledTimes(2);
    await advanceSchedule(1);
    expect(sync.getSyncState()).toMatchObject({ lastResult: { status: "updated" }, lastError: null });
    expect(fetch.mock.calls[2][1]).toMatchObject({ cache: "no-store", redirect: "error" });
    const { file, lastSync } = sync.getSyncState();
    const capture = fs.readFileSync(file);
    await advanceSchedule(sync.SYNC_INTERVAL_MS - 1);
    expect(fetch).toHaveBeenCalledTimes(3);
    await advanceSchedule(1);
    expect(sync.getSyncState()).toMatchObject({ lastError: "HTTP 503", lastSync });
    expect(fs.readFileSync(file)).toEqual(capture);
    await advanceSchedule(119_999);
    expect(fetch).toHaveBeenCalledTimes(4);
    await advanceSchedule(1);
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(sync.getSyncState().lastSync).toBeGreaterThan(lastSync);
    expect(sync.getSyncState().lastError).toBeNull();
  });

  it("keeps a retry hint across a failed manual dial without exporting private diagnostics", async () => {
    useSchedulerClock();
    const secret = "private-network-address-and-token";
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "180" } }))
      .mockRejectedValueOnce(new Error(secret))
      .mockResolvedValueOnce(Response.json(payload(1)));
    vi.stubGlobal("fetch", fetch);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      sync.startModelCatalogSync();
      await advanceSchedule(60_000);
      expect(sync.getSyncState().lastError).toBe("HTTP 429");
      expect(await sync.syncModelCatalog()).toBeNull();
      expect(sync.getSyncState().lastError).toBe("Catalog request failed");
      expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
      await advanceSchedule(179_999);
      expect(fetch).toHaveBeenCalledTimes(2);
      await advanceSchedule(1);
      expect(sync.getSyncState()).toMatchObject({ lastSync: Date.now(), lastError: null });
    } finally {
      log.mockRestore();
    }
  });

  it("caps repeated failures, then restarts the short backoff after recovery", async () => {
    useSchedulerClock();
    const fetch = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    sync.startModelCatalogSync();
    let attempts = 0;
    for (const seconds of [60, 30, 60, 120, 240, 480, 960, 1800, 1800]) {
      await advanceSchedule(seconds * 1000 - 1);
      expect(fetch).toHaveBeenCalledTimes(attempts);
      await advanceSchedule(1);
      expect(fetch).toHaveBeenCalledTimes(++attempts);
    }
    fetch.mockResolvedValueOnce(Response.json(payload(1)));
    await advanceSchedule(1_800_000);
    expect(sync.getSyncState().lastError).toBeNull();
    await advanceSchedule(sync.SYNC_INTERVAL_MS);
    expect(fetch).toHaveBeenCalledTimes(attempts + 2);
    await advanceSchedule(30_000);
    expect(fetch).toHaveBeenCalledTimes(attempts + 3);
  });

  it("rebases an outstanding retry on manual success and stops the process-wide timer on shutdown", async () => {
    useSchedulerClock();
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 502 })).mockResolvedValueOnce(Response.json(payload(1)));
    vi.stubGlobal("fetch", fetch);
    sync.startModelCatalogSync();
    await advanceSchedule(60_000);
    const management = await import("../../src/lib/modelCatalog/sync.js?management");
    expect(await management.syncModelCatalog()).toMatchObject({ status: "updated" });
    await advanceSchedule(sync.SYNC_INTERVAL_MS - 1);
    expect(fetch).toHaveBeenCalledTimes(2);
    await management.stopModelCatalogSync();
    await advanceSchedule(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("releases a stalled connection on deadline, recovers, and discards late headers", async () => {
    useSchedulerClock();
    const late = Promise.withResolvers();
    const fetch = vi.fn().mockReturnValueOnce(late.promise).mockResolvedValueOnce(Response.json(payload(1)));
    vi.stubGlobal("fetch", fetch);
    sync.startModelCatalogSync();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sync.getSyncState().running).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
    expect(sync.getSyncState()).toMatchObject({ running: false, lastSync: null, lastError: "Catalog request timed out" });
    await advanceSchedule(30_000);
    const recovered = sync.getSyncState().lastSync;
    expect(recovered).toBe(Date.now());
    const cancel = vi.fn();
    late.resolve(new Response(new ReadableStream({ cancel })));
    await vi.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalledOnce();
    expect(sync.getSyncState().lastSync).toBe(recovered);
  });

  it("does not wait for cleanup of non-successful responses", async () => {
    const cancel = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 503 })));
    expect(await sync.syncModelCatalog()).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
    expect(sync.getSyncState().lastError).toBe("HTTP 503");
  });

  it("shares startup scheduling and a manual refresh across module copies", async () => {
    const separatelyBundled = await import("../../src/lib/modelCatalog/sync.js?management");
    vi.stubEnv("MODEL_CATALOG_SYNC", "on");
    const schedule = vi.spyOn(globalThis, "setTimeout");
    const { promise, resolve } = Promise.withResolvers();
    const fetch = vi.fn().mockReturnValue(promise);
    vi.stubGlobal("fetch", fetch);
    try {
      sync.startModelCatalogSync();
      separatelyBundled.startModelCatalogSync();
      expect(schedule.mock.calls.filter(([, delay]) => delay === 60_000)).toHaveLength(1);

      const pending = sync.syncModelCatalog();
      expect(separatelyBundled.syncModelCatalog()).toBe(pending);
      expect(separatelyBundled.getSyncState().running).toBe(true);
      resolve(new Response(JSON.stringify(payload(1))));
      expect(await pending).toMatchObject({ status: "updated" });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(separatelyBundled.getSyncState()).toMatchObject({ running: false, lastResult: { status: "updated" } });
    } finally {
      resolve(new Response(null, { status: 503 }));
      schedule.mockRestore();
    }
  });

  it("cancels an active catalog request through a separate shutdown bundle", async () => {
    const separatelyBundled = await import("../../src/lib/modelCatalog/sync.js?shutdown");
    const started = Promise.withResolvers();
    vi.stubGlobal("fetch", vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      started.resolve(signal);
    })));
    const pending = sync.syncModelCatalog();
    const signal = await started.promise;
    await separatelyBundled.stopModelCatalogSync();
    expect(signal.aborted).toBe(true);
    expect(await pending).toBeNull();
    expect(separatelyBundled.getSyncState()).toMatchObject({ running: false, lastError: null });
  });

  it("recovers eligible persisted usage at startup with outbound sync disabled", async () => {
    const { saveRequestUsage, getUsageHistory } = await import("../../src/lib/db/repos/usageRepo.js");
    const { createPricingObservationStore } = await import("../../src/lib/modelCatalog/pricingObservations.js");
    const timestamp = "2030-02-01T12:00:00Z";
    const request = { provider: "openrouter", model: id, tokens: { prompt_tokens: 1000, completion_tokens: 1000 } };
    const catalog = payload(1);
    createPricingObservationStore(path.join(temporary, "model-pricing-observations")).publish(catalog, {
      url: "https://models.dev/api.json", verifiedAtUtc: timestamp,
      sha256: createHash("sha256").update(JSON.stringify(catalog)).digest("hex"),
    });
    await saveRequestUsage({ ...request, timestamp: "2030-02-01T11:00:00Z" });
    await saveRequestUsage({ ...request, timestamp });
    expect((await getUsageHistory()).map(row => row.cost)).toEqual([null, null]);

    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    sync.startModelCatalogSync();
    sync.startModelCatalogSync();
    await vi.waitFor(() => expect(sync.getSyncState().startupPricingRecovery).toEqual({ checked: 2, recovered: 1 }));
    expect(fetch).not.toHaveBeenCalled();
    expect((await getUsageHistory()).map(row => row.cost)).toEqual([null, 0.003]);
  });

  it("checks persisted unpriced requests after publication", async () => {
    const { saveRequestUsage, getUsageHistory } = await import("../../src/lib/db/repos/usageRepo.js");
    const request = { provider: "openrouter", model: id, tokens: { prompt_tokens: 1000, completion_tokens: 1000 } };
    await saveRequestUsage({ ...request, timestamp: "2030-02-01T11:00:00Z" });
    await saveRequestUsage({ ...request, timestamp: "2030-02-01T12:00:00Z" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(payload(1)))));
    expect(await sync.syncModelCatalog()).toMatchObject({ status: "updated", pricingRecovery: { checked: 2, recovered: 1 } });
    expect((await getUsageHistory()).map(row => row.cost)).toEqual([null, 0.003]);
  });

  it("publishes the full validated response with its actual digest and retains previous request-time quotes", async () => {
    const first = JSON.stringify(payload(1));
    const second = JSON.stringify(payload(2));
    const fetch = vi.fn().mockResolvedValueOnce(new Response(first, { headers: { etag: '"first"' } })).mockResolvedValueOnce(new Response(second));
    vi.stubGlobal("fetch", fetch);
    expect(await sync.syncModelCatalog()).toMatchObject({ status: "updated", pricingReferences: 1 });
    expect(fetch.mock.calls[0]).toEqual(["https://models.dev/api.json", expect.objectContaining({ redirect: "error" })]);
    const original = pricing.getModelsDevPricingEstimate("openrouter", id, { timestamp: "2030-02-01T13:00:00Z" });
    expect(original).toMatchObject({ input: 1, provenance: { sha256: createHash("sha256").update(first).digest("hex") } });
    vi.setSystemTime(new Date("2030-02-02T12:00:00Z"));
    expect(await sync.syncModelCatalog()).toMatchObject({ status: "updated" });
    expect(fetch.mock.calls[1][1].headers).not.toHaveProperty("if-none-match");
    expect(pricing.getModelsDevPricingEstimate("openrouter", id, { timestamp: "2030-02-02T13:00:00Z" }).input).toBe(2);
    expect(pricing.getModelsDevPricingEstimate("openrouter", id, { timestamp: "2030-02-01T13:00:00Z" })).toEqual(original);
  });
  it.each([new Response(null, { status: 304 }), new Response("{}"), new Response('not-json'),
    Response.json(payload(2), { status: 206 }),
    Response.json(payload(2), { headers: { Link: '<https://other.invalid/page>; rel="next"' } }),
    Response.json(payload(2), { headers: { "content-length": "999" } }),
    new Response(Buffer.concat([Buffer.from('{"row":{"models":{"'), Buffer.from([0xff]), Buffer.from('":{}}}}')]))])
    ("does not extend or replace prices when refresh is incomplete", async response => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(payload(1)))).mockResolvedValueOnce(response));
      expect(await sync.syncModelCatalog()).toMatchObject({ status: "updated" });
      const { getAdapter } = await import("../../src/lib/db/driver.js");
      const db = await getAdapter();
      const before = db.all("SELECT observedAt, digest FROM catalogPricingObservations");
      expect(before).toHaveLength(1);
      vi.setSystemTime(new Date("2030-02-02T13:00:00Z"));
      expect(await sync.syncModelCatalog()).toBeNull();
      expect(db.all("SELECT observedAt, digest FROM catalogPricingObservations")).toEqual(before);
      expect(pricing.getModelsDevPricingEstimate("openrouter", id, { timestamp: "2030-02-02T13:00:00Z" })).toBeNull();
    });
});
