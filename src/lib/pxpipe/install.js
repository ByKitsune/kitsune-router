import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { publicFailure, pxpipeError } from "./errors.js";
import { PXPIPE_DIR, appendLog, checkDirectory, checkRoot, readMetadata, regularFile, scanLog } from "./storage.js";

const PACKAGE = "pxpipe-proxy";
const VERSION = "0.18.4";
const ACTIVE = path.join(PXPIPE_DIR, "active.json");
const RELEASE = /^release-[A-Za-z0-9]{6}$/;
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;
const LOG_BYTES = 64 * 1024;
const STARTING = `Installing ${PACKAGE}@${VERSION} with Bun`;
const READY = `Activated ${PACKAGE}@${VERSION}`;

async function activeRelease(repair = false) {
  try {
    const { directory, previous } = await readMetadata(ACTIVE, 512);
    if (typeof directory !== "string" || !RELEASE.test(directory)) throw pxpipeError("INVALID_PACKAGE");
    return { directory, previous: typeof previous === "string" && RELEASE.test(previous) ? previous : null };
  } catch (error) {
    if (error.code === "ENOENT") return null;
    if (!repair) throw error;
    // A corrupt regular marker is repairable. Never replace a link or device.
    await regularFile(ACTIVE);
    return null;
  }
}

async function inspectLibrary(directory) {
  let parent = PXPIPE_DIR;
  const parts = ["node_modules", PACKAGE, "dist", "core"];
  if (directory) parts.unshift(directory);
  for (const part of parts) {
    parent = path.join(parent, part);
    await checkDirectory(parent);
    if (part === PACKAGE) {
      const pkg = await readMetadata(path.join(parent, "package.json"), 64 * 1024);
      if (pkg.name !== PACKAGE || pkg.version !== VERSION) throw pxpipeError("INVALID_PACKAGE");
    }
  }
  const entry = path.join(parent, "library.js");
  const info = await regularFile(entry);
  if (!info.size) throw pxpipeError("INVALID_PACKAGE");
  const key = [directory, info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(":");
  return { installed: true, version: VERSION, entry, key };
}

export async function getInstallInfo() {
  try {
    await checkRoot();
    const active = await activeRelease();
    // Before managed releases, npm installed directly into pxpipe/node_modules.
    return await inspectLibrary(active?.directory);
  } catch {
    return { installed: false, version: null };
  }
}

function installLog(message) {
  return appendLog("install.log", `[${new Date().toISOString()}] ${message}\n`, LOG_BYTES);
}

export async function getInstallLogTail() {
  const lines = [];
  await scanLog("install.log", LOG_BYTES, line => {
    // Legacy installers wrote raw subprocess output. Retain only our own
    // timestamped fixed messages, never arbitrary fragments of an old log.
    const match = /^\[\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\] (.+)$/.exec(line);
    if (!match) return;
    const message = match[1];
    if (message === STARTING || message === READY) lines.push(line);
    else if (message.startsWith("Failed: ")) {
      const code = message.slice(8);
      const failure = publicFailure({ code });
      if (code === failure.code) lines.push(`${line.slice(0, 27)}${failure.error}`);
    }
  });
  return lines.slice(-200).join("\n");
}

function runBun(cwd, home, signal) {
  if (!process.versions.bun || !path.isAbsolute(process.execPath)) throw pxpipeError("SPAWN_FAILED");
  const env = { HOME: home, USERPROFILE: home, TMPDIR: home, TMP: home, TEMP: home, BUN_INSTALL_CACHE_DIR: path.join(home, "cache") };
  if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
  return new Promise((resolve, reject) => {
    let child;
    try {
      // A fresh project and home exclude old lockfiles, workspaces, user
      // registry credentials and preload hooks. Never run a shell or PATH shim.
      child = spawn(process.execPath, ["--no-env-file", "install", "--production", "--ignore-scripts",
        "--linker=hoisted", "--backend=copyfile", "--registry=https://registry.npmjs.org"], {
        cwd, env, stdio: "ignore", windowsHide: true, shell: false,
      });
    } catch {
      reject(pxpipeError("SPAWN_FAILED"));
      return;
    }
    let settled = false;
    const done = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (error) reject(pxpipeError(error));
      else resolve();
    };
    const terminate = code => {
      // Cancellation owns the outcome even if kill races error/exit or the
      // child cannot be signalled. This stage can never become active.
      done(code);
      try { child.kill("SIGKILL"); } catch { /* already reported as failed */ }
    };
    const stop = () => terminate("CHANGED");
    const timer = setTimeout(() => terminate("INSTALL_TIMEOUT"), INSTALL_TIMEOUT_MS);
    signal.addEventListener("abort", stop, { once: true });
    child.once("error", () => done("SPAWN_FAILED"));
    child.once("exit", (code, killedBy) => done(killedBy ? "INSTALL_SIGNAL" : code === 0 ? null : "INSTALL_FAILED"));
  });
}

// Never modify a live dependency tree. Each verified release gets its own
// import path (including transitive modules); a single rename publishes it.
export async function installPxpipe(signal, verify) {
  let stage;
  try {
    await installLog(STARTING);
    const current = await activeRelease(true);
    stage = await mkdtemp(path.join(PXPIPE_DIR, "release-"));
    const directory = path.basename(stage);
    const home = path.join(stage, ".home");
    await mkdir(home, { mode: 0o700 });
    const manifest = { name: "kitsune-router-pxpipe-host", private: true, dependencies: { [PACKAGE]: VERSION } };
    await writeFile(path.join(stage, "package.json"), JSON.stringify(manifest), { flag: "wx", mode: 0o600 });
    signal.throwIfAborted();
    await runBun(stage, home, signal);
    await rm(home, { recursive: true, force: true });
    signal.throwIfAborted();
    const info = await inspectLibrary(directory).catch(() => { throw pxpipeError("INVALID_PACKAGE"); });
    const checked = await verify(info);
    await checkRoot();
    if ((await inspectLibrary(directory)).key !== info.key || (await activeRelease(true))?.directory !== current?.directory) {
      throw pxpipeError("CHANGED");
    }
    const marker = path.join(stage, "active.json");
    await writeFile(marker, JSON.stringify({ directory, previous: current?.directory }), { flag: "wx", mode: 0o600 });
    signal.throwIfAborted();
    await rename(marker, ACTIVE);
    stage = null;
    await installLog(READY).catch(() => {});
    // Keep the previous release for consumers finishing an in-flight request.
    if (current?.previous && current.previous !== current.directory && current.previous !== directory) {
      await rm(path.join(PXPIPE_DIR, current.previous), { recursive: true, force: true }).catch(() => {});
    }
    return checked;
  } catch (error) {
    if (stage) await rm(stage, { recursive: true, force: true }).catch(() => {});
    const { code } = publicFailure(error);
    const failure = code === "UNAVAILABLE" ? "STORAGE_FAILED" : code;
    await installLog(`Failed: ${failure}`).catch(() => {});
    throw pxpipeError(failure);
  }
}
