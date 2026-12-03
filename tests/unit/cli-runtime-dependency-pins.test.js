import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const rootPackage = require("../../package.json");
const tempDirs = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function runtimeProvisioning({ node = process.versions.node, existingSqlJs, runtime } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "kitsune-router-runtime-pins-"));
  tempDirs.push(dataDir);
  if (existingSqlJs) {
    const installed = path.join(dataDir, "runtime", "node_modules", "sql.js");
    fs.mkdirSync(path.join(installed, "dist"), { recursive: true });
    fs.writeFileSync(path.join(installed, "package.json"), JSON.stringify({ version: existingSqlJs }));
    fs.writeFileSync(path.join(installed, "dist", "sql-wasm.wasm"), "synthetic existing WASM");
  }
  const fixtureModule = { exports: {} };
  const calls = [];
  const filename = new URL("../../cli/hooks/sqliteRuntime.js", import.meta.url);
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
    module: fixtureModule,
    exports: fixtureModule.exports,
    __dirname: path.join(dataDir, "hooks"),
    console,
    process: { env: { HOME: dataDir, DATA_DIR: dataDir }, platform: process.platform, arch: process.arch, versions: { node }, report: process.report },
    require(name) {
      if (name === "./dataDirectory") return { resolveDataDirectory: () => dataDir };
      if (name === "child_process") return {
        spawnSync(command, args) { calls.push({ command, args }); return { status: 0, stdout: "", stderr: "" }; },
      };
      return require(name);
    },
  }, { filename: filename.pathname });
  const result = fixtureModule.exports.ensureSqliteRuntime({ silent: true, runtime });
  const manifest = path.join(dataDir, "runtime", "package.json");
  return { calls, result, manifest: fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, "utf8")) : null };
}

describe("CLI runtime dependency pins", () => {
  it("installs the same sql.js stable version as the app fallback", () => {
    const { calls } = runtimeProvisioning();
    expect(calls.some(({ args }) => args.includes(`sql.js@${rootPackage.dependencies["sql.js"].replace(/^\^/, "")}`))).toBe(true);
  });

  it("repairs a managed fallback with a version older than the current pin", () => {
    const { calls } = runtimeProvisioning({ existingSqlJs: "1.16.0" });
    expect(calls.some(({ args }) => args.includes("sql.js@1.17.0"))).toBe(true);
  });

  it("keeps the optional bundled N-API SQLite release and skips lifecycle builds", () => {
    const sqlite = runtimeProvisioning().calls.find(({ args }) => args.some((arg) => arg.startsWith("better-sqlite3@")));
    expect(sqlite.args).toEqual(expect.arrayContaining([
      `better-sqlite3@${rootPackage.optionalDependencies["better-sqlite3"].replace(/^\^/, "")}`,
      "--ignore-scripts", "--save-optional", "--save-exact",
    ]));
  });

  it("keeps the legacy Node 20 branch on reviewed 12.x without treating it as N-API", () => {
    const sqlite = runtimeProvisioning({ node: "20.20.0" }).calls.find(({ args }) => args.some(arg => arg.startsWith("better-sqlite3@")));
    expect(sqlite.args).toEqual(expect.arrayContaining(["better-sqlite3@12.11.1", "--save-optional", "--save-exact"]));
    expect(sqlite.args).not.toContain("--ignore-scripts");
  });

  it("skips all SQLite installs when the selected Bun server has a healthy built-in engine", () => {
    const runtime = { command: "/fixture/bin/bun", bun: true, bunSqlite: true };
    expect(runtimeProvisioning({ runtime })).toEqual({ calls: [], manifest: null, result: { bunSqlite: true, sqlJs: false } });
  });

  it("provisions N-API and SQL.js with the selected Bun executable when its built-in engine is unavailable", () => {
    const runtime = { command: "/fixture/bin/bun", bun: true, bunSqlite: false };
    const { calls, manifest, result } = runtimeProvisioning({ node: "20.20.0", runtime });
    expect(calls).toEqual([{ command: runtime.command, args: ["--no-env-file", "install", "--production", "--ignore-scripts"] }]);
    expect(manifest.optionalDependencies).toMatchObject({ "better-sqlite3": "13.2.0", "sql.js": "1.17.0" });
    expect(manifest.allowScripts).toEqual({ "better-sqlite3@13.2.0": false });
    expect(result).toEqual({ betterSqlite: false, sqlJs: false });
  });
});
