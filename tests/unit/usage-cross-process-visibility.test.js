import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const execute = promisify(execFile);
const driverUrl = new URL("../../src/lib/db/driver.js", import.meta.url).href;
const usageUrl = new URL("../../src/lib/db/repos/usageRepo.js", import.meta.url).href;
const outboxUrl = new URL("../../src/lib/db/helpers/usageOutbox.js", import.meta.url).href;
const testGlobals = ["_dbAdapter", "_pendingRequests", "_lastErrorProvider", "_statsEmitter", "_pendingTimers", "_recentRing", "_connectionMapCache", "_statsEmitTimers", "_requestFailureCounts"];
let directory, previous, driver, database, usage;

beforeEach(async () => {
  previous = new Map(testGlobals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of testGlobals) delete globalThis[key];
  directory = await mkdtemp(join(tmpdir(), "kitsune-usage-workers-"));
  vi.stubEnv("DATA_DIR", directory);
  vi.resetModules();
  driver = await import("@/lib/db/driver.js");
  usage = await import("@/lib/db/repos/usageRepo.js");
  database = await driver.getAdapter();
});

afterEach(async () => {
  await driver?.closeDb();
  for (const timer of Object.values(globalThis._statsEmitTimers || {})) clearTimeout(timer);
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

async function worker(action, eventIds = []) {
  const { stdout } = await execute(process.execPath, ["--input-type=module", "-e", `
    const { getAdapter, closeDb } = await import(${JSON.stringify(driverUrl)});
    const { enqueueRequestUsage, flushUsageQueue } = await import(${JSON.stringify(usageUrl)});
    const { projectOutboxBatch } = await import(${JSON.stringify(outboxUrl)});
    const adapter = await getAdapter();
    const action = ${JSON.stringify(action)};
    if (action === "accept") {
      await flushUsageQueue({stop: true});
      for (const eventId of ${JSON.stringify(eventIds)}) {
        await enqueueRequestUsage({ eventId, provider: "worker-fixture", model: "measured",
          apiKey: "synthetic-worker-key-private-tail", tokens: { prompt_tokens: 2, completion_tokens: 3 } });
      }
    } else {
      // Exercise one externally visible commit even if projection needs
      // multiple internal batches on a busy CI worker.
      adapter.transaction(() => {
        for (let remaining = 3; remaining > 0; remaining--) {
          if (!projectOutboxBatch(adapter, { force: true })) return;
        }
        throw new Error("Sibling projection did not exhaust the two-event fixture");
      });
    }
    console.log(JSON.stringify({ pid: process.pid, driver: adapter.driver }));
    await closeDb();
  `], { env: { ...process.env, DATA_DIR: directory }, timeout: 5000 });
  const child = JSON.parse(stdout.trim().split("\n").at(-1));
  expect(child.pid).not.toBe(process.pid);
  if (process.versions.bun) expect(child.driver).toBe("bun:sqlite");
}

async function openStream(GET, query = "") {
  const response = await GET(new Request(`http://localhost/api/usage/stream${query}`));
  const reader = response.body.getReader();
  return {
    cancel: () => reader.cancel(),
    async read() {
      const { value, done } = await reader.read();
      return done ? null : new TextDecoder().decode(value);
    },
  };
}

describe("usage visibility across independent native database writers", () => {
  it("notifies existing streams once for a sibling's committed batch, after acceptance alone stays quiet", async () => {
    if (process.versions.bun) expect(database.driver).toBe("bun:sqlite");
    await usage.flushUsageQueue({ stop: true });
    const { GET } = await import("@/app/api/usage/stream/route.js");
    const streams = await Promise.all([openStream(GET), openStream(GET, "?mode=activity")]);
    const updates = vi.fn();
    usage.statsEmitter.on("update", updates);
    try {
      expect(await streams[0].read()).toContain('"totalRequests":0');
      expect(JSON.parse((await streams[1].read()).slice(6))).toEqual({
        activeRequests: [], recentRequests: [], errorProvider: "", pending: { byModel: {}, byAccount: {} },
      });
      await worker("accept", ["worker-accepted-1", "worker-accepted-2"]);
      expect((await usage.getUsageQueueMetrics()).depth).toBe(2);
      expect(await usage.getUsageHistory()).toEqual([]);
      const nextMessages = Promise.all(streams.map(stream => stream.read()));
      expect(await Promise.race([nextMessages, delay(1300, "quiet")])).toBe("quiet");
      expect(updates).not.toHaveBeenCalled();

      await worker("project");
      expect(await Promise.race([nextMessages, delay(3000, "missing update", { ref: false })]))
        .toEqual(Array(2).fill("event: usage-updated\ndata: {}\n\n"));
      for (const stream of streams) {
        const live = JSON.parse((await stream.read()).slice(6));
        expect(live.activeRequests).toEqual([]);
        expect(live.recentRequests).toHaveLength(2);
        expect(JSON.stringify(live)).not.toContain("synthetic-worker-key-private-tail");
        if (stream === streams[1]) expect(live).not.toHaveProperty("totalRequests");
      }
      const snapshot = JSON.parse((await streams[0].read()).slice(6));
      expect(snapshot).toMatchObject({ totalRequests: 2, activeRequests: [] });
      expect(snapshot.recentRequests).toHaveLength(2);
      expect(JSON.stringify(snapshot)).not.toContain("synthetic-worker-key-private-tail");
      expect((await usage.getUsageQueueMetrics()).depth).toBe(0);
      expect(updates).toHaveBeenCalledOnce();
    } finally {
      await Promise.all(streams.map(stream => stream.cancel()));
      usage.statsEmitter.off("update", updates);
    }
  }, 10_000);

  it.each(["idle", "expired"])("keeps recovering a sibling's accepted events after an %s non-stopping flush", async (mode) => {
    const deadline = mode === "expired" ? Date.now() - 1 : undefined;
    const result = await usage.flushUsageQueue({ deadline });
    expect(result.drained).toBe(mode === "idle");
    await worker("accept", [`worker-recover-${mode}`]);
    await vi.waitFor(async () => {
      expect((await usage.getUsageStats("all")).totalRequests).toBe(1);
    }, { timeout: 3500 });
    expect((await usage.getUsageQueueMetrics()).depth).toBe(0);
    expect(await usage.getUsageHistory()).toHaveLength(1);
  }, 10_000);
});
