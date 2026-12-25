const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

// Match node-machine-id's Windows normalization and default hash exactly.
// Running REG.exe directly avoids cmd.exe and a visible console at logon.
function readSystemMachineId() {
  if (process.platform !== "win32") return require("node-machine-id").machineIdSync();
  const { execFileSync } = require("node:child_process");
  const windows = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  const system = process.arch === "ia32" && process.env.PROCESSOR_ARCHITEW6432 ? "Sysnative" : "System32";
  const result = execFileSync(path.win32.join(windows, system, "REG.exe"), [
    "QUERY", "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid",
  ], {
    windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000, maxBuffer: 16384,
  });
  const guid = result.match(/^\s*MachineGuid\s+REG_SZ\s+([^\r\n]+)$/im)?.[1].replace(/\s+/g, "").toLowerCase();
  if (!guid) throw new Error("Windows machine ID unavailable");
  return crypto.createHash("sha256").update(guid).digest("hex");
}

const CLI_AUTH_SALT = "zen-cli-auth";
const MAX_VALUE_BYTES = 4096;

function stagingPrefix(target) {
  return `.${path.basename(target)}.`;
}

function sameFile(first, second) {
  return first.dev === second.dev && first.ino === second.ino;
}

function hasPublicationLink(target, descriptor, stat) {
  if (stat.nlink !== 2) return false;
  const directory = path.dirname(target);
  const prefix = stagingPrefix(target);
  for (const name of fs.readdirSync(directory)) {
    if (!name.startsWith(prefix) || !/^[a-f0-9-]{36}\.tmp$/.test(name.slice(prefix.length))) continue;
    try {
      const staging = fs.lstatSync(path.join(directory, name));
      if (staging.isFile() && sameFile(stat, staging)) return true;
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  // The writer may remove its staging name while a reader checks the inode.
  return fs.fstatSync(descriptor).nlink === 1;
}

function readIdentity(target) {
  const before = fs.lstatSync(target);
  if (!before.isFile()) throw new Error("Installation identity requires a private regular file");
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
  const descriptor = fs.openSync(target, flags);
  try {
    const current = fs.fstatSync(descriptor);
    if (!current.isFile() || !sameFile(before, current) || current.size < 1 || current.size > MAX_VALUE_BYTES ||
        (current.nlink !== 1 && !hasPublicationLink(target, descriptor, current))) {
      throw new Error("Existing installation identity is invalid; refusing replacement");
    }
    const value = fs.readFileSync(descriptor, "utf8").trim();
    if (!value || /[\x00-\x1f\x7f]/.test(value)) throw new Error("Existing installation identity is invalid; refusing replacement");
    return value;
  } finally { fs.closeSync(descriptor); }
}

function resolveIdentity(directory, name, generate) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(directory).isDirectory()) throw new Error("Installation identity requires a private directory");
  const target = path.join(directory, name);
  try { return readIdentity(target); }
  catch (error) { if (error.code !== "ENOENT") throw error; }

  // Publish a fully written inode exclusively. A loser reads the winner and
  // never caches its own uncommitted value or truncates the live file.
  const temporary = path.join(directory, `${stagingPrefix(target)}${crypto.randomUUID()}.tmp`);
  const descriptor = fs.openSync(temporary, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(descriptor, generate());
      fs.fsyncSync(descriptor);
    } finally { fs.closeSync(descriptor); }
    try { fs.linkSync(temporary, target); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    return readIdentity(target);
  } finally { fs.unlinkSync(temporary); }
}

function createInstallationIdentity(dataDir, readMachineId = readSystemMachineId) {
  let rawId, cliToken;
  function getRawMachineId() {
    return rawId ??= resolveIdentity(dataDir, "machine-id", () => {
      try { return readMachineId() || crypto.randomUUID(); }
      catch { return crypto.randomUUID(); }
    });
  }
  function getCliToken() {
    if (cliToken) return cliToken;
    const raw = getRawMachineId();
    const secret = resolveIdentity(path.join(dataDir, "auth"), "cli-secret", () => crypto.randomBytes(32).toString("hex"));
    return cliToken = crypto.createHash("sha256").update(raw + CLI_AUTH_SALT + secret).digest("hex").substring(0, 16);
  }
  return { getRawMachineId, getCliToken };
}

module.exports = { CLI_AUTH_SALT, createInstallationIdentity, readSystemMachineId };
