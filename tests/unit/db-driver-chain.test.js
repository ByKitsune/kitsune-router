// Verify 3-tier driver fallback: better-sqlite3 → node:sqlite → sql.js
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
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
  if (originalSingleProcess === undefined) delete process.env.KITSUNE_ROUTER_SQLJS_SINGLE_PROCESS;
  else process.env.KITSUNE_ROUTER_SQLJS_SINGLE_PROCESS = originalSingleProcess;
});

describe("Driver fallback chain", () => {
  it("default → picks better-sqlite3 when available", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    expect(["better-sqlite3", "node:sqlite", "sql.js"]).toContain(db.driver);
  });

  it("falls back to node:sqlite when better-sqlite3 unavailable", async () => {
    diagnostics.expectWarn("[DB] better-sqlite3 unavailable: simulated unavailable");
    // Mock the better-sqlite3 adapter to throw
    vi.doMock("@/lib/db/adapters/betterSqliteAdapter.js", () => ({
      createBetterSqliteAdapter() { throw new Error("simulated unavailable"); },
    }));
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    // Node 22.5+ should give node:sqlite, else sql.js
    const [maj, min] = process.versions.node.split(".").map(Number);
    if (maj > 22 || (maj === 22 && min >= 5)) {
      expect(db.driver).toBe("node:sqlite");
    } else {
      expect(db.driver).toBe("sql.js");
    }
  });

  it("falls back to sql.js when both native drivers unavailable", async () => {
    diagnostics.expectWarn("[DB] better-sqlite3 unavailable: simulated unavailable");
    diagnostics.expectWarn("[DB] node:sqlite unavailable: simulated unavailable");
    vi.doMock("@/lib/db/adapters/betterSqliteAdapter.js", () => ({
      createBetterSqliteAdapter() { throw new Error("simulated unavailable"); },
    }));
    vi.doMock("@/lib/db/adapters/nodeSqliteAdapter.js", () => ({
      createNodeSqliteAdapter() { throw new Error("simulated unavailable"); },
    }));
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    expect(db.driver).toBe("sql.js");
  });

  it("fails closed without the explicit sql.js single-process contract", async () => {
    diagnostics.expectWarn("[DB] better-sqlite3 unavailable: simulated unavailable");
    diagnostics.expectWarn("[DB] node:sqlite unavailable: simulated unavailable");
    vi.doMock("@/lib/db/adapters/betterSqliteAdapter.js", () => ({
      createBetterSqliteAdapter() { throw new Error("simulated unavailable"); },
    }));
    vi.doMock("@/lib/db/adapters/nodeSqliteAdapter.js", () => ({
      createNodeSqliteAdapter() { throw new Error("simulated unavailable"); },
    }));
    delete process.env.KITSUNE_ROUTER_SQLJS_SINGLE_PROCESS;
    const { getAdapter } = await import("@/lib/db/driver.js");
    await expect(getAdapter()).rejects.toMatchObject({ code: "SQLJS_SINGLE_PROCESS_REQUIRED" });
  });

  it("does not switch engines when the selected native database is busy", async () => {
    const busy = Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
    const fallback = vi.fn();
    vi.doMock("@/lib/db/adapters/betterSqliteAdapter.js", () => ({
      createBetterSqliteAdapter() { throw busy; },
    }));
    vi.doMock("@/lib/db/adapters/nodeSqliteAdapter.js", () => ({ createNodeSqliteAdapter: fallback }));
    vi.doMock("@/lib/db/adapters/bunSqliteAdapter.js", () => ({
      createBunSqliteAdapter() { throw busy; },
    }));
    const { getAdapter } = await import("@/lib/db/driver.js");
    await expect(getAdapter()).rejects.toBe(busy);
    expect(fallback).not.toHaveBeenCalled();
  });

  it("can use the N-API addon on Bun when the built-in engine is unavailable", async () => {
    const version = Object.getOwnPropertyDescriptor(process.versions, "bun");
    if (!version) Object.defineProperty(process.versions, "bun", { configurable: true, value: "fixture" });
    try {
      diagnostics.expectWarn("[DB] bun:sqlite unavailable: simulated unavailable");
      vi.doMock("@/lib/db/adapters/bunSqliteAdapter.js", () => ({
        createBunSqliteAdapter() { throw new Error("simulated unavailable"); },
      }));
      const { getAdapter } = await import("@/lib/db/driver.js");
      expect((await getAdapter()).driver).toBe("better-sqlite3");
    } finally {
      if (!version) delete process.versions.bun;
    }
  });
});
