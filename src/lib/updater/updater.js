// Loaded by the packaged Bun launcher, never by the application server or an
// independently executable helper. The current CLI owns the drain, installation
// and handoff; installing must not depend on a PID file or a TCP liveness poll.
const { execFile, spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");

function installEnvironment() {
  // The package manager must neither run lifecycle scripts nor inherit the
  // dashboard credentials, provider keys, preload hooks or peer proof.
  const env = {};
  for (const name of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "TEMP", "TMP", "TMPDIR",
    "XDG_CONFIG_HOME", "BUN_INSTALL", "BUN_INSTALL_CACHE_DIR", "BUN_INSTALL_GLOBAL_DIR", "BUN_INSTALL_BIN",
    "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "NODE_EXTRA_CA_CERTS"]) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return env;
}

async function checkGlobalInstallation(options, directory, name, signal) {
  // Match install.sh: use the actual global package root, not a PATH shim,
  // a local dependency, a bunx cache entry or the caller's working directory.
  const { stdout } = await promisify(execFile)(process.execPath, ["--no-env-file", "pm", "-g", "ls"], {
    ...options, timeout: 3000, maxBuffer: 256 * 1024, signal,
  });
  const root = /^([^\r\n]+) node_modules\b/.exec(stdout)?.[1];
  if (!root || !path.isAbsolute(root) || path.join(fs.realpathSync(root), "node_modules", name) !== directory ||
      fs.realpathSync(directory) !== directory) throw new Error("NOT_GLOBAL_INSTALLATION");

  // Updating replaces the package tree. Refuse rather than erasing state
  // or losing package-local authentication and network policy on restart.
  const insidePackage = location => {
    const relative = path.relative(directory, location);
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  if (insidePackage(process.env.DATA_DIR) || insidePackage(fs.realpathSync(process.env.DATA_DIR)) ||
      [directory, path.join(directory, "app")].some(dir => fs.readdirSync(dir).some(file => /^\.env(?:\.|$)/.test(file)))) {
    throw new Error("PACKAGE_LOCAL_STATE");
  }
}

async function relaunch({ directory, address, port, tray, showLog, smol, recoveryMode, pkg }, waitForLauncher, version) {
  const entry = path.join(directory, "cli.js");
  if (!version || globalThis.Bun.semver.order(version, pkg.version) < 0 || fs.realpathSync(directory) !== directory ||
      !fs.lstatSync(entry).isFile() || !fs.lstatSync(path.join(directory, "app/custom-server.js")).isFile()) {
    return false;
  }

  // Only the replacement CLI gets the original launcher's operator settings.
  // It resolves the same DATA_DIR and secrets, and generates a fresh peer proof.
  const env = { ...process.env, TRAY_MODE: tray ? "1" : "0", KITSUNE_ROUTER_LAUNCH_HANDOFF: "1" };
  delete env.KITSUNE_ROUTER_PEER_TOKEN;
  delete env.KITSUNE_ROUTER_LAUNCH_ADDRESS;
  delete env.KITSUNE_ROUTER_MANAGED_SHUTDOWN;
  if (recoveryMode) env.KITSUNE_ROUTER_DISABLE_MITM = "1";
  const child = spawn(process.execPath, ["--no-env-file", "--dns-result-order=ipv4first", entry,
    "--skip-update", "--no-browser", "--host", address, "--port", String(port),
    ...(tray ? ["--tray"] : []), ...(showLog ? ["--log"] : []), ...(smol ? ["--smol"] : [])], {
    env, detached: true, windowsHide: true, shell: false, stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  return waitForLauncher(child, { port, address, version, tray });
}

function prepareUpdate(options) {
  const { child, message, address, port, directory, pkg, onCancel } = options;
  const { id, statusPort, lingerMs } = message;
  const { BRAND } = require(path.join(directory, "app/branding/identity.mjs"));
  if (!process.versions.bun || pkg.name !== BRAND.npmPackage || !/^[a-f0-9-]{36}$/.test(id) ||
      !Number.isInteger(statusPort) || statusPort < 1 || statusPort > 65535 ||
      !Number.isInteger(lingerMs) || lingerMs < 0 || lingerMs > 60000) throw new Error("INVALID_UPDATE");
  const { checkListenAddress, waitForLauncher } = require(path.join(directory, "hooks/serverRuntime.js"));
  const { installedVersion } = require(path.join(directory, "src/cli/utils/releaseVersion.js"));
  const { shutdownGraceMs } = require(path.join(directory, "hooks/serverShutdown.js"));
  const statusDir = path.join(process.env.DATA_DIR, "update");
  const state = {
    phase: "starting", packageName: pkg.name, startedAt: Date.now(), finishedAt: null,
    attempt: 0, maxRetries: 1, done: false, success: false, exitCode: null, error: null, logTail: [],
  };
  const server = http.createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "GET" || (req.url !== "/update/status" && req.url !== "/")) {
      res.writeHead(404).end();
    } else if (req.headers.authorization !== `Bearer ${id}`) {
      res.writeHead(401).end();
    } else {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(state));
    }
  });
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kitsune-router-update-"));
  const installOptions = { cwd, env: installEnvironment(), windowsHide: true, shell: false };
  const preparation = new AbortController();
  let ready = false;
  let committed = false;
  let finishing = false;
  let timer = setTimeout(cancel, 6000);

  function record(phase) {
    state.phase = phase;
    // Never store a bearer token, subprocess output or an exception string.
    const temporary = path.join(statusDir, `status.${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, JSON.stringify(state), { flag: "wx", mode: 0o600 });
      fs.renameSync(temporary, path.join(statusDir, "status.json"));
    } catch {
      // The private HTTP status remains authoritative if persistence fails.
      try { fs.unlinkSync(temporary); } catch { /* Nothing published. */ }
    }
  }

  function finalize(error) {
    state.done = true;
    state.success = !error;
    state.error = error;
    state.finishedAt = Date.now();
    record(error ? "error" : "done");
  }

  function close() {
    clearTimeout(timer);
    child.off("message", receive);
    preparation.abort();
    server.close();
    server.closeAllConnections?.();
    try { fs.rmdirSync(cwd); } catch { /* Never recursively remove unexpected files. */ }
  }

  function send(type) {
    if (!child.connected) return cancel();
    try { child.send({ type, id, port }, error => { if (error) cancel(); }); }
    catch { cancel(); }
  }

  function cancel() {
    if (preparation.signal.aborted || finishing) return;
    if (committed) finalize("Shutdown was not confirmed");
    close();
    onCancel();
    send("kitsune-router:update-rejected");
  }

  function receive(reply) {
    if (reply?.id !== id || reply.port !== port) return;
    if (reply.type === "kitsune-router:update-cancel") return cancel();
    if (reply.type === "kitsune-router:update-commit" && ready && !committed) {
      clearTimeout(timer);
      timer = setTimeout(cancel, shutdownGraceMs());
      committed = true;
      record("waitingForExit");
      send("kitsune-router:update-accepted");
    }
  }

  async function prepare() {
    server.on("error", cancel);
    server.listen({ host: "127.0.0.1", port: statusPort, exclusive: true });
    await once(server, "listening");
    await checkGlobalInstallation(installOptions, directory, pkg.name, preparation.signal);
    if (preparation.signal.aborted) return;
    // Another owner may already have upgraded this installation on disk.
    // Don't stop the running gateway to overwrite an unseen replacement.
    if (installedVersion(directory, pkg.name) !== pkg.version) throw new Error("INSTALLATION_CHANGED");
    fs.mkdirSync(statusDir, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(statusDir).isDirectory()) throw new Error("INVALID_STATUS_DIRECTORY");
    ready = true;
    send("kitsune-router:update-ready");
  }

  async function complete(cleanExit) {
    finishing = true;
    clearTimeout(timer);
    let error = "Server did not shut down cleanly";
    if (cleanExit && committed) {
      try {
        error = "Application address unavailable";
        await checkListenAddress(address, port);
        error = "The installed launcher changed during shutdown";
        if (fs.realpathSync(directory) !== directory || installedVersion(directory, pkg.name) !== pkg.version) {
          throw new Error("INSTALLATION_CHANGED");
        }
        error = "Package installation failed";
        state.attempt = 1;
        record("installing");
        const installer = spawn(process.execPath, ["--no-env-file", "add", "-g", `${pkg.name}@latest`, "--ignore-scripts"], {
          ...installOptions, stdio: "ignore", timeout: 180000,
        });
        const [code, signal] = await once(installer, "exit");
        state.exitCode = code;
        if (code === 0 && !signal) {
          error = "Replacement launcher did not confirm readiness";
          record("relaunching");
          if (await relaunch(options, waitForLauncher, installedVersion(directory, pkg.name))) error = null;
        }
      } catch { /* Keep the fixed failure for this phase; never publish raw diagnostics. */ }
    }
    finalize(error);
    await new Promise(resolve => setTimeout(resolve, lingerMs));
    close();
    return state.success;
  }

  child.on("message", receive);
  prepare().catch(cancel);
  return { get committed() { return committed; }, cancel, complete };
}

module.exports = { prepareUpdate };
