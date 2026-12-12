import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DATA_DIR } from "@/lib/dataDir.mjs";

export const HEADROOM_VERSION = "0.46.0";
export const HEADROOM_COMPRESSION_EXTRAS = ["code", "ml"];
export const HEADROOM_DIR = path.join(DATA_DIR, "headroom");

const ACTIVE_PROFILE = path.join(HEADROOM_DIR, "active-profile.json");
const PROFILE_NAME = /^profile-[A-Za-z0-9]{6}$/;

export function canonicalExtras(extras) {
  return HEADROOM_COMPRESSION_EXTRAS.filter(extra => extras.includes(extra));
}

export function profileExecutables(directory) {
  const windows = process.platform === "win32";
  const bin = path.join(directory, windows ? "Scripts" : "bin");
  return {
    python: path.join(bin, windows ? "python.exe" : "python"),
    binary: path.join(bin, windows ? "headroom.exe" : "headroom"),
  };
}

export function readHeadroomProfile(file = ACTIVE_PROFILE) {
  try {
    const { directory, version, extras } = JSON.parse(fs.readFileSync(file, "utf8"));
    if (typeof directory !== "string" || !PROFILE_NAME.test(directory)) return null;
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) return null;
    if (!Array.isArray(extras) || canonicalExtras(extras).length !== extras.length) return null;
    const executables = profileExecutables(path.join(HEADROOM_DIR, directory));
    if (!fs.existsSync(executables.binary) || !fs.existsSync(executables.python)) return null;
    return { directory, version, extras, ...executables };
  } catch {
    return null;
  }
}

export function profileCacheFile(extras) {
  return path.join(HEADROOM_DIR, `profile-${HEADROOM_VERSION}-proxy${extras.map(extra => `-${extra}`).join("")}.json`);
}

export function writeHeadroomProfile({ directory, version, extras }, file = ACTIVE_PROFILE) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify({ directory, version, extras }), { flag: "wx", mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function headroomProfileStatus(profile) {
  return {
    installed: Boolean(profile),
    managedProfile: Boolean(profile),
    version: profile?.version ?? null,
    extras: Object.fromEntries(HEADROOM_COMPRESSION_EXTRAS.map(extra => [extra, profile?.extras.includes(extra) ?? false])),
  };
}
