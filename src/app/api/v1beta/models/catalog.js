import { getCustomModels, getProviderConnections } from "@/lib/db/index.js";
import { getDisabledModels } from "@/lib/disabledModelsDb";
import { getCurrentModelsResponse } from "@/lib/modelsResponseCache.js";
import { getModelKind, getModelsByProviderId, isAdvertisedModel, PROVIDER_ID_TO_ALIAS } from "@/shared/constants/models";
import { getProviderAlias } from "@/shared/constants/providers";
import { createDisabledModelMatcher, disabledModelIdsByProvider } from "@/shared/utils/disabledModels.js";
import { canonicalizeProviderId } from "open-sse/providers/identity.js";
import { getReviewedModelMetadata } from "open-sse/providers/metadata/reviewed.js";
import { activeProviderConnections, addEnabledModels } from "../../v1/models/providerScope.js";

const GENERATION_METHODS = Object.freeze(["generateContent", "streamGenerateContent"]);

function addModel(catalog, name, provider, row) {
  if (Object.hasOwn(catalog, name)) return;
  const displayName = row.name || row.id;
  const reviewed = getReviewedModelMetadata(provider, row.id)?.capabilities || {};
  const maxInput = Object.hasOwn(reviewed, "maxInput") ? reviewed.maxInput : row.maxInput ?? row.maxInputTokens;
  const maxOutput = Object.hasOwn(reviewed, "maxOutput") ? reviewed.maxOutput : row.maxOutput ?? row.maxOutputTokens;
  catalog[name] = {
    name,
    displayName,
    description: typeof row.description === "string" && row.description ? row.description : `${provider === "gemini" ? "Gemini" : provider} model: ${displayName}`,
    supportedGenerationMethods: GENERATION_METHODS,
    ...(Number.isSafeInteger(maxInput) && maxInput > 0 ? { inputTokenLimit: maxInput } : {}),
    ...(Number.isSafeInteger(maxOutput) && maxOutput > 0 ? { outputTokenLimit: maxOutput } : {}),
  };
}

// Google discovery describes registered generation selectors, not additional
// account probes. Keep its native names and independent input/output limits.
async function loadCatalog(now) {
  const active = activeProviderConnections(await getProviderConnections());
  const disabled = await getDisabledModels();
  const unlisted = new Set();
  for (const row of await getCustomModels()) {
    if (row?.caps?.unlisted === true || row?.unlisted === true) {
      unlisted.add(`${canonicalizeProviderId(row.providerAlias)}/${getModelKind(row, "llm")}/${row.id}`);
    }
  }
  const catalog = Object.create(null);
  for (const [providerId, connection] of active) {
    const models = getModelsByProviderId(providerId);
    if (!models.length) continue;
    const provider = PROVIDER_ID_TO_ALIAS[providerId] || providerId;
    const outputAlias = connection?.providerSpecificData?.prefix || getProviderAlias(providerId);
    const isDisabled = createDisabledModelMatcher(providerId, disabledModelIdsByProvider(disabled, providerId, provider, outputAlias));
    if (isDisabled("*")) continue;
    const selected = connection?.providerSpecificData?.enabledModels;
    let allowed;
    if (Array.isArray(selected) && selected.length) {
      allowed = new Set();
      const registered = new Set();
      for (const row of models) registered.add(row.id);
      addEnabledModels(allowed, selected, registered, { providerId, staticAlias: provider, outputAlias });
    }
    for (const row of models) {
      const kind = getModelKind(row, "llm");
      // Public generateContent cannot run embedding, transcription or media
      // adapter selectors. Google-native image and speech use this protocol.
      if (kind !== "llm" && !(provider === "gemini" && (kind === "image" || kind === "tts"))) continue;
      if ((allowed && !allowed.has(row.id)) || isDisabled(row.id) || !isAdvertisedModel(provider, row, now, kind)) continue;
      if (unlisted.size && (unlisted.has(`${providerId}/${kind}/${row.id}`) || unlisted.has(`${outputAlias}/${kind}/${row.id}`))) continue;
      addModel(catalog, `models/${provider}/${row.id}`, provider, row);
      if (provider === "gemini") addModel(catalog, `models/${row.id}`, provider, row);
    }
  }
  return catalog;
}

export async function geminiModelsResponse(id = null) {
  const headers = { "Access-Control-Allow-Origin": "*" };
  try {
    const catalog = await getCurrentModelsResponse("v1beta-models", loadCatalog);
    if (id === null) return Response.json({ models: Object.values(catalog) }, { headers });
    const model = catalog[`models/${id}`];
    if (model) return Response.json(model, { headers });
    return Response.json({ error: { code: 404, message: "Model not found", status: "NOT_FOUND" } }, { status: 404, headers });
  } catch {
    return Response.json({ error: { code: 503, message: "Model discovery is temporarily unavailable", status: "UNAVAILABLE" } }, { status: 503, headers });
  }
}
