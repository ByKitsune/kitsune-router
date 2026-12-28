import { memberId } from "../v1/models/comboLimits.js";

export const COMBO_REVISION_HEADER = "x-kitsune-router-combo-updated-at";
export const COMBO_PRESET_HEADER = "x-kitsune-router-combo-preset";

export function validComboName(name) {
  return typeof name === "string" && /^[a-zA-Z0-9_.-]+$/.test(name)
    && name !== "." && name !== ".." && name !== "prototype" && !Object.hasOwn(Object.prototype, name);
}

// Normalize combo model entries to stable "provider/model" strings.
// Legacy clients (the old TUI) stored model objects ({provider, model} or
// {fullModel}); storing those crashes the Combos dashboard (React renders
// `model.split` on a string). Malformed entries are rejected so bad data
// never reaches persistence. 9router #4584 (further fixes #3988 alongside
// #4580 for new API writes).
export function normalizeComboModelIds(models) {
  if (!Array.isArray(models)) return null;
  const ids = [];
  for (const model of models) {
    if (typeof model !== "string" && (!model || typeof model !== "object" || Array.isArray(model))) return null;
    // Legacy catalog rows can use `id` in place of `model`. An object with a
    // missing provider cannot turn an unqualified catalog ID into a combo.
    if (typeof model === "object" && typeof model.fullModel !== "string") {
      const qualified = model.provider == null && typeof model.id === "string" && model.id.includes("/") && model.model == null;
      if (!qualified && (typeof model.provider !== "string" || !model.provider.trim() || model.provider.includes("/"))) return null;
    }
    const id = memberId(model);
    const slash = id.indexOf("/");
    if (!id || /\p{Cc}/u.test(id) || slash === 0 ||
        (slash > 0 && (!id.slice(slash + 1).trim() || id[slash + 1] === "/"))) return null;
    ids.push(id);
  }
  return ids;
}
