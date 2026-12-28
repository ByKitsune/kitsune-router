import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";

const globals = ["_dbAdapter", "_pendingRequests", "_lastErrorProvider", "_statsEmitter", "_pendingTimers", "_recentRing", "_connectionMapCache", "_statsEmitTimers", "_requestFailureCounts"];
const key = "same-prefix-secret-alpha";
const other = "same-prefix-secret-beta";
const provider = "openai-compatible-recorded";
const now = "2026-11-03T17:00:00.000Z";
let directory, previous, driver, db, usage, outbox, routes, headers;

beforeAll(async () => {
  previous = new Map(globals.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const name of globals) delete globalThis[name];
  directory = await mkdtemp(join(tmpdir(), "kitsune-report-boundaries-"));
  vi.stubEnv("DATA_DIR", directory);
  vi.stubEnv("HOME", directory);
  vi.stubEnv("TZ", "America/New_York");
  vi.stubEnv("JWT_SECRET", "synthetic-usage-report-secret-stays-in-this-fixture");
  vi.stubEnv("KITSUNE_ROUTER_MIGRATION", "skip");
  vi.stubEnv("DISABLE_MITM_BYPASS", "1");
  vi.stubEnv("MODEL_CATALOG_SYNC", "off");
  for (const flag of ["RUN_REAL", "RUN_E2E", "RUN_LIVE_TESTS"]) vi.stubEnv(flag, "0");
  vi.resetModules();
  driver = await import("@/lib/db/driver.js");
  usage = await import("@/lib/db/repos/usageRepo.js");
  outbox = await import("@/lib/db/helpers/usageOutbox.js");
  routes = {
    stats: (await import("@/app/api/usage/stats/route.js")).GET,
    history: (await import("@/app/api/usage/history/route.js")).GET,
    keys: (await import("@/app/api/usage/keys/route.js")).GET,
    chart: (await import("@/app/api/usage/chart/route.js")).GET,
    stream: (await import("@/app/api/usage/stream/route.js")).GET,
    "request-details": (await import("@/app/api/usage/request-details/route.js")).GET,
    "request-details/models": (await import("@/app/api/usage/request-details/models/route.js")).GET,
  };
});

beforeEach(async () => {
  vi.stubEnv("OBSERVABILITY_ENABLED", "true");
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.setSystemTime(now);
  db = await driver.getAdapter();
  await usage.flushUsageQueue({ stop: true }); // Exercise projection explicitly, never race the background timer.
  db.run("INSERT INTO apiKeys(id,key,name,createdAt) VALUES('a',?,'Team','1'),('b',?,'Team','2'),('idle','unused-key','Team','3')", [key, other]);
  db.run("INSERT INTO providerNodes(id,name,data,createdAt,updatedAt) VALUES(?,'Shared Provider','{}','1','1')", [provider]);
  const { createDashboardAuthToken } = await import("@/lib/auth/dashboardSession.js");
  headers = { cookie: `auth_token=${await createDashboardAuthToken()}` };
});

afterEach(async () => {
  await driver?.closeDb();
  vi.clearAllTimers();
  vi.useRealTimers();
  Object.assign(globalThis._statsEmitTimers, { pending: null, update: null });
  await rm(join(directory, "db"), { recursive: true, force: true });
});

afterAll(async () => {
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  }
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(directory, { recursive: true, force: true });
});

function request(route, query, auth = headers) {
  return routes[route](new NextRequest(`http://localhost/api/usage/${route}?${query}`, { headers: auth }));
}
async function get(route, query = "") {
  const response = await request(route, query);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const data = await response.json();
  expect(JSON.stringify(data)).not.toMatch(/same-prefix-secret|private-canary/);
  return data;
}
const record = (eventId, tokens, extra) => usage.saveRequestUsage({ eventId, provider, model: "fixture", apiKey: key, connectionId: "account", tokens, ...extra });

it("selects the same full 25-hour civil day in history, scoped stats, key reports and charts", async () => {
  const cells = [
    ["earlier", "2026-11-01T03:59:59.999Z", key],
    ["first", "2026-11-01T04:00:00.000Z", key],
    ["second", "2026-11-02T04:59:59.999Z", key],
    ["other", "2026-11-01T06:45:00.000Z", other],
    ["later", "2026-11-02T05:00:00.000Z", key],
  ];
  for (const [model, timestamp, apiKey] of cells) {
    await record(model, { prompt_tokens: 7, completion_tokens: 2 }, { timestamp, apiKey, model, latency: { ttft: model === "later" ? 900 : 18 } });
  }
  const range = "startDate=2026-11-01&endDate=2026-11-01";
  const scoped = `${range}&keyId=a`;
  const stats = await get("stats", scoped);
  expect(stats).toMatchObject({ totalRequests: 2, totalTokens: 18, totalCost: null, latency: { samples: 2, ttftMaxMs: 18 } });
  expect(stats.recentRequests.map(row => row.model)).toEqual(["second", "first"]);
  expect(stats.last10Minutes.at(-1)).toMatchObject({ requests: 1, totalTokens: 9 });
  expect(Object.values(stats.byApiKey).every(row => row.keyId === "a")).toBe(true);
  expect(Object.values(stats.byAccount)[0]).toMatchObject({ provider: "Shared Provider", rawProvider: provider });
  const history = await get("history", range);
  expect(history.totalTokens).toBe(27);
  expect(Object.values(history.byAccount)[0]).toMatchObject({ provider: "Shared Provider", rawProvider: provider });
  expect((await get("history", scoped)).totalTokens).toBe(18);
  expect(await get("keys", range)).toMatchObject({ period: "custom", startDate: "2026-11-01", endDate: "2026-11-01", keys: [
    { keyId: "a", requests: 2, totalTokens: 18, lastUsed: cells[2][1] },
    { keyId: "b", requests: 1, totalTokens: 9 },
    { keyId: "idle", requests: 0, totalTokens: 0, cost: 0, lastUsed: null },
  ] });
  expect(await get("chart", range)).toMatchObject([{ requests: 3, tokens: 27, cost: null }]);
  expect(await get("chart", scoped)).toMatchObject([{ requests: 2, tokens: 18, cost: null }]);
  const [first, second] = await Promise.all([get("stats", scoped), get("stats", "startDate=2026-11-02&endDate=2026-11-02&keyId=a")]);
  expect([first.totalRequests, second.totalRequests]).toEqual([2, 1]);
});

it("rejects incomplete, conflicting, future and oversized report windows after authentication", async () => {
  const range = "startDate=2026-11-01&endDate=2026-11-03";
  for (const route of ["keys", "history", "stats", "chart"]) {
    expect((await request(route, "startDate=bad", {})).status).toBe(401);
    expect((await request(route, `${range}&keyId=missing`)).status).toBe(404);
    for (const query of ["startDate=2026-11-01", "endDate=2026-11-01", "startDate=2026-02-29&endDate=2026-03-01",
      "startDate=2026-11-02&endDate=2026-11-01", "startDate=2026-11-01&endDate=2026-11-04",
      "startDate=2026-09-01&endDate=2026-10-31", `${range}&period=today`, `${range}&view=summary`, `${range}&endDate=2026-11-02`]) {
      expect((await request(route, query)).status, `${route}?${query}`).toBe(400);
    }
  }
  expect((await get("chart", "startDate=2026-09-02&endDate=2026-10-31"))).toHaveLength(60);
});

it("does not report a bare aggregate or cost-only receipt as free zero-token usage", async () => {
  await record("total-only", { total_tokens: 72 });
  await record("explicit-zero", { prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0 });
  await record("charged", { cost: 0.125 }, { apiKey: other });
  const stats = await get("stats", "period=all");
  expect(stats.recentRequests).toMatchObject([
    { keyId: "b", totalTokens: null, reportedCost: 0.125, cost: null },
    { keyId: "a", totalTokens: 0, promptTokens: 0, completionTokens: 0, cost: 0 },
    { keyId: "a", totalTokens: 72, promptTokens: null, completionTokens: null, cost: null },
  ]);
  const expected = { requests: 2, totalTokens: 72, promptTokens: null, completionTokens: null, cost: null,
    costCoverage: { totalCost: { knownCost: 0, unknownRequests: 1 } } };
  expect(Object.values(stats.byApiKey).find(row => row.keyId === "a")).toMatchObject(expected);
  expect((await get("keys", "view=summary&keyId=a")).keys).toMatchObject([{ today: expected, "30d": expected, all: expected }]);
  expect((await get("chart", "period=24h&keyId=a")).at(-1)).toMatchObject({ requests: 2, tokens: 72, cost: null });
  expect((await get("stats", "period=today&keyId=a")).last10Minutes.at(-1)).toMatchObject({ requests: 2, totalTokens: 72, cost: null });
  expect((await get("keys", "period=all&keyId=b")).keys).toMatchObject([{ requests: 1, totalTokens: null, cost: null }]);
});

it("keeps a malformed primary unknown instead of aggregating booleans, partial numbers or stale aliases", async () => {
  const bad = [null, true, "9oops", -1, 2.5, "0x10", "2e2", "9007199254740992"];
  for (const [i, value] of bad.entries()) {
    await record(`bad-${i}`, { prompt_tokens: value, input_tokens: 1000, completion_tokens: " 2 ", output_tokens: 888,
      token_counts_partial: true, total_tokens: value });
  }
  const request = { requests: bad.length, promptTokens: null, completionTokens: 2 * bad.length, totalTokens: null };
  for (const period of ["today", "7d"]) {
    const data = await get("stats", `period=${period}`);
    expect(data).toMatchObject({ totalPromptTokens: null, totalCompletionTokens: 2 * bad.length, totalTokens: null });
    expect(data.last10Minutes.at(-1)).toMatchObject(request);
    for (const row of data.recentRequests) expect(row).toMatchObject({ promptTokens: null, completionTokens: 2, totalTokens: null });
    expect((await get("chart", `period=${period}&keyId=a`)).at(-1)).toMatchObject({ tokens: null, requests: bad.length });
    expect((await get("keys", `period=${period}&keyId=a`)).keys).toMatchObject([request]);
  }
});

it("retains measured zero latency and keeps invalid legacy costs out of priced subtotals", async () => {
  await record("zero", { prompt_tokens: 0, completion_tokens: 0 }, { latency: { ttft: 0, total: 0 } });
  for (const cost of [0.75, -2, "4bad"]) {
    db.run(`INSERT INTO usageHistory(timestamp,provider,model,apiKeyId,promptTokens,completionTokens,cost,meta)
      VALUES(?,?,?,'a',4,1,?,?)`, [now, provider, "imported", cost, JSON.stringify({ outputCost: cost })]);
  }
  const stats = await get("stats", "period=24h&keyId=a");
  expect(stats).toMatchObject({
    totalCost: null, totalTokens: 15, totalRequests: 4,
    costCoverage: { totalCost: { knownCost: 0.75, unknownRequests: 2 } },
    latency: { samples: 1, ttftMeanMs: 0, ttftMinMs: 0, ttftMaxMs: 0 },
  });
  expect(stats.recentRequests.at(-1)).toMatchObject({ ttftMs: 0, totalMs: 0 });
  expect(stats.recentRequests.slice(0, 2)).toMatchObject([{ cost: null, outputCost: null }, { cost: null, outputCost: null }]);
  expect(stats.last10Minutes.at(-1)).toMatchObject({ requests: 4, cost: null });
  expect((await get("keys", "period=24h&keyId=a")).keys[0]).toMatchObject({ cost: null, costCoverage: { totalCost: { knownCost: 0.75, unknownRequests: 2 } } });
  expect((await get("chart", "period=24h&keyId=a")).at(-1)).toMatchObject({ requests: 4, cost: null });
  expect(db.all("SELECT cost FROM usageHistory WHERE model = 'imported' ORDER BY id").map(row => row.cost)).toEqual([0.75, -2, "4bad"]);
});

it("projects only recorded numeric breakdowns and the source of a key, even without request logs", async () => {
  vi.stubEnv("OBSERVABILITY_ENABLED", "false");
  await record("native", { input_tokens: 30, output_tokens: 7, actualServiceTier: "default", requestedServiceTier: "priority",
    input_tokens_details: { cached_tokens: 5, text_tokens: 10, image_tokens: 20, private: "private-canary",
      cached_tokens_details: { image_tokens: 5, text_tokens: 0, note: "private-canary" },
      cache_write_tokens: 2, cache_write_tokens_details: { ttl_30m_tokens: 0, ttl_12h_tokens: 2 } },
    output_tokens_details: { reasoning_tokens: 3, audio_tokens: 0, private: "private-canary" }, apiKey: "private-canary" });
  await record("other", { prompt_tokens: 100, completion_tokens: 7,
    cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 10 } }, { apiKey: "unregistered-private-canary" });
  await record("local", { input_tokens: 7, output_tokens: 0 }, { apiKey: null });
  const { recentRequests } = await get("stats");
  expect(recentRequests.map(row => row.keyType)).toEqual(["local", "unregistered", "configured"]);
  expect(recentRequests[0].tokenDetails).not.toHaveProperty("cached_tokens");
  expect(recentRequests[1].tokenDetails).toMatchObject({ cache_creation_5m_tokens: 0, cache_creation_1h_tokens: 10 });
  expect(recentRequests[2].tokenDetails).toMatchObject({ cached_tokens: 5, cache_write_tokens: 2, cache_write_30m_tokens: 0, cache_write_12h_tokens: 2,
    requestedServiceTier: "priority", actualServiceTier: "default", reasoning_tokens: 3,
    input_tokens_details: { text_tokens: 10, image_tokens: 20, cached_tokens_details: { image_tokens: 5, text_tokens: 0 } },
    output_tokens_details: { audio_tokens: 0 } });
  expect((await get("request-details")).details).toEqual([]);
});

it("filters nested measurements and totals across all pages without promoting stale aliases or malformed dates", async () => {
  const write = (id, timestamp, tokens, connection = "account") => db.run(`INSERT INTO requestDetails(id,timestamp,provider,model,connectionId,status,data)
    VALUES(?,?,?,'fixture',?,'success',?)`, [id, timestamp, provider, connection, JSON.stringify({ id, timestamp, tokens,
      request: { messages: ["private-canary"] }, requestId: "req-1", provider, model: "fixture", connectionId: connection })]);
  write("missing", now, {});
  write("zero", now, { cached_tokens: 0, prompt_tokens_details: { cached_tokens: 999 } });
  write("null", now, { cached_tokens: null, prompt_cache_hit_tokens: 999 });
  write("read", now, { input_tokens_details: { cached_tokens: " 7 ", secret: "private-canary" }, output_tokens: 0 });
  write("write", now, { cache_creation: { ephemeral_1h_input_tokens: 2 }, output_tokens: 3 });
  write("offset", "2026-11-04T00:15:00+0100", { prompt_cache_hit_tokens: 5, output_tokens: "4" });
  db.run(`UPDATE requestDetails SET data=json_set(data, '$.latency.ttft', 0, '$.latency.total', 12) WHERE id='offset'`);
  db.run(`UPDATE requestDetails SET data=json_set(data, '$.latency.ttft', 8, '$.latency.total', 48) WHERE id='read'`);
  write("other", now, { cached_tokens: 800 }, "another-account");
  write("untrusted-clock", "2026-11-03T13:00:00", { cached_tokens: 700 });
  write("outside", "2026-11-03T23:30:00-04:00", { cached_tokens: 600 });
  const query = "requestId=req-1&connectionId=account&startDate=2026-11-03&endDate=2026-11-03&nonZero=true&totals=1&pageSize=2";
  const first = await get("request-details", query);
  const second = await get("request-details", `${query}&page=2`);
  expect(first.pagination).toMatchObject({ totalItems: 3, beforeTokens: 6, totalPages: 2 });
  expect(first.details).toMatchObject([{ id: "offset", timestamp: "2026-11-03T23:15:00.000Z", tokens: { cached_tokens: 5 } }, { id: "write", tokens: { cache_creation_1h_tokens: 2 } }]);
  expect(second.details).toMatchObject([{ id: "read", tokens: { cached_tokens: 7 }, request: { redacted: true } }]);
  expect(first.totals).toEqual(second.totals);
  expect(first.totals.latency).toEqual({ ttft: { samples: 2, knownMs: 8, meanMs: 4 }, total: { samples: 2, knownMs: 60, meanMs: 30 } });
  expect(first.totals).toMatchObject({ requests: 3, tokens: { cached: { knownTokens: 12, total: null, unknownRequests: 1 }, output: { knownTokens: 7, total: 7, unknownRequests: 0 } } });
  expect((await get("request-details", `${query}&page=9`))).toMatchObject({ details: [], totals: first.totals });
  for (const invalid of ["startDate=2026-02-29", "endDate=2026-04-31T00:00:00Z", "startDate=8", "nonZero=bad", "totals=full", "model=a&model=b", "keyId=a"]) {
    expect((await request("request-details", invalid)).status, invalid).toBe(400);
  }
  expect((await request("request-details/models", "provider=a&provider=b")).status).toBe(400);
});

it.each(["activity", "full"])("scopes %s stream updates and stops on key removal instead of switching to global data", async mode => {
  await record("own", { prompt_tokens: 5, completion_tokens: 7 });
  await record("sibling", { prompt_tokens: 111, completion_tokens: 222 }, { apiKey: other, model: "other-private-model" });
  usage.trackPendingRequest("other-private-model", provider, "account", true);
  const query = `mode=${mode}&keyId=a`;
  const stream = await request("stream", query);
  expect(stream.status).toBe(200);
  const reader = stream.body.getReader();
  const read = async () => new TextDecoder().decode((await reader.read()).value);
  try {
    const snapshot = JSON.parse((await read()).slice(6));
    expect(snapshot.activeRequests).toEqual([]);
    expect(snapshot.recentRequests.map(row => row.keyId)).toEqual(["a"]);
    expect(JSON.stringify(snapshot)).not.toContain("other-private-model");
    if (mode === "full") expect(snapshot.totalTokens).toBe(12);
    else expect(snapshot).not.toHaveProperty("totalTokens");
    await record("second", { prompt_tokens: 1, completion_tokens: 0 });
    await vi.advanceTimersByTimeAsync(300);
    expect(await read()).toContain("usage-updated");
    expect(JSON.parse((await read()).slice(6)).recentRequests.map(row => row.keyId)).toEqual(["a", "a"]);
    const { deleteApiKey } = await import("@/lib/db/repos/apiKeysRepo.js");
    await deleteApiKey("a");
    await vi.advanceTimersByTimeAsync(1200);
    expect(await read()).toContain("usage-updated");
    expect((await reader.read()).done).toBe(true);
    expect((await request("stream", query)).status).toBe(404);
    expect((await request("stream", query, {})).status).toBe(401);
    expect((await request("stream", query + "&keyId=b")).status).toBe(400);
  } finally {
    await reader.cancel();
    usage.trackPendingRequest("other-private-model", provider, "account", false);
  }
});

describe("durable report visibility", () => {
  const entry = eventId => ({ eventId, provider, model: "saved", timestamp: now, apiKey: key, tokens: { prompt_tokens: 8, completion_tokens: 2 } });
  it.each([
    ["daily", "BEFORE INSERT ON usageDaily"],
    ["lifetime", "BEFORE INSERT ON _meta WHEN NEW.key = 'totalRequestsLifetime'"],
    ["retirement", "BEFORE DELETE ON usageOutbox"],
  ])("rolls back an ignored %s write and retries the original receipt exactly once", async (_, trigger) => {
    await usage.enqueueRequestUsage(entry("recoverable"));
    db.exec(`CREATE TRIGGER refuse_write ${trigger} BEGIN SELECT RAISE(IGNORE); END`);
    expect(outbox.projectOutboxBatch(db)).toBe(0);
    expect(await usage.getUsageQueueMetrics()).toMatchObject({ depth: 1, failedEvents: 1 });
    expect((await get("stats", "period=today")).totalRequests).toBe(0);
    expect((await get("stats", "period=all")).totalRequests).toBe(0);
    db.exec("DROP TRIGGER refuse_write");
    await usage.saveRequestUsage(entry("recoverable"));
    await usage.saveRequestUsage(entry("recoverable"));
    expect(await usage.getUsageQueueMetrics()).toMatchObject({ depth: 0, failedEvents: 0 });
    expect((await get("stats", "period=all"))).toMatchObject({ totalRequests: 1, totalTokens: 10 });
    expect(db.get("SELECT value FROM _meta WHERE key='totalRequestsLifetime'").value).toBe("1");
  });

  it("retains a mismatched receipt for repair while committing its valid sibling", async () => {
    await usage.enqueueRequestUsage(entry("first"));
    await usage.enqueueRequestUsage(entry("other"));
    db.run("UPDATE usageOutbox SET payload=json_set(payload,'$.eventId','other') WHERE eventId='first'");
    // A slow first savepoint may consume a whole projection turn.
    for (let i = 0; i < 2; i++) outbox.projectOutboxBatch(db);
    expect(await usage.getUsageQueueMetrics()).toMatchObject({ depth: 1, failedEvents: 1 });
    expect(db.get("SELECT eventId FROM usageOutbox").eventId).toBe("first");
    expect((await get("stats", "period=all"))).toMatchObject({ totalRequests: 1, totalTokens: 10 });
    db.run("UPDATE usageOutbox SET payload=json_set(payload,'$.eventId','first') WHERE eventId='first'");
    await usage.saveRequestUsage(entry("first"));
    expect((await get("stats", "period=all"))).toMatchObject({ totalRequests: 2, totalTokens: 20 });
  });

  it("publishes a late endpoint only when the existing daily allocation moves with it", async () => {
    const initial = entry("enrich");
    await usage.saveRequestUsage(initial);
    await vi.advanceTimersByTimeAsync(300);
    const enriched = { ...initial, endpoint: "/v1/messages" };
    const listener = vi.fn();
    usage.statsEmitter.on("update", listener);
    try {
      db.exec("CREATE TRIGGER refuse_move BEFORE UPDATE ON usageDaily BEGIN SELECT RAISE(IGNORE); END");
      await expect(usage.saveRequestUsage(enriched)).rejects.toThrow(/ignored/);
      await vi.advanceTimersByTimeAsync(300);
      expect(listener).not.toHaveBeenCalled();
      expect((await get("stats", "period=today")).recentRequests[0].endpoint).toBeNull();
      db.exec("DROP TRIGGER refuse_move");
      await usage.saveRequestUsage(enriched);
      await vi.advanceTimersByTimeAsync(300);
      expect(listener).toHaveBeenCalledOnce();
      const current = await get("stats", "period=all");
      expect(current.recentRequests[0].endpoint).toBe("/v1/messages");
      expect(Object.values(current.byEndpoint)).toMatchObject([{ requests: 1, totalTokens: 10, endpoint: "/v1/messages" }]);
    } finally {
      usage.statsEmitter.off("update", listener);
    }
  });

  it("extends a rollup-only day without resetting its request count or inventing its missing split", async () => {
    const retained = { promptTokens: null, completionTokens: null, totalTokens: 80, cost: 0.75 };
    db.run("INSERT INTO usageDaily(dateKey,data) VALUES('2026-11-03',?)", [JSON.stringify({
      ...retained, byProvider: { [provider]: { ...retained, requests: 4 } },
    })]);
    await record("aggregate", { total_tokens: 20 });
    await record("later", { prompt_tokens: 3, completion_tokens: 2 }, { timestamp: "2026-11-03T19:00:00Z" });
    const current = await get("stats", "period=7d");
    expect(current).toMatchObject({ totalRequests: 5, totalPromptTokens: null, totalCompletionTokens: null, totalTokens: 100,
      totalCost: null, costCoverage: { totalCost: { knownCost: 0.75, unknownRequests: 1 } } });
    expect(current.byProvider[provider]).toMatchObject({ requests: 5, totalTokens: 100, promptTokens: null, completionTokens: null });
    expect((await get("chart", "period=7d")).at(-1)).toMatchObject({ requests: 5, tokens: 100 });
    const table = await get("keys", "period=7d&keyId=a");
    expect(table.keys[0]).toMatchObject({ requests: 1, totalTokens: 20 });
    vi.setSystemTime("2026-11-03T19:00:00Z");
    expect((await get("stats", "period=7d"))).toMatchObject({ totalRequests: 6, totalTokens: 105, totalPromptTokens: null });
  });

  it("does not overwrite an unreadable retained day with just the newly accepted request", async () => {
    await record("base", { prompt_tokens: 13, completion_tokens: 1 });
    const retained = db.get("SELECT data FROM usageDaily").data;
    db.run("UPDATE usageDaily SET data = 'not-valid-json'");
    await usage.enqueueRequestUsage(entry("later"));
    expect(outbox.projectOutboxBatch(db)).toBe(0);
    expect((await request("stats", "period=all")).status).toBe(500);
    expect((await get("stats", "period=today")).totalTokens).toBe(14);
    expect(db.get("SELECT data FROM usageDaily").data).toBe("not-valid-json");
    db.run("UPDATE usageDaily SET data=?", [retained]);
    await usage.saveRequestUsage(entry("later"));
    expect((await get("stats", "period=all"))).toMatchObject({ totalRequests: 2, totalTokens: 24 });
  });
});
