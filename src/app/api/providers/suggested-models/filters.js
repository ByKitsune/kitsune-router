import { publisherModelKind, publisherRetirementDate } from "open-sse/providers/models/publisherCatalog.js";
import { isFreeOpenCodeModel, normalizeOpenCodeModel } from "open-sse/config/opencodeCatalog.js";
import { MODEL_SUGGESTION_FILTERS } from "@/shared/constants/modelSuggestions.js";

const legacyFreeIds = new Set(["big-pickle"]);
const unavailableFreeIds = new Set(["deepseek-v4-flash-free"]);

function openCodeFree(models) {
  // The basic OpenAI-format listing has no published tariffs or endpoint
  // descriptors. Keep its historical suggestions; only explicit catalog
  // rates are accepted as billing evidence by the pricing and registry layers.
  const hasDetailedRows = models.some(row => row && typeof row === "object" && ("cost" in row || "api" in row || row.type === "chat"));
  if (!hasDetailedRows) {
    return models.map(row => row?.id).filter(id => typeof id === "string" && !unavailableFreeIds.has(id)
      && (legacyFreeIds.has(id) || id.endsWith("-free"))).map(id => ({ id, name: id }));
  }
  return models.map(row => normalizeOpenCodeModel(row, "zen"))
    .filter(model => model && ["openai", "openai-responses"].includes(model.targetFormat) && !unavailableFreeIds.has(model.id) && isFreeOpenCodeModel(model))
    .map(({ id, name, capabilities }) => ({ id, name, contextLength: capabilities.contextWindow }));
}

export const FILTERS = {
  [MODEL_SUGGESTION_FILTERS.openrouter]: (models) =>
    models
      .filter(
        (m) =>
          publisherModelKind("openrouter", m) !== null && !publisherRetirementDate("openrouter", m) &&
          m.pricing?.prompt === "0" &&
          m.pricing?.completion === "0" &&
          m.context_length >= 200000
      )
      .map((m) => ({ id: m.id, name: m.name, contextLength: m.context_length }))
      .sort((a, b) => b.contextLength - a.contextLength),

  [MODEL_SUGGESTION_FILTERS.opencode]: openCodeFree,

  // models.dev returns a large catalog; keep only mimo models
  [MODEL_SUGGESTION_FILTERS.mimo]: (models) =>
    (Array.isArray(models) ? models : [])
      .filter((m) => m.id?.startsWith("mimo") || m.name?.toLowerCase().includes("mimo"))
      .map((m) => ({ id: m.id, name: m.name || m.id })),
};
