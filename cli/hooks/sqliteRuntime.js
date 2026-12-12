// Pure-Bun runtime: SQLite is the built-in bun:sqlite driver, so there is no
// managed SQLite addon to provision. The DATA_DIR/runtime directory remains
// only for the optional systray2 tray binary (see trayRuntime.js), installed
// with Bun into a user-writable location to avoid native file locks when the
// global CLI package is updated.
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const { resolveDataDirectory } = require("./dataDirectory");

function getDataDir(env = process.env) {
  return resolveDataDirectory({ env });
}

function getRuntimeDir(env = process.env) {
  return path.join(getDataDir(env), "runtime");
}

function getRuntimeNodeModules(env = process.env) {
  return path.join(getRuntimeDir(env), "node_modules");
}

function ensureRuntimeDir() {
  const dir = getRuntimeDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  // Minimal package.json so Bun treats the runtime dir as a project root.
  const pkgPath = path.join(dir, "package.json");
  if (!fs.existsSync(pkgPath)) {
    fs.writeFileSync(pkgPath, JSON.stringify({
      name: "kitsune-router-runtime",
      version: "1.0.0",
      private: true,
      description: "User-writable runtime deps for Kitsune Router (system tray)",
    }, null, 2));
  }
  return dir;
}

// Bun prunes packages installed with --no-save when a sibling is installed.
// Retain existing managed packages too: older installations may already have
// them and take the no-install fast paths. Only this managed dependency is
// changed; malformed manifests are left untouched.
function retainRuntimeDependency(name, version) {
  const pkgPath = path.join(ensureRuntimeDir(), "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
  if (!isObject(pkg) || (pkg.dependencies !== undefined && !isObject(pkg.dependencies))
      || (pkg.optionalDependencies !== undefined && !isObject(pkg.optionalDependencies))) {
    throw new Error("Runtime package.json must contain valid dependency objects");
  }
  if (pkg.optionalDependencies?.[name] === version && !Object.hasOwn(pkg.dependencies || {}, name)) return;
  const next = { ...pkg, optionalDependencies: { ...pkg.optionalDependencies, [name]: version } };
  if (Object.hasOwn(pkg.dependencies || {}, name)) {
    next.dependencies = { ...pkg.dependencies };
    delete next.dependencies[name];
  }
  const temporary = `${pkgPath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n", {
      flag: "wx", mode: fs.statSync(pkgPath).mode & 0o777,
    });
    fs.renameSync(temporary, pkgPath);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

// Extract a short, user-friendly reason from installer stderr.
function summarizeNpmError(stderr = "") {
  const text = String(stderr);
  if (/ENOTFOUND|ETIMEDOUT|EAI_AGAIN|network|getaddrinfo/i.test(text)) return "No internet connection or registry unreachable";
  if (/EACCES|EPERM|permission denied/i.test(text)) return "Permission denied (check folder permissions)";
  if (/ENOSPC|no space/i.test(text)) return "Not enough disk space";
  if (/node-gyp|gyp ERR|python|MSBuild|Visual Studio|Xcode/i.test(text)) return "Missing build tools (Xcode CLT / Python / VS Build Tools)";
  if (/ETARGET|version.*not found/i.test(text)) return "Package version not found on registry";
  const m = text.match(/npm ERR! (.+)/);
  if (m) return m[1].slice(0, 200);
  const lastLine = text.trim().split(/\r?\n/).filter(Boolean).pop();
  return lastLine ? lastLine.slice(0, 200) : "Unknown error";
}

// The runtime manifest already contains the exact managed dependencies; a
// Bun install keeps sibling packages while using the bundled tray binaries.
// pkgs/extraArgs are accepted for call-site compatibility and ignored: the
// manifest (maintained by retainRuntimeDependency) is authoritative.
function runRuntimeInstall({ cwd, timeout = 180000, runtime } = {}) {
  const res = spawnSync(runtime?.command ?? process.execPath, ["--no-env-file", "install", "--production", "--ignore-scripts"], {
    cwd: path.resolve(cwd),
    stdio: ["ignore", "pipe", "pipe"],
    timeout,
    encoding: "utf8",
  });
  return { ok: res.status === 0, code: res.status, stderr: res.stderr || "", stdout: res.stdout || "" };
}

function ensureSqliteRuntime({ silent = false, runtime } = {}) {
  const bun = runtime?.bun ?? Boolean(process.versions.bun);
  if (!bun) {
    throw new Error("Kitsune Router requires the Bun runtime (>=1.4.4): bun:sqlite is the only supported SQLite driver");
  }
  const builtinBun = runtime?.bunSqlite ?? require("./serverRuntime").probeBuiltinBunSqlite();
  if (!builtinBun) throw new Error("Built-in bun:sqlite is required when the gateway runs on Bun");
  if (!silent) console.log("✅ SQLite engine ready (built-in Bun SQLite)");
  return { bunSqlite: true };
}

// Inject runtime + bundled node_modules into NODE_PATH so server processes
// resolve the managed tray package from the runtime directory.
function buildEnvWithRuntime(baseEnv = process.env) {
  const runtimeNm = getRuntimeNodeModules(baseEnv);
  const bundledNm = path.join(__dirname, "..", "app", "node_modules");
  const existing = baseEnv.NODE_PATH || "";
  const NODE_PATH = [runtimeNm, bundledNm, existing].filter(Boolean).join(path.delimiter);
  return { ...baseEnv, DATA_DIR: getDataDir(baseEnv), NODE_PATH };
}

module.exports = {
  ensureSqliteRuntime,
  buildEnvWithRuntime,
  getRuntimeDir,
  getRuntimeNodeModules,
  retainRuntimeDependency,
  runRuntimeInstall,
  summarizeNpmError,
};
