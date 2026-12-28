import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchConnectionClock } from "@/app/(dashboard)/dashboard/providers/[id]/CooldownTimer.js";
import { selectVisibleRange, setRowsActive } from "@/shared/hooks/useVisibleSelection.js";

const start = Date.parse("2026-12-20T10:00:00Z");
const afterSeconds = seconds => new Date(start + seconds * 1000).toISOString();

// Exercise the actual subscriptions used by both memoized row views. A long
// pause must not repaint its controls on every tick of a different account.
describe("visible connection deadlines", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(start); });
  afterEach(() => vi.useRealTimers());

  it("shares one clock, advances across expired and live locks, and releases it on the last expiry", () => {
    const publish = vi.fn();
    const stop = watchConnectionClock({ testStatus: "unavailable", modelLock_old: afterSeconds(-10),
      modelLock_invalid: "not a date", modelLock_B: afterSeconds(3), modelLock_A: afterSeconds(1), rateLimitedUntil: afterSeconds(5) }, publish);
    const long = vi.fn();
    const unsubscribe = watchConnectionClock({ testStatus: "active", pausedUntil: afterSeconds(3600) }, long);
    try {
      expect(vi.getTimerCount()).toBe(1);
      expect(publish).toHaveBeenLastCalledWith({ status: "unavailable", remaining: "1s", deadline: start + 1000, paused: false, pauseRemaining: "" });
      vi.advanceTimersByTime(1000);
      expect(publish).toHaveBeenLastCalledWith({ status: "unavailable", remaining: "2s", deadline: start + 3000, paused: false, pauseRemaining: "" });
      vi.advanceTimersByTime(2000);
      expect(publish).toHaveBeenLastCalledWith({ status: "unavailable", remaining: "2s", deadline: start + 5000, paused: false, pauseRemaining: "" });
      expect(long).toHaveBeenCalledExactlyOnceWith({ status: "active", remaining: "", deadline: null, paused: true, pauseRemaining: "1h 0m" });
      unsubscribe();
      vi.advanceTimersByTime(2000);
      expect(publish).toHaveBeenLastCalledWith({ status: "active", remaining: "", deadline: null, paused: false, pauseRemaining: "" });
      expect(vi.getTimerCount()).toBe(0);
    } finally { stop(); unsubscribe(); }
  });

  it("expires the scheduled pause without reactivating a disabled or restricted account", () => {
    const row = Object.freeze({ testStatus: "restricted", isActive: false, pausedUntil: afterSeconds(1), modelLock_ignored: afterSeconds(300) });
    const publish = vi.fn();
    const stop = watchConnectionClock(row, publish);
    try {
      expect(publish).toHaveBeenLastCalledWith({ status: "restricted", remaining: "", deadline: null, paused: true, pauseRemaining: "1s" });
      vi.advanceTimersByTime(1000);
      expect(publish).toHaveBeenLastCalledWith({ status: "restricted", remaining: "", deadline: null, paused: false, pauseRemaining: "" });
      expect(vi.getTimerCount()).toBe(0);
    } finally { stop(); }
  });

  it("keeps the account unavailable after an overlapping manual pause ends, then releases the shared clock", () => {
    const publish = vi.fn();
    const row = Object.freeze({ testStatus: "active", pausedUntil: afterSeconds(2), rateLimitedUntil: afterSeconds(4) });
    const stop = watchConnectionClock(row, publish);
    try {
      expect(publish).toHaveBeenLastCalledWith({ status: "unavailable", remaining: "4s", deadline: start + 4000, paused: true, pauseRemaining: "2s" });
      vi.advanceTimersByTime(2000);
      expect(publish).toHaveBeenLastCalledWith({ status: "unavailable", remaining: "2s", deadline: start + 4000, paused: false, pauseRemaining: "" });
      vi.advanceTimersByTime(2000);
      expect(publish).toHaveBeenLastCalledWith({ status: "active", remaining: "", deadline: null, paused: false, pauseRemaining: "" });
      expect(vi.getTimerCount()).toBe(0);
    } finally { stop(); }
  });

  it("does not turn a missing or malformed lock into a successful health check", () => {
    const publish = vi.fn();
    watchConnectionClock({ testStatus: "unavailable", modelLock_a: null, modelLock_b: "bad" }, publish);
    expect(publish).toHaveBeenCalledExactlyOnceWith({ status: "unavailable", remaining: "", deadline: null, paused: false, pauseRemaining: "" });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("visible row actions", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("extends in either direction and deselects only the requested visible range", () => {
    const visible = [2, 4, 6, 8, 10].map(id => ({ id }));
    const initial = { ids: new Set([10]), anchor: 10 };
    const selected = selectVisibleRange(visible, initial, 2, true, true);
    expect(selected.ids).toEqual(new Set([2, 4, 6, 8, 10]));
    const removed = selectVisibleRange(visible, selected, 4, false, false);
    expect(selectVisibleRange(visible, removed, 8, false, true).ids).toEqual(new Set([2, 10]));
    expect(selectVisibleRange(visible, { ids: new Set(), anchor: 3 }, 8, true, true).ids).toEqual(new Set([8]));
    expect(initial.ids).toEqual(new Set([10]));
  });

  it("accounts for failed, malformed and mismatched activation writes without overwriting pause dates", async () => {
    const requests = [];
    const rows = ["a/b", "conflict", "offline", "invalid", "wrong", "unchanged"].map(id => ({ id, pausedUntil: afterSeconds(12) }));
    vi.stubGlobal("fetch", async (url, options) => {
      requests.push([url, JSON.parse(options.body)]);
      if (url.endsWith("/conflict")) return Response.json({}, { status: 409 });
      if (url.endsWith("/offline")) throw new Error("offline");
      if (url.endsWith("/invalid")) return new Response("not JSON");
      if (url.endsWith("/wrong")) return Response.json({ connection: { id: "another", isActive: false } });
      if (url.endsWith("/unchanged")) return Response.json({ connection: { id: "unchanged", isActive: true } });
      return Response.json({ connection: { id: "a/b", isActive: false } });
    });
    const result = await setRowsActive("providers", rows, false, new AbortController().signal);
    expect(result.updated).toEqual(new Set(["a/b"]));
    expect(result.failed).toEqual(new Set(["conflict", "offline", "invalid", "wrong", "unchanged"]));
    expect(requests).toEqual(rows.map(row => [`/api/providers/${encodeURIComponent(row.id)}`, { isActive: false }]));
  });

  it("bounds a large provider change and stops dispatch after cancellation", async () => {
    const controller = new AbortController();
    const gate = Promise.withResolvers();
    const rows = Array.from({ length: 1000 }, (_, index) => ({ id: `pool-${index}` }));
    const fetchRow = vi.fn(async (url, options) => {
      await gate.promise;
      options.signal.throwIfAborted();
      return Response.json({ proxyPool: { id: url.split("/").pop(), isActive: true } });
    });
    vi.stubGlobal("fetch", fetchRow);
    const pending = setRowsActive("proxy-pools", rows, true, controller.signal);
    controller.abort();
    gate.resolve();
    expect(await pending).toEqual({ updated: new Set(), failed: new Set() });
    expect(fetchRow).toHaveBeenCalledTimes(4);
  });
});
