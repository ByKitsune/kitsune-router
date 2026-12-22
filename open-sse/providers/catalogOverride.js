// Read side of the model catalog synced from models.dev.
//
// Requests share a parsed copy of the saved catalog. A file timestamp change
// invalidates both that copy and its resolved reference cache.

import fs from "node:fs";
import { MODEL_CATALOG_STAT_INTERVAL_MS } from "../config/modelCatalog.js";
import path from "node:path";
import { DATA_DIR } from "@/lib/dataDir.mjs";
import { MODELS_DEV_CAPABILITY_SOURCE } from "./metadata/modelsDevCapabilities.js";
import { getModelsDevProviderId } from "./catalogProviders.js";
import { getDeclaredUpstreamModelId } from "./identity.js";

export const CATALOG_FILE = path.join(DATA_DIR, "model-catalog.json");
// Trimmed upstream catalog, read by the add-models skill (not by the router).
export const CATALOG_RAW_FILE = path.join(DATA_DIR, "model-catalog-raw.json");

// v5 stores complete literal numeric facts alongside modalities and rebuilds
// older captures whose provider mappings and numeric deltas may be stale.
export const CATALOG_VERSION = 5;

const EMPTY = { models: {}, providers: {} };
const bundledAt = Date.parse(MODELS_DEV_CAPABILITY_SOURCE.retrievedAtUtc);
let cache = EMPTY;
let cachedMtime = -1;
let lastCheckedAt = null;

function load() {
  // A single discovery pass can read thousands of facts. Check the file
  // (including absence) once per interval. Local sync invalidates immediately.
  const now = Date.now();
  if (lastCheckedAt !== null && now >= lastCheckedAt && now - lastCheckedAt < MODEL_CATALOG_STAT_INTERVAL_MS) return cache;
  lastCheckedAt = now;
  let mtime;
  try {
    mtime = fs.statSync(CATALOG_FILE).mtimeMs;
  } catch {
    cache = EMPTY;
    cachedMtime = -1;
    return cache;
  }
  if (mtime === cachedMtime) return cache;

  cachedMtime = mtime;
  try {
    const parsed = JSON.parse(fs.readFileSync(CATALOG_FILE, "utf8"));
    cache = parsed?.v === CATALOG_VERSION && Number.isSafeInteger(parsed.syncedAt)
      && parsed.syncedAt >= bundledAt && parsed.syncedAt <= 8640000000000000
      ? { models: parsed.models || {}, providers: parsed.providers || {}, syncedAt: parsed.syncedAt, references: new WeakMap() }
      : EMPTY;
  } catch {
    cache = EMPTY;
  }
  return cache;
}

function getLiveReference(provider, model, saved = load()) {
  if (!saved.syncedAt) return null;
  const product = getModelsDevProviderId(provider);
  if (!product) return null;
  const sourceModel = getDeclaredUpstreamModelId(provider, model);
  const capabilities = saved.models[`${provider}:${sourceModel}`];
  if (!capabilities) return null;
  return {
    provider, model, product, sourceModel, capabilities, synced: true,
    source: {
      sourceUrl: MODELS_DEV_CAPABILITY_SOURCE.sourceUrl, repository: MODELS_DEV_CAPABILITY_SOURCE.repository,
      retrievedAtUtc: new Date(saved.syncedAt).toISOString(),
    },
  };
}

// Modalities are recorded per gateway upstream, and gateways disagree about the
// same weights — some do not proxy images at all — so the key is provider +
// model, in the local provider id space, exactly like the limits below. Keying
// by model id alone made short ids collide across vendors: "auto", "free" and
// "efficient" are router modes in one catalog and model names in another, and a
// request to the router mode inherited a stranger's vision.
export function getCatalogModalities(provider, model) {
  if (!provider) return null;
  return load().models[`${provider}:${model}`] || null;
}

// Context and output limits are a property of the gateway too: each one
// truncates differently, so these stay keyed by provider + model.
export function getCatalogLimits(provider, model) {
  if (!provider) return null;
  const catalog = load();
  return catalog.providers[provider]?.[model] || catalog.models[`${provider}:${model}`] || null;
}

// A delta alone cannot distinguish an omitted upstream limit from a confirmed
// equal value. Use the complete exact row to advance an older bundled record.
function getNewerReference(bundled) {
  const saved = load();
  if (!saved.references) return null;
  if (saved.references.has(bundled)) return saved.references.get(bundled);
  if (saved.syncedAt <= Date.parse(bundled.source.retrievedAtUtc)) return null;
  const reference = getLiveReference(bundled.provider, bundled.model, saved);
  if (reference && reference.product === bundled.product && reference.sourceModel === bundled.sourceModel) {
    const capabilities = { ...reference.capabilities };
    for (const field of ["contextWindow", "maxInput", "maxOutput"]) {
      if (Object.hasOwn(bundled.capabilities, field) && !Object.hasOwn(capabilities, field)) capabilities[field] = null;
    }
    reference.capabilities = capabilities;
    saved.references.set(bundled, reference);
    return reference;
  }
  saved.references.set(bundled, null);
  return null;
}

// Force a re-read on the next lookup (called right after a sync writes the file).
export function invalidateCatalog() {
  lastCheckedAt = null;
  cachedMtime = -1;
}

// Hand the reader to capabilities.js. That module is bundled into the browser
// too, so it cannot import this file directly — the server pushes it in.
export async function installCatalogSource() {
  const { setCatalogSource } = await import("./capabilities.js");
  setCatalogSource({ getModalities: getCatalogModalities, getLimits: getCatalogLimits, getNewerReference, getLiveReference });
}
