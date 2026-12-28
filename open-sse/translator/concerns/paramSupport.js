import { getCapabilitiesForModel } from "../../providers/capabilities.js";
import { PROVIDERS } from "../../providers/index.js";
import { canonicalizeProviderId } from "../../providers/identity.js";
import { getReviewedModelMetadata } from "../../providers/metadata/reviewed.js";
import { isGemini4Model, isGpt62Model, isGpt63AstraModel, OPENAI_PROMPT_CACHE_TTLS, usesOpenAIModernPromptCache } from "../../config/models.js";
import { validateClaude56Request } from "./claude56.js";
import { FORMATS } from "../formats.js";
import { rejectClaudeAudio, visitRequestMedia } from "./requestMedia.js";
import { antigravityOutputConfig } from "./structuredOutput.js";
import { normalizeChatReasoningAliases } from "./reasoningAliases.js";
import { googleSamplingParams } from "./googleThinking.js";
import { stripThinkingSuffix, validateThinkingParams } from "./thinkingUnified.js";
import { readOutputTokenCap, requiresMaxCompletionTokens } from "../formats/maxTokens.js";
import { OPENAI_BLOCK, RESPONSES_ITEM, ROLE } from "../schema/index.js";

// Model-specific request controls. Legacy strip rules retain their behavior;
// verified unsupported intent can be rejected explicitly before translation.

// OpenAI Chat Completions extension params that strict OpenAI-compatible endpoints
// reject as unknown fields — e.g. Groq 400 "property 'prompt_cache_key' is unsupported",
// Cerebras 422 (zed-industries/zed#36215). Default is to drop; a provider opts back in
// by declaring the named quirk in providers/registry/{id}.js (openai, azure, github,
// codex, grok-cli). Applied only on the Responses→Chat hop (see translator/index.js);
// Responses API bodies carry these natively and are never touched.
const CHAT_EXTENSION_PARAMS = [
  { key: "prompt_cache_key", preserveQuirk: "preservePromptCacheKey" },
];

const NATIVE_GOOGLE_FORMATS = new Set([FORMATS.GEMINI, FORMATS.GEMINI_CLI, FORMATS.VERTEX, FORMATS.ANTIGRAVITY]);
const CHAT_SAMPLING_FIELDS = ["temperature", "top_p", "top_k"];
const GROK_CACHE_FIELDS = ["prompt_cache_retention", "prompt_cache_options"];

function gemini4SamplingParam(body) {
  for (const key of CHAT_SAMPLING_FIELDS) if (body[key] != null) return key;
  const params = googleSamplingParams(body);
  if (params) return params.temperature ?? params.topP ?? params.topK;
  for (const key of CHAT_SAMPLING_FIELDS) if (body.request?.[key] != null) return `request.${key}`;
}

// Each rule matches a provider/model and declares stripping or rejection.
// Rejection treats null/undefined as unset; legacy stripping is unchanged.
const STRIP_RULES = [
  // The subscription endpoint supports a cache key, not a verified custom
  // lifetime. Check before the Chat → Responses converter can drop the TTL.
  { provider: "grok-cli", reject: body => GROK_CACHE_FIELDS.find(key => body[key] != null) },
  // https://ai.google.dev/gemini-api/docs/latest-model: Gemini 4 ignores these
  // controls. Return an error rather than silently discard supplied intent.
  { match: isGemini4Model, checkProvider: provider => NATIVE_GOOGLE_FORMATS.has(provider), checkFormat: format => NATIVE_GOOGLE_FORMATS.has(format), reject: gemini4SamplingParam },
  // Legacy Claude models accept sampling controls; newer generations reject
  // them. Keep the restriction on those models rather than all Claude wires.
  { match: /claude-(?:(?:opus|sonnet|haiku)-(?:4[.-][7-9]|[5-9])|(?:fable|mythos)-)/i, drop: ["temperature", "top_p", "top_k"] },
  { provider: "openai", drop: ["top_k"] },
  // Both GPT-6.2 API models reject these legacy sampling controls.
  { match: isGpt62Model, checkProvider: provider => provider === "openai" || provider === "codex" || provider === "opencode-zen",
    drop: ["temperature", "top_p", "logprobs", "top_logprobs"], dropInclude: ["message.output_text.logprobs"] },
  { provider: "azure", drop: ["top_k"] },
  // GitHub Copilot GPT-5.4+ and GPT-6.x: temperature unsupported. Originally
  // gpt-5.4 only; the Responses route bypassed the chat-path filter entirely,
  // letting temperature through for gpt-6.1-sol and newer (9router #4706).
  // Boundaries: gpt-5.4 .. gpt-5.<any 2+ digits>, gpt-6.<digit>.*; gpt-5.3 and
  // below, gpt-4.x, gpt-7 keep temperature.
  { provider: "github", match: /^gpt-(?:5\.(?:[4-9]|[1-9]\d+)|6\.\d+)(?:-|$)/i, drop: ["temperature"] },
  // GitHub Copilot Claude (opus/sonnet 4.6, 4.7, 4.8, 5, 5.5): allow thinking + reasoning_effort; drop on older. #713
  { provider: "github", match: (m) => /claude/i.test(m) && !/claude.*(opus|sonnet).*(4\.[6-9]|5)/i.test(m), drop: ["thinking", "reasoning_effort"] },
  // These strict Chat endpoints do not accept vendor reasoning history
  // extensions. This is independent of the new turn's reasoning effort.
  { provider: "mistral", drop: ["thinking"] },
  { checkProvider: provider => provider === "mistral" || provider === "groq" || provider === "cerebras",
    dropMessageFields: ["reasoning_content", "reasoning", "reasoning_details"] },
  // Non-Anthropic stateless endpoints reject Claude's context_management;
  // native Responses has its own supported field of the same name.
  { match: () => true, checkProvider: (p) => p !== "claude", checkBody: body => !Object.hasOwn(body, "input"), drop: ["context_management"] },
  // Older Workers AI text routes require strings; typed media for admitted
  // vision routes must survive this final normalization (#1926, #2749).
  { provider: "cloudflare-ai", flattenContent: true },
  { provider: "volcengine-ark", match: /glm-5/i, clampToModelMaxOutput: true },
  // VolcEngine Ark caps the Kimi family at max_tokens <= 32768, but the model's
  // advertised ceiling is far higher (Kimi-K2.7-Code resolves to maxOutput 262144),
  // so clampToModelMaxOutput alone leaves it uncapped and the request 400s with
  // "integer above maximum value, expected <= 32768". Pin an explicit endpoint cap;
  // min() with the model ceiling still applies if a variant's own limit is lower.
  { provider: "volcengine-ark", match: /kimi/i, maxOutputCap: 32768, clampToModelMaxOutput: true },
  // The legacy Muse endpoint rejects explicit caps (#3509). Current published
  // Responses models support max_output_tokens, including Muse Ember.
  { provider: "opencode", match: model => /^muse[-_]/i.test(model)
      && getReviewedModelMetadata("opencode", stripThinkingSuffix(model))?.limits?.scope !== "publisher-hosted-catalog",
    drop: ["max_tokens", "max_completion_tokens", "max_output_tokens"] },
  // OpenAI gpt-5.4-mini / newer models: max_tokens is deprecated and rejected with 400.
  // Translate max_tokens -> max_completion_tokens.
  // Must be provider-agnostic: gateways like openrouter/vercel also proxy gpt-5.4-mini (#3587).
  { provider: "openai", match: requiresMaxCompletionTokens, translateMaxTokens: true },
  { match: /gpt-5\.4-mini|gpt-5\.[4-9]|o1|o3/i, translateMaxTokens: true },
];

// Test a rule's match (regex or predicate) against the model id.
function matches(rule, model) {
  if (!rule.match) return true;
  return typeof rule.match === "function" ? rule.match(model) : rule.match.test(model);
}

const OPENAI_OUTPUT_CAP_FIELDS = ["max_output_tokens", "max_completion_tokens", "max_tokens"];

function getPublishedOpenAIOutputCap(model) {
  if (typeof model !== "string") return null;
  const modelId = stripThinkingSuffix(model).replace(/^openai\//, "");
  const value = getReviewedModelMetadata("openai", modelId)?.capabilities?.maxOutput;
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function isNativeOpenAIRequest(sourceFormat) {
  return sourceFormat == null || [FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI_RESPONSE, FORMATS.CODEX].includes(sourceFormat);
}

export function limitTranslatedOpenAIOutput(provider, sourceFormat, model, body) {
  if (canonicalizeProviderId(provider) !== "openai" || isNativeOpenAIRequest(sourceFormat)) return;
  const ceiling = getPublishedOpenAIOutputCap(model);
  if (ceiling === null) return;
  const field = OPENAI_OUTPUT_CAP_FIELDS.find(name => body[name] != null);
  if (field && readOutputTokenCap(body, [field]) > ceiling) body[field] = ceiling;
}

// Check the source body before translation can rename or lose a control. Keep
// the client's original parameter path in the existing request-error contract.
export function validateSupportedParams(provider, model, body, targetFormat = null, requestedModel = null, options = {}) {
  if (!model || !body || typeof body !== "object") return;
  const nativeProvider = canonicalizeProviderId(provider || targetFormat);
  const format = targetFormat || PROVIDERS[nativeProvider]?.format;
  if (format === FORMATS.CLAUDE) validateClaude56Request(nativeProvider, model, body);
  validateThinkingParams(nativeProvider, model, body, format, requestedModel, options);
  if (nativeProvider === "openai" && typeof model === "string") {
    const modelId = stripThinkingSuffix(model).replace(/^openai\//, "");
    if (isGpt63AstraModel(modelId) && body.reasoning?.mode === "pro") {
      throw Object.assign(new Error("GPT-6.3 Astra does not support Pro reasoning mode."),
        { code: "unsupported_parameter", param: "reasoning.mode" });
    }
    if (isGpt63AstraModel(modelId) && options.sourceFormat === FORMATS.OPENAI && format !== FORMATS.OPENAI_RESPONSES) {
      visitRequestMedia(body, (part, path) => {
        if (part.type === OPENAI_BLOCK.INPUT_AUDIO || part.type === OPENAI_BLOCK.AUDIO_URL) {
          throw Object.assign(new Error("Send GPT-6.3 Astra audio to /v1/responses using input_audio."),
            { code: "unsupported_parameter", param: path });
        }
      });
    }
    if (usesOpenAIModernPromptCache(modelId)) {
      const ttl = body.prompt_cache_options?.ttl;
      const param = body.prompt_cache_retention != null ? "prompt_cache_retention"
        : ttl !== undefined && !OPENAI_PROMPT_CACHE_TTLS.includes(ttl) ? "prompt_cache_options.ttl" : null;
      if (param) {
        throw Object.assign(new Error("Use prompt_cache_options.ttl with 30m or 12h for this model."),
          { code: "unsupported_parameter", param });
      }
    }
    const ceiling = isNativeOpenAIRequest(options.sourceFormat) ? getPublishedOpenAIOutputCap(modelId) : null;
    const field = OPENAI_OUTPUT_CAP_FIELDS.find(name => body[name] != null);
    if (field && ceiling !== null) {
      const cap = readOutputTokenCap(body, [field]);
      if (cap > ceiling) {
        throw Object.assign(new Error(`${field} exceeds this model's published maximum of ${ceiling} tokens.`),
          { code: "invalid_output_budget", param: field });
      }
    }
  }
  // Runs before Core's legacy modality stripping as well as before conversion.
  // A model capability cannot create an audio block in Anthropic's wire schema.
  if (format === FORMATS.CLAUDE) rejectClaudeAudio(body);
  if (format === FORMATS.ANTIGRAVITY || format === FORMATS.GEMINI_CLI) antigravityOutputConfig(body, model);
  if (format === FORMATS.CLAUDE) {
    const formats = [["response_format", body.response_format], ["text.format", body.text?.format]];
    for (const [param, value] of formats) {
      if (value == null || value.type === "text") continue;
      if (value.type === "json_schema" && !PROVIDERS[nativeProvider]?.quirks?.dropOutputConfig) continue;
      const error = new Error(`${param} cannot be preserved by this destination. Use a supported JSON schema or select a destination with JSON-mode support.`);
      error.code = "unsupported_parameter";
      error.param = param;
      throw error;
    }
  }
  for (const rule of STRIP_RULES) {
    if (!rule.reject) continue;
    if (rule.provider && rule.provider !== nativeProvider) continue;
    if (rule.checkProvider && !rule.checkProvider(nativeProvider)) continue;
    if (rule.checkFormat && !rule.checkFormat(format)) continue;
    if (!matches(rule, model)) continue;
    const param = rule.reject(body);
    if (!param) continue;
    const error = new Error(`This destination does not support ${param}; omit it or select a destination with a verified native mapping.`);
    error.code = "unsupported_parameter";
    error.param = param;
    throw error;
  }
}

function clampNumber(body, key, ceiling) {
  if (typeof body[key] === "number" && Number.isFinite(body[key]) && body[key] > ceiling) {
    body[key] = ceiling;
  }
}

// Drop Chat Completions extension params for providers that do not declare support.
// Mutates body in place; fail-open (never throws); returns body.
export function stripUnsupportedChatExtensions(provider, body) {
  if (!body || typeof body !== "object") return body;
  try {
    // A compaction request can explicitly clear the declaration list while
    // retaining automatic selection. Strict Chat servers reject that combination.
    if (!body.tools?.length && body.tool_choice === "auto") {
      delete body.tool_choice;
      delete body.parallel_tool_calls;
    }
    const quirks = PROVIDERS[provider]?.quirks;
    for (const { key, preserveQuirk } of CHAT_EXTENSION_PARAMS) {
      if (quirks?.[preserveQuirk]) continue;
      if (body[key] !== undefined) delete body[key];
    }
  } catch {
    // fail-open: leave the body untouched
  }
  return body;
}

// Remove unsupported params from body in place; returns body.
export function stripUnsupportedParams(provider, model, body) {
  if (!model || !body || typeof body !== "object") return body;
  // Final Chat serialization also covers executors invoked without a translator.
  // Keep this mutating helper's contract while never editing caller messages.
  // Primary Claude wires never use this Chat alias contract. Multi-transport
  // Chat requests have already crossed filterToOpenAIFormat's explicit gate.
  const normalized = PROVIDERS[provider]?.format === FORMATS.CLAUDE
    ? body : normalizeChatReasoningAliases(body);
  if (normalized !== body) body.messages = normalized.messages;
  validateSupportedParams(provider, model, body);
  if (provider === "openai" && Object.hasOwn(body, "input") && body.max_completion_tokens !== undefined) {
    if (body.max_output_tokens == null && body.max_completion_tokens != null) body.max_output_tokens = body.max_completion_tokens;
    delete body.max_completion_tokens;
  }
  for (const rule of STRIP_RULES) {
    if (rule.provider && rule.provider !== provider) continue;
    if (rule.checkProvider && !rule.checkProvider(provider)) continue;
    if (rule.checkBody && !rule.checkBody(body)) continue;
    if (!matches(rule, model)) continue;
    for (const key of rule.drop || []) {
      if (body[key] !== undefined) delete body[key];
    }
    if (rule.dropInclude && Array.isArray(body.include) && body.include.some(field => rule.dropInclude.includes(field))) {
      body.include = body.include.filter(field => !rule.dropInclude.includes(field));
    }
    if (rule.dropMessageFields && Array.isArray(body.messages)) {
      for (const message of body.messages) {
        if (message?.role !== ROLE.ASSISTANT) continue;
        for (const key of rule.dropMessageFields) delete message[key];
      }
    }
    if (rule.translateMaxTokens && body.max_tokens !== undefined) {
      const field = Object.hasOwn(body, "input") ? "max_output_tokens" : "max_completion_tokens";
      if (body[field] == null) body[field] = body.max_tokens;
      delete body.max_tokens;
    }
    // Flatten only a wholly textual list for legacy Workers AI text schemas.
    // A nontext block must reach the endpoint intact instead of silently losing
    // an admitted image (including an image with a text annotation).
    if (rule.flattenContent && Array.isArray(body.messages)) {
      for (const msg of body.messages) {
        if (!msg || typeof msg !== "object") continue;
        if (msg.role === "tool") {
          msg.role = "user";
        }
        if (Array.isArray(msg.content)) {
          const plainText = msg.content.every(part => typeof part === "string"
            || ((part?.type === OPENAI_BLOCK.TEXT || part?.type === RESPONSES_ITEM.INPUT_TEXT) && typeof part.text === "string"));
          if (plainText) msg.content = msg.content.map(part => typeof part === "string" ? part : part.text).join("");
        } else if (msg.content == null || typeof msg.content !== "string") {
          msg.content = "";
        }
      }
    }
    if (rule.clampToModelMaxOutput || Number.isFinite(rule.maxOutputCap)) {
      const modelCeiling = getCapabilitiesForModel(provider, model).maxOutput;
      const candidates = [];
      if (rule.clampToModelMaxOutput && Number.isFinite(modelCeiling) && modelCeiling > 0) {
        candidates.push(modelCeiling);
      }
      if (Number.isFinite(rule.maxOutputCap) && rule.maxOutputCap > 0) {
        candidates.push(rule.maxOutputCap);
      }
      if (candidates.length > 0) {
        const ceiling = Math.min(...candidates);
        clampNumber(body, "max_tokens", ceiling);
        clampNumber(body, "max_completion_tokens", ceiling);
        clampNumber(body, "max_output_tokens", ceiling);
      }
    }
  }
  return body;
}
