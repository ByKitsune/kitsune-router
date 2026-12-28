import { getThinkingLevels } from "open-sse/providers/thinkingLevels.js";

import { isPiLimit, piThinkingMap, PI_MAX_MODELS } from "@/lib/cliTools/piConfig.js";

// Use only the picker's effective provider/model pair. A bare combo name
// cannot borrow its first member's availability, limits or thinking levels.
export function piModel(row) {
  const model = { id: row.value };
  const { caps, providerId } = row;
  if (!caps || !providerId) return model;
  if (isPiLimit(caps.contextWindow)) model.contextWindow = caps.contextWindow;
  if (isPiLimit(caps.maxOutput)) model.maxTokens = caps.maxOutput;
  if (typeof caps.vision === "boolean") model.input = caps.vision ? ["text", "image"] : ["text"];
  if (typeof caps.reasoning === "boolean") model.reasoning = caps.reasoning;
  if (caps.reasoning) {
    const levels = caps.thinkingEfforts || getThinkingLevels(providerId, row.id);
    const mapping = piThinkingMap(levels, caps.thinkingCanDisable);
    if (mapping) model.thinkingLevelMap = mapping;
  }
  return model;
}

export function addPiModels(current, selection, saved) {
  const ids = new Set(current.map(row => row.id));
  let next;
  for (const row of selection) {
    if (!row.value || ids.has(row.value)) continue;
    if (ids.size >= PI_MAX_MODELS) return null;
    ids.add(row.value);
    next ??= current.slice();
    next.push(saved.get(row.value) || piModel(row));
  }
  return next || current;
}

// Use the API's merge semantics. An unchanged row is an ID, not a
// reserialization of provider metadata that the editor doesn't own.
export function piSettingsPatch(models, saved) {
  const keep = new Set();
  const entries = models.map(row => {
    const before = saved.get(row.id);
    if (!before) return row;
    keep.add(row.id);
    if (before === row) return row.id;
    const patch = { id: row.id };
    for (const field of ["input", "contextWindow", "maxTokens", "reasoning", "thinkingLevelMap"]) {
      if (row[field] !== undefined && row[field] !== before[field]) patch[field] = row[field];
    }
    return patch;
  });
  const removeModels = [...saved.keys()].filter(id => !keep.has(id));
  return { models: entries, ...(removeModels.length && { removeModels }) };
}

export function manualPiConfig(baseUrl, models) {
  return JSON.stringify({ providers: { kitsunerouter: {
    baseUrl, api: "openai-completions", apiKey: "$KITSUNE_ROUTER_API_KEY", authHeader: true, models,
  } } }, null, 2);
}
