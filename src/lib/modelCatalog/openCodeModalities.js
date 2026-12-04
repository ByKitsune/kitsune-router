import { getModelsByProviderId } from "open-sse/config/providerModels.js";
import { getCapabilitiesForModel, withDeclaredCapabilities } from "open-sse/providers/capabilities.js";
import { canonicalizeProviderId, PROVIDER_IDENTITIES } from "open-sse/providers/identity.js";
import { getCapabilityVerification } from "open-sse/providers/metadata/modelsDevCapabilityResolution.js";
import { getReviewedModelMetadata } from "open-sse/providers/metadata/reviewed.js";
import { inferModelKind } from "open-sse/providers/models/schema.js";

const inputFields = { vision: "image", pdf: "pdf", audioInput: "audio", videoInput: "video" };
const outputFields = { imageOutput: "image", audioOutput: "audio" };

export function getOpenCodeModalities(id) {
  const slash = id.indexOf("/");
  const prefix = id.slice(0, slash);
  if (slash < 1 || !Object.hasOwn(PROVIDER_IDENTITIES, prefix)) return null;
  const provider = canonicalizeProviderId(prefix);
  const model = id.slice(slash + 1);
  const row = getModelsByProviderId(provider).find((entry) => entry.id === model);
  if (!row) return null;
  const kind = row.kind || row.type || inferModelKind(row) || "llm";
  if (kind !== "llm" && kind !== "imageToText") return null;

  const declared = { ...row.capabilities, ...row.caps };
  const capabilities = withDeclaredCapabilities(getCapabilitiesForModel(provider, model), declared, provider, model);
  const reviewed = getReviewedModelMetadata(provider, model);
  const verified = getCapabilityVerification(provider, model, capabilities, reviewed, declared);
  const modalities = {};
  for (const [direction, fields] of [["input", inputFields], ["output", outputFields]]) {
    const known = Object.keys(fields).filter((key) =>
      !reviewed?.limits?.unverifiedCapabilityFields?.includes(key) && !["unknown", "inferred"].includes(verified[key].kind),
    );
    if (known.length) modalities[direction] = ["text", ...known.filter((key) => capabilities[key]).map((key) => fields[key])];
  }
  return Object.keys(modalities).length ? modalities : null;
}
