import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as chart } from "@/app/api/usage/chart/route.js";
import { GET as history } from "@/app/api/usage/history/route.js";
import { GET as keys } from "@/app/api/usage/keys/route.js";
import { GET as stats } from "@/app/api/usage/stats/route.js";
import { buildCreateTableSql, TABLES } from "@/lib/db/schema.js";
import keyMigration from "@/lib/db/migrations/005-usage-key-identity.js";

vi.mock("@/dashboardGuard", () => ({
  hasValidCliToken: async request => request.headers.get("x-kitsune-router-cli-token") === "fixture-cli",
  isAuthenticated: async request => request.headers.get("cookie") === "fixture-cookie",
}));
vi.mock("@/lib/db/driver.js", () => ({ getAdapter: async () => adapter }));
const db = new Database(":memory:");
const adapter = {
  exec: sql => db.exec(sql),
  run: (sql, params = []) => db.query(sql).run(...params),
  get: (sql, params = []) => db.query(sql).get(...params),
  all: (sql, params = []) => db.query(sql).all(...params),
  readTransaction: fn => db.transaction(fn)(),
};
const now = "2026-12-20T12:03:00.000Z";
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  for (const [name, definition] of Object.entries(TABLES)) db.exec(buildCreateTableSql(name, definition));
  db.exec(`INSERT INTO apiKeys(id,key,name,isActive,createdAt) VALUES
    ('a','synthetic-secret-alpha','Team',1,'1'),
    ('b','synthetic-secret-beta','Team',0,'2'),
    ('c','synthetic-secret-gamma','Idle',1,'3')`);
  const write = db.prepare(`INSERT INTO usageHistory(timestamp,apiKey,provider,model,connectionId,endpoint,promptTokens,completionTokens,cost,ttftMs)
    VALUES(?,?,'provider',?,'fixture-id','/chat',12,3,?,?)`);
  write.run(now, "synthetic-secret-alpha", "first", 0.5, 10);
  write.run(now, "synthetic-secret-alpha", "second", 0.25, 20);
  write.run("2026-01-01T00:00:00.000Z", "synthetic-secret-alpha", "older", 1, 40);
  write.run(now, "synthetic-secret-beta", "other", null, 500);
  write.run(now, "synthetic-secret-retired", "retired", 1, 1000);
  write.run(now, null, "local", 0, 2000);
  write.run("2027-01-01T00:00:00.000Z", "synthetic-secret-beta", "future", 2, 1000);
  db.transaction(() => keyMigration.up(adapter))();
});
afterAll(() => {
  vi.useRealTimers();
  db.close();
});
const request = (query, headers = { "x-kitsune-router-cli-token": "fixture-cli" }) =>
  new Request("http://localhost/api/usage/?" + query, {headers});

it("reports distinct configured keys including disabled and unused ones, preserving unknown charges", async () => {
  const response = await keys(request("", { cookie: "fixture-cookie" }));
  expect(response.headers.get("cache-control")).toContain("no-store");
  const data = await response.json();
  expect(data.period).toBe("7d");
  expect(data.keys).toEqual([
    { keyId: "a", keyName: "Team", requests: 2, promptTokens: 24, completionTokens: 6, totalTokens: 30, cost: 0.75,
      costCoverage: { totalCost: { knownCost: 0.75, unknownRequests: 0 } }, lastUsed: now },
    expect.objectContaining({ keyId: "b", requests: 1, cost: null }),
    expect.objectContaining({ keyId: "c", requests: 0, cost: 0, lastUsed: null }),
  ]);
  expect(JSON.stringify(data)).not.toContain("synthetic");
});

it.each(["today", "24h", "7d", "30d", "60d", "all"])("scopes all breakdowns, recent rows, cost and latency for %s", async period => {
  const req = request("keyId=a&period=" + period);
  const summary = await (await keys(req)).json();
  const data = await (await stats(req)).json();
  expect(summary.keys).toHaveLength(1);
  expect(data.totalRequests).toBe(period === "all" ? 3 : 2);
  expect(data.totalCost).toBe(summary.keys[0].cost);
  expect(data.last10Minutes.reduce((n, row) => n + row.requests, 0)).toBe(2);
  expect(data.recentRequests).toHaveLength(3);
  expect(data.latency.ttftMaxMs).toBe(period === "all" ? 40 : 20);
  expect(data.pending).toEqual({ byAccount: {}, byModel: {} });
  expect(data.activeRequests).toEqual([]);
  expect(data.errorProvider).toBe("");
  expect(JSON.stringify(data)).not.toMatch(/synthetic-secret|other|local|retired/);
});

it("summarizes each key across three local calendar windows without joining by name, mask or secret", async () => {
  const response = await keys(request("view=summary"));
  expect(response.headers.get("cache-control")).toContain("no-store");
  const summary = await response.json();
  expect(JSON.stringify(summary)).not.toContain("synthetic");
  expect(summary.keys.map(row => row.keyId)).toEqual(["a", "b", "c"]);
  for (const period of ["today", "30d", "all"]) {
    const single = await (await keys(request("period=" + period))).json();
    for (const { keyId, keyName, lastUsed, ...measures } of single.keys) {
      const row = summary.keys.find(key => key.keyId === keyId);
      expect(row[period]).toEqual(measures);
    }
  }
  expect(summary.keys[1]).toMatchObject({ lastUsed: now, today: { cost: null, requests: 1 } });
  expect(summary.keys[2]).toMatchObject({ lastUsed: null, all: { requests: 0, cost: 0 } });
  const selected = await (await keys(request("view=summary&keyId=a"))).json();
  expect(selected.keys).toEqual([summary.keys[0]]);
  expect((await keys(request("view=summary&keyId=missing"))).status).toBe(404);
  expect((await keys(request("view=summary", {}))).status).toBe(401);
  for (const query of ["view=summary&period=today", "view=summary&view=summary", "view=other", "period=all&period=30d"]) {
    expect((await keys(request(query))).status).toBe(400);
  }
  expect((await stats(request("view=summary"))).status).toBe(400);
});

it("includes local midnight in the new day and excludes future and unzoned observations", async () => {
  vi.stubEnv("TZ", "Asia/Jakarta");
  db.exec("SAVEPOINT calendar");
  try {
    for (const timestamp of ["2026-11-20T16:59:59.999Z", "2026-11-20T17:00:00.000Z", "2026-12-19T16:59:59.999Z",
      "2026-12-19T17:00:00.000Z", now, "2026-12-20T12:03:00.001Z", "2026-12-20T11:00:00"]) {
      db.run("INSERT INTO usageHistory(timestamp,apiKeyId,promptTokens,completionTokens,cost) VALUES(?,'c',3,2,0)", [timestamp]);
    }
    const { keys: [row] } = await (await keys(request("keyId=c&view=summary"))).json();
    expect(row).toMatchObject({
      keyId: "c", lastUsed: now,
      today: { requests: 2, promptTokens: 6, completionTokens: 4, cost: 0 },
      "30d": { requests: 4, promptTokens: 12, completionTokens: 8, cost: 0 },
      all: { requests: 5, promptTokens: 15, completionTokens: 10, cost: 0 },
    });
  } finally {
    db.exec("ROLLBACK TO calendar; RELEASE calendar");
    vi.unstubAllEnvs();
  }
});

it("isolates concurrent filters and unfiltered stats", async () => {
  const values = await Promise.all(["&keyId=a", "&keyId=b", "&keyId=c", ""].map(async query =>
    (await (await stats(request("period=24h" + query))).json()).totalRequests));
  expect(values).toEqual([2, 1, 0, 5]);
});

it.each(["today", "24h", "7d", "30d", "60d"])("honors the same key and period for chart and history (%s)", async period => {
  const read = async (handle, id) => {
    const response = await handle(request(`keyId=${id}&period=${period}`, { cookie: "fixture-cookie" }));
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.status).toBe(200);
    return response.json();
  };
  const [a, b, idle, snapshot] = await Promise.all([read(chart, "a"), read(chart, "b"), read(chart, "c"), read(history, "b")]);
  expect(a.filter(bucket => bucket.requests)).toEqual([expect.objectContaining({ tokens: 30, requests: 2, cost: 0.75 })]);
  expect(b.filter(bucket => bucket.requests)).toEqual([expect.objectContaining({ tokens: 15, requests: 1, cost: null })]);
  expect(idle.every(bucket => bucket.requests === 0 && bucket.tokens === 0 && bucket.cost === 0)).toBe(true);
  expect(snapshot).toMatchObject({ totalTokens: 15, totalCost: null, totalRequests: 1 });
  expect(snapshot.recentRequests).toMatchObject([{ model: "other", keyId: "b", keyName: "Team" }]);
  expect(JSON.stringify(snapshot)).not.toMatch(/future|synthetic-secret|retired|local|first|second/);
});

it("keeps the legacy history default and rejects unbounded charts", async () => {
  const data = await (await history(request("keyId=a"))).json();
  expect(data).toMatchObject({ totalRequests: 3, totalTokens: 45, totalCost: 1.75 });
  expect((await chart(request("period=all"))).status).toBe(400);
});

describe.each([["keys", keys], ["stats", stats], ["chart", chart], ["history", history]])("%s validation", (_, handle) => {
  it("authenticates before inspecting key IDs", async () => {
    expect((await handle(request("keyId=missing", {}))).status).toBe(401);
  });
  it.each(["keyId=", "keyId=%20", "keyId=a&keyId=b", "keyid=b", "keyId=a&apiKeyId=b", "period=", "period=invalid", "period=today&period=all", "keyId=missing"])("rejects %s", async query => {
    const response = await handle(request(query));
    expect(response.status).toBe(query === "keyId=missing" ? 404 : 400);
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
});

it.each(["24h", "7d"])("masks unnamed short keys in %s reports, including fallback labels", async period => {
  db.exec("SAVEPOINT short_keys");
  try {
    const byApiKey = {};
    const examples = [["Q", "***"], ["k7", "k***"], ["secret42", "s***"]];
    for (const [apiKey] of examples) {
      const rawModel = `fixture-${apiKey.length}`;
      db.run("INSERT INTO usageHistory(timestamp,apiKey,provider,model) VALUES(?,?,'fixture',?)", [now, apiKey, rawModel]);
      byApiKey[`${apiKey}|${rawModel}|fixture`] = { apiKey, rawModel, provider: "fixture", requests: 1 };
    }
    db.run("INSERT INTO usageDaily(dateKey,data) VALUES(?,?)", [now.slice(0, 10), JSON.stringify({ byApiKey })]);
    keyMigration.up(adapter);
    const data = await (await stats(request("period=" + period))).json();
    for (const [apiKey, mask] of examples) {
      const row = Object.values(data.byApiKey).find(item => item.rawModel === `fixture-${apiKey.length}`);
      expect(row).toMatchObject({ apiKeyMasked: mask, apiKeyKey: mask, keyName: mask });
    }
    expect(JSON.stringify(data)).not.toContain("secret42");
  } finally {
    db.exec("ROLLBACK TO short_keys; RELEASE short_keys");
  }
});
