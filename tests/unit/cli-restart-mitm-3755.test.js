import { afterEach, describe, expect, it } from "vitest";
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import net from "node:net";

const fixtures = [];
afterEach(async () => {
  for (const { root, children } of fixtures.splice(0)) {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      await child.exited;
      child.terminal?.close();
    }
    rmSync(root, { recursive: true, force: true });
  }
});

// Real Bun launcher, managed HTTP wrapper, shutdown hooks and system signals.
// The app is loopback-only. No desktop integration, host identity, registry,
// installer or provider is ever needed by the fixture.
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "kitsune launcher "));
  const children = [];
  fixtures.push({ root, children });
  const data = join(root, "state");
  const write = (name, value) => {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, value);
  };
  const copy = (source, target = source) => {
    const file = join(root, target);
    mkdirSync(dirname(file), { recursive: true });
    copyFileSync(new URL(`../../${source}`, import.meta.url), file);
  };
  for (const file of ["cli.js", "hooks/serverRuntime.js", "hooks/serverShutdown.js", "hooks/sqliteRuntime.js",
    "hooks/dataDirectory.js", "hooks/runtimeSecrets.js", "hooks/installationIdentity.js", "src/cli/api/client.js",
    "src/cli/utils/input.js", "src/cli/utils/display.js", "src/cli/utils/format.js", "src/cli/utils/endpoint.js"]) {
    copy(`cli/${file}`, file);
  }
  copy("custom-server.js", "app/custom-server.js");
  copy("shutdown-lifecycle.cjs", "app/shutdown-lifecycle.cjs");
  copy("cli/hooks/dataDirectory.js", "app/cli/hooks/dataDirectory.js");
  write("state/machine-id", "synthetic-machine");
  write("state/auth/cli-secret", "synthetic-client");
  write("package.json", JSON.stringify({ name: "launcher-fixture", version: "1.0.0" }));
  write("app/.next/BUILD_ID", "synthetic-build");
  write("hooks/trayRuntime.js", `exports.ensureTrayRuntime = () => console.log('tray setup requested');`);
  write("src/cli/tray/tray.js", `exports.initTray = options => options.onReady(); exports.killTray = () => Promise.resolve();`);
  write("guard.js", `import https from 'node:https'; https.get = () => { throw new Error('No external update checks'); };`);
  write("app/server.js", `
    const fs = require('node:fs');
    const http = require('node:http');
    const { registerShutdownHook } = require('./shutdown-lifecycle.cjs');
    const record = value => fs.appendFileSync('trace', value + '\\n');
    record('launch:' + process.env.TRAY_MODE + ':' + (process.env.KITSUNE_ROUTER_DISABLE_MITM || '0'));
    console.log('fixture stdout');
    console.error('fixture stderr');
    registerShutdownHook('usage', 30, async () => {
      await Bun.sleep(60);
      record('drained');
    });
    const server = http.createServer((req, res) => {
      if (req.url === '/stop') { res.end('stopping'); process.emit('SIGTERM'); return; }
      if (req.url === '/fail') process.exit(23);
      if (req.url === '/signal') process.kill(process.pid, 'SIGKILL');
      if (req.headers['x-kitsune-router-cli-token']) record('cli request');
      if (req.url === '/api/tunnel/status') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ tunnel: { enabled: true, running: true, shortId: 'qrs234', publicUrl: 'https://rqrs234.abc-tunnel.us' } }));
        return;
      }
      res.end(JSON.stringify({ serving: true }));
    });
    const listen = () => server.listen(Number(process.env.PORT), process.env.HOSTNAME);
    switch (process.env.FIXTURE) {
      case 'crash': process.exit(23); break;
      case 'hold': {
        const helper = http.createServer((_req, res) => { res.end('ok'); listen(); });
        helper.listen(0, '127.0.0.1', () => console.log('helper:' + helper.address().port));
        break;
      }
      default: listen();
    }
  `);
  const reservation = net.createServer();
  await new Promise((resolve, reject) => reservation.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const url = `http://127.0.0.1:${port}`;
  const trace = () => {
    const file = join(root, "app/trace");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
  };
  function run(args = [], env = {}, tty = false) {
    let output = "";
    const child = Bun.spawn([process.execPath, "--no-env-file", "--preload", "./guard.js", "cli.js",
      "--host", "127.0.0.1", "--port", String(port), ...args], {
      cwd: root, env: { HOME: root, USERPROFILE: root, APPDATA: root, DATA_DIR: data, PATH: process.env.PATH,
        DISPLAY: ":fixture", KITSUNE_ROUTER_MIGRATION: "skip", KITSUNE_ROUTER_SHUTDOWN_DEADLINE_MS: "1500",
        RUN_LIVE_TESTS: "0", MODEL_CATALOG_SYNC: "off", ...env },
      ...(tty ? { terminal: { cols: 80, rows: 24, data(_term, bytes) { output += Buffer.from(bytes).toString(); } } }
        : { stdin: "ignore", stdout: "pipe", stderr: "pipe" }),
    });
    children.push(child);
    const watchdog = setTimeout(() => child.kill("SIGKILL"), 7000);
    const consume = async stream => { for await (const bytes of stream) output += Buffer.from(bytes).toString(); };
    const streams = tty ? [] : [consume(child.stdout), consume(child.stderr)];
    const exited = child.exited.then(async code => {
      clearTimeout(watchdog);
      await Promise.all(streams);
      return code;
    });
    return { child, exited, output: () => output, waitFor: async text => {
      await expect.poll(() => output, { timeout: 2500, interval: 10 }).toContain(text);
    } };
  }
  return { root, data, url, port, write, run, trace };
}

describe("Bun foreground and tray supervision", () => {
  it.each([
    { args: [], env: { TRAY_MODE: "0" } },
    { args: ["--skip-update"], env: {} },
    { args: ["--foreground"], env: { TRAY_MODE: "1" } },
  ])("keeps a piped launcher serving without UI and propagates a worker failure: $args", async ({ args, env }) => {
    const f = await fixture();
    const instance = f.run(args, env);
    await instance.waitFor(`Server: ${f.url}`);
    expect(await (await fetch(f.url)).json()).toEqual({ serving: true });
    await fetch(f.url + "/fail", { method: "POST" }).catch(() => {});
    expect(await instance.exited).toBe(23);
    expect(f.trace()).toEqual(["launch:0:0"]);
    expect(instance.output()).not.toMatch(/tray setup|system tray|Restarting|Choose Interface/);
    if (args.includes("--foreground")) {
      expect(instance.output()).toContain("fixture stdout");
      expect(instance.output()).toContain("fixture stderr");
    }
  });

  it.skipIf(process.platform === "win32")("returns failure for a signalled worker without restarting or losing the signal reason", async () => {
    const f = await fixture();
    const instance = f.run(["--supervised"]);
    await instance.waitFor(`Server: ${f.url}`);
    await fetch(f.url + "/signal", { method: "POST" }).catch(() => {});
    expect(await instance.exited).toBe(1);
    expect(instance.output()).toContain("SIGKILL");
    expect(f.trace()).toEqual(["launch:0:0"]);
  });

  it.skipIf(process.platform === "win32")("does not confuse a helper listener with the managed app and drains once on concurrent signals", async () => {
    const f = await fixture();
    const instance = f.run(["--foreground"], { FIXTURE: "hold" });
    await instance.waitFor("helper:");
    expect(instance.output()).not.toContain("Server: ");
    const helper = Number(instance.output().match(/helper:(\d+)/)[1]);
    await fetch(`http://127.0.0.1:${helper}`);
    await instance.waitFor(`Server: ${f.url}`);
    instance.child.kill("SIGINT");
    instance.child.kill("SIGTERM");
    expect(await instance.exited).toBe(0);
    expect(f.trace()).toEqual(["launch:0:0", "drained"]);
  });

  it.skipIf(process.platform === "win32")("stops a not-yet-listening worker without a late ready announcement", async () => {
    const f = await fixture();
    const instance = f.run(["--foreground"], { FIXTURE: "hold" });
    await instance.waitFor("helper:");
    instance.child.kill("SIGHUP");
    expect(await instance.exited).toBe(0);
    expect(instance.output()).not.toContain("Server: ");
    expect(f.trace()).toEqual(["launch:0:0", "drained"]);
  });

  it("rejects a competing launch without killing its sibling or consuming a foreign PID record", async () => {
    const f = await fixture();
    const owner = f.run(["--foreground"]);
    await owner.waitFor(`Server: ${f.url}`);
    f.write("state/tunnel/cloudflared.pid", String(owner.child.pid));
    const other = f.run(["--tray", "--skip-update"]);
    expect(await other.exited).toBe(1);
    expect(other.output()).toContain("already in use");
    expect(other.output()).not.toContain("Server: ");
    expect(await (await fetch(f.url)).json()).toEqual({ serving: true });
    await fetch(f.url + "/stop", { method: "POST" });
    expect(await owner.exited).toBe(0);
    expect(readFileSync(join(f.data, "tunnel/cloudflared.pid"), "utf8")).toBe(String(owner.child.pid));
    expect(f.trace()).toEqual(["launch:0:0", "drained"]);
  });

  it.skipIf(process.platform === "win32")("does not start a replacement when shutdown interrupts tray restart backoff", async () => {
    const f = await fixture();
    const instance = f.run(["--skip-update"], { TRAY_MODE: "1", FIXTURE: "crash" });
    await instance.waitFor("Restarting in");
    instance.child.kill("SIGTERM");
    expect(await instance.exited).toBe(0);
    expect(f.trace()).toEqual(["launch:1:0"]);
    expect(instance.output()).not.toContain("Server: ");
  });

  it("bounds the #3755 tray crash loop without rewriting SQLite or legacy MITM settings", async () => {
    const f = await fixture();
    const settings = JSON.stringify({ mitmEnabled: true, theme: "dark" });
    const legacy = JSON.stringify({ settings: JSON.parse(settings) });
    f.write("state/db.json", legacy);
    const filename = join(f.data, "db/data.sqlite");
    mkdirSync(dirname(filename));
    const db = new Database(filename);
    db.exec("CREATE TABLE settings (id INTEGER PRIMARY KEY, data TEXT NOT NULL)");
    db.query("INSERT INTO settings VALUES (1, ?)").run(settings);
    db.close();
    const instance = f.run(["--tray", "--skip-update"], { FIXTURE: "crash" });
    expect(await instance.exited).toBe(23);
    expect(instance.output()).toContain("Restart limit reached");
    expect(instance.output()).not.toContain("fixture stderr");
    expect(f.trace()).toEqual(["launch:1:0", "launch:1:0", "launch:1:0", "launch:1:1"]);
    expect(readFileSync(join(f.data, "db.json"), "utf8")).toBe(legacy);
    const verify = new Database(filename, { readonly: true });
    try { expect(verify.query("SELECT data FROM settings WHERE id=1").get().data).toBe(settings); }
    finally { verify.close(); }
  }, 9000);

  it.skipIf(process.platform === "win32")("drains the worker on raw Ctrl+C in a real Bun PTY", async () => {
    const f = await fixture();
    const instance = f.run(["--skip-update"], { TRAY_MODE: "0" }, true);
    await instance.waitFor("Choose Interface");
    await instance.waitFor("(tunnel enabled)");
    expect(instance.output()).toContain(f.url);
    expect(instance.output()).not.toContain("qrs234");
    instance.child.terminal.write("\x03");
    expect(await instance.exited).toBe(0);
    expect(f.trace()).toEqual(["launch:0:0", "cli request", "drained"]);
  });

  it.each([["--tray", "--foreground"], ["--port", "123abc"], ["--host", "--tray"]])("rejects conflicting or unsafe launcher arguments %s %s before setup", async (...args) => {
    const f = await fixture();
    const instance = f.run(args);
    expect(await instance.exited).toBe(1);
    expect(instance.output()).toContain("[kitsune-router]");
    expect(existsSync(join(f.data, "secrets.json"))).toBe(false);
    expect(f.trace()).toEqual([]);
  });
});
