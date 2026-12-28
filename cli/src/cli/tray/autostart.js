const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { isIP } = require("node:net");

const APP_NAME = "kitsune-router";
const APP_LABEL = "com.bykitsune.router.autostart";
const LEGACY_NAMES = ["zenrouter", "9router"];

const escapeXml = value => String(value).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[ch]));
const unescapeXml = value => value.replace(/&(?:amp|lt|gt|quot|apos);/g, entity => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" }[entity]));

function regularFile(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1) throw new Error("Auto-start record is not a regular private file");
    return true;
  } catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

function atomicWrite(file, content) {
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, content, { flag: "wx", mode: 0o600 });
  try { fs.renameSync(tmp, file); }
  finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}

function desktopArgument(value) {
  // desktop Exec is not a shell; both the desktop string and its quoted
  // argument have escaping rules, and percent introduces a field code.
  return `"${String(value).replace(/\\/g, "\\\\\\\\").replace(/["`$]/g, "\\\\$&").replace(/%/g, "%%")}"`;
}

function startupDirectory(platform, home, env) {
  if (platform === "darwin") return path.join(home, "Library", "LaunchAgents");
  if (platform === "linux") return path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "autostart");
  if (platform === "win32") {
    if (!env.APPDATA) return null;
    return path.join(env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
  }
  return null;
}

function startupName(platform, name = APP_NAME) {
  if (platform === "darwin") return `${name === APP_NAME ? APP_LABEL : `com.${name}.autostart`}.plist`;
  return `${name}.${platform === "win32" ? "vbs" : "desktop"}`;
}

function startupContent(platform, script, executable = process.execPath, launch) {
  // A tray opt-in must not turn a loopback-only listener into a wildcard
  // listener or open a different database at the next login. Legacy migration
  // has no captured launch context and retains its original default arguments.
  const { host, port, dataDir } = launch || {};
  if (launch && (!isIP(host) || host.includes("%") || !Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof dataDir !== "string" || !path.isAbsolute(dataDir))) throw new Error("Invalid auto-start launch context");
  const paths = [script, executable, dataDir];
  if (paths.some(value => /[\r\n\0]/.test(value))) throw new Error("Unsafe auto-start path");
  const binding = launch ? ` --host ${host} --port ${port}${launch.smol ? " --smol" : ""}` : "";
  if (platform === "win32") {
    if (paths.some(value => /["%]/.test(value))) throw new Error("Auto-start path cannot contain quotes or environment expansion");
    const setData = launch ? `Set processEnv = WshShell.Environment("PROCESS")\nprocessEnv("DATA_DIR") = "${dataDir}"\n` : "";
    return `Set WshShell = CreateObject("WScript.Shell")\n${setData}WshShell.Run """${executable}"" ""${script}"" --tray --skip-update${binding}", 0, False\n`;
  }
  if (platform === "linux") {
    const setData = launch ? `/usr/bin/env ${desktopArgument(`DATA_DIR=${dataDir}`)} ` : "";
    return `[Desktop Entry]\nType=Application\nName=Kitsune Router\nComment=Kitsune Router API Proxy\nExec=${setData}${desktopArgument(executable)} ${desktopArgument(script)} --tray --skip-update${binding}\nHidden=false\nNoDisplay=false\nX-GNOME-Autostart-enabled=true\n`;
  }
  const launchPath = `${path.dirname(executable)}:/usr/local/bin:/usr/bin:/bin`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${APP_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
        <string>${escapeXml(executable)}</string>
        <string>${escapeXml(script)}</string>
        <string>--tray</string>
        <string>--skip-update</string>${launch ? `
        <string>--host</string>
        <string>${host}</string>
        <string>--port</string>
        <string>${port}</string>` : ""}${launch?.smol ? `
        <string>--smol</string>` : ""}
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>${escapeXml(launchPath)}</string>${launch ? `
        <key>DATA_DIR</key>
        <string>${escapeXml(dataDir)}</string>` : ""}
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <false/>
    <key>StandardOutPath</key>
    <string>/tmp/kitsune-router.log</string>
    <key>StandardErrorPath</key>
    <string>/tmp/kitsune-router.error.log</string>
</dict>
</plist>`;
}

// Intentionally conservative: only the exact direct-node records shipped by
// the old application are migrated. Never interpret shell commands, customized
// flags, disabled entries, system services or arbitrary VBS/plist code.
function recognizedLegacy(content, platform, name) {
  const text = content.replace(/\r\n/g, "\n").trim();
  const oldScript = script => /(?:^|[\\/])(?:zenrouter|9router)[\\/]cli\.js$/i.test(script);
  const runtime = executable => /(?:^|[\\/])(?:node|bun)(?:\.exe)?$/i.test(executable);
  if (platform === "linux") {
    const lines = text.split("\n");
    const keys = new Set(["Type", "Name", "Comment", "Exec", "Hidden", "NoDisplay", "X-GNOME-Autostart-enabled"]);
    const values = {};
    if (lines.shift() !== "[Desktop Entry]") return false;
    for (const line of lines) {
      const match = line.match(/^([^=]+)=(.*)$/);
      if (!match || !keys.has(match[1]) || match[1] in values) return false;
      values[match[1]] = match[2];
    }
    const match = values.Exec?.match(/^(\S+) (\S+) --tray --skip-update$/);
    return values.Type === "Application" && ["ZenRouter", "9Router"].includes(values.Name)
      && values.Comment === `${values.Name} API Proxy` && values.Hidden === "false" && values.NoDisplay === "false"
      && values["X-GNOME-Autostart-enabled"] === "true" && !!match && runtime(match[1]) && oldScript(match[2]);
  }
  if (platform === "win32") {
    const match = text.match(/^Set WshShell = CreateObject\("WScript\.Shell"\)\nWshShell\.Run """([^"\r\n]+)"" ""([^"\r\n]+)"" --tray --skip-update", 0, False$/);
    return !!match && runtime(match[1]) && oldScript(match[2]);
  }
  const strings = [...text.matchAll(/<string>([^<]*)<\/string>/g)].map(match => unescapeXml(match[1]));
  if (strings.length !== 8 || strings[0] !== `com.${name}.autostart` || !runtime(strings[1]) || !oldScript(strings[2])) return false;
  // Compare the whole normalized record, not just trusted-looking substrings.
  const expected = startupContent("darwin", strings[2], strings[1])
    .replaceAll(APP_LABEL, `com.${name}.autostart`).replaceAll("/tmp/kitsune-router", `/tmp/${name}`);
  return text === expected.trim();
}

function migrateLegacyAutoStart(cliPath, { platform = process.platform, home = os.homedir(), env = process.env, sourceName } = {}) {
  const result = { migrated: false, warnings: [] };
  const directory = startupDirectory(platform, home, env);
  const script = getCliJsPath(cliPath);
  if (!directory || !script) return result;
  const target = path.join(directory, startupName(platform));
  const sources = LEGACY_NAMES.filter(name => !sourceName || name === sourceName).map(name => ({ name, file: path.join(directory, startupName(platform, name)) })).filter(record => regularFile(record.file));
  if (!sources.length) return result;
  // Never merge/replace an already configured Kitsune Router record.
  if (regularFile(target)) { result.warnings.push("Existing and legacy auto-start records both retained; review them to avoid duplicate startup."); return result; }
  if (sources.length > 1) { result.warnings.push("Multiple legacy auto-start records retained; select one manually."); return result; }
  const source = sources[0];
  const identity = fs.lstatSync(source.file);
  const original = fs.readFileSync(source.file, "utf8");
  if (!recognizedLegacy(original, platform, source.name)) {
    result.warnings.push("Customized or disabled legacy auto-start retained unchanged; review it manually.");
    return result;
  }
  const backup = `${source.file}.kitsune-router-backup`;
  if (regularFile(backup)) { result.warnings.push("A legacy auto-start backup already exists; review the interrupted migration."); return result; }
  // File-only migration. A launchd job may remain registered until next login;
  // do not unload/load it and accidentally launch or kill a gateway here.
  fs.copyFileSync(source.file, backup, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(backup, 0o600);
  const backupFd = fs.openSync(backup, "r+");
  try { fs.fsyncSync(backupFd); } finally { fs.closeSync(backupFd); }
  const unchanged = () => {
    regularFile(source.file);
    const current = fs.lstatSync(source.file);
    return current.dev === identity.dev && current.ino === identity.ino && fs.readFileSync(source.file, "utf8") === original;
  };
  if (!unchanged()) throw new Error("Legacy auto-start changed during migration; backup retained");
  const content = startupContent(platform, script);
  const staged = `${target}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(staged, content, { flag: "wx", mode: 0o600 });
  const fd = fs.openSync(staged, "r+");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  // A hard link publishes a complete file with atomic no-replace semantics.
  // Unlike rename it cannot overwrite a record created by a concurrent user.
  try { fs.linkSync(staged, target); }
  finally { fs.unlinkSync(staged); }
  if (!unchanged()) {
    result.warnings.push("Legacy auto-start changed during publication; both records retained for manual review.");
    return result;
  }
  fs.unlinkSync(source.file);
  result.migrated = true;
  result.warnings.push("Legacy auto-start backed up and updated for the next login; no startup service was executed.");
  return result;
}

/**
 * Resolve the absolute path to this package's cli.js.
 *
 * Order of preference:
 *   1. Explicit `cliPath` argument — cleanest, used when called from running
 *      cli.js with `__filename`.
 *   2. `process.argv[1]` if it's our cli.js — true when kitsune-router is currently
 *      running and the tray menu fires this code path.
 *   3. Compute relative to this file's own location. autostart.js lives at
 *      `<pkg>/src/cli/tray/autostart.js`, so cli.js is three levels up.
 *      This works for any global install layout (nvm, Volta, asdf, Homebrew,
 *      /usr/local, etc.) without depending on `npm bin -g` (removed in npm 9)
 *      or a hardcoded `/usr/local/...` path.
 *
 * Returns null if no candidate exists — callers should not write an autostart
 * entry pointing at a non-existent script.
 */
function getCliJsPath(cliPath) {
  if (cliPath) {
    const resolved = path.resolve(cliPath);
    if (fs.existsSync(resolved)) return resolved;
  }
  if (process.argv[1]) {
    const resolved = path.resolve(process.argv[1]);
    if (path.basename(resolved) === "cli.js" && fs.existsSync(resolved)) {
      return resolved;
    }
  }
  const computed = path.resolve(__dirname, "..", "..", "..", "cli.js");
  if (fs.existsSync(computed)) return computed;
  return null;
}

/**
 * Enable auto startup on OS boot
 * @param {string} cliPath - Optional path to cli.js (defaults to auto-detect)
 * @returns {boolean} success
 */
function enableAutoStart(cliPath, launch) {
  const platform = process.platform;
  if (platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
  try {
    const directory = startupDirectory(platform, os.homedir(), process.env);
    const script = getCliJsPath(cliPath);
    if (!directory || !script || (platform === "win32" && !fs.existsSync(directory))) return false;
    const file = path.join(directory, startupName(platform));
    const content = startupContent(platform, script, process.execPath, launch);
    if (platform !== "win32") fs.mkdirSync(directory, { recursive: true });
    regularFile(file);
    atomicWrite(file, content);
    return true;
  } catch { return false; }
}

// Auto-start is a next-login preference, not a request to launch another
// gateway now. In particular, loading or unloading a launchd agent here can
// replace the running gateway or terminate this very tray.
function disableAutoStart() {
  try {
    const directory = startupDirectory(process.platform, os.homedir(), process.env);
    if (!directory) return false;
    const file = path.join(directory, startupName(process.platform));
    if (regularFile(file)) fs.unlinkSync(file);
    return true;
  } catch { return false; }
}

function isAutoStartEnabled() {
  try {
    const directory = startupDirectory(process.platform, os.homedir(), process.env);
    return !!directory && regularFile(path.join(directory, startupName(process.platform)));
  } catch { return false; }
}

module.exports = {
  enableAutoStart,
  disableAutoStart,
  isAutoStartEnabled,
  migrateLegacyAutoStart,
};
