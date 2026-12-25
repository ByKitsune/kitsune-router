import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Database } from "bun:sqlite";

const fixture = vi.hoisted(() => ({ adapter: null }));
vi.mock("@/lib/db/driver.js", () => ({ getAdapter: async () => fixture.adapter }));

let sqlite;
beforeEach(() => {
  sqlite = new Database(":memory:");
  sqlite.exec("CREATE TABLE requestDetails(id TEXT PRIMARY KEY, timestamp TEXT, provider TEXT, model TEXT, connectionId TEXT, status TEXT, data TEXT)");
  const insert = sqlite.prepare("INSERT INTO requestDetails VALUES(?, ?, ?, ?, ?, ?, ?)");
  for (let i = 0; i < 120; i++) insert.run(`detail-${i}`, "2026-11-17T00:00:00.000Z", "synthetic-provider", "model", "connection", "success", JSON.stringify({ id: `detail-${i}` }));
  fixture.adapter = {
    get: vi.fn((sql, params = []) => sqlite.prepare(sql).get(...params)),
    all: vi.fn((sql, params = []) => sqlite.prepare(sql).all(...params)),
  };
});
afterEach(() => { sqlite.close(); fixture.adapter = null; });

describe("bounded request-detail repository queries", () => {
  it.each([
    { pageSize: -1 }, { pageSize: 1.5 }, { pageSize: 101 }, { pageSize: Infinity },
    { page: 0 }, { page: NaN }, { page: "12garbage" },
    { page: Number.MAX_SAFE_INTEGER, pageSize: 100 },
  ])("rejects unsafe pagination before any database query: %j", async filter => {
    const repo = await import("@/lib/db/repos/requestDetailsRepo.js");
    await expect(repo.getRequestDetails(filter)).rejects.toMatchObject({ code: "INVALID_REQUEST_DETAIL_FILTER" });
    expect(fixture.adapter.all).not.toHaveBeenCalled();
    expect(fixture.adapter.get).not.toHaveBeenCalled();
  });

  it("honors preferred zero/null counters and skips malformed historical JSON before filtering", async () => {
    const repo = await import("@/lib/db/repos/requestDetailsRepo.js");
    const set = sqlite.prepare("UPDATE requestDetails SET data=? WHERE id=?");
    const write = (id, tokens) => set.run(JSON.stringify({ id, requestId: "trace-1", tokens }), `detail-${id}`);
    write(1, { prompt_tokens: 0, input_tokens: 999 });
    write(2, { cached_tokens: null, cachedContentTokenCount: 40 });
    write(3, { candidates_token_count: "3" });
    write(4, { input_tokens: "4bad" });
    write(5, { cache_creation_tokens: 15 });
    write(6, { completion_tokens: 1.5 });
    write(7, { prompt_tokens: true });
    set.run("{bad JSON", "detail-8");
    const result = await repo.getRequestDetails({ requestId: "trace-1", nonZero: true });
    expect(result.details.map(row => row.id)).toEqual([5, 3]);
    expect(result.pagination).toMatchObject({ totalItems: 2, beforeTokens: 7 });
    expect((await repo.getRequestDetails({ nonZero: true })).pagination.totalItems).toBe(2);
    expect((await repo.getRequestDetails({ requestId: "trace-1" })).pagination.totalItems).toBe(7);
  });

  it("counts the whole scope before token filtering on both pages", async () => {
    const repo = await import("@/lib/db/repos/requestDetailsRepo.js");
    sqlite.exec(`UPDATE requestDetails SET data = json_set(data,'$.tokens.input_tokens', 1) WHERE rowid IN (1, 6, 90)`);
    sqlite.exec(`UPDATE requestDetails SET model = 'other' WHERE rowid IN (4, 8)`);
    for (const page of [1, 2]) {
      const response = await repo.getRequestDetails({ pageSize: 2, page, nonZero: true, model: "model" });
      expect(response.pagination).toMatchObject({ totalItems: 3, beforeTokens: 118, totalPages: 2 });
      expect(response.details.map(row => row.id)).toEqual(page === 1 ? ["detail-89", "detail-5"] : ["detail-0"]);
    }
  });

  it("suggests exact stored model IDs by provider, not private metadata or SQL patterns", async () => {
    const { GET } = await import("@/app/api/usage/request-details/models/route.js");
    const get = async query => (await GET(new Request(`http://localhost/api/usage/request-details/models?${query}`))).json();
    sqlite.exec(`UPDATE requestDetails SET model = 'former/family_%' WHERE rowid IN (2, 3)`);
    sqlite.exec(`UPDATE requestDetails SET model = 'sk-private-model-identifier' WHERE rowid = 4`);
    sqlite.exec(`UPDATE requestDetails SET provider = 'other', model = 'former/family_5' WHERE rowid = 5`);
    expect((await get("provider=synthetic-provider")).models).toEqual(["former/family_%", "model"]);
    expect((await get("contains=%25")).models).toEqual(["former/family_%"]);
    expect((await get("provider=other")).models).toEqual(["former/family_5"]);
    expect((await get("provider=unknown")).models).toEqual([]);
  });

  it("retains ordinary page behavior and complete count metadata", async () => {
    const repo = await import("@/lib/db/repos/requestDetailsRepo.js");
    const result = await repo.getRequestDetails({ page: 2, pageSize: 50 });
    expect(result.details).toHaveLength(50);
    expect(result.pagination).toEqual({ page: 2, pageSize: 50, totalItems: 120, totalPages: 3, hasNext: true, hasPrev: true });
  });

  it.each([{ startDate: "not a date" }, { endDate: "not a date" }, { startDate: "2026-11-18", endDate: "2026-11-17" }])("rejects malformed or reversed date filters before querying: %j", async filter => {
    const repo = await import("@/lib/db/repos/requestDetailsRepo.js");
    await expect(repo.getRequestDetails(filter)).rejects.toMatchObject({ code: "INVALID_REQUEST_DETAIL_FILTER" });
    expect(fixture.adapter.get).not.toHaveBeenCalled();
  });
});
