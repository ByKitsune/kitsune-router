import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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
    { keyId: "a", keyName: "Team", requests: 2, promptTokens: 24, completionTokens: 6, cost: 0.75, lastUsed: now },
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

it("isolates concurrent filters and unfiltered stats", async () => {
  const values = await Promise.all(["&keyId=a", "&keyId=b", "&keyId=c", ""].map(async query =>
    (await (await stats(request("period=24h" + query))).json()).totalRequests));
  expect(values).toEqual([2, 1, 0, 5]);
});

describe.each([["keys",keys],["stats",stats]])("%s validation", (_, handle) => {
  it("authenticates before inspecting key IDs", async () => {
    expect((await handle(request("keyId=missing", {}))).status).toBe(401);
  });
  it.each(["keyId=", "keyId=%20", "keyId=a&keyId=b", "period=invalid", "keyId=missing"])("rejects %s", async query => {
    expect((await handle(request(query))).status).toBe(query === "keyId=missing" ? 404 : 400);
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
