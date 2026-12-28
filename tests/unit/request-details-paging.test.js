import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Database } from "bun:sqlite";
import { GET as history } from "@/app/api/usage/request-details/route.js";
import { GET as accounts } from "@/app/api/usage/request-details/accounts/route.js";
import { flushRequestDetails, getRequestDetailQueueMetrics, saveRequestDetail } from "@/lib/db/repos/requestDetailsRepo.js";

const fixture = vi.hoisted(() => ({ adapter: null, loadSettings: null }));
vi.mock("@/lib/db/driver.js", () => ({ getAdapter: async () => fixture.adapter }));
vi.mock("@/lib/db/repos/settingsRepo.js", () => ({ getSettings: async () => {
  if (fixture.loadSettings) await fixture.loadSettings();
  return { enableObservability: true, observabilityMaxRecords: 2000, observabilityFlushIntervalMs: 60_000 };
} }));
vi.mock("@/lib/usageDb", async () => ({ getRequestDetails: (await import("@/lib/db/repos/requestDetailsRepo.js")).getRequestDetails }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyFetch: vi.fn(() => { throw new Error("Unexpected network request"); }) }));

const now = "2026-11-02T00:00:00.000Z";
let db, insert;
beforeEach(() => {
  vi.stubEnv("OBSERVABILITY_ENABLED", "true");
  db = new Database(":memory:");
  db.exec(`CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE requestDetails(id TEXT PRIMARY KEY, timestamp TEXT NOT NULL, provider TEXT, model TEXT, connectionId TEXT, status TEXT, data TEXT NOT NULL);
    CREATE INDEX idx_rd_ts ON requestDetails(timestamp DESC);
    CREATE INDEX idx_rd_conn ON requestDetails(connectionId);
    CREATE TABLE providerConnections(id TEXT PRIMARY KEY, provider TEXT, name TEXT, email TEXT, isActive INTEGER, data TEXT);`);
  fixture.adapter = {
    all: vi.fn((sql, params = []) => db.query(sql).all(...params)),
    get: (sql, params = []) => db.query(sql).get(...params),
    run: (sql, params = []) => db.query(sql).run(...params),
    transaction: fn => db.transaction(fn).immediate(),
    close: () => db.close(),
  };
  const write = db.query("INSERT INTO requestDetails VALUES(?, ?, ?, ?, ?, ?, ?)");
  insert = (id, data = {}, { timestamp = now, provider = "one", account = "a", status = "success" } = {}) =>
    write.run(id, timestamp, provider, "model", account, status, JSON.stringify({ id, timestamp, ...data }));
});
afterEach(() => {
  fixture.adapter?.close();
  fixture.adapter = null;
  fixture.loadSettings = null;
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function read(query = "", handler = history) {
  const response = await handler(new Request(`http://localhost/api/usage/request-details?${query}`));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return response.json();
}

describe("recorded detail pages", () => {
  it("orders the full history by absolute instant with stable ties, leaving unknown clocks last", async () => {
    for (let i = 0; i < 1000; i++) insert(`same-${i}`);
    insert("older", {}, { timestamp: "2026-11-02T01:00:00+0200" });
    insert("newest", {}, { timestamp: "2026-11-01T21:15:00-03:00" });
    insert("unknown", {}, { timestamp: "2026-12-31T19:20:21" });
    const first = await read("pageSize=2");
    expect(first.pagination).toMatchObject({ totalItems: 1003, totalPages: 502, hasNext: true });
    expect(first.details.map(row => row.id)).toEqual(["newest", "same-999"]);
    expect((await read("page=2&pageSize=2")).details.map(row => row.id)).toEqual(["same-998", "same-997"]);
    expect((await read("page=501&pageSize=2")).details.map(row => row.id)).toEqual(["same-0", "older"]);
    expect((await read("page=502&pageSize=2")).details).toMatchObject([{ id: "unknown", timestamp: null }]);
    expect((await read("page=503&pageSize=2")).details).toEqual([]);
  });

  it("keeps conversation bytes out of the SQLite-to-JS page, including sparse historical metadata", async () => {
    const large = "private-canary".repeat(16_000);
    insert("old", {
      request: { input: large }, response: { output: large }, providerRequest: large, providerResponse: false, extra: large,
      requestId: "trace", attempt: 2, comboPath: ["root"], httpStatus: 502, upstreamRequestId: "upstream",
      tokens: { prompt_tokens: null, input_tokens: 999, cost: 0, requestedServiceTier: "priority", actualServiceTier: "default",
        output_tokens_details: { image_tokens: 0, secret: "nested-private" } }, pxpipe: { applied: false, reason: "too_small" },
    }, { status: "failed" });
    const page = await read("provider=one&connectionId=a&status=failed&totals=1");
    expect(JSON.stringify(fixture.adapter.all.mock.results.at(-1).value)).not.toContain("private-canary");
    expect(page.details).toMatchObject([{
      id: "old", timestamp: now, model: "model", provider: "one", connectionId: "a", status: "failed",
      requestId: "trace", attempt: 2, comboPath: ["root"], httpStatus: 502, upstreamRequestId: "upstream",
      request: { redacted: true }, response: { redacted: true }, providerRequest: { redacted: true }, providerResponse: { redacted: true },
      tokens: { prompt_tokens: null, cost: 0, requestedServiceTier: "priority", actualServiceTier: "default",
        output_tokens_details: { image_tokens: 0 } }, pxpipe: { applied: false, reason: "too_small" },
    }]);
    expect(page.totals.tokens.input).toEqual({ total: null, knownTokens: 0, unknownRequests: 1 });
    expect(JSON.stringify(page)).not.toMatch(/private-canary|nested-private/);
  });

  it("combines HTTP and duration predicates with exact account, status, zero handling and all-page totals", async () => {
    const detail = (httpStatus, total, output_tokens) => ({ httpStatus, latency: { total, ttft: 0 }, tokens: { output_tokens } });
    insert("one", detail(429, 33, 2), { status: "failed" });
    insert("two", detail(429, 50, 3), { status: "failed" });
    insert("zero", detail(429, 33, 0), { status: "failed" });
    insert("fast", detail(429, 0, 1), { status: "failed" });
    insert("missing", detail(429, null, 1), { status: "failed" });
    insert("wrong-type", detail("429", 50, 1), { status: "failed" });
    insert("unmeasured", detail(429, "50", 1), { status: "failed" });
    insert("opening", detail(429, 45, 1), { status: "streaming" });
    insert("other", detail(429, 33, 9), { status: "failed", account: "b" });
    insert("error", detail(500, 44, 1), { status: "failed" });
    db.exec(`INSERT INTO requestDetails VALUES('bad','${now}','one','model','a','failed','{bad')`);
    const query = "provider=one&connectionId=a&httpStatus=429&minLatencyMs=33&status=failed&nonZero=1&totals=1&pageSize=1";
    const first = await read(query);
    const second = await read(`${query}&page=2`);
    expect(first.pagination).toMatchObject({ totalItems: 2, totalPages: 2, beforeTokens: 3 });
    expect(first.details.map(row => row.id)).toEqual(["two"]);
    expect(second.details.map(row => row.id)).toEqual(["one"]);
    expect(first.totals).toEqual(second.totals);
    expect(first.totals).toMatchObject({ requests: 2, tokens: { output: { total: 5 } },
      latency: { ttft: { samples: 2, meanMs: 0 }, total: { knownMs: 83, meanMs: 41.5 } } });
    expect((await read("minLatencyMs=0&connectionId=a&httpStatus=429")).details.map(row => row.id)).toEqual(["fast", "zero", "two", "one"]);
    const streaming = await read("status=streaming&totals=1");
    expect(streaming.details[0].latency).toEqual({});
    expect(streaming.totals.latency.total).toEqual({ samples: 0, meanMs: null, knownMs: 0 });
    expect((await read("status=failed&totals=1")).details[0]).toMatchObject({ provider: "one", status: "failed", timestamp: null });
  });

  it("refuses ambiguous, out-of-range and fractional filters before SQLite", async () => {
    for (const query of ["httpStatus=99", "httpStatus=600", "httpStatus=200&httpStatus=201", "httpStatus=2e2", "minLatencyMs=",
      "minLatencyMs=-1", "minLatencyMs=1.5", "minLatencyMs=9007199254740992", "model=bad%00data", "status=error%0A", "metadataOnly=0"]) {
      expect((await history(new Request(`http://localhost/?${query}`))).status, query).toBe(400);
    }
    expect(fixture.adapter.all).not.toHaveBeenCalled();
  });

  it("suggests only active accounts with matching recorded IDs, never raw connection or account data", async () => {
    const create = db.query("INSERT INTO providerConnections VALUES(?, ?, ?, 'private@example.invalid', ?, '{\"apiKey\":\"private-secret\"}')");
    for (const [id, provider, name, active] of [["a", "one", "Work", 1], ["b", "one", "former", 0], ["c", "two", "Other", 1],
      ["d", "two", "unrecorded", 1], ["e", "one", "wrong provider", 1], ["ab_%", "one", "private@example.invalid", 1], ["az", "one", "sk-synthetic-canary", 1]]) {
      create.run(id, provider, name, active);
      if (id !== "d") insert(`request-${id}`, {}, { account: id, provider: id === "e" ? "two" : provider });
    }
    insert("duplicate", {}, { account: "a" });
    const result = await read("provider=one", accounts);
    expect(result).toEqual({ accounts: [
      { id: "a", provider: "one", name: "Work" }, { id: "ab_%", provider: "one", name: null }, { id: "az", provider: "one", name: null },
    ] });
    expect((await read("contains=%25", accounts)).accounts).toEqual([{ id: "ab_%", provider: "one", name: null }]);
    expect((await read("provider=two", accounts)).accounts).toEqual([{ id: "c", provider: "two", name: "Other" }]);
    expect((await read("connectionId=b")).details.map(row => row.id)).toEqual(["request-b"]);
    for (const query of ["contains=%00", "provider=a&provider=b", "contains=a&contains=b", "all=1"]) {
      expect((await accounts(new Request(`http://localhost/?${query}`))).status).toBe(400);
    }
  });
});

describe("best-effort recording visibility", () => {
  it("includes a detail awaiting its first settings read in the shutdown drain", async () => {
    const started = Promise.withResolvers(), gate = Promise.withResolvers();
    fixture.loadSettings = () => { started.resolve(); return gate.promise; };
    const save = saveRequestDetail({ id: "last-terminal", status: "failed", timestamp: now });
    await started.promise;
    expect(await flushRequestDetails({ deadline: Date.now() })).toMatchObject({ drained: false, written: 0 });
    const draining = flushRequestDetails();
    gate.resolve();
    expect(await save).toEqual({ accepted: true });
    expect(await draining).toMatchObject({ drained: true, written: 1, dropped: 0 });
    expect((await read()).details).toMatchObject([{ id: "last-terminal", status: "failed" }]);
  });

  it("does not touch the retired adapter if a direct close wins a pending admission", async () => {
    const started = Promise.withResolvers(), gate = Promise.withResolvers();
    fixture.loadSettings = () => { started.resolve(); return gate.promise; };
    const save = saveRequestDetail({ id: "interrupted" });
    await started.promise;
    fixture.adapter.close();
    fixture.adapter = null;
    gate.resolve();
    expect(await save).toEqual({ accepted: false, dropped: true });
  });

  it("reports only local pending, retry and dropped counts, never treating queued rows as committed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    await saveRequestDetail({ id: "queued-private-id", provider: "one", tokens: { input_tokens: 3 } });
    const pending = await read("totals=1");
    expect(pending).toMatchObject({ details: [], pagination: { totalItems: 0 }, totals: { requests: 0 },
      localQueue: { pending: 1, dropped: 0, retrying: false } });
    expect(JSON.stringify(pending)).not.toContain("queued-private");
    db.exec("CREATE TRIGGER disk_error BEFORE INSERT ON requestDetails BEGIN SELECT RAISE(FAIL, 'synthetic private failure'); END");
    await expect(flushRequestDetails()).rejects.toThrow("synthetic private failure");
    const retry = await read();
    expect(retry.localQueue).toEqual({ pending: 1, dropped: 0, retrying: true });
    expect(JSON.stringify(retry)).not.toContain("private");
    db.exec("DROP TRIGGER disk_error");
    await flushRequestDetails();
    const committed = await read("totals=1");
    expect(committed.localQueue).toBeUndefined();
    expect(committed.totals.tokens.input.total).toBe(3);
  });

  it("retains the terminal stream result in a full buffer and rejects a late opener after commit", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const opening = { id: "stream", status: "streaming", timestamp: now, latency: { ttft: 0, total: 4 } };
    await saveRequestDetail(opening);
    for (let i = 1; i < 1000; i++) await saveRequestDetail({ id: `queued-${i}`, timestamp: now });
    expect(await saveRequestDetail({ id: "overflow" })).toEqual({ accepted: false, dropped: true });
    expect(await saveRequestDetail({ id: "stream", status: "aborted", timestamp: now,
      tokens: { output_tokens: 9, estimated: true }, latency: { ttft: 2, total: 15 } })).toEqual({ accepted: true });
    expect((await read()).localQueue).toEqual({ pending: 1000, dropped: 1, retrying: false });
    await vi.advanceTimersByTimeAsync(500);
    expect(await getRequestDetailQueueMetrics()).toMatchObject({ depth: 0, bytes: 0, dropped: 1 });
    await saveRequestDetail(opening);
    await flushRequestDetails();
    expect((await read("status=streaming")).pagination.totalItems).toBe(0);
    const page = await read("status=aborted&totals=1");
    expect(page.details).toMatchObject([{ id: "stream", status: "aborted", tokens: { output_tokens: 9, estimated: true }, latency: { ttft: 2, total: 15 } }]);
    expect(page.totals.tokens.output.total).toBe(9);
  });
});
