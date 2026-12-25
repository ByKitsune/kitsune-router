import { execFile } from "child_process";
import { readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { fetchPublic, fetchTrustedLocal } from "@/shared/utils/ssrfGuard.js";
import { parseHeadroomUrl } from "open-sse/rtk/headroomUrl.js";
import { readMediaBody } from "open-sse/utils/mediaBody.js";
import { headroomProfileStatus, readHeadroomProfile } from "./profile.js";

const EXTERNAL_EXTRA_MARKERS = {
  code: ["tree-sitter", "tree-sitter-language-pack"],
  ml: ["torch", "transformers", "huggingface-hub"],
};
const IS_WIN = process.platform === "win32";
const WHICH_CMD = IS_WIN ? "where" : "which";
const PYTHON_CANDIDATES = ["python3.14", "python3.13", "python3.12", "python3.11", "python3", "python"];
const PYTHON_MIN_MINOR = 11;
const DISCOVERY_TIMEOUT_MS = 10_000;
const COMMAND_TIMEOUT_MS = 2000;
const HEADROOM_PIP_TIMEOUT_MS = 8000;
const MAX_COMMAND_OUTPUT = 1024 * 1024;
const HEADROOM_HEALTH_TIMEOUT_MS = 1500;
const MAX_HEALTH_BYTES = 64 * 1024;
const MAX_PROBES = 16;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const PROBE_ENV = new Set(["HOME", "USERPROFILE", "SYSTEMROOT", "WINDIR", "APPDATA", "LOCALAPPDATA",
  "PATHEXT", "TMP", "TEMP", "TMPDIR", "LANG", "LC_ALL"]);

export const DEFAULT_HEADROOM_URL = process.env.HEADROOM_URL || "http://localhost:8787";

// A status poll and an extras poll can overlap, as can multiple dashboards.
// Share only *in-flight* work. A profile switch is visible on the next poll;
// disconnecting a waiter never cancels another dashboard's live probe.
const probes = new Map();
function sharedProbe(key, run, signal) {
  signal?.throwIfAborted();
  let probe = probes.get(key);
  if (!probe) {
    if (probes.size >= MAX_PROBES) throw new Error("Headroom probe capacity exceeded");
    const controller = new AbortController();
    probe = { controller, waiters: 0, result: run(controller.signal) };
    probes.set(key, probe);
    const clear = () => { if (probes.get(key) === probe) probes.delete(key); };
    probe.result.then(clear, clear);
  }
  probe.waiters++;
  return new Promise((resolve, reject) => {
    const abort = () => {
      if (--probe.waiters === 0) {
        probes.delete(key);
        probe.controller.abort();
      }
      reject(signal.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
    probe.result.then(resolve, reject).finally(() => signal?.removeEventListener("abort", abort));
  });
}

async function pythonBins() {
  const bins = [];
  const roots = IS_WIN ? [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs", "Python"),
    process.env.APPDATA && path.join(process.env.APPDATA, "Python"),
  ] : process.platform === "darwin" ? ["/Library/Frameworks/Python.framework/Versions"] : [];
  for (const root of roots) {
    if (!root) continue;
    const dirs = await readdir(root).catch(() => []);
    const versions = dirs.filter(name => IS_WIN ? /^Python3\d+$/i.test(name) : /^3\.\d+$/.test(name));
    versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
    for (const version of versions) {
      const dir = path.join(root, version);
      if (IS_WIN) bins.push(path.join(dir, "Scripts"), dir);
      else bins.push(path.join(dir, "bin"));
    }
  }
  if (!IS_WIN) {
    if (process.env.HOME) bins.push(path.join(process.env.HOME, ".local", "bin"));
    bins.push("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin");
  }
  return bins;
}

async function probeEnvironment() {
  // Never give a discovery subprocess gateway secrets or Python import hooks.
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (PROBE_ENV.has(key.toUpperCase())) env[key] = value;
  }
  env.PATH = [process.env.PATH, ...await pythonBins()].filter(Boolean).join(path.delimiter);
  return env;
}

function probeCommand(file, args, env, signal, timeout = COMMAND_TIMEOUT_MS) {
  signal.throwIfAborted();
  return new Promise(resolve => {
    execFile(file, args, { env, encoding: "utf8", windowsHide: true, signal, timeout,
      killSignal: "SIGKILL", maxBuffer: MAX_COMMAND_OUTPUT }, (error, stdout) => {
      resolve(error ? null : stdout.trim());
    });
  });
}

async function externalBinary(env, signal) {
  const out = await probeCommand(WHICH_CMD, ["headroom"], env, signal);
  const binary = out?.split(/\r?\n/, 1)[0]?.trim();
  return binary && path.isAbsolute(binary) ? binary : null;
}

export async function findHeadroomBinary() {
  const profile = readHeadroomProfile();
  return profile?.binary ?? externalBinary(await probeEnvironment(), AbortSignal.timeout(COMMAND_TIMEOUT_MS));
}

async function pythonCandidates(binary) {
  const candidates = new Set();
  if (binary) {
    // Resolve the CLI symlink (pipx), not the Python symlink: the latter is
    // how Python determines which venv's site-packages to use.
    const directory = path.dirname(await realpath(binary).catch(() => binary));
    const names = IS_WIN ? ["python.exe", "python3.exe"] : ["python", "python3"];
    for (const name of names) candidates.add(path.join(directory, name));
    if (IS_WIN && path.basename(directory).toLowerCase() === "scripts") {
      candidates.add(path.join(path.dirname(directory), "python.exe"));
    }
  }
  for (const name of PYTHON_CANDIDATES) candidates.add(name);
  return candidates;
}

function distributionName(name) {
  return typeof name === "string" ? name.toLowerCase().replace(/[-_.]+/g, "-") : "";
}

async function readPackages(python, env, signal) {
  // -E/-P exclude ambient PYTHON* variables and the process working directory
  // without disabling an operator's user site. A probe must never query PyPI.
  const output = await probeCommand(python, ["-E", "-P", "-m", "pip", "list", "--format=json",
    "--no-index", "--disable-pip-version-check"], env, signal, HEADROOM_PIP_TIMEOUT_MS);
  if (!output) return null;
  let packages;
  try { packages = JSON.parse(output); } catch { return null; }
  if (!Array.isArray(packages)) return null;
  const names = new Set();
  let version = null;
  for (const pkg of packages) {
    const name = distributionName(pkg?.name);
    names.add(name);
    if (name === "headroom-ai" && typeof pkg.version === "string" && /^[\w.+!-]{1,80}$/.test(pkg.version)) {
      version = pkg.version;
    }
  }
  if (!names.has("headroom-ai")) return null;
  const extras = {};
  for (const [extra, markers] of Object.entries(EXTERNAL_EXTRA_MARKERS)) {
    extras[extra] = markers.every(marker => names.has(marker));
  }
  return { installed: true, managedProfile: false, version, extras };
}

async function discover(probeSignal, preferHeadroom, python) {
  const signal = AbortSignal.any([probeSignal, AbortSignal.timeout(DISCOVERY_TIMEOUT_MS)]);
  const env = await probeEnvironment();
  const binary = preferHeadroom && !python ? await externalBinary(env, signal) : null;
  let fallback = null;
  for (const candidate of python ? [python] : await pythonCandidates(binary)) {
    if (signal.aborted) break;
    if (!python) {
      const version = await probeCommand(candidate, ["--version"], env, signal);
      const match = version?.match(/^Python (\d+)\.(\d+)/);
      if (!match || Number(match[1]) < 3 || (Number(match[1]) === 3 && Number(match[2]) < PYTHON_MIN_MINOR)) continue;
    }
    fallback ??= candidate;
    if (!binary && !python) break;
    if (signal.aborted) break;
    const packages = await readPackages(candidate, env, signal);
    if (packages) return { binary, python: candidate, packages };
  }
  return { binary, python: fallback, packages: headroomProfileStatus(null) };
}

function installation({ preferHeadroom = true, python, signal } = {}) {
  signal?.throwIfAborted();
  const profile = preferHeadroom && readHeadroomProfile();
  if (profile) return { binary: profile.binary, python: profile.python, packages: headroomProfileStatus(profile) };
  const key = python ? `packages:${python}` : preferHeadroom ? "external" : "bootstrap";
  return sharedProbe(key, owned => discover(owned, preferHeadroom, python), signal);
}

export async function findHeadroomPython(options) {
  return (await installation(options)).python;
}

export async function getInstalledHeadroomExtras(python) {
  return (await installation({ python })).packages;
}

async function checkHealth(endpoint, trustedLocal, owner) {
  const signal = AbortSignal.any([owner, AbortSignal.timeout(HEADROOM_HEALTH_TIMEOUT_MS)]);
  const fetcher = trustedLocal ? fetchTrustedLocal : fetchPublic;
  const response = await fetcher(endpoint, { signal }, { maxRedirects: 0 });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    return false;
  }
  const bytes = await readMediaBody(response, { signal, maxBytes: MAX_HEALTH_BYTES, timeoutMs: HEADROOM_HEALTH_TIMEOUT_MS });
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
  if (/^(ok|healthy)$/i.test(text)) return true;
  const health = JSON.parse(text);
  return (health?.ready == null || health.ready === true)
    && (health?.status == null ? health?.ready === true : ["ok", "healthy", "ready"].includes(health.status));
}

export async function probeProxyRunning(url, { trustedLocal = false, signal } = {}) {
  const endpoint = parseHeadroomUrl(url);
  if (!endpoint) return false;
  endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, "")}/health`;
  endpoint.search = "";
  try {
    const local = trustedLocal === true;
    return await sharedProbe(`health:${local}:${endpoint.href}`, owned => checkHealth(endpoint.href, local, owned), signal);
  } catch {
    signal?.throwIfAborted();
    return false;
  }
}

export function isLoopbackHeadroomUrl(url) {
  return LOOPBACK_HOSTS.has(parseHeadroomUrl(url)?.hostname);
}

export async function getHeadroomStatus(url, { trustedLocal = false, signal } = {}) {
  const [local, running] = await Promise.all([
    installation({ signal }), probeProxyRunning(url, { trustedLocal, signal }),
  ]);
  const installed = Boolean(local.binary);
  const endpoint = parseHeadroomUrl(url);
  const localUrl = LOOPBACK_HOSTS.has(endpoint?.hostname);
  return {
    installed, path: local.binary, running, python: local.python, localUrl,
    canStart: installed && localUrl && endpoint.protocol === "http:" && endpoint.pathname === "/",
    managedProfile: local.packages.managedProfile,
    version: local.packages.version,
    extras: local.packages.extras,
  };
}
