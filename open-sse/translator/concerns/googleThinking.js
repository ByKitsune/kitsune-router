import { getThinkingContext, setThinkingContext } from "./thinking.js";

const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const GENERATION = ["generationConfig", "generation_config"];
const SAMPLING = [["temperature"], ["topP", "top_p"], ["topK", "top_k"]];
const THINKING = ["thinkingConfig", "thinking_config"];
const LEVELS = new Set(["minimal", "low", "medium", "high", "xhigh", "max", "ultra", "none", "disabled", "off", "auto"]);
// ProtoJSON also admits enum numbers. These are wire codes, not effort
// ranks; in particular MINIMAL is 4 and newer Cloud Code XHIGH is 100.
const PROTO_LEVEL = new Map([[1, "low"], [2, "medium"], [3, "high"], [4, "minimal"],
  [5, "xhigh"], [6, "max"], [7, "xhigh"], [100, "xhigh"]]);
const FLAGS = [["includeThoughts", "include_thoughts"], ["enableThinking", "enable_thinking"], ["includeRawThoughts", "include_raw_thoughts"]];

function invalid(param, message, code = "unsupported_parameter") {
  throw Object.assign(new Error(`${param}: ${message}`), { code, param });
}

function levelValue(value) {
  if (value == null || value === 0 || (isRecord(value) && !Object.keys(value).length)) return undefined;
  if (typeof value === "number") return PROTO_LEVEL.get(value) ?? value;
  if (typeof value !== "string") return value;
  const name = value.trim().toLowerCase().replace(/^thinking_(?:level|effort)_/, "");
  if (!name || name === "unspecified" || name === "0") return undefined;
  if (/^\d+$/.test(name)) return PROTO_LEVEL.get(Number(name)) ?? name;
  return name === "extra_high" ? "xhigh" : name;
}

// A level and a budget form a single choice. Never assemble it from different
// protobuf spellings. Visibility, including an explicit false, is independent.
function readContainer(owner, prefix, result, validate) {
  for (const key of THINKING) {
    const config = owner?.[key];
    if (config == null) continue;
    const path = `${prefix}${key}`;
    if (!isRecord(config)) {
      if (validate) invalid(path, "expected a thinking configuration object.");
      continue;
    }
    for (const [camel, snake] of FLAGS) {
      if (result[camel] !== undefined) continue;
      if (validate && config[camel] != null && config[snake] != null && config[camel] !== config[snake]) {
        invalid(`${path}.${snake}`, "conflicting thinking switches; supply one value.");
      }
      const value = config[camel] ?? config[snake];
      if (value == null) continue;
      const field = config[camel] != null ? camel : snake;
      if (typeof value === "boolean") {
        result[camel] = value;
        if (camel === "enableThinking") result.enableParam = `${path}.${field}`;
      } else if (validate) invalid(`${path}.${field}`, "expected a boolean.");
    }
    if (result.level !== undefined || result.budget !== undefined) continue;
    const camelLevel = levelValue(config.thinkingLevel);
    const snakeLevel = levelValue(config.thinking_level);
    if (validate && camelLevel !== undefined && snakeLevel !== undefined && camelLevel !== snakeLevel) {
      invalid(`${path}.thinking_level`, "conflicting thinking levels; supply one value.");
    }
    if (validate && config.thinkingBudget != null && config.thinking_budget != null && config.thinkingBudget !== config.thinking_budget) {
      invalid(`${path}.thinking_budget`, "conflicting thinking budgets; supply one value.");
    }
    const level = camelLevel ?? snakeLevel;
    const budget = config.thinkingBudget ?? config.thinking_budget;
    if (level === undefined && budget == null) {
      result.config ??= config;
      continue;
    }
    result.config = config;
    if (level !== undefined) {
      result.level = level;
      result.levelParam = `${path}.${camelLevel !== undefined ? "thinkingLevel" : "thinking_level"}`;
      if (validate && !LEVELS.has(level)) invalid(result.levelParam, "use a supported thinking level or omit this field.");
    }
    if (budget != null) {
      result.budget = budget;
      result.budgetParam = `${path}.${config.thinkingBudget != null ? "thinkingBudget" : "thinking_budget"}`;
      if (validate && (!Number.isSafeInteger(budget) || budget < -1)) {
        invalid(result.budgetParam, "expected an integer at least -1.", "invalid_thinking_budget");
      }
      if (validate && level !== undefined) invalid(result.budgetParam, "supply a thinking level or a thinking budget, not both.");
    }
  }
}

function hasConfig(body) {
  return body?.thinkingConfig !== undefined || body?.thinking_config !== undefined
    || body?.generationConfig?.thinkingConfig !== undefined || body?.generationConfig?.thinking_config !== undefined
    || body?.generation_config?.thinkingConfig !== undefined || body?.generation_config?.thinking_config !== undefined;
}

function readScope(body, prefix, result, validate) {
  for (const key of GENERATION) {
    if (body[key] != null) readContainer(body[key], `${prefix}${key}.`, result, validate);
  }
  readContainer(body, prefix, result, validate);
}

// Routing reads intent before admission, including for a not-yet-owned body.
// Only the admission pass reports errors, preserving the caller's field names.
export function readGoogleThinking(body, validate = false) {
  const wrapped = body?.request;
  const extra = body?.extra_body?.google;
  if (!hasConfig(wrapped) && !hasConfig(body) && !hasConfig(extra)) return null;
  const result = {};
  if (wrapped) readScope(wrapped, "request.", result, validate);
  readScope(body, "", result, validate);
  if (extra) readScope(extra, "extra_body.google.", result, validate);
  const context = getThinkingContext(body);
  if (result.levelParam && context?.googleLevelParam) result.levelParam = context.googleLevelParam;
  if (result.budgetParam && context?.googleBudgetParam) result.budgetParam = context.googleBudgetParam;
  if (result.enableParam && context?.googleEnableParam) result.enableParam = context.googleEnableParam;
  return result;
}

// Both the thinking pass and Google wire preparation can move generation
// controls. Keep only their source paths, never a second copy of the request.
function samplingPaths(source, prefix, paths) {
  for (const name of GENERATION) {
    const config = source[name];
    if (config == null) continue;
    for (const [camel, snake] of SAMPLING) {
      const key = config[camel] != null ? camel : snake;
      if (key && config[key] != null) (paths ??= {})[camel] ??= `${prefix}${name}.${key}`;
    }
  }
  return paths;
}

export function googleSamplingParams(body) {
  const previous = getThinkingContext(body)?.googleSamplingParams;
  if (previous) return previous;
  const paths = samplingPaths(body, "");
  return body.request ? samplingPaths(body.request, "request.", paths) : paths;
}

function generationConfig(source, prefix, context) {
  const camel = source.generationConfig;
  const snake = source.generation_config;
  if (camel != null && !isRecord(camel)) invalid(`${prefix}generationConfig`, "expected a generation configuration object.");
  if (snake != null && !isRecord(snake)) invalid(`${prefix}generation_config`, "expected a generation configuration object.");
  if (snake == null && camel?.max_output_tokens === undefined && camel?.maxOutputTokens !== null && camel?.thinking_config === undefined) return camel;
  const merged = { ...snake, ...camel };
  let selected;
  for (const name of GENERATION) {
    const generation = source[name];
    if (generation?.maxOutputTokens != null && generation.max_output_tokens != null && generation.maxOutputTokens !== generation.max_output_tokens) {
      invalid(`${prefix}${name}.max_output_tokens`, "conflicting output caps; supply one value.", "invalid_output_budget");
    }
    const cap = generation?.maxOutputTokens ?? generation?.max_output_tokens;
    if (cap == null) {
      // A live sibling (including an outer envelope cap) may still win.
      // Do not delete a lone invalid native cap with its protobuf alias.
      if (generation?.maxOutputTokens === null || generation?.max_output_tokens === null) {
        context.nullCapParam ??= `${prefix}${name}.${generation.maxOutputTokens === null ? "maxOutputTokens" : "max_output_tokens"}`;
      }
      continue;
    }
    const param = `${prefix}${name}.${generation.maxOutputTokens != null ? "maxOutputTokens" : "max_output_tokens"}`;
    if (!Number.isSafeInteger(cap) || cap <= 0) invalid(param, "expected a positive integer.", "invalid_output_budget");
    if (selected !== undefined && selected !== cap) invalid(param, "conflicting output caps; supply one value.", "invalid_output_budget");
    selected = merged.maxOutputTokens = cap;
    context.outputParam ??= param;
  }
  delete merged.max_output_tokens;
  delete merged.thinking_config;
  return merged;
}

function canonicalConfig(choice) {
  if (!choice?.config) return undefined;
  const config = choice.config;
  const { level, budget } = choice;
  if (config.thinkingLevel === level && config.thinkingBudget === budget &&
      config.thinking_level === undefined && config.thinking_budget === undefined &&
      FLAGS.every(([camel, snake]) => config[camel] === choice[camel] && config[snake] === undefined)) {
    return Object.keys(config).length ? config : undefined;
  }
  const result = { ...config };
  for (const key of ["thinkingLevel", "thinking_level", "thinkingBudget", "thinking_budget"]) delete result[key];
  if (level !== undefined) result.thinkingLevel = level;
  if (budget !== undefined) result.thinkingBudget = budget;
  for (const [camel, snake] of FLAGS) {
    delete result[snake];
    if (choice[camel] !== undefined) result[camel] = choice[camel];
    else delete result[camel];
  }
  return Object.keys(result).length ? result : undefined;
}

// Mutate only the owned request root. Nested structures may also be referenced
// by the original caller, a retry or a frozen native envelope.
export function normalizeGoogleThinkingAliases(body) {
  const request = isRecord(body.request) ? body.request : null;
  const choice = readGoogleThinking(body, true);
  const hybridCap = (Array.isArray(body.messages) || body.input != null) && body.max_completion_tokens == null && body.max_tokens == null && body.max_output_tokens == null;
  if (!choice && body.generation_config === undefined && body.generationConfig?.max_output_tokens === undefined
      && request?.generation_config === undefined && request?.generationConfig?.max_output_tokens === undefined
      && body.generationConfig?.maxOutputTokens !== null && request?.generationConfig?.maxOutputTokens !== null
      && !(hybridCap && (request || body).generationConfig?.maxOutputTokens != null)) return body;
  const context = {};
  if (body.generation_config != null || request?.generation_config != null) {
    const params = googleSamplingParams(body);
    if (params) context.googleSamplingParams = params;
  }
  const config = canonicalConfig(choice);
  const source = request || body;
  let generation = generationConfig(source, request ? "request." : "", context);
  if (generation?.thinkingConfig !== config) {
    generation = { ...generation };
    if (config) generation.thinkingConfig = config;
    else delete generation.thinkingConfig;
  }
  if (generation !== source.generationConfig || source.generation_config !== undefined || source.thinkingConfig !== undefined || source.thinking_config !== undefined) {
    const target = request ? { ...request } : body;
    if (generation !== undefined) target.generationConfig = generation;
    delete target.generation_config;
    delete target.thinkingConfig;
    delete target.thinking_config;
    if (request) body.request = target;
  }
  if (request && (body.generationConfig !== undefined || body.generation_config !== undefined)) {
    // An outer compatibility cap can supply a missing one. Other root fields
    // stay at their original paths for sampling/structured-output admission.
    const outer = { ...generationConfig(body, "", context) };
    if (outer.maxOutputTokens != null && generation?.maxOutputTokens != null && outer.maxOutputTokens !== generation.maxOutputTokens) {
      const name = body.generationConfig?.maxOutputTokens != null || body.generationConfig?.max_output_tokens != null
        ? "generationConfig" : "generation_config";
      const key = body[name].maxOutputTokens != null ? "maxOutputTokens" : "max_output_tokens";
      invalid(`${name}.${key}`, "conflicting output caps; supply one value.", "invalid_output_budget");
    }
    if (outer.maxOutputTokens != null && generation?.maxOutputTokens == null) {
      body.request = { ...body.request, generationConfig: { ...generation, maxOutputTokens: outer.maxOutputTokens } };
    }
    delete outer.maxOutputTokens;
    delete outer.thinkingConfig;
    if (Object.keys(outer).length) body.generationConfig = outer;
    else delete body.generationConfig;
    delete body.generation_config;
  }
  delete body.thinkingConfig;
  delete body.thinking_config;
  if (hasConfig(body.extra_body?.google)) {
    const google = { ...body.extra_body.google };
    delete google.thinkingConfig;
    delete google.thinking_config;
    for (const key of GENERATION) {
      if (!isRecord(google[key])) continue;
      const value = { ...google[key] };
      delete value.thinkingConfig;
      delete value.thinking_config;
      if (Object.keys(value).length) google[key] = value;
      else delete google[key];
    }
    const extra = { ...body.extra_body };
    if (Object.keys(google).length) extra.google = google;
    else delete extra.google;
    if (Object.keys(extra).length) body.extra_body = extra;
    else delete body.extra_body;
  }
  const previous = getThinkingContext(body);
  const prefix = request ? "request.generationConfig.thinkingConfig." : "generationConfig.thinkingConfig.";
  if (!previous?.googleLevelParam && choice?.levelParam && choice.levelParam !== `${prefix}thinkingLevel`) context.googleLevelParam = choice.levelParam;
  if (!previous?.googleBudgetParam && choice?.budgetParam && choice.budgetParam !== `${prefix}thinkingBudget`) context.googleBudgetParam = choice.budgetParam;
  if (!previous?.googleEnableParam && choice?.enableParam && choice.enableParam !== `${prefix}enableThinking`) context.googleEnableParam = choice.enableParam;
  // An OpenAI-shaped source can carry a Google override without any effort.
  // Keep that cap through converters which rebuild generationConfig from scratch.
  const cap = (body.request || body).generationConfig?.maxOutputTokens;
  if (context.nullCapParam) {
    if (cap == null) invalid(context.nullCapParam, "expected a positive integer.", "invalid_output_budget");
    delete context.nullCapParam;
  }
  if (hybridCap && cap != null && previous?.googleOutputCap === undefined) {
    const param = context.outputParam || `${request ? "request." : ""}generationConfig.maxOutputTokens`;
    if (!Number.isSafeInteger(cap) || cap <= 0) invalid(param, "expected a positive integer.", "invalid_output_budget");
    context.outputParam = param;
    context.googleOutputCap = cap;
  }
  if (previous?.outputParam || body.max_completion_tokens != null || body.max_tokens != null || body.max_output_tokens != null) delete context.outputParam;
  if (Object.keys(context).length) setThinkingContext(body, context);
  return body;
}

function hasCompatibilityControls(body) {
  return body && (body.thinking != null || body.reasoning != null || body.reasoning_effort != null || body.output_config?.effort != null
    || body.enable_thinking != null || body.thinking_budget != null || body.budget_tokens != null);
}

// Ordinary native requests keep the provider's own default visibility and cap.
// Special modes and foreign controls still need the model-aware writer.
export function needsGoogleThinkingNormalization(body) {
  const config = (body.request || body).generationConfig?.thinkingConfig;
  return hasCompatibilityControls(body) || hasCompatibilityControls(body.request) || config?.enableThinking !== undefined || config?.thinkingBudget === -1
    || config?.thinkingBudget === 0 || ["none", "off", "disabled", "auto", "max", "ultra"].includes(config?.thinkingLevel);
}
