// bun --no-env-file --tsconfig-override jsconfig.json scripts/benchmark-sqlite-usage.mjs accounting 100000 2048 [account-count]
// bun --no-env-file --tsconfig-override jsconfig.json scripts/benchmark-sqlite-usage.mjs chat 2048 1024
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { Agent, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Database } from "bun:sqlite";

const [mode = "accounting", countArg = "1024", concurrencyArg = "128", accountsArg = "1"] = process.argv.slice(2);
const count = Number(countArg);
const concurrency = Number(concurrencyArg);
const accounts = Number(accountsArg);
assert(["accounting", "chat"].includes(mode), "Expected accounting or chat");
assert(Number.isSafeInteger(count) && count > 0 && count <= 100000);
assert(Number.isSafeInteger(concurrency) && concurrency > 0 && concurrency <= Math.min(count, mode === "chat" ? 4096 : 100000));
assert(Number.isSafeInteger(accounts) && accounts > 0 && accounts <= count && (mode === "accounting" || accounts === 1));

// Import the real application only after selecting a new, private DATA_DIR.
const root = await mkdtemp(join(tmpdir(), "kitsune-native-usage-load-"));
Object.assign(process.env, {
  DATA_DIR: root, TZ: "UTC", NODE_ENV: "production", KITSUNE_ROUTER_MIGRATION: "skip",
  MODEL_CATALOG_SYNC: "off", DISABLE_BACKGROUND_TOKEN_REFRESH: "1",
  KITSUNE_ROUTER_DISABLE_MITM: "1", LOG_LEVEL: "ERROR", ENABLE_REQUEST_LOGS: "false",
  OBSERVABILITY_ENABLED: "false", NEXT_TELEMETRY_DISABLED: "1",
  V1_RATE_LIMIT_RPM: String(count), V1_RATE_LIMIT_BURST: String(count),
});
for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "GLOBAL_AGENT_HTTP_PROXY"]) delete process.env[name];

const { getAdapter, closeDb } = await import("../src/lib/db/driver.js");
const { enqueueRequestUsage, flushUsageQueue } = await import("../src/lib/db/repos/usageRepo.js");

const report = {
  mode, count, concurrency, accounts, bun: process.versions.bun,
  admissionEventsEnv: process.env.USAGE_ADMISSION_MAX_EVENTS ?? null,
  admissionBytesEnv: process.env.USAGE_ADMISSION_MAX_BYTES ?? null,
  busyRefusals: 0, fullRefusals: 0, firstAttemptRefusals: 0, peakOutboxSample: 0,
};
const latencies = [];
const cleanup = [];
const entry = (i) => ({
  eventId: "load-" + i, timestamp: "2026-01-01T12:00:00Z", provider: "openai", model: "gpt-5",
  connectionId: "load-fixture-" + (i % accounts), endpoint: "/v1/chat/completions", tokens: { prompt_tokens: 7, completion_tokens: 3 },
});

async function attemptAdmission(ids, started) {
  const pending = [];
  let full = false;
  await Promise.all(ids.map(async (i) => {
    try {
      const result = await enqueueRequestUsage(entry(i));
      assert(result.accepted && !result.duplicate);
      latencies.push(performance.now() - started);
    } catch (error) {
      if (performance.now() - started > 600000) throw error;
      if (error.code === "USAGE_ACCEPT_BUSY") {
        assert.equal(error.eventId, "load-" + i);
        report.busyRefusals++;
      } else if (error.code === "USAGE_OUTBOX_FULL") {
        report.fullRefusals++;
        full = true;
      } else throw error;
      pending.push(i);
    }
  }));
  if (full) {
    // Exercise the documented full-queue signal and drain through the public API before retrying.
    const drain = await flushUsageQueue({ deadline: Date.now() + 300000 });
    assert.equal(drain.drained, true, `Drain deadline reached with ${drain.depth} durable events pending`);
  }
  return pending;
}

async function acceptWave(ids, started) {
  // Submit once at the requested concurrency. Keep original IDs and bound subsequent retries.
  const pending = await attemptAdmission(ids, started);
  report.firstAttemptRefusals += pending.length;
  const retryWidth = Math.min(ids.length, 2048);
  for (let i = 0; i < pending.length; i += retryWidth) {
    let remaining = pending.slice(i, i + retryWidth);
    while (remaining.length) {
      await delay(1);
      remaining = await attemptAdmission(remaining, started);
    }
  }
}

async function chatClient() {
  const { POST } = await import("../src/app/api/v1/chat/completions/route.js");
  const { createProviderNode } = await import("../src/lib/db/repos/nodesRepo.js");
  const { createProviderConnection } = await import("../src/lib/db/repos/connectionsRepo.js");
  const { createApiKey } = await import("../src/lib/db/repos/apiKeysRepo.js");
  const seen = new Set();
  const upstream = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const body = await req.json();
      assert.equal(req.headers.get("authorization"), "Bearer local-load-only");
      const id = Number(body.messages.at(-1).content);
      assert(Number.isInteger(id) && id >= 0 && id < count && !seen.has(id));
      seen.add(id);
      // Fixed local service time makes overlap observable.
      await delay(10);
      return Response.json({
        id: "fixture-" + id, model: body.model, object: "chat.completion",
        choices: [{ index: 0, message: { role: "assistant", content: String(id) }, finish_reason: "stop" }],
        usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
      });
    },
  });
  cleanup.push(() => upstream.stop(true));
  const node = await createProviderNode({ id: "openai-compatible-chat-local-load", name: "Load fixture",
    prefix: "fixture", apiType: "chat", type: "openai-compatible", baseUrl: upstream.url.origin + "/v1" });
  await createProviderConnection({ provider: node.id, name: "Fixture", authType: "apikey", apiKey: "local-load-only",
    isActive: true, testStatus: "active", providerSpecificData: { prefix: node.prefix, apiType: "chat", baseUrl: node.baseUrl, nodeName: node.name } });
  const key = await createApiKey("load-fixture", "0123456789ab");
  let active = 0;
  report.peakChatHandlers = 0;
  const gateway = Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 90,
    async fetch(req) {
      active++;
      report.peakChatHandlers = Math.max(report.peakChatHandlers, active);
      try { return await POST(req); }
      finally { active--; }
    },
  });
  cleanup.push(() => gateway.stop(true));
  // A separate HTTP connection pool avoids sharing the provider fetch pool with the load client.
  const agent = new Agent({ keepAlive: true, maxSockets: concurrency });
  cleanup.push(() => agent.destroy());
  return async (i) => {
    const started = performance.now();
    const response = await new Promise((resolve, reject) => {
      const req = request(new URL("/v1/chat/completions", gateway.url), {
        agent, method: "POST", signal: AbortSignal.timeout(90_000),
        headers: { authorization: "Bearer " + key.key, "content-type": "application/json" },
      }, async (res) => {
        try {
          const chunks = [];
          for await (const chunk of res) chunks.push(chunk);
          const text = Buffer.concat(chunks).toString();
          assert.equal(res.statusCode, 200, text.slice(0, 240));
          resolve(JSON.parse(text));
        } catch (error) { reject(error); }
      });
      req.on("error", reject);
      req.end(JSON.stringify({ model: "fixture/local", messages: [{ role: "user", content: String(i) }], stream: false }));
    });
    assert.equal(response.choices[0].message.content, String(i));
    latencies.push(performance.now() - started);
    report.uniqueUpstreamCalls = seen.size;
  };
}

function verifyReopened() {
  const raw = new Database(join(root, "db", "data.sqlite"), { readonly: true });
  try {
    const sql = (query) => raw.query(query).get();
    const rows = sql("SELECT count(*) AS n, count(DISTINCT eventId) AS ids, sum(promptTokens) AS input, sum(completionTokens) AS output FROM usageHistory");
    assert.deepEqual(rows, { n: count, ids: count, input: count * 7, output: count * 3 });
    if (mode === "accounting") {
      const known = new Set(raw.query("SELECT eventId FROM usageHistory").all().map((r) => r.eventId));
      for (let i = 0; i < count; i++) assert(known.has("load-" + i), "Missing event " + i);
      const buckets = Object.values(JSON.parse(sql("SELECT data FROM usageDaily").data).byAccount);
      assert.equal(buckets.length, accounts);
      for (const bucket of buckets) {
        const account = Number(bucket.connectionId.slice("load-fixture-".length));
        const requests = Math.ceil((count - account) / accounts);
        assert.equal(bucket.requests, requests);
        assert.equal(bucket.promptTokens, requests * 7);
        assert.equal(bucket.completionTokens, requests * 3);
      }
    }
    const daily = sql("SELECT sum(json_extract(data, '$.requests')) AS n, sum(json_extract(data, '$.promptTokens')) AS input, sum(json_extract(data, '$.completionTokens')) AS output FROM usageDaily");
    assert.deepEqual(daily, { n: count, input: count * 7, output: count * 3 });
    assert.equal(Number(sql("SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'").value), count);
    assert.equal(sql("SELECT count(*) AS n FROM usageOutbox").n, 0);
    assert.equal(sql("PRAGMA quick_check").quick_check, "ok");
    return rows;
  } finally { raw.close(); }
}

try {
  const db = await getAdapter();
  assert.equal(db.driver, "bun:sqlite");
  report.driver = db.driver;
  report.journal = db.get("PRAGMA journal_mode").journal_mode;
  report.synchronous = db.get("PRAGMA synchronous").synchronous;
  report.sqlite = db.get("SELECT sqlite_version() AS version").version;
  const send = mode === "chat" ? await chatClient() : null;
  const start = performance.now();
  for (let first = 0; first < count; first += concurrency) {
    const ids = Array.from({ length: Math.min(concurrency, count - first) }, (_, j) => first + j);
    if (send) await Promise.all(ids.map(send));
    else await acceptWave(ids, performance.now());
    report.peakOutboxSample = Math.max(report.peakOutboxSample, Number(db.get("SELECT value FROM _meta WHERE key='usageOutboxDepth'").value));
    await delay(0);
  }
  const acceptedAt = performance.now();
  const queue = await flushUsageQueue({ deadline: Date.now() + 300000, stop: true });
  assert.equal(queue.drained, true);
  assert.equal(queue.retries, 0);
  assert.equal(queue.errors, report.fullRefusals);
  const projectedAt = performance.now();
  for (const field of ["commitBatches", "groupedReceipts", "commitBatchMax", "commitFailures", "projectionBatches", "projectionBatchMax"]) {
    if (Number.isFinite(queue[field])) report[field] = queue[field];
  }
  if (send) assert.equal(report.uniqueUpstreamCalls, count);
  else assert((await enqueueRequestUsage(entry(0))).duplicate);
  latencies.sort((a, b) => a - b);
  const percentile = (p) => Math.round(latencies[Math.ceil(p * latencies.length) - 1] * 10) / 10;
  Object.assign(report, { p50Ms: percentile(0.5), p95Ms: percentile(0.95), p99Ms: percentile(0.99),
    acceptedPerSecond: Math.round(count * 1000 / (acceptedAt - start)),
    projectedPerSecond: Math.round(count * 1000 / (projectedAt - start)),
    drainMs: Math.round(projectedAt - acceptedAt), elapsedMs: Math.round(projectedAt - start) });
  await closeDb();
  report.reopenedHistory = verifyReopened();
  report.peakRssMiB = Math.round(process.resourceUsage().maxRSS / 1024);
  console.log("CAPACITY " + JSON.stringify(report));
} finally {
  for (const release of cleanup.reverse()) await release();
  await closeDb();
  await rm(root, { force: true, recursive: true });
}
