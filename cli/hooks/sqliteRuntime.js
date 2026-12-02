// Prepare SQLite runtime dependencies only when needed. Bun uses its built-in
// driver first. Managed addons live under USER_DATA_DIR/runtime/node_modules
// to avoid native file locks when the global CLI package is updated.
const { execSync, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const { resolveDataDirectory } = require("./dataDirectory");

// Gate the pinned version by Node major, mirroring src/lib/db/driver.js gating
// style: 13.x is N-API and ships per-platform prebuilds inside the package, so
// it needs no ABI-specific download. It requires Node >= 22. The older-runtime
// compatibility branch stays on 12.x; 12.10+ no longer ships Node 20 prebuilds
// and may need source-build tools. This does not extend CLI support below 22.19.
const [NODE_MAJOR] = process.versions.node.split(".").map(Number);
const USE_NAPI_BUILD = Boolean(process.versions.bun) || NODE_MAJOR >= 22;
const BETTER_SQLITE3_VERSION = USE_NAPI_BUILD ? "13.2.0" : "12.11.1";
const SQL_JS_VERSION = "1.17.0";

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

  // Minimal package.json so npm treats it as a project root
  const pkgPath = path.join(dir, "package.json");
  if (!fs.existsSync(pkgPath)) {
    fs.writeFileSync(pkgPath, JSON.stringify({
      name: "kitsune-router-runtime",
      version: "1.0.0",
      private: true,
      description: "User-writable runtime deps for Kitsune Router (better-sqlite3 native binary)",
    }, null, 2));
  }
  return dir;
}

// npm prunes packages installed with --no-save when a sibling is installed.
// Retain existing managed packages too: older installations may already have
// both binaries and take the no-install fast paths below. Only this managed
// dependency is changed; malformed manifests are left untouched.
function retainRuntimeDependency(name, version) {
  const pkgPath = path.join(ensureRuntimeDir(), "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
  if (!isObject(pkg) || (pkg.dependencies !== undefined && !isObject(pkg.dependencies))
      || (pkg.optionalDependencies !== undefined && !isObject(pkg.optionalDependencies))
      || (pkg.allowScripts !== undefined && (!isObject(pkg.allowScripts)
        || Object.values(pkg.allowScripts).some(value => typeof value !== "boolean")))) {
    throw new Error("Runtime package.json must contain valid dependency and script-policy objects");
  }
  // New npm releases also review the implicit binding.gyp lifecycle after a
  // later sibling install. This managed N-API pin uses its bundled prebuild:
  // deny only that exact build lifecycle, retaining all other user decisions.
  const deniedScript = USE_NAPI_BUILD && name === "better-sqlite3" ? `${name}@${version}` : null;
  if (pkg.optionalDependencies?.[name] === version && !Object.hasOwn(pkg.dependencies || {}, name)
      && (!deniedScript || pkg.allowScripts?.[deniedScript] === false)) return;
  const next = { ...pkg, optionalDependencies: { ...pkg.optionalDependencies, [name]: version } };
  if (deniedScript) next.allowScripts = { ...pkg.allowScripts, [deniedScript]: false };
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

function hasModule(name, version) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(getRuntimeNodeModules(), name, "package.json"), "utf8"));
    return !version || manifest.version === version;
  } catch { return false; }
}

function isGlibcRuntime() {
  try { return Boolean(process.report?.getReport()?.header?.glibcVersionRuntime); } catch { return true; }
}

// 12.x compiles/downloads into build/Release; 13.x ships prebuilds/<platform>-<arch>.node.
function getBetterSqliteBinary() {
  const root = path.join(getRuntimeNodeModules(), "better-sqlite3");
  const platform = process.platform === "linux" && !isGlibcRuntime() ? "linuxmusl" : process.platform;
  return [
    path.join(root, "build", "Release", "better_sqlite3.node"),
    path.join(root, "prebuilds", `${platform}-${process.arch}.node`),
  ].find((file) => fs.existsSync(file));
}

function isBetterSqliteBinaryValid() {
  const binary = getBetterSqliteBinary();
  if (!binary) return false;
  try {
    const fd = fs.openSync(binary, "r");
    const buf = Buffer.alloc(4);
    fs.readSync(fd, buf, 0, 4, 0);
    fs.closeSync(fd);
    const magic = buf.toString("hex");
    if (process.platform === "linux") return magic.startsWith("7f454c46");
    if (process.platform === "darwin") return magic.startsWith("cffaedfe") || magic.startsWith("cefaedfe");
    if (process.platform === "win32") return magic.startsWith("4d5a");
    return true;
  } catch { return false; }
}

// Extract a short, user-friendly reason from npm stderr.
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

function runNpmInstall({ cwd, pkgs, extraArgs = [], timeout = 180000 }) {
  const installDir = path.resolve(cwd);
  const env = { ...process.env };
  // A global npm install passes its global mode/prefix to postinstall. cwd
  // alone does not make the nested install local (#5443). Replace the child
  // destination selectors. A one-time global transaction's allow-scripts
  // selector also cannot authorize this different project (npm rejects it).
  // Its persistent package/user policy, auth, proxy, TLS and ignore-scripts
  // settings survive; the managed project's exact native denial stays active.
  // Remove case variants too: Windows env keys are case-insensitive, and Node
  // otherwise may choose the inherited uppercase spelling over our override.
  for (const key of Object.keys(env)) {
    if (/^npm_config_(global|prefix|location|allow[-_]scripts)$/i.test(key)) delete env[key];
  }
  env.npm_config_global = "false";
  env.npm_config_prefix = installDir;
  env.npm_config_location = "project";
  // Keep the directory out of shell-parsed argv on Windows (paths may contain
  // spaces); the child-only prefix above and cwd select the same local project.
  const args = ["install", ...pkgs, "--no-audit", "--no-fund", "--prefer-online", ...extraArgs, "--global=false", "--location=project"];
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const res = spawnSync(npmCmd, args, {
    cwd: installDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout,
    shell: process.platform === "win32",
    encoding: "utf8",
  });
  return { ok: res.status === 0, code: res.status, stderr: res.stderr || "", stdout: res.stdout || "" };
}

function runRuntimeInstall({ cwd, pkgs, extraArgs = [], timeout = 180000 }) {
  if (!process.versions.bun) return runNpmInstall({ cwd, pkgs, extraArgs, timeout });
  // The manifest already contains the exact runtime dependencies. An install
  // keeps sibling packages while using the bundled N-API and tray binaries.
  const res = spawnSync(process.execPath, ["--no-env-file", "install", "--production", "--ignore-scripts"], {
    cwd: path.resolve(cwd),
    stdio: ["ignore", "pipe", "pipe"],
    timeout,
    encoding: "utf8",
  });
  return { ok: res.status === 0, code: res.status, stderr: res.stderr || "", stdout: res.stdout || "" };
}

function installSqliteDependencies(pkgs, opts = {}) {
  const cwd = ensureRuntimeDir();
  const extra = [opts.optional ? "--save-optional" : "--save-prod", "--save-exact"];
  if (opts.ignoreScripts) extra.push("--ignore-scripts");
  if (!opts.silent) console.log("⏳ Installing SQLite engine (first run)...");
  const res = runRuntimeInstall({ cwd, pkgs, extraArgs: extra, timeout: opts.timeout || 180000 });
  if (!res.ok && !opts.silent) {
    const reason = summarizeNpmError(res.stderr);
    console.warn("⚠️  SQLite engine install failed — using fallback");
    console.warn(`   Reason: ${reason}`);
    const repair = process.versions.bun ? "bun install --production --ignore-scripts" : `npm install ${pkgs.join(" ")}`;
    console.warn(`   Retry:  cd "${cwd}" && ${repair}`);
  }
  return res.ok;
}

function isSqlJsWasmValid() {
  const bundledWasm = path.join(__dirname, "..", "app", "node_modules", "sql.js", "dist", "sql-wasm.wasm");
  if (fs.existsSync(bundledWasm)) return true;
  const runtimeWasm = path.join(getRuntimeNodeModules(), "sql.js", "dist", "sql-wasm.wasm");
  return hasModule("sql.js", SQL_JS_VERSION) && fs.existsSync(runtimeWasm);
}

function hasBuiltinBunSqlite() {
  if (!process.versions.bun) return false;
  try {
    const { Database } = require("bun:sqlite");
    const probe = new Database(":memory:");
    try { probe.exec("SELECT 1"); }
    finally { probe.close(); }
    return true;
  } catch { return false; }
}

function ensureSqliteRuntime({ silent = false } = {}) {
  const builtinBun = hasBuiltinBunSqlite();
  if (!builtinBun) retainRuntimeDependency("better-sqlite3", BETTER_SQLITE3_VERSION);

  let sqlJsOk = isSqlJsWasmValid();
  if (!sqlJsOk) {
    // Older packages may lack the traced WASM. Repair the fallback without
    // running the managed native addon's implicit rebuild lifecycle.
    if (process.versions.bun) retainRuntimeDependency("sql.js", SQL_JS_VERSION);
    sqlJsOk = installSqliteDependencies([`sql.js@${SQL_JS_VERSION}`], { silent, ignoreScripts: USE_NAPI_BUILD });
    if (sqlJsOk) sqlJsOk = isSqlJsWasmValid();
  }

  if (builtinBun) {
    if (!silent) console.log("✅ SQLite engine ready (built-in Bun SQLite)");
    return { bunSqlite: true, sqlJs: sqlJsOk };
  }

  const needBetterSqlite = !hasModule("better-sqlite3", BETTER_SQLITE3_VERSION) || !isBetterSqliteBinaryValid();
  if (!needBetterSqlite) {
    if (!silent) console.log("✅ SQLite engine ready");
    return { betterSqlite: true, sqlJs: sqlJsOk };
  }

  // npm injects an implicit `node-gyp rebuild` for any package carrying a
  // binding.gyp, which would demand build tools even though 13.x already bundles
  // the binary — skip scripts so the bundled prebuild is used as-is.
  const ok = installSqliteDependencies([`better-sqlite3@${BETTER_SQLITE3_VERSION}`], { optional: true, silent, ignoreScripts: USE_NAPI_BUILD });
  const betterSqlite = ok && hasModule("better-sqlite3", BETTER_SQLITE3_VERSION) && isBetterSqliteBinaryValid();
  if (ok && !betterSqlite && !silent) console.warn("⚠️  SQLite engine unavailable — using fallback");
  return {
    betterSqlite,
    sqlJs: sqlJsOk,
  };
}

// Inject runtime + bundled node_modules into NODE_PATH so server processes
// resolve sql.js (bundled in bin/app/node_modules) and better-sqlite3 (runtime).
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
  runNpmInstall,
  runRuntimeInstall,
  summarizeNpmError,
};
