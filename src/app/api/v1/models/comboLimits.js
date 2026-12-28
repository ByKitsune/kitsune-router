// Match the depth bound on nested chat dispatch. Memoize by remaining depth
// so a longer path through a shared sub-combo cannot poison a shorter one.
const MAX_DEPTH = 24;
const FIELDS = ["contextWindow", "maxInput", "maxOutput"];
// Public flags describe the common fallback contract. A picker can separately
// show which inputs are available on *some* seats, not necessarily the same one.
const FEATURES = ["tools", "reasoning", "search", "vision", "pdf", "audioInput", "videoInput", "imageOutput", "audioOutput", "structuredOutput", "temperature"];

export function memberId(value) {
  if (typeof value === "string") return value.trim();
  if (typeof value?.fullModel === "string") return value.fullModel.trim();
  const model = value?.model || value?.id;
  if (typeof model !== "string" || !model.trim()) return "";
  const provider = typeof value.provider === "string" && value.provider.trim();
  return provider ? `${provider}/${model.trim()}` : model.trim();
}

// Route and combo names take precedence over saved aliases, as in dispatch.
// A cyclic alias is unknown, not evidence of a retired or disconnected seat.
function resolveMember(value, { combosByName, modelAliases }) {
  let id = memberId(value);
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    if (id.includes("/")) return id;
    const nested = combosByName.get(id);
    if (nested) return nested;
    if (!id) return null;
    // A bare passthrough may still dispatch, but the name alone cannot tell
    // us which facts apply. It is not an explicitly excluded seat.
    if (!Object.hasOwn(modelAliases, id)) return undefined;
    id = memberId(modelAliases[id]);
  }
  return undefined;
}

// A single-combo lookup must not probe unrelated accounts. Visit each
// reachable combo once even if it appears in multiple fallback branches.
export function visitComboRoutes(combo, context, visit) {
  const pending = new Map([[combo, 0]]);
  for (const [current, depth] of pending) {
    for (const member of current.models || []) {
      const target = resolveMember(member, context);
      if (typeof target === "string") visit(target);
      else if (target && (target.kind || "llm") === (combo.kind || "llm")
        && depth + 1 < MAX_DEPTH && !pending.has(target)) pending.set(target, depth + 1);
    }
  }
}

// A saved combo remains available to management. Remove its discovery entry
// only when every member resolves to an explicitly retired route.
export function isComboFullyRetired(combo, context, levels = [], depth = 0) {
  if (!combo.models?.length || depth >= MAX_DEPTH) return false;
  const memo = levels[depth] ??= new Map();
  if (memo.has(combo)) return memo.get(combo);
  const retired = combo.models.every(member => {
    const target = resolveMember(member, context);
    if (typeof target === "string") return context.isRetired(target, combo.kind || "llm");
    return target && isComboFullyRetired(target, context, levels, depth + 1);
  });
  memo.set(combo, retired);
  return retired;
}

function declaredLimit(value) {
  const number = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : value;
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

// Effort enums and numeric budgets are different controls. Offer only the
// portion supported by every eligible route, never the first seat's ladder.
function intersectThinking(shared, caps, first) {
  const levels = caps?.thinkingEfforts;
  if (Array.isArray(levels) && (first || shared.thinkingEfforts)) {
    const available = first ? levels : shared.thinkingEfforts;
    shared.thinkingEfforts = first && !caps.fixedThinkingEffort && caps.thinkingCanDisable !== false
      ? levels : available.filter(level =>
        (first || levels.includes(level)) && (caps.thinkingCanDisable !== false || level !== "none")
        && (!caps.fixedThinkingEffort || level === caps.fixedThinkingEffort));
  } else delete shared.thinkingEfforts;

  for (const key of ["thinkingCanDisable", "thinkingEffortSupported"]) {
    if (typeof caps?.[key] !== "boolean") delete shared[key];
    else if (first || shared[key] !== undefined) shared[key] = shared[key] !== false && caps[key];
  }
  const range = caps?.thinkingRange;
  if (Number.isSafeInteger(range?.min) && range.min >= 0 && Number.isSafeInteger(range.max)
    && range.max >= range.min && (first || shared.thinkingRange)) {
    const min = first ? range.min : Math.max(range.min, shared.thinkingRange.min);
    const max = first ? range.max : Math.min(range.max, shared.thinkingRange.max);
    if (min <= max) shared.thinkingRange = { min, max };
    else delete shared.thinkingRange;
  } else delete shared.thinkingRange;
}

function summarize(combo, context, levels, depth) {
  if (depth >= MAX_DEPTH) return null;
  const memo = levels[depth] ??= new Map();
  if (memo.has(combo)) return memo.get(combo);
  const minimum = { contextWindow: Infinity, maxInput: Infinity, maxOutput: Infinity };
  const missing = new Set();
  let active = false;
  for (const member of combo.models || []) {
    const target = resolveMember(member, context);
    if (target === null || (target?.kind && target.kind !== "llm")) continue;
    let limits;
    if (typeof target === "string") {
      limits = context.resolveModel(target);
      if (!limits) continue;
    } else {
      const child = target && summarize(target, context, levels, depth + 1);
      if (child && !child.active) continue;
      if (child) {
        limits = child.minimum;
        for (const field of child.missing) missing.add(field);
      }
    }
    if (limits?.reasoning === true || (active && minimum.reasoning === true)) intersectThinking(minimum, limits, !active);
    active = true;
    if (Number.isSafeInteger(limits?.gatewayMaxOutput) && limits.gatewayMaxOutput > 0) {
      minimum.maxOutput = Math.min(minimum.maxOutput, limits.gatewayMaxOutput);
    }
    for (const field of FIELDS) {
      const value = limits?.[field];
      if (Number.isSafeInteger(value) && value > 0) minimum[field] = Math.min(minimum[field], value);
      else missing.add(field);
    }
    for (const feature of FEATURES) {
      const value = limits?.[feature];
      if (typeof value !== "boolean") missing.add(feature);
      else minimum[feature] = minimum[feature] !== false && value;
    }
  }
  // An explicit cap can supply an unknown field or lower a known one, but
  // cannot override a smaller transport limit, even inside a partial subtree.
  for (const field of FIELDS) {
    const alternate = field === "contextWindow" ? combo.context_length
      : field === "maxInput" ? combo.max_input_tokens : combo.max_completion_tokens;
    const cap = declaredLimit(combo[field]) ?? declaredLimit(alternate);
    if (cap !== undefined) {
      minimum[field] = Math.min(minimum[field], cap);
      missing.delete(field);
    }
  }
  const summary = { active, minimum, missing };
  memo.set(combo, summary);
  return summary;
}

export function getComboTokenLimits(combo, context, levels = []) {
  const { minimum, missing } = summarize(combo, context, levels, 0);
  const limits = {};
  for (const field of FIELDS) {
    if (!missing.has(field) && Number.isFinite(minimum[field])) limits[field] = minimum[field];
  }
  for (const feature of FEATURES) {
    if (!missing.has(feature) && minimum[feature] !== undefined) limits[feature] = minimum[feature];
  }
  if (limits.reasoning) {
    if (minimum.thinkingEfforts?.length) limits.thinkingEfforts = minimum.thinkingEfforts;
    if (minimum.thinkingRange) limits.thinkingRange = minimum.thinkingRange;
    if (minimum.thinkingCanDisable !== undefined) limits.thinkingCanDisable = minimum.thinkingCanDisable;
    if (minimum.thinkingEffortSupported === false || (minimum.thinkingEffortSupported && limits.thinkingEfforts)) {
      limits.thinkingEffortSupported = minimum.thinkingEffortSupported;
    }
  }
  return limits;
}
