// Verify the pure-Bun driver selection: bun:sqlite is the only engine, and
// startup fails closed when it is unavailable instead of switching engines.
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

function unavailable() {
  throw new Error("simulated unavailable");
}

function mockBunSqliteUnavailable() {
  vi.doMock("@/lib/db/adapters/bunSqliteAdapter.js", () => ({ createBunSqliteAdapter: unavailable }));
}

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "kitsunerouter-chain-"));
  process.env.DATA_DIR = tempDir;
  delete global._dbAdapter;
  vi.resetModules();
});

afterEach(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  vi.doUnmock("@/lib/db/adapters/bunSqliteAdapter.js");
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("Driver selection (pure Bun)", () => {
  it("uses bun:sqlite", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    expect(db.driver).toBe("bun:sqlite");
  });

  it("does not switch engines when the database is busy", async () => {
    const busy = Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
    vi.doMock("@/lib/db/adapters/bunSqliteAdapter.js", () => ({
      createBunSqliteAdapter: () => { throw busy; },
    }));
    const { getAdapter } = await import("@/lib/db/driver.js");
    await expect(getAdapter()).rejects.toBe(busy);
  });

  it("fails closed when built-in SQLite is unavailable", async () => {
    mockBunSqliteUnavailable();
    const { getAdapter } = await import("@/lib/db/driver.js");
    await expect(getAdapter()).rejects.toMatchObject({
      code: "BUN_SQLITE_UNAVAILABLE",
      cause: { message: "simulated unavailable" },
    });
  });
});
