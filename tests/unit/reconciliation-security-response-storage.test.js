import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureExpectedDiagnostics } from "../helpers/expectedDiagnostics.js";

let diagnostics;
beforeEach(() => { diagnostics = captureExpectedDiagnostics(); });
afterEach(() => { diagnostics.verify(); });
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";

const shutdownEvents = ["beforeExit", "exit", "SIGINT", "SIGTERM"];
let root;
let previousListeners;
let adapters;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(tmpdir(), "reconciliation-security-response-storage-"));
  previousListeners = new Map(shutdownEvents.map(event => [event, process.rawListeners(event)]));
  vi.stubEnv("HOME", path.join(root, "home"));
  vi.stubEnv("DATA_DIR", path.join(root, "data"));
  fs.mkdirSync(process.env.HOME, { mode: 0o700 });
  adapters = [];
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-21T12:00:00Z"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  try {
    for (const adapter of adapters) await adapter.close();
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
    for (const event of shutdownEvents) {
      for (const listener of process.rawListeners(event)) {
        if (!previousListeners.get(event).includes(listener)) process.removeListener(event, listener);
      }
    }
    vi.unstubAllEnvs();
    vi.resetModules();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

async function sqlJs() {
  const { createSqlJsAdapter } = await import("@/lib/db/adapters/sqljsAdapter.js");
  const file = path.join(root, "state.sqlite");
  const adapter = await createSqlJsAdapter(file);
  adapters.push(adapter);
  return { adapter, file };
}

describe.skipIf(process.platform === "win32")("sql.js private atomic replacement", () => {
  it("creates owner-only replacement files before any bytes are written and keeps them private after rename", async () => {
    const { adapter, file } = await sqlJs();
    const write = fs.writeFileSync;
    const observedModes = [];
    vi.spyOn(fs, "writeFileSync").mockImplementation((target, ...args) => {
      if (typeof target === "number") observedModes.push(fs.fstatSync(target).mode & 0o777);
      return write(target, ...args);
    });
    adapter.exec("CREATE TABLE synthetic_state(value TEXT)");
    adapter.run("INSERT INTO synthetic_state VALUES (?)", ["synthetic-secret-state"]);
    await vi.advanceTimersByTimeAsync(100);
    expect(observedModes).toEqual([0o600]);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    adapter.run("INSERT INTO synthetic_state VALUES (?)", ["synthetic-secret-second"]);
    await vi.advanceTimersByTimeAsync(100);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const check = new DatabaseSync(file, { readOnly: true });
    try {
      expect(check.prepare("SELECT value FROM synthetic_state").all()).toEqual([
        { value: "synthetic-secret-state" }, { value: "synthetic-secret-second" },
      ]);
    } finally {
      check.close();
    }
  });

  it("refuses a pre-existing temporary symlink without truncating its target or deleting the link", async () => {
    const { adapter, file } = await sqlJs();
    const target = path.join(root, "sentinel");
    fs.writeFileSync(target, "synthetic-sentinel");
    const collision = path.join(root, `.state.sqlite.tmp-${process.pid}-0`);
    fs.symlinkSync(target, collision);
    diagnostics.expectError("[sqljs] save failed:", expect.objectContaining({ code: "EEXIST", path: collision }));
    adapter.exec("CREATE TABLE synthetic_state(value TEXT)");
    await vi.advanceTimersByTimeAsync(100);
    expect(fs.readFileSync(target, "utf8") === "synthetic-sentinel").toBe(true);
    expect(fs.lstatSync(collision).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("preserves the prior persisted image if a replacement write fails", async () => {
    const { adapter, file } = await sqlJs();
    adapter.exec("CREATE TABLE synthetic_state(value TEXT)");
    adapter.run("INSERT INTO synthetic_state VALUES (?)", ["synthetic-old-value"]);
    await vi.advanceTimersByTimeAsync(100);
    const before = fs.readFileSync(file);
    const write = fs.writeFileSync;
    diagnostics.expectError("[sqljs] save failed:", expect.objectContaining({ code: "ENOSPC", message: "synthetic disk failure" }));
    const failing = vi.spyOn(fs, "writeFileSync").mockImplementation((target, ...args) => {
      if (typeof target === "number") throw Object.assign(new Error("synthetic disk failure"), { code: "ENOSPC" });
      return write(target, ...args);
    });
    adapter.run("INSERT INTO synthetic_state VALUES (?)", ["synthetic-new-value"]);
    await vi.advanceTimersByTimeAsync(100);
    expect(fs.readFileSync(file)).toEqual(before);
    expect(fs.readdirSync(root).filter(name => name.includes(".tmp-"))).toEqual([]);
    expect(() => adapter.flushDurable()).toThrow("synthetic disk failure");
    expect(fs.readFileSync(file)).toEqual(before);
    expect(fs.readdirSync(root).filter(name => name.includes(".tmp-"))).toEqual([]);
    failing.mockRestore();
  });

  it("does not publish when a filesystem fails to apply private replacement permissions", async () => {
    const { adapter, file } = await sqlJs();
    diagnostics.expectError("[sqljs] save failed:", expect.objectContaining({ message: "synthetic permission failure" }));
    const failing = vi.spyOn(fs, "fchmodSync").mockImplementation(() => { throw new Error("synthetic permission failure"); });
    try {
      adapter.exec("CREATE TABLE synthetic_state(value TEXT)");
      await vi.advanceTimersByTimeAsync(100);
      expect(fs.existsSync(file)).toBe(false);
      expect(fs.readdirSync(root).filter(name => name.includes(".tmp-"))).toEqual([]);
      expect(() => adapter.flushDurable()).toThrow("synthetic permission failure");
      expect(fs.existsSync(file)).toBe(false);
      expect(fs.readdirSync(root).filter(name => name.includes(".tmp-"))).toEqual([]);
    } finally {
      failing.mockRestore();
    }
  });
});

async function nativeMigrationFixture() {
  const { ensureDirs, DATA_FILE, BACKUPS_DIR } = await import("@/lib/db/paths.js");
  ensureDirs();
  const { createNodeSqliteAdapter } = await import("@/lib/db/adapters/nodeSqliteAdapter.js");
  const adapter = await createNodeSqliteAdapter(DATA_FILE);
  adapters.push(adapter);
  return { adapter, file: DATA_FILE, backups: BACKUPS_DIR };
}

async function seedVersionOneSchema(adapter) {
  const { TABLES, buildCreateTableSql } = await import("@/lib/db/schema.js");
  for (const [name, definition] of Object.entries(TABLES)) {
    if (["connectionRuntime", "usageOutbox"].includes(name)) continue;
    const columns = { ...definition.columns };
    if (name === "usageHistory") {
      delete columns.eventId;
      delete columns.ttftMs;
      delete columns.totalMs;
    }
    adapter.exec(buildCreateTableSql(name, { ...definition, columns }));
    for (const index of definition.indexes || []) adapter.exec(index);
  }
}

describe.skipIf(process.platform === "win32")("migration backup permissions and integrity", () => {
  it("publishes legacy JSON backups as private files without changing source bytes", async () => {
    fs.mkdirSync(process.env.DATA_DIR, { recursive: true, mode: 0o700 });
    const source = path.join(process.env.DATA_DIR, "db.json");
    const bytes = JSON.stringify({ settings: { mitmSudoEncrypted: "synthetic-secret-legacy" } });
    fs.writeFileSync(source, bytes, { mode: 0o644 });
    const { adapter, backups } = await nativeMigrationFixture();
    const { runMigrationOnce } = await import("@/lib/db/migrate.js");
    await runMigrationOnce(adapter);
    const directories = fs.readdirSync(backups);
    expect(directories).toHaveLength(1);
    const file = path.join(backups, directories[0], "db.json");
    expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(file, "utf8")).toBe(bytes);
    expect(fs.readFileSync(source, "utf8")).toBe(bytes);
  });

  it("takes a private SQLite safety backup before schema synchronization", async () => {
    const { adapter, backups } = await nativeMigrationFixture();
    await seedVersionOneSchema(adapter);
    adapter.run("INSERT INTO _meta VALUES (?, ?)", ["backupSchemaVersion", "1"]);
    adapter.run("INSERT INTO _meta VALUES (?, ?)", ["schemaVersion", "1"]);
    adapter.run("INSERT INTO settings VALUES (?, ?)", [1, '{"synthetic":"preserved"}']);
    const { runMigrationOnce } = await import("@/lib/db/migrate.js");
    await runMigrationOnce(adapter);
    const directories = fs.readdirSync(backups);
    expect(directories).toHaveLength(1);
    const file = path.join(backups, directories[0], "data.sqlite");
    expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const check = new DatabaseSync(file, { readOnly: true });
    try {
      expect(check.prepare("SELECT data FROM settings WHERE id = 1").get().data).toBe('{"synthetic":"preserved"}');
      expect(check.prepare("PRAGMA table_info(usageHistory)").all().map(column => column.name)).not.toContain("eventId");
      expect(check.prepare("SELECT value FROM _meta WHERE key='schemaVersion'").get().value).toBe("1");
    } finally {
      check.close();
    }
  });

  it("leaves the old database unchanged when snapshot verification fails and allows a safe retry", async () => {
    const { adapter, backups } = await nativeMigrationFixture();
    await seedVersionOneSchema(adapter);
    adapter.run("INSERT INTO _meta VALUES (?, ?)", ["backupSchemaVersion", "1"]);
    adapter.run("INSERT INTO _meta VALUES (?, ?)", ["schemaVersion", "1"]);
    const { runMigrationOnce } = await import("@/lib/db/migrate.js");
    const all = adapter.all.bind(adapter);
    const failedCheck = vi.spyOn(adapter, "all").mockImplementation(sql => {
      return sql === "PRAGMA migration_backup.integrity_check" ? [{ integrity_check: "synthetic integrity failure" }] : all(sql);
    });

    await expect(runMigrationOnce(adapter)).rejects.toMatchObject({ code: "DB_SCHEMA_BACKUP_FAILED" });
    expect(fs.readdirSync(backups)).toEqual([]);
    expect(adapter.get("SELECT value FROM _meta WHERE key='schemaVersion'").value).toBe("1");
    expect(adapter.all("PRAGMA table_info(usageHistory)").map(column => column.name)).not.toContain("eventId");
    failedCheck.mockRestore();
    await expect(runMigrationOnce(adapter)).resolves.toBeUndefined();
    expect(fs.readdirSync(backups)).toHaveLength(1);
    expect(adapter.all("PRAGMA table_info(usageHistory)").map(column => column.name)).toContain("eventId");
  });

  it("checks the backup is current under the migration write lock when another connection commits", async () => {
    const { adapter, file } = await nativeMigrationFixture();
    await seedVersionOneSchema(adapter);
    adapter.run("INSERT INTO _meta VALUES (?, ?)", ["backupSchemaVersion", "1"]);
    adapter.run("INSERT INTO _meta VALUES (?, ?)", ["schemaVersion", "1"]);
    adapter.run("INSERT INTO settings VALUES (?, ?)", [1, '{"writer":"earlier"}']);
    const writer = new DatabaseSync(file);
    const all = adapter.all.bind(adapter);
    const duringCheck = vi.spyOn(adapter, "all").mockImplementation(sql => {
      if (sql === "PRAGMA migration_backup.integrity_check") {
        writer.prepare("UPDATE settings SET data=? WHERE id=1").run('{"writer":"later"}');
      }
      return all(sql);
    });
    try {
      const { runMigrationOnce } = await import("@/lib/db/migrate.js");
      await expect(runMigrationOnce(adapter)).rejects.toMatchObject({ code: "DB_MIGRATION_SOURCE_CHANGED" });
      expect(adapter.get("SELECT value FROM _meta WHERE key='schemaVersion'").value).toBe("1");
      expect(adapter.get("SELECT data FROM settings WHERE id=1").data).toBe('{"writer":"later"}');
      duringCheck.mockRestore();
      await expect(runMigrationOnce(adapter)).resolves.toBeUndefined();
      expect(adapter.get("SELECT data FROM settings WHERE id=1").data).toBe('{"writer":"later"}');
    } finally { writer.close(); }
  });

  it("rolls the schema and version stamps back when an established database cannot add a required index", async () => {
    const { adapter } = await nativeMigrationFixture();
    await seedVersionOneSchema(adapter);
    adapter.exec("DROP INDEX idx_pc_provider_auth_name");
    adapter.run("INSERT INTO _meta VALUES (?, ?)", ["backupSchemaVersion", "1"]);
    adapter.run("INSERT INTO _meta VALUES (?, ?)", ["schemaVersion", "1"]);
    const { runMigrationOnce } = await import("@/lib/db/migrate.js");
    const exec = adapter.exec.bind(adapter);
    const failure = vi.spyOn(adapter, "exec").mockImplementation(sql => {
      if (sql.includes("CREATE INDEX IF NOT EXISTS idx_pc_provider_auth_name")) throw new Error("synthetic index failure");
      return exec(sql);
    });
    await expect(runMigrationOnce(adapter)).rejects.toThrow("synthetic index failure");
    expect(adapter.all("SELECT key, value FROM _meta ORDER BY key")).toEqual([
      { key: "backupSchemaVersion", value: "1" },
      { key: "schemaVersion", value: "1" },
    ]);
    expect(adapter.all("PRAGMA table_info(usageHistory)").map(column => column.name)).not.toContain("eventId");
    failure.mockRestore();

    await expect(runMigrationOnce(adapter)).resolves.toBeUndefined();
    expect(adapter.all("PRAGMA index_list(providerConnections)").map(index => index.name)).toContain("idx_pc_provider_auth_name");
  });

  it("does not overwrite an existing SQLite backup with the same timestamp", async () => {
    const { adapter } = await nativeMigrationFixture();
    await seedVersionOneSchema(adapter);
    adapter.run("INSERT INTO _meta VALUES (?, ?)", ["backupSchemaVersion", "1"]);
    adapter.run("INSERT INTO _meta VALUES (?, ?)", ["schemaVersion", "1"]);
    const { makeBackupDir } = await import("@/lib/db/backup.js");
    const { SCHEMA_VERSION } = await import("@/lib/db/schema.js");
    const backupDir = makeBackupDir(`schema-1-to-${SCHEMA_VERSION}`);
    const backup = path.join(backupDir, "data.sqlite");
    fs.writeFileSync(backup, "synthetic-prior-backup");
    const { runMigrationOnce } = await import("@/lib/db/migrate.js");
    await expect(runMigrationOnce(adapter)).rejects.toMatchObject({ code: "DB_SCHEMA_BACKUP_FAILED" });
    expect(fs.readFileSync(backup, "utf8")).toBe("synthetic-prior-backup");
    expect(adapter.get("SELECT value FROM _meta WHERE key='schemaVersion'").value).toBe("1");
    expect(adapter.all("PRAGMA table_info(usageHistory)").map(column => column.name)).not.toContain("eventId");
  });

  it("does not overwrite an existing legacy backup before import", async () => {
    fs.mkdirSync(process.env.DATA_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(process.env.DATA_DIR, "db.json"), JSON.stringify({ settings: { requireLogin: true } }));
    const { adapter } = await nativeMigrationFixture();
    const { makeBackupDir } = await import("@/lib/db/backup.js");
    const backupDir = makeBackupDir("migrate-from-json");
    const backup = path.join(backupDir, "db.json");
    fs.writeFileSync(backup, "synthetic-prior-legacy-backup");
    const { runMigrationOnce } = await import("@/lib/db/migrate.js");
    await expect(runMigrationOnce(adapter)).rejects.toThrow(/backup.*exist|overwrite/i);
    expect(fs.readFileSync(backup, "utf8")).toBe("synthetic-prior-legacy-backup");
  });

  it("verifies a host backup before SQL.js schema synchronization", async () => {
    const { ensureDirs, DATA_FILE, BACKUPS_DIR } = await import("@/lib/db/paths.js");
    ensureDirs();
    const { createSqlJsAdapter } = await import("@/lib/db/adapters/sqljsAdapter.js");
    const adapter = await createSqlJsAdapter(DATA_FILE);
    adapters.push(adapter);
    await seedVersionOneSchema(adapter);
    adapter.run("INSERT INTO _meta VALUES (?, ?)", ["backupSchemaVersion", "1"]);
    adapter.run("INSERT INTO _meta VALUES (?, ?)", ["schemaVersion", "1"]);
    adapter.run("INSERT INTO settings VALUES (?, ?)", [1, '{"synthetic":"preserved"}']);
    const { runMigrationOnce } = await import("@/lib/db/migrate.js");
    await expect(runMigrationOnce(adapter)).resolves.toBeUndefined();
    expect(adapter.get("SELECT data FROM settings WHERE id = 1").data).toBe('{"synthetic":"preserved"}');
    expect(adapter.all("SELECT name FROM sqlite_master WHERE type = 'table'").map(row => row.name)).toContain("usageHistory");
    const [backupDir] = fs.readdirSync(BACKUPS_DIR);
    const snapshot = new DatabaseSync(path.join(BACKUPS_DIR, backupDir, "data.sqlite"), { readOnly: true });
    try {
      expect(snapshot.prepare("SELECT value FROM _meta WHERE key='schemaVersion'").get().value).toBe("1");
      expect(snapshot.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    } finally { snapshot.close(); }
  });

  it("flushes the SQL.js import before writing the one-time marker", async () => {
    const { ensureDirs, DATA_FILE, DB_DIR } = await import("@/lib/db/paths.js");
    ensureDirs();
    fs.writeFileSync(path.join(process.env.DATA_DIR, "db.json"), '{"settings":{"synthetic":"flushed"}}');
    const { createSqlJsAdapter } = await import("@/lib/db/adapters/sqljsAdapter.js");
    const adapter = await createSqlJsAdapter(DATA_FILE);
    adapters.push(adapter);
    const { runMigrationOnce } = await import("@/lib/db/migrate.js");
    await runMigrationOnce(adapter);
    expect(fs.existsSync(path.join(DB_DIR, ".migrated-from-json"))).toBe(true);
    const persisted = new DatabaseSync(DATA_FILE, { readOnly: true });
    try {
      expect(persisted.prepare("SELECT data FROM settings WHERE id=1").get().data).toBe('{"synthetic":"flushed"}');
    } finally { persisted.close(); }
  });

  it("fails before schema changes when a backup cannot be made owner-only", async () => {
    const { adapter } = await nativeMigrationFixture();
    adapter.exec("CREATE TABLE _meta(key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE settings(id INTEGER PRIMARY KEY, data TEXT NOT NULL)");
    adapter.run("INSERT INTO _meta VALUES (?, ?)", ["backupSchemaVersion", "1"]);
    adapter.run("INSERT INTO _meta VALUES (?, ?)", ["schemaVersion", "1"]);
    const open = fs.openSync;
    const backupFds = new Set();
    vi.spyOn(fs, "openSync").mockImplementation((file, ...args) => {
      const fd = open(file, ...args);
      if (String(file).includes(`${path.sep}backups${path.sep}`)) backupFds.add(fd);
      return fd;
    });
    const chmod = fs.fchmodSync;
    vi.spyOn(fs, "fchmodSync").mockImplementation((fd, mode) => {
      if (backupFds.has(fd)) throw new Error("synthetic backup permission failure");
      return chmod(fd, mode);
    });
    const { runMigrationOnce } = await import("@/lib/db/migrate.js");
    await expect(runMigrationOnce(adapter)).rejects.toMatchObject({ code: "DB_BACKUP_PERMISSIONS" });
    expect(adapter.all("SELECT name FROM sqlite_master WHERE type = 'table'").map(row => row.name)).toEqual(["_meta", "settings"]);
  });
});
