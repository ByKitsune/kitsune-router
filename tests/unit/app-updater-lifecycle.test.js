import { afterEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const fixtures = [];
afterEach(async () => {
  for (const { root, child, exited, reservation } of fixtures.splice(0)) {
    if (child?.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await exited;
    }
    if (reservation?.listening) await new Promise(resolve => reservation.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
});

async function reserve() {
  const server = net.createServer(socket => socket.end("other service"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}

// Real Bun launcher, standalone wrapper, private IPC and loopback sockets. The
// package manager and replacement process are deliberately unavailable: even
// a missed mock gets a non-existent executable in a disposable HOME.
async function launch(mode) {
  const root = mkdtempSync(join(tmpdir(), "kitsune-update-test-"));
  const fixture = { root };
  fixtures.push(fixture);
  const cli = join(root, "global", "node_modules", "@bykitsune", "router");
  const data = join(mode === "package-state" ? cli : root, "state");
  const installTrace = join(root, "trace");
  const app = await reserve();
  const port = app.address().port;
  const reservation = fixture.reservation = await reserve();
  const statusPort = reservation.address().port;
  await new Promise(resolve => app.close(resolve));
  if (mode !== "collision") await new Promise(resolve => reservation.close(resolve));
  function write(file, content) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  function copy(name, dest = name, base = cli) {
    const file = join(base, dest);
    mkdirSync(dirname(file), { recursive: true });
    copyFileSync(new URL(`../../${name}`, import.meta.url), file);
  }
  for (const file of ["cli.js", "hooks/serverRuntime.js", "hooks/serverShutdown.js", "hooks/dataDirectory.js",
    "src/cli/utils/releaseVersion.js"]) copy(`cli/${file}`, file);
  for (const file of ["custom-server.js", "shutdown-lifecycle.cjs", "cli/hooks/dataDirectory.js", "src/lib/updater/updater.js",
    "branding/identity.mjs"]) copy(file, `app/${file}`);
  write(join(data, "mitm/.mitm.pid"), "99999999999");
  write(join(cli, "package.json"), JSON.stringify({ name: "@bykitsune/router", version: "1.1.2" }));
  write(join(cli, "app/.next/BUILD_ID"), "synthetic-build");
  if (mode === "package-env") write(join(cli, "app/.env"), "AUTH_COOKIE_SECURE=true");
  write(join(cli, "hooks/sqliteRuntime.js"), `exports.ensureSqliteRuntime = () => {}; exports.buildEnvWithRuntime = env => env;`);
  write(join(cli, "hooks/runtimeSecrets.js"), `exports.buildSecretsEnv = () => ({ JWT_SECRET: 'server-only-canary' });`);
  write(join(cli, "hooks/trayRuntime.js"), `exports.ensureTrayRuntime = () => {};`);
  write(join(cli, "src/cli/tray/tray.js"), `exports.initTray = options => options.onReady(); exports.killTray = () => {};`);
  for (const file of ["src/lib/appUpdater.js", "src/lib/shutdownLifecycle.js", "shutdown-lifecycle.cjs"]) copy(file, file, root);
  write(join(root, "jsconfig.json"), JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["./src/*"] } } }));
  write(join(root, "src/shared/constants/config.js"), `exports.UPDATER_CONFIG = { npmPackageName: '@bykitsune/router', statusPort: ${statusPort}, lingerAfterDoneMs: 5 };`);
  write(join(cli, "app/server.js"), `
    const fs = require('node:fs');
    const { registerShutdownHook } = require('./shutdown-lifecycle.cjs');
    const record = event => fs.appendFileSync(process.env.TRACE, JSON.stringify(event) + '\\n');
    const { requestAppShutdown, requestAppUpdate } = require(${JSON.stringify(join(root, "src/lib/appUpdater.js"))});
    registerShutdownHook('usage', 30, () => {
      record('usage');
      if (process.env.FIXTURE.endsWith('drain-failure')) throw new Error('synthetic-drain-error');
    });
    registerShutdownHook('database', 60, async () => {
      record('database');
      if (process.env.FIXTURE === 'changed-during-drain') {
        fs.writeFileSync('../package.json', JSON.stringify({ name: '@bykitsune/router', version: '1.1.3' }));
      }
      if (process.env.FIXTURE === 'app-collision') {
        await new Promise(resolve => {
          process.once('message', resolve);
          process.send({ type: 'fixture:claim-address' });
        });
      }
    });
    require('node:http').createServer(async (req, res) => {
      if (req.url === '/manual') return res.end(JSON.stringify(requestAppShutdown()));
      const timeout = globalThis.setTimeout;
      if (process.env.FIXTURE === 'timeout') globalThis.setTimeout = (fn, ms) => timeout(fn, Math.min(ms, 50));
      const emit = process.emit;
      if (process.env.FIXTURE === 'refused-stop') {
        process.emit = function (event, ...args) {
          return event === 'SIGTERM' ? false : emit.call(this, event, ...args);
        };
      }
      const caller = new AbortController();
      const pending = requestAppUpdate(caller.signal);
      if (process.env.FIXTURE === 'cancelled') caller.abort();
      globalThis.setTimeout = timeout;
      const status = await pending;
      process.emit = emit;
      res.end(JSON.stringify(status));
    }).listen(Number(process.env.PORT), process.env.HOSTNAME);
  `);
  write(join(cli, "isolate.js"), `
    const cp = require('node:child_process');
    const { EventEmitter } = require('node:events');
    const { promisify } = require('node:util');
    const record = event => require('node:fs').appendFileSync(process.env.TRACE, JSON.stringify(event) + '\\n');
    const mode = process.env.FIXTURE;
    const executable = process.execPath;
    const spawn = cp.spawn;
    Object.defineProperty(process, 'execPath', { value: ${JSON.stringify(join(root, "no-package-manager"))} });
    cp.execFile = () => { throw new Error('Unexpected external command'); };
    cp.execFile[promisify.custom] = async (_cmd, args, options) => {
      record({ probe: args, env: options.env });
      if (mode === 'timeout') return new Promise(() => {});
      if (mode === 'not-global') return { stdout: ${JSON.stringify(root)} + ' node_modules (1)\\n' };
      return { stdout: ${JSON.stringify(join(root, "global"))} + ' node_modules (1)\\n' };
    };
    cp.spawn = (command, args, options) => {
      if (args.at(-1) === ${JSON.stringify(join(cli, "app/custom-server.js"))}) {
        const worker = spawn(executable, args, options);
        worker.on('message', message => {
          if (message?.type !== 'fixture:claim-address') return;
          const competitor = require('node:net').createServer(socket => socket.destroy());
          competitor.listen(${port}, '127.0.0.1', () => {
            record('address-claimed');
            worker.send({ type: 'fixture:claimed' });
          });
        });
        return worker;
      }
      const child = new EventEmitter();
      if (args.includes('add')) {
        record({ install: args, env: options.env, stdio: options.stdio });
        if (mode === 'install-error') queueMicrotask(() => child.emit('error', new Error('private-installer-canary')));
        else if (mode === 'install-exit') queueMicrotask(() => child.emit('exit', 23, null));
        else if (mode === 'success') {
          process.once('message', () => child.emit('exit', 0, null));
          process.send({ type: 'fixture:installing' });
        } else queueMicrotask(() => child.emit('exit', 0, null));
      } else {
        record({ relaunch: args, data: options.env.DATA_DIR, tray: options.env.TRAY_MODE,
          secret: options.env.JWT_SECRET, proof: options.env.KITSUNE_ROUTER_PEER_TOKEN,
          guard: options.env.REQUIRE_API_KEY, recovery: options.env.KITSUNE_ROUTER_DISABLE_MITM });
        child.unref = () => {};
        child.connected = true;
        child.disconnect = () => { child.connected = false; };
        child.send = message => {
          if (message.type === 'kitsune-router:accept-handoff' && message.port === ${port}) {
            queueMicrotask(() => child.emit('message', { type: 'kitsune-router:listening', port: ${port} }));
          }
        };
        queueMicrotask(() => {
          if (mode === 'relaunch-error') return child.emit('error', new Error('private-relaunch-canary'));
          if (mode === 'listener-only') return child.emit('message', { type: 'kitsune-router:listening', port: ${port} });
          child.emit('message', {
            type: 'kitsune-router:handoff-ready',
            port: ${port} + (mode === 'wrong-port' ? 1 : 0),
            version: mode === 'wrong-version' ? '1.1.1' : '1.1.2',
            address: mode === 'wrong-address' ? '0.0.0.0' : '127.0.0.1',
            tray: mode !== 'no-tray',
          });
        });
      }
      return child;
    };
  `);
  const child = fixture.child = spawn(process.execPath, ["--no-env-file", "--preload", "./isolate.js", "./cli.js",
    "--host", "127.0.0.1", "--port", String(port), "--skip-update", "--smol", mode === "supervised" ? "--foreground" : "--tray"], {
    cwd: cli, stdio: ["ignore", "pipe", "pipe", "ipc"], timeout: 4000, killSignal: "SIGKILL",
    env: { HOME: root, USERPROFILE: root, APPDATA: root, BUN_INSTALL: join(root, ".bun"), DATA_DIR: data, TMPDIR: root,
      FIXTURE: mode, TRACE: installTrace, NODE_ENV: "production", REQUIRE_API_KEY: "true", API_KEY_SECRET: "operator-canary",
      KITSUNE_ROUTER_MIGRATION: "skip", KITSUNE_ROUTER_DISABLE_MITM: "1", KITSUNE_ROUTER_SHUTDOWN_DEADLINE_MS: "1500",
      RUN_LIVE_TESTS: "0", MODEL_CATALOG_SYNC: "off" },
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk; });
  const exited = fixture.exited = once(child, "exit").then(([code]) => code);
  const ready = await Promise.race([once(child, "message").then(([message]) => message), exited.then(code => ({ code, output }))]);
  expect(ready).toEqual({ type: "kitsune-router:listening", port });
  const request = async path => (await fetch(`http://127.0.0.1:${port}/${path}`, { method: "POST", signal: AbortSignal.timeout(2500) })).json();
  return { child, data, cli, port, reservation, request, exited, statusPort,
    status: () => JSON.parse(readFileSync(join(data, "update/status.json"), "utf8")),
    trace: () => existsSync(installTrace) ? readFileSync(installTrace, "utf8").trim().split("\n").map(JSON.parse) : [],
  };
}

describe("launcher-owned updates", () => {
  it.each(["collision", "timeout", "supervised", "package-state", "package-env", "not-global", "refused-stop", "cancelled"])(
    "leaves the server running on %s and permits a separate managed stop", async mode => {
      const app = await launch(mode);
      expect(await app.request("update")).toBeNull();
      if (mode === "collision") expect(app.reservation.listening).toBe(true);
      expect(await app.request("manual")).toBe(true);
      expect(await app.exited).toBe(0);
      expect(app.trace().filter(item => !item.probe)).toEqual(["usage", "database"]);
      expect(readFileSync(join(app.data, "mitm/.mitm.pid"), "utf8")).toBe("99999999999");
    }
  );

  it("keeps serving when a different version has replaced the installed launcher", async () => {
    const app = await launch("changed-before-update");
    writeFileSync(join(app.cli, "package.json"), JSON.stringify({ name: "@bykitsune/router", version: "1.1.3" }));
    expect(await app.request("update")).toBeNull();
    expect(app.trace().filter(item => !item.probe)).toEqual([]);
    expect(await app.request("manual")).toBe(true);
    expect(await app.exited).toBe(0);
  });

  it("does not replace an installation changed by another owner during drain", async () => {
    const app = await launch("changed-during-drain");
    expect(await app.request("update")).toMatchObject({ statusPort: app.statusPort });
    expect(await app.exited).toBe(1);
    expect(app.trace().slice(1)).toEqual(["usage", "database"]);
    expect(app.status()).toMatchObject({ phase: "error", success: false, attempt: 0 });
    expect(JSON.parse(readFileSync(join(app.cli, "package.json"), "utf8")).version).toBe("1.1.3");
  });

  it("does not restart an intentionally stopped server if the drain fails", async () => {
    const app = await launch("manual-drain-failure");
    expect(await app.request("manual")).toBe(true);
    expect(await app.exited).toBe(1);
    expect(app.trace()).toEqual(["usage"]);
  });

  it("refuses to install if another listener claimed the exact application address during drain", async () => {
    const app = await launch("app-collision");
    expect(await app.request("update")).toMatchObject({ statusPort: app.statusPort });
    expect(await app.exited).toBe(1);
    expect(app.trace().slice(1)).toEqual(["usage", "database", "address-claimed"]);
    expect(app.status()).toMatchObject({ phase: "error", success: false, attempt: 0 });
  });

  it("does not install after a real managed shutdown hook fails", async () => {
    const app = await launch("drain-failure");
    expect(await app.request("update")).toMatchObject({ statusPort: app.statusPort });
    expect(await app.exited).toBe(1);
    expect(app.trace()).toEqual([expect.objectContaining({ probe: expect.any(Array) }), "usage"]);
    expect(app.status()).toMatchObject({ done: true, success: false, attempt: 0 });
  });

  it.each(["install-error", "install-exit", "relaunch-error", "wrong-port", "wrong-address", "wrong-version", "no-tray", "listener-only"])("does not retry or report success on %s", async mode => {
    const app = await launch(mode);
    expect(await app.request("update")).toMatchObject({ statusPort: app.statusPort });
    expect(await app.exited).toBe(1);
    const trace = app.trace();
    expect(trace.filter(item => item.install)).toHaveLength(1);
    expect(trace.filter(item => item.relaunch)).toHaveLength(mode.startsWith("install-") ? 0 : 1);
    if (mode === "install-exit") expect(app.status().exitCode).toBe(23);
    expect(app.status()).toMatchObject({ phase: "error", done: true, success: false });
    expect(JSON.stringify(app.status())).not.toMatch(/canary/);
  });

  it("drains and closes the DB before installing, protects status and relaunches the same listener", async () => {
    const app = await launch("success");
    const installing = once(app.child, "message");
    const accepted = await app.request("update");
    expect(accepted).toMatchObject({ statusPort: app.statusPort, statusToken: expect.any(String) });
    expect((await installing)[0].type).toBe("fixture:installing");
    const url = `http://127.0.0.1:${app.statusPort}/update/status`;
    const denied = await fetch(url, { headers: { Origin: "https://other.example" } });
    expect(denied.status).toBe(401);
    expect(denied.headers.has("access-control-allow-origin")).toBe(false);
    const status = await fetch(url, { headers: { Authorization: `Bearer ${accepted.statusToken}` } });
    expect(await status.json()).toMatchObject({ phase: "installing", done: false });
    app.child.send({ release: true });
    expect(await app.exited).toBe(0);
    const [probe, usage, database, install, next] = app.trace();
    expect([usage, database]).toEqual(["usage", "database"]);
    expect(JSON.stringify([probe, install])).not.toContain("canary");
    expect(install.install).toEqual(["--no-env-file", "add", "-g", "@bykitsune/router@latest", "--ignore-scripts"]);
    expect(install.stdio).toBe("ignore");
    expect(next).toMatchObject({ data: app.data, tray: "1", guard: "true", recovery: "1" });
    expect(next.secret).toBeUndefined();
    expect(next.proof).toBeUndefined();
    expect(next.relaunch).toContain(join(app.cli, "cli.js"));
    expect(next.relaunch.slice(next.relaunch.indexOf("--host"), next.relaunch.indexOf("--port") + 2)).toEqual(["--host", "127.0.0.1", "--port", String(app.port)]);
    expect(next.relaunch).toContain("--tray");
    expect(next.relaunch).toContain("--smol");
    expect(app.status()).toMatchObject({ phase: "done", done: true, success: true });
    expect(JSON.stringify(app.status())).not.toContain(accepted.statusToken);
    expect(existsSync(join(app.data, "update/install.log"))).toBe(false);
  });
});
