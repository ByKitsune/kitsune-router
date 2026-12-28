import { getProviderModels, isAdvertisedModel } from "open-sse/config/providerModels.js";
import { modelKind, modelQuotaFamily } from "open-sse/providers/models/schema.js";
import { getThinkingLevels } from "open-sse/providers/thinkingLevels.js";
import { getModelLockUntil } from "open-sse/services/accountFallback.js";
import { nativeProfileAllows } from "open-sse/services/nativeProfileGuard.js";
import { getDisabledByProvider } from "@/lib/db/index.js";
import { createDisabledModelMatcher, disabledModelProviderKeys } from "@/shared/utils/disabledModels.js";
import { isConnectionModelEnabled } from "@/shared/utils/enabledModels.js";

// A normal five-hour meter cannot authorize Review, Spark, Reserve, a paid
// speed selector or an image request. Live metadata can narrow this set only.
const codexRoutes = getProviderModels("codex").filter(model => modelKind(model) === "llm"
  && modelQuotaFamily(model) === "normal" && !model.upstreamModelId
  && model.id !== "gpt-reserve" && !model.id.endsWith("-spark"));

export async function readPingExclusions(provider) {
  const [key, ...other] = disabledModelProviderKeys(provider);
  return createDisabledModelMatcher(provider, await getDisabledByProvider(key, other));
}

export function pingModelAllowed(connection, id, disabled) {
  const { provider } = connection;
  const selected = connection.providerSpecificData?.enabledModels;
  return (selected == null || Array.isArray(selected)) && !disabled(id)
    && nativeProfileAllows(provider, connection.id, id, "llm")
    && isConnectionModelEnabled(connection, provider, id) && !getModelLockUntil(connection, id);
}

export function pingCandidates(connection, config, disabled) {
  const { provider } = connection;
  const models = provider === "codex" ? codexRoutes : getProviderModels(provider);
  const allowed = new Set();
  for (const model of models) {
    if ((provider === "codex" || model.id === config.pingModel) && isAdvertisedModel(provider, model)
      && pingModelAllowed(connection, model.id, disabled)) allowed.add(model.id);
  }
  return allowed;
}

// Use native priority (lower first), retaining catalog order for ties and
// unranked rows. Never infer model access from a subscription or a cached list.
export function selectCodexPingModel(catalog, candidates, config) {
  if (!catalog?.complete) return null;
  let choice = null;
  let priority = Infinity;
  for (const model of catalog.models) {
    if (!candidates.has(model.id) || model.kind !== "llm" || model.supported_in_api !== true
      || (model.slug != null && model.slug !== model.id) || model.error || model.disabled || model.deprecated
      || model.enabled === false || model.enable === false || model.active === false || model.available === false
      || model.upstreamModelId || modelQuotaFamily(model) !== "normal") continue;
    const rank = model.priority ?? Infinity;
    if ((rank !== Infinity && (!Number.isSafeInteger(rank) || rank < 0)) || (choice && rank >= priority)) continue;
    if ([model.max_output_tokens, model.maxOutputTokens, model.maxOutput, model.max_completion_tokens,
      model.capabilities?.maxOutput, model.caps?.maxOutput].some(limit => limit != null && limit < config.pingMaxTokens)) continue;
    const local = getThinkingLevels("codex", model.id);
    const live = model.supported_reasoning_levels;
    const effort = [config.pingReasoningEffort, "low"].find(value => local?.includes(value)
      && (live == null || (Array.isArray(live) && live.some(level => (level?.effort ?? level) === value))));
    if (!effort) continue;
    choice = { ...config, pingModel: model.id, pingReasoningEffort: effort };
    priority = rank;
  }
  return choice;
}
