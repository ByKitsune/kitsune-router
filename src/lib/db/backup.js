// Verified safety snapshots before JSON import and schema changes. Recovery is
// manual and retention applies only to completed backup generations.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BACKUPS_DIR, LEGACY_FILES, ensureBackupDirs } from "./paths.js";
import { timestampSlug, getAppVersion } from "./version.js";

const KEEP_BACKUPS = 3;
const COMPLETION_FILE = ".complete.json";
const MAX_COMPLETION_BYTES = 1024;
const BACKUP_FILES = new Set(["data.sqlite", ...Object.values(LEGACY_FILES).map(file => path.basename(file))]);

function backupName(name) {
  if (typeof name !== "string" || !name || name === "." || name === ".." || /[\\/:\0]/.test(name)) {
    throw new Error("Invalid backup filename");
  }
  return name;
}

function privateMode(fd, mode, directory = false) {
  try {
    const stat = fs.fstatSync(fd);
    if (directory ? !stat.isDirectory() : (!stat.isFile() || stat.nlink > 1)) {
      throw new Error("Refusing non-regular or hard-linked backup");
    }
    if (process.platform !== "win32") {
      fs.fchmodSync(fd, mode);
      if ((fs.fstatSync(fd).mode & 0o777) !== mode) throw new Error("Backup permissions are not owner-only");
    }
    return stat;
  } catch (cause) {
    const error = new Error("[DB] Cannot secure backup permissions", { cause });
    error.code = "DB_BACKUP_PERMISSIONS";
    throw error;
  }
}

function validateBackupDir(dir) {
  if (!fs.lstatSync(dir).isDirectory()) throw new Error("Refusing backup-directory symbolic link or non-directory");
  // Windows directory ACLs cannot be validated through POSIX file modes.
  if (process.platform === "win32") return;
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_DIRECTORY || 0));
  try { privateMode(fd, 0o700, true); } finally { fs.closeSync(fd); }
}

function syncBackupDir(dir) {
  if (process.platform === "win32") return;
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_DIRECTORY || 0));
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function removeCreatedBackup(file, stat) {
  try {
    const current = fs.lstatSync(file);
    if (current.ino === stat.ino && current.dev === stat.dev) fs.unlinkSync(file);
  } catch { /* Never remove a collision or another writer's replacement. */ }
}

function createPrivateBackup(file) {
  // O_EXCL rejects existing files, symlinks and hardlinks without following or
  // truncating them. Permission checks precede every byte and native ATTACH.
  const fd = fs.openSync(file, "wx", 0o600);
  const stat = fs.fstatSync(fd);
  try {
    privateMode(fd, 0o600);
    return { fd, stat };
  } catch (error) {
    fs.closeSync(fd);
    removeCreatedBackup(file, stat);
    throw error;
  }
}

function backupPath(label) {
  return path.join(BACKUPS_DIR, backupName(`${label}-${getAppVersion()}-${timestampSlug()}`));
}

export function makeBackupDir(label) {
  ensureBackupDirs();
  const dir = backupPath(label);
  try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (error) { if (error.code !== "EEXIST") throw error; }
  validateBackupDir(dir);
  return dir;
}

function fileSize(file) {
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.nlink > 1 || info.size === 0) throw new Error("Backup member is missing or invalid");
  return info.size;
}

function completedBackup(dir) {
  try {
    const marker = path.join(dir, COMPLETION_FILE);
    if (!fs.lstatSync(dir).isDirectory() || fileSize(marker) > MAX_COMPLETION_BYTES) return false;
    const content = JSON.parse(fs.readFileSync(marker, "utf8"));
    if (!content || typeof content !== "object" || Array.isArray(content)) return false;
    const files = Object.entries(content);
    return files.length > 0 && files.every(([name, size]) =>
      BACKUP_FILES.has(name) && Number.isSafeInteger(size) && size === fileSize(path.join(dir, name))
    );
  } catch {
    return false;
  }
}

export function publishBackup(label, writeFiles) {
  // The native adapter already owns an SQLite handle. Opening and closing a
  // second raw descriptor for its inode releases process-wide POSIX locks.
  ensureBackupDirs();
  let destination = backupPath(label);
  try {
    fs.lstatSync(destination);
    if (!completedBackup(destination)) throw new Error("Backup already exists; refusing overwrite");
    destination += `-${randomUUID()}`;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const stage = fs.mkdtempSync(`${destination}.pending-`);
  try {
    validateBackupDir(stage);
    const files = writeFiles(stage);
    if (!Array.isArray(files) || files.length === 0) throw new Error("Backup contains no files");
    const sizes = {};
    for (const file of files) {
      const name = path.basename(file);
      if (file !== path.join(stage, name) || !BACKUP_FILES.has(name)) throw new Error("Invalid backup member");
      sizes[name] = fileSize(file);
    }
    const marker = createPrivateBackup(path.join(stage, COMPLETION_FILE));
    try {
      fs.writeFileSync(marker.fd, JSON.stringify(sizes));
      fs.fsyncSync(marker.fd);
    } finally {
      fs.closeSync(marker.fd);
    }
    syncBackupDir(stage);
    try {
      fs.renameSync(stage, destination);
    } catch (error) {
      // Another worker can publish this timestamp while our private stage is
      // being written. Keep both verified generations without taking a new copy.
      if (!["EEXIST", "ENOTEMPTY"].includes(error.code) || !completedBackup(destination)) throw error;
      destination += `-${randomUUID()}`;
      fs.renameSync(stage, destination);
    }
    syncBackupDir(BACKUPS_DIR);
    return destination;
  } catch (error) {
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* Preserve the original failure. */ }
    throw error;
  }
}

export function backupFile(srcPath, destDir, destName = null) {
  let sourceStat;
  try { sourceStat = fs.lstatSync(srcPath); } catch (error) { if (error.code === "ENOENT") return null; throw error; }
  if (!sourceStat.isFile() || sourceStat.nlink > 1) throw new Error("Refusing non-regular or hard-linked backup source");
  const name = backupName(destName || path.basename(srcPath));
  validateBackupDir(destDir);
  const dest = path.join(destDir, name);
  const source = fs.openSync(srcPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  let created;
  try {
    const stat = fs.fstatSync(source);
    if (!stat.isFile() || stat.nlink > 1 || stat.ino !== sourceStat.ino || stat.dev !== sourceStat.dev) {
      throw new Error("Backup source changed or is not a regular file");
    }
    created = createPrivateBackup(dest);
    // copyFile may restore the source mode. Copy via descriptors instead, using
    // bounded memory and the already-private destination, without reopening it.
    const buffer = Buffer.alloc(64 * 1024);
    let total = 0;
    let count;
    while ((count = fs.readSync(source, buffer, 0, buffer.length, null)) > 0) {
      total += count;
      let offset = 0;
      while (offset < count) {
        const written = fs.writeSync(created.fd, buffer, offset, count - offset, null);
        if (written <= 0) throw new Error("Backup write made no progress");
        offset += written;
      }
    }
    fs.fsyncSync(created.fd);
    const current = fs.lstatSync(srcPath);
    if (!current.isFile() || current.nlink > 1 || current.ino !== stat.ino || current.dev !== stat.dev ||
        current.size !== total || total !== stat.size || current.mtimeMs !== stat.mtimeMs || current.ctimeMs !== stat.ctimeMs) {
      throw new Error("Backup source changed during copy");
    }
    return dest;
  } catch (error) {
    if (created) {
      fs.closeSync(created.fd);
      removeCreatedBackup(dest, created.stat);
      created = null;
    }
    throw error;
  } finally {
    if (created) fs.closeSync(created.fd);
    fs.closeSync(source);
  }
}

export function backupDatabase(adapter, destDir) {
  const dest = path.join(destDir, "data.sqlite");
  if (adapter.singleProcessOnly) {
    // The SQL.js owner lock makes its flushed host image a stable snapshot.
    adapter.flushDurable();
    const snapshot = backupFile(adapter.persistedPath, destDir, "data.sqlite");
    if (!snapshot) throw new Error("SQLite backup source is missing");
    adapter.verifyBackup(snapshot);
    return snapshot;
  }

  validateBackupDir(destDir);
  const created = createPrivateBackup(dest);
  const escaped = dest.replace(/'/g, "''");

  try {
    // SQLite includes committed WAL changes and all tables and schema objects.
    // The private, empty destination already exists before SQLite writes it.
    adapter.exec(`VACUUM main INTO '${escaped}'`);
    adapter.exec(`ATTACH DATABASE '${escaped}' AS migration_backup`);
    try {
      const check = adapter.all("PRAGMA migration_backup.integrity_check");
      if (check.length !== 1 || check[0].integrity_check !== "ok") {
        throw new Error("SQLite backup did not pass its integrity check");
      }
    } finally {
      adapter.exec("DETACH DATABASE migration_backup");
    }
    // VACUUM INTO does not always sync its output before returning.
    fs.fsyncSync(created.fd);
  } catch (error) {
    fs.closeSync(created.fd);
    removeCreatedBackup(dest, created.stat);
    throw error;
  }
  fs.closeSync(created.fd);
  return dest;
}

export function pruneOldBackups() {
  if (!fs.existsSync(BACKUPS_DIR)) return;
  const entries = [];
  for (const entry of fs.readdirSync(BACKUPS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.includes(".pending-")) continue;
    const full = path.join(BACKUPS_DIR, entry.name);
    // Older installations and interrupted writes can have markerless backups.
    // Preserve these for manual review and keep them out of automatic rotation.
    if (!completedBackup(full)) continue;
    try { entries.push({ full, mtime: fs.lstatSync(full).mtimeMs }); } catch { /* Another worker may prune it. */ }
  }
  entries.sort((a, b) => b.mtime - a.mtime || a.full.localeCompare(b.full));

  for (const old of entries.slice(KEEP_BACKUPS)) {
    try { fs.rmSync(old.full, { recursive: true, force: true }); } catch {}
  }
}
