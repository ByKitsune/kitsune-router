// Server-only, append-only publication of validated public pricing observations.
// Each worker writes an independent immutable file; another worker cannot lose
// its observation through a read/modify/write race on a shared manifest.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { catalogContentLength } from "../../shared/utils/catalogRequest.js";
import { parsePricingTimestamp } from "../../../open-sse/config/timeOfUsePricing.js";
import {
  createModelsDevPricingObservation, validateModelsDevPricingObservation,
  setModelsDevPricingObservationSource,
} from "../../../open-sse/providers/metadata/modelsDevPricing.js";

import { directoryStat, FILE_NAME, MAX_OBSERVATION_BYTES, observationDigest, readLegacyRecord } from "./pricingObservationFiles.js";

const MAX_LOADED_OBSERVATIONS = 64;
const MAX_CATALOG_BYTES = 32 * 1024 * 1024;
export function createPricingObservationStore(directory) {
  const folder = path.resolve(directory);
  let cachedStamp = null;
  let cachedNamesKey = null;
  let history = [];
  let loaded = new Map();
  let names = [];
  let namesAtInstant = new Map();
  let cachedSelection = null;

  function prepare() {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    directoryStat(folder);
    if (process.platform !== "win32") fs.chmodSync(folder, 0o700);
  }

  function read(options = {}) {
    let stat;
    try { stat = directoryStat(folder); }
    catch (error) {
      cachedStamp = null; cachedNamesKey = null; history = []; loaded = new Map();
      if (error.code === "ENOENT") return history;
      throw error;
    }
    const stamp = `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}`;
    // Directory timestamps have coarse granularity on common filesystems
    // (current_time ticks), so a same-tick append can reuse the cached stamp
    // and hide a newly published or corrupted observation. Refreshing the
    // name list on every read is cheap; parsed observations stay cached by
    // their content-addressed names below.
    names = fs.readdirSync(folder).filter(name => FILE_NAME.test(name))
      .sort((a, b) => Number(b.split("-")[0]) - Number(a.split("-")[0]) || a.localeCompare(b));
    const namesKey = names.join(";");
    if (namesKey !== cachedNamesKey) {
      namesAtInstant = new Map();
      for (const name of names) {
        const instant = name.split("-")[0];
        if (!namesAtInstant.has(instant)) namesAtInstant.set(instant, []);
        namesAtInstant.get(instant).push(name);
      }
      cachedNamesKey = namesKey;
    }
    let selected = names.slice(0, MAX_LOADED_OBSERVATIONS);
    if (options.latestOnly || options.timestamp != null) {
      let match = names[0];
      if (options.timestamp != null) {
        const at = parsePricingTimestamp(options.timestamp)?.getTime();
        if (!Number.isFinite(at)) throw new Error("Invalid observation lookup timestamp");
        // Index all retained observations, then load the actual predecessor for
        // this request. A memory bound must never revive an older bundled rate.
        match = names.find(name => Number(name.split("-")[0]) <= at);
      }
      selected = namesAtInstant.get(match?.split("-")[0]) || [];
    }
    const selection = selected.join(";");
    if (stamp === cachedStamp && selection === cachedSelection) return history;
    const next = new Map();
    for (const name of selected) {
      if (loaded.has(name)) { next.set(name, loaded.get(name)); continue; }
      next.set(name, readLegacyRecord(folder, name).observation);
    }
    history = Object.freeze([...next.values()]);
    loaded = next;
    cachedStamp = stamp;
    cachedSelection = selection;
    return history;
  }

  function publish(catalog, source) {
    const observation = validateModelsDevPricingObservation(createModelsDevPricingObservation(catalog, source));
    const bytes = Buffer.from(JSON.stringify(observation));
    if (bytes.byteLength > MAX_OBSERVATION_BYTES) throw new Error("Pricing observation is too large");
    prepare();
    const name = `${Date.parse(observation.source.verifiedAtUtc)}-${observationDigest(bytes)}.json`;
    const destination = path.join(folder, name);
    const temporary = path.join(folder, `.${randomUUID()}.tmp`);
    let fd;
    try {
      fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600);
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
      fs.closeSync(fd); fd = undefined;
      // An identical publication is idempotent. Unique content-addressed names
      // preserve other workers' complete observations rather than merging rows.
      fs.renameSync(temporary, destination);
      cachedStamp = null;
      return observation;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
      try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
  }

  return { read, publish, directory: folder };
}

/** Reject empty/truncated/wrong-shaped responses before replacing any prices. */
export function parseModelsDevCatalog(bytes) {
  let catalog;
  try {
    catalog = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    // JSON.parse can include upstream text in its exception; sync diagnostics
    // reach both logs and the management endpoint.
    throw new Error("Invalid models.dev catalog encoding or JSON");
  }
  if (!catalog || typeof catalog !== "object" || Array.isArray(catalog)) throw new Error("Invalid models.dev catalog");
  let models = 0;
  for (const [provider, row] of Object.entries(catalog)) {
    if (!provider.trim() || provider.includes(":") || !row || typeof row !== "object" || !row.models || typeof row.models !== "object" || Array.isArray(row.models)
      || (row.id !== undefined && row.id !== provider)) throw new Error("Invalid models.dev provider record");
    for (const [id, model] of Object.entries(row.models)) {
      if (!id.trim() || !model || typeof model !== "object" || Array.isArray(model) || (model.id !== undefined && model.id !== id)) throw new Error("Invalid models.dev model record");
      if (model.modalities !== undefined) {
        if (!model.modalities || typeof model.modalities !== "object" || Array.isArray(model.modalities)) throw new Error("Invalid models.dev modalities");
        for (const direction of ["input", "output"]) {
          const values = model.modalities[direction];
          if (values !== undefined && (!Array.isArray(values) || values.some(value => typeof value !== "string"))) throw new Error("Invalid models.dev modalities");
        }
      }
      models++;
    }
  }
  if (!models) throw new Error("Empty models.dev catalog");
  return catalog;
}

/** Read the full HTTPS response with an explicit size cap before hashing it. */
export async function readModelsDevResponse(response, signal) {
  const announced = catalogContentLength(response, MAX_CATALOG_BYTES);
  const reader = response.body?.getReader();
  if (!reader) throw new Error("models.dev response has no catalog body");
  const chunks = [];
  let size = 0;
  // Cancelling the reader settles an outstanding read without awaiting the
  // underlying transport's cleanup or retaining a Promise.race per chunk.
  const onAbort = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_CATALOG_BYTES) throw new Error("models.dev response is too large");
      if (value.byteLength) chunks.push(value);
    }
    if (announced !== null && announced !== size) throw new Error("Incomplete models.dev response");
    return Buffer.concat(chunks, size);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function installPricingObservationStore(directory) {
  const store = createPricingObservationStore(directory);
  // Resolver callers use one observation instant at a time. Do not load the
  // unrelated history into memory for ordinary, undated catalog lookups.
  setModelsDevPricingObservationSource(options => store.read({ ...options, latestOnly: true }));
  return store;
}
