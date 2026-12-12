import { getModelKind, isAdvertisedModel, PROVIDER_MODELS } from "@/shared/constants/models";
import { getReviewedModelMetadata } from "open-sse/providers/metadata/reviewed.js";
import { getModelLifecycleRevision } from "open-sse/providers/modelLifecycle.js";

const GENERATION_METHODS = Object.freeze(["generateContent", "streamGenerateContent"]);
const catalog = new Map();
let catalogRevision = null;

function addModel(name, provider, row) {
  if (catalog.has(name)) return;
  const displayName = row.name || row.id;
  const reviewed = getReviewedModelMetadata(provider, row.id)?.capabilities || {};
  const maxInput = Object.hasOwn(reviewed, "maxInput") ? reviewed.maxInput : row.maxInput ?? row.maxInputTokens;
  const maxOutput = Object.hasOwn(reviewed, "maxOutput") ? reviewed.maxOutput : row.maxOutput ?? row.maxOutputTokens;
  catalog.set(name, Object.freeze({
    name,
    displayName,
    description: typeof row.description === "string" && row.description ? row.description : `${provider === "gemini" ? "Gemini" : provider} model: ${displayName}`,
    supportedGenerationMethods: GENERATION_METHODS,
    ...(Number.isSafeInteger(maxInput) && maxInput > 0 ? { inputTokenLimit: maxInput } : {}),
    ...(Number.isSafeInteger(maxOutput) && maxOutput > 0 ? { outputTokenLimit: maxOutput } : {}),
  }));
}

function loadCatalog() {
  const now = Date.now();
  const revision = getModelLifecycleRevision(now);
  if (catalogRevision === revision) return catalog;
  catalog.clear();
  for (const [provider, models] of Object.entries(PROVIDER_MODELS)) {
    for (const row of models) {
      const kind = getModelKind(row, "llm");
      // Public generateContent cannot run embedding, transcription or media
      // adapter selectors. Google-native image and speech use this protocol.
      if (kind !== "llm" && !(provider === "gemini" && (kind === "image" || kind === "tts"))) continue;
      if (!isAdvertisedModel(provider, row, now, kind)) continue;
      addModel(`models/${provider}/${row.id}`, provider, row);
      if (provider === "gemini") addModel(`models/${row.id}`, provider, row);
    }
  }
  catalogRevision = revision;
  return catalog;
}

export function listGeminiModels() {
  return Array.from(loadCatalog().values());
}

export function getGeminiModel(id) {
  return loadCatalog().get(`models/${id}`);
}
