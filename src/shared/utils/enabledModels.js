import { getModelsByProviderId } from "open-sse/config/providerModels.js";
import { canonicalizeProviderId, PROVIDER_IDENTITIES } from "open-sse/providers/identity.js";
import { parseSuffix } from "open-sse/translator/concerns/thinkingUnified.js";
import { getConnectionHoldStatus } from "./connectionStatus.js";

export function routableAccount(connection) {
  return connection.isActive !== false && !getConnectionHoldStatus(connection);
}

// Only an opt-in registry route can select a different tier. An unknown
// suffix or unsupported effort is never permission to use a default tier.
export function admissionModel(provider, model, intent) {
  if (provider !== "antigravity" || !model) return model;
  const { cleanModel, override } = parseSuffix(model);
  const thinking = cleanModel === model ? intent : override;
  if (thinking?.mode !== "level" || typeof thinking.level !== "string") return model;
  const catalog = getModelsByProviderId(provider);
  if (!catalog.some(entry => entry.id === cleanModel && entry.resolveThinkingTier)) return model;
  const target = `${cleanModel}-${thinking.level}`;
  return catalog.some(entry => entry.id === target) ? target : model;
}

// Other providers use enabledModels for discovery suggestions only. Saved
// declarations and aliases remain additive on those providers.
export function hasAccountModelAllowlist(providerId) {
  return providerId === "codex" || providerId === "antigravity";
}

// Only an absent/empty selection is unrestricted. A nonempty list of
// malformed entries must not silently enable the whole account.
export function connectionModelSelection(connection) {
  const selected = connection.providerSpecificData?.enabledModels;
  return Array.isArray(selected) && selected.length ? selected : null;
}

// A saved choice may include one routing prefix. Native namespaces such as
// nvidia/nemotron-… are part of the literal model ID, not a second route.
export function enabledModelId(value, providerId, prefix, isRegistered) {
  if (typeof value !== "string") return null;
  const id = value.trim();
  const slash = id.indexOf("/");
  if (slash === -1) return id || null;
  if (!slash || slash === id.length - 1) return null;
  const token = id.slice(0, slash);
  let cut;
  if (typeof prefix === "string" && prefix && id.startsWith(`${prefix}/`) && !Object.hasOwn(PROVIDER_IDENTITIES, token)) cut = prefix.length;
  else if (canonicalizeProviderId(token) === providerId) cut = slash;
  else return id;
  const native = isRegistered ? isRegistered(id) : getModelsByProviderId(providerId).some(row => row.id === id);
  return native ? id : id.slice(cut + 1).trim() || null;
}

// Admission compares the resolved selector, not a family, wire alias or
// guessed equivalent. In particular a review or tier ID grants only itself.
export function isConnectionModelEnabled(connection, provider, modelId) {
  const selected = connectionModelSelection(connection);
  if (!selected) return true;
  if (typeof modelId !== "string" || !modelId) return false;
  const providerId = canonicalizeProviderId(provider);
  const prefix = connection.providerSpecificData.prefix;
  return selected.some(value => enabledModelId(value, providerId, prefix) === modelId);
}
