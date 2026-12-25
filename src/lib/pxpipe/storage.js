import { constants } from "node:fs";
import { lstat, mkdir, open, rename } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "@/lib/dataDir.mjs";

export const PXPIPE_DIR = path.join(DATA_DIR, "pxpipe");
const NO_LINKS = (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0);
const MAX_LINE = 2048;

export async function checkDirectory(directory) {
  if (!(await lstat(directory)).isDirectory()) throw new Error("Invalid PXPIPE directory");
}

export async function checkRoot(create = false) {
  await checkDirectory(DATA_DIR);
  if (create) await mkdir(PXPIPE_DIR, { recursive: true, mode: 0o700 });
  await checkDirectory(PXPIPE_DIR);
}

export async function regularFile(file) {
  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1) throw new Error("Invalid PXPIPE file");
  return info;
}

// Check identity as well as O_NOFOLLOW: the flag isn't available on every OS.
async function withFile(file, append, consume) {
  let before;
  try { before = await regularFile(file); }
  catch (error) { if (!append || error.code !== "ENOENT") throw error; }
  const flags = append ? constants.O_WRONLY | constants.O_APPEND : constants.O_RDONLY;
  const create = before ? 0 : constants.O_CREAT | constants.O_EXCL;
  const handle = await open(file, flags | NO_LINKS | create, 0o600);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || (before && (info.dev !== before.dev || info.ino !== before.ino))) {
      throw new Error("PXPIPE file changed");
    }
    if (append && process.platform !== "win32" && (info.mode & 0o777) !== 0o600) await handle.chmod(0o600);
    return await consume(handle, info.size);
  } finally {
    await handle.close();
  }
}

export function readMetadata(file, maxBytes) {
  return withFile(file, false, async (handle, size) => {
    if (!size || size > maxBytes) throw new Error("Invalid PXPIPE metadata size");
    const buffer = Buffer.allocUnsafe(size);
    const { bytesRead } = await handle.read(buffer, 0, size, 0);
    if (bytesRead !== size) throw new Error("Incomplete PXPIPE metadata");
    return JSON.parse(buffer.toString("utf8"));
  });
}

export async function appendLog(name, lines, maxBytes, rotate = false) {
  await checkRoot(true);
  const file = path.join(PXPIPE_DIR, name);
  const written = await withFile(file, true, async (handle, size) => {
    if (size + Buffer.byteLength(lines) > maxBytes) {
      if (rotate) return false;
      await handle.truncate(0);
    }
    await handle.writeFile(lines);
    return true;
  });
  if (!written) {
    await rename(file, `${file}.1`);
    await withFile(file, true, handle => handle.writeFile(lines));
  }
}

// Process at most the retained tail, one chunk per async read. Never collect a
// whole file or a malformed, arbitrarily long JSONL record in memory.
export async function scanLog(name, maxBytes, accept) {
  try {
    await checkRoot();
    await withFile(path.join(PXPIPE_DIR, name), false, async (handle, size) => {
      if (!size) return;
      const buffer = Buffer.allocUnsafe(Math.min(size, 64 * 1024));
      let offset = Math.max(0, size - maxBytes);
      let partial = "";
      let discard = offset > 0;
      while (offset < size) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
        if (!bytesRead) break;
        offset += bytesRead;
        const chunk = buffer.toString("utf8", 0, bytesRead);
        let start = 0;
        while (start < chunk.length) {
          const end = chunk.indexOf("\n", start);
          const stop = end < 0 ? chunk.length : end;
          if (partial.length + stop - start > MAX_LINE) discard = true;
          if (!discard) partial += chunk.slice(start, stop);
          if (end < 0) break;
          if (!discard && partial) accept(partial);
          partial = "";
          discard = false;
          start = end + 1;
        }
      }
      if (!discard && partial) accept(partial);
    });
  } catch (error) {
    // Missing logs are normal before the first event and after rotation.
    if (error.code !== "ENOENT") throw error;
  }
}
