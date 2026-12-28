import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

const pending = new Map();
const MAX_CONFIG_BYTES = 8 * 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// Only these messages are suitable for display. Parser and I/O exceptions can
// contain a whole line of credentials or the contents of a failed command.
export class CliConfigError extends Error {
  constructor(message, status = 500) {
    super(message);
    this.status = status;
  }
}

export function configError(error, fallback) {
  const known = error instanceof CliConfigError;
  return NextResponse.json({ error: known ? error.message : fallback }, {
    status: known ? error.status : 500, headers: { "Cache-Control": "no-store" },
  });
}

export const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);

export async function readSettingsRequest(request) {
  const body = await request.json().catch(() => null);
  if (!isRecord(body)) throw new CliConfigError("Invalid settings format.", 400);
  return body;
}

export function configDirectory(variable, fallback) {
  const value = process.env[variable] || fallback;
  if (!path.isAbsolute(value) || value.split(path.sep).includes("..")) {
    throw new CliConfigError(`${variable} must be an absolute directory without parent traversal.`);
  }
  return path.resolve(value);
}

// Never run a shell or the CLI to check installation. Prefer a known config
// and consult PATH only if the tool has not created one yet.
export function hasCliBinary(tool) {
  const windowsPath = process.platform === "win32" && process.env.APPDATA;
  const searchPath = windowsPath ? `${path.join(windowsPath, "npm")};${process.env.PATH || ""}` : process.env.PATH;
  return Boolean(searchPath && globalThis.Bun.which(tool, { PATH: searchPath }));
}

export async function serializeConfig(file, update) {
  const previous = pending.get(file) || Promise.resolve();
  const operation = previous.then(update, update);
  pending.set(file, operation);
  try {
    return await operation;
  } finally {
    if (pending.get(file) === operation) pending.delete(file);
  }
}

async function inspect(file) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

// Refuse both symlinked profiles and symlinks higher in the path. In a fresh
// install, check the nearest existing ancestor *before* creating descendants.
export async function checkDirectory(dir) {
  let current = dir;
  let stat = await inspect(current);
  while (!stat) {
    const parent = path.dirname(current);
    if (parent === current) throw new CliConfigError("Cannot find the config directory.");
    current = parent;
    stat = await inspect(current);
  }
  if (!stat.isDirectory() || path.relative(current, await fs.realpath(current)) !== "") {
    throw new CliConfigError("Use a real config directory, not a symbolic link.", 409);
  }
  return current === dir;
}

export async function readConfigFile(file) {
  const name = path.basename(file);
  try {
    const dirExists = await checkDirectory(path.dirname(file));
    const stat = dirExists ? await inspect(file) : null;
    if (!stat) return { file, content: null, stat: null };
    if (!stat.isFile() || stat.nlink !== 1) {
      throw new CliConfigError(`${name} must be a regular file, not a symbolic link or shared file.`, 409);
    }
    if (stat.size > MAX_CONFIG_BYTES || !(stat.mode & 0o444)) throw new CliConfigError(`Cannot safely read ${name}.`);
    const flag = constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0);
    const bytes = await fs.readFile(file, { flag });
    if (bytes.length !== stat.size) throw changed(file);
    const content = decoder.decode(bytes);
    if (content.includes("\0")) throw new CliConfigError(`Invalid text in ${name}.`);
    return { file, content, stat };
  } catch (error) {
    if (error instanceof CliConfigError) throw error;
    throw new CliConfigError(`Cannot read ${name}; refusing to overwrite it.`);
  }
}

const changed = file => new CliConfigError(`${path.basename(file)} changed while editing. Reload and try again.`, 409);

function sameFile(before, after) {
  return before && after && before.dev === after.dev && before.ino === after.ino && before.size === after.size && before.mtimeMs === after.mtimeMs;
}

async function verify(snapshot) {
  const latest = await readConfigFile(snapshot.file);
  if (latest.content !== snapshot.content || (snapshot.stat && (!sameFile(snapshot.stat, latest.stat) || snapshot.stat.ctimeMs !== latest.stat.ctimeMs))) {
    throw changed(snapshot.file);
  }
}

function requireWritable({ file, stat }) {
  if (stat && (!(stat.mode & 0o222) || (process.geteuid && stat.uid !== process.geteuid()))) {
    throw new CliConfigError(`Cannot replace ${path.basename(file)}. Check its owner and write permissions.`);
  }
}

// Only for a dedicated, wholly managed profile, never a shared config file.
export async function removeConfigFile(snapshot) {
  requireWritable(snapshot);
  await verify(snapshot);
  if (snapshot.stat) await fs.unlink(snapshot.file);
}

async function stage(file, content) {
  const temp = `${file}.${randomUUID()}.tmp`;
  const handle = await fs.open(temp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(content, "utf8");
      await handle.sync();
      return { temp, stat: await handle.stat() };
    } finally {
      await handle.close();
    }
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
}

async function rollback({ snapshot, stat }) {
  const { file, content } = snapshot;
  if (!await checkDirectory(path.dirname(file)) || !sameFile(stat, await inspect(file))) throw changed(file);
  if (content === null) {
    await fs.unlink(file);
    return;
  }
  const { temp } = await stage(file, content);
  try {
    if (!sameFile(stat, await inspect(file))) throw changed(file);
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

// Each entry is [snapshot, newText]. Omit newText to guard a sibling (e.g.
// OpenCode's alternate filename) without ever writing it. Stage all files
// before publishing; separate renames are not a crash-atomic transaction.
export async function writeConfigFiles(entries) {
  const staged = [];
  const committed = [];
  try {
    for (const [snapshot, content] of entries) {
      if (content === undefined || (content === snapshot.content && !(snapshot.stat?.mode & 0o077))) continue;
      const { file } = snapshot;
      requireWritable(snapshot);
      if (Buffer.byteLength(content) > MAX_CONFIG_BYTES) throw new CliConfigError("Resulting config is too large.");
      const dir = path.dirname(file);
      if (!await checkDirectory(dir)) {
        await fs.mkdir(dir, { recursive: true, mode: 0o700 });
        await checkDirectory(dir);
      }
      staged.push({ snapshot, ...await stage(file, content) });
    }
    // Even an unchanged document can have been replaced while a key was
    // being selected. Do not acknowledge a stale no-op as a successful Apply.
    for (const [snapshot] of entries) await verify(snapshot);
    for (const item of staged) {
      const { snapshot, temp } = item;
      if (committed.length) await verify(snapshot);
      if (snapshot.stat) await fs.rename(temp, snapshot.file);
      else await fs.link(temp, snapshot.file); // Atomic create, never overwrite.
      committed.push(item);
    }
  } catch (error) {
    // An external edit to one published file must not strand credentials in
    // the other files. Never overwrite that edit; restore every safe snapshot.
    let incomplete = false;
    for (const item of committed.reverse()) {
      try {
        await rollback(item);
      } catch {
        incomplete = true;
      }
    }
    if (incomplete) throw new CliConfigError("The update failed and could not be fully rolled back. Review the affected client files before retrying.", 409);
    throw error;
  } finally {
    await Promise.all(staged.map(({ temp }) => fs.rm(temp, { force: true })));
  }
}
