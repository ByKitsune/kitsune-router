import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";

const globals = ["_dbAdapter", "_pendingRequests", "_lastErrorProvider", "_statsEmitter", "_pendingTimers", "_recentRing", "_connectionMapCache", "_statsEmitTimers", "_requestFailureCounts"];
let directory, previous, db, adapter, usage;
const provider = "outbox-fixture", model = "measured";
const request = overrides => ({ eventId: "event-one", timestamp: "2026-10-26T12:00:00Z", provider, model, tokens: { prompt_tokens: 1000, completion_tokens: 500, cached_tokens: 100 }, ...overrides });
const frozenRequest = eventId => ({
  ...request({ eventId }), dateKey: "2026-10-26",
  connectionId: null, apiKey: null, endpoint: null, status: "ok",
  cost: 0.0039, inputCost: 0.0018, cachedCost: 0.0001, outputCost: 0.002,
  quote: { timestamp: "2026-10-26T12:00:00Z", pricing: { input: 2, output: 4, cached: 1 } },
});

beforeEach(async () => {
  previous = new Map(globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) delete globalThis[key];
  directory = await mkdtemp(join(tmpdir(), "zen-usage-outbox-"));
  vi.stubEnv("DATA_DIR", directory);
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-26T12:00:00Z"));
  db = await import("@/lib/db/index.js");
  usage = await import("@/lib/db/repos/usageRepo.js");
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
  await db.updatePricing({ [provider]: { [model]: { input: 2, output: 4, cached: 1 } } });
});

afterEach(async () => {
  await adapter?.close();
  vi.clearAllTimers(); vi.useRealTimers();
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules();
  await rm(directory, { recursive: true, force: true });
});

async function crashAfterAccept({ project = false } = {}) {
  const driver = pathToFileURL(join(process.cwd(), "src/lib/db/driver.js")).href;
  const repo = pathToFileURL(join(process.cwd(), "src/lib/db/repos/usageRepo.js")).href;
  const outbox = pathToFileURL(join(process.cwd(), "src/lib/db/helpers/usageOutbox.js")).href;
  const payload = frozenRequest(project ? "crash-projected" : "crash-accepted");
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    const { getAdapter } = await import(${JSON.stringify(driver)});
    const { initializeUsagePersistence } = await import(${JSON.stringify(repo)});
    const { queueOutboxAcceptance, projectOutboxBatch } = await import(${JSON.stringify(outbox)});
    const db = await getAdapter();
    const state = initializeUsagePersistence(db); state.stopped = true; clearTimeout(state.timer);
    await queueOutboxAcceptance(db, ${JSON.stringify(payload)});
    ${project ? "projectOutboxBatch(db, { force: true });" : ""}
    process.stdout.write("READY\\n"); setInterval(() => {}, 1000);
  `], { env: { PATH: process.env.PATH, HOME: directory, DATA_DIR: directory }, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const exited = new Promise((resolve, reject) => { child.on("error", reject); child.on("exit", (code, signal) => resolve({ code, signal })); });
  await new Promise((resolve, reject) => {
    let text = "";
    child.stdout.on("data", chunk => { text += chunk; if (text.includes("READY\n")) resolve(); });
    child.on("error", reject);
    child.on("exit", code => { if (!text.includes("READY\n")) reject(new Error(stderr || `child exited ${code}`)); });
  });
  child.kill("SIGKILL");
  expect((await exited).signal).toBe("SIGKILL");
  return payload;
}

function startUsageWriter(worker, eventCount) {
  const moduleUrl = path => pathToFileURL(join(process.cwd(), "src/lib/db", path)).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    const { getAdapter } = await import(${JSON.stringify(moduleUrl("driver.js"))});
    const { initializeUsagePersistence } = await import(${JSON.stringify(moduleUrl("repos/usageRepo.js"))});
    const { queueOutboxAcceptance, projectOutboxBatch } = await import(${JSON.stringify(moduleUrl("helpers/usageOutbox.js"))});
    const db = await getAdapter();
    const state = initializeUsagePersistence(db);
    state.stopped = true;
    clearTimeout(state.timer);
    const begin = new Promise(resolve => process.stdin.once("data", resolve));
    process.stdout.write("READY\\n");
    await begin;
    process.stdin.pause();
    try {
      const entry = ${JSON.stringify(frozenRequest("shared-event"))};
      await queueOutboxAcceptance(db, entry);
      for (let offset = 0; offset < ${eventCount}; offset += 5) {
        const writes = Array.from({ length: Math.min(5, ${eventCount} - offset) }, (_, index) =>
          queueOutboxAcceptance(db, { ...entry, eventId: \`worker-${worker}-\${offset + index}\` }));
        await Promise.all(writes);
        projectOutboxBatch(db);
        await new Promise(resolve => setImmediate(resolve));
      }
      projectOutboxBatch(db);
    } finally {
      await db.close();
    }
  `], { env: { PATH: process.env.PATH, DATA_DIR: directory }, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  child.stdin.on("error", () => {});
  const done = new Promise(resolve => {
    child.once("error", error => resolve({ error: error.message }));
    child.once("close", (code, signal) => resolve({ code, signal, stderr }));
  });
  const ready = new Promise((resolve, reject) => {
    child.stdout.on("data", chunk => {
      stdout += chunk;
      if (stdout.includes("READY\n")) resolve();
    });
    done.then(result => reject(new Error(`Writer ${worker} failed to start: ${JSON.stringify(result)}`)));
  });
  return { child, done, ready };
}

describe("durable usage acceptance and exactly-once projection", () => {
  it("accepts durably without query visibility, then projects frozen tokens, costs and delivered tier", async () => {
    const entry = request({ tokens: { prompt_tokens: 1000, completion_tokens: 500, cached_tokens: 100, cache_creation_5m_tokens: 10, cache_creation_1h_tokens: 20, actualServiceTier: "priority" } });
    await usage.enqueueRequestUsage(entry);
    expect(await usage.getUsageHistory()).toEqual([]);
    const accepted = JSON.parse(adapter.get("SELECT payload FROM usageOutbox").payload);
    expect(accepted.tokens).toEqual(entry.tokens);
    expect(accepted.quote).toMatchObject({ timestamp: entry.timestamp, pricing: { input: 2, output: 4, cached: 1 } });
    entry.tokens.prompt_tokens = 9_999_999;
    await db.updatePricing({ [provider]: { [model]: { input: 100, output: 100 } } });
    await usage.flushUsageQueue();
    const row = (await usage.getUsageHistory())[0];
    expect(row.tokens.prompt_tokens).toBe(1000);
    expect(row.tokens.actualServiceTier).toBe("priority");
    expect(row.cost).toBe(accepted.cost);
    expect(adapter.get("SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'").value).toBe("1");
  });

  it("freezes key ownership before projection, without copying client credentials into usage or responses", async () => {
    const keys = ["sk-twins-registered", "sk-twins-other", "sk-twins-retired-a", "sk-twins-retired-b"];
    for (const [index, key] of keys.slice(0, 2).entries()) {
      adapter.run("INSERT INTO apiKeys(id,key,name,createdAt) VALUES(?,?,'Team','2026')", [`id-${index}`, key]);
    }
    const events = keys.map((apiKey, i) => request({ eventId: `keyed-${i}`, apiKey }));
    const assertPrivate = value => {
      const json = JSON.stringify(value);
      for (const key of keys) expect(json).not.toContain(key);
    };
    await Promise.all([...events, events[0]].map(entry => usage.enqueueRequestUsage(entry)));
    const receipts = adapter.all("SELECT payload,bytes FROM usageOutbox");
    expect(receipts).toHaveLength(4);
    assertPrivate(receipts);
    for (const receipt of receipts) expect(receipt.bytes).toBe(Buffer.byteLength(receipt.payload));
    expect(events[0].apiKey).toBe(keys[0]);

    // A rotation and then reusing the old credential under a different ID
    // cannot transfer an already accepted request to the replacement row.
    await db.updateApiKey("id-0", { key: "rotated-client-key" });
    await db.deleteApiKey("id-1");
    adapter.run("INSERT INTO apiKeys(id,key,name,createdAt) VALUES('replacement',?,'New','2026')", [keys[0]]);
    await usage.flushUsageQueue();
    await usage.saveRequestUsage(request({ eventId: "rotated", apiKey: "rotated-client-key" }));
    await usage.saveRequestUsage(events[0]);
    expect((await usage.getKeyUsage("all", "id-0"))[0].requests).toBe(2);
    expect((await usage.getKeyUsage("all", "replacement"))[0].requests).toBe(0);
    expect(await usage.getUsageStats("all", "id-1")).toBeNull();
    const history = await usage.getUsageHistory();
    expect(history).toHaveLength(5);
    expect(history.filter(row => row.apiKeyMasked === "sk-twins***")).toHaveLength(4);
    expect(history.some(row => Object.hasOwn(row, "apiKey"))).toBe(false);
    keys.push("rotated-client-key");
    assertPrivate([history, adapter.all("SELECT * FROM usageHistory"), adapter.all("SELECT * FROM usageDaily")]);
    for (const period of ["24h", "all"]) {
      const stats = await usage.getUsageStats(period);
      assertPrivate(stats);
      const groups = Object.values(stats.byApiKey);
      expect(groups).toHaveLength(4);
      expect(groups.find(row => row.keyId === "id-0")).toMatchObject({ requests: 2, keyName: "Team" });
      expect(groups.find(row => row.keyId === "id-1")).toMatchObject({ requests: 1, apiKeyMasked: "sk-twins***" });
      expect(new Set(groups.filter(row => !row.keyId).map(row => row.keyGroupId)).size).toBe(2);
    }
  });

  it("keeps imported delimiter IDs, prototype-like names and unkeyed traffic in distinct usage buckets", async () => {
    for (const [id, key] of [["local-no-key", "key-a"], ["x|y", "key-b"], ["x", "key-c"]]) {
      adapter.run("INSERT INTO apiKeys(id,key,createdAt) VALUES(?,?,'2026')", [id, key]);
    }
    const rows = [["one", "key-a", "m"], ["two", null, "m"], ["three", "key-b", "m"], ["four", "key-c", "y|m"]];
    for (const [eventId, apiKey, model] of rows) {
      await usage.saveRequestUsage(request({ eventId, apiKey, model, provider: "constructor" }));
    }
    for (const period of ["today", "all"]) {
      const stats = await usage.getUsageStats(period);
      expect(Object.values(stats.byApiKey)).toHaveLength(4);
      expect(Object.values(stats.byApiKey).every(row => row.requests === 1)).toBe(true);
      expect(stats.byProvider.constructor.requests).toBe(4);
    }
    expect(Object).not.toHaveProperty("requests");
  });

  it("masks credentials supplied directly to either durable receipt path", async () => {
    const { acceptOutbox, queueOutboxAcceptance } = await import("@/lib/db/helpers/usageOutbox.js");
    const key = "direct-producer-private-tail";
    const entry = { ...frozenRequest("direct"), apiKey: key };
    acceptOutbox(adapter, entry);
    await queueOutboxAcceptance(adapter, { ...entry, eventId: "queued" });
    expect(entry.apiKey).toBe(key);
    expect(JSON.stringify(adapter.all("SELECT payload FROM usageOutbox"))).not.toContain(key);
    await usage.flushUsageQueue();
    expect(adapter.all("SELECT apiKey FROM usageHistory")).toEqual([{ apiKey: "direct-p***" }, { apiKey: "direct-p***" }]);
    expect(Object.values((await usage.getUsageStats("all")).byApiKey)).toMatchObject([{ requests: 2 }]);
  });

  it("never field-deduplicates distinct requests but replays a serialized event once", async () => {
    await usage.saveRequestUsage(request({ eventId: "one" }));
    await usage.saveRequestUsage(request({ eventId: "two" }));
    await usage.saveRequestUsage(JSON.parse(JSON.stringify(request({ eventId: "one" }))));
    expect(await usage.getUsageHistory()).toHaveLength(2);
    expect((await usage.getUsageStats("all")).totalRequests).toBe(2);
    expect(adapter.get("SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'").value).toBe("2");
  });

  it("reports each committed attempt with its own identity and measured details in both recent views", async () => {
    await usage.getActiveRequests();
    const first = request({
      eventId: "recent-first", apiKey: "synthetic-not-for-export", endpoint: "/v1/responses",
      latency: { ttft: 18.4, total: 230.7 },
    });
    const { id: firstId } = await usage.saveRequestUsage(first);
    const { id: secondId } = await usage.saveRequestUsage(request({ ...first, eventId: "recent-second", latency: { ttft: 21, total: 280 } }));
    await usage.saveRequestUsage(first);
    const { id: thirdId } = await usage.saveRequestUsage(request({
      eventId: "recent-unmeasured", status: "error", tokens: { usage_invalid: true },
    }));

    const stats = await usage.getUsageStats("all");
    const active = await usage.getActiveRequests();
    expect(active.recentRequests).toEqual(stats.recentRequests);
    expect(stats.recentRequests).toMatchObject([
      { id: thirdId, status: "error", promptTokens: 0, completionTokens: 0, cost: null, ttftMs: null, totalMs: null },
      { id: secondId, endpoint: "/v1/responses", promptTokens: 1000, completionTokens: 500, cachedTokens: 100, ttftMs: 21, totalMs: 280 },
      { id: firstId, endpoint: "/v1/responses", promptTokens: 1000, completionTokens: 500, cachedTokens: 100, ttftMs: 18, totalMs: 231 },
    ]);
    expect(JSON.stringify(stats.recentRequests)).not.toContain(first.apiKey);
  });

  it("limits the live view to 20 attempts and reads legacy rows with no token JSON", async () => {
    await usage.getActiveRequests();
    let lastId;
    for (let i = 0; i < 21; i++) {
      const result = adapter.run("INSERT INTO usageHistory(timestamp, provider, model, promptTokens, completionTokens) VALUES(?, ?, ?, ?, ?)",
        [new Date().toISOString(), provider, model, i, 1]);
      lastId = Number(result.lastInsertRowid);
    }
    const { recentRequests } = await usage.getActiveRequests();
    expect(recentRequests).toHaveLength(20);
    expect(recentRequests[0]).toMatchObject({ id: lastId, promptTokens: 20, completionTokens: 1 });
    expect(recentRequests.at(-1).id).toBe(lastId - 19);
  });

  it("rolls history/daily/lifetime back together and retries without premature JS markers or repricing", async () => {
    const entry = request();
    const run = adapter.run.bind(adapter);
    const fault = vi.spyOn(adapter, "run").mockImplementation((sql, params) => {
      if (sql.startsWith("INSERT INTO usageDaily")) throw Object.assign(new Error("simulated full"), { code: "SQLITE_FULL" });
      return run(sql, params);
    });
    await expect(usage.saveRequestUsage(entry)).rejects.toMatchObject({ code: "SQLITE_FULL" });
    expect(entry._persistedUsageId).toBeUndefined();
    expect(adapter.get("SELECT COUNT(*) AS n FROM usageHistory").n).toBe(0);
    expect(adapter.get("SELECT COUNT(*) AS n FROM usageOutbox").n).toBe(1);
    expect(adapter.get("SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'")).toBeUndefined();
    const snapshot = JSON.parse(adapter.get("SELECT payload FROM usageOutbox").payload);
    fault.mockRestore();
    await db.updatePricing({ [provider]: { [model]: { input: 200, output: 200 } } });
    await usage.saveRequestUsage(entry);
    expect(entry._persistedUsageId).toBeGreaterThan(0);
    expect(entry.cost).toBe(snapshot.cost);
    expect(adapter.get("SELECT COUNT(*) AS n FROM usageOutbox").n).toBe(0);
    expect((await usage.getUsageStats("all")).totalRequests).toBe(1);
  });

  it("commits successful siblings in a batch while a failing event remains queued", async () => {
    const { projectOutboxBatch } = await import("@/lib/db/helpers/usageOutbox.js");
    for (const eventId of ["first-in-batch", "blocked-in-batch", "last-in-batch"]) {
      await usage.enqueueRequestUsage(request({ eventId }));
    }
    adapter.exec(`CREATE TRIGGER block_one_usage BEFORE INSERT ON usageHistory
      WHEN NEW.eventId = 'blocked-in-batch' BEGIN SELECT RAISE(ABORT, 'fixture rejected one event'); END`);

    expect(projectOutboxBatch(adapter, { force: true })).toBe(2);
    expect(adapter.all("SELECT eventId FROM usageHistory ORDER BY id").map(row => row.eventId)).toEqual(["first-in-batch", "last-in-batch"]);
    expect(adapter.get("SELECT eventId, attempts, leaseOwner FROM usageOutbox")).toEqual({ eventId: "blocked-in-batch", attempts: 1, leaseOwner: null });
    expect(JSON.parse(adapter.get("SELECT data FROM usageDaily").data).requests).toBe(2);
    expect(adapter.get("SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'").value).toBe("2");

    adapter.exec("DROP TRIGGER block_one_usage");
    expect(projectOutboxBatch(adapter, { force: true })).toBe(1);
    expect((await usage.getUsageStats("all")).totalRequests).toBe(3);
    expect((await usage.getUsageQueueMetrics()).depth).toBe(0);
  });

  it("loads and writes each daily summary once while counting only newly projected events", async () => {
    const { projectOutboxBatch } = await import("@/lib/db/helpers/usageOutbox.js");
    await usage.saveRequestUsage(request({ eventId: "from-older-writer" }));
    // An older writer left a durable copy after already materializing history.
    const oldPayload = JSON.stringify(frozenRequest("from-older-writer"));
    adapter.run("INSERT INTO usageOutbox(eventId, payload, bytes, acceptedAt) VALUES(?, ?, ?, ?)",
      ["from-older-writer", oldPayload, Buffer.byteLength(oldPayload), Date.now()]);
    for (const [eventId, timestamp] of [["second", "2026-10-25T12:00:00Z"], ["third", "2026-10-26T12:00:00Z"], ["fourth", "2026-10-25T12:00:00Z"]]) {
      await usage.enqueueRequestUsage(request({ eventId, timestamp }));
    }
    const reads = vi.spyOn(adapter, "get");
    const writes = vi.spyOn(adapter, "run");
    const before = (await usage.getUsageQueueMetrics()).projected;
    expect(projectOutboxBatch(adapter, { force: true })).toBe(4);
    expect(reads.mock.calls.filter(([sql]) => sql.startsWith("SELECT data FROM usageDaily"))).toHaveLength(2);
    expect(writes.mock.calls.filter(([sql]) => sql.startsWith("INSERT INTO usageDaily"))).toHaveLength(2);
    expect(writes.mock.calls.filter(([sql]) => sql.includes("VALUES('totalRequestsLifetime'"))).toHaveLength(1);
    const days = adapter.all("SELECT data FROM usageDaily ORDER BY dateKey").map(row => JSON.parse(row.data));
    for (const day of days) expect(day).toMatchObject({ requests: 2, promptTokens: 2000, completionTokens: 1000, cachedTokens: 200 });
    expect(adapter.get("SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'").value).toBe("4");
    expect(await usage.getUsageQueueMetrics()).toMatchObject({ depth: 0, projected: before + 3 });
  });

  it("rolls a failed summary flush back before retrying each row", async () => {
    const { projectOutboxBatch } = await import("@/lib/db/helpers/usageOutbox.js");
    await usage.enqueueRequestUsage(request({ eventId: "accepted-day" }));
    await usage.enqueueRequestUsage(request({ eventId: "rejected-day", timestamp: "2026-10-25T12:00:00Z" }));
    adapter.exec(`CREATE TRIGGER block_daily_date BEFORE INSERT ON usageDaily
      WHEN NEW.dateKey = '2026-10-25' BEGIN SELECT RAISE(ABORT, 'fixture rejected one date'); END`);
    expect(projectOutboxBatch(adapter, { force: true })).toBe(1);
    expect(adapter.all("SELECT eventId FROM usageHistory")).toEqual([{ eventId: "accepted-day" }]);
    expect(adapter.all("SELECT dateKey FROM usageDaily")).toEqual([{ dateKey: "2026-10-26" }]);
    expect(adapter.get("SELECT eventId, attempts FROM usageOutbox")).toEqual({ eventId: "rejected-day", attempts: 1 });
    expect(adapter.get("SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'").value).toBe("1");
  });

  it("durably admits concurrent pricing waves and coalesces a waiting duplicate", async () => {
    vi.useRealTimers();
    const state = usage.initializeUsagePersistence(adapter);
    state.stopped = true;
    const entries = Array.from({ length: 1024 }, (_, i) => request({ eventId: `burst-${i}` }));
    const receipts = await Promise.all([...entries, entries.at(-1)].map(entry => usage.enqueueRequestUsage(entry)));
    expect(receipts.every(receipt => receipt.accepted)).toBe(true);
    expect(await usage.getUsageQueueMetrics()).toMatchObject({ depth: entries.length, rejected: 0, accepted: entries.length,
      accepting: 0, activeAdmissions: 0, admissionBytes: 0 });
    expect(await usage.flushUsageQueue({ deadline: Date.now() + 20000 })).toMatchObject({ drained: true, depth: 0 });
    expect(adapter.get("SELECT COUNT(*) AS n FROM usageHistory").n).toBe(entries.length);
    expect(adapter.get("SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'").value).toBe(String(entries.length));
  });

  it.each([
    { length: 130, padding: 0, batches: 3, groupMax: 64, grouped: 130 },
    { length: 5, padding: 224 * 1024, batches: 3, groupMax: 2, grouped: 4 },
  ])("acknowledges grouped writes only after their count/byte-bounded SQLite transactions ($length events)", async ({ length, padding, batches, groupMax, grouped }) => {
    const { queueOutboxAcceptance } = await import("@/lib/db/helpers/usageOutbox.js");
    const transactions = vi.spyOn(adapter, "transaction");
    const receipts = Array.from({ length }, (_, index) => queueOutboxAcceptance(adapter, {
      ...frozenRequest(`grouped-${index}`), padding: "x".repeat(padding),
    }));
    expect(adapter.get("SELECT COUNT(*) AS n FROM usageOutbox").n).toBe(0);
    const accepted = await Promise.all(receipts);
    expect(accepted.every(receipt => receipt.accepted && !receipt.duplicate)).toBe(true);
    expect(transactions).toHaveBeenCalledTimes(batches);
    const count = adapter.get("SELECT COUNT(*) AS n, SUM(bytes) AS bytes FROM usageOutbox");
    expect(await usage.getUsageQueueMetrics()).toMatchObject({ depth: count.n, bytes: count.bytes, accepted: length,
      commitBatches: batches, groupedReceipts: grouped, commitBatchMax: groupMax, commitFailures: 0 });
  });

  it("admits duplicates while enforcing the shared capacity within one writer group", async () => {
    const { queueOutboxAcceptance } = await import("@/lib/db/helpers/usageOutbox.js");
    adapter.run("UPDATE _meta SET value = '99999' WHERE key = 'usageOutboxDepth'");
    const lastSlot = frozenRequest("last-slot");
    const [accepted, crowded, duplicate] = await Promise.allSettled([
      queueOutboxAcceptance(adapter, lastSlot),
      queueOutboxAcceptance(adapter, frozenRequest("too-late")),
      queueOutboxAcceptance(adapter, lastSlot),
    ]);
    expect(accepted).toMatchObject({ status: "fulfilled", value: { accepted: true, duplicate: false } });
    expect(crowded).toMatchObject({ status: "rejected", reason: { code: "USAGE_OUTBOX_FULL", eventId: "too-late" } });
    expect(duplicate).toMatchObject({ status: "fulfilled", value: { accepted: true, duplicate: true } });
    expect(adapter.all("SELECT eventId FROM usageOutbox")).toEqual([{ eventId: "last-slot" }]);
  });

  it("rejects every receipt from a rolled-back acceptance group, then allows the same IDs to retry", async () => {
    const { queueOutboxAcceptance } = await import("@/lib/db/helpers/usageOutbox.js");
    const entries = [frozenRequest("first-in-commit"), frozenRequest("rollback-commit"), frozenRequest("last-in-commit")];
    adapter.exec(`CREATE TRIGGER rollback_acceptance BEFORE INSERT ON usageOutbox
      WHEN NEW.eventId = 'rollback-commit' BEGIN SELECT RAISE(ROLLBACK, 'fixture rolled back acceptance'); END`);
    const results = await Promise.allSettled(entries.map(entry => queueOutboxAcceptance(adapter, entry)));
    expect(results.every(result => result.status === "rejected")).toBe(true);
    expect(await usage.getUsageQueueMetrics()).toMatchObject({ accepted: 0, depth: 0, bytes: 0, commitFailures: 1 });

    adapter.exec("DROP TRIGGER rollback_acceptance");
    const retried = await Promise.all(entries.map(entry => queueOutboxAcceptance(adapter, entry)));
    expect(retried.every(receipt => receipt.accepted && !receipt.duplicate)).toBe(true);
    expect(await usage.getUsageQueueMetrics()).toMatchObject({ accepted: 3, depth: 3 });
  });

  it("rejects a priced event if the database closes before its writer group runs", async () => {
    const { queueOutboxAcceptance } = await import("@/lib/db/helpers/usageOutbox.js");
    const expected = expect(queueOutboxAcceptance(adapter, frozenRequest("closed-before-commit")))
      .rejects.toMatchObject({ code: "USAGE_DB_CLOSED", eventId: "closed-before-commit" });
    await adapter.close();
    await expected;
    adapter = null;
  });

  it("honors per-process count limits while coalescing an id already at capacity", async () => {
    vi.stubEnv("USAGE_ADMISSION_MAX_EVENTS", "1");
    vi.stubEnv("USAGE_ADMISSION_MAX_BYTES", "4096");
    await db.closeDb();
    adapter = await (await import("@/lib/db/driver.js")).getAdapter();
    const state = usage.initializeUsagePersistence(adapter);
    expect([state.maxAdmissions, state.maxAdmissionBytes]).toEqual([1, 4096]);
    const { admitUsage } = await import("@/lib/db/helpers/usageOutbox.js");
    let release;
    const waiting = admitUsage(state, "one", 1, () => new Promise(resolve => { release = resolve; }));
    expect(admitUsage(state, "one", 1, vi.fn())).toBe(waiting);
    expect(() => admitUsage(state, "two", 1, vi.fn())).toThrow(expect.objectContaining({ code: "USAGE_ACCEPT_BUSY" }));
    release(1);
    await waiting;
    await expect(admitUsage(state, "two", 1, async () => 2)).resolves.toBe(2);
  });

  it("bounds waiting input bytes, preserves duplicate reservations, and settles work at close", async () => {
    const { admitUsage, acceptOutbox } = await import("@/lib/db/helpers/usageOutbox.js");
    const handle = adapter;
    const state = usage.initializeUsagePersistence(handle);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    // Reservations account for serialized snapshots. Synthetic sizes exercise
    // the configured byte ceiling without large fixture allocations.
    const jobs = Array.from({ length: 256 }, (_, i) => admitUsage(state, `active-${i}`, 1,
      async () => { await gate; return acceptOutbox(handle, frozenRequest(`active-${i}`)); }));
    const waiting = vi.fn();
    jobs.push(admitUsage(state, "queued", state.maxAdmissionBytes - 256, waiting));
    expect(admitUsage(state, "queued", 1, waiting)).toBe(jobs.at(-1));
    expect(() => admitUsage(state, "overflow", 1, waiting)).toThrow(expect.objectContaining({
      code: "USAGE_ACCEPT_BUSY", eventId: "overflow",
    }));
    expect(await usage.getUsageQueueMetrics()).toMatchObject({
      accepting: 257, activeAdmissions: 256, waitingAdmissions: 1, admissionBytes: state.maxAdmissionBytes,
    });
    const settled = Promise.allSettled(jobs);
    await db.closeDb();
    adapter = null;
    release();
    expect((await settled).every(result => result.status === "rejected" && result.reason.code === "USAGE_DB_CLOSED")).toBe(true);
    expect(waiting).not.toHaveBeenCalled();
    expect(state.admissions.size).toBe(0);
    expect(state.admissionBytes).toBe(0);
  });

  it("projects ready entries in FIFO order without sorting the backlog under the writer lock", async () => {
    const { acceptOutbox, projectOutboxBatch } = await import("@/lib/db/helpers/usageOutbox.js");
    const now = Date.now();
    // Identical acceptance times verify the rowid tie-breaker. A backed-off
    // attempt and an outstanding lease precede the eligible batch.
    for (let i = 0; i < 25; i++) acceptOutbox(adapter, frozenRequest(`queued-${i}`));
    adapter.run("UPDATE usageOutbox SET nextAttemptAt = ?, attempts = 1 WHERE eventId = 'queued-0'", [now + 60000]);
    adapter.run("UPDATE usageOutbox SET leaseUntil = ? WHERE eventId = 'queued-1'", [now + 60000]);
    const selection = vi.spyOn(adapter, "all");
    const projected = projectOutboxBatch(adapter);
    const [query, params] = selection.mock.calls.find(([sql]) => sql.includes("ORDER BY acceptedAt"));
    const plan = adapter.all("EXPLAIN QUERY PLAN " + query, params).map(row => row.detail).join(" ");
    expect(plan).toContain("idx_uo_fifo");
    expect(plan).not.toContain("TEMP B-TREE");
    expect(projected).toBeGreaterThan(0);
    expect(projected).toBeLessThanOrEqual(20);
    expect(adapter.all("SELECT eventId FROM usageHistory ORDER BY id").map(row => row.eventId))
      .toEqual(Array.from({ length: projected }, (_, i) => `queued-${i + 2}`));
    const totals = adapter.get("SELECT COUNT(*) AS depth, SUM(bytes) AS bytes FROM usageOutbox");
    expect(await usage.getUsageQueueMetrics()).toMatchObject({ ...totals, failedEvents: 1, oldestAgeMs: 0 });
  });

  it("projects a large ready FIFO prefix in one bounded write while retaining leases and retry delays", async () => {
    const { queueOutboxAcceptance, projectOutboxBatch } = await import("@/lib/db/helpers/usageOutbox.js");
    await Promise.all(Array.from({ length: 160 }, (_, i) => queueOutboxAcceptance(adapter, frozenRequest(`wave-${i}`))));
    adapter.run("UPDATE usageOutbox SET nextAttemptAt = ?, attempts = 1 WHERE eventId = 'wave-0'", [Date.now() + 10000]);
    adapter.run("UPDATE usageOutbox SET leaseUntil = ? WHERE eventId = 'wave-1'", [Date.now() + 10000]);
    const writes = vi.spyOn(adapter, "run");
    // Hold the monotonic clock still so only the row bound can end this batch.
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    expect(projectOutboxBatch(adapter)).toBe(128);
    clock.mockRestore();
    expect(adapter.all("SELECT eventId FROM usageHistory ORDER BY id").map(r => r.eventId))
      .toEqual(Array.from({ length: 128 }, (_, i) => `wave-${i + 2}`));
    expect(writes.mock.calls.filter(([sql]) => sql.startsWith("INSERT INTO usageDaily"))).toHaveLength(1);
    expect(await usage.getUsageQueueMetrics()).toMatchObject({
      projectionBatches: 1, projectionBatchMax: 128, depth: 32, failedEvents: 1,
    });
    expect(JSON.parse(adapter.get("SELECT data FROM usageDaily").data).requests).toBe(128);
    expect(adapter.get("SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'").value).toBe("128");
  });

  it("caps the FIFO payload read before materializing a large record backlog", async () => {
    const { queueOutboxAcceptance, projectOutboxBatch } = await import("@/lib/db/helpers/usageOutbox.js");
    await Promise.all(Array.from({ length: 65 }, (_, i) => queueOutboxAcceptance(adapter, {
      ...frozenRequest(`bytes-${i}`), padding: i < 2 ? "x".repeat(150 * 1024) : "",
    })));
    const reads = vi.spyOn(adapter, "all");
    expect(projectOutboxBatch(adapter)).toBe(1);
    const query = reads.mock.calls.find(([sql]) => sql.startsWith("SELECT eventId, payload, bytes"));
    expect(query[1].at(-1)).toBe(1);
    expect(adapter.get("SELECT eventId FROM usageHistory").eventId).toBe("bytes-0");
    expect(await usage.getUsageQueueMetrics()).toMatchObject({ depth: 64, projectionBatchMax: 1 });
  });

  it("never acknowledges an ignored insert or discards a receipt without matching history", async () => {
    const { queueOutboxAcceptance, projectOutboxBatch } = await import("@/lib/db/helpers/usageOutbox.js");
    const entry = frozenRequest("ignored");
    adapter.exec("CREATE TRIGGER ignore_acceptance BEFORE INSERT ON usageOutbox BEGIN SELECT RAISE(IGNORE); END");
    await expect(queueOutboxAcceptance(adapter, entry)).rejects.toThrow(/ignored/);
    expect(await usage.getUsageQueueMetrics()).toMatchObject({ depth: 0, commitFailures: 1, accepted: 0 });
    adapter.exec("DROP TRIGGER ignore_acceptance");
    await queueOutboxAcceptance(adapter, entry);
    adapter.exec("CREATE TRIGGER ignore_history BEFORE INSERT ON usageHistory BEGIN SELECT RAISE(IGNORE); END");
    expect(projectOutboxBatch(adapter)).toBe(0);
    expect(await usage.getUsageQueueMetrics()).toMatchObject({ depth: 1, failedEvents: 1, projected: 0 });
    adapter.exec("DROP TRIGGER ignore_history");
    expect(projectOutboxBatch(adapter, { force: true })).toBe(1);
    expect(await usage.getUsageQueueMetrics()).toMatchObject({ depth: 0, projected: 1 });
  });

  it("coalesces a burst of pricing reads without mixing tariff periods or stale overrides", async () => {
    const { getPricingForModel } = await import("@/lib/db/repos/pricingRepo.js");
    const read = vi.spyOn(adapter, "get");
    const quotes = await Promise.all(Array.from({ length: 48 }, (_, i) =>
      getPricingForModel("gemini", "gemini-3.8-flash", {
        timestamp: i % 2 ? "2026-12-31T12:00:00Z" : "2027-01-01T12:00:00Z",
      })));
    expect(read.mock.calls.filter(([, params]) => params?.[0] === "cacheRevision:pricing").length).toBeLessThanOrEqual(3);
    expect(quotes[0].input).toBeGreaterThan(quotes[1].input);
    for (const [i, quote] of quotes.entries()) expect(quote.input).toBe(quotes[i % 2].input);
    expect((await getPricingForModel(provider, model)).input).toBe(2);
    await db.updatePricing({ [provider]: { [model]: { input: 17 } } });
    expect((await getPricingForModel(provider, model)).input).toBe(17);
  });

  it("discards an in-flight burst snapshot when the pricing revision changes before use", async () => {
    const { getPricingForModel } = await import("@/lib/db/repos/pricingRepo.js");
    const read = adapter.all.bind(adapter);
    let checks = 0;
    vi.spyOn(adapter, "all").mockImplementation((sql, params) => {
      if (sql.includes("FROM _meta WHERE key IN") && ++checks === 2) {
        adapter.run("UPDATE kv SET value = ? WHERE scope = 'pricing' AND key = ?",
          [JSON.stringify({ [model]: { input: 31, output: 42 } }), provider]);
      }
      return read(sql, params);
    });
    const quotes = await Promise.all(Array.from({ length: 12 }, () => getPricingForModel(provider, model)));
    for (const quote of quotes) expect(quote).toMatchObject({ input: 31, output: 42 });
  });

  it("wakes the projector before the next idle poll when new usage is accepted", async () => {
    await vi.advanceTimersByTimeAsync(0);
    await usage.enqueueRequestUsage(request());
    expect(await usage.getUsageHistory()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(30);
    expect(await usage.getUsageHistory()).toHaveLength(1);
  });

  it("retries every queued event after SQLite rolls back the whole writer transaction", async () => {
    const { projectOutboxBatch } = await import("@/lib/db/helpers/usageOutbox.js");
    for (const eventId of ["first", "rollback", "last"]) {
      await usage.enqueueRequestUsage(request({ eventId }));
    }
    adapter.exec(`CREATE TRIGGER abort_usage_batch BEFORE INSERT ON usageHistory
      WHEN NEW.eventId = 'rollback' BEGIN SELECT RAISE(ROLLBACK, 'fixture rolled back the transaction'); END`);

    expect(() => projectOutboxBatch(adapter, { force: true })).toThrow();
    expect(adapter.get("SELECT COUNT(*) AS n FROM usageHistory").n).toBe(0);
    expect(adapter.get("SELECT COUNT(*) AS n FROM usageDaily").n).toBe(0);
    expect(adapter.get("SELECT COUNT(*) AS n, SUM(attempts) AS attempts FROM usageOutbox")).toEqual({ n: 3, attempts: 0 });
    expect(adapter.get("SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'")).toBeUndefined();

    adapter.exec("DROP TRIGGER abort_usage_batch");
    await usage.flushUsageQueue();
    expect((await usage.getUsageStats("all")).totalRequests).toBe(3);
    expect((await usage.getUsageQueueMetrics()).depth).toBe(0);
  });

  it("keeps usage history, tokens and lifetime in sync across four concurrent writer processes", async () => {
    expect(adapter.driver).not.toBe("sql.js");
    const eventsPerWorker = 35;
    const workers = Array.from({ length: 4 }, (_, worker) => startUsageWriter(worker, eventsPerWorker));
    try {
      await Promise.all(workers.map(writer => writer.ready));
      for (const writer of workers) writer.child.stdin.end("start");
      const outcomes = await Promise.all(workers.map(writer => writer.done));
      for (const outcome of outcomes) expect(outcome, outcome.stderr).toMatchObject({ code: 0, signal: null });
    } finally {
      for (const { child } of workers) {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }
      await Promise.all(workers.map(writer => writer.done));
    }
    await usage.flushUsageQueue();

    const expected = eventsPerWorker * workers.length + 1;
    expect(adapter.get("SELECT COUNT(*) AS n, COUNT(DISTINCT eventId) AS uniqueEvents FROM usageHistory")).toEqual({
      n: expected, uniqueEvents: expected,
    });
    const totals = JSON.parse(adapter.get("SELECT data FROM usageDaily").data);
    expect(totals).toMatchObject({
      requests: expected, promptTokens: expected * 1000, completionTokens: expected * 500, cachedTokens: expected * 100,
    });
    expect(totals.cost).toBeCloseTo(expected * 0.0039, 10);
    expect(adapter.get("SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'").value).toBe(String(expected));
    expect(await usage.getUsageQueueMetrics()).toMatchObject({ depth: 0, bytes: 0, failedEvents: 0 });
    expect(adapter.get("PRAGMA integrity_check").integrity_check).toBe("ok");
  }, 20_000);

  it("surfaces failed acceptance and leaves no accepted marker", async () => {
    const entry = request();
    const run = adapter.run.bind(adapter);
    const fault = vi.spyOn(adapter, "run").mockImplementation((sql, params) => {
      if (sql.startsWith("INSERT INTO usageOutbox")) throw Object.assign(new Error("simulated busy"), { code: "SQLITE_BUSY" });
      return run(sql, params);
    });
    await expect(usage.enqueueRequestUsage(entry)).rejects.toMatchObject({ code: "SQLITE_BUSY" });
    expect(entry._persistedUsageId).toBeUndefined();
    expect(adapter.get("SELECT COUNT(*) AS n FROM usageOutbox").n).toBe(0);
    fault.mockRestore();
    await db.updatePricing({ [provider]: { [model]: { input: 200, output: 200 } } });
    await usage.saveRequestUsage(entry);
    expect(entry.cost).toBeCloseTo(0.0039, 10);
    expect(await usage.getUsageHistory()).toHaveLength(1);
  });

  it("recovers after SIGKILL following durable acceptance and does not duplicate a commit before acknowledgement", async () => {
    expect(adapter.driver).not.toBe("sql.js");
    await crashAfterAccept();
    expect(adapter.get("SELECT COUNT(*) AS n FROM usageOutbox").n).toBe(1);
    adapter.close();
    delete global._dbAdapter;
    vi.resetModules();
    usage = await import("@/lib/db/repos/usageRepo.js");
    adapter = await (await import("@/lib/db/driver.js")).getAdapter();
    await usage.flushUsageQueue();
    expect(await usage.getUsageHistory()).toHaveLength(1);
    expect((await usage.getActiveRequests()).recentRequests).toHaveLength(1);
    const projected = await crashAfterAccept({ project: true });
    expect(await usage.getUsageHistory()).toHaveLength(2);
    expect((await usage.getActiveRequests()).recentRequests).toHaveLength(2);
    await usage.saveRequestUsage(projected);
    expect(await usage.getUsageHistory()).toHaveLength(2);
    expect(adapter.get("SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'").value).toBe("2");
  });

  it("retains incurred pending events over configuration import and keeps unknown costs distinct from free zeroes", async () => {
    await usage.enqueueRequestUsage(request({ eventId: "unknown", provider: "not-priced" }));
    await db.importDb({});
    await db.updatePricing({ free: { [model]: { input: 0, output: 0, cached: 0 } } });
    await usage.enqueueRequestUsage(request({ eventId: "free", provider: "free" }));
    await usage.flushUsageQueue();
    expect((await usage.getUsageHistory()).map(row => row.cost)).toEqual([null, 0]);
    expect((await usage.getUsageStats("all")).totalCost).toBeNull();
  });

  it("moves a late endpoint bucket atomically without repricing", async () => {
    const entry = request();
    await usage.saveRequestUsage(entry);
    entry.endpoint = "/v1/responses";
    await usage.saveRequestUsage(entry);
    const day = JSON.parse(adapter.get("SELECT data FROM usageDaily").data);
    expect(day.requests).toBe(1);
    expect(day.byEndpoint[`Unknown|${model}|${provider}`]).toBeUndefined();
    expect(day.byEndpoint[`/v1/responses|${model}|${provider}`].requests).toBe(1);
  });

  it("reclaims expired worker leases and reports bounded-outbox backpressure without dropping accepted events", async () => {
    const entry = request({ eventId: "leased" });
    await usage.enqueueRequestUsage(entry);
    adapter.run("UPDATE usageOutbox SET leaseOwner = ?, leaseUntil = ? WHERE eventId = ?", ["dead-worker", Date.now() - 1, entry.eventId]);
    await usage.flushUsageQueue();
    expect(await usage.getUsageHistory()).toHaveLength(1);
    adapter.run("UPDATE _meta SET value = '100000' WHERE key = 'usageOutboxDepth'");
    await expect(usage.enqueueRequestUsage(request({ eventId: "full" }))).rejects.toMatchObject({ code: "USAGE_OUTBOX_FULL" });
    expect(await usage.getUsageHistory()).toHaveLength(1);
    adapter.run("UPDATE _meta SET value = '0' WHERE key = 'usageOutboxDepth'");
    await usage.saveRequestUsage(request({ eventId: "full" }));
    expect(await usage.getUsageHistory()).toHaveLength(2);
  });

  it("enforces the event index on upgrades without deduplicating equal legacy rows", async () => {
    const { TABLES, buildCreateTableSql } = await import("@/lib/db/schema.js");
    const columns = Object.fromEntries(Object.entries(TABLES.usageHistory.columns).filter(([name]) => name !== "eventId"));
    adapter.exec("DROP TABLE usageHistory");
    adapter.exec(buildCreateTableSql("usageHistory", { ...TABLES.usageHistory, columns }));
    adapter.run("INSERT INTO usageHistory(timestamp, model) VALUES(?, ?)", [request().timestamp, "legacy"]);
    adapter.run("INSERT INTO usageHistory(timestamp, model) VALUES(?, ?)", [request().timestamp, "legacy"]);
    const migration = (await import("@/lib/db/migrations/002-durable-usage.js")).default;
    adapter.transaction(() => migration.up(adapter));
    expect(adapter.all("PRAGMA index_list(usageHistory)").find(row => row.name === "idx_uh_event").unique).toBe(1);
    await usage.saveRequestUsage(request());
    expect(() => adapter.run("INSERT INTO usageHistory(eventId, timestamp) VALUES(?, ?)", [request().eventId, request().timestamp])).toThrow();
    expect(adapter.get("SELECT COUNT(*) AS n FROM usageHistory WHERE model = 'legacy'").n).toBe(2);
  });
});
