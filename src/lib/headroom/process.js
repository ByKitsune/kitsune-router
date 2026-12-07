import fs from "fs";
import path from "path";
import { spawn } from "child_process";
import { findHeadroomBinary, findHeadroomPython } from "./detect.js";
import {
  HEADROOM_DIR, HEADROOM_VERSION, canonicalExtras, headroomProfileStatus,
  profileCacheFile, profileExecutables, readHeadroomProfile, writeHeadroomProfile,
} from "./profile.js";

const PID_FILE = path.join(HEADROOM_DIR, "proxy.pid");
const LOG_FILE = path.join(HEADROOM_DIR, "proxy.log");
const INSTALL_LOG_FILE = path.join(HEADROOM_DIR, "install.log");
const DEFAULT_PORT = 8787;
const STARTUP_TIMEOUT_MS = 8000;
const PROFILE_CHANGE = Symbol.for("kitsune-router.headroom-profile-change");

function ensureDir() {
  fs.mkdirSync(HEADROOM_DIR, { recursive: true, mode: 0o700 });
}

function readPid() {
  try {
    if (fs.existsSync(PID_FILE)) return parseInt(fs.readFileSync(PID_FILE, "utf8"), 10);
  } catch { /* ignore */ }
  return null;
}

function writePid(pid) {
  ensureDir();
  fs.writeFileSync(PID_FILE, String(pid));
}

function clearPid(pid) {
  try { if (pid && readPid() === pid) fs.unlinkSync(PID_FILE); } catch { /* ignore */ }
}

function spawnWithLog(binary, args, logFile, mode, options = {}) {
  const fd = fs.openSync(logFile, mode);
  try {
    return spawn(binary, args, {
      env: { ...process.env },
      ...options,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
  } finally {
    // spawn duplicates these descriptors for the child. Close the parent's
    // copy exactly once, including when spawn throws before returning.
    fs.closeSync(fd);
  }
}

// process.kill throws if pid is dead — use this to probe.
export function isPidAlive(pid) {
  if (!pid || typeof pid !== "number") return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export function getManagedPid() {
  const pid = readPid();
  return pid && isPidAlive(pid) ? pid : null;
}

// Build proxy CLI flags for the active compression extras. `[code]` (AST
// compression) is off by default in headroom → pass --code-aware to turn it on;
// `[ml]` (Kompress) is on by default → pass --disable-kompress to turn it off.
function extrasProxyArgs({ codeAware, kompress } = {}) {
  const args = [];
  if (codeAware) args.push("--code-aware");
  if (kompress === false) args.push("--disable-kompress");
  return args;
}

function proxySpawnError(cause) {
  return Object.assign(new Error("Failed to spawn headroom proxy", { cause }), { code: "SPAWN_FAILED" });
}

export async function startHeadroomProxy({ port = DEFAULT_PORT, codeAware = false, kompress = true } = {}) {
  const safePort = Number(port) > 0 && Number(port) < 65536 ? Number(port) : DEFAULT_PORT;
  const binary = findHeadroomBinary();
  if (!binary) {
    const err = new Error("Headroom CLI not installed");
    err.code = "NOT_INSTALLED";
    throw err;
  }

  const existing = getManagedPid();
  if (existing) return { pid: existing, alreadyRunning: true };

  ensureDir();
  const args = ["proxy", "--port", String(safePort), ...extrasProxyArgs({ codeAware, kompress })];
  let child;
  try { child = spawnWithLog(binary, args, LOG_FILE, "a", { detached: true }); }
  catch (cause) { throw proxySpawnError(cause); }
  const pid = child.pid;
  await new Promise((resolve, reject) => {
    const failed = (error) => {
      clearTimeout(startupTimer);
      clearPid(pid);
      reject(error);
    };
    const startupTimer = setTimeout(() => {
      if (!pid) failed(proxySpawnError());
      else if (isPidAlive(pid)) resolve();
      else failed(Object.assign(new Error("headroom proxy exited during startup — see proxy.log"), { code: "EARLY_EXIT" }));
    }, STARTUP_TIMEOUT_MS);

    // An unsuccessful spawn can provide no PID and emit error on the next
    // turn. Keep a handler attached for the lifetime of the detached child.
    child.once("error", cause => failed(proxySpawnError(cause)));
    child.once("exit", (code) => {
      failed(Object.assign(new Error(`headroom proxy exited early (code=${code}) — see proxy.log`), { code: "EARLY_EXIT" }));
    });
    if (!pid) return;
    try { writePid(pid); }
    catch (error) {
      try { child.kill(); } catch { /* already gone */ }
      failed(error);
      return;
    }
    child.unref();
  });

  return { pid, alreadyRunning: false };
}

export function stopHeadroomProxy() {
  const pid = getManagedPid();
  if (!pid) return { stopped: false, reason: "not_running" };
  try {
    process.kill(pid, "SIGTERM");
    // Give it a moment, then force if still alive.
    setTimeout(() => {
      if (isPidAlive(pid)) {
        try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
      }
    }, 2000);
    clearPid(pid);
    return { stopped: true, pid };
  } catch (e) {
    clearPid(pid);
    const err = new Error(`Failed to stop headroom proxy: ${e.message}`);
    err.code = "STOP_FAILED";
    throw err;
  }
}

// Stop the managed proxy (if any), wait for the pid to die, then start again
// with the given flags. Used when toggling active extras that require a restart.
export async function restartHeadroomProxy(opts = {}) {
  const pid = getManagedPid();
  if (pid) {
    try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ }
    // Wait up to ~3s for graceful exit, force-kill if still alive.
    for (let i = 0; i < 30 && isPidAlive(pid); i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    if (isPidAlive(pid)) {
      try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
      await new Promise((r) => setTimeout(r, 300));
    }
    clearPid(pid);
  }
  return startHeadroomProxy(opts);
}

export function getHeadroomLogTail(maxLines = 200) {
  try {
    if (!fs.existsSync(LOG_FILE)) return "";
    const content = fs.readFileSync(LOG_FILE, "utf8");
    const lines = content.split(/\r?\n/).filter(Boolean);
    return lines.slice(-maxLines).join("\n");
  } catch { return ""; }
}

function profileError(message, code) {
  return Object.assign(new Error(message), { code });
}

function runProfileSetup(executable, args, env, mode = "a") {
  const child = spawnWithLog(executable, args, INSTALL_LOG_FILE, mode, { env });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(profileError(`Headroom setup exited with ${signal || code} — see headroom/install.log`, "INSTALL_FAILED"));
      }
    });
  });
}

async function buildHeadroomProfile(extras, cacheFile) {
  const python = findHeadroomPython({ preferHeadroom: false });
  if (!python) throw profileError("Python >= 3.11 with venv support is required", "NO_PYTHON");
  const directory = fs.mkdtempSync(path.join(HEADROOM_DIR, "profile-"));
  const executables = profileExecutables(directory);
  const spec = `headroom-ai[${["proxy", ...extras].join(",")}]==${HEADROOM_VERSION}`;
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:PYTHONHOME|PYTHONPATH|PIP_(?:TARGET|PREFIX|ROOT|USER))$/i.test(key)) delete env[key];
  }
  try {
    await runProfileSetup(python, ["-I", "-m", "venv", directory], env, "w");
    const pip = ["-I", "-m", "pip", "--require-virtualenv"];
    await runProfileSetup(executables.python, [...pip, "install", spec], env);
    await runProfileSetup(executables.python, [...pip, "check"], env);
    if (!fs.existsSync(executables.binary)) {
      throw profileError("The installed profile is missing its Headroom executable", "INSTALL_FAILED");
    }
    const profile = { directory: path.basename(directory), version: HEADROOM_VERSION, extras, ...executables };
    writeHeadroomProfile(profile, cacheFile);
    return profile;
  } catch (error) {
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

async function updateHeadroomProfile(extras, remove = false) {
  const requested = canonicalExtras(extras);
  if (requested.length !== new Set(extras).size || (remove && !requested.length)) {
    throw profileError("Select valid Headroom compression extras", "INVALID_EXTRAS");
  }
  if (globalThis[PROFILE_CHANGE]) {
    throw profileError("Another Headroom profile change is running", "INSTALL_BUSY");
  }
  globalThis[PROFILE_CHANGE] = true;
  try {
    const current = readHeadroomProfile();
    if (!current && remove) {
      throw profileError("Only the Kitsune-managed Headroom profile can be changed here", "MANAGED_PROFILE_REQUIRED");
    }
    const selected = current?.extras ?? [];
    const wanted = remove ? selected.filter(extra => !requested.includes(extra)) : canonicalExtras([...selected, ...requested]);
    ensureDir();
    const cacheFile = profileCacheFile(wanted);
    const cached = readHeadroomProfile(cacheFile);
    const cacheMatches = cached?.version === HEADROOM_VERSION && cached.extras.join(",") === wanted.join(",");
    const profile = cacheMatches ? cached : await buildHeadroomProfile(wanted, cacheFile);
    if (readHeadroomProfile()?.directory !== current?.directory) {
      throw profileError("The active Headroom profile changed. Refresh and retry.", "INSTALL_BUSY");
    }
    writeHeadroomProfile(profile);
    return { success: true, ...headroomProfileStatus(profile) };
  } finally {
    delete globalThis[PROFILE_CHANGE];
  }
}

export function installHeadroomExtras(extras = []) {
  return updateHeadroomProfile(extras);
}

export function uninstallHeadroomExtras(extras = []) {
  return updateHeadroomProfile(extras, true);
}

// Read the tail of the profile setup log for live progress in the UI.
export function getInstallLogTail(maxLines = 15) {
  try {
    if (!fs.existsSync(INSTALL_LOG_FILE)) return "";
    const lines = fs.readFileSync(INSTALL_LOG_FILE, "utf8").split(/\r?\n/).filter(Boolean);
    return lines.slice(-maxLines).join("\n");
  } catch { return ""; }
}
