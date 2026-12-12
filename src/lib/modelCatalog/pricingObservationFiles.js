import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { validatePricingObservation } from "../../../open-sse/providers/metadata/modelsDevPricingObservation.js";

export const FILE_NAME = /^\d{1,16}-[a-f\d]{64}\.json$/;
export const MAX_OBSERVATION_BYTES = 8 * 1024 * 1024;
export const observationDigest = bytes => createHash("sha256").update(bytes).digest("hex");

export function directoryStat(folder) {
  const stat = fs.lstatSync(folder, { bigint: true });
  if (!stat.isDirectory()) throw new Error("Pricing observations must use a real directory");
  return stat;
}

export function decodeStoredPricingObservation(payload, observedAt, digest) {
  if (typeof payload !== "string" || Buffer.byteLength(payload) > MAX_OBSERVATION_BYTES || observationDigest(payload) !== digest) {
    throw new Error("Pricing observation checksum mismatch or unavailable payload");
  }
  const observation = validatePricingObservation(JSON.parse(payload));
  if (Date.parse(observation.source.verifiedAtUtc) !== observedAt) throw new Error("Pricing observation timestamp mismatch");
  return observation;
}

export function readLegacyRecord(folder, name) {
  const separator = name.indexOf("-");
  const observedAt = Number(name.slice(0, separator));
  const digest = name.slice(separator + 1, -5);
  // Verify the file after opening. This also protects legacy migration if a
  // file is replaced between directory listing and the read.
  const fd = fs.openSync(path.join(folder, name), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  let payload;
  try {
    const file = fs.fstatSync(fd);
    if (!file.isFile() || file.nlink !== 1 || file.size > MAX_OBSERVATION_BYTES) throw new Error("Invalid pricing observation file");
    // One extra byte detects growth without allocating for the entire file.
    const bytes = Buffer.allocUnsafe(file.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = fs.readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== file.size) throw new Error("Pricing observation file changed while reading");
    payload = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length));
  } finally { fs.closeSync(fd); }
  return { observedAt, digest, payload, observation: decodeStoredPricingObservation(payload, observedAt, digest) };
}

/** Preserve the timestamp of an unreadable record so an older quote cannot replace it. */
export function* readLegacyPricingRecords(directory) {
  try { directoryStat(directory); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  for (const name of fs.readdirSync(directory).filter(name => FILE_NAME.test(name))) {
    const separator = name.indexOf("-");
    const observedAt = Number(name.slice(0, separator));
    if (!Number.isSafeInteger(observedAt) || observedAt > 8640000000000000) continue;
    let record;
    try { record = readLegacyRecord(directory, name); }
    catch (error) {
      if (["EACCES", "EPERM", "EIO"].includes(error.code)) throw error;
      record = { observedAt, digest: name.slice(separator + 1, -5), payload: null };
    }
    yield record;
  }
}
