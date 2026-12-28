#!/usr/bin/env bun

const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const https = require("https");
const net = require("net");
const os = require("os");

// Native spinner - no external dependency
function createSpinner(text) {
  const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  let i = 0;
  let interval = null;
  let currentText = text;
  return {
    start() {
      if (process.stdout.isTTY) {
        process.stdout.write(`\r${frames[0]} ${currentText}`);
        interval = setInterval(() => {
          process.stdout.write(`\r${frames[i++ % frames.length]} ${currentText}`);
        }, 80);
      }
      return this;
    },
    stop() {
      if (interval) {
        clearInterval(interval);
        interval = null;
      }
      if (process.stdout.isTTY) {
        process.stdout.write("\r\x1b[K");
      }
    }
  };
}

const pkg = require("./package.json");
const args = process.argv.slice(2);
const APP_NAME = "kitsune-router";
const videoCommand = args[0] === "xai" && args[1] === "video";
function showHelp() {
  console.log(`Usage: ${APP_NAME} [options]

Options:
  -p, --port <port>   Port to run the server (default: 20128)
  -H, --host <host>   Host to bind (default: 0.0.0.0)
  -n, --no-browser    Don't open browser automatically
  -l, --log           Show server logs (default: hidden)
  --no-logs          Discard worker output even in foreground mode
  -t, --tray          Run in system tray mode (background)
  --no-tray          Disable tray setup and Hide to Tray; keep the terminal menu
  --disable-tray     Same as --no-tray
  --smol             Run the Bun server with more frequent GC (not a memory limit)
  --foreground       No tray, menu or internal restarts; forward server logs
  --supervised       Same as --foreground (non-TTY runs skip UI by default)
  --skip-update      Skip the launcher's update check
                     KITSUNE_ROUTER_DISABLE_UPDATE_CHECK=1 also disables dashboard notices
  --check-install    Verify the production server bundle without starting it
  -h, --help         Show this help message
  -v, --version      Show version

Commands:
  xai video --prompt "..." --output video.mp4
                     Generate a Grok Imagine video via the running gateway
                     (see: ${APP_NAME} xai video --help)`);
  process.exit(0);
}
const DEFAULT_PORT = 20128;
const DEFAULT_HOST = "0.0.0.0";
let port = DEFAULT_PORT;
let host = DEFAULT_HOST;
let foreground = false;
let trayRequested = false;
let noTray = false;
let showLog = false;
let noLogs = false;
let smol = process.execArgv.includes("--smol");
let skipUpdate = false;
let help = false;
let version = false;
let checkInstall = false;

function usageError(message) {
  console.error(`[kitsune-router] ${message}`);
  process.exit(1);
}

if (!videoCommand) {
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--port" || flag === "-p") {
      const value = args[++i];
      if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
        usageError("--port requires an integer between 1 and 65535");
      }
      port = Number(value);
    } else if (flag === "--host" || flag === "-H") {
      const value = args[++i];
      if (!value || (!net.isIP(value) && !/^[a-z0-9_][a-z0-9._-]*$/i.test(value))) {
        usageError("--host requires a bind address or hostname");
      }
      host = value;
    } else if (flag === "--log" || flag === "-l") showLog = true;
    else if (flag === "--no-logs") noLogs = true;
    else if (flag === "--smol") smol = true;
    else if (flag === "--version" || flag === "-v") version = true;
    else if (flag === "--help" || flag === "-h") help = true;
    else if (flag === "--check-install") checkInstall = true;
    else if (flag === "--skip-update") skipUpdate = true;
    else if (flag === "--tray" || flag === "-t") trayRequested = true;
    else if (flag === "--no-tray" || flag === "--disable-tray") noTray = true;
    else if (flag === "--foreground" || flag === "--supervised") foreground = true;
    else if (flag !== "--no-browser" && flag !== "-n") usageError("Unknown option. Use --help for launcher options.");
  }
  if (foreground && trayRequested) usageError("--foreground and --tray cannot be used together");
  if (noTray && trayRequested) usageError("--no-tray and --tray cannot be used together");
  if (noLogs && showLog) usageError("--no-logs and --log cannot be used together");
}

// Validate operands before informational exits: `--host -h` is a bad bind
// address, not a help request. None of these commands initializes user state.
if (version) {
  console.log(pkg.version);
  process.exit(0);
}
if (help) showHelp();
const { resolveServerRuntime, resolveServerInterpreter, checkListenAddress, waitServerReady, waitForLauncher } = require("./hooks/serverRuntime");
if (checkInstall) {
  try {
    const runtime = resolveServerRuntime(__dirname);
    console.log(`Kitsune Router ${pkg.version}: ${runtime.serverPath}`);
  } catch (error) {
    console.error(`[kitsune-router] ${error.message}`);
    process.exit(1);
  }
  process.exit(0);
}

// No TTY is normal under a supervisor. Only explicit intent selects a tray;
// neither an update flag nor a graphical environment implies that intent.
const trayMode = trayRequested || (!noTray && !foreground && process.env.TRAY_MODE === "1");
const trayDisabled = noTray || (!trayMode && process.env.TRAY_MODE === "0");
const interactive = !foreground && !trayMode && process.stdin.isTTY && process.stdout.isTTY;
const supervised = !trayMode && !interactive;

const { resolveDataDirectory } = require("./hooks/dataDirectory");
// Resolve/migrate before runtime warm-up or secret generation can create an
// empty destination. Migration failures are fatal, not a fresh-install fallback.
try { process.env.DATA_DIR = resolveDataDirectory(); }
catch (error) {
  console.error(`[kitsune-router] State migration stopped: ${error.message}`);
  process.exit(1);
}
const { ensureSqliteRuntime, buildEnvWithRuntime } = require("./hooks/sqliteRuntime");
const { buildSecretsEnv } = require("./hooks/runtimeSecrets");
const { stopOwnedServer } = require("./hooks/serverShutdown");

// Subcommands (`kitsune-router xai video …`) run against an already-running gateway
// and bypass the launcher flow (no runtime self-heal, no server spawn).
if (videoCommand) {
  const { run } = require("./src/cli/commands/xaiVideo");
  run(args.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`❌ ${err?.message || err}`);
      process.exit(1);
    });
  return;
}

// Check the selected Bun built-in engine before generating runtime state.
let runtime;
try {
  runtime = resolveServerInterpreter();
  ensureSqliteRuntime({ silent: true, runtime });
}
catch (error) {
  console.error(`[kitsune-router] SQLite startup stopped: ${error.message}`);
  process.exit(1);
}

// Auto-setup: generate + persist the runtime secrets (JWT_SECRET, API_KEY_SECRET,
// MACHINE_ID_SALT) in the user data dir on first run, so `bun add -g` is usable
// immediately with no manual .env editing. See hooks/runtimeSecrets.js for why
// the secret cannot live inside the package.
let secretsEnv = {};
try { secretsEnv = buildSecretsEnv(process.env); }
catch (error) {
  console.error(`[kitsune-router] Runtime secrets setup stopped: ${error.message}`);
  process.exit(1);
}

// Preserve a previously opted-in, recognized startup record. This only edits
// files with backups; it never loads launchd, runs VBS or invokes systemctl.
try {
  const manifest = path.join(process.env.DATA_DIR, ".migration.json");
  if (!noTray && process.env.KITSUNE_ROUTER_MIGRATION !== "skip" && fs.existsSync(manifest)) {
    const metadata = JSON.parse(fs.readFileSync(manifest, "utf8"));
    const sourceName = path.basename(metadata.source || "").replace(/^\./, "");
    if (["zenrouter", "9router"].includes(sourceName)) {
      const { migrateLegacyAutoStart } = require("./src/cli/tray/autostart");
      const migration = migrateLegacyAutoStart(__filename, { sourceName });
      for (const warning of migration.warnings) console.warn(`[kitsune-router] ${warning}`);
    }
  }
} catch (error) {
  console.warn(`[kitsune-router] Auto-start migration needs review: ${error.message}`);
}

// Configuration constants
const INSTALL_CMD_LATEST = "curl -fsSL https://raw.githubusercontent.com/ByKitsune/kitsune-router/master/install.sh | bash";

// First non-internal IPv4 — the address remote peers actually reach when bound to 0.0.0.0.
function getLanIp() {
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const i of ifaces || []) {
      if (i.family === "IPv4" && !i.internal) return i.address;
    }
  }
  return null;
}

function getDisplayHost() {
  if (host === DEFAULT_HOST) return "localhost";
  if (host === "::") return "[::1]";
  return net.isIPv6(host) ? `[${host}]` : host;
}

const RUNTIME_FLAGS = ["--no-env-file", "--dns-result-order=ipv4first"];
// Forward only the operator's memory preference, not arbitrary launcher
// flags such as preload, debugger or watch options.
if (smol) RUNTIME_FLAGS.push("--smol");

// Only the interactive menu consumes this check. Never keep a server or a
// supervisor waiting for an optional registry request.
function checkForUpdate(signal) {
  if (skipUpdate || !interactive || process.env.KITSUNE_ROUTER_DISABLE_UPDATE_CHECK === "1" ||
      process.env.KITSUNE_ROUTER_INSTALL_TYPE === "docker") return Promise.resolve(null);
  const { packageVersion } = require("./src/cli/utils/releaseVersion");
  return new Promise((resolve) => {
    const spinner = createSpinner("Checking for updates...").start();
    let resolved = false;
    let req;
    const safetyTimeout = setTimeout(() => { req.destroy(); done(null); }, 8000);

    const done = (version) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(safetyTimeout);
      spinner.stop();
      resolve(version);
    };

    const onResponse = res => {
      res.on("error", () => done(null));
      res.on("aborted", () => done(null));
      if (res.statusCode !== 200 || res.headers["content-range"]) {
        res.destroy();
        return done(null);
      }
      const chunks = [];
      let bytes = 0;
      res.on("data", chunk => {
        bytes += chunk.length;
        if (bytes > 1024 * 1024) {
          res.destroy();
          done(null);
        } else chunks.push(chunk);
      });
      res.on("end", () => {
        if (resolved || !res.complete) return done(null);
        try {
          const latest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, bytes)));
          const latestVersion = packageVersion(latest, pkg.name);
          done(latestVersion && globalThis.Bun.semver.order(latestVersion, pkg.version) > 0 ? latestVersion : null);
        } catch {
          done(null);
        }
      });
    };

    try {
      req = https.get(`https://registry.npmjs.org/${pkg.name}/latest`, { timeout: 3000, signal }, onResponse);
      req.on("error", () => done(null));
      req.on("timeout", () => { req.destroy(); done(null); });
    } catch {
      done(null);
    }
  });
}

function openBrowser(url) {
  require("./src/cli/tray/tray").openBrowser(url);
}

let serverRuntime;
try { serverRuntime = resolveServerRuntime(__dirname); }
catch (error) {
  console.error(`[kitsune-router] ${error.message}`);
  process.exit(1);
}
const { directory: standaloneDir, serverPath } = serverRuntime;
const packaged = standaloneDir === path.join(__dirname, "app");
const installType = process.env.KITSUNE_ROUTER_INSTALL_TYPE === "docker" ? "docker" : packaged ? "cli" : "source";

// Show interface selection menu
async function showInterfaceMenu(latestVersion) {
  const { selectMenu } = require("./src/cli/utils/input");
  const { clearScreen } = require("./src/cli/utils/display");
  const { getEndpoint } = require("./src/cli/utils/endpoint");

  clearScreen();

  const displayHost = getDisplayHost();

  const { tunnelEnabled, error } = await getEndpoint(port);
  const tunnelStatus = error ? " (tunnel status unavailable)" : tunnelEnabled ? " (tunnel enabled)" : "";
  const subtitle = `🚀 Server: \x1b[32mhttp://${displayHost}:${port}\x1b[0m${tunnelStatus}`;

  const menuItems = [];
  if (latestVersion) menuItems.push({ label: `Update to v${latestVersion} (current: v${pkg.version})`, action: "update" });
  menuItems.push(
    { label: "Web UI (Open in Browser)", action: "web" },
    { label: "Terminal UI (Interactive CLI)", action: "terminal" }
  );
  if (!trayDisabled) menuItems.push({ label: "Hide to Tray (Background)", action: "hide" });
  menuItems.push({ label: "Exit", action: "exit" });

  const selected = await selectMenu(`Choose Interface (v${pkg.version})`, menuItems, 0, subtitle);
  return menuItems[selected]?.action ?? "exit";
}

const MAX_RESTARTS = 2;
const RESTART_RESET_MS = 30000; // Reset counter if alive > 30s

function startServer() {
  const displayHost = getDisplayHost();
  const url = `http://${displayHost}:${port}/dashboard`;
  const shutdown = new AbortController();
  let server = null;
  let cancelReadiness;
  let restartTimer;
  let restartCount = 0;
  let recoveryMode = process.env.KITSUNE_ROUTER_DISABLE_MITM === "1";
  let cleanupPromise;
  let exiting = false;
  let inTray = false;
  let trayStartup, closeTray;
  let trayAvailable = false;
  const managed = path.basename(serverPath) === "custom-server.js";
  let interfaceStarted = false;
  let boundAddress;
  let handoff = process.env.KITSUNE_ROUTER_LAUNCH_HANDOFF === "1";
  delete process.env.KITSUNE_ROUTER_LAUNCH_HANDOFF;

  function releaseTerminal() {
    if (!interactive) return;
    if (process.stdin.isRaw) {
      // The terminal may already have disappeared on SIGHUP.
      try { process.stdin.setRawMode(false); } catch {}
    }
    process.stdin.pause();
  }

  // Only this launcher's child handle proves ownership. The managed wrapper
  // owns its helpers and DNS restoration; a PID file, port or process name
  // cannot authorize an unrelated process kill or a hosts-file edit.
  function cleanup() {
    if (cleanupPromise) return cleanupPromise;
    shutdown.abort();
    cancelReadiness?.();
    clearTimeout(restartTimer);
    releaseTerminal();
    const serverStop = server ? stopOwnedServer(server, { managed }) : Promise.resolve({ code: 0 });
    cleanupPromise = Promise.all([serverStop, trayStartup, closeTray?.()]).then(([result]) => result);
    return cleanupPromise;
  }

  async function finish(code = 0, update = null) {
    if (exiting) return;
    exiting = true;
    const result = await cleanup();
    if (update && !await update.complete(code === 0 && result.code === 0)) {
      console.error("Automatic update failed. Check the local update status before restarting manually.");
      code = 1;
    }
    process.exit(code || result.code);
  }

  // A replacement belongs to the old launcher until it accepts the exact
  // listener, package and requested desktop mode. EOF before that is a stop.
  const lostParent = () => { void finish(1); };
  if (handoff && (!managed || !process.connected)) return lostParent();
  if (managed && process.connected) process.once("disconnect", lostParent);

  function confirmListener(child) {
    const send = message => {
      try { process.send(message, error => { if (error) lostParent(); }); }
      catch { lostParent(); }
    };
    const announce = () => {
      process.off("disconnect", lostParent);
      send({ type: "kitsune-router:listening", port });
    };
    if (!handoff) return announce();
    process.once("message", reply => {
      if (reply?.type !== "kitsune-router:accept-handoff" || reply.port !== port ||
          server !== child || shutdown.signal.aborted || (trayMode && !trayAvailable)) return lostParent();
      handoff = false;
      announce();
    });
    send({ type: "kitsune-router:handoff-ready", port, address: boundAddress, version: pkg.version, tray: trayMode });
  }

  process.on("SIGINT", () => { void finish(); });
  process.on("SIGTERM", () => { void finish(); });
  process.on("SIGHUP", () => { if (!inTray) void finish(); });
  if (interactive) process.stdin.once("end", () => { if (!inTray) void finish(); });

  const latestVersionPromise = checkForUpdate(shutdown.signal);
  function initTrayIcon() {
    if (trayStartup) return trayStartup;
    if (supervised || trayDisabled) return Promise.resolve(false);
    const { signal } = shutdown;
    trayStartup = (async () => {
      try {
        const { ensureTrayRuntime } = require("./hooks/trayRuntime");
        await ensureTrayRuntime({ silent: true, signal, runtime });
      } catch {
        // A bundled tray may still be available if the optional install failed.
      }
      if (signal.aborted) return false;
      return new Promise(resolve => {
        const cancelled = () => resolve(false);
        signal.addEventListener("abort", cancelled, { once: true });
        const settle = ready => {
          signal.removeEventListener("abort", cancelled);
          trayAvailable = ready;
          resolve(ready);
        };
        const onError = err => {
          settle(false);
          inTray = false;
          if (signal.aborted) return;
          console.log("\n⚠️  No tray icon — the server keeps running.");
          if (err?.message) console.log(`   ${err.message.split("\n").join("\n   ")}`);
          console.log(`   Dashboard: ${url}\n`);
        };
        try {
          const { initTray, killTray } = require("./src/cli/tray/tray");
          closeTray = killTray;
          initTray({
            port, host: boundAddress, smol,
            onQuit: () => finish(),
            onOpenDashboard: () => openBrowser(url),
            onReady: () => settle(true),
            onError,
          });
        } catch (error) { onError(error); }
      });
    })();
    return trayStartup;
  }

  async function showInterface(address) {
    if (interfaceStarted) return;
    interfaceStarted = true;
    console.log(`Server: http://${displayHost}:${port}`);
    if (host === DEFAULT_HOST || host === "::") {
      const lanIp = getLanIp();
      const exposure = lanIp && host === DEFAULT_HOST ? `reachable at http://${lanIp}:${port} ` : "";
      console.log(`\x1b[33m⚠ Network-exposed: ${exposure}(bound ${host}). Use --host 127.0.0.1 for local-only.\x1b[0m`);
    }
    if (supervised) return;
    if (trayMode) {
      if (await initTrayIcon() && trayAvailable && !shutdown.signal.aborted) {
        inTray = true;
        console.log("\n💡 Router is now running in system tray. Close this terminal if you want.");
        console.log("   Right-click tray icon to open dashboard or quit.\n");
      }
      return;
    }
    // The interface queries tunnel status on first paint, before the user
    // enters the TUI. Never send its private CLI token to an unrelated default port.
    require("./src/cli/api/client").configure({ port, host: address });
    const latestVersion = await latestVersionPromise;
    if (shutdown.signal.aborted) return;
    void initTrayIcon();
    while (!shutdown.signal.aborted) {
      const choice = await showInterfaceMenu(latestVersion);
      if (shutdown.signal.aborted) return;
      if (choice === "update") {
        const { clearScreen } = require("./src/cli/utils/display");
        clearScreen();
        console.log(`\n⬆  Update v${pkg.version} → v${latestVersion}\n`);
        console.log(`Run this after exit:\n`);
        console.log(`   \x1b[33m${INSTALL_CMD_LATEST}\x1b[0m\n`);
        return finish();
      }
      if (choice === "exit") return finish();
      if (choice === "web") {
        openBrowser(url);
        const { pause } = require("./src/cli/utils/input");
        await pause("\nPress Enter to go back to menu...");
      } else if (choice === "terminal") {
        const { startTerminalUI } = require("./src/cli/terminalUI");
        await startTerminalUI(port);
      } else if (choice === "hide") {
        const ready = await initTrayIcon();
        if (shutdown.signal.aborted) return;
        if (!ready || !trayAvailable) {
          console.log("\nHide to Tray is unavailable. The server and terminal menu remain active.");
          const { pause } = require("./src/cli/utils/input");
          await pause("\nPress Enter to return to the menu...");
          continue;
        }
        const { clearScreen } = require("./src/cli/utils/display");
        clearScreen();
        // Hide never opts into autostart. A macOS status item must remain in
        // the login session; the other platforms need a detached launcher.
        if (process.platform === "darwin") {
          inTray = true;
          releaseTerminal();
          console.log(`Kitsune Router is running in tray (PID: ${process.pid}). Dashboard: ${url}`);
          return;
        }
        if (!managed) {
          const { pause } = require("./src/cli/utils/input");
          await pause("This server cannot confirm a background handoff. Press Enter to return...");
          continue;
        }
        const stopped = await cleanup();
        if (exiting) return;
        if (stopped.code) return finish(stopped.code);
        const background = spawn(runtime.command, [
          ...RUNTIME_FLAGS, __filename, "--tray", "--skip-update", "-p", String(port), "--host", boundAddress,
        ], {
          detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
          env: { ...process.env, KITSUNE_ROUTER_LAUNCH_HANDOFF: "1",
            ...(recoveryMode ? { KITSUNE_ROUTER_DISABLE_MITM: "1" } : {}) },
        });
        const started = await waitForLauncher(background, { port, address: boundAddress, version: pkg.version, tray: true });
        if (!started) {
          console.error("Background launcher did not confirm the server and tray. Restart the gateway manually.");
          return finish(1);
        }
        console.log(`Background launcher started (PID: ${background.pid}). Dashboard: ${url}`);
        return finish();
      }
    }
  }

  function onCrash(code, signal, stable) {
    const reason = signal ? `signal=${signal}` : `code=${code}`;
    const failure = code > 0 && code <= 255 ? code : 1;
    if (supervised || handoff) {
      console.error(`Server exited (${reason}).`);
      void finish(failure);
      return;
    }
    if (stable) restartCount = 0;
    if (restartCount >= MAX_RESTARTS) {
      if (recoveryMode) {
        console.error(`Server exited (${reason}). Restart limit reached. Use --log to inspect server output.`);
        void finish(failure);
        return;
      }
      // One last session-only recovery attempt. A crash is not permission to
      // rewrite the operator's SQLite settings or legacy JSON backups.
      recoveryMode = true;
      console.error(`Server exited (${reason}). Trying once with MITM disabled for this session.`);
      void launch();
      return;
    }
    const delay = 1000 * ++restartCount;
    console.error(`Server exited (${reason}). Restarting in ${delay / 1000}s... (${restartCount}/${MAX_RESTARTS})`);
    restartTimer = setTimeout(launch, delay);
  }

  async function launch() {
    if (shutdown.signal.aborted) return;
    try {
      const address = await checkListenAddress(boundAddress ?? host, port);
      if (shutdown.signal.aborted) return;
      // Pin restarts and desktop handoffs to the same local interface. A DNS
      // change must not move the listener out from under the terminal client.
      boundAddress = address;
      const logs = !noLogs && (foreground || showLog) ? "inherit" : "ignore";
      const child = spawn(runtime.command, [...RUNTIME_FLAGS, serverPath], {
        cwd: standaloneDir,
        // Keep the referenced server in its own POSIX process group. A
        // terminal signal then reaches the launcher once, never the worker
        // twice; disconnecting private IPC also drains an orphaned wrapper.
        detached: process.platform !== "win32",
        stdio: ["ignore", logs, logs, "ipc"],
        windowsHide: true,
        env: {
          ...buildEnvWithRuntime(process.env),
          ...secretsEnv,
          PORT: String(port),
          HOSTNAME: address,
          TRAY_MODE: trayMode ? "1" : "0",
          KITSUNE_ROUTER_INSTALL_TYPE: installType,
          KITSUNE_ROUTER_LAUNCH_ADDRESS: address,
          ...(recoveryMode ? { KITSUNE_ROUTER_DISABLE_MITM: "1" } : {}),
        },
      });
      server = child;
      let readyAt = 0;
      let update;
      let stopping = false;
      if (managed) child.on("message", message => {
        if (server !== child || shutdown.signal.aborted || message?.port !== port) return;
        if (message.type === "kitsune-router:stopping") {
          stopping = true;
          return;
        }
        if (message.type !== "kitsune-router:update" || !child.connected) return;
        const reject = () => {
          if (child.connected) child.send({ type: "kitsune-router:update-rejected", id: message.id, port }, () => {});
        };
        // Source builds and supervised services have an external upgrade owner.
        if (!readyAt || supervised || handoff || stopping || update || !packaged || installType === "docker" ||
            message.packageName !== pkg.name) return reject();
        try {
          const { prepareUpdate } = require(path.join(standaloneDir, "src/lib/updater/updater.js"));
          update = prepareUpdate({
            child, message, address, port, directory: __dirname, pkg, tray: trayMode || inTray,
            showLog, smol, recoveryMode, onCancel: () => { update = null; },
          });
        } catch { reject(); }
      });
      const readiness = new AbortController();
      cancelReadiness = () => readiness.abort();
      const exited = (code, signal) => {
        if (server !== child) return;
        server = null;
        cancelReadiness();
        // An IPC disconnect or closed port is not evidence of a clean drain.
        // Only this child's successful exit can authorize its prepared update.
        if (update?.committed && !shutdown.signal.aborted) {
          void finish(code === 0 && !signal ? 0 : 1, update);
          return;
        }
        update?.cancel();
        if (shutdown.signal.aborted) return;
        if (code === 0 || stopping) { void finish(code ?? 1); return; }
        onCrash(code, signal, readyAt !== 0 && Date.now() - readyAt >= RESTART_RESET_MS);
      };
      // "close" can wait indefinitely for an inherited descriptor. "exit"
      // owns completion; close also covers a failed spawn with no exit event.
      child.once("exit", exited);
      child.once("close", exited);
      child.on("error", error => {
        if (server !== child || shutdown.signal.aborted) return;
        console.error(`Server process error (${error.code || "spawn failed"}).`);
        void finish(1);
      });
      const reachable = address === DEFAULT_HOST ? "127.0.0.1" : address === "::" ? "::1" : address;
      const ready = await waitServerReady(child, { managed, host: reachable, port, signal: readiness.signal });
      if (server !== child || shutdown.signal.aborted) return;
      if (!ready) {
        console.error(`Server did not start listening on ${displayHost}:${port} before the startup deadline.`);
        return finish(1);
      }
      readyAt = Date.now();
      if (handoff && trayMode) {
        if (!await initTrayIcon() || !trayAvailable || server !== child || shutdown.signal.aborted) return finish(1);
      }
      if (managed && process.connected && typeof process.send === "function") confirmListener(child);
      await showInterface(reachable);
    } catch (error) {
      if (exiting) return;
      if (error.code === "EADDRINUSE") {
        console.error(`Port ${port} is already in use on ${displayHost}. Stop its owner or choose a different --port.`);
      } else {
        console.error(`[kitsune-router] Launcher failed: ${error.message}`);
      }
      await finish(1);
    }
  }

  void launch();
}

startServer();
