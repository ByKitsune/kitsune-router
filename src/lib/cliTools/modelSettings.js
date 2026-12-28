import { getModelsByProviderId } from "open-sse/config/providerModels.js";
import { canonicalizeProviderId, PROVIDER_IDENTITIES } from "open-sse/providers/identity.js";
import { getCapabilitiesForModel, withDeclaredCapabilities } from "open-sse/providers/capabilities.js";
import { getCapabilityVerification } from "open-sse/providers/metadata/modelsDevCapabilityResolution.js";
import { getReviewedModelMetadata } from "open-sse/providers/metadata/reviewed.js";
import { inferModelKind } from "open-sse/providers/models/schema.js";
import { getThinkingLevels } from "open-sse/providers/thinkingLevels.js";
import { piThinkingMap } from "./piConfig.js";

// A profile edit must not probe accounts or infer a custom endpoint's model
// from the last segment of its name. Only seed exact local catalog matches.
export function profileModelDefaults(id, { pi = false } = {}) {
  const slash = id.indexOf("/");
  if (slash < 1 || !Object.hasOwn(PROVIDER_IDENTITIES, id.slice(0, slash))) return {};
  const provider = canonicalizeProviderId(id.slice(0, slash));
  const model = id.slice(slash + 1);
  const row = getModelsByProviderId(provider).find(entry => entry.id === model);
  if (!row || !["llm", "imageToText"].includes(row.kind || row.type || inferModelKind(row) || "llm")) return {};
  const declared = { ...row.capabilities, ...row.caps };
  const caps = withDeclaredCapabilities(getCapabilitiesForModel(provider, model), declared, provider, model);
  const reviewed = getReviewedModelMetadata(provider, model);
  const provenance = getCapabilityVerification(provider, model, caps, reviewed, declared);
  const verified = key => !reviewed?.limits?.unverifiedCapabilityFields?.includes(key)
    && !["unknown", "inferred"].includes(provenance[key].kind);
  const defaults = {};
  if (verified("vision")) defaults.input = caps.vision ? ["text", "image"] : ["text"];
  if (verified("reasoning")) defaults.reasoning = caps.reasoning;
  if (pi && caps.reasoning && (defaults.reasoning || caps.thinkingEfforts)) {
    const map = piThinkingMap(caps.thinkingEfforts ?? getThinkingLevels(provider, model), caps.thinkingCanDisable);
    if (map) {
      defaults.reasoning = true;
      defaults.thinkingLevelMap = map;
    }
  }
  if (Number.isSafeInteger(caps.contextWindow) && caps.contextWindow > 0) defaults.contextWindow = caps.contextWindow;
  if (Number.isSafeInteger(caps.maxOutput) && caps.maxOutput > 0) defaults.maxTokens = caps.maxOutput;
  return defaults;
}
