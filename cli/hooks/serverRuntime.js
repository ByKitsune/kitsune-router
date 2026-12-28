const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { spawnSync } = require("node:child_process");

function probeBuiltinBunSqlite() {
  if (!process.versions.bun) return false;
  try {
    const { Database } = require("bun:sqlite");
    const db = new Database(":memory:");
    try { return db.query("SELECT 1 AS ready").get()?.ready === 1; }
    finally { db.close(); }
  } catch { return false; }
}

// Pure-Bun launcher: the server interpreter is always Bun. When the CLI
// itself is not already running on Bun, a `bun` binary on PATH is probed for
// version >=1.4.4 and a working built-in bun:sqlite; there is no Node
// fallback (KITSUNE_ROUTER_RUNTIME is no longer consulted).
function bunRequiredError() {
  return new Error("Kitsune Router requires the Bun runtime (>=1.4.4) with built-in bun:sqlite. Install Bun (https://bun.sh/install) or run the CLI with Bun (for example: env bun cli.js).");
}

function requireSupportedBun(version) {
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) throw bunRequiredError();
  const [major, minor, patch] = version.split(".").map(Number);
  if (major < 1 || (major === 1 && (minor < 4 || (minor === 4 && patch < 4)))) throw bunRequiredError();
}

function resolveServerInterpreter(env = process.env) {
  if (process.versions.bun) {
    requireSupportedBun(process.versions.bun);
    return { command: process.execPath, bun: true, bunSqlite: probeBuiltinBunSqlite() };
  }

  const executable = process.platform === "win32" ? "bun.exe" : "bun";
  const probe = spawnSync(executable, ["--no-env-file", "-e", `
    const { probeBuiltinBunSqlite } = require(process.argv[1]);
    console.log(JSON.stringify({ version: process.versions.bun, command: process.execPath, bunSqlite: probeBuiltinBunSqlite() }));
  `, __filename], {
    env, encoding: "utf8", timeout: 3000, windowsHide: true,
  });
  if (probe.status !== 0 || !probe.stdout) throw bunRequiredError();
  let parsed;
  try {
    parsed = JSON.parse(probe.stdout);
  } catch { throw bunRequiredError(); }
  const { version, command, bunSqlite } = parsed;
  requireSupportedBun(version);
  if (typeof command !== "string" || !path.isAbsolute(command)) throw bunRequiredError();
  return { command, bun: true, bunSqlite: bunSqlite === true };
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

// Published packages carry app/. A source checkout instead uses the completed
// standalone output produced by the root build (including workspace nesting).
// Do not launch the raw source server or silently fall back to development mode.
function resolveServerRuntime(cliDirectory) {
  const project = path.resolve(cliDirectory, "..");
  const packaged = path.join(cliDirectory, "app");
  const candidates = [packaged];
  try {
    const metadata = JSON.parse(fs.readFileSync(path.join(project, "package.json"), "utf8"));
    if (metadata.name === "kitsune-router-app" && isFile(path.join(project, "next.config.mjs"))) {
      const standalone = path.join(project, ".next", "standalone");
      // A checkout can retain cli/app from a previous package build. Its fresh
      // root build is authoritative; never let that old bundle shadow it.
      candidates.unshift(standalone, path.join(standalone, path.basename(project)));
    }
  } catch {
    // A published CLI has no source project beside it.
  }
  for (const directory of candidates) {
    if (!isFile(path.join(directory, "server.js"))) continue;
    const buildDirectory = [".next-cli-build", ".next"].find(name =>
      isFile(path.join(directory, name, "BUILD_ID")));
    if (!buildDirectory) continue;
    const custom = path.join(directory, "custom-server.js");
    // Source output is ready only after postbuild copies the custom server's
    // startup closure. Packaged cli/app retains its optional-wrapper contract.
    if (directory !== packaged && ![custom, path.join(directory, "shutdown-lifecycle.cjs"),
      path.join(directory, "cli", "hooks", "dataDirectory.js")].every(isFile)) continue;
    return {
      directory,
      serverPath: isFile(custom) ? custom : path.join(directory, "server.js"),
    };
  }
  throw new Error("Production standalone build not found. In a source checkout run 'bun install --frozen-lockfile && bun run build'; for a packaged CLI reinstall @bykitsune/router.");
}

// A busy address belongs to someone else. Never try to free it by PID, image
// or command line. The bind also resolves hostnames to an actual local address.
function checkListenAddress(host, port) {
  return new Promise((resolve, reject) => {
    const listener = net.createServer(socket => socket.destroy());
    listener.once("error", reject);
    listener.listen({ host, port, exclusive: true }, () => {
      const address = listener.address().address;
      listener.close(error => error ? reject(error) : resolve(address));
    });
  });
}

// A TCP check alone cannot distinguish our wrapper from a competing launcher
// that won a bind race. Only legacy packages without custom-server.js need it.
function waitServerReady(child, { managed, host, port, signal, timeoutMs = 15000 }) {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    let retry, socket, done = false;
    const cancel = () => finish(false);
    const deadline = setTimeout(cancel, timeoutMs);
    function finish(ready) {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      clearTimeout(retry);
      signal.removeEventListener("abort", cancel);
      child.off("message", onMessage);
      socket?.destroy();
      resolve(ready);
    }
    function onMessage(message) {
      if (message?.type === "kitsune-router:listening" && message.port === port) finish(true);
    }
    function retryConnect() {
      if (done) return;
      socket.destroy();
      retry = setTimeout(connect, 100);
    }
    function connect() {
      socket = net.connect({ host, port }, () => finish(true));
      socket.once("error", retryConnect);
    }
    signal.addEventListener("abort", cancel, { once: true });
    if (managed) child.on("message", onMessage);
    else connect();
  });
}

// Hide to Tray and the packaged updater both transfer ownership to a new
// launcher. A spawn or a TCP listener alone confirms neither the selected
// package nor a working tray. Disconnect before acceptance cancels its boot.
async function waitForLauncher(child, { port, address, version, tray, timeoutMs = 20000 }) {
  const startup = new AbortController();
  const cancel = () => startup.abort();
  let accepted = false;
  const receive = message => {
    if (message?.type !== "kitsune-router:handoff-ready" || accepted) return;
    if (!child.connected || message.port !== port || message.address !== address ||
        message.version !== version || message.tray !== tray) return cancel();
    accepted = true;
    try { child.send({ type: "kitsune-router:accept-handoff", port }, error => { if (error) cancel(); }); }
    catch { cancel(); }
  };
  child.on("message", receive);
  child.once("error", cancel);
  child.once("exit", cancel);
  child.once("close", cancel);
  child.once("disconnect", cancel);
  try {
    const ready = await waitServerReady(child, { managed: true, port, signal: startup.signal, timeoutMs });
    return ready && accepted && !startup.signal.aborted;
  } finally {
    child.off("message", receive);
    child.off("exit", cancel);
    child.off("close", cancel);
    child.off("disconnect", cancel);
    if (child.connected) child.disconnect();
    child.unref();
  }
}

module.exports = {
  resolveServerRuntime, resolveServerInterpreter, probeBuiltinBunSqlite, checkListenAddress, waitServerReady, waitForLauncher,
};
