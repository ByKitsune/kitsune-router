import path from "node:path";
import fs from "node:fs";
import { DATA_DIR } from "../dataDir.mjs";

const CONFIGURED_DATA_DIR = process.env.DATA_DIR;

export const DB_DIR = path.join(DATA_DIR, "db");
export const DATA_FILE = path.join(DB_DIR, "data.sqlite");
export const BACKUPS_DIR = path.join(DB_DIR, "backups");
export const LEGACY_FILES = {
  main: path.join(DATA_DIR, "db.json"),
  usage: path.join(DATA_DIR, "usage.json"),
  disabled: path.join(DATA_DIR, "disabledModels.json"),
  details: path.join(DATA_DIR, "request-details.json"),
};

// Keep these in sync with cli/hooks/dataDirectory.js. Relocation's stopped
// check observes our engine owner markers before copying the source.
const RELOCATION_MARKERS = [
  path.join(DATA_DIR, ".kitsune-router-migration.lock"),
  `${DATA_DIR}.migration.lock`,
  path.join(DATA_DIR, ".kitsune-router-migration-incomplete"),
];

export function assertNoDataDirRelocation() {
  let occupied;
  try { occupied = RELOCATION_MARKERS.some(marker => fs.lstatSync(marker, { throwIfNoEntry: false })); }
  catch (cause) {
    throw Object.assign(new Error("[DB] Cannot verify application state migration markers", { cause }), { code: "SQLITE_RELOCATION_BLOCKED" });
  }
  if (occupied) {
    throw Object.assign(new Error("[DB] Application state migration is in progress or incomplete. Review the migration before opening SQLite."), { code: "SQLITE_RELOCATION_BLOCKED" });
  }
}

function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory()) {
    throw new Error(`[DB] Refusing non-directory or symbolic link: ${dir}`);
  }
  // Windows requires an owner-only ACL on DATA_DIR; POSIX mode bits are not ACLs.
  if (process.platform !== "win32") {
    fs.chmodSync(dir, 0o700);
    if ((fs.statSync(dir).mode & 0o777) !== 0o700) {
      throw new Error(`[DB] Cannot secure directory permissions: ${dir}`);
    }
  }
}

function readDbFile() {
  const stat = fs.lstatSync(DATA_FILE, { throwIfNoEntry: false });
  if (stat) assertRegularDbFile(stat);
  return stat;
}

function assertRegularDbFile(stat) {
  if (!stat.isFile() || stat.nlink !== 1) {
    throw new Error(`[DB] Refusing non-regular or hard-linked database file: ${DATA_FILE}`);
  }
}

function hasPrivateDbMode(stat) {
  return stat && (process.platform === "win32" || (stat.mode & 0o7777) === 0o600);
}

export function ensurePrivateDbFile() {
  // Closing an unrelated raw descriptor drops same-process POSIX locks on its
  // inode. A valid private file needs no descriptor while workers use SQLite.
  let existing = readDbFile();
  if (hasPrivateDbMode(existing)) return;

  const flags = fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW || 0);
  let fd;
  if (!existing) {
    try { fd = fs.openSync(DATA_FILE, flags | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      existing = readDbFile();
      if (!existing) throw error;
      if (hasPrivateDbMode(existing)) return;
    }
  }
  fd ??= fs.openSync(DATA_FILE, flags);
  try {
    const stat = fs.fstatSync(fd);
    assertRegularDbFile(stat);
    if (existing && (existing.ino !== stat.ino || existing.dev !== stat.dev)) {
      throw new Error(`[DB] Database file changed during permission preparation: ${DATA_FILE}`);
    }
    if (!hasPrivateDbMode(stat)) {
      fs.fchmodSync(fd, 0o600);
      if (!hasPrivateDbMode(fs.fstatSync(fd))) {
        throw new Error(`[DB] Cannot secure database file permissions: ${DATA_FILE}`);
      }
    }
  } finally {
    fs.closeSync(fd);
  }
}

export function ensureBackupDirs() {
  // dataDir's legacy permission fallback must not silently start a different DB.
  const ignoredUnixPathOnWindows = process.platform === "win32" && /^\//.test(CONFIGURED_DATA_DIR || "");
  if (CONFIGURED_DATA_DIR && !ignoredUnixPathOnWindows && path.resolve(CONFIGURED_DATA_DIR) !== path.resolve(DATA_DIR)) {
    throw new Error(`[DB] Configured DATA_DIR is unavailable; refusing fallback database: ${CONFIGURED_DATA_DIR}`);
  }
  for (const dir of [DATA_DIR, DB_DIR, BACKUPS_DIR]) {
    ensurePrivateDir(dir);
  }
}

export function ensureDirs() {
  ensureBackupDirs();
  // Native SQLite derives WAL/SHM modes from the main DB. The private directory
  // also protects database replacement images and schema/legacy backup files.
  ensurePrivateDbFile();
}
