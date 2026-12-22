// Native Messages requirements. Validate caller intent before a translator,
// prefill policy or legacy strip rule can replace it with another request.
// https://platform.claude.com/docs/en/models/opus-5-6/migration-guide#request-requirements
// https://platform.claude.com/docs/en/models/sonnet-5-6/migration-guide#request-requirements
const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
const FALLBACKS = {
  opus: ["claude-opus-5-5", "claude-opus-5", "claude-opus-4-8"],
  sonnet: ["claude-sonnet-5-5", "claude-sonnet-5"],
};
const ADVISOR = /^claude-(?:(?:mythos|fable)-5(?:-[12])?|opus-5(?:-[56])?)$/;

export function claude56Family(provider, model) {
  if (provider && !["claude", "anthropic", "cc"].includes(provider)) return null;
  if (typeof model !== "string") return null;
  return model.trim().match(/^(?:(?:cc|claude|anthropic)\/)?claude-(opus|sonnet)-5[.-]6(?:\[1m\])?(?:\([^()]+\))?$/i)?.[1].toLowerCase() || null;
}

function reject(param, message) {
  throw Object.assign(new Error(`Claude 5.6: ${message}`), { code: "unsupported_parameter", param });
}

function validateTools(body, family) {
  const choice = body.tool_choice;
  // The existing translator handles allowed_tools as a narrowed list.
  const kind = choice?.type === "allowed_tools" ? choice.mode ?? choice.allowed_tools?.mode : choice?.type ?? choice;
  if (kind != null && kind !== "none" && kind !== "auto") {
    reject("tool_choice", "use auto or none. Forced tool use is unavailable.");
  }
  if (body.function_call != null && !["auto", "none"].includes(body.function_call)) {
    reject("function_call", "use auto or none. Forced tool use is unavailable.");
  }
  if (Array.isArray(body.tools)) {
    for (const [index, tool] of body.tools.entries()) {
      const type = tool?.type;
      if (typeof type === "string" && type.startsWith("computer_") && type !== "computer_toolset_20260801") {
        reject(`tools.${index}.type`, "use computer_toolset_20260801.");
      }
      if (typeof type === "string" && type.startsWith("text_editor_")) {
        if (type !== "text_editor_20250728") reject(`tools.${index}.type`, "use text_editor_20250728.");
        if (tool.name !== "str_replace_based_edit_tool") reject(`tools.${index}.name`, "use str_replace_based_edit_tool.");
      }
      if (type === "advisor_20260301" && !ADVISOR.test(tool.model) &&
          !(family === "sonnet" && tool.model === "claude-sonnet-5-6")) {
        reject(`tools.${index}.model`, "select a supported advisor model.");
      }
    }
  }
  if (Array.isArray(body.fallbacks)) {
    for (const [index, entry] of body.fallbacks.entries()) {
      if (!FALLBACKS[family].includes(entry?.model)) {
        reject(`fallbacks.${index}.model`, `permitted fallback models are ${FALLBACKS[family].join(", ")}.`);
      }
    }
  }
}

export function validateClaude56Request(provider, model, body) {
  const family = claude56Family(provider, model);
  if (!family || !body) return;
  const suffix = model.match(/\(([^()]+)\)\s*$/)?.[1].trim().toLowerCase();
  if (suffix && !EFFORTS.has(suffix) && !["auto", "on", "thinking"].includes(suffix)) {
    reject("model", "select a supported effort suffix or omit it.");
  }
  for (const [prefix, fields] of [["", body], ["request.", body.request],
    ["generationConfig.", body.generationConfig], ["request.generationConfig.", body.request?.generationConfig]]) {
    if (!fields) continue;
    for (const key of ["temperature", "top_p", "top_k", "topP", "topK"]) {
      if (fields[key] !== undefined) reject(prefix + key, `omit ${prefix}${key}. Sampling controls are unavailable.`);
    }
    if (fields.thinkingConfig?.thinkingBudget != null) reject(prefix + "thinkingConfig.thinkingBudget", "use effort instead of a thinking budget.");
    const level = fields.thinkingConfig?.thinkingLevel;
    if (level != null && !EFFORTS.has(String(level).toLowerCase())) reject(prefix + "thinkingConfig.thinkingLevel", "use a supported reasoning effort.");
  }
  if (body.thinking !== undefined && body.thinking?.type !== "adaptive") {
    reject(body.thinking?.type != null ? "thinking.type" : "thinking", "omit thinking or use adaptive. Set effort to low to minimize thinking.");
  }
  for (const [param, value] of [["thinking.budget_tokens", body.thinking?.budget_tokens],
    ["budget_tokens", body.budget_tokens], ["thinking_budget", body.thinking_budget], ["reasoning.max_tokens", body.reasoning?.max_tokens]]) {
    if (value != null) reject(param, "use effort instead of a thinking budget.");
  }
  for (const [param, value] of [["enable_thinking", body.enable_thinking], ["reasoning", body.reasoning], ["reasoning.enabled", body.reasoning?.enabled]]) {
    if (value === false) reject(param, "thinking is always on. Set effort to low to minimize it.");
  }
  for (const [param, value] of [["output_config.effort", body.output_config?.effort], ["reasoning_effort", body.reasoning_effort],
    ["reasoning.effort", body.reasoning?.effort], ["reasoning", typeof body.reasoning === "string" ? body.reasoning : null]]) {
    if (value != null && !EFFORTS.has(value)) reject(param, "choose low, medium, high, xhigh or max.");
  }
  for (const key of ["max_tokens", "max_output_tokens", "max_completion_tokens"]) {
    if (body[key] > 128000) reject(key, "the maximum output is 128000 tokens.");
  }
  for (const [key, list, role] of [["messages", body.messages, "assistant"], ["input", body.input, "assistant"],
    ["contents", body.contents, "model"], ["request.contents", body.request?.contents, "model"]]) {
    if (Array.isArray(list) && list.at(-1)?.role === role) {
      reject(`${key}.${list.length - 1}.role`, "do not end the request with an assistant prefill.");
    }
  }
  validateTools(body, family);
}
