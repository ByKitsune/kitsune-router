/**
 * Kiro-specific constants and helpers.
 *
 * Mirrors the behaviour of `internal/translator/kiro/common/constants.go` and
 * `internal/translator/kiro/claude/kiro_claude_request.go` from the
 * CLIProxyAPIPlus reference implementation, scoped down to what kitsunerouter needs:
 *
 *   - `-agentic` model suffix detection + chunked-write system prompt
 *   - reasoning / thinking trigger detection (Anthropic-Beta header,
 *     Claude `thinking`, OpenAI `reasoning_effort`, AMP/Cursor magic tag)
 *   - schema-specific native effort fields for supported GPT and Claude models
 *   - legacy `<thinking_mode>` system-prompt injection for other models
 *
 * Kiro upstream does not advertise `-agentic` model IDs; they are a kitsunerouter
 * fiction. The suffix is stripped before the request leaves this process.
 */

import { captureThinking, extractThinking, parseSuffix } from "../translator/concerns/thinkingUnified.js";
import { effortToBudget } from "../translator/concerns/thinking.js";
import { getCapabilitiesForModel } from "../providers/capabilities.js";
import { getModelUpstreamId, getProviderModels } from "./providerModels.js";
import { stripModelContextMarker } from "../utils/modelMarkers.js";

export const KIRO_AGENTIC_SUFFIX = "-agentic";
export const KIRO_THINKING_SUFFIX = "-thinking";
export const KIRO_TOOL_NAME_MAX_LENGTH = 64;
export const KIRO_TOOL_DESCRIPTION_MAX_LENGTH = 10237;
export const KIRO_TOOL_ID_MAX_LENGTH = 64;
export const KIRO_CODEWHISPERER_TARGET =
  "AmazonCodeWhispererStreamingService.GenerateAssistantResponse";
export const KIRO_ENDPOINT_FALLBACK_STATUSES = new Set([401, 403, 404]);
export const KIRO_RESPONSE_POLICY = Symbol("Kiro local response policy");
export const KIRO_REPAIR_BUFFER_MAX_BYTES = 8 * 1024 * 1024;

// Public default CodeWhisperer profile ARNs (us-east-1), keyed by auth method.
// Used when an account cannot resolve its own profileArn. Builder ID and social
// (Google/GitHub) sign-ins map to different shared profiles.
export const KIRO_DEFAULT_PROFILE_ARNS = {
  "builder-id": "arn:aws:codewhisperer:us-east-1:638616132270:profile/AAAACCCCXXXX",
  social: "arn:aws:codewhisperer:us-east-1:699475941385:profile/EHGA3GRVQMUK",
};

// Back-compat single default (Builder ID).
export const KIRO_DEFAULT_PROFILE_ARN = KIRO_DEFAULT_PROFILE_ARNS["builder-id"];

/** Resolve the shared default profileArn for a given auth method. */
export function resolveDefaultProfileArn(authMethod) {
  const social = authMethod === "google" || authMethod === "github";
  return social ? KIRO_DEFAULT_PROFILE_ARNS.social : KIRO_DEFAULT_PROFILE_ARNS["builder-id"];
}

export const KIRO_THINKING_BUDGET_DEFAULT = 16000;

// Generic thinking/reasoning members the Kiro request translators deliberately
// never emit: generateAssistantResponse has no place for any of them and answers
// a request carrying one with 400 {"reason":"REQUEST_BODY_INVALID"} (#3641,
// #2716). Thinking intent reaches Kiro two other ways — the <thinking_mode>
// system prefix on the session-start message, and additionalModelRequestFields
// (nested, so untouched by this list).
export const KIRO_UNSUPPORTED_THINKING_FIELDS = Object.freeze([
  "thinking",
  "reasoning",
  "reasoning_effort",
  "thinkingConfig",
  "enable_thinking",
  "thinking_budget",
  "budget_tokens",
  "output_config",
  "think",
]);

/**
 * Resolve a Kiro model after consuming the generic model(level) suffix.
 * The suffix is a kitsunerouter request override, not part of Kiro's upstream model id.
 */
export function resolveKiroModelIntent(model) {
  const parsed = parseSuffix(stripModelContextMarker(model).model);
  const cleanModel = stripModelContextMarker(parsed.cleanModel).model;
  const override = parsed.override;
  return {
    model: cleanModel,
    ...resolveKiroModel(cleanModel),
    thinkingOverride: override,
  };
}

/** Apply a parsed model(level) override without mutating the caller's body. */
export function applyKiroThinkingOverride(body, override) {
  if (!override) return body;

  const intent = captureThinking(body);
  const display = body.thinking?.display ?? (intent?.includeThoughts !== undefined ? intent.display : undefined);
  // The returned object is only consulted for thinking. A superseded zero
  // budget or boolean from another dialect must not disable a numeric suffix.
  const next = { messages: body.messages, system: body.system };
  if (override.mode === "budget") {
    next.thinking = override.budget === 0 ? { type: "disabled" } : {
      type: "enabled", budget_tokens: override.budget, ...(display ? { display } : {}),
    };
    return next;
  }

  next.output_config = {
    ...(body.output_config || {}),
    effort: override.mode === "level" ? override.level : override.mode,
  };
  if (override.mode === "none") {
    next.thinking = { type: "disabled", ...(display ? { display } : {}) };
  } else if (override.mode === "level" && ["disabled", "between_tools"].includes(body.thinking?.type)) {
    // A Claude effort override can control the visible answer even when
    // the client has independently disabled extended thinking.
    next.thinking = body.thinking;
  } else {
    // Level overrides must not synthesize an adaptive thinking block: the
    // fields builder would read it as an explicit adaptive request and
    // re-add the block that suppresses streamed reasoning upstream
    // (decolua/9router#6077). The effort rides output_config alone. An
    // explicitly client-sent display (e.g. "omitted") is preserved so the
    // builder's explicit-adaptive branch can still honor it; the
    // synthesized capture default is not client intent and is dropped.
    if (display) next.thinking = { display };
    else delete next.thinking;
  }
  return next;
}

export const KIRO_AGENTIC_SYSTEM_PROMPT = `
# CRITICAL: CHUNKED WRITE PROTOCOL (MANDATORY)

You MUST follow these rules for ALL file operations. Violation causes server timeouts and task failure.

## ABSOLUTE LIMITS
- **MAXIMUM 350 LINES** per single write/edit operation - NO EXCEPTIONS
- **RECOMMENDED 300 LINES** or less for optimal performance
- **NEVER** write entire files in one operation if >300 lines

## MANDATORY CHUNKED WRITE STRATEGY

### For NEW FILES (>300 lines total):
1. FIRST: Write initial chunk (first 250-300 lines) using write_to_file/fsWrite
2. THEN: Append remaining content in 250-300 line chunks using file append operations
3. REPEAT: Continue appending until complete

### For EDITING EXISTING FILES:
1. Use surgical edits (apply_diff/targeted edits) - change ONLY what's needed
2. NEVER rewrite entire files - use incremental modifications
3. Split large refactors into multiple small, focused edits

### For LARGE CODE GENERATION:
1. Generate in logical sections (imports, types, functions separately)
2. Write each section as a separate operation
3. Use append operations for subsequent sections

## EXAMPLES OF CORRECT BEHAVIOR

CORRECT: Writing a 600-line file
- Operation 1: Write lines 1-300 (initial file creation)
- Operation 2: Append lines 301-600

CORRECT: Editing multiple functions
- Operation 1: Edit function A
- Operation 2: Edit function B
- Operation 3: Edit function C

WRONG: Writing 500 lines in single operation -> TIMEOUT
WRONG: Rewriting entire file to change 5 lines -> TIMEOUT
WRONG: Generating massive code blocks without chunking -> TIMEOUT

## WHY THIS MATTERS
- Server has 2-3 minute timeout for operations
- Large writes exceed timeout and FAIL completely
- Chunked writes are FASTER and more RELIABLE
- Failed writes waste time and require retry

REMEMBER: When in doubt, write LESS per operation. Multiple small operations > one large operation.
`.trim();

/**
 * Resolve the Kiro thinking budget requested by a client.
 *
 * Reuses the shared thinkingUnified parser (extractThinking) so every client
 * shape (Claude output_config.effort / thinking.budget_tokens, OpenAI
 * reasoning_effort / reasoning.effort, Gemini, Qwen) maps consistently. Explicit
 * `none`/`off`/disabled wins and returns null (no prefix injected).
 * buildThinkingSystemPrefix performs Kiro's final 1..32000 clamp.
 *
 * @param {object} body OpenAI/Claude-shaped request body
 * @param {object} [headers] Original inbound HTTP headers (case-insensitive)
 * @param {string} [model] Model id the caller asked for
 * @returns {number|null} budget to inject, or null when thinking is disabled
 */
export function resolveKiroThinkingBudget(body, headers, model) {
  // Native reduced-thinking mode is independent of output_config.effort.
  const cfg = captureThinking(body);
  if (cfg?.mode === "none" || body?.thinking?.type === "between_tools") return null;
  // An explicit Claude budget and an independent output effort can coexist.
  // Only the former determines the numeric prompt hint.
  if (body?.thinking?.type === "enabled" && Number(body.thinking.budget_tokens) > 0) {
    return Number(body.thinking.budget_tokens);
  }
  if (cfg?.mode) {
    if (cfg.mode === "budget") return cfg.budget;
    if (cfg.mode === "level") return effortToBudget(cfg.level) ?? KIRO_THINKING_BUDGET_DEFAULT;
    return KIRO_THINKING_BUDGET_DEFAULT;
  }

  if (headers) {
    const beta = pickHeader(headers, "anthropic-beta");
    if (typeof beta === "string" && beta.toLowerCase().includes("interleaved-thinking")) {
      return KIRO_THINKING_BUDGET_DEFAULT;
    }
  }

  if (containsThinkingModeTag(body)) return KIRO_THINKING_BUDGET_DEFAULT;

  if (typeof model === "string" && model) {
    const m = model.toLowerCase();
    if (m.includes("thinking") || m.includes("-reason")) return KIRO_THINKING_BUDGET_DEFAULT;
  }

  return null;
}

function parseClaudeVersion(model) {
  if (typeof model !== "string") return null;
  const normalized = model.toLowerCase().replace(/-/g, ".");
  const match = normalized.match(/(?:^|[/.])claude(?:[/.][a-z]+)*[/.](\d+)(?:[/.](\d+))?(?:[/.]|$)/);
  if (!match) return null;
  return { major: Number(match[1]), minor: match[2] === undefined ? null : Number(match[2]) };
}

// Kiro effort tiers per model (kiro.dev docs + live additionalModelRequestFieldsSchema):
// 4.6 Claude models cap at low|medium|high|max; 4.7+ add xhigh. Unknown models stay conservative.
function kiroModelLacksXhigh(model) {
  const v = parseClaudeVersion(model);
  return !v || (v.major === 4 && v.minor !== null && v.minor <= 6);
}

export function extractKiroEffortLevel(body, model) {
  const cfg = extractThinking(body);
  if (cfg?.mode !== "level") return null;
  const normalized = cfg.level;
  if (normalized === "xhigh") return kiroModelLacksXhigh(model) ? "high" : "xhigh";
  if (["low", "medium", "high", "max"].includes(normalized)) return normalized;
  return null;
}

function extractKiroGptEffortLevel(body) {
  const cfg = captureThinking(body);
  if (cfg?.mode === "none") return "none";
  if (cfg?.mode === "level" && ["low", "medium", "high", "xhigh", "max"].includes(cfg.level)) {
    return cfg.level;
  }
  return null;
}

export function buildKiroAdditionalModelRequestFields(body, effortPath = "output_config", model, thinkingBudget) {
  if (effortPath === "reasoning") {
    const effort = extractKiroGptEffortLevel(body);
    return effort ? { reasoning: { effort } } : undefined;
  }

  const intent = captureThinking(body);
  let effort = extractKiroEffortLevel(body, model);
  let type = body?.thinking?.type;
  if (type === "disabled" || type === "between_tools" || intent?.mode === "none") {
    const caps = getCapabilitiesForModel("kiro", model);
    type = caps.thinkingOffType || (caps.thinkingCanDisable !== false ? "disabled" : undefined);
    if (type === "between_tools" && (effort === "xhigh" || effort === "max")) effort = "high";
  } else {
    const explicitDisplay = body?.thinking?.display ?? (intent?.includeThoughts !== undefined ? intent.display : undefined);
    const sonnet55 = typeof model === "string" && /(?:^|\/)claude-sonnet-5[.-]5(?:-|$)/i.test(model);
    // Sonnet 5.5 accepts adaptive, not the enabled/budget union arm. Keep
    // numeric intent in the prompt, including when it came from a route alias.
    if (sonnet55 && (thinkingBudget === undefined
      ? resolveKiroThinkingBudget(body, null, model) : thinkingBudget) !== null) {
      return {
        thinking: { type: "adaptive", ...(explicitDisplay ? { display: explicitDisplay } : {}) },
        ...(effort ? { output_config: { effort } } : {}),
      };
    }

    const explicitAdaptive = type === "adaptive" || type === "auto" || intent?.mode === "auto" || !!explicitDisplay;
    // Other Claude models retain their native effort, without synthesizing
    // an adaptive display from Chat effort alone (#6077). A client budget
    // never becomes an enabled union arm in additionalModelRequestFields.
    if (effort && !explicitAdaptive) return { output_config: { effort } };
    if (!intent?.mode || !explicitAdaptive) return undefined;
    type = "adaptive";
  }

  const display = type === "adaptive" ? body?.thinking?.display ?? intent?.display ?? "summarized" : undefined;
  if (!type && !effort) return undefined;
  return {
    ...(type ? { thinking: { type, ...(display ? { display } : {}) } } : {}),
    ...(effort ? { output_config: { effort } } : {}),
  };
}

export function resolveKiroEffortPath(model) {
  if (typeof model !== "string") return null;
  const normalized = model.toLowerCase().replace(/-/g, ".");
  if (/(?:^|[/.])gpt[/.]5[/.]6(?:[/.]|$)/.test(normalized)) {
    return "reasoning";
  }
  if (!normalized.includes("claude")) return null;
  const v = parseClaudeVersion(model);
  if (!v) return null;
  const { major, minor } = v;
  const dateSuffixMinor = minor !== null && minor >= 1000;
  // Kiro rejected additionalModelRequestFields on legacy 4.5 models in live smoke.
  // Default future Claude/Kiro models to supported so new model releases do not
  // need a code allowlist update.
  return major < 4 || (major === 4 && (minor === null || minor <= 5 || dateSuffixMinor))
    ? null
    : "output_config";
}

export function supportsKiroAdditionalModelRequestFields(model) {
  return resolveKiroEffortPath(model) !== null;
}

export function usesKiroNativeGptEffort(body, model) {
  return resolveKiroEffortPath(model) === "reasoning"
    && extractKiroGptEffortLevel(body) !== null;
}

export function buildKiroAdditionalModelRequestFieldsForModel(body, model, thinkingBudget) {
  const effortPath = resolveKiroEffortPath(model);
  if (!effortPath) return undefined;
  return buildKiroAdditionalModelRequestFields(body, effortPath, model, thinkingBudget);
}

/**
 * Detect whether an inbound request is asking for reasoning / thinking output.
 * Thin wrapper over resolveKiroThinkingBudget (single source of truth).
 *
 * @param {object} body OpenAI-shaped request body (post-translation)
 * @param {object} [headers] Original inbound HTTP headers (case-insensitive)
 * @param {string} [model] Model id the caller asked for (post-strip ok)
 * @returns {boolean}
 */
export function isThinkingEnabled(body, headers, model) {
  return resolveKiroThinkingBudget(body, headers, model) !== null;
}

/**
 * Detect whether a model id refers to a kitsunerouter synthetic agentic variant.
 * Agentic variants share the same upstream model as the base; the only
 * difference is the chunked-write system prompt this module injects.
 *
 * @param {string} model
 * @returns {boolean}
 */
export function isAgenticModel(model) {
  return typeof model === "string" && model.endsWith(KIRO_AGENTIC_SUFFIX);
}

/**
 * Strip the `-agentic` suffix from a model id, leaving the upstream-real id.
 *
 * @param {string} model
 * @returns {string}
 */
export function stripAgenticSuffix(model) {
  if (!isAgenticModel(model)) return model;
  return model.slice(0, -KIRO_AGENTIC_SUFFIX.length);
}

/**
 * Detect whether a model id is a kitsunerouter synthetic thinking variant
 * (e.g. `claude-sonnet-4.5-thinking`). Same upstream model as the base; the
 * only difference is `<thinking_mode>enabled</thinking_mode>` injection.
 *
 * Note: real Kiro thinking-capable variants exist (e.g. `kimi-k2-thinking` in
 * other providers), but for the `kr/` namespace there is no `-thinking`
 * model on Kiro upstream. Treat the suffix as a synthetic alias.
 *
 * @param {string} model Model id with `-agentic` already stripped
 * @returns {boolean}
 */
export function isThinkingModel(model) {
  return typeof model === "string" && model.endsWith(KIRO_THINKING_SUFFIX);
}

/**
 * Strip the `-thinking` suffix from a model id.
 *
 * @param {string} model
 * @returns {string}
 */
export function stripThinkingSuffix(model) {
  if (!isThinkingModel(model)) return model;
  return model.slice(0, -KIRO_THINKING_SUFFIX.length);
}

/**
 * Resolve a kitsunerouter model id to the real upstream Kiro model id, plus flags
 * describing which behaviours the suffixes implied.
 *
 *   resolveKiroModel("claude-sonnet-4.5-thinking-agentic")
 *     => { upstream: "claude-sonnet-4.5", agentic: true, thinking: true }
 *   resolveKiroModel("claude-sonnet-4.5-thinking")
 *     => { upstream: "claude-sonnet-4.5", agentic: false, thinking: true }
 *   resolveKiroModel("claude-sonnet-4.5-agentic")
 *     => { upstream: "claude-sonnet-4.5", agentic: true, thinking: false }
 *   resolveKiroModel("claude-sonnet-4.5")
 *     => { upstream: "claude-sonnet-4.5", agentic: false, thinking: false }
 *
 * @param {string} model
 * @returns {{ upstream: string, agentic: boolean, thinking: boolean }}
 */
export function resolveKiroModel(model) {
  let upstream = model;
  let agentic = false;
  let thinking = false;
  if (isAgenticModel(upstream)) {
    agentic = true;
    upstream = stripAgenticSuffix(upstream);
  }
  if (isThinkingModel(upstream)) {
    thinking = true;
    upstream = stripThinkingSuffix(upstream);
  }
  // Resolve synthetic flags before registry lookup: some registered aliases
  // already point at a bare GPT wire ID. Only fold Anthropic snapshots onto a
  // declared Kiro family/version, never guess the spelling of a custom model.
  if (typeof upstream === "string") {
    upstream = getModelUpstreamId("kiro", upstream);
    const version = /^(claude-(?:opus|sonnet|haiku))[.-](\d+)(?:[.-](\d{1,2}))?(?:-\d{8})?$/.exec(upstream);
    if (version) {
      const candidate = `${version[1]}-${version[2]}${version[3] ? `.${version[3]}` : ""}`;
      if (candidate !== upstream) {
        const declared = getModelUpstreamId("kiro", candidate);
        if (getProviderModels("kiro").some(entry => entry.id === declared)) upstream = declared;
      }
    }
  }
  return { upstream, agentic, thinking };
}

/**
 * Build the magic system-prompt prefix that turns Kiro reasoning on.
 * Same shape as CLIProxyAPIPlus.
 *
 * @param {number} [budget=KIRO_THINKING_BUDGET_DEFAULT]
 */
export function buildThinkingSystemPrefix(budget = KIRO_THINKING_BUDGET_DEFAULT) {
  const safeBudget = Math.max(1, Math.min(32000, Number(budget) || KIRO_THINKING_BUDGET_DEFAULT));
  return `<thinking_mode>enabled</thinking_mode>\n<max_thinking_length>${safeBudget}</max_thinking_length>`;
}

function pickHeader(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === "function") {
    return headers.get(name);
  }
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) {
      return headers[key];
    }
  }
  return undefined;
}

function containsThinkingModeTag(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  for (const msg of messages) {
    if (!msg) continue;
    if (msg.role !== "system" && msg.role !== "user") continue;
    const content = msg.content;
    if (typeof content === "string") {
      if (containsTagInText(content)) return true;
    } else if (Array.isArray(content)) {
      for (const part of content) {
        const text = part?.text;
        if (typeof text === "string" && containsTagInText(text)) return true;
      }
    }
  }
  if (typeof body?.system === "string" && containsTagInText(body.system)) return true;
  return false;
}

function containsTagInText(text) {
  if (!text) return false;
  if (!text.includes("<thinking_mode>")) return false;
  return text.includes("<thinking_mode>enabled</thinking_mode>")
    || text.includes("<thinking_mode>interleaved</thinking_mode>");
}
