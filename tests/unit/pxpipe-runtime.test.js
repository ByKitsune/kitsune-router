import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// No test may run the package manager. One case substitutes a real Bun child
// whose entire job is to create a small offline library fixture in the stage.
vi.mock("node:child_process", async importOriginal => ({ ...await importOriginal(), spawn: vi.fn() }));
const { spawn: fixtureChild } = await vi.importActual("node:child_process");
const lifecycle = ["beforeExit", "exit", "SIGINT", "SIGTERM"];
const keys = ["_dbAdapter", "_pendingRequests", "_lastErrorProvider", "_statsEmitter", "_pendingTimers",
  "_recentRing", "_connectionMapCache", "_statsEmitTimers", Symbol.for("kitsunerouter.db.importState"),
  Symbol.for("kitsunerouter.pxpipe.control"), Symbol.for("kitsunerouter.pxpipe.events")];
let root, directory, db, loader, api, listeners, globals;

beforeEach(async () => {
  root = fs.mkdtempSync(join(tmpdir(), "kitsune pxpipe "));
  directory = join(root, "pxpipe");
  vi.stubEnv("DATA_DIR", root);
  vi.stubEnv("HOME", root);
  vi.stubEnv("JWT_SECRET", "synthetic-test-value-must-not-leave-gateway");
  globals = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  for (const key of keys) delete globalThis[key];
  listeners = lifecycle.map(event => [event, process.rawListeners(event)]);
  spawn.mockReset().mockImplementation(() => { throw new Error("unexpected installer"); });
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  loader = await import("@/lib/pxpipe/loader.js");
  api = {
    status: (await import("@/app/api/pxpipe/status/route.js")).GET,
    health: await import("@/app/api/pxpipe/health/route.js"),
    start: (await import("@/app/api/pxpipe/start/route.js")).POST,
    restart: (await import("@/app/api/pxpipe/restart/route.js")).POST,
    stop: (await import("@/app/api/pxpipe/stop/route.js")).POST,
    install: (await import("@/app/api/pxpipe/install/route.js")).POST,
    logs: (await import("@/app/api/pxpipe/logs/route.js")).GET,
  };
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await db?.closeDb();
  for (const [event, previous] of listeners) {
    for (const listener of process.rawListeners(event)) if (!previous.includes(listener)) process.removeListener(event, listener);
  }
  for (const [key, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
  fs.rmSync(root, { recursive: true, force: true });
});

const valid = label => `export async function transformAnthropicMessages({body}) {
  return { applied: false, reason: 'sensitive reason', body, label: ${JSON.stringify(label)} };
}`;

function library(base = directory, source = valid("legacy"), version = "0.18.4") {
  const pkg = join(base, "node_modules", "pxpipe-proxy");
  const entry = join(pkg, "dist", "core", "library.js");
  fs.mkdirSync(dirname(entry), { recursive: true });
  fs.writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "pxpipe-proxy", version, type: "module" }));
  fs.writeFileSync(entry, source);
  return entry;
}

async function json(response, expected = 200) {
  const result = await response;
  const raw = await result.text();
  expect(result.status, raw).toBe(expected);
  expect(raw).not.toContain(root);
  expect(raw).not.toContain("sensitive");
  return JSON.parse(raw);
}

function fakeInstall(prepare) {
  const started = Promise.withResolvers();
  const child = new EventEmitter();
  child.kill = vi.fn(signal => child.emit("exit", null, signal));
  spawn.mockImplementationOnce((_command, _args, { cwd }) => {
    prepare?.(cwd);
    started.resolve(cwd);
    return child;
  });
  return { child, started: started.promise };
}

async function activeLabel() {
  const transform = await loader.getTransform({ autoLoad: false });
  return (await transform({ body: new Uint8Array() })).label;
}

const logs = () => api.logs(new Request("http://localhost/api/pxpipe/logs"));

describe("PXPIPE opt-in management", () => {
  it("does not run code on GET, accepts an exact legacy install and durably disables auto-loading on stop", async () => {
    const marker = join(root, "imported");
    library(directory, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'loaded');\n${valid("legacy")}`);
    await db.updateSettings({ pxpipeEnabled: true, pxpipeMinChars: 1234, oidcClientSecret: "sensitive" });
    expect(await json(api.status())).toMatchObject({ installed: true, running: false, version: "0.18.4", minChars: 1234, enabled: true });
    expect(await json(api.health.GET())).toMatchObject({ healthy: false, code: "NOT_RUNNING" });
    expect(fs.existsSync(marker)).toBe(false);
    const started = await json(api.start());
    expect(started).toMatchObject({ running: true, enabled: true, health: { healthy: true, error: null } });
    expect(await activeLabel()).toBe("legacy");
    expect(fs.existsSync(marker)).toBe(true);
    expect(await json(api.health.GET())).toMatchObject({ healthy: true });
    expect(await json(api.stop())).toMatchObject({ running: false, enabled: false, stopped: true });
    expect(await json(api.health.GET())).toMatchObject({ healthy: false });
    expect(await loader.getTransform({ autoLoad: false })).toBeNull();
    await db.closeDb();
    expect(await db.getSettings()).toMatchObject({ pxpipeEnabled: false, pxpipeMinChars: 1234, oidcClientSecret: "sensitive" });
    expect(await json(api.start())).toMatchObject({ running: true, enabled: false });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("does not claim a stop when the settings transaction fails", async () => {
    library();
    await db.updateSettings({ pxpipeEnabled: true });
    await json(api.start());
    vi.spyOn(db, "updateSettings").mockRejectedValueOnce(new Error("sensitive database error"));
    expect(await json(api.stop(), 500)).toMatchObject({ code: "STOP_FAILED" });
    expect(await json(api.status())).toMatchObject({ running: true, enabled: true });
  });

  it("never imports the wrong version or installs on passive reads, request warmup, a health probe or a disabled auto-start", async () => {
    library(directory, "throw new Error('sensitive module')", "sensitive-version");
    await db.updateSettings({ pxpipeAutoInstall: false });
    expect(await json(api.status())).toMatchObject({ installed: false, version: null, running: false });
    expect(await json(api.health.GET())).toMatchObject({ healthy: false });
    expect(await json(api.health.POST())).toMatchObject({ healthy: false, code: "NOT_INSTALLED" });
    expect(await loader.getTransform()).toBeNull();
    expect(await json(api.start(), 409)).toMatchObject({ code: "NOT_INSTALLED" });
    expect(await json(api.restart(), 409)).toMatchObject({ code: "NOT_INSTALLED" });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("fences an unresolved cold import and a late successful transform across stop", async () => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    vi.stubGlobal("pxpipeTestGate", { entered, release });
    library(directory, `globalThis.pxpipeTestGate.entered.resolve();
      await globalThis.pxpipeTestGate.release.promise; ${valid("first")}`);
    const cold = loader.getTransform();
    await entered.promise;
    await json(api.stop());
    release.resolve();
    expect(await cold).toBeNull();
    expect(await json(api.status())).toMatchObject({ enabled: false, running: false });

    const checking = Promise.withResolvers();
    const finish = Promise.withResolvers();
    vi.stubGlobal("pxpipeTestGate", { entered: checking, release: finish });
    library(directory, `export async function transformAnthropicMessages({body}) {
      globalThis.pxpipeTestGate.entered.resolve(); await globalThis.pxpipeTestGate.release.promise;
      return {applied: false, body};
    }`);
    const probe = api.health.POST();
    await checking.promise;
    await json(api.stop());
    finish.resolve();
    expect(await json(probe, 409)).toMatchObject({ healthy: false, code: "CHANGED" });
    expect(await json(api.health.GET())).toMatchObject({ healthy: false });
  });

  it("expires a previous success when a recheck times out and ignores a late result", async () => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    vi.stubGlobal("pxpipeTestGate", { entered, release });
    library(directory, `let runs = 0; export async function transformAnthropicMessages({body}) {
      if (runs++) { globalThis.pxpipeTestGate.entered.resolve(); await globalThis.pxpipeTestGate.release.promise; }
      return { applied: false, body };
    }`);
    expect(await json(api.start())).toMatchObject({ running: true });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const pending = api.health.POST();
    await entered.promise;
    await vi.advanceTimersByTimeAsync(5000);
    expect(await json(pending)).toMatchObject({ healthy: false, code: "CHECK_TIMEOUT" });
    release.resolve();
    vi.useRealTimers();
    expect(await json(api.health.GET())).toMatchObject({ healthy: false });
    expect(await json(api.status())).toMatchObject({ running: false });
  });

  it("shares a warmup across routes and rejects a stale success after the checked file is replaced", async () => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const run = vi.fn(() => { entered.resolve(); return release.promise; });
    vi.stubGlobal("pxpipeTestGate", run);
    const entry = library(directory, `export async function transformAnthropicMessages({body}) {
      await globalThis.pxpipeTestGate(); return {applied: false, body};
    }`);
    const first = api.start();
    await entered.promise;
    // Independently bundled Next handlers must see the same in-flight load.
    vi.resetModules();
    const second = (await import("@/app/api/pxpipe/start/route.js")).POST();
    fs.unlinkSync(entry);
    library(directory, valid("replacement"));
    release.resolve();
    expect(await json(first, 409)).toMatchObject({ code: "CHANGED" });
    expect(await json(second, 409)).toMatchObject({ code: "CHANGED" });
    expect(run).toHaveBeenCalledOnce();
    expect(await json(api.health.GET())).toMatchObject({ healthy: false });
    await json(api.start());
    expect(await activeLabel()).toBe("replacement");
  });
});

describe("PXPIPE managed package", () => {
  it("uses only Bun and the exact private project, coalesces auto-install, suppresses child output and swaps a same-version repair", async () => {
    vi.stubEnv("NPM_TOKEN", "sensitive-test-token");
    vi.stubEnv("BUN_OPTIONS", "sensitive-test-hook");
    await db.updateSettings({ pxpipeEnabled: false, pxpipeAutoInstall: true });
    const started = Promise.withResolvers();
    spawn.mockImplementationOnce((command, args, options) => {
      started.resolve({ command, args, options });
      const source = `import fs from 'node:fs';
        if (process.env.JWT_SECRET || process.env.NPM_TOKEN || process.env.BUN_OPTIONS || process.env.DATA_DIR) process.exit(19);
        if (JSON.parse(fs.readFileSync('package.json')).dependencies['pxpipe-proxy'] !== '0.18.4') process.exit(20);
        fs.mkdirSync('node_modules/pxpipe-proxy/dist/core', { recursive: true });
        fs.writeFileSync('node_modules/pxpipe-proxy/package.json', JSON.stringify({name:'pxpipe-proxy',version:'0.18.4',type:'module'}));
        fs.writeFileSync('node_modules/pxpipe-proxy/dist/core/library.js', ${JSON.stringify(valid("installed"))});
        console.error('sensitive raw registry URL');`;
      return fixtureChild(process.execPath, ["--no-env-file", "--eval", source], options);
    });
    const first = api.start();
    const duplicateStart = api.start();
    const { command, args, options } = await started.promise;
    const joined = api.install();
    expect(command).toBe(process.execPath);
    expect(args).toEqual(expect.arrayContaining(["--no-env-file", "install", "--ignore-scripts", "--production"]));
    expect(options).toMatchObject({ shell: false, stdio: "ignore" });
    expect(dirname(options.cwd)).toBe(directory);
    expect(options.env.HOME.startsWith(options.cwd)).toBe(true);
    for (const response of [first, duplicateStart, joined]) {
      expect(await json(response)).toMatchObject({ installed: true, running: true, enabled: false, health: { healthy: true } });
    }
    expect(spawn).toHaveBeenCalledOnce();
    expect(await activeLabel()).toBe("installed");
    const { child, started: replacing } = fakeInstall(cwd => library(cwd, valid("repaired")));
    const repair = api.install();
    const duplicate = api.install();
    await replacing;
    expect(await json(api.status())).toMatchObject({ installing: true, running: true });
    expect((await (await loader.getTransform())({ body: new Uint8Array() })).label).toBe("installed");
    child.emit("exit", 0, null);
    await json(repair);
    await json(duplicate);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(await activeLabel()).toBe("repaired");
    await json(api.restart());
    expect(await activeLabel()).toBe("repaired");
    const log = join(directory, "install.log");
    expect(fs.readFileSync(log, "utf8")).not.toContain("sensitive");
    if (process.platform !== "win32") expect(fs.statSync(log).mode & 0o777).toBe(0o600);
    expect((await json(logs())).installLog).toContain("Activated pxpipe-proxy@0.18.4");
  });

  it.each([
    ["wrong package", cwd => library(cwd, valid("bad"), "0.18.5"), "INVALID_PACKAGE"],
    ["bad module", cwd => library(cwd, "throw new Error('sensitive module error');"), "LOAD_FAILED"],
    ["bad transform", cwd => library(cwd, "export function transformAnthropicMessages() { throw new Error('sensitive'); }"), "CHECK_FAILED"],
  ])("keeps the previous installation after a %s", async (_reason, prepare, expected) => {
    library();
    await json(api.start());
    const { child, started } = fakeInstall(prepare);
    const repair = api.install();
    const stage = await started;
    child.emit("exit", 0, null);
    expect(await json(repair, 500)).toMatchObject({ code: expected });
    expect(fs.existsSync(stage)).toBe(false);
    expect(await activeLabel()).toBe("legacy");
    expect((await json(logs())).installLog).toContain("PXPIPE");
    await json(api.restart());
    expect(await activeLabel()).toBe("legacy");
  });

  it("repairs a corrupt marker but never switches a managed installation to a candidate that changed during verification", async () => {
    fs.mkdirSync(directory);
    fs.writeFileSync(join(directory, "active.json"), "{bad marker");
    const first = fakeInstall(cwd => library(cwd, valid("verified")));
    const installing = api.install();
    await first.started;
    first.child.emit("exit", 0, null);
    await json(installing);
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    vi.stubGlobal("pxpipeTestGate", { entered, release });
    const repair = fakeInstall(cwd => library(cwd, `export async function transformAnthropicMessages({body}) {
      globalThis.pxpipeTestGate.entered.resolve(); await globalThis.pxpipeTestGate.release.promise;
      return { applied: false, body };
    }`));
    const repairing = api.install();
    const stage = await repair.started;
    repair.child.emit("exit", 0, null);
    await entered.promise;
    library(stage, valid("unverified"));
    release.resolve();
    expect(await json(repairing, 409)).toMatchObject({ code: "CHANGED" });
    await json(api.restart());
    expect(await activeLabel()).toBe("verified");
  });

  it("settles once on signal, spawn error and deadline and allows another operation", async () => {
    const signal = fakeInstall();
    const interrupted = api.install();
    await signal.started;
    signal.child.emit("exit", null, "SIGTERM");
    expect(await json(interrupted, 500)).toMatchObject({ code: "INSTALL_SIGNAL" });
    const failed = fakeInstall();
    const failure = api.install();
    await failed.started;
    failed.child.emit("error", new Error("sensitive launch details"));
    failed.child.emit("exit", 0, null);
    expect(await json(failure, 500)).toMatchObject({ code: "SPAWN_FAILED" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const timeout = fakeInstall();
    timeout.child.kill.mockReturnValue(false);
    const pending = api.install();
    await timeout.started;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(await json(pending, 504)).toMatchObject({ code: "INSTALL_TIMEOUT" });
    expect(timeout.child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
    vi.useRealTimers();
    expect(await json(api.status())).toMatchObject({ installing: false, running: false });
  });

  it("cancels an in-progress installation on stop rather than reviving a stopped library", async () => {
    const { child, started } = fakeInstall(cwd => library(cwd));
    const pending = api.install();
    const stage = await started;
    expect(await loader.getTransform()).toBeNull();
    expect(await json(api.stop())).toMatchObject({ enabled: false, running: false });
    expect(await json(pending, 409)).toMatchObject({ code: "CHANGED" });
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    expect(fs.existsSync(stage)).toBe(false);
    expect(await json(api.status())).toMatchObject({ installed: false, running: false });
  });

  it.skipIf(process.platform === "win32")("refuses symlinked package trees and install logs without touching targets", async () => {
    const elsewhere = join(root, "fixture");
    library(elsewhere);
    fs.mkdirSync(directory);
    fs.symlinkSync(join(elsewhere, "node_modules"), join(directory, "node_modules"), "dir");
    const target = join(root, "unrelated");
    fs.writeFileSync(target, "sensitive");
    fs.symlinkSync(target, join(directory, "install.log"));
    expect(await json(api.health.POST())).toMatchObject({ healthy: false, code: "NOT_INSTALLED" });
    await json(api.install(), 500);
    await json(logs(), 500);
    expect(spawn).not.toHaveBeenCalled();
    expect(fs.readFileSync(target, "utf8")).toBe("sensitive");
  });
});
