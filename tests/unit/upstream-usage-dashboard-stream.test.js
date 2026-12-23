import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";

let emitter;
let getUsageStats;
let getActiveRequests;
let releaseWatch;

beforeEach(() => {
  vi.resetModules();
  emitter = new EventEmitter();
  getUsageStats = vi.fn().mockResolvedValue({ totalRequests: 4, pending: {}, recentRequests: [] });
  getActiveRequests = vi.fn().mockResolvedValue({ activeRequests: [], recentRequests: [], errorProvider: "" });
  releaseWatch = vi.fn();
  vi.doMock("@/lib/usageDb", () => ({ statsEmitter: emitter, getUsageStats, getActiveRequests, watchCommittedUsage: async () => releaseWatch }));
});

afterEach(() => {
  vi.doUnmock("@/lib/usageDb");
  vi.restoreAllMocks();
});

async function openStream(query = "") {
  const { GET } = await import("@/app/api/usage/stream/route.js");
  const abort = new AbortController();
  const response = await GET(new Request(`http://localhost/api/usage/stream${query}`, { signal: abort.signal }));
  const reader = response.body.getReader();
  const read = async () => {
    const result = await reader.read();
    return result.done ? null : new TextDecoder().decode(result.value);
  };
  return { abort, reader, read };
}

describe("usage dashboard stream", () => {
  it("distinguishes committed updates from pending messages and preserves legacy snapshots", async () => {
    const stream = await openStream();
    expect(await stream.read()).toContain('"totalRequests":4');
    emitter.emit("pending");
    const pending = await stream.read();
    expect(pending).toContain("data: ");
    expect(pending).not.toContain("usage-updated");

    emitter.emit("update");
    expect(await stream.read()).toBe("event: usage-updated\ndata: {}\n\n");
    expect(await stream.read()).toContain('"totalRequests":4');
    expect(await stream.read()).toContain('"totalRequests":4');
    expect(getUsageStats).toHaveBeenCalledTimes(2);

    stream.abort.abort();
    expect(await stream.read()).toBeNull();
    expect(emitter.listenerCount("update")).toBe(0);
    expect(emitter.listenerCount("pending")).toBe(0);
    expect(releaseWatch).toHaveBeenCalledOnce();
  });

  it("sends activity and commit hints without computing all-time statistics, even after a reader stalls", async () => {
    const activity = { activeRequests: [], recentRequests: [], pending: { byModel: { m: 2 }, byAccount: {} }, errorProvider: "" };
    getActiveRequests.mockResolvedValue(activity);
    const stream = await openStream("?mode=activity");
    try {
      expect(JSON.parse((await stream.read()).slice(6))).toEqual(activity);
      for (let i = 0; i < 100; i++) {
        emitter.emit("pending");
        await new Promise(resolve => setImmediate(resolve));
      }
      expect(getActiveRequests.mock.calls.length).toBeLessThanOrEqual(4);
      getActiveRequests.mockResolvedValue({ ...activity, recentRequests: [{ id: 101 }] });
      emitter.emit("update");
      for (let i = 0; i < 3; i++) expect(JSON.parse((await stream.read()).slice(6))).toEqual(activity);
      expect(await stream.read()).toBe("event: usage-updated\ndata: {}\n\n");
      expect(JSON.parse((await stream.read()).slice(6))).toEqual({ ...activity, recentRequests: [{ id: 101 }] });
      expect(getUsageStats).not.toHaveBeenCalled();
    } finally { await stream.reader.cancel(); }
    expect(emitter.listenerCount("pending")).toBe(0);
    expect(emitter.listenerCount("update")).toBe(0);
    expect(releaseWatch).toHaveBeenCalledOnce();
  });

  it("ignores a late activity sample when an update arrives during subscription", async () => {
    const initial = Promise.withResolvers();
    getActiveRequests.mockReturnValueOnce(initial.promise);
    const stream = await openStream("?mode=activity");
    try {
      await vi.waitFor(() => expect(getActiveRequests).toHaveBeenCalledOnce());
      emitter.emit("update");
      emitter.emit("pending");
      initial.resolve({ activeRequests: [{ provider: "stale" }] });
      expect(await stream.read()).toContain("usage-updated");
      expect(await stream.read()).toContain('"activeRequests":[]');
      expect(getUsageStats).not.toHaveBeenCalled();
    } finally { stream.abort.abort(); }
  });

  it("does not miss an update while the initial snapshot is still loading", async () => {
    let finish;
    getUsageStats.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const stream = await openStream();
    expect(emitter.listenerCount("update")).toBe(1);
    await vi.waitFor(() => expect(getUsageStats).toHaveBeenCalledOnce());
    emitter.emit("update");
    finish({ totalRequests: 3, pending: {}, recentRequests: [] });

    expect(await stream.read()).toBe("event: usage-updated\ndata: {}\n\n");
    expect(await stream.read()).toContain('"totalRequests":3');
    expect(await stream.read()).toContain('"totalRequests":3');
    expect(await stream.read()).toContain('"totalRequests":4');
    expect(getUsageStats).toHaveBeenCalledTimes(2);
    stream.abort.abort();
  });

  it("reconciles pending activity that arrived during the initial stats read", async () => {
    const snapshot = Promise.withResolvers();
    getUsageStats.mockReturnValueOnce(snapshot.promise);
    const stream = await openStream();
    try {
      await vi.waitFor(() => expect(getUsageStats).toHaveBeenCalledOnce());
      emitter.emit("pending");
      snapshot.resolve({ totalRequests: 4, activeRequests: [{ provider: "stale" }] });
      await vi.waitFor(() => expect(getActiveRequests).toHaveBeenCalledOnce());
      expect(await stream.read()).toContain('"activeRequests":[]');
      expect(getUsageStats).toHaveBeenCalledOnce();
    } finally { stream.abort.abort(); }
  });

  it("coalesces live activity reads and never replays an older pending snapshot", async () => {
    const activity = Promise.withResolvers();
    getActiveRequests.mockReturnValueOnce(activity.promise);
    const stream = await openStream();
    try {
      await stream.read();
      for (let i = 0; i < 10; i++) emitter.emit("pending");
      expect(getActiveRequests).toHaveBeenCalledOnce();
      activity.resolve({ activeRequests: [{ provider: "stale" }] });
      expect(await stream.read()).toContain('"activeRequests":[]');
      expect(getActiveRequests).toHaveBeenCalledTimes(2);
      expect(getUsageStats).toHaveBeenCalledOnce();
    } finally { stream.abort.abort(); }
  });

  it("accepts live updates while stats load but does not revive finished requests", async () => {
    const stream = await openStream();
    const snapshot = Promise.withResolvers();
    try {
      await stream.read();
      getUsageStats.mockReturnValueOnce(snapshot.promise);
      emitter.emit("update");
      expect(await stream.read()).toContain("usage-updated");
      await stream.read();
      await vi.waitFor(() => expect(getUsageStats).toHaveBeenCalledTimes(2));
      emitter.emit("pending");
      expect(await stream.read()).toContain('"activeRequests":[]');
      snapshot.resolve({ totalRequests: 5, activeRequests: [{ provider: "stale" }] });
      const committed = await stream.read();
      expect(committed).toContain('"totalRequests":5');
      expect(committed).toContain('"activeRequests":[]');
    } finally { stream.abort.abort(); }
  });

  it("releases the watcher on cancellation while the first read is pending", async () => {
    const snapshot = Promise.withResolvers();
    getUsageStats.mockReturnValueOnce(snapshot.promise);
    const stream = await openStream();
    await vi.waitFor(() => expect(getUsageStats).toHaveBeenCalledOnce());
    await stream.reader.cancel();
    expect(emitter.listenerCount("update")).toBe(0);
    expect(emitter.listenerCount("pending")).toBe(0);
    expect(releaseWatch).toHaveBeenCalledOnce();
    snapshot.resolve({ totalRequests: 4 });
    stream.abort.abort();
    expect(await stream.read()).toBeNull();
    expect(releaseWatch).toHaveBeenCalledOnce();
  });

  it("closes a failed stream so EventSource can reconnect, without leaking listeners", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    getUsageStats.mockRejectedValueOnce(new Error("synthetic failure"));
    const stream = await openStream();
    expect(await stream.read()).toBeNull();
    expect(emitter.listenerCount("update")).toBe(0);
    expect(emitter.listenerCount("pending")).toBe(0);
  });

  it("coalesces snapshot recalculations during an update burst and cleans up on cancel", async () => {
    let finish;
    getUsageStats.mockResolvedValueOnce({ totalRequests: 1, pending: {}, recentRequests: [] });
    getUsageStats.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const stream = await openStream();
    await stream.read();
    emitter.emit("update");
    await vi.waitFor(() => expect(getUsageStats).toHaveBeenCalledTimes(2));
    emitter.emit("update");
    emitter.emit("update");
    expect(getUsageStats).toHaveBeenCalledTimes(2);
    finish({ totalRequests: 2, pending: {}, recentRequests: [] });
    await vi.waitFor(() => expect(getUsageStats).toHaveBeenCalledTimes(3));
    await stream.reader.cancel();
    expect(emitter.listenerCount("update")).toBe(0);
    expect(emitter.listenerCount("pending")).toBe(0);
  });

  it("bounds queued snapshots and database reads when the subscriber stops reading", async () => {
    const stream = await openStream();
    try {
      await stream.read();
      for (let i = 0; i < 100; i++) {
        emitter.emit("update");
        emitter.emit("pending");
        // Let each refresh complete so single-flight sharing alone cannot hide a backlog.
        await new Promise(resolve => setImmediate(resolve));
      }
      expect(getUsageStats.mock.calls.length).toBeLessThanOrEqual(3);
      expect(getActiveRequests.mock.calls.length).toBeLessThanOrEqual(4);
      getUsageStats.mockResolvedValue({ totalRequests: 104, activeRequests: [] });
      getActiveRequests.mockResolvedValue({ activeRequests: [{ provider: "latest" }] });
      const messages = [];
      while (messages.length < 8) {
        const message = await stream.read();
        messages.push(message);
        if (message.includes('"totalRequests":104')) break;
      }
      expect(messages.at(-1)).toContain('"totalRequests":104');
      expect(messages.filter(message => message.includes("usage-updated"))).toHaveLength(2);
      expect(messages.filter(message => message.includes('"provider":"latest"'))).toHaveLength(1);
    } finally {
      await stream.reader.cancel();
    }
  });

  it("reconciles pending activity even when no commit arrives after backpressure", async () => {
    const stream = await openStream();
    try {
      await stream.read();
      for (let i = 0; i < 100; i++) {
        emitter.emit("pending");
        await new Promise(resolve => setImmediate(resolve));
      }
      expect(getActiveRequests.mock.calls.length).toBeLessThanOrEqual(3);
      getActiveRequests.mockResolvedValue({ activeRequests: [{ provider: "latest" }] });
      const messages = [];
      while (messages.length < 4) {
        const message = await stream.read();
        messages.push(message);
        if (message.includes("latest")) break;
      }
      expect(messages.at(-1)).toContain("latest");
      expect(getUsageStats).toHaveBeenCalledOnce();
    } finally {
      await stream.reader.cancel();
    }
  });

  it("closes usage and console subscriptions before HTTP drain and rejects late subscriptions", async () => {
    const consoleEmitter = new EventEmitter();
    vi.doMock("@/lib/consoleLogBuffer", () => ({
      getConsoleSnapshot: () => ({ logs: [], sequence: 0 }),
      getConsoleEmitter: () => consoleEmitter,
      initConsoleLogCapture: () => {},
    }));
    const { registerShutdownHook, runShutdownHooks } = await import("@/lib/shutdownLifecycle.js");
    const lifecycle = globalThis[Symbol.for("kitsunerouter.shutdown.lifecycle")];
    const previous = { ...lifecycle };
    Object.assign(lifecycle, { hooks: new Map(), draining: false, pending: null });
    let usage;
    let consoleReader;
    try {
      const { GET: getConsoleStream } = await import("@/app/api/translator/console-logs/stream/route.js");
      usage = await openStream();
      const consoleResponse = await getConsoleStream(new Request("http://localhost/api/translator/console-logs/stream"));
      consoleReader = consoleResponse.body.getReader();
      expect(await usage.read()).toContain('"totalRequests":4');
      expect((await consoleReader.read()).done).toBe(false);
      const drain = vi.fn(async () => {
        expect(await usage.read()).toBeNull();
        expect((await consoleReader.read()).done).toBe(true);
        expect(emitter.listenerCount("update")).toBe(0);
        expect(consoleEmitter.listenerCount("lines")).toBe(0);
        expect(releaseWatch).toHaveBeenCalledOnce();
        const lateUsage = await openStream();
        expect(await lateUsage.read()).toBeNull();
        expect(getUsageStats).toHaveBeenCalledOnce();
      });
      registerShutdownHook("fixture-http-drain", 20, drain);
      await runShutdownHooks({ deadlineMs: 1000 });
      expect(drain).toHaveBeenCalledOnce();
    } finally {
      await usage?.reader.cancel();
      await consoleReader?.cancel();
      Object.assign(lifecycle, previous);
      vi.doUnmock("@/lib/consoleLogBuffer");
    }
  });
});
