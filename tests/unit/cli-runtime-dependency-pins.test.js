import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

// Pure-Bun runtime provisioning: SQLite is the built-in bun:sqlite driver, so
// ensureSqliteRuntime must never install packages or mutate runtime state.
const tempDirs = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function runtimeProvisioning({ runtime } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "kitsune-router-runtime-pins-"));
  tempDirs.push(dataDir);
  const fixtureModule = { exports: {} };
  const calls = [];
  const filename = new URL("../../cli/hooks/sqliteRuntime.js", import.meta.url);
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
    module: fixtureModule,
    exports: fixtureModule.exports,
    __dirname: path.join(dataDir, "hooks"),
    console,
    process: { env: { HOME: dataDir, DATA_DIR: dataDir }, platform: process.platform, arch: process.arch, versions: { bun: "1.4.5" }, report: process.report },
    require(name) {
      if (name === "./dataDirectory") return { resolveDataDirectory: () => dataDir };
      if (name === "child_process") return {
        spawnSync(command, args) { calls.push({ command, args }); return { status: 0, stdout: "", stderr: "" }; },
      };
      if (name === "./serverRuntime") return { probeBuiltinBunSqlite: () => true };
      return require(name);
    },
  }, { filename: filename.pathname });
  let result, error;
  try { result = fixtureModule.exports.ensureSqliteRuntime({ silent: true, runtime }); }
  catch (failure) { error = failure.message; }
  const manifest = path.join(dataDir, "runtime", "package.json");
  return { calls, ...(error ? { error } : { result }), manifest: fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, "utf8")) : null };
}

describe("CLI runtime dependency pins (pure Bun)", () => {
  it("skips all SQLite installs when the selected Bun server has a healthy built-in engine", () => {
    const runtime = { command: "/fixture/bin/bun", bun: true, bunSqlite: true };
    expect(runtimeProvisioning({ runtime })).toEqual({ calls: [], manifest: null, result: { bunSqlite: true } });
  });

  it("uses the built-in Bun engine by default without installing anything", () => {
    expect(runtimeProvisioning()).toEqual({ calls: [], manifest: null, result: { bunSqlite: true } });
  });

  it("requires Bun's built-in engine before changing runtime state", () => {
    const runtime = { command: "/fixture/bin/bun", bun: true, bunSqlite: false };
    expect(runtimeProvisioning({ runtime })).toEqual({
      calls: [], manifest: null, error: "Built-in bun:sqlite is required when the gateway runs on Bun",
    });
  });

  it("refuses to provision SQLite without the Bun runtime", () => {
    const runtime = { command: "/fixture/bin/node", bun: false, bunSqlite: false };
    const outcome = runtimeProvisioning({ runtime });
    expect(outcome.calls).toEqual([]);
    expect(outcome.manifest).toBeNull();
    expect(outcome.error).toMatch(/requires the Bun runtime/);
  });
});
