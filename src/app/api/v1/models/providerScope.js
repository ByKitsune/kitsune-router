import { AI_PROVIDERS } from "@/shared/constants/providers";
import { isConnectionPaused } from "@/shared/utils/quotaCaps.js";
import { connectionModelSelection, enabledModelId, hasAccountModelAllowlist } from "@/shared/utils/enabledModels.js";
import { catalogAllowed, catalogProvider } from "open-sse/services/catalogAccess.js";
import { canonicalizeProviderId } from "open-sse/providers/identity.js";
import { EFFORT_LEVELS } from "open-sse/translator/concerns/thinking.js";

const credentialFree = new Set(Object.keys(AI_PROVIDERS).filter(id => AI_PROVIDERS[id].noAuth));

// Repository order decides the public prefix and which unrestricted account
// may supply a live catalog. A cooldown is not a permanent loss of the model.
export function activeProviderConnections(connections, now = Date.now()) {
  const providers = new Map();
  const configuredFree = new Set();
  for (const connection of connections) {
    const id = catalogProvider(connection.provider);
    if (credentialFree.has(id)) configuredFree.add(id);
    if (!catalogAllowed(connection, id) || isConnectionPaused(connection, now)) continue;
    let group = providers.get(id);
    if (!group) {
      group = { primary: connection, unrestricted: null, selections: null };
      providers.set(id, group);
    }
    if (connectionModelSelection(connection)) (group.selections ??= []).push(connection);
    else (group.unrestricted ??= []).push(connection);
  }
  // Virtual routes are defaults for absent configuration, not a way to
  // resurrect a provider whose only configured rows are inactive or held.
  for (const id of credentialFree) {
    if (!configuredFree.has(id)) providers.set(id, null);
  }
  return providers;
}

export function stripRoutingPrefix(value, { outputAlias, providerId }) {
  if (value.startsWith(`${outputAlias}/`)) return value.slice(outputAlias.length + 1);
  const slash = value.indexOf("/");
  if (slash > 0 && canonicalizeProviderId(value.slice(0, slash)) === providerId) return value.slice(slash + 1);
  return null;
}

export function addEnabledModels(ids, selections, isRegistered, provider) {
  // Preserve a single operator's chosen order. A union has no intrinsic
  // priority, so changing the order of sibling accounts must not move slots.
  const union = selections.length === 1 ? ids : new Set();
  const defaultPrefix = hasAccountModelAllowlist(provider.providerId) ? null : provider.outputAlias;
  for (const connection of selections) {
    const { enabledModels, prefix } = connection.providerSpecificData;
    for (const value of enabledModels) {
      const id = enabledModelId(value, provider.providerId, prefix || defaultPrefix, isRegistered);
      if (id) union.add(id);
    }
  }
  if (union !== ids) for (const id of [...union].sort()) ids.add(id);
}

// Resolve only a channel prefix; never strip a segment from a native model ID.
export function findAdvertisedModel(rows, id) {
  if (!rows) return;
  const exact = rows.find(row => row.id === id);
  const slash = id.indexOf("/");
  if (exact || slash < 1) return exact;
  const provider = canonicalizeProviderId(id.slice(0, slash));
  const suffix = id.slice(slash);
  return rows.find(row => row.owned_by !== "combo" && canonicalizeProviderId(row.owned_by) === provider
    && row.id === row.owned_by + suffix);
}

const efforts = new Set([...EFFORT_LEVELS, "none", "auto", "thinking", "ultra"]);

export function validThinkingLevels(levels) {
  return Array.isArray(levels) && levels.length <= efforts.size && levels.every(level => efforts.has(level));
}

export function advertisedThinking(capabilities) {
  const levels = capabilities?.thinkingEfforts;
  if (capabilities?.reasoning !== true || !validThinkingLevels(levels) || !levels.length) return;
  const fixed = capabilities.fixedThinkingEffort;
  const selectable = fixed || (capabilities.thinkingCanDisable === false && levels.includes("none"))
    ? levels.filter(level => (!fixed || level === fixed) && (level !== "none" || capabilities.thinkingCanDisable !== false))
    : levels;
  if (selectable.length) return { levels: selectable };
}
