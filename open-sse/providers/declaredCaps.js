// Request admission and model discovery share the repository's immutable
// custom-model snapshot. Its persisted revisions cover both declarations
// and node ownership, including changes committed by other SQLite workers.

import { getCustomModels } from "../../src/lib/db/repos/aliasRepo.js";
import { getDbImportGeneration } from "../../src/lib/db/helpers/importGeneration.js";
import { canonicalizeProviderId } from "./identity.js";
import { capabilitiesFromServiceKind } from "./capabilities.js";

// Index each snapshot once without retaining a closed adapter's data or
// allowing a late read to replace the index for a newer snapshot.
let indexes = new WeakMap();

function keyFor(provider, model) {
  return JSON.stringify([canonicalizeProviderId(provider), model]);
}

function indexFor(models) {
  const cached = indexes.get(models);
  if (cached) return cached;
  const next = new Map();
  const imageModels = new Map();
  for (const record of models) {
    if (!record?.providerAlias || typeof record.id !== "string" || !record.id) continue;
    const kind = record.kind || record.type || "llm";
    if (kind !== "llm" && kind !== "imageToText") continue;
    const key = keyFor(record.providerAlias, record.id);
    const caps = { ...capabilitiesFromServiceKind(kind), ...(record.caps && typeof record.caps === "object" ? record.caps : {}) };
    if (Object.keys(caps).length) (kind === "llm" ? next : imageModels).set(key, Object.freeze(caps));
  }
  for (const [key, caps] of imageModels) {
    next.set(key, next.has(key) ? Object.freeze({ ...caps, ...next.get(key) }) : caps);
  }
  indexes.set(models, next);
  return next;
}

export function invalidateDeclaredModelCaps() {
  indexes = new WeakMap();
}

/**
 * Declared capabilities for one model, or undefined when the operator declared none.
 *
 * @param {string} provider - canonical provider ID or accepted alias
 * @param {string} model - bare model id, or "alias/id"
 * @returns {Promise<object|undefined>} the declared caps block, if any
 */
export async function getDeclaredModelCaps(provider, model) {
  if (!provider || typeof model !== "string" || !model) return undefined;
  let models, before, imported;
  do {
    before = indexes;
    imported = getDbImportGeneration();
    try {
      models = await getCustomModels();
    } catch {
      // A failed read falls back to static capabilities, never stale overrides.
      return undefined;
    }
  } while (before !== indexes || imported !== getDbImportGeneration());

  const cache = indexFor(models);
  const exact = cache.get(keyFor(provider, model));
  if (exact) return exact;
  // Decorated routing inputs are a fallback only: "nvidia/nvidia/model"
  // may wrap the native "nvidia/model", whose namespace must stay intact.
  const slash = model.indexOf("/");
  if (slash > 0 && canonicalizeProviderId(model.slice(0, slash)) === canonicalizeProviderId(provider)) {
    return cache.get(keyFor(provider, model.slice(slash + 1)));
  }
  return undefined;
}
