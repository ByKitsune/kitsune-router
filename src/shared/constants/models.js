// Import directly from file to avoid pulling in server-side dependencies via index.js
export {
  PROVIDER_MODELS,
  getProviderModels,
  getDefaultModel,
  isValidModel as isValidModelCore,
  findModelName,
  getModelTargetFormat,
  getModelStrip,
  PROVIDER_ID_TO_ALIAS,
  getModelsByProviderId,
  getModelUpstreamId,
  getModelQuotaFamily,
  isAdvertisedModel,
  filterAdvertisedModels,
} from "open-sse/config/providerModels.js";

import { AI_PROVIDERS, isOpenAICompatibleProvider } from "./providers.js";
import { PROVIDER_MODELS as MODELS, getModelsByProviderId, isAdvertisedModel } from "open-sse/config/providerModels.js";
import { canonicalizeProviderId, PROVIDER_IDENTITIES } from "open-sse/providers/identity.js";
import { inferModelKind } from "open-sse/providers/models/schema.js";

// Providers that accept any model (passthrough)
const PASSTHROUGH_PROVIDERS = new Set(
  Object.entries(AI_PROVIDERS)
    .filter(([, p]) => p.passthroughModels)
    .map(([key]) => key)
);

// Wrap isValidModel with passthrough providers
export function isValidModel(aliasOrId, modelId) {
  if (isOpenAICompatibleProvider(aliasOrId)) return true;
  if (PASSTHROUGH_PROVIDERS.has(aliasOrId)) return true;
  const models = MODELS[aliasOrId];
  if (!models) return false;
  return models.some(m => m.id === modelId);
}

const registeredKinds = new WeakMap();

// Legacy AI_MODELS for backward compatibility
export const AI_MODELS = Object.entries(MODELS).flatMap(([alias, models]) =>
  models.filter((m) => getModelKind(m, "llm") === "llm" && isAdvertisedModel(alias, m))
    .map(m => ({ provider: alias, model: m.id, name: m.name }))
);

export function getModelKind(m, fallback = null) {
  const declared = m?.kind || m?.type;
  if (declared && declared !== "llm") return declared;
  // Older clients saved media-only generators as chat. Correct those rows,
  // but do not collapse two intentional kinds sharing a native ID (e.g. Gemini).
  if (m?.providerAlias && Object.hasOwn(PROVIDER_IDENTITIES, m.providerAlias)) {
    const catalog = getModelsByProviderId(canonicalizeProviderId(m.providerAlias));
    let kinds = registeredKinds.get(catalog);
    if (!kinds) {
      kinds = new Map();
      for (const entry of catalog) {
        const kind = entry.kind || entry.type || inferModelKind(entry) || "llm";
        if (!kinds.has(entry.id) || kind === "llm") kinds.set(entry.id, kind);
      }
      registeredKinds.set(catalog, kinds);
    }
    if (kinds.has(m.id)) return kinds.get(m.id);
  }
  return declared || inferModelKind(m) || fallback;
}

// Capacity metadata for UI badges — icon + label + color per capability.
export const CAPACITY_META = {
  vision: { icon: "visibility", label: "Vision", desc: "Supports image input", color: "text-blue-500" },
  audioInput: { icon: "graphic_eq", label: "Audio", desc: "Supports audio input", color: "text-teal-500" },
  // search: temporarily hidden (feature not wired yet)
  reasoning: { icon: "neurology", label: "Reasoning", desc: "Supports reasoning / thinking", color: "text-amber-500" },
};
