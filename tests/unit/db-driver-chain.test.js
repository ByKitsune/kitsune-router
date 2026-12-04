// Verify the native and SQL.js fallback order on Bun and Node.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { captureExpectedDiagnostics } from "../helpers/expectedDiagnostics.js";

let diagnostics;
beforeEach(() => { diagnostics = captureExpectedDiagnostics(); });
afterEach(() => { diagnostics.verify(); });

let tempDir;
const originalDataDir = process.env.DATA_DIR;
const originalSingleProcess = process.env.KITSUNE_ROUTER_SQLJS_SINGLE_PROCESS;
const isBun = Boolean(process.versions.bun);

function unavailable() {
  throw new Error("simulated unavailable");
}

function mockBetterSqliteUnavailable() {
  diagnostics.expectWarn("[DB] better-sqlite3 unavailable: simulated unavailable");
  vi.doMock("@/lib/db/adapters/betterSqliteAdapter.js", () => ({ createBetterSqliteAdapter: unavailable }));
}

function mockBunSqliteUnavailable() {
  vi.doMock("@/lib/db/adapters/bunSqliteAdapter.js", () => ({ createBunSqliteAdapter: unavailable }));
}

function mockNativeDriversUnavailable() {
  mockBetterSqliteUnavailable();
  diagnostics.expectWarn("[DB] node:sqlite unavailable: simulated unavailable");
  vi.doMock("@/lib/db/adapters/nodeSqliteAdapter.js", () => ({ createNodeSqliteAdapter: unavailable }));
}

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "kitsunerouter-chain-"));
  process.env.DATA_DIR = tempDir;
  process.env.KITSUNE_ROUTER_SQLJS_SINGLE_PROCESS = "true";
  delete global._dbAdapter;
  vi.resetModules();
});

afterEach(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  vi.doUnmock("@/lib/db/adapters/betterSqliteAdapter.js");
  vi.doUnmock("@/lib/db/adapters/nodeSqliteAdapter.js");
  vi.doUnmock("@/lib/db/adapters/bunSqliteAdapter.js");
  vi.doUnmock("@/lib/db/adapters/sqljsAdapter.js");
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
  if (originalSingleProcess === undefined) delete process.env.KITSUNE_ROUTER_SQLJS_SINGLE_PROCESS;
  else process.env.KITSUNE_ROUTER_SQLJS_SINGLE_PROCESS = originalSingleProcess;
});

describe("Driver fallback chain", () => {
  it("defaults to bun:sqlite on Bun and better-sqlite3 on Node", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    expect(db.driver).toBe(isBun ? "bun:sqlite" : "better-sqlite3");
  });

  it.skipIf(isBun)("falls back to node:sqlite when better-sqlite3 is unavailable on Node", async () => {
    mockBetterSqliteUnavailable();
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    expect(db.driver).toBe("node:sqlite");
  });

  it.skipIf(isBun)("falls back to sql.js on Node when both native drivers are unavailable", async () => {
    mockNativeDriversUnavailable();
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    expect(db.driver).toBe("sql.js");
  });

  it.skipIf(isBun)("fails closed on Node without the explicit sql.js single-process contract", async () => {
    mockNativeDriversUnavailable();
    delete process.env.KITSUNE_ROUTER_SQLJS_SINGLE_PROCESS;
    const { getAdapter } = await import("@/lib/db/driver.js");
    await expect(getAdapter()).rejects.toMatchObject({ code: "SQLJS_SINGLE_PROCESS_REQUIRED" });
  });

  it("does not switch engines when the selected native database is busy", async () => {
    const busy = Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
    const rejectBusy = () => { throw busy; };
    const fallback = vi.fn();
    vi.doMock("@/lib/db/adapters/betterSqliteAdapter.js", () => ({
      createBetterSqliteAdapter: isBun ? fallback : rejectBusy,
    }));
    vi.doMock("@/lib/db/adapters/nodeSqliteAdapter.js", () => ({ createNodeSqliteAdapter: fallback }));
    vi.doMock("@/lib/db/adapters/bunSqliteAdapter.js", () => ({
      createBunSqliteAdapter: isBun ? rejectBusy : fallback,
    }));
    const { getAdapter } = await import("@/lib/db/driver.js");
    await expect(getAdapter()).rejects.toBe(busy);
    expect(fallback).not.toHaveBeenCalled();
  });

  it("stops Bun startup when built-in SQLite is unavailable without trying other engines", async () => {
    const version = Object.getOwnPropertyDescriptor(process.versions, "bun");
    if (!version) Object.defineProperty(process.versions, "bun", { configurable: true, value: "fixture" });
    try {
      mockBunSqliteUnavailable();
      const fallback = vi.fn();
      vi.doMock("@/lib/db/adapters/betterSqliteAdapter.js", () => ({ createBetterSqliteAdapter: fallback }));
      vi.doMock("@/lib/db/adapters/nodeSqliteAdapter.js", () => ({ createNodeSqliteAdapter: fallback }));
      vi.doMock("@/lib/db/adapters/sqljsAdapter.js", () => ({ createSqlJsAdapter: fallback }));
      const { getAdapter } = await import("@/lib/db/driver.js");
      await expect(getAdapter()).rejects.toMatchObject({
        code: "BUN_SQLITE_UNAVAILABLE",
        cause: { message: "simulated unavailable" },
      });
      expect(fallback).not.toHaveBeenCalled();
    } finally {
      if (!version) delete process.versions.bun;
    }
  });
});
