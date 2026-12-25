import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash } from "node:crypto";
import { execFile, execFileSync, spawn } from "node:child_process";
import vm from "node:vm";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));
const areas = [];
const servers = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise(resolve => server.close(resolve));
  for (const area of areas.splice(0)) fs.rmSync(area, { recursive: true, force: true });
});

// Pure-Bun provisioning: SQLite needs no managed packages (built-in
// bun:sqlite); only the systray2 tray binary is installed into the runtime
// dir, via Bun, from the manifest maintained by retainRuntimeDependency.
// Run only the actual hooks in a child (Bun), not the launcher.
const harness = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const cp = require('node:child_process');
const options = JSON.parse(process.argv[2]);
const env = { ...process.env, DATA_DIR: options.data };
const calls = [];
const warnings = [];
function load(name, sqlite) {
  const filename = path.join(options.root, 'cli/hooks', name);
  const fixture = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module: fixture, exports: fixture.exports, Buffer,
    __dirname: path.join(options.area, 'cli/hooks'),
    process: { env, platform: process.platform, arch: process.arch, execPath: process.execPath,
      versions: process.versions, report: process.report },
    console: { log() {}, warn(message) { warnings.push(String(message)); } },
    require(name) {
      if (name === './dataDirectory') return { resolveDataDirectory: () => options.data };
      if (name === './sqliteRuntime') return sqlite;
      if (name === './serverRuntime') return { probeBuiltinBunSqlite: () => true };
      if (name === 'child_process') return { ...cp, spawnSync(command, args, opts) {
        const result = cp.spawnSync(command, args, opts);
        calls.push({ command, args, status: result.status, stderr: result.stderr });
        return result;
      } };
      return require(name);
    },
  }, { filename });
  return fixture.exports;
}
const sqlite = load('sqliteRuntime.js');
const tray = load('trayRuntime.js', sqlite);
const installed = () => ({ systray2: fs.existsSync(path.join(options.data, 'runtime/node_modules/systray2/package.json')) });
try {
  for (const seeded of options.seedPackages || []) {
    const dest = path.join(options.data, 'runtime/node_modules', seeded.name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(seeded.folder, dest, { recursive: true });
  }
  const first = {};
  for (const which of options.order) first[which] = which === 'sqlite'
    ? sqlite.ensureSqliteRuntime({ silent: false }) : tray.ensureTrayRuntime({ silent: false });
  const firstInstalled = installed();
  const before = calls.length;
  const second = { sqlite: sqlite.ensureSqliteRuntime({ silent: false }), tray: tray.ensureTrayRuntime({ silent: false }) };
  process.stdout.write(JSON.stringify({ first, firstInstalled, second, installed: installed(),
    secondInstallCalls: calls.length - before, calls, warnings }));
} catch (error) {
  process.stdout.write(JSON.stringify({ error: error.message, calls, warnings }));
}
`;

function createArea() {
  const area = fs.mkdtempSync(path.join(os.tmpdir(), "kitsune runtime retention "));
  areas.push(area);
  const data = path.join(area, "private data");
  const runtime = path.join(data, "runtime");
  fs.mkdirSync(runtime, { recursive: true });
  fs.writeFileSync(path.join(data, "existing-state"), "existing state stays byte identical");
  fs.writeFileSync(path.join(runtime, "package.json"), JSON.stringify({
    name: "private-runtime-fixture", version: "1.0.0", private: true,
    fixtureMetadata: { keep: ["existing", "metadata"] },
  }));
  const script = path.join(area, "hooks-fixture.cjs");
  fs.writeFileSync(script, harness);
  return { area, data, runtime, script };
}

function fixturePackage(area, name, version) {
  const folder = path.join(area, `${name}-${version}`, "package");
  fs.mkdirSync(folder, { recursive: true });
  const pkg = { name, version };
  fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify(pkg));
  const traybin = path.join(folder, "traybin");
  fs.mkdirSync(traybin);
  fs.writeFileSync(path.join(traybin, process.platform === "darwin" ? "tray_darwin_release" : "tray_linux_release"), "fixture only");
  const tarball = path.join(area, `${name}-${version}.tgz`);
  execFileSync("tar", ["-czf", tarball, "-C", path.dirname(folder), "package"]);
  return { name, version, folder, pkg, tarball, bytes: fs.readFileSync(tarball) };
}

async function fixtureRegistry(area) {
  const packages = [fixturePackage(area, "systray2", "2.1.4"), fixturePackage(area, "systray2", "2.1.3")];
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    const requestPath = new URL(req.url, "http://fixture.invalid").pathname;
    const tarball = packages.find(pkg => requestPath === `/${pkg.name}/-/${pkg.name}-${pkg.version}.tgz`);
    if (tarball) { res.writeHead(200, { "content-type": "application/octet-stream" }).end(tarball.bytes); return; }
    const matching = packages.filter(pkg => requestPath === `/${pkg.name}`);
    if (!matching.length) { res.writeHead(404).end(); return; }
    const base = `http://127.0.0.1:${server.address().port}`;
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      name: matching[0].name, "dist-tags": { latest: matching[0].version }, versions: Object.fromEntries(matching.map(pkg => [pkg.version, {
        ...pkg.pkg, dist: { tarball: `${base}/${pkg.name}/-/${pkg.name}-${pkg.version}.tgz`,
          integrity: `sha512-${createHash("sha512").update(pkg.bytes).digest("base64")}` },
      }])),
    }));
  });
  servers.push(server);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { packages, requests, url: `http://127.0.0.1:${server.address().port}` };
}

async function runHooks(fixture, registry, order, seedPackages = []) {
  fs.writeFileSync(path.join(fixture.runtime, ".npmrc"), `registry=${registry.url}\n`);
  const env = { ...process.env, HOME: fixture.area,
    BUN_INSTALL_CACHE_DIR: path.join(fixture.area, "bun cache"),
    npm_config_global: "true", npm_config_prefix: path.join(fixture.area, "unused global prefix"),
    npm_config_location: "global" };
  const child = await exec(process.execPath, [fixture.script, JSON.stringify({ ...fixture, root, order, seedPackages })], { env, timeout: 60000 });
  expect(child.stderr).toBe("");
  return JSON.parse(child.stdout);
}

describe("managed runtime dependencies survive Bun sibling installs (pure Bun)", () => {
  it("lets a launching gateway cancel its own optional setup without waiting for the installer timeout", async () => {
    const { area, runtime } = createArea();
    const controller = new AbortController();
    const mod = { exports: {} };
    let child;
    vm.runInNewContext(fs.readFileSync(path.join(root, "cli/hooks/trayRuntime.js"), "utf8"), {
      module: mod, __dirname: path.join(area, "hooks"), setTimeout, clearTimeout,
      process: { platform: "linux", env: { WAYLAND_DISPLAY: "fixture" } },
      require(name) {
        if (name === "fs") return fs;
        if (name === "path") return path;
        if (name === "./sqliteRuntime") return {
          getRuntimeDir: () => runtime,
          getRuntimeNodeModules: () => path.join(runtime, "node_modules"),
          retainRuntimeDependency() {},
        };
        if (name === "child_process") return {
          spawn(_command, _args, options) {
            // Use the real child handle, never the installed package manager.
            child = spawn(process.execPath, ["--no-env-file", "-e", "setInterval(() => {}, 1000)"], {
              ...options, env: { HOME: area, DATA_DIR: area }, timeout: 2000,
            });
            return child;
          },
        };
        throw new Error("Unexpected dependency");
      },
    });
    const pending = mod.exports.ensureTrayRuntime({ silent: true, signal: controller.signal, runtime: { command: process.execPath } });
    controller.abort();
    expect(await pending).toEqual({ systray: false });
    expect(child.signalCode).toBe("SIGKILL");
    expect(await mod.exports.ensureTrayRuntime({ signal: controller.signal })).toEqual({ systray: false, skipped: true });
  });

  // SQLite provisioning never installs anything; tray provisioning installs
  // systray2 from the runtime manifest and retains it across runs/orders.
  it.skipIf(process.platform === "win32").each([
    { initial: [], order: ["sqlite", "tray"] },
    { initial: [], order: ["tray", "sqlite"] },
    { initial: ["2.1.4"], order: ["sqlite", "tray"] },
    { initial: ["2.1.3"], order: ["sqlite", "tray"] },
  ])("retains systray2 and skips second-startup installs: $initial / $order", async ({ initial, order }) => {
    const fixture = createArea();
    const registry = await fixtureRegistry(fixture.area);
    const seedPackages = initial.map(version => {
      const pkg = registry.packages.find(candidate => candidate.version === version);
      return { name: pkg.name, folder: pkg.folder };
    });
    const result = await runHooks(fixture, registry, order, seedPackages);
    expect(result.error).toBeUndefined();
    expect(result.firstInstalled).toEqual({ systray2: true });
    expect(result.installed).toEqual(result.firstInstalled);
    expect(result.second.sqlite).toEqual({ bunSqlite: true });
    expect(result.second.tray).toEqual({ systray: true });
    expect(result.secondInstallCalls).toBe(0);
    expect(result.warnings).toEqual([]);
    for (const call of result.calls) {
      expect(call.status, call.stderr).toBe(0);
    }
    if (initial.length && initial[0] === "2.1.4") {
      expect(result.calls).toEqual([]);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(fixture.runtime, "package.json"), "utf8"));
    expect(manifest.optionalDependencies).toEqual({ systray2: "2.1.4" });
    expect(manifest.fixtureMetadata).toEqual({ keep: ["existing", "metadata"] });
    expect(fs.readFileSync(path.join(fixture.data, "existing-state"), "utf8")).toBe("existing state stays byte identical");
    expect(fs.existsSync(path.join(fixture.area, "unused global prefix"))).toBe(false);
    expect(fs.readdirSync(fixture.runtime).some(name => name.endsWith(".tmp"))).toBe(false);
  }, 90000);

  it.skipIf(process.platform === "win32").each([
    "{malformed", "null", "[]", '{"optionalDependencies":[]}',
  ])("preserves invalid runtime manifests byte-for-byte: %s", async original => {
    const fixture = createArea();
    fs.writeFileSync(path.join(fixture.runtime, "package.json"), original);
    const result = await runHooks(fixture, { url: "http://127.0.0.1:1" }, ["sqlite", "tray"]);
    expect(result.error).toBeTypeOf("string");
    expect(result.calls).toEqual([]);
    expect(fs.readFileSync(path.join(fixture.runtime, "package.json"), "utf8")).toBe(original);
    expect(fs.readdirSync(fixture.runtime).sort()).toEqual([".npmrc", "package.json"]);
  });
});
