function memberId(value) {
  return typeof value === "string" ? value.trim() : String(value?.model || value?.id || "").trim();
}

function declaredLimit(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

function memberLimits(value, context, visiting) {
  const id = memberId(value);
  if (!id) return null;
  if (id.includes("/")) return context.resolveModel(id);
  const nested = context.combosByName.get(id);
  if (nested) return getComboTokenLimits(nested, context, visiting);
  const alias = context.modelAliases[id];
  if (typeof alias !== "string") return null;
  const key = `alias:${id}`;
  if (visiting.has(key)) return {};
  visiting.add(key);
  try {
    return memberLimits(alias, context, visiting);
  } finally {
    visiting.delete(key);
  }
}

// Resolve only selectable members. Unknown/cyclic limits cannot become a floor.
export function getComboTokenLimits(combo, context, visiting = new Set()) {
  const key = `combo:${combo.name}`;
  if (visiting.has(key)) return {};
  visiting.add(key);
  const minimum = { contextWindow: Infinity, maxInput: Infinity, maxOutput: Infinity };
  try {
    for (const member of combo.models || []) {
      const limits = memberLimits(member, context, visiting);
      if (!limits) continue;
      for (const field of Object.keys(minimum)) {
        if (minimum[field] === undefined) continue;
        const value = limits[field];
        minimum[field] = Number.isFinite(value) && value > 0 ? Math.min(minimum[field], value) : undefined;
      }
    }
  } finally {
    visiting.delete(key);
  }
  return {
    contextWindow: declaredLimit(combo.contextWindow || combo.context_length)
      ?? declaredLimit(minimum.contextWindow),
    maxInput: declaredLimit(combo.maxInput || combo.max_input_tokens)
      ?? declaredLimit(minimum.maxInput),
    maxOutput: declaredLimit(combo.maxOutput || combo.max_completion_tokens)
      ?? declaredLimit(minimum.maxOutput),
  };
}
