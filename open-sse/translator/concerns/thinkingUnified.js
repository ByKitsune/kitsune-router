// Unified thinking normalization: extract client intent → apply provider-native format.
// Config-driven: thinking format/limits come from capabilities.js + registry transport,
// never hardcoded per-model here. See .docs/thinking/plan.md MATRIX VI-A.

import { claude56Family } from "./claude56.js";
import { getCapabilitiesForModel } from "../../providers/capabilities.js";
import { getThinkingLevels } from "../../providers/thinkingLevels.js";
import { getReviewedModelMetadata } from "../../providers/metadata/reviewed.js";
import { PROVIDERS } from "../../providers/index.js";
import { EFFORT_LEVELS, LEVEL_TO_BUDGET, budgetToLevel, effortToBudget, effortToThinkingLevel, getThinkingContext, setThinkingContext } from "./thinking.js";
import { CLAUDE_MIN_THINKING_BUDGET } from "../../config/runtimeConfig.js";
import { canonicalizeProviderId } from "../../providers/identity.js";
import { getProviderModels, PROVIDER_ID_TO_ALIAS } from "../../config/providerModels.js";
import { isGpt62Model, OPENAI_REASONING_MINIMAL_AS_LOW_MODELS, OPENAI_REASONING_NONE_OMIT_MODELS } from "../../config/models.js";

// Map a target wire-format to its native thinking format (when capability has none).
const FORMAT_TO_NATIVE = {
  openai: "openai",
  "openai-responses": "openai",
  "openai-response": "openai",
  codex: "openai",
  claude: "claude-budget",
  gemini: "gemini-budget",
  "gemini-cli": "gemini-budget",
  vertex: "gemini-budget",
  antigravity: "gemini-budget",
  kiro: "kiro",
};

// Strip a trailing thinking suffix "model(value)" → "model" (no-op when absent).
export function stripThinkingSuffix(model) {
  if (typeof model !== "string") return model;
  const m = model.match(/^(.*)\([^()]+\)\s*$/);
  return m ? m[1].trim() : model;
}

// Parse model-name suffix "model(value)" → { cleanModel, override }.
// value: level name (high) | number (8192) | auto | none. null override when absent.
export function parseSuffix(model) {
  if (typeof model !== "string") return { cleanModel: model, override: null };
  const m = model.match(/^(.*)\(([^()]+)\)\s*$/);
  if (!m) return { cleanModel: model, override: null };
  const cleanModel = m[1].trim();
  const raw = m[2].trim().toLowerCase();
  if (raw === "none" || raw === "off") return { cleanModel, override: { mode: "none" } };
  if (raw === "auto" || raw === "thinking" || raw === "on") return { cleanModel, override: { mode: "auto" } };
  if (raw === "ultra") return { cleanModel, override: { mode: "level", level: raw } };
  if (/^\d+$/.test(raw)) return { cleanModel, override: budgetIntent(raw) };
  if (Object.hasOwn(LEVEL_TO_BUDGET, raw)) return { cleanModel, override: { mode: "level", level: raw } };
  return { cleanModel, override: null };
}

function stringIntent(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const level = value.trim().toLowerCase();
  if (level === "none" || level === "off" || level === "disabled") return { mode: "none" };
  if (level === "auto" || level === "on" || level === "enabled") return { mode: "auto" };
  return { mode: "level", level };
}

function budgetIntent(value) {
  if (value == null || value === "" || typeof value === "boolean") return null;
  const budget = Number(value);
  if (!Number.isFinite(budget)) return null;
  return budget === 0 ? { mode: "none" } : budget < 0 ? { mode: "auto" } : { mode: "budget", budget };
}

function nativeThinkingConfig(body) {
  return body.thinkingConfig || body.generationConfig?.thinkingConfig || body.request?.generationConfig?.thinkingConfig;
}

// Extract unified thinking intent from a request body (post-translation, mixed shapes).
// Returns { mode, budget?, level? } or null when no thinking intent present.
export function extractThinking(body) {
  if (!body || typeof body !== "object") return null;

  const outputEffort = stringIntent(body.output_config?.effort);
  if (outputEffort) return outputEffort;

  // Explicit effort takes precedence over a provider's boolean/budget dialect.
  const effort = stringIntent(body.reasoning_effort) || stringIntent(body.reasoning?.effort);
  if (effort) return effort;
  const reasoning = body.reasoning;
  if (typeof reasoning === "boolean") return { mode: reasoning ? "auto" : "none" };
  if (reasoning && typeof reasoning === "object") {
    if (reasoning.enabled === false) return { mode: "none" };
    const budget = budgetIntent(reasoning.max_tokens);
    if (budget) return budget;
    if (reasoning.enabled === true) return { mode: "auto" };
  } else {
    const intent = stringIntent(reasoning);
    if (intent) return intent;
  }

  const thinking = body.thinking;
  if (typeof thinking === "boolean") return { mode: thinking ? "auto" : "none" };
  if (typeof thinking === "string") return stringIntent(thinking);
  if (thinking && typeof thinking === "object") {
    if (thinking.type === "disabled") return { mode: "none" };
    if (thinking.type === "adaptive" || thinking.type === "enabled") {
      const budget = Number(thinking.budget_tokens);
      return Number.isFinite(budget) && budget > 0 ? { mode: "budget", budget } : { mode: "auto" };
    }
  }

  const config = nativeThinkingConfig(body);
  if (config && typeof config === "object") {
    const level = stringIntent(config.thinkingLevel);
    if (level) return level;
    const budget = budgetIntent(config.thinkingBudget);
    if (budget) return budget;
  }

  if (body.enable_thinking === false) return { mode: "none" };
  if (body.enable_thinking === true) {
    const budget = Number(body.thinking_budget);
    return Number.isFinite(budget) && budget > 0 ? { mode: "budget", budget } : { mode: "auto" };
  }
  const budget = budgetIntent(body.budget_tokens);
  if (budget) return budget;

  return null;
}

// Capture thinking intent from a body before format translation strips it.
// Besides the effort, records whether an OpenAI-shaped client wants the thinking
// text itself: Claude returns it only with thinking.display "summarized", a field
// OpenAI has no equivalent for, so the intent cannot survive translation on its own.
export function captureThinking(body) {
  if (!body || typeof body !== "object") return null;
  // Claude effort also controls visible output with thinking disabled. Preserve
  // its off switch across formats; transports with independent controls (Kiro)
  // still use extractThinking to read the separate effort.
  const explicitlyDisabled = body?.thinking === false || body?.thinking?.type === "disabled"
    || body?.reasoning === false || body?.reasoning?.enabled === false || body?.enable_thinking === false;
  const cfg = explicitlyDisabled ? { mode: "none" } : extractThinking(body);
  const config = nativeThinkingConfig(body);
  const nativeDisplay = typeof body.thinking?.display === "string" ? body.thinking.display : undefined;
  const requestedDisplay = nativeDisplay || (body.reasoning && typeof body.reasoning === "object" ? openAIThinkingDisplay(body) : undefined);
  const includeThoughts = typeof config?.includeThoughts === "boolean" ? config.includeThoughts
    : typeof body.reasoning?.exclude === "boolean" ? !body.reasoning.exclude
      : requestedDisplay ? requestedDisplay === "summarized" : undefined;
  const display = cfg?.mode === "none" ? undefined : nativeDisplay
    || (includeThoughts === undefined ? openAIThinkingDisplay(body) : includeThoughts ? "summarized" : "omitted");
  if (!cfg && includeThoughts === undefined && !display) return null;
  const responsesReasoning = body.reasoning && typeof body.reasoning === "object" && !Array.isArray(body.reasoning)
    ? { ...body.reasoning } : undefined;
  const claudeOutputConfig = body.output_config && typeof body.output_config === "object"
    ? { ...body.output_config } : undefined;
  const context = getThinkingContext(body);
  const outputParam = context?.outputParam || ["max_completion_tokens", "max_tokens", "max_output_tokens"].find(key => body[key] != null)
    || (body.request?.generationConfig?.maxOutputTokens != null ? "request.generationConfig.maxOutputTokens"
      : body.generationConfig?.maxOutputTokens != null ? "generationConfig.maxOutputTokens" : undefined);
  return {
    ...cfg, ...(display ? { display } : {}),
    ...(includeThoughts === undefined ? {} : { includeThoughts }),
    ...(responsesReasoning ? { responsesReasoning } : {}),
    ...(claudeOutputConfig ? { claudeOutputConfig } : {}),
    ...(context?.providerDefault ? { providerDefault: true } : {}),
    explicitBudget: context?.explicitBudget ?? (cfg?.mode === "budget" && !context?.providerDefault),
    ...(outputParam ? { outputParam } : {}),
    ...(context?.requestedModel ? { requestedModel: context.requestedModel } : {}),
  };
}

function unsupportedThinking(param, message) {
  const error = new Error(`${param}: ${message}`);
  error.code = "unsupported_parameter";
  error.param = param;
  throw error;
}

function requestedThinkingBudgets(body) {
  return [["thinking.budget_tokens", body.thinking?.budget_tokens], ["thinking_budget", body.thinking_budget], ["budget_tokens", body.budget_tokens],
    ["thinkingConfig.thinkingBudget", body.thinkingConfig?.thinkingBudget], ["generationConfig.thinkingConfig.thinkingBudget", body.generationConfig?.thinkingConfig?.thinkingBudget],
    ["request.generationConfig.thinkingConfig.thinkingBudget", body.request?.generationConfig?.thinkingConfig?.thinkingBudget]];
}

function disabledThinkingParam(body) {
  if (body.thinking?.type === "disabled") return "thinking.type";
  if (body.thinking === false) return "thinking";
  if (body.reasoning === false) return "reasoning";
  if (body.reasoning?.enabled === false) return "reasoning.enabled";
  if (body.enable_thinking === false) return "enable_thinking";
  const efforts = [["reasoning_effort", body.reasoning_effort], ["reasoning.effort", body.reasoning?.effort],
    ["output_config.effort", body.output_config?.effort], ["thinking", body.thinking], ["reasoning", body.reasoning]];
  for (const [param, value] of efforts) if (stringIntent(value)?.mode === "none") return param;
  const budgets = [["reasoning.max_tokens", body.reasoning?.max_tokens], ["budget_tokens", body.budget_tokens]];
  for (const [param, value] of budgets) if (budgetIntent(value)?.mode === "none") return param;
  for (const [param, config] of [["thinkingConfig", body.thinkingConfig], ["generationConfig.thinkingConfig", body.generationConfig?.thinkingConfig],
    ["request.generationConfig.thinkingConfig", body.request?.generationConfig?.thinkingConfig]]) {
    if (stringIntent(config?.thinkingLevel)?.mode === "none") return `${param}.thinkingLevel`;
    if (budgetIntent(config?.thinkingBudget)?.mode === "none") return `${param}.thinkingBudget`;
  }
  return null;
}

// Admission runs before translation as well as at native dispatch. Never let a
// registry preset, precedence rule or ordinal clamp hide rejected client intent.
export function validateThinkingParams(provider, model, body, targetFormat = null, requestedModel = null, options = {}) {
  const nativeProvider = canonicalizeProviderId(provider);
  const alias = PROVIDER_ID_TO_ALIAS[nativeProvider] || nativeProvider;
  const localModel = value => typeof value === "string" && (value.startsWith(`${alias}/`) || value.startsWith(`${nativeProvider}/`))
    ? value.slice(value.indexOf("/") + 1) : value;
  const cleanModel = stripThinkingSuffix(localModel(model));
  if (nativeProvider === "kimi") {
    const route = getReviewedModelMetadata(nativeProvider, cleanModel)?.limits;
    if (!route?.rejectsDisabledThinking || route.catalogModelId !== cleanModel || !body || typeof body !== "object") return;
    const context = getThinkingContext(body);
    const requested = localModel(requestedModel || context?.requestedModel || model);
    const providerDefault = options.providerThinkingInjected ?? context?.providerDefault ?? false;
    const param = parseSuffix(requested).override?.mode === "none" ? "model" : !providerDefault && disabledThinkingParam(body);
    if (param) unsupportedThinking(param, "this Kimi Code model requires thinking; supply an enabled effort or omit the control.");
    return;
  }
  const publishedOpenAIEfforts = nativeProvider === "openai" && getReviewedModelMetadata("openai", cleanModel)?.limits?.apiReasoningEfforts;
  const miniMaxEfforts = (nativeProvider === "minimax" || nativeProvider === "minimax-cn") &&
    getReviewedModelMetadata(nativeProvider, cleanModel)?.capabilities?.thinkingEfforts;
  const strictOpenAI = Array.isArray(publishedOpenAIEfforts);
  const strictZen = nativeProvider === "opencode-zen" && isGpt62Model(cleanModel);
  if (nativeProvider !== "antigravity" && nativeProvider !== "codex" && !strictOpenAI && !strictZen && !miniMaxEfforts) return;
  const context = getThinkingContext(body);
  const requested = localModel(requestedModel || context?.requestedModel || model);
  const parsed = parseSuffix(requested);
  const providerDefault = options.providerThinkingInjected ?? context?.providerDefault ?? false;
  setThinkingContext(body, { requestedModel: requested, ...(providerDefault ? { providerDefault: true, explicitBudget: false } : {}) });
  if (miniMaxEfforts && !providerDefault) {
    const disabled = disabledThinkingParam(body);
    if (disabled) unsupportedThinking(disabled, "this MiniMax model requires thinking; select a published effort or omit the control.");
    if (body.reasoning_split === false) unsupportedThinking("reasoning_split", "this MiniMax model returns thinking in a separate field.");
    const numericBudget = [...requestedThinkingBudgets(body), ["reasoning.max_tokens", body.reasoning?.max_tokens]]
      .find(([, value]) => budgetIntent(value)?.mode === "budget");
    if (numericBudget || parsed.override?.mode === "budget") unsupportedThinking(numericBudget?.[0] || "model", "this MiniMax model accepts effort levels and has no numeric thinking budget.");
  }
  const models = nativeProvider === "antigravity" ? getProviderModels(alias) : null;
  const wireEntry = models?.find(value => value.id === parsed.cleanModel) || models?.find(value => value.id === cleanModel) || models?.find(value => {
    const wire = parseSuffix(value.upstreamModelId || value.id);
    return wire.cleanModel === cleanModel && (!parsed.override || parsed.override.mode !== "level" || wire.override?.level === parsed.override.level);
  });
  const caps = getCapabilitiesForModel(nativeProvider, wireEntry?.id || cleanModel);
  const efforts = [];
  for (const [prefix, value] of [["", body], ["request.", body.request]]) {
    if (!value || providerDefault) continue;
    for (const [path, effort] of [["reasoning_effort", value.reasoning_effort], ["reasoning.effort", value.reasoning?.effort], ["output_config.effort", value.output_config?.effort]]) {
      // Claude output_config is translated to the closest OpenAI effort.
      if (strictOpenAI && path === "output_config.effort") continue;
      if (effort != null) efforts.push([`${prefix}${path}`, effort]);
    }
  }
  if (parsed.override?.mode === "level") efforts.push(["model", parsed.override.level]);
  else if (parsed.override?.mode === "none") efforts.push(["model", "none"]);
  else if (typeof requested === "string" && /\([^()]+\)\s*$/.test(requested) && !parsed.override) {
    unsupportedThinking("model", "the thinking suffix is not supported; use a declared effort or remove the suffix.");
  }

  if (nativeProvider === "codex" || strictOpenAI || strictZen || miniMaxEfforts) {
    const levels = miniMaxEfforts || (strictOpenAI ? publishedOpenAIEfforts : getThinkingLevels(nativeProvider, cleanModel));
    for (const [param, raw] of efforts) {
      const effort = typeof raw === "string" ? raw.trim().toLowerCase() : null;
      if (strictOpenAI && effort === "auto") continue;
      if (strictOpenAI && effort === "minimal" && OPENAI_REASONING_MINIMAL_AS_LOW_MODELS.includes(cleanModel)) continue;
      // Retain the legacy Astra adapter's omission of unsupported none.
      if (strictOpenAI && effort === "none" && OPENAI_REASONING_NONE_OMIT_MODELS.includes(cleanModel)) continue;
      if (!effort || !levels?.includes(effort)) {
        unsupportedThinking(param, `this model accepts reasoning effort ${levels?.join(", ") || "only when declared by the destination"}; omit ${param} to use its default.`);
      }
    }
    return;
  }

  const entry = models.find(value => value.id === parsed.cleanModel) || wireEntry;
  const preset = entry && !entry.resolveThinkingTier ? parseSuffix(entry.upstreamModelId || entry.id).override : null;
  const fixed = caps.fixedThinkingEffort || (preset?.mode === "level" ? preset.level : null);
  const geminiLevels = caps.thinkingFormat === "gemini-level" && /^gemini(?:-|$)/i.test(cleanModel);
  const levels = fixed ? [fixed] : caps.thinkingEfforts?.length ? caps.thinkingEfforts
    : geminiLevels && entry ? ["low", "medium", "high"] : [];
  let selected;
  for (const [param, raw] of efforts) {
    const effort = typeof raw === "string" ? raw.trim().toLowerCase() : null;
    const canDisable = !fixed && caps.thinkingCanDisable !== false && caps.thinkingFormat === "gemini-budget";
    if (effort === "none" && canDisable) continue;
    if (!effort || !levels.includes(effort)) {
      unsupportedThinking(param, fixed
        ? `this route fixes thinking effort to ${fixed}; use that effort, omit ${param}, or select a different tier.`
        : levels.length ? `this route accepts thinking effort ${levels.join(", ")}; use a supported value or omit ${param}.`
          : `this route cannot preserve reasoning effort; omit ${param}, use a supported native thinking budget, or select a different destination.`);
    }
    if (selected && selected !== effort) unsupportedThinking(param, "conflicting effort controls cannot be preserved; supply one matching effort.");
    selected = effort;
  }
  const numeric = requestedThinkingBudgets(body);
  if (parsed.override?.mode === "budget") numeric.push(["model", parsed.override.budget]);
  if (fixed && !providerDefault && context?.explicitBudget !== false) {
    for (const [param, value] of numeric) if (value != null) unsupportedThinking(param, `this route fixes thinking effort to ${fixed}; omit the numeric budget or select a route that supports it.`);
    if (body.thinking?.type === "disabled") unsupportedThinking("thinking.type", `this route fixes thinking effort to ${fixed}; select a route that supports disabled thinking.`);
  }
  for (const [prefix, value] of [["thinkingConfig", body.thinkingConfig], ["generationConfig.thinkingConfig", body.generationConfig?.thinkingConfig], ["request.generationConfig.thinkingConfig", body.request?.generationConfig?.thinkingConfig]]) {
    if (value?.thinkingLevel == null) continue;
    const level = value.thinkingLevel;
    if (!geminiLevels || !levels.includes(level)) unsupportedThinking(`${prefix}.thinkingLevel`, "this route does not support that native thinking level; use a declared tier or a supported native thinking budget.");
    if (selected && selected !== level) unsupportedThinking(efforts[0][0], "the effort conflicts with the native thinking level; supply one matching control.");
  }
}

function openAIThinkingDisplay(body) {
  // Responses API: reasoning.summary is the explicit request for reasoning text.
  if (body.reasoning && typeof body.reasoning === "object") {
    const summary = body.reasoning.summary !== undefined ? body.reasoning.summary : body.reasoning.generate_summary;
    if (summary === null || summary === "none") return "omitted";
    return typeof summary === "string" && summary ? "summarized" : undefined;
  }
  // Chat Completions has no summary knob. A client setting reasoning_effort is
  // asking for reasoning, and reasoning_content is how it would receive it.
  if (typeof body.reasoning_effort === "string") return "summarized";
  return undefined;
}

// Resolve thinking format: provider override > capability > derive(targetFormat).
const NATIVE_ONLY_FORMATS = new Set(["gemini-level", "gemini-budget", "claude-budget", "claude-adaptive", "kiro"]);

function resolveFormat(targetFormat, provider, caps) {
  const providerFmt = provider ? PROVIDERS[provider]?.thinkingFormat : null;
  if (FORMAT_TO_NATIVE[targetFormat] === "gemini-budget") {
    return (providerFmt || caps.thinkingFormat) === "gemini-level" ? "gemini-level" : "gemini-budget";
  }
  if (providerFmt) return providerFmt;
  const isOpenAIWire = targetFormat === "openai" || targetFormat === "openai-responses";
  if (caps.thinkingFormat && !(isOpenAIWire && NATIVE_ONLY_FORMATS.has(caps.thinkingFormat))) {
    return caps.thinkingFormat;
  }
  return FORMAT_TO_NATIVE[targetFormat] || "openai";
}

// Convert unified config to a budget number (for budget-based formats).
function toBudget(cfg, range) {
  let budget;
  if (cfg.mode === "budget") budget = cfg.budget;
  else if (cfg.mode === "level") budget = effortToBudget(cfg.level);
  else if (cfg.mode === "auto") return -1;
  if (!Number.isFinite(budget)) return undefined;
  if (range) {
    if (range.min != null && budget < range.min) budget = range.min;
    if (range.max != null && budget > range.max) budget = range.max;
  }
  return budget;
}

// Convert unified config to a discrete level string.
function toLevel(cfg) {
  if (cfg.mode === "level") return cfg.level;
  if (cfg.mode === "budget") return budgetToLevel(cfg.budget) || "medium";
  if (cfg.mode === "auto") return "auto";
  return null;
}

function normalizeOpenAILevel(level, supportedLevels) {
  const ordered = ["none", ...EFFORT_LEVELS, "ultra"];
  // Binary picker choices ("thinking") are not a declaration of effort enums,
  // particularly when a reseller overrides the model's native wire format.
  if (supportedLevels?.every(value => ordered.includes(value)) && !supportedLevels.includes(level)) {
    const rank = ordered.indexOf(level);
    if (rank >= 0) {
      const allowed = ordered.filter(value => supportedLevels.includes(value));
      return allowed.find(value => ordered.indexOf(value) >= rank) || allowed.at(-1) || level;
    }
  }
  if (level !== "max" && level !== "ultra") return level;
  if (supportedLevels?.includes(level)) return level;
  if (level === "ultra" && supportedLevels?.includes("max")) return "max";
  return "xhigh";
}

function toGeminiThinkingLevel(cfg, supportedLevels) {
  const raw = cfg.mode === "auto" ? "high" : (toLevel(cfg) || "high");
  if (raw === "xhigh" && supportedLevels?.includes("xhigh")) return "xhigh";
  const level = effortToThinkingLevel(raw);
  const ordered = ["minimal", "low", "medium", "high"];
  const allowed = ordered.filter(value => !supportedLevels || supportedLevels.includes(value));
  if (allowed.includes(level)) return level;
  // Use the nearest supported level; never forward an unknown Gemini enum.
  const rank = ordered.indexOf(level);
  return allowed.find(value => ordered.indexOf(value) >= rank) || allowed.at(-1) || "high";
}

function toKimiReasoningEffort(cfg) {
  const level = toLevel(cfg);
  if (level === "auto") return "high";
  if (level === "minimal") return "low";
  if (level === "xhigh") return "max";
  if (["low", "medium", "high", "max"].includes(level)) return level;
  return null;
}

const GEMINI_LEVEL_OUTPUT_FLOOR = {
  minimal: 4096,
  low: 8192,
  medium: 16384,
  high: 65535,
};

function geminiBudgetOutputFloor(budget) {
  if (budget === -1) return 32768;
  if (!Number.isFinite(budget)) return 32768;
  if (budget <= 1024) return 8192;
  if (budget <= 8192) return 16384;
  if (budget <= 24576) return 32768;
  return 65535;
}
function geminiLevelOutputFloor(level) {
  return GEMINI_LEVEL_OUTPUT_FLOOR[level] || GEMINI_LEVEL_OUTPUT_FLOOR.high;
}

// Gemini nests thinkingConfig under generationConfig. gemini-cli / antigravity wrap
// the whole request in a { request: { generationConfig } } envelope — target the
// envelope's generationConfig when present, else the top-level one.
function getGeminiGenerationConfig(body) {
  if (body.request && typeof body.request === "object") {
    if (!body.request.generationConfig || typeof body.request.generationConfig !== "object") {
      body.request.generationConfig = {};
    }
    return body.request.generationConfig;
  }
  if (!body.generationConfig || typeof body.generationConfig !== "object") {
    body.generationConfig = {};
  }
  return body.generationConfig;
}

function setGeminiThinking(body, tc) {
  const gc = getGeminiGenerationConfig(body);
  gc.thinkingConfig = tc;
}

function ensureGeminiOutputFloor(body, floor, caps) {
  const cap = Number.isFinite(caps?.maxOutput) && caps.maxOutput > 0 ? caps.maxOutput : undefined;
  const gc = getGeminiGenerationConfig(body);
  // These are gateway defaults, not required model minima. Never spend beyond
  // an explicit caller cap (including zero/null: leave validation to the caller).
  if (gc.maxOutputTokens === undefined) {
    gc.maxOutputTokens = cap === undefined ? floor : Math.min(floor, cap);
  } else if (Number.isFinite(gc.maxOutputTokens) && cap !== undefined && gc.maxOutputTokens > cap) {
    gc.maxOutputTokens = cap;
  }
}

// Strip every known thinking field from a body (used before re-applying / when unsupported).
function stripAll(body) {
  delete body.thinking;
  delete body.reasoning_effort;
  delete body.reasoning;
  delete body.thinkingConfig;
  delete body.enable_thinking;
  delete body.thinking_budget;
  delete body.budget_tokens;
  delete body.output_config;
  if (body.generationConfig) delete body.generationConfig.thinkingConfig;
  if (body.request?.generationConfig) delete body.request.generationConfig.thinkingConfig;
}

// Native Messages extensions belong to the caller. Normalize the shared mode,
// budget and visibility fields without interpreting or dropping opaque keys.
// Read only the current native body; captured cross-format intent must not carry
// these provider-specific fields into another protocol.
function nativeClaudeThinkingExtensions(targetFormat, body, provider) {
  if (targetFormat !== "claude" || (provider && provider !== "claude" && provider !== "anthropic")) return null;
  const thinking = body.thinking;
  if (!thinking || typeof thinking !== "object" || Array.isArray(thinking)) return null;
  const { type, budget_tokens, display, ...extensions } = thinking;
  if (!Object.keys(extensions).length) return null;
  return extensions;
}

export function validateClaudeThinkingBinding(thinking) {
  if (!thinking || typeof thinking !== "object" || Array.isArray(thinking)) return;
  if (Object.hasOwn(thinking, "block_binding") && (thinking.type === "disabled" || thinking.type === "between_tools")) {
    unsupportedThinking("thinking.block_binding", "cannot preserve the requested binding policy with disabled or between_tools thinking; use a supported thinking mode or remove the binding field explicitly.");
  }
}

function restoreNativeClaudeThinkingExtensions(body, extensions) {
  if (!extensions) return;
  // Permanently adaptive models can normally omit the whole thinking object,
  // but a caller's binding/extension fields still need their native union arm.
  const thinking = { ...extensions, ...(body.thinking || { type: "adaptive" }) };
  validateClaudeThinkingBinding(thinking);
  body.thinking = thinking;
}

// Apply unified thinking config to body in the resolved provider-native format.
function applyFormat(fmt, body, cfg, caps, supportedLevels, display, provider, includeThoughts, targetFormat) {
  const none = cfg.mode === "none";
  const canDisable = caps.thinkingCanDisable !== false;
  // Model cannot disable thinking → clamp "none" to minimal effort instead.
  const eff = none && !canDisable ? { mode: "level", level: "minimal" } : cfg;

  switch (fmt) {
    case "openai": {
      if (none && canDisable) { body.reasoning_effort = "none"; break; }
      // Upstreams that reject "none" (e.g. gpt-6-astra accepts only
      // low/medium/high, #4031) must never receive it — omit the field so the
      // upstream default applies. Same precedent as the tokenrouter branch.
      // A route whose default reasons more declares the effort to send instead.
      if (none) {
        if (caps.thinkingOffEffort) body.reasoning_effort = caps.thinkingOffEffort;
        break;
      }
      if (eff.mode === "auto") break;
      const level = toLevel(eff);
      if (level) body.reasoning_effort = normalizeOpenAILevel(level, supportedLevels);
      break;
    }
    case "openrouter": {
      const reasoning = none && canDisable ? { enabled: false }
        : eff.mode === "budget" ? { max_tokens: eff.budget }
          : eff.mode === "auto" ? { enabled: true }
            : { effort: eff.level === "ultra" ? "max" : eff.level };
      if (includeThoughts !== undefined) reasoning.exclude = !includeThoughts;
      body.reasoning = reasoning;
      break;
    }
    case "claude-adaptive": {
      // A mandatory-thinking model may expose a reduced-thinking wire mode
      // without accepting disabled. Keep thinkingCanDisable semantics elsewhere.
      if (none && caps.thinkingOffType) { body.thinking = { type: caps.thinkingOffType }; break; }
      if (none && canDisable) { body.thinking = { type: "disabled" }; break; }
      // Permanently adaptive models accept effort directly, but an explicit
      // display intent still needs the adaptive object to control returned text.
      if (canDisable || display) body.thinking = { type: "adaptive", ...(display ? { display } : {}) };
      else delete body.thinking;
      const level = toLevel(eff);
      // xhigh is model-gated (Opus/Sonnet 4.6 reject it) — clamp when not advertised.
      // Claude effort has no "minimal" (always-on models clamp "none" to it), so
      // an always-on model must send "low" instead of an invalid level (#4600).
      body.output_config = { effort: level === "auto" ? "high"
        : level === "minimal" ? "low"
        : level === "ultra" ? (supportedLevels?.includes("max") ? "max" : "high")
        : level === "xhigh" && !supportedLevels?.includes("xhigh") ? "high" : level };
      break;
    }
    case "claude-budget": {
      if (none && canDisable) { body.thinking = { type: "disabled" }; break; }
      const budget = toBudget(eff, caps.thinkingRange);
      body.thinking = { type: "enabled", budget_tokens: Number.isFinite(budget) && budget > 0 ? Math.max(CLAUDE_MIN_THINKING_BUDGET, Math.floor(budget)) : 8192, ...(display ? { display } : {}) };
      break;
    }
    case "gemini-level": {
      const level = toGeminiThinkingLevel(none ? { mode: "level", level: "minimal" } : eff, supportedLevels);
      setGeminiThinking(body, { thinkingLevel: level, includeThoughts: includeThoughts ?? level !== "minimal" });
      ensureGeminiOutputFloor(body, geminiLevelOutputFloor(level), caps);
      break;
    }
    case "gemini-budget": {
      if (none && canDisable) { setGeminiThinking(body, { thinkingBudget: 0, includeThoughts: includeThoughts ?? false }); break; }
      const budget = toBudget(eff, caps.thinkingRange);
      setGeminiThinking(body, { thinkingBudget: budget ?? -1, includeThoughts: includeThoughts ?? true });
      ensureGeminiOutputFloor(body, geminiBudgetOutputFloor(budget ?? -1), caps);
      break;
    }
    case "zai": {
      // Z.ai ignores thinking.disabled → must use enable_thinking:false to turn off.
      if (none && canDisable) { body.enable_thinking = false; delete body.thinking; break; }
      body.thinking = { type: "enabled" };
      // reasoning_effort is only read by z.ai from GLM-5.2 onward — older GLM ignores it
      // (see thinkingEffortSupported in capabilities.js). Skip on unsupported models so we
      // don't send a field the API doesn't recognize.
      if (caps.thinkingEffortSupported) {
        const zaiLvl = toLevel(eff);
        // GLM-5.3 only accepts exactly low|high|max (anything else errors); GLM-5.2 accepts
        // a wider set but z.ai maps low/medium->high and xhigh->max server-side anyway, so
        // this 3-value mapping matches both.
        body.reasoning_effort = (zaiLvl === "low" || zaiLvl === "minimal") ? "low"
          : (zaiLvl === "high" || zaiLvl === "medium") ? "high"
          : "max";
      }
      break;
    }
    case "qwen": {
      if (none && canDisable) { body.enable_thinking = false; break; }
      body.enable_thinking = true;
      const budget = toBudget(eff, caps.thinkingRange);
      if (Number.isFinite(budget) && budget > 0) body.thinking_budget = budget;
      break;
    }
    case "deepseek": {
      if (none && canDisable) { body.thinking = { type: "disabled" }; break; }
      body.thinking = { type: "enabled" };
      // DeepSeek: low/medium→high, xhigh/max→max. Some backends (mimo v2.5-pro/v2.6
      // on opencode-go, probed live) 400 on "max" — clamp to high when the declared
      // levels exclude it.
      const level = toLevel(eff);
      // Native API mapping differs from MiMo and reseller deepseek-format
      // contracts. Do not change those routes based on DeepSeek's own docs.
      const want = provider === "deepseek"
        ? (["minimal", "low"].includes(level) ? "low" : ["max", "ultra"].includes(level) ? "max" : "high")
        : level === "xhigh" || level === "max" ? "max" : "high";
      body.reasoning_effort = want === "max" && supportedLevels && !supportedLevels.includes("max") ? "high" : want;
      break;
    }
    case "kimi": {
      if (none && canDisable) { body.thinking = { type: "disabled" }; break; }
      let effort = toKimiReasoningEffort(eff);
      // Auto-clamp unsupported levels (e.g. NVIDIA Kimi K3 rejects medium)
      if (effort && supportedLevels && !supportedLevels.includes(effort)) {
        const clampMap = { minimal: "low", low: "low", medium: "high", high: "high", xhigh: "max", max: "max" };
        const mapped = clampMap[effort];
        if (mapped && supportedLevels.includes(mapped)) effort = mapped;
        else {
          // Fallback: prefer high > max > low for kimi
          for (const pref of ["high", "max", "low"]) if (supportedLevels.includes(pref)) { effort = pref; break; }
          if (!supportedLevels.includes(effort)) effort = supportedLevels[0];
        }
      }
      if (effort) body.reasoning_effort = effort;
      break;
    }
    case "minimax": {
      if ((provider === "minimax" || provider === "minimax-cn") && caps.thinkingEffortSupported) {
        if (cfg.mode === "level" && caps.thinkingEfforts?.includes(cfg.level)) {
          if (targetFormat === "claude") body.output_config = { effort: cfg.level };
          else body.reasoning_effort = cfg.level;
        } else if (cfg.mode === "auto") {
          body.thinking = { type: "adaptive" };
        }
        break;
      }
      // M3 adaptive; M2.x cannot disable (handled via canDisable clamp).
      body.thinking = { type: none && canDisable ? "disabled" : "adaptive" };
      break;
    }
    case "hunyuan": {
      if (none && canDisable) { body.thinking = { type: "disabled" }; break; }
      const budget = toBudget(eff, caps.thinkingRange);
      body.thinking = budget === -1 ? { type: "enabled" } : { type: "enabled", budget_tokens: budget || 8192 };
      break;
    }
    case "step": {
      if (none && canDisable) break;
      const level = toLevel(eff);
      if (level) body.reasoning_effort = level === "xhigh" || level === "max" ? "high" : level;
      break;
    }
    case "tokenrouter": {
      // TokenRouter's reasoning_effort enum is low/medium/high/xhigh/max — it rejects
      // "none"/"auto" with a 400 and supports "max" natively (no clamp like openai).
      // "none" → omit the field so the upstream default applies; pass levels through.
      if (none || eff.mode === "auto") break;
      const level = toLevel(eff);
      if (level) body.reasoning_effort = level;
      break;
    }
    case "kiro":
      // Kiro thinking handled via system-tag injection in openai-to-kiro.js; no body field here.
      break;
    default:
      break;
  }
}

// Public entry: normalize thinking for the resolved target format.
// Mutates and returns body; unsupported reasoning controls are removed.
// `intent` is a pre-captured config (from captureThinking on the original body);
// falls back to extracting from the current body when omitted.
export function applyThinking(targetFormat, model, body, provider = null, intent = undefined, capabilities = null) {
  if (!body || typeof body !== "object") return body;

  const nativeExtensions = nativeClaudeThinkingExtensions(targetFormat, body, provider);
  if (nativeExtensions) validateClaudeThinkingBinding(body.thinking);

  const { cleanModel, override } = parseSuffix(model);
  const captured = intent || captureThinking(body);
  const cfg = override || captured;
  if (captured) setThinkingContext(body, {
    ...(captured.outputParam ? { outputParam: captured.outputParam } : {}),
    ...(captured.requestedModel ? { requestedModel: captured.requestedModel } : {}),
    ...(captured.providerDefault ? { providerDefault: true } : {}),
    explicitBudget: override ? override.mode === "budget" : captured.explicitBudget ?? captured.mode === "budget",
  });
  else if (override) setThinkingContext(body, { explicitBudget: override.mode === "budget" });
  if (!getThinkingContext(body)?.outputParam) {
    const outputParam = ["max_completion_tokens", "max_tokens", "max_output_tokens"].find(key => body[key] != null)
      || (body.request?.generationConfig?.maxOutputTokens != null ? "request.generationConfig.maxOutputTokens"
        : body.generationConfig?.maxOutputTokens != null ? "generationConfig.maxOutputTokens" : undefined);
    if (outputParam) setThinkingContext(body, { outputParam });
  }
  validateThinkingParams(provider, model, body, targetFormat, captured?.requestedModel);
  const caps = capabilities || getCapabilitiesForModel(provider, cleanModel);

  // Model cannot reason → strip any stray thinking fields.
  if (!caps.reasoning) {
    if (nativeExtensions) unsupportedThinking("thinking", "this destination cannot preserve the caller's native thinking extensions because the selected model does not support thinking.");
    const outputConfig = targetFormat === "claude" ? body.output_config || captured?.claudeOutputConfig : null;
    stripAll(body);
    if (outputConfig && typeof outputConfig === "object" && !Array.isArray(outputConfig)) {
      const nonReasoning = { ...outputConfig };
      delete nonReasoning.effort;
      if (Object.keys(nonReasoning).length) body.output_config = nonReasoning;
    }
    return body;
  }
  if (!cfg) return body;

  const fmt = resolveFormat(targetFormat, provider, caps);
  // Native API constraints are reference-only when the bridge uses another wire.
  const foreignGoogleCaps = FORMAT_TO_NATIVE[targetFormat] === "gemini-budget"
    && caps.thinkingFormat && !caps.thinkingFormat.startsWith("gemini-");
  const thinkingCaps = foreignGoogleCaps ? {
    ...caps,
    thinkingCanDisable: undefined,
    thinkingOffType: undefined,
    thinkingRange: targetFormat === "antigravity" && caps.thinkingFormat.startsWith("claude-")
      ? { min: CLAUDE_MIN_THINKING_BUDGET } : undefined,
  } : caps;
  // Native reduced-thinking requests carry an independent effort. Do not let
  // effort capture turn disabled/between_tools into unrestricted adaptive
  // thinking, or drop output_config's other fields. Explicit model suffixes
  // still take precedence over the body's thinking mode.
  if (!override && fmt === "claude-adaptive" && caps.thinkingOffType &&
      (body.thinking?.type === "disabled" || body.thinking?.type === caps.thinkingOffType)) {
    const outputConfig = body.output_config;
    stripAll(body);
    body.thinking = { type: caps.thinkingOffType };
    restoreNativeClaudeThinkingExtensions(body, nativeExtensions);
    if (outputConfig) body.output_config = outputConfig;
    return body;
  }
  // 4.6 still accepts explicit manual mode even though adaptive is preferred.
  // Preserve its numeric budget for final preparation, which knows beta headers.
  // Do not force this legacy mode onto 4.7+ or unknown reseller specifications.
  if (!override && targetFormat === "claude" && (provider === "claude" || provider === "anthropic") && body.thinking?.type === "enabled" &&
      /^claude-(?:sonnet|opus)-4[.-]6(?:-\d{8})?$/.test(cleanModel)) return body;
  const supportedLevels = getThinkingLevels(provider, cleanModel);
  // Anthropic's `display` (summarized | omitted) decides whether thinking text
  // comes back at all; keep what the client asked for instead of resetting it.
  // An OpenAI-shaped client's ask arrives via the captured intent instead.
  const display = typeof body.thinking?.display === "string" ? body.thinking.display : captured?.display;
  const includeThoughts = captured?.includeThoughts;
  const claudeOutputConfig = body.output_config || captured?.claudeOutputConfig;
  const isResponses = targetFormat === "openai-responses" || targetFormat === "openai-response";
  const responsesReasoning = isResponses
    ? {
      ...(body.reasoning && typeof body.reasoning === "object" && !Array.isArray(body.reasoning) ? body.reasoning : {}),
      ...captured?.responsesReasoning,
    } : null;
  stripAll(body);
  if (cfg.mode === "auto" && targetFormat === "claude" && claude56Family(provider, cleanModel)) {
    // Omitted effort on 5.6 uses the provider's medium default. Older models
    // historically force high for auto, which changes cost on this generation.
    body.thinking = { type: "adaptive", ...(display ? { display } : {}) };
  } else if (cfg.mode) {
    applyFormat(fmt, body, cfg, thinkingCaps, supportedLevels, display, provider, includeThoughts, targetFormat);
  } else {
    // Visibility alone must not select a thinking mode, budget or effort.
    if ((fmt === "gemini-budget" || fmt === "gemini-level") && includeThoughts !== undefined) {
      setGeminiThinking(body, { includeThoughts });
    } else if ((fmt === "claude-budget" || fmt === "claude-adaptive") && display) {
      // Every Anthropic thinking union arm requires a type, and manual mode
      // also requires a budget. Visibility cannot choose either for the caller.
      unsupportedThinking("thinking.display", "this destination requires an explicit thinking mode or effort alongside visibility; supply one or select a destination with independent visibility controls.");
    } else if (fmt === "openrouter" && includeThoughts !== undefined) {
      body.reasoning = { exclude: !includeThoughts };
    }
  }
  restoreNativeClaudeThinkingExtensions(body, nativeExtensions);
  if (targetFormat === "claude" && claudeOutputConfig) {
    body.output_config = { ...claudeOutputConfig, ...body.output_config };
  }
  if (isResponses) {
    const effort = body.reasoning_effort;
    delete body.reasoning_effort;
    delete responsesReasoning.effort;
    delete responsesReasoning.max_tokens;
    delete responsesReasoning.enabled;
    delete responsesReasoning.exclude;
    if (effort !== undefined) responsesReasoning.effort = effort;
    if (includeThoughts === false) {
      responsesReasoning.summary = null;
      delete responsesReasoning.generate_summary;
    } else if (display === "summarized" && responsesReasoning.summary === undefined && responsesReasoning.generate_summary === undefined) responsesReasoning.summary = "auto";
    if (Object.keys(responsesReasoning).length) body.reasoning = responsesReasoning;
  }
  return body;
}
