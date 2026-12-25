import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { buildCreateTableSql, TABLES } from "@/lib/db/schema.js";
import { getChartData, getKeyUsage, getKeyUsageSummary, getUsageStats } from "@/lib/db/repos/usageRepo.js";

vi.mock("@/lib/db/driver.js", () => ({ getAdapter: async () => adapter }));

const benchmark = process.env.KITSUNE_BENCH_USAGE_KEYS;
const n = benchmark === "1" ? 100000 : 8192;
const db = new Database(":memory:");
const historyReads = [];
function read(method, sql, params = []) {
  if (/(?:FROM|JOIN) usageHistory/i.test(sql)) historyReads.push({ sql, params });
  return db.query(sql)[method](...params);
}
const adapter = {
  get: (sql, params) => read("get", sql, params),
  all: (sql, params) => read("all", sql, params),
  readTransaction: fn => db.transaction(fn)(),
};

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime("2026-12-20T12:00:00.000Z");
  for (const [name, definition] of Object.entries(TABLES)) {
    db.exec(buildCreateTableSql(name, definition));
    for (const index of definition.indexes || []) db.exec(index);
  }
  db.exec(`WITH RECURSIVE ids(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM ids WHERE i < 127)
    INSERT INTO apiKeys(id,key,name,isActive,createdAt)
      SELECT 'id-' || i, printf('fixture-%042d',i), 'Team', 1, '1' FROM ids`);
  db.run(`WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM ids WHERE i < ?)
    INSERT INTO usageHistory(timestamp,apiKeyId,apiKey,provider,model,connectionId,endpoint,promptTokens,completionTokens,cost,ttftMs,tokens)
      SELECT strftime('%Y-%m-%dT%H:%M:%fZ', '2026-12-20 12:00:00', '-' || i || ' seconds'),
        'id-' || (i % 128), 'fixture-***', 'p', 'm', 'c', '/chat', 12, 3, 0.25, i % 200,
        '{"prompt_tokens":12,"completion_tokens":3}' FROM ids`, [n]);
});
afterAll(() => {
  vi.useRealTimers();
  db.close();
});

it("seeks within one key for summaries, recent requests, minute buckets, latency and breakdowns", async () => {
  historyReads.length = 0;
  const [key] = await getKeyUsage("24h", "id-0");
  const stats = await getUsageStats("24h", "id-0");
  expect(key.requests).toBe(Math.floor(Math.min(n, 86400) / 128));
  expect(stats.totalRequests).toBe(key.requests);
  expect(stats.latency.samples).toBe(key.requests);
  for (const dimension of [stats.byModel, stats.byAccount, stats.byEndpoint, stats.byApiKey]) {
    expect(Object.values(dimension)[0].lastUsed).toBe("2026-12-20T11:57:52.000Z");
  }
  expect(stats.recentRequests[0].id).toBe(n - n % 128);
  const plans = historyReads.map(({ sql, params }) => db.query("EXPLAIN QUERY PLAN " + sql)
    .all(...params).map(row => row.detail).join("\n"));
  expect(plans).toHaveLength(5);
  const tail = plans[historyReads.findIndex(({ sql }) => sql.includes("ORDER BY id DESC"))];
  expect(tail).toContain("USING COVERING INDEX idx_uh_keyid_ts");
  expect(tail).toContain("USING INTEGER PRIMARY KEY");
  for (const plan of plans) expect(plan).toMatch(/SEARCH usageHistory USING (?:COVERING )?INDEX idx_uh_keyid_ts \(apiKeyId=\?/);
});

it("computes the three Endpoint windows in one indexed query for the whole pool or a single key", async () => {
  for (const id of [null, "id-0"]) {
    historyReads.length = 0;
    const summaries = await getKeyUsageSummary(id);
    expect(summaries).toHaveLength(id ? 1 : 128);
    const row = summaries.find(row => row.keyId === "id-0");
    expect(row.all.requests).toBe(Math.floor(n / 128));
    expect(row.today.requests).toBe(Math.floor(Math.min(n, 43200) / 128));
    expect(row["30d"].cost).toBe(row.all.requests * 0.25);
    expect(historyReads).toHaveLength(1);
    const [{ sql, params }] = historyReads;
    const plan = db.query("EXPLAIN QUERY PLAN " + sql).all(...params).map(result => result.detail);
    expect(plan.some(detail => /SEARCH usageHistory USING INDEX idx_uh_keyid_ts .*apiKeyId=/.test(detail))).toBe(true);
  }
});

it("seeks each chart bucket in the selected key's time range", async () => {
  historyReads.length = 0;
  const chart = await getChartData("60d", "id-0");
  expect(chart.reduce((sum, bucket) => sum + bucket.tokens, 0)).toBe(Math.floor(n / 128) * 15);
  expect(historyReads).toHaveLength(1);
  const [{ sql, params }] = historyReads;
  const plan = db.query("EXPLAIN QUERY PLAN " + sql).all(...params).map(row => row.detail).join("\n");
  expect(plan).toMatch(/SEARCH usageHistory USING INDEX idx_uh_keyid_ts \(apiKeyId=\? AND timestamp>\? AND timestamp<\?\)/);
});

it.runIf(benchmark === "1" || benchmark === "sample")("measures repeated single-key reports on the same retained history", async () => {
  for (const [name, report] of Object.entries({ summary: getKeyUsage, stats: getUsageStats, chart: getChartData })) {
    const durations = [];
    for (let i = 0; i < 21; i++) {
      const start = performance.now();
      await report("24h", "id-" + i);
      if (i > 0) durations.push(performance.now() - start);
    }
    durations.sort((a, b) => a - b);
    console.log(`usage keys n=${n} ${name} median=${durations[9].toFixed(2)}ms p95=${durations[18].toFixed(2)}ms`);
  }
});
