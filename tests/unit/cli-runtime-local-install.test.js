import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

const filename = fileURLToPath(new URL("../../cli/hooks/sqliteRuntime.js", import.meta.url));
const ownedDirs = [];
afterEach(() => {
  for (const dir of ownedDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// Pure-Bun provisioning: runRuntimeInstall delegates to `bun install` in the
// runtime project directory. The manifest (maintained by
// retainRuntimeDependency) is authoritative; pkgs/extraArgs are accepted for
// call-site compatibility and ignored.
function capturedInstall(platform) {
  const selectedPath = platform === "win32" ? path.win32 : path.posix;
  const cwd = platform === "win32" ? "C:\\Fixture User\\App Data\\runtime" : "/tmp/fixture user/private runtime";
  const inherited = Object.freeze({ PATH: "synthetic-path", HOME: "/synthetic-home" });
  const before = { ...inherited };
  const fixtureModule = { exports: {} };
  let call;
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
    module: fixtureModule, exports: fixtureModule.exports, console,
    process: { env: inherited, platform, arch: process.arch, execPath: "/fixture/bin/bun", versions: { bun: "1.4.5" } },
    require(name) {
      if (name === "path") return selectedPath;
      if (name === "./dataDirectory") return { resolveDataDirectory: () => cwd };
      if (name === "child_process") return { spawnSync(command, args, options) {
        call = { command, args: [...args], options };
        return { status: 0, stdout: "fixture installed", stderr: "" };
      } };
      return require(name);
    },
  }, { filename });
  const options = { cwd, pkgs: ["systray2@2.1.4"], extraArgs: ["--save-optional", "--save-exact"], timeout: 12345, runtime: { command: "/fixture/bin/bun", bun: true } };
  const original = structuredClone(options);
  const result = fixtureModule.exports.runRuntimeInstall(options);
  expect(options).toEqual(original);
  expect(inherited).toEqual(before);
  return { call, cwd, inherited, result };
}

describe("runtime installs stay in the private local project (Bun)", () => {
  it.each(["linux", "win32"])("runs bun install in the runtime cwd on %s without leaking a global destination", platform => {
    const { call, cwd, result } = capturedInstall(platform);
    expect(call.command).toBe("/fixture/bin/bun");
    expect(call.args).toEqual(["--no-env-file", "install", "--production", "--ignore-scripts"]);
    expect(call.options.cwd).toBe(selectedPathResolve(cwd, platform));
    expect(call.options.timeout).toBe(12345);
    expect(call.options.encoding).toBe("utf8");
    expect(call.options.env).toBeUndefined();
    expect(result).toEqual({ ok: true, code: 0, stdout: "fixture installed", stderr: "" });
  });

  // Real Bun install from a local fixture package; no registry or lifecycle
  // scripts are involved (--ignore-scripts).
  it("installs an offline fixture locally into the runtime project", () => {
    const area = fs.mkdtempSync(path.join(os.tmpdir(), "kitsune runtime local install "));
    ownedDirs.push(area);
    const runtime = path.join(area, "private runtime");
    const fixture = path.join(area, "offline fixture package");
    for (const dir of [runtime, fixture]) fs.mkdirSync(dir, { recursive: true });
    const name = "kitsune-runtime-local-fixture";
    fs.writeFileSync(path.join(fixture, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
    fs.writeFileSync(path.join(runtime, "package.json"), JSON.stringify({
      name: "private-runtime-fixture", version: "1.0.0", private: true,
      optionalDependencies: { [name]: "file:../offline fixture package" },
    }));
    const script = `const {runRuntimeInstall}=require(${JSON.stringify(filename)});process.stdout.write(JSON.stringify(runRuntimeInstall({cwd:${JSON.stringify(runtime)},timeout:30000})));`;
    const child = spawnSync(process.execPath, ["-e", script], {
      env: { PATH: process.env.PATH, HOME: area, BUN_INSTALL_CACHE_DIR: path.join(area, "bun cache") },
      encoding: "utf8", timeout: 45000,
    });
    expect(child.error).toBeUndefined();
    expect(child.status, child.stderr).toBe(0);
    const result = JSON.parse(child.stdout);
    expect(result.ok, result.stderr).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(runtime, "node_modules", name, "package.json"), "utf8")).name).toBe(name);
  }, 60000);
});

function selectedPathResolve(target, platform) {
  return platform === "win32" ? path.win32.resolve(target) : path.posix.resolve(target);
}
