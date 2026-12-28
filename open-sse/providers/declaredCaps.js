// Request admission and model discovery share the repository's immutable
// custom-model snapshot. Its persisted revisions cover both declarations
// and node ownership, including changes committed by other SQLite workers.

import { getCustomModels } from "../../src/lib/db/repos/aliasRepo.js";
import { getProviderNodes } from "../../src/lib/db/repos/nodesRepo.js";
import { getAdapter } from "../../src/lib/db/driver.js";
import { readScopeRevision } from "../../src/lib/db/helpers/scopedCache.js";
import { getDbImportGeneration } from "../../src/lib/db/helpers/importGeneration.js";
import { isProviderNodeId } from "../../src/lib/db/helpers/nodeOwnership.js";
import { providerPrefixError } from "../../src/shared/utils/providerNodePrefix.js";
import { catalogSelector } from "../../src/shared/utils/catalogSelector.js";
import { chatDeclarationCaps, mergeDeclaration } from "../../src/shared/utils/routeDeclarations.js";
import { canonicalizeProviderId, PROVIDER_IDENTITIES } from "./identity.js";

// Index each snapshot once without retaining a closed adapter's data or
// allowing a late read to replace the index for a newer snapshot.
let indexes = new WeakMap();

function keyFor(provider, model) {
  return JSON.stringify([canonicalizeProviderId(provider), model]);
}

function indexFor(models, nodes = []) {
  const owners = new Map();
  for (const node of nodes) {
    if (!isProviderNodeId(node.id)) continue;
    owners.set(node.id, node);
    const { prefix } = node;
    if (!providerPrefixError(prefix) && prefix === prefix.trim()) {
      owners.set(prefix, owners.has(prefix) ? null : node);
    }
  }
  const groups = new Map();
  for (const record of models) {
    if (!record?.providerAlias || typeof record.id !== "string" || !record.id) continue;
    const kind = record.kind || record.type || "llm";
    if (kind !== "llm" && kind !== "imageToText") continue;
    const node = owners.get(record.providerAlias);
    if (node === null) continue; // A shared legacy prefix has no authoritative owner.
    const providerId = node?.id || canonicalizeProviderId(record.providerAlias);
    const key = keyFor(providerId, record.id);
    let group = groups.get(key);
    if (!group) groups.set(key, group = {});
    group[kind] = mergeDeclaration(group[kind], record, kind, providerId, node?.apiType);
  }
  for (const [key, group] of groups) {
    const caps = chatDeclarationCaps(group.llm, group.imageToText);
    // A literal registration with no overrides still owns its namespace.
    // Never borrow the same provider's shorter, decorated-looking sibling.
    groups.set(key, Object.keys(caps).length ? Object.freeze(caps) : null);
  }
  const index = { owners, groups };
  indexes.set(models, index);
  return index;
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
  let index;
  for (;;) {
    const before = indexes;
    const imported = getDbImportGeneration();
    let models, nodes;
    try {
      models = await getCustomModels();
      index = indexes.get(models);
      if (!index && models.some(row => row?.providerAlias && !Object.hasOwn(PROVIDER_IDENTITIES, row.providerAlias))) {
        // Only a cold snapshot with node IDs or legacy labels needs this
        // join. Oversized snapshots need not have stable object identities.
        const db = await getAdapter();
        const revision = readScopeRevision(db, ["nodes", "customModels"]);
        [models, nodes] = await Promise.all([getCustomModels(), getProviderNodes()]);
        if (revision !== readScopeRevision(db, ["nodes", "customModels"])) continue;
        index = indexes.get(models);
      }
    } catch {
      // A failed read falls back to static capabilities, never stale overrides.
      return undefined;
    }
    if (before !== indexes || imported !== getDbImportGeneration()) continue;
    index ??= indexFor(models, nodes);
    break;
  }

  const { owners, groups } = index;
  const owner = owners.get(provider)?.id || canonicalizeProviderId(provider);
  const literal = /[)\]]\s*$/.test(model)
    ? catalogSelector(model, id => groups.has(keyFor(owner, id))) : model;
  const exact = groups.get(keyFor(owner, literal));
  if (exact !== undefined) return exact ?? undefined;
  // Decorated routing inputs are a fallback only: "nvidia/nvidia/model"
  // may wrap the native "nvidia/model", whose namespace must stay intact.
  const slash = literal.indexOf("/");
  if (slash > 0 && canonicalizeProviderId(literal.slice(0, slash)) === owner) {
    return groups.get(keyFor(owner, literal.slice(slash + 1))) ?? undefined;
  }
  return undefined;
}
