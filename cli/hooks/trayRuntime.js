// Lazy install systray2 for macOS/Linux into USER_DATA_DIR/runtime/node_modules.
// Windows uses PowerShell NotifyIcon (no binary) → no systray needed.
// This keeps the published npm tarball free of unsigned Go binaries that
// trigger antivirus false positives (e.g. Kaspersky flagging tray_windows.exe).
//
// We use the maintained `systray2` fork. The original `systray@1.0.5` package
// bundles a 2017 x86_64 Go binary whose Mach-O headers are rejected by modern
// dyld (macOS 14+), so the tray silently fails to register on Apple Silicon.
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const { getRuntimeDir, getRuntimeNodeModules, retainRuntimeDependency, runRuntimeInstall, summarizeNpmError } = require("./sqliteRuntime");

const SYSTRAY_PKG = "systray2";
const SYSTRAY_VERSION = "2.1.4";
const LEGACY_SYSTRAY_PKG = "systray";

function hasSystray() {
  try {
    return JSON.parse(fs.readFileSync(path.join(getRuntimeNodeModules(), SYSTRAY_PKG, "package.json"), "utf8")).version === SYSTRAY_VERSION;
  } catch { return false; }
}

// Remove the legacy `systray` package from all known locations.
// On Windows it was an AV false-positive risk; on macOS/Linux its bundled
// binary is broken on modern OS versions.
function cleanupLegacySystray({ silent = false } = {}) {
  // 1) Runtime dir: ~/.kitsune-router/runtime/node_modules/systray (or %APPDATA% on Win)
  // 2) npm global nested: <npm_prefix>/node_modules/kitsunerouter/node_modules/systray
  //    __dirname here = <pkg root>/hooks → up 1 = pkg root
  const targets = [
    path.join(getRuntimeNodeModules(), LEGACY_SYSTRAY_PKG),
    path.join(__dirname, "..", "node_modules", LEGACY_SYSTRAY_PKG)
  ];
  for (const dir of targets) {
    if (fs.existsSync(dir)) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        if (!silent) console.log(`[kitsunerouter][runtime] removed legacy systray: ${dir}`);
      } catch (e) {
        if (!silent) console.warn(`[kitsunerouter][runtime] failed to remove ${dir}: ${e.message}`);
      }
    }
  }
}

// systray2's npm tarball sometimes ships the bundled Go binary without the
// executable bit set on macOS, causing spawn() to fail with EACCES. Set +x
// best-effort so the tray actually starts.
function chmodSystrayBin({ silent = false } = {}) {
  if (process.platform === "win32") return;
  const binName = process.platform === "darwin" ? "tray_darwin_release" : "tray_linux_release";
  const binPath = path.join(getRuntimeNodeModules(), SYSTRAY_PKG, "traybin", binName);
  if (!fs.existsSync(binPath)) return;
  try {
    fs.chmodSync(binPath, 0o755);
  } catch (e) {
    if (!silent) console.warn(`[kitsunerouter][runtime] chmod tray bin failed: ${e.message}`);
  }
}

// Postinstall remains synchronous. During a launch, a missing optional tray
// must not block signal delivery or prevent the gateway from serving.
function installDuringLaunch(runtime, signal) {
  return new Promise(resolve => {
    const installer = spawn(runtime.command, ["--no-env-file", "install", "--production", "--ignore-scripts"], {
      cwd: getRuntimeDir(), stdio: "ignore", windowsHide: true,
    });
    const cancel = () => installer.kill("SIGKILL");
    const timer = setTimeout(cancel, 120000);
    const done = code => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      installer.off("error", failed);
      installer.off("exit", done);
      resolve(code === 0 && !signal.aborted);
    };
    const failed = () => done(1);
    installer.once("error", failed);
    installer.once("exit", done);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

function installTrayDependencies({ silent }) {
  const cwd = getRuntimeDir();
  if (!silent) console.log("⏳ Installing system tray (first run)...");
  const res = runRuntimeInstall({ cwd, timeout: 120000 });
  if (!res.ok && !silent) {
    const reason = summarizeNpmError(res.stderr);
    console.warn("⚠️  System tray install failed — tray disabled");
    console.warn(`   Reason: ${reason}`);
    const repair = "bun install --production --ignore-scripts";
    console.warn(`   Retry:  cd "${cwd}" && ${repair}`);
  }
  return res.ok;
}

// Public: ensure systray2 is installed on macOS/Linux only.
// Windows skips entirely (uses PowerShell tray).
function ensureTrayRuntime({ silent = false, signal, runtime } = {}) {
  if (signal?.aborted || !["win32", "darwin", "linux"].includes(process.platform) ||
      (signal && process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)) {
    return { systray: false, skipped: true };
  }
  // Always evict the legacy `systray` package — its binary is broken on
  // modern macOS and an AV false-positive on Windows.
  cleanupLegacySystray({ silent });

  if (process.platform === "win32") {
    return { systray: false, skipped: true };
  }
  retainRuntimeDependency(SYSTRAY_PKG, SYSTRAY_VERSION);
  if (hasSystray()) {
    chmodSystrayBin({ silent });
    if (!silent) console.log("✅ System tray ready");
    return { systray: true };
  }
  const complete = ok => {
    const systray = ok && hasSystray();
    if (systray) chmodSystrayBin({ silent });
    if (ok && !systray && !silent) console.warn("⚠️  System tray unavailable — tray disabled");
    return { systray };
  };
  if (signal) return installDuringLaunch(runtime, signal).then(complete);
  return complete(installTrayDependencies({ silent }));
}

module.exports = { ensureTrayRuntime };
