import fs from "fs";
import path from "path";
import { spawn } from "child_process";
import { findHeadroomBinary, findHeadroomPython, isLoopbackHeadroomUrl, probeProxyRunning } from "./detect.js";
import { redactCredentialSecrets } from "open-sse/utils/credentialRedaction.js";
import {
  HEADROOM_DIR, HEADROOM_VERSION, canonicalExtras, headroomProfileStatus,
  profileCacheFile, profileExecutables, readHeadroomProfile, writeHeadroomProfile,
} from "./profile.js";

const PID_FILE = path.join(HEADROOM_DIR, "proxy.pid");
const LOG_FILE = path.join(HEADROOM_DIR, "proxy.log");
const INSTALL_LOG_FILE = path.join(HEADROOM_DIR, "install.log");
const DEFAULT_PORT = 8787;
const STARTUP_TIMEOUT_MS = 8000;
const STOP_TIMEOUT_MS = 3000;
const FORCE_STOP_TIMEOUT_MS = 1000;
const MAX_LOG_TAIL_BYTES = 64 * 1024;
const PROFILE_CHANGE = Symbol.for("kitsune-router.headroom-profile-change");
// Next can load the handlers in separate bundles in the same process. A PID
// file alone is never proof of ownership: it may be stale or have been reused.
const CONTROL = Symbol.for("kitsune-router.headroom-control");
const control = globalThis[CONTROL] ??= { managed: null, operation: null };

function ensureDir() {
  fs.mkdirSync(HEADROOM_DIR, { recursive: true, mode: 0o700 });
}

function readPid() {
  try {
    const text = fs.readFileSync(PID_FILE, "utf8").trim();
    if (/^[1-9]\d*$/.test(text)) return Number(text);
  } catch { /* ignore */ }
  return null;
}

function writePid(pid) {
  ensureDir();
  fs.writeFileSync(PID_FILE, String(pid), { mode: 0o600 });
}

function clearPid(pid) {
  try { if (pid && readPid() === pid) fs.unlinkSync(PID_FILE); } catch { /* ignore */ }
}

function spawnWithLog(binary, args, logFile, mode, options = {}) {
  const fd = fs.openSync(logFile, mode, 0o600);
  try {
    return spawn(binary, args, {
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
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function proxyTarget({ url, port = DEFAULT_PORT } = {}) {
  const base = url ?? `http://127.0.0.1:${port}`;
  if (!isLoopbackHeadroomUrl(base)) throw profileError("Expected a loopback Headroom URL", "EXTERNAL_PROXY");
  const target = new URL(base);
  if (target.hostname === "localhost") target.hostname = "127.0.0.1";
  target.search = "";
  return target;
}

export function getManagedPid(url) {
  const managed = control.managed;
  if (!managed || managed.file !== PID_FILE || (url && (!isLoopbackHeadroomUrl(url)
    || proxyTarget({ url }).href !== managed.endpoint))) return null;
  const { child } = managed;
  return child.exitCode === null && child.signalCode === null && readPid() === child.pid
    && isPidAlive(child.pid) ? child.pid : null;
}

function manage(kind, target, options, run) {
  const key = JSON.stringify([kind, target?.href, options.codeAware === true, options.kompress !== false]);
  if (control.operation) {
    if (control.operation.key === key) return control.operation.result;
    throw profileError("Another Headroom proxy operation is in progress", "PROXY_BUSY");
  }
  const result = run().finally(() => { control.operation = null; });
  control.operation = { key, result };
  return result;
}

// The compressor is a separate application. Only forward runtime, device and
// cache settings it needs, never gateway/provider keys or import hooks.
function childEnvironment(install) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(?:PATH|PATHEXT|HOME|USERPROFILE|SYSTEMROOT|WINDIR|APPDATA|LOCALAPPDATA|TMPDIR|TMP|TEMP|LANG|LC_ALL|LC_CTYPE|XDG_CACHE_HOME|XDG_CONFIG_HOME|SSL_CERT_FILE|SSL_CERT_DIR|REQUESTS_CA_BUNDLE|NO_PROXY)$/i.test(key)
      || (install && /^(?:HTTPS?_PROXY|ALL_PROXY|PIP_(?:INDEX_URL|EXTRA_INDEX_URL|CERT|CACHE_DIR|CONFIG_FILE))$/i.test(key))
      || (!install && /^(?:HEADROOM_PROXY_TOKEN|HEADROOM_LOSSLESS|HF_HOME|HF_HUB_CACHE|HF_HUB_OFFLINE|CUDA_VISIBLE_DEVICES|OMP_NUM_THREADS)$/i.test(key))) {
      env[key] = value;
    }
  }
  return env;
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

const externalProxy = () => ({ pid: null, alreadyRunning: true, managed: false });

async function startProxy(target, options) {
  const existing = getManagedPid(target.href);
  if (existing) return { pid: existing, alreadyRunning: true, managed: true };

  // A system service or sidecar is usable even without a local CLI. It must
  // never acquire a PID file or be signalled by a later stop/restart.
  const healthy = () => probeProxyRunning(target.href, { trustedLocal: true });
  if (await healthy()) return externalProxy();
  if (control.managed) throw profileError("A managed Headroom proxy is already running", "PROXY_BUSY");
  if (target.protocol !== "http:" || target.pathname !== "/") {
    throw profileError("Start a custom Headroom endpoint outside Kitsune Router", "EXTERNAL_PROXY");
  }
  const binary = await findHeadroomBinary();
  if (!binary) throw profileError("Headroom CLI not installed", "NOT_INSTALLED");
  ensureDir();
  const host = target.hostname.replace(/^\[|\]$/g, "");
  const args = ["proxy", "--host", host, "--port", target.port || "80", ...extrasProxyArgs(options)];
  let child;
  try { child = spawnWithLog(binary, args, LOG_FILE, "a", { detached: true, env: childEnvironment(false) }); }
  catch (cause) { throw proxySpawnError(cause); }
  const pid = child.pid;
  try {
    await new Promise((resolve, reject) => {
      const managed = { child, file: PID_FILE, endpoint: target.href };
      const failed = error => {
        clearTimeout(startupTimer);
        if (control.managed === managed) {
          control.managed = null;
          clearPid(pid);
        }
        reject(error);
      };
      const startupTimer = setTimeout(() => {
        if (!pid) failed(proxySpawnError());
        else if (isPidAlive(pid)) resolve();
        else failed(profileError("Headroom proxy exited during startup — see proxy.log", "EARLY_EXIT"));
      }, STARTUP_TIMEOUT_MS);

      // No executable can yield an error on the next turn without a pid.
      // After successful startup, exit still releases *this* child's ownership.
      child.once("error", cause => failed(proxySpawnError(cause)));
      child.once("exit", code => failed(profileError(`Headroom proxy exited early (code=${code}) — see proxy.log`, "EARLY_EXIT")));
      if (!pid) return;
      control.managed = managed;
      try { writePid(pid); }
      catch (error) {
        try { child.kill(); } catch { /* already gone */ }
        failed(error);
        return;
      }
      child.unref();
    });
  } catch (error) {
    // A different supervisor may have won the bind race during CLI startup.
    if (error.code === "EARLY_EXIT" && await healthy()) return externalProxy();
    throw error;
  }
  return { pid, alreadyRunning: false, managed: true };
}

export async function startHeadroomProxy(options = {}) {
  const target = proxyTarget(options);
  return manage("start", target, options, () => startProxy(target, options));
}

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      child.off("exit", finish);
      resolve(child.exitCode !== null || child.signalCode !== null);
    };
    const timer = setTimeout(finish, timeoutMs);
    child.once("exit", finish);
  });
}

async function stopProxy(target) {
  const pid = getManagedPid(target?.href);
  if (!pid) return { stopped: false, reason: "not_running" };
  const { child } = control.managed;
  try {
    child.kill("SIGTERM");
    if (!await waitForExit(child, STOP_TIMEOUT_MS)) {
      // No delayed SIGKILL against an unqualified numeric PID.
      if (getManagedPid(target?.href) !== pid) throw new Error("Proxy ownership changed");
      child.kill("SIGKILL");
      if (!await waitForExit(child, FORCE_STOP_TIMEOUT_MS)) throw new Error("Proxy has not exited");
    }
    return { stopped: true, pid };
  } catch {
    throw profileError("Failed to stop the managed Headroom proxy", "STOP_FAILED");
  }
}

export async function stopHeadroomProxy(options = {}) {
  const target = options.url ? proxyTarget(options) : null;
  return manage("stop", target, options, () => stopProxy(target));
}

export async function restartHeadroomProxy(options = {}) {
  const target = proxyTarget(options);
  return manage("restart", target, options, async () => {
    await stopProxy(target);
    return startProxy(target, options);
  });
}

function logTail(file, maxLines) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const { size } = fs.fstatSync(fd);
    const length = Math.min(size, MAX_LOG_TAIL_BYTES);
    const bytes = Buffer.allocUnsafe(length);
    const n = fs.readSync(fd, bytes, 0, length, size - length);
    const content = bytes.toString("utf8", 0, n);
    const lines = content.split(/\r?\n/);
    if (size > length) lines.shift();
    const tail = lines.filter(Boolean).slice(-maxLines).join("\n");
    return redactCredentialSecrets(tail.replace(/https?:\/\/\S+/gi, "[URL]").replace(/\bBearer\s+\S+/gi, "Bearer [REDACTED]"));
  } catch { return ""; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

export function getHeadroomLogTail(maxLines = 200) {
  return logTail(LOG_FILE, maxLines);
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
  const python = await findHeadroomPython({ preferHeadroom: false });
  if (!python) throw profileError("Python >= 3.11 with venv support is required", "NO_PYTHON");
  const directory = fs.mkdtempSync(path.join(HEADROOM_DIR, "profile-"));
  const executables = profileExecutables(directory);
  const spec = `headroom-ai[${["proxy", ...extras].join(",")}]==${HEADROOM_VERSION}`;
  const env = childEnvironment(true);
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
  return logTail(INSTALL_LOG_FILE, maxLines);
}
