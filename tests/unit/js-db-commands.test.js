import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Database } from "bun:sqlite";
import {
  chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { TABLES, buildCreateTableSql } from "../../src/lib/db/schema.js";
import { databaseCommand, withSnapshot } from "../../scripts/lib/db-commands.mjs";

const owner = "11111111-2222-4333-8444-555555555555";
let dir, file, dest;
function edit(fn) {
  const db = new Database(file);
  try { fn(db); } finally { db.close(); }
}
function native(db) {
  db.exec("PRAGMA application_id=0x4b525332");
  db.query("INSERT INTO _meta VALUES('nativeUsageStore',?)").run(owner);
}
function enqueue(db, id, data = {}) {
  const payload = JSON.stringify({ eventId: id, rustStore: owner, apiKey: null, provider: "p", model: "m",
    connectionId: "c", status: "ok", timestamp: "2026-01-01T01:02:03Z", dateKey: "2026-01-01", cost: 1,
    tokens: { prompt_tokens: 4, completion_tokens: 7, cached_tokens: 2 }, latency: { ttft: 3.9, total: 8 }, ...data });
  db.query("INSERT INTO usageOutbox(eventId,payload,bytes,acceptedAt) VALUES(?,?,?,1)").run(id, payload, payload.length);
}
beforeEach(() => {
  vi.stubEnv("REQUIRE_API_KEY", "false");
  dir = mkdtempSync(join(tmpdir(), "kitsune-cli-"));
  mkdirSync(join(dir, "db"));
  file = join(dir, "db/data.sqlite");
  dest = join(dir, process.platform === "win32" ? "copy #%.db" : "copy ?#%.db");
  edit(db => {
    db.exec("PRAGMA journal_mode=WAL");
    for (const [name, def] of Object.entries(TABLES)) db.exec(buildCreateTableSql(name, def));
    db.exec("CREATE UNIQUE INDEX idx_uh_event ON usageHistory(eventId)");
    db.exec("INSERT INTO _meta VALUES ('backupSchemaVersion','6'),('schemaVersion','4')");
    db.query("INSERT INTO settings VALUES(1,?)").run(JSON.stringify({ requireApiKey: false, token: "private-value" }));
  });
  chmodSync(file, 0o600);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("offline database CLI", () => {
  it("inspects DATA_DIR without leaking secrets or creating sidecars", async () => {
    const before = readFileSync(file);
    const result = await databaseCommand("inspect", [dir]);
    expect(result).toMatchObject({ readOnly: true, schemaVersion: 4, backupSchemaVersion: 6,
      requireApiKey: false, tables: { settings: 1, usageHistory: 0 } });
    expect(JSON.stringify(result)).not.toContain("private-value");
    vi.stubEnv("REQUIRE_API_KEY", "true");
    expect((await databaseCommand("inspect", [file])).requireApiKey).toBe(true);
    expect(() => withSnapshot(file, db => db.exec("DELETE FROM settings"))).toThrow();
    expect(readdirSync(join(dir, "db"))).toEqual(["data.sqlite"]);
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it("reports the indexed schema on inspect and copy, and rejects unreviewed versions", async () => {
    edit(db => {
      for (const sql of TABLES.usageHistory.indexes) db.exec(sql);
      db.exec("UPDATE _meta SET value='7' WHERE key='backupSchemaVersion'");
    });
    expect((await databaseCommand("inspect", [file])).backupSchemaVersion).toBe(7);
    expect((await databaseCommand("copy-snapshot", [file, dest])).backupSchemaVersion).toBe(7);
    edit(db => db.exec("UPDATE _meta SET value='8' WHERE key='backupSchemaVersion'"));
    await expect(databaseCommand("inspect", [file])).rejects.toThrow(/Unsupported database schema/);
  });

  it("recognizes the masked-key snapshot pair without upgrading, and rejects inconsistent layouts", async () => {
    edit(db => db.exec("UPDATE _meta SET value='8' WHERE key='backupSchemaVersion'; UPDATE _meta SET value='5' WHERE key='schemaVersion'"));
    const expected = { backupSchemaVersion: 8, schemaVersion: 5 };
    expect(await databaseCommand("inspect", [file])).toMatchObject(expected);
    expect(await databaseCommand("copy-snapshot", [file, dest])).toMatchObject(expected);
    edit(db => db.exec("ALTER TABLE usageHistory DROP COLUMN apiKeyId"));
    await expect(databaseCommand("inspect", [file])).rejects.toThrow(/Incomplete usage key schema/);
    edit(db => db.exec("UPDATE _meta SET value='9' WHERE key='backupSchemaVersion'"));
    await expect(databaseCommand("inspect", [file])).rejects.toThrow(/Unsupported database schema/);
  });

  it("publishes a private copy without granting native projection or overwriting files", async () => {
    edit(db => { native(db); enqueue(db, "event"); });
    const before = readFileSync(file);
    expect(await databaseCommand("copy-snapshot", [file, dest])).toMatchObject({ readOnly: false, tables: { usageOutbox: 1 } });
    if (process.platform !== "win32") expect(statSync(dest).mode & 0o777).toBe(0o600);
    await expect(databaseCommand("copy-snapshot", [file, dest])).rejects.toThrow(/new file/);
    const copy = readFileSync(dest);
    expect(await databaseCommand("project-usage", [dest])).toEqual({ projected: 0 });
    expect(readFileSync(dest).equals(copy)).toBe(true);
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it.each(["-wal", "-journal", "-shm"])("rejects outstanding %s without touching either database", async suffix => {
    edit(native);
    writeFileSync(file + suffix, "pending");
    await expect(databaseCommand("copy-snapshot", [file, dest])).rejects.toThrow(/stopped/);
    await expect(databaseCommand("project-usage", [file])).rejects.toThrow(/stopped/);
    expect(readFileSync(file + suffix, "utf8")).toBe("pending");
    expect(readdirSync(dir)).toEqual(["db"]);
  });

  it("refuses v1 writes and missing files", async () => {
    const before = readFileSync(file);
    await expect(databaseCommand("project-usage", [file])).rejects.toThrow(/non-Rust/);
    await expect(databaseCommand("project-usage", [dest])).rejects.toThrow();
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(readdirSync(dir)).toEqual(["db"]);
  });

  it.skipIf(process.platform === "win32")("refuses symlinks, shared permissions and hard links", async () => {
    edit(native);
    chmodSync(file, 0o644);
    await expect(databaseCommand("project-usage", [file])).rejects.toThrow(/owner-only/);
    symlinkSync(file, dest);
    await expect(databaseCommand("inspect", [dest])).rejects.toThrow();
    linkSync(file, dest + ".hard");
    await expect(databaseCommand("inspect", [file])).rejects.toThrow();
  });

  it("rejects incompatible schemas and sanitizes parse failures", async () => {
    edit(db => db.exec("UPDATE settings SET data='private-value'"));
    await expect(databaseCommand("copy-snapshot", [file, dest])).rejects.toThrow(/^SQLite operation failed/);
    expect(readdirSync(dir)).toEqual(["db"]);
    edit(db => db.exec("DROP INDEX idx_uh_event"));
    await expect(databaseCommand("inspect", [file])).rejects.toThrow(/uniqueness/);
  });

  it("projects only owned, unleased rows in bounded batches and deduplicates history", async () => {
    edit(db => {
      native(db);
      enqueue(db, "foreign", { rustStore: "another" });
      enqueue(db, "lease");
      enqueue(db, "retry");
      db.exec("UPDATE usageOutbox SET leaseOwner='leased' WHERE eventId='lease'");
      db.exec("UPDATE usageOutbox SET attempts=1 WHERE eventId='retry'");
      enqueue(db, "one");
      enqueue(db, "two", { cost: null });
    });
    await expect(databaseCommand("project-usage", [file, "--limit=257"])).rejects.toThrow(/limit/);
    expect(await databaseCommand("project-usage", ["--limit", "1", file])).toEqual({ projected: 1 });
    edit(db => enqueue(db, "one"));
    expect(await databaseCommand("project-usage", [file])).toEqual({ projected: 1 });
    expect(await databaseCommand("project-usage", [file])).toEqual({ projected: 0 });
    withSnapshot(file, db => {
      expect(db.query("SELECT count(*) AS n FROM usageOutbox").get().n).toBe(3);
      expect(db.query("SELECT ttftMs,totalMs FROM usageHistory").all()).toEqual(Array(2).fill({ ttftMs: 4, totalMs: 8 }));
      expect(db.query("SELECT value FROM _meta WHERE key='totalRequestsLifetime'").get().value).toBe("2");
      const day = JSON.parse(db.query("SELECT data FROM usageDaily").get().data);
      expect(day).toMatchObject({ requests: 2, promptTokens: 8, completionTokens: 14, cachedTokens: 4, cost: null,
        costCoverage: { totalCost: { knownCost: 1, unknownRequests: 1 } },
        byAccount: { '["c","m","p"]': { requests: 2, rawModel: "m" } } });
    });
  });

  it("leaves all accepted rows pending on a conflicting day or foreign ownership", async () => {
    edit(db => {
      native(db);
      enqueue(db, "one");
      enqueue(db, "two", { dateKey: "2026-01-02" });
      db.exec("INSERT INTO usageDaily VALUES('2026-01-02','{}')");
    });
    await expect(databaseCommand("project-usage", [file])).rejects.toThrow(/unowned/);
    expect((await databaseCommand("inspect", [file])).tables).toMatchObject({ usageHistory: 0, usageOutbox: 2, usageDaily: 1 });
    edit(db => db.exec("INSERT INTO _meta VALUES('appVersion','1.0')"));
    expect(await databaseCommand("project-usage", [file])).toEqual({ projected: 0 });
  });
});
