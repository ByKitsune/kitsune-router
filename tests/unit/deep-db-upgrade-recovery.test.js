import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";

const globals = ["_dbAdapter", "_pendingRequests", "_lastErrorProvider", "_statsEmitter", "_pendingTimers", "_recentRing", "_connectionMapCache", "_statsEmitTimers", "_requestFailureCounts"];
const events = ["beforeExit", "exit", "SIGINT", "SIGTERM"];
let directory, previousGlobals, previousListeners;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "kitsune-deep-db-upgrade-"));
  previousGlobals = new Map(globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  previousListeners = new Map(events.map(event => [event, process.rawListeners(event)]));
  for (const key of globals) delete globalThis[key];
  vi.stubEnv("HOME", directory);
  vi.stubEnv("DATA_DIR", directory);
  vi.stubEnv("KITSUNE_ROUTER_MIGRATION", "skip");
  vi.resetModules();
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const timer of Object.values(globalThis._pendingTimers || {})) clearTimeout(timer);
  for (const timer of Object.values(globalThis._statsEmitTimers || {})) clearTimeout(timer);
  await globalThis._dbAdapter?.instance?.close();
  vi.clearAllTimers();
  vi.useRealTimers();
  for (const event of events) {
    for (const listener of process.rawListeners(event)) {
      if (!previousListeners.get(event).includes(listener)) process.removeListener(event, listener);
    }
  }
  for (const [key, descriptor] of previousGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  vi.unstubAllEnvs();
  vi.resetModules();
  fs.rmSync(directory, { recursive: true, force: true });
});

const legacy = {
  settings: { requireLogin: true, requireApiKey: true, password: "synthetic-retained-password" },
  providerConnections: [{ id: "retained-account", provider: "openai", authType: "apikey", name: "Retained", apiKey: "synthetic-retained-key" }],
  apiKeys: [{ id: "retained-client", key: "synthetic-retained-client-key" }],
};

describe("legacy migration recovery without losing credentials", () => {
  it.each(["db.json", "usage.json", "disabledModels.json", "request-details.json"])("refuses malformed %s before schema stamps and retries after repair in the same process", async name => {
    fs.writeFileSync(path.join(directory, "db.json"), JSON.stringify(legacy));
    const damaged = path.join(directory, name);
    const bytes = '{"synthetic-secret-that-must-not-appear-in-errors":"truncated';
    fs.writeFileSync(damaged, bytes);
    const { getAdapter } = await import("@/lib/db/driver.js");
    const attempts = await Promise.allSettled([getAdapter(), getAdapter()]);
    expect(attempts.map(result => result.status)).toEqual(["rejected", "rejected"]);
    for (const result of attempts) {
      expect(result.reason.code).toBe("DB_LEGACY_INVALID_JSON");
      expect(result.reason.message).not.toContain("synthetic-secret-that-must-not-appear-in-errors");
    }
    expect(fs.readFileSync(damaged, "utf8")).toBe(bytes);
    expect(fs.existsSync(path.join(directory, "db", ".migrated-from-json"))).toBe(false);
    const before = new Database(path.join(directory, "db", "data.sqlite"));
    expect(before.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).toEqual([]);
    before.close();
    fs.writeFileSync(damaged, JSON.stringify(name === "db.json" ? legacy : {}));
    const db = await getAdapter();
    expect(db.get("SELECT key FROM apiKeys WHERE id = ?", ["retained-client"]).key).toBe(legacy.apiKeys[0].key);
    expect(JSON.parse(db.get("SELECT data FROM providerConnections WHERE id = ?", ["retained-account"]).data).apiKey).toBe(legacy.providerConnections[0].apiKey);
    expect(JSON.parse(db.get("SELECT data FROM settings WHERE id = 1").data)).toEqual(legacy.settings);
    expect(fs.existsSync(path.join(directory, "db", ".migrated-from-json"))).toBe(true);
  });

  it.each(["null", "[]", '"not an object"'])("refuses a legacy top-level %s instead of stamping an empty import", async bytes => {
    fs.writeFileSync(path.join(directory, "db.json"), bytes);
    const { getAdapter } = await import("@/lib/db/driver.js");
    await expect(getAdapter()).rejects.toMatchObject({ code: "DB_LEGACY_INVALID_JSON" });
    expect(fs.existsSync(path.join(directory, "db", ".migrated-from-json"))).toBe(false);
    expect(fs.readFileSync(path.join(directory, "db.json"), "utf8")).toBe(bytes);
  });

  it("keeps legacy bytes intact when JSON text contains invalid UTF-8", async () => {
    const source = path.join(directory, "db.json");
    const bytes = Buffer.concat([Buffer.from('{"settings":{"label":"'), Buffer.from([0xff]), Buffer.from('"}}')]);
    fs.writeFileSync(source, bytes);
    const { getAdapter } = await import("@/lib/db/driver.js");
    await expect(getAdapter()).rejects.toMatchObject({ code: "DB_LEGACY_INVALID_JSON" });
    expect(fs.readFileSync(source)).toEqual(bytes);
    expect(fs.readdirSync(path.join(directory, "db", "backups"))).toEqual([]);
  });

  it("imports BOM-prefixed legacy JSON without changing inactive flags or measured zero counts", async () => {
    const source = path.join(directory, "db.json");
    const expected = {
      ...legacy,
      providerConnections: [{ ...legacy.providerConnections[0], isActive: 0, priority: 0 }],
      apiKeys: [{ ...legacy.apiKeys[0], isActive: 0 }],
      proxyPools: [{ id: "inactive-pool", isActive: 0 }],
    };
    const bytes = "\ufeff" + JSON.stringify(expected);
    fs.writeFileSync(source, bytes);
    fs.writeFileSync(path.join(directory, "usage.json"), JSON.stringify({
      history: [{ timestamp: "2026-12-01T00:00:00Z", tokens: {
        prompt_tokens: 0, input_tokens: 12, completion_tokens: 0, output_tokens: 5,
      } }],
    }));
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    expect(db.get("SELECT isActive, priority FROM providerConnections")).toEqual({ isActive: 0, priority: 0 });
    expect(db.get("SELECT isActive FROM apiKeys").isActive).toBe(0);
    expect(db.get("SELECT isActive FROM proxyPools").isActive).toBe(0);
    expect(db.get("SELECT promptTokens, completionTokens FROM usageHistory")).toEqual({ promptTokens: 0, completionTokens: 0 });
    const backups = path.join(directory, "db", "backups");
    const [generation] = fs.readdirSync(backups);
    expect(fs.readFileSync(path.join(backups, generation, "db.json"), "utf8")).toBe(bytes);
    expect(fs.readFileSync(source, "utf8")).toBe(bytes);
  });

  it("imports masked usage from legacy JSON without modifying the source or losing rollup-only amounts", async () => {
    const key = legacy.apiKeys[0].key;
    const day = {
      requests: 4, cost: null,
      byApiKey: {
        [`${key}|model|openai`]: { rawModel: "model", provider: "openai", requests: 3, cost: 1.5 },
        previous: { apiKey: key, rawModel: "model", provider: "openai", requests: 1, cost: null },
      },
    };
    const source = JSON.stringify({ history: [{ apiKey: key, timestamp: "2026-01-02T12:00:00Z", cost: 0, meta: { apiKey: key } }],
      dailySummary: { "2026-01-02": day }, totalRequestsLifetime: 4 });
    fs.writeFileSync(path.join(directory, "db.json"), JSON.stringify(legacy));
    fs.writeFileSync(path.join(directory, "usage.json"), source);
    const db = await (await import("@/lib/db/driver.js")).getAdapter();
    const history = db.get("SELECT * FROM usageHistory");
    const stored = db.get("SELECT data FROM usageDaily").data;
    expect(JSON.stringify([history, stored])).not.toContain(key);
    expect(history).toMatchObject({ apiKeyId: "retained-client", apiKey: "syntheti***", cost: 0 });
    expect(Object.values(JSON.parse(stored).byApiKey)).toMatchObject([{
      apiKeyId: "retained-client", requests: 4, cost: null,
      costCoverage: { totalCost: { knownCost: null, unknownRequests: null } },
    }]);
    expect(db.get("SELECT value FROM _meta WHERE key='totalRequestsLifetime'").value).toBe("4");
    expect(fs.readFileSync(path.join(directory, "usage.json"), "utf8")).toBe(source);
  });

  it("leaves an active legacy key restriction and its source intact if the policy cannot be migrated", async () => {
    const source = path.join(directory, "db.json");
    const bytes = JSON.stringify({ ...legacy, apiKeys: [{ ...legacy.apiKeys[0], access: { restricted: true, allow: ["combo"] } }] });
    fs.writeFileSync(source, bytes);
    const { getAdapter } = await import("@/lib/db/driver.js");
    await expect(getAdapter()).rejects.toMatchObject({ code: "DB_LEGACY_KEY_POLICY_UNSUPPORTED" });
    const backupRoot = path.join(directory, "db", "backups");
    const [generation] = fs.readdirSync(backupRoot);
    expect(fs.readFileSync(path.join(backupRoot, generation, "db.json"), "utf8")).toBe(bytes);
    expect(fs.readFileSync(source, "utf8")).toBe(bytes);
    expect(fs.existsSync(path.join(directory, "db", ".migrated-from-json"))).toBe(false);
  });

  it("does not re-read obsolete malformed JSON when a valid SQLite database is authoritative", async () => {
    const { getAdapter, closeDb } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    db.run("INSERT INTO settings(id,data) VALUES(1,?)", [JSON.stringify(legacy.settings)]);
    await closeDb();
    fs.writeFileSync(path.join(directory, "db.json"), "corrupt obsolete JSON");
    const reopened = await getAdapter();
    expect(JSON.parse(reopened.get("SELECT data FROM settings WHERE id=1").data)).toEqual(legacy.settings);
  });

  it("imports the same JSON generation as the published backup", async () => {
    const source = path.join(directory, "db.json");
    fs.writeFileSync(source, JSON.stringify({ settings: { revision: "earlier" } }));
    const captured = '{ "settings": { "revision": "captured" } }\n';
    const mkdtemp = fs.mkdtempSync;
    vi.spyOn(fs, "mkdtempSync").mockImplementation((prefix, ...args) => {
      if (String(prefix).includes("migrate-from-json")) fs.writeFileSync(source, captured);
      return mkdtemp(prefix, ...args);
    });
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    const backups = path.join(directory, "db", "backups");
    const [generation] = fs.readdirSync(backups);
    expect(fs.readFileSync(path.join(backups, generation, "db.json"), "utf8")).toBe(captured);
    expect(JSON.parse(db.get("SELECT data FROM settings WHERE id=1").data)).toEqual({ revision: "captured" });
  });

  it("recovers from a temporary configured-directory failure without resetting singleton globals", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const dbDirectory = path.join(directory, "db");
    fs.writeFileSync(dbDirectory, "owned fixture obstruction");
    await expect(getAdapter()).rejects.toBeInstanceOf(Error);
    expect(fs.readFileSync(dbDirectory, "utf8")).toBe("owned fixture obstruction");
    fs.unlinkSync(dbDirectory);
    const db = await getAdapter();
    expect(db.get("PRAGMA quick_check")).toEqual({ quick_check: "ok" });
  });
});

describe("adapter close/open serialization", () => {
  it("coalesces concurrent close calls and keeps new readers waiting until the old handle closes", async () => {
    const { getAdapter, closeDb } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    db.run("INSERT INTO settings(id,data) VALUES(1,?)", [JSON.stringify(legacy.settings)]);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const close = db.close.bind(db);
    const observed = vi.spyOn(db, "close").mockImplementation(async () => { await gate; close(); });
    const first = closeDb(), second = closeDb();
    let settled = false;
    const reopening = getAdapter().then(adapter => { settled = true; return adapter; });
    await Promise.resolve();
    expect(settled).toBe(false);
    release();
    await Promise.all([first, second]);
    expect(observed).toHaveBeenCalledTimes(1);
    const reopened = await reopening;
    expect(reopened).not.toBe(db);
    expect(JSON.parse(reopened.get("SELECT data FROM settings WHERE id=1").data)).toEqual(legacy.settings);
  });
});

describe("safe additive upgrade and indexed account creation", () => {
  async function previousDatabase(version = "2", target = 3) {
    const { TABLES, buildCreateTableSql } = await import("@/lib/db/schema.js");
    fs.mkdirSync(path.join(directory, "db"));
    const old = new Database(path.join(directory, "db", "data.sqlite"));
    for (const [name, definition] of Object.entries(TABLES)) {
      const columns = { ...definition.columns };
      if (name === "usageHistory") {
        delete columns.apiKeyId;
        delete columns.apiKeyDigest;
      }
      old.exec(buildCreateTableSql(name, { ...definition, columns }));
      if (name === "usageHistory" && target === 7) {
        old.exec("CREATE INDEX idx_uh_key_ts ON usageHistory(apiKey,timestamp DESC) WHERE apiKey IS NOT NULL");
      }
      for (const index of definition.indexes || []) {
        if (index.includes("idx_uh_keyid_ts")) continue;
        if (target < 5 && (index.includes("idx_uo_fifo") || index.includes("idx_uo_failed"))) continue;
        if (target >= 4 || !index.includes("idx_pc_provider_auth_name")) old.exec(index);
      }
    }
    old.prepare("INSERT INTO _meta(key,value) VALUES('schemaVersion',?),('backupSchemaVersion',?),('appVersion','1.0.8'),('totalRequestsLifetime','1')").run(version, String(target));
    old.prepare("INSERT INTO apiKeys(id,key,createdAt) VALUES(?,?,?)").run("retained-client", "synthetic-client-key", "2026-01-01T00:00:00.000Z");
    old.prepare("INSERT INTO usageHistory(timestamp,provider,model,tokens,cost) VALUES(?,?,?,?,?)").run("2026-01-01T00:00:00.000Z", "openai", "retained-model", '{"prompt_tokens":12}', null);
    return old;
  }

  it.each([3, 4, 6])("updates a schema %i installation without losing queued accounting or repricing retained usage", async target => {
    vi.useFakeTimers();
    const old = await previousDatabase({ 3: "2", 4: "3", 6: "4" }[target], target);
    const timestamp = "2026-11-17T12:00:00.000Z";
    const event = { eventId: "retained-queued-event", timestamp, dateKey: "2026-11-17", provider: "openai", model: "retained-model", tokens: { prompt_tokens: 9, completion_tokens: 2 }, cost: 0.125,
      inputCost: 0.1, cachedCost: 0, outputCost: 0.025, quote: { timestamp, pricing: { input: 5, output: 25 }, provenance: "synthetic-old-accepted-quote" } };
    const serialized = JSON.stringify(event);
    old.prepare("INSERT INTO usageOutbox(eventId,payload,bytes,acceptedAt) VALUES(?,?,?,?)").run(event.eventId, serialized, Buffer.byteLength(serialized), Date.now());
    old.close();
    const { getAdapter, closeDb } = await import("@/lib/db/driver.js");
    const { SCHEMA_VERSION } = await import("@/lib/db/schema.js");
    const db = await getAdapter();
    expect(db.get("SELECT payload FROM usageOutbox").payload).toBe(serialized);
    expect(db.all("PRAGMA index_info(idx_uh_keyid_ts)").map(row => row.name)).toEqual(["apiKeyId", "timestamp"]);
    expect(db.all("PRAGMA index_list(usageOutbox)").map(row => row.name)).toEqual(expect.arrayContaining(["idx_uo_fifo", "idx_uo_failed"]));
    expect(db.get("SELECT value FROM _meta WHERE key='backupSchemaVersion'").value).toBe(String(SCHEMA_VERSION));
    const { flushUsageQueue } = await import("@/lib/db/repos/usageRepo.js");
    expect(await flushUsageQueue()).toMatchObject({ drained: true, depth: 0 });
    const projected = db.get("SELECT cost,tokens,meta FROM usageHistory WHERE eventId=?", [event.eventId]);
    expect(projected.cost).toBe(event.cost);
    expect(JSON.parse(projected.meta).quote).toEqual(event.quote);
    expect(db.get("SELECT cost FROM usageHistory WHERE eventId IS NULL").cost).toBeNull();
    expect(db.get("SELECT key FROM apiKeys").key).toBe("synthetic-client-key");
    expect(db.get("SELECT COUNT(*) AS n FROM usageHistory").n).toBe(2);
    expect(db.get("SELECT value FROM _meta WHERE key='totalRequestsLifetime'").value).toBe("2");
    const backups = fs.readdirSync(path.join(directory, "db", "backups"));
    expect(backups).toHaveLength(1);
    const before = new Database(path.join(directory, "db", "backups", backups[0], "data.sqlite"), { readonly: true, create: false });
    expect(before.prepare("SELECT payload FROM usageOutbox").get().payload).toBe(serialized);
    expect(before.prepare("PRAGMA index_list(usageOutbox)").all().some(row => row.name === "idx_uo_fifo")).toBe(target >= 5);
    expect(before.prepare("PRAGMA index_list(usageHistory)").all().map(row => row.name)).not.toContain("idx_uh_key_ts");
    expect(before.prepare("SELECT cost FROM usageHistory").get().cost).toBeNull();
    before.close();
    await closeDb();
    const reopened = await getAdapter();
    expect(reopened.get("SELECT COUNT(*) AS n FROM usageHistory").n).toBe(2);
    expect(fs.readdirSync(path.join(directory, "db", "backups"))).toEqual(backups);
  });

  it("converts schema 7 history, daily keys and leased receipts together, retaining a recoverable pre-upgrade copy", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-22T12:00:00Z"));
    const old = await previousDatabase("4", 7);
    const key = "synthetic-client-key";
    const deleted = "synthetic-client-removed";
    const timestamp = "2026-01-01T00:00:00.000Z";
    old.exec("UPDATE apiKeys SET isActive=0");
    old.run("UPDATE usageHistory SET meta=?", [JSON.stringify({ apiKey: key, quote: { operator: true } })]);
    old.run(`WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ids WHERE i<501)
      INSERT INTO usageHistory(timestamp,provider,model,apiKey,cost,promptTokens)
        SELECT ?, 'openai', 'm', CASE WHEN i=501 THEN ? ELSE ? END, 0.125, 7 FROM ids`, [timestamp, deleted, key]);
    const group = { provider: "openai", rawModel: "m", requests: 1, promptTokens: 7, cost: 0.125 };
    const day = { requests: 501, cost: 62.625, byApiKey: {
      [`${key}|m|openai`]: { ...group, apiKey: key, requests: 500, promptTokens: 3500, cost: 62.5 },
      [`${deleted}|m|openai`]: { ...group, apiKey: deleted },
    } };
    old.run("INSERT INTO usageDaily VALUES('2026-01-01', ?)", [JSON.stringify(day)]);
    const quote = { timestamp, pricing: { input: 2 }, provenance: "tarif préservé" };
    const event = { eventId: "queued", model: "m", provider: "openai", apiKey: key, timestamp, dateKey: "2026-01-01",
      status: "ok", quote, cost: 0.125, tokens: { prompt_tokens: 7 } };
    const payload = JSON.stringify(event);
    old.run(`INSERT INTO usageOutbox(eventId,payload,bytes,acceptedAt,attempts,nextAttemptAt,leaseOwner,leaseUntil)
      VALUES('queued',?,?,1,2,300,'old',?)`, [payload, Buffer.byteLength(payload), Date.now() + 1000]);
    old.exec("UPDATE _meta SET value='502' WHERE key='totalRequestsLifetime'");
    old.close();
    const { getAdapter, closeDb } = await import("@/lib/db/driver.js");
    const usage = await import("@/lib/db/repos/usageRepo.js");
    const db = await getAdapter();
    const migrated = db.get("SELECT * FROM usageOutbox");
    expect(migrated).toMatchObject({ attempts: 2, nextAttemptAt: 300, leaseOwner: "old", leaseUntil: Date.now() + 1000 });
    expect(JSON.parse(migrated.payload)).toMatchObject({ apiKeyId: "retained-client", apiKeyMasked: "syntheti***", quote });
    expect(migrated.bytes).toBe(Buffer.byteLength(migrated.payload));
    expect(await usage.getUsageQueueMetrics()).toMatchObject({ depth: 1, bytes: migrated.bytes, failedEvents: 1 });
    const snapshot = () => [db.all("SELECT * FROM usageHistory"), db.all("SELECT * FROM usageDaily"), db.all("SELECT * FROM usageOutbox")];
    const records = snapshot();
    expect(JSON.parse(records[0][0].meta)).toEqual({ quote: { operator: true } });
    expect(JSON.stringify(records)).not.toContain(key);
    expect(JSON.stringify(records)).not.toContain(deleted);
    expect(db.all("PRAGMA index_list(usageHistory)").map(row => row.name)).not.toContain("idx_uh_key_ts");
    const migration = (await import("@/lib/db/migrations/005-usage-key-identity.js")).default;
    db.transaction(() => migration.up(db));
    expect(snapshot()).toEqual(records);
    const backupRoot = path.join(directory, "db", "backups");
    const [generation] = fs.readdirSync(backupRoot);
    const backup = new Database(path.join(backupRoot, generation, "data.sqlite"), { readonly: true });
    try {
      expect(backup.query("PRAGMA integrity_check").get().integrity_check).toBe("ok");
      expect(backup.query("SELECT COUNT(*) AS n FROM usageHistory WHERE apiKey=?").get(key).n).toBe(500);
      expect(backup.query("SELECT payload FROM usageOutbox").get().payload).toBe(payload);
    } finally { backup.close(); }
    expect((await usage.getKeyUsage("all", "retained-client"))[0]).toMatchObject({ requests: 500, cost: 62.5 });
    await closeDb();
    vi.setSystemTime(Date.now() + 1001);
    const reopened = await getAdapter();
    expect(await usage.flushUsageQueue()).toMatchObject({ drained: true, depth: 0, bytes: 0 });
    expect((await usage.getKeyUsage("all", "retained-client"))[0]).toMatchObject({ requests: 501, cost: 62.625 });
    const after = JSON.parse(reopened.get("SELECT data FROM usageDaily").data);
    expect(Object.values(after.byApiKey).map(bucket => bucket.requests).sort((a,b) => a-b)).toEqual([1, 501]);
    expect(reopened.get("SELECT value FROM _meta WHERE key='totalRequestsLifetime'").value).toBe("503");
    expect(JSON.parse(reopened.get("SELECT meta FROM usageHistory WHERE eventId='queued'").meta).quote).toEqual(quote);
    expect(fs.readdirSync(backupRoot)).toEqual([generation]);
  });

  it("rolls back the whole identity upgrade on malformed pending data without exposing it", async () => {
    const old = await previousDatabase("4", 7);
    old.exec("UPDATE usageHistory SET apiKey='synthetic-client-key'");
    const bytes = '{"apiKey":"do-not-log-this-key"';
    old.run("INSERT INTO usageOutbox(eventId,payload,bytes,acceptedAt) VALUES('bad',?,?,1)", [bytes, Buffer.byteLength(bytes)]);
    old.close();
    const { getAdapter } = await import("@/lib/db/driver.js");
    const error = await getAdapter().then(() => null, reason => reason);
    expect(error).toMatchObject({ code: "DB_USAGE_KEY_MIGRATION_FAILED" });
    expect(error.message).not.toContain("do-not-log-this-key");
    const copy = new Database(path.join(directory, "db", "data.sqlite"));
    try {
      expect(copy.query("SELECT apiKey FROM usageHistory").get().apiKey).toBe("synthetic-client-key");
      expect(copy.query("SELECT value FROM _meta WHERE key='schemaVersion'").get().value).toBe("4");
      expect(copy.query("SELECT value FROM _meta WHERE key='backupSchemaVersion'").get().value).toBe("7");
      expect(copy.query("PRAGMA table_info(usageHistory)").all().map(row => row.name)).not.toContain("apiKeyId");
      expect(copy.query("SELECT payload FROM usageOutbox").get().payload).toBe(bytes);
    } finally { copy.close(); }
  });

  it("retains an old installation after a real SQL migration failure and retries successfully after its cause is repaired", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-17T12:00:00.000Z"));
    const old = await previousDatabase("1");
    old.exec("CREATE TRIGGER synthetic_migration_failure BEFORE UPDATE ON _meta WHEN OLD.key='schemaVersion' BEGIN SELECT RAISE(ABORT, 'synthetic migration failure'); END");
    old.close();
    const { getAdapter } = await import("@/lib/db/driver.js");
    await expect(getAdapter()).rejects.toThrow("synthetic migration failure");
    const preserved = new Database(path.join(directory, "db", "data.sqlite"));
    expect(preserved.prepare("SELECT key FROM apiKeys").get().key).toBe("synthetic-client-key");
    expect(preserved.prepare("SELECT COUNT(*) AS n FROM usageHistory").get().n).toBe(1);
    expect(preserved.prepare("SELECT value FROM _meta WHERE key='schemaVersion'").get().value).toBe("1");
    preserved.exec("DROP TRIGGER synthetic_migration_failure");
    preserved.close();
    vi.setSystemTime(new Date("2026-11-17T12:00:01.000Z"));
    const recovered = await getAdapter();
    expect(recovered.get("SELECT value FROM _meta WHERE key='schemaVersion'").value).toBe(String((await import("@/lib/db/migrations/index.js")).latestVersion()));
    expect(recovered.get("SELECT key FROM apiKeys").key).toBe("synthetic-client-key");
    expect(recovered.get("SELECT COUNT(*) AS n FROM usageHistory").n).toBe(1);
    expect(recovered.all("PRAGMA index_list(providerConnections)").map(index => index.name)).toContain("idx_pc_provider_auth_name");
  });

  it("upgrades a pre-outbox schema automatically while retaining credentials, usage and a readable pre-change backup", async () => {
    const { TABLES, buildCreateTableSql, SCHEMA_VERSION } = await import("@/lib/db/schema.js");
    fs.mkdirSync(path.join(directory, "db"));
    const old = new Database(path.join(directory, "db", "data.sqlite"));
    for (const [name, definition] of Object.entries(TABLES)) {
      if (["usageOutbox", "connectionRuntime"].includes(name)) continue;
      const columns = { ...definition.columns };
      if (name === "usageHistory") { delete columns.eventId; delete columns.ttftMs; delete columns.totalMs; }
      old.exec(buildCreateTableSql(name, { ...definition, columns }));
    }
    old.exec("INSERT INTO _meta(key,value) VALUES('schemaVersion','1'),('backupSchemaVersion','1'),('appVersion','0.9.9')");
    old.prepare("INSERT INTO settings(id,data) VALUES(1,?)").run(JSON.stringify(legacy.settings));
    old.prepare("INSERT INTO apiKeys(id,key,createdAt) VALUES(?,?,?)").run("retained-client", "synthetic-client-key", "2026-01-01T00:00:00.000Z");
    old.prepare("INSERT INTO providerConnections(id,provider,authType,name,data,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?)").run("retained-account", "openai", "apikey", "Retained", '{"apiKey":"synthetic-provider-key"}', "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
    old.prepare("INSERT INTO usageHistory(timestamp,provider,model,tokens,cost) VALUES(?,?,?,?,?)").run("2026-01-01T00:00:00.000Z", "openai", "retained-model", '{"prompt_tokens":12}', 0.04);
    old.close();
    const { getAdapter, closeDb } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    expect(db.get("SELECT key FROM apiKeys WHERE id='retained-client'").key).toBe("synthetic-client-key");
    expect(JSON.parse(db.get("SELECT data FROM providerConnections WHERE id='retained-account'").data).apiKey).toBe("synthetic-provider-key");
    expect(db.get("SELECT tokens,cost,eventId,ttftMs,totalMs FROM usageHistory")).toMatchObject({ tokens: '{"prompt_tokens":12}', cost: 0.04, eventId: null, ttftMs: null, totalMs: null });
    expect(db.get("SELECT value FROM _meta WHERE key='backupSchemaVersion'").value).toBe(String(SCHEMA_VERSION));
    const plan = db.all("EXPLAIN QUERY PLAN SELECT * FROM providerConnections WHERE provider=? AND authType=? AND name=?", ["openai", "apikey", "Retained"]).map(row => row.detail).join(" ");
    expect(plan).toContain("idx_pc_provider_auth_name");
    expect(plan).toContain("provider=? AND authType=? AND name=?");
    const backups = fs.readdirSync(path.join(directory, "db", "backups"));
    expect(backups).toHaveLength(1);
    const snapshot = new Database(path.join(directory, "db", "backups", backups[0], "data.sqlite"), { readonly: true, create: false });
    expect(snapshot.prepare("PRAGMA quick_check").get()).toEqual({ quick_check: "ok" });
    expect(snapshot.prepare("SELECT key FROM apiKeys").get().key).toBe("synthetic-client-key");
    expect(snapshot.prepare("SELECT tokens,cost FROM usageHistory").get()).toMatchObject({ tokens: '{"prompt_tokens":12}', cost: 0.04 });
    snapshot.close();
    await closeDb();
    await getAdapter();
    expect(fs.readdirSync(path.join(directory, "db", "backups"))).toEqual(backups);
  });

  it("upgrades committed legacy WAL data and preserves a complete independently readable rollback database", async () => {
    const { SCHEMA_VERSION } = await import("@/lib/db/schema.js");
    const { latestVersion } = await import("@/lib/db/migrations/index.js");
    const old = await previousDatabase("2");
    const dbDirectory = path.join(directory, "db");
    const rawDetails = '{ "request": {"fixture":"old-wal"}, "response": {"text":"retained"} }';
    try {
      old.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA user_version=19;
        CREATE INDEX synthetic_request_index ON requestDetails(provider DESC);
        CREATE TRIGGER synthetic_request_trigger AFTER DELETE ON requestDetails BEGIN SELECT 1; END;`);
      // The declarative schema already claims to be current while the versioned
      // migration is pending. This should still require a backup.
      old.prepare("UPDATE _meta SET value=? WHERE key='backupSchemaVersion'").run(String(SCHEMA_VERSION));
      old.prepare("INSERT INTO requestDetails(id,timestamp,provider,data) VALUES(?,?,?,?)").run("retained-wal", "2026-01-01T00:00:00Z", "openai", rawDetails);
      expect(fs.statSync(path.join(dbDirectory, "data.sqlite-wal")).size).toBeGreaterThan(32);

      const { getAdapter, closeDb } = await import("@/lib/db/driver.js");
      const upgraded = await getAdapter();
      if (process.versions.bun) expect(upgraded.driver).toBe("bun:sqlite");
      expect(upgraded.get("SELECT value FROM _meta WHERE key='schemaVersion'").value).toBe(String(latestVersion()));
      expect(upgraded.get("SELECT data FROM requestDetails WHERE id='retained-wal'").data).toBe(rawDetails);

      const backupRoot = path.join(dbDirectory, "backups");
      const [generation] = fs.readdirSync(backupRoot);
      expect(fs.readdirSync(path.join(backupRoot, generation)).sort()).toEqual([".complete.json", "data.sqlite"]);
      const rollback = path.join(directory, "rollback.sqlite");
      fs.copyFileSync(path.join(backupRoot, generation, "data.sqlite"), rollback);
      const restored = new Database(rollback, { readonly: true, create: false });
      try {
        expect(restored.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
        expect(restored.prepare("PRAGMA user_version").get()).toEqual({ user_version: 19 });
        expect(restored.prepare("SELECT value FROM _meta WHERE key='schemaVersion'").get().value).toBe("2");
        expect(restored.prepare("SELECT key FROM apiKeys").get().key).toBe("synthetic-client-key");
        expect(restored.prepare("SELECT data FROM requestDetails WHERE id='retained-wal'").get().data).toBe(rawDetails);
        expect(restored.prepare("SELECT name FROM sqlite_schema WHERE name GLOB 'synthetic_request_*' ORDER BY name").all()).toEqual([
          { name: "synthetic_request_index" }, { name: "synthetic_request_trigger" },
        ]);
      } finally { restored.close(); }
      await closeDb();
    } finally { old.close(); }
  });

  it("keeps unstamped SQLite authoritative over unrelated legacy JSON", async () => {
    const old = await previousDatabase();
    old.exec("DROP TABLE _meta");
    old.prepare("INSERT INTO settings(id,data) VALUES(1,?)").run('{"source":"sqlite"}');
    old.close();
    fs.writeFileSync(path.join(directory, "db.json"), '{"settings":{"source":"obsolete-json"}}');
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    expect(JSON.parse(db.get("SELECT data FROM settings WHERE id=1").data)).toEqual({ source: "sqlite" });
    expect(db.get("SELECT key FROM apiKeys").key).toBe("synthetic-client-key");
    const backups = path.join(directory, "db", "backups");
    expect(fs.readdirSync(backups)).toEqual([expect.stringMatching(/^schema-0-to-/)]);
    expect(fs.existsSync(path.join(directory, "db", ".migrated-from-json"))).toBe(false);
  });

  it("backs up and repairs a current stamp when a known table column or index is missing", async () => {
    const { getAdapter, closeDb } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    await closeDb();
    const file = path.join(directory, "db", "data.sqlite");
    const previous = new Database(file);
    previous.exec("DROP INDEX idx_pc_provider_auth_name; ALTER TABLE providerConnections DROP COLUMN name");
    previous.prepare("INSERT INTO providerConnections(id,provider,authType,data,createdAt,updatedAt) VALUES(?,?,?,?,?,?)")
      .run("retained-id", "openai", "apikey", '{"apiKey":"synthetic-preserved"}', "2026-12-01", "2026-12-01");
    previous.close();
    const reopened = await getAdapter();
    expect(reopened).not.toBe(db);
    expect(reopened.get("SELECT name, data FROM providerConnections")).toEqual({ name: null, data: '{"apiKey":"synthetic-preserved"}' });
    expect(reopened.all("PRAGMA index_list(providerConnections)").map(row => row.name)).toContain("idx_pc_provider_auth_name");
    const backupRoot = path.join(directory, "db", "backups");
    const [generation] = fs.readdirSync(backupRoot);
    const backup = new Database(path.join(backupRoot, generation, "data.sqlite"), { readonly: true, create: false });
    try {
      expect(backup.prepare("PRAGMA table_info(providerConnections)").all().map(row => row.name)).not.toContain("name");
      expect(backup.prepare("SELECT data FROM providerConnections").get().data).toBe('{"apiKey":"synthetic-preserved"}');
    } finally { backup.close(); }
  });

  it.each(["accessRestricted", "tokenLimit"])("keeps an unsupported active SQLite key policy (%s) in the original and backup", async policy => {
    const old = await previousDatabase("1");
    old.exec(`ALTER TABLE apiKeys ADD COLUMN ${policy} INTEGER DEFAULT 0`);
    old.exec(`UPDATE apiKeys SET ${policy} = 1 WHERE id = 'retained-client'`);
    old.close();
    const { getAdapter } = await import("@/lib/db/driver.js");
    await expect(getAdapter()).rejects.toMatchObject({ code: "DB_LEGACY_KEY_POLICY_UNSUPPORTED" });
    const backupRoot = path.join(directory, "db", "backups");
    const [generation] = fs.readdirSync(backupRoot);
    for (const file of [path.join(directory, "db", "data.sqlite"), path.join(backupRoot, generation, "data.sqlite")]) {
      const check = new Database(file, { readonly: true, create: false });
      try {
        expect(check.prepare(`SELECT ${policy} AS policy, key, isActive FROM apiKeys`).get()).toEqual({
          policy: 1, key: "synthetic-client-key", isActive: 1,
        });
        expect(check.prepare("SELECT value FROM _meta WHERE key='schemaVersion'").get().value).toBe("1");
      } finally { check.close(); }
    }

    const repaired = new Database(path.join(directory, "db", "data.sqlite"));
    try { repaired.exec("UPDATE apiKeys SET isActive = 0 WHERE id = 'retained-client'"); }
    finally { repaired.close(); }
    expect((await getAdapter()).get("SELECT isActive FROM apiKeys")).toEqual({ isActive: 0 });
  });

  it("keeps forward-version database stamps and data intact when an older binary starts", async () => {
    const old = await previousDatabase("99");
    old.close();
    const { getAdapter } = await import("@/lib/db/driver.js");
    await expect(getAdapter()).rejects.toMatchObject({ code: "DB_SCHEMA_TOO_NEW" });
    const database = new Database(path.join(directory, "db", "data.sqlite"), { readonly: true, create: false });
    try {
      expect(database.prepare("SELECT value FROM _meta WHERE key='schemaVersion'").get().value).toBe("99");
      expect(database.prepare("SELECT key FROM apiKeys").get().key).toBe("synthetic-client-key");
    } finally { database.close(); }
    expect(fs.readdirSync(path.join(directory, "db", "backups"))).toEqual([]);
  });

  it("does not count or load the whole account pool when inserting a named API-key connection", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const { createProviderConnection } = await import("@/lib/db/repos/connectionsRepo.js");
    const db = await getAdapter();
    const queries = vi.spyOn(db, "get");
    const rows = vi.spyOn(db, "all");
    for (let i = 0; i < 25; i++) await createProviderConnection({ provider: "openai", authType: "apikey", name: `Synthetic ${i}`, apiKey: `synthetic-key-${i}` });
    expect(queries.mock.calls.filter(([sql]) => /COUNT\(\*\).*providerConnections/i.test(sql))).toHaveLength(0);
    expect(rows.mock.calls.filter(([sql]) => /^SELECT \* FROM providerConnections WHERE provider = \?$/.test(sql))).toHaveLength(0);
    expect(db.get("SELECT COUNT(*) AS n FROM providerConnections").n).toBe(25);
  });
});
