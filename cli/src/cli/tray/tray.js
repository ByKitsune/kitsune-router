const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

let trayInstance = null;
let isWinTray = false;
let stopWatchingTray = null;
let disposing;
const TRAY_READY_TIMEOUT_MS = 3000;

function reportTrayError(options, error) {
  let failure = error?.message ? error : new Error(String(error || "Tray startup failed"));
  if (process.platform === "darwin" && (error?.code === "EBADARCH" || error?.errno === -86 ||
      /(?:error -86|bad cpu type|EBADARCH)/i.test(failure.message))) {
    failure = new Error("The installed tray executable is incompatible with this Mac. The Intel tray requires Rosetta 2 on Apple Silicon. Use --no-tray for the terminal menu or --foreground for supervision.");
  }
  if (typeof options.onError === "function") options.onError(failure);
  else process.stderr.write(`[kitsunerouter] tray failed to start: ${failure.message}\n`);
}

function ownedTrayProcess(instance) {
  try { return instance._process || (typeof instance.process === "function" ? instance.process() : null); }
  catch { return null; }
}

function watchTrayReadiness(instance, options, promiseReady) {
  let ready = false, stopped = false;
  let child;
  const cancel = () => {
    stopped = true;
    clearTimeout(timer);
    child?.off?.("error", fail);
    child?.off?.("exit", exited);
    child?.off?.("close", exited);
    if (stopWatchingTray === cancel) stopWatchingTray = null;
  };
  const acknowledge = () => {
    if (ready || stopped) return;
    // Some adapters publish their process handle only at the native handshake.
    watchChild();
    if (stopped) return;
    ready = true;
    clearTimeout(timer);
    // Keep watching the actual child after startup. A dead icon must never
    // authorize a later Hide or dispose a newer tray.
    options.onReady?.();
  };
  const fail = error => {
    if (stopped || trayInstance !== instance) return;
    void killTray();
    reportTrayError(options, error);
  };
  const exited = (code, signal) => fail(new Error(`Tray process exited ${ready ? "after startup" : "before startup"} (${signal || code})`));
  const timer = setTimeout(() => fail(new Error(`No tray startup handshake within ${TRAY_READY_TIMEOUT_MS}ms`)), TRAY_READY_TIMEOUT_MS);
  stopWatchingTray = cancel;
  function watchChild() {
    if (child) return;
    child = ownedTrayProcess(instance);
    if (!child) return;
    child.once?.("error", fail);
    child.once?.("exit", exited);
    child.once?.("close", exited);
    if (child.exitCode != null || child.signalCode != null) exited(child.exitCode, child.signalCode);
  }
  watchChild();
  if (stopped) return;
  try {
    if (promiseReady) Promise.resolve(instance.ready()).then(acknowledge, fail);
    else { instance.onReady(acknowledge); instance.onError(fail); }
  } catch (error) { fail(error); }
}

/**
 * Get icon base64 from file — used for systray (mac/linux)
 */
function getIconBase64() {
  const isWin = process.platform === "win32";
  const iconFile = isWin ? "icon.ico" : "icon.png";
  try {
    const iconPath = path.join(__dirname, iconFile);
    if (fs.existsSync(iconPath)) {
      return fs.readFileSync(iconPath).toString("base64");
    }
  } catch (e) {}
  // Fallback: minimal green dot icon (PNG)
  return "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAABGdBTUEAALGPC/xhBQAAAAlwSFlzAAALEwAACxMBAJqcGAAAAHpJREFUOE9jYBgFgwEwMjIy/Gdg+P8fyP4PxP8ZGBgEcBnGyMjIsICBgSEAhyH/gfgBUNN8XJoZsdkCVL8Ah+b/QPwbqvkBMvk/AwMDAzYX/GdgYAhAN+A/SICRWAMYGfFEJSMjzriEiwDR/xmIa2RkZCSqnZERb3QCAAo3KxzxbKe1AAAAAElFTkSuQmCC";
}

/**
 * Check if system tray is supported on current OS
 * Supported: macOS, Windows, Linux (with GUI)
 */
function isTraySupported() {
  const platform = process.platform;
  if (!["darwin", "win32", "linux"].includes(platform)) {
    return false;
  }
  if (platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return false;
  }
  return true;
}

/**
 * Initialize system tray with menu
 * @param {Object} options - { host, port, smol, onQuit, onOpenDashboard, onReady, onError }
 * @returns {Object|null} tray instance or null if not supported/failed
 */
function initTray(options) {
  if (!isTraySupported()) {
    reportTrayError(options, new Error("System tray is unavailable without a supported graphical session"));
    return null;
  }

  if (trayInstance) {
    reportTrayError(options, new Error("A tray is already active"));
    return null;
  }

  // Windows uses PowerShell NotifyIcon (AV-safe), others use systray
  if (process.platform === "win32") {
    return initWindowsTray(options);
  }
  return initUnixTray(options);
}

/**
 * Build menu items array shared between platforms
 */
function buildMenuItems(port, autostartEnabled) {
  return [
    { title: `Kitsune Router (Port ${port})`, tooltip: "Server is running", enabled: false },
    { title: "Open Dashboard", tooltip: "Open in browser", enabled: true },
    {
      title: autostartEnabled ? "✓ Auto-start Enabled" : "Enable Auto-start",
      tooltip: "Run on OS startup",
      enabled: true
    },
    { title: "Quit", tooltip: "Stop server and exit", enabled: true }
  ];
}

// Menu item indexes
const MENU_INDEX = { STATUS: 0, DASHBOARD: 1, AUTOSTART: 2, QUIT: 3 };

/**
 * Get current autostart state
 */
function getAutostartEnabled() {
  try {
    const { isAutoStartEnabled } = require("./autostart");
    return isAutoStartEnabled();
  } catch (e) {
    return false;
  }
}

/**
 * Handle menu item click (shared logic)
 */
function handleClick(index, options, onAutostartToggle) {
  const { onQuit, onOpenDashboard, port } = options;
  if (index === MENU_INDEX.DASHBOARD) {
    if (onOpenDashboard) onOpenDashboard();
    else openBrowser(`http://localhost:${port}/dashboard`);
  } else if (index === MENU_INDEX.AUTOSTART) {
    const enabled = getAutostartEnabled();
    try {
      const { enableAutoStart, disableAutoStart } = require("./autostart");
      const changed = enabled ? disableAutoStart() : enableAutoStart(undefined, {
        host: options.host, port, smol: options.smol, dataDir: process.env.DATA_DIR,
      });
      if (changed) onAutostartToggle(getAutostartEnabled());
      else process.stderr.write("[kitsune-router] Could not change auto-start. Check the startup record and permissions.\n");
    } catch (e) {}
  } else if (index === MENU_INDEX.QUIT) {
    // Only the owning launcher can decide when HTTP and durable writes have
    // drained. A tray timeout must never force a successful process exit.
    if (onQuit) void onQuit();
    else void killTray();
  }
}

/**
 * Windows tray via PowerShell NotifyIcon
 */
function initWindowsTray(options) {
  const { port } = options;
  try {
    const { initWinTray } = require("./trayWin");
    const iconPath = path.join(__dirname, "icon.ico");
    const autostartEnabled = getAutostartEnabled();
    const items = buildMenuItems(port, autostartEnabled);

    const instance = initWinTray({
      iconPath,
      tooltip: `Kitsune Router - Port ${port}`,
      items,
      onClick: (index) => {
        if (trayInstance !== instance) return;
        handleClick(index, options, (newEnabled) => {
          const newTitle = newEnabled ? "✓ Auto-start Enabled" : "Enable Auto-start";
          instance.updateItem(MENU_INDEX.AUTOSTART, newTitle, true);
        });
      }
    });

    if (!instance) throw new Error("Windows tray process did not start");
    trayInstance = instance;
    isWinTray = true;
    watchTrayReadiness(instance, options, true);
    return trayInstance;
  } catch (err) {
    reportTrayError(options, err);
    return null;
  }
}

/**
 * macOS/Linux tray via systray binary
 *
 * Prefers `systray2` (active fork of `systray`, ships newer
 * getlantern/systray-portable binaries that work on macOS 14+ and Apple
 * Silicon under Rosetta). Falls back to legacy `systray@1.0.5` if systray2
 * is not available, though that binary's Mach-O headers are rejected by
 * modern dyld and the icon will not appear.
 */
function resolveSystray() {
  let runtimeDir = null;
  try {
    const { getRuntimeNodeModules } = require("../../../hooks/sqliteRuntime");
    runtimeDir = getRuntimeNodeModules();
  } catch (e) {}

  // 1) systray2 in runtime dir (where ensureTrayRuntime installs it)
  if (runtimeDir) {
    try { return { mod: require(path.join(runtimeDir, "systray2")).default, isV2: true }; } catch (e) {}
  }
  // 2) systray2 resolvable from the package's own node_modules / NODE_PATH
  try { return { mod: require("systray2").default, isV2: true }; } catch (e) {}
  // 3) Legacy systray fallback (unlikely to render on modern macOS)
  try { return { mod: require("systray").default, isV2: false }; } catch (e) {}
  if (runtimeDir) {
    try { return { mod: require(path.join(runtimeDir, "systray")).default, isV2: false }; } catch (e) {}
  }
  return null;
}

function chmodTrayBin(pkgName) {
  // systray2's npm tarball occasionally lands without +x on the bundled Go
  // binary (observed on macOS). spawn() then fails with EACCES. Best-effort
  // chmod on every init avoids a hard-to-diagnose silent tray failure.
  try {
    const { getRuntimeNodeModules } = require("../../../hooks/sqliteRuntime");
    const binName = process.platform === "darwin" ? "tray_darwin_release" : "tray_linux_release";
    const candidates = [
      path.join(getRuntimeNodeModules(), pkgName, "traybin", binName),
      path.join(__dirname, "..", "..", "..", "node_modules", pkgName, "traybin", binName)
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) fs.chmodSync(p, 0o755);
    }
  } catch (e) {}
}

function initUnixTray(options) {
  const { port } = options;
  try {
    const resolved = resolveSystray();
    if (!resolved) { reportTrayError(options, new Error("System tray dependency is unavailable")); return null; }
    const { mod: SysTray, isV2 } = resolved;

    chmodTrayBin(isV2 ? "systray2" : "systray");

    const autostartEnabled = getAutostartEnabled();
    const items = buildMenuItems(port, autostartEnabled);

    const menu = {
      icon: getIconBase64(),
      // The bundled icon.png is a full-color RGBA logo. Don't mark it as a
      // template icon: macOS would then render it as a solid white square
      // because template mode only uses the alpha channel.
      isTemplateIcon: false,
      title: "",
      tooltip: `Kitsune Router - Port ${port}`,
      items
    };

    const instance = new SysTray({ menu, debug: false, copyDir: true });
    trayInstance = instance;
    isWinTray = false;

    instance.onClick((action) => {
      if (trayInstance !== instance) return;
      handleClick(action.seq_id, options, (newEnabled) => {
        instance.sendAction({
          type: "update-item",
          item: {
            title: newEnabled ? "✓ Auto-start Enabled" : "Enable Auto-start",
            tooltip: "Run on OS startup",
            enabled: true
          },
          seq_id: MENU_INDEX.AUTOSTART
        });
      });
    });

    watchTrayReadiness(trayInstance, options, isV2);

    return trayInstance;
  } catch (err) {
    if (trayInstance) void killTray();
    reportTrayError(options, err);
    return null;
  }
}

/**
 * Kill tray, wait Go binary fully exit (returns Promise).
 * Critical for hide-to-tray: macOS must release NSStatusItem before bgProcess
 * spawns a new tray, otherwise the new icon silently fails to register.
 */
function killTray() {
  if (!trayInstance) return disposing ?? Promise.resolve();
  const instance = trayInstance;
  stopWatchingTray?.();
  trayInstance = null;
  disposing = disposeTrayInstance(instance, isWinTray);
  return disposing;
}

function disposeTrayInstance(instance, wasWin) {
  if (!instance) return Promise.resolve();

  if (wasWin) {
    try { return Promise.resolve(instance.kill()).catch(() => {}); }
    catch { return Promise.resolve(); }
  }

  // Unix: get the Go tray child process handle.
  const proc = ownedTrayProcess(instance);

  // Graceful shutdown: send {type:"exit"} via IPC so the Go binary can call
  // systray.Quit() and release NSStatusItem. SIGKILL leaves a ghost icon on
  // the macOS menubar until logout, causing duplicate icons after re-spawn.
  const quit = graceful => {
    try { Promise.resolve(instance.kill(graceful)).catch(() => {}); } catch {}
  };
  if (proc && (proc.exitCode != null || proc.signalCode != null)) {
    quit(false);
    return Promise.resolve();
  }

  if (!proc || !proc.pid) {
    quit(true);
    quit(false);
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let done = false;
    let termTimer, killTimer, deadline;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(termTimer); clearTimeout(killTimer); clearTimeout(deadline);
      proc.off?.("exit", finish);
      proc.off?.("close", finish);
      quit(false);
      resolve();
    };

    proc.once("exit", finish);
    proc.once("close", finish);
    quit(true);
    if (done) return;

    // Escalate: SIGTERM after 800ms, SIGKILL after 1600ms if still alive.
    termTimer = setTimeout(() => { try { proc.kill("SIGTERM"); } catch (e) {} }, 800);
    killTimer = setTimeout(() => { try { proc.kill("SIGKILL"); } catch (e) {} }, 1600);

    deadline = setTimeout(finish, 3000);
  });
}

/**
 * Open browser
 */
function openBrowser(url) {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "rundll32.exe" : "xdg-open";
  const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
  const opener = spawn(command, args, { windowsHide: true, stdio: "ignore" });
  const failed = () => console.log(`Open browser manually: ${url}`);
  opener.once("error", failed);
  opener.once("exit", code => { if (code !== 0) failed(); });
  opener.unref();
}

module.exports = { initTray, killTray, openBrowser };
