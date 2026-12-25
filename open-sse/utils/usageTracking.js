/**
 * Token Usage Tracking - Extract, normalize, estimate and log token usage
 */

import { FORMATS } from "../translator/formats.js";
import { hasMeteredCounts } from "./incurredUsage.js";
import { ollamaUsage } from "../translator/concerns/ollamaUsage.js";
import { geminiUsageMetadata, getCacheCreationUsage, getOpenAICacheWriteUsage, hasInvalidUsageCounters, mergeClaudeUsage, mergeGeminiUsageMetadata, reportedUsageCost, toGeminiUsage, toOpenAIUsage } from "../translator/concerns/usage.js";
import { OPENAI_BLOCK, CLAUDE_BLOCK, RESPONSES_ITEM } from "../translator/schema/index.js";

// Legacy per-chunk usage console line; off by default (superseded by "📊 done")
const DEBUG_USAGE = process.env.LOG_USAGE_VERBOSE === "1";

// ANSI color codes
export const COLORS = {
  reset: "\x1b[0m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  cyan: "\x1b[36m"
};

const firstDefined = (...values) => values.find(value => value !== undefined);

// Get HH:MM:SS timestamp
function getTimeString() {
  return new Date().toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function filterUsageForFormat(usage, targetFormat) {
  if (!usage || typeof usage !== "object") return usage;

  // Helper to pick only defined fields from usage
  const pickFields = (fields) => {
    const filtered = {};
    for (const field of fields) {
      if (usage[field] !== undefined) {
        filtered[field] = usage[field];
      }
    }
    return filtered;
  };

  // Define allowed fields for each format
  const formatFields = {
    [FORMATS.CLAUDE]: [
      'input_tokens', 'output_tokens', 
      'cache_read_input_tokens', 'cache_creation_input_tokens', 'cache_creation',
      'output_tokens_details', 'estimated'
    ],
    [FORMATS.GEMINI]: [
      'promptTokenCount', 'candidatesTokenCount', 'totalTokenCount',
      'cachedContentTokenCount', 'thoughtsTokenCount', 'toolUsePromptTokenCount',
      'estimated'
    ],
    [FORMATS.OPENAI_RESPONSES]: [
      'input_tokens', 'output_tokens', 'total_tokens',
      'input_tokens_details', 'output_tokens_details',
      'cache_write_invalid', 'estimated'
    ],
    // OpenAI format (default for OPENAI, CODEX, KIRO, etc.)
    default: [
      'prompt_tokens', 'completion_tokens', 'total_tokens',
      'cached_tokens', 'reasoning_tokens',
      'prompt_tokens_details', 'completion_tokens_details',
      'cache_write_invalid', 'estimated'
    ]
  };

  // Get fields for target format
  let fields = formatFields[targetFormat];
  
  // Use same fields for similar formats
  if (targetFormat === FORMATS.GEMINI_CLI || targetFormat === FORMATS.ANTIGRAVITY || targetFormat === FORMATS.VERTEX) {
    fields = formatFields[FORMATS.GEMINI];
  } else if (targetFormat === FORMATS.OPENAI_RESPONSE) {
    fields = formatFields[FORMATS.OPENAI_RESPONSES];
  } else if (!fields) {
    fields = formatFields.default;
  }

  const filtered = pickFields(fields);
  if (targetFormat === FORMATS.CLAUDE && usage.token_counts_partial === true) {
    filtered.token_counts_partial = true;
    if (usage.total_tokens !== undefined) filtered.total_tokens = usage.total_tokens;
  }
  if (hasInvalidUsageCounters(usage)) filtered.usage_invalid = true;
  // Claude's native cache counters are separate from input_tokens. OpenAI
  // clients receive those counters as details, without replacing their own split.
  if (fields === formatFields.default) {
    const cost = reportedUsageCost(usage);
    if (cost !== undefined) filtered.cost = cost;
    const cacheRead = usage.cache_read_input_tokens;
    const creation = getCacheCreationUsage(usage);
    const cacheCreation = creation?.total;
    if (cacheRead > 0 || creation) {
      const details = { ...(filtered.prompt_tokens_details || {}) };
      if (cacheRead > 0 && details.cached_tokens === undefined) details.cached_tokens = cacheRead;
      if (cacheCreation > 0 && details.cache_creation_tokens === undefined) details.cache_creation_tokens = cacheCreation;
      if (creation?.fiveMinute !== undefined && details.cache_creation_5m_tokens === undefined) details.cache_creation_5m_tokens = creation.fiveMinute;
      if (creation?.oneHour !== undefined && details.cache_creation_1h_tokens === undefined) details.cache_creation_1h_tokens = creation.oneHour;
      filtered.prompt_tokens_details = details;
    }
  }
  if (fields === formatFields.default || fields === formatFields[FORMATS.OPENAI_RESPONSES]) {
    const writes = getOpenAICacheWriteUsage(usage);
    if (writes) {
      const key = fields === formatFields.default ? "prompt_tokens_details" : "input_tokens_details";
      const details = { ...(filtered[key] || {}) };
      details.cache_write_tokens = writes.total;
      if (writes.thirtyMinute !== undefined || writes.twelveHour !== undefined) {
        details.cache_write_tokens_details = {
          ...(writes.thirtyMinute === undefined ? {} : { ttl_30m_tokens: writes.thirtyMinute }),
          ...(writes.twelveHour === undefined ? {} : { ttl_12h_tokens: writes.twelveHour }),
        };
      }
      filtered[key] = details;
      if (writes.invalid) filtered.cache_write_invalid = true;
    }
  }
  return filtered;
}

// A provider may supply only an aggregate (or an input subtotal plus the
// aggregate). A matching input-only embedding report is still complete.
function unreportedSplit(prompt, completion, total) {
  return total !== undefined && (prompt === undefined || (completion === undefined && Number(total) !== Number(prompt)));
}

function preserveOpenAICacheWrites(result, raw, responses) {
  const writes = getOpenAICacheWriteUsage(raw, responses);
  if (!writes) return null;
  result.cache_write_tokens = writes.total;
  if (writes.thirtyMinute !== undefined) result.cache_write_30m_tokens = writes.thirtyMinute;
  if (writes.twelveHour !== undefined) result.cache_write_12h_tokens = writes.twelveHour;
  if (writes.invalid) result.cache_write_invalid = true;
  return writes;
}

/**
 * Normalize usage object - ensure all values are valid numbers
 */
export function normalizeUsage(usage, responses = false) {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return null;

  const normalized = {};
  const cost = reportedUsageCost(usage);
  if (cost !== undefined) normalized.cost = cost;
  if (usage.estimated === true) normalized.estimated = true;
  if (usage.token_counts_partial === true) normalized.token_counts_partial = true;
  if (hasInvalidUsageCounters(usage)) normalized.usage_invalid = true;
  const assignNumber = (key, value) => {
    if (value === undefined) return;
    if (value === null) { normalized[key] = null; return; }
    const numeric = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
    normalized[key] = Number.isFinite(numeric) ? numeric : null;
  };

  assignNumber("prompt_tokens", responses ? firstDefined(usage.input_tokens, usage.prompt_tokens) : firstDefined(usage.prompt_tokens, usage.input_tokens));
  assignNumber("completion_tokens", responses ? firstDefined(usage.output_tokens, usage.completion_tokens) : firstDefined(usage.completion_tokens, usage.output_tokens));
  assignNumber("total_tokens", usage.total_tokens);
  if (normalized.prompt_tokens === undefined) assignNumber("tool_use_prompt_token_count", usage.tool_use_prompt_token_count);
  if (unreportedSplit(normalized.prompt_tokens, normalized.completion_tokens, normalized.total_tokens)) {
    normalized.token_counts_partial = true;
  }
  assignNumber("cache_read_input_tokens", usage?.cache_read_input_tokens);
  assignNumber("cache_creation_input_tokens", usage?.cache_creation_input_tokens);
  const creation = getCacheCreationUsage(usage, responses);
  if (creation) {
    // Do not promote inclusive Chat details into Claude's exclusive discriminator.
    if (usage.cache_creation !== undefined || usage.cache_creation_input_tokens !== undefined) {
      assignNumber("cache_creation_input_tokens", creation.total);
    }
    assignNumber("cache_creation_5m_tokens", creation.fiveMinute);
    assignNumber("cache_creation_1h_tokens", creation.oneHour);
    if (creation.invalid) normalized.usage_invalid = true;
  }
  const inputDetails = responses ? usage.input_tokens_details : usage.prompt_tokens_details;
  const outputDetails = responses ? usage.output_tokens_details : usage.completion_tokens_details;
  const alternativeInput = responses ? usage.prompt_tokens_details : usage.input_tokens_details;
  const alternativeOutput = responses ? usage.completion_tokens_details : usage.output_tokens_details;
  assignNumber("cached_tokens", firstDefined(inputDetails?.cached_tokens, alternativeInput?.cached_tokens, usage.prompt_cache_hit_tokens, usage.cached_tokens));
  assignNumber("reasoning_tokens", firstDefined(usage.output_tokens_details?.thinking_tokens, outputDetails?.reasoning_tokens,
    alternativeOutput?.reasoning_tokens, usage.reasoning_tokens));
  assignNumber("prompt_cache_hit_tokens", usage?.prompt_cache_hit_tokens);
  assignNumber("prompt_cache_miss_tokens", usage?.prompt_cache_miss_tokens);
  preserveOpenAICacheWrites(normalized, usage, responses);

  // Preserve nested details objects for OpenAI format forwarding
  const input = inputDetails ?? alternativeInput;
  if (input && typeof input === "object" && !Array.isArray(input)) normalized.prompt_tokens_details = input;
  if (usage.completion_tokens_details && typeof usage.completion_tokens_details === "object" && !Array.isArray(usage.completion_tokens_details)
      && !responses && usage.output_tokens_details?.thinking_tokens === undefined) {
    normalized.completion_tokens_details = usage.completion_tokens_details;
  } else if (normalized.reasoning_tokens !== undefined) {
    normalized.completion_tokens_details = { reasoning_tokens: normalized.reasoning_tokens };
  }
  if (Object.keys(normalized).length === 0) return null;
  return normalized;
}

/**
 * Canonicalize usage into ONE storage/cost convention so token counts and cost
 * are consistent across providers:
 *   prompt_tokens               = total input INCLUDING cache read + cache creation
 *   cached_tokens               = cache-read portion (subset of prompt_tokens)
 *   cache_creation_input_tokens = legacy/Anthropic writes (subset of prompt_tokens)
 *   cache_write_tokens, cache_write_30m_tokens, cache_write_12h_tokens = OpenAI writes
 *   completion_tokens, reasoning_tokens, total_tokens
 *
 * Discriminator: Claude reports cache_read_input_tokens with a prompt that
 * EXCLUDES cache, so we fold cache into prompt. OpenAI/Gemini report
 * cached_tokens already counted inside prompt, so we pass through. Idempotent:
 * once folded the output carries cached_tokens (not cache_read_input_tokens),
 * so re-running takes the passthrough branch and does not double-add.
 *
 * @param {object} usage - a normalizeUsage()-shaped object
 * @returns {object|null} canonical token object, or null for invalid input
 */
export function canonicalizeUsage(usage) {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return null;
  const cost = reportedUsageCost(usage);
  if (cost !== undefined && (usage.token_counts_missing === true ||
    (usage.prompt_tokens === undefined && usage.input_tokens === undefined &&
      usage.completion_tokens === undefined && usage.output_tokens === undefined &&
      usage.total_tokens === undefined && !hasMeteredCounts(usage) && !usage.token_counts_partial && !hasInvalidUsageCounters(usage)))) {
    // The provider reported an amount but no measured counts for a tariff quote.
    return { cost, token_counts_missing: true };
  }

  const num = value => value === undefined ? 0 : value !== null && Number.isFinite(Number(value)) ? Number(value) : null;
  const sum = (...values) => values.every(value => value !== null) ? values.reduce((total, value) => total + value, 0) : null;
  const observedPrompt = firstDefined(usage.prompt_tokens, usage.input_tokens);
  const observedCompletion = firstDefined(usage.completion_tokens, usage.output_tokens);
  const incomplete = (observedPrompt === undefined && (observedCompletion !== undefined || hasMeteredCounts(usage)))
    || unreportedSplit(observedPrompt, observedCompletion, usage.total_tokens);
  const completion = num(observedCompletion);
  const reasoning = num(firstDefined(usage.reasoning_tokens, usage.output_tokens_details?.thinking_tokens,
    usage.completion_tokens_details?.reasoning_tokens, usage.output_tokens_details?.reasoning_tokens));
  // Fall back to the nested prompt_tokens_details.cache_creation_tokens shape
  // (buildUsage()'s OpenAI-forwarding format) when the top-level field is
  // absent, so callers that pass a buildUsage() object through don't silently
  // drop cache_creation.
  const creation = getCacheCreationUsage(usage);
  const cacheCreation = creation ? creation.total : 0;
  const writes = getOpenAICacheWriteUsage(usage);

  let prompt = num(observedPrompt);
  let cached;

  // Claude path: prompt excludes cache; cache_read_input_tokens and/or
  // cache_creation_input_tokens are separate. A cache-miss "first write" only
  // carries cache_creation_input_tokens (no cache_read_input_tokens yet), so
  // check both fields — otherwise a first-write request falls through to the
  // OpenAI passthrough branch below and cache_creation never gets folded in.
  // Guard on the absence of `cached_tokens`: our own canonical output always
  // sets that key (even to 0), so re-running canonicalizeUsage on an already-
  // folded result takes the passthrough branch instead of folding again.
  if (!writes && usage.cached_tokens === undefined &&
      (usage.cache_read_input_tokens !== undefined || usage.cache_creation_input_tokens !== undefined || usage.cache_creation !== undefined)) {
    cached = num(usage.cache_read_input_tokens);
    prompt = sum(prompt, cached, cacheCreation);
  } else {
    // OpenAI/Gemini path (or already-canonical input): prompt already includes cached_tokens.
    // Mirror the cacheCreation fallback above: buildUsage() only ever emits the
    // nested prompt_tokens_details.cached_tokens shape, so without this the
    // cache-read count is silently dropped on every buildUsage()-derived usage.
    cached = num(firstDefined(usage.cached_tokens, usage.prompt_tokens_details?.cached_tokens,
      usage.input_tokens_details?.cached_tokens, usage.prompt_cache_hit_tokens));
  }

  const result = {
    prompt_tokens: prompt,
    completion_tokens: completion,
    // Recompute rather than pass through: when the fold branch ran above,
    // an upstream total_tokens (cache-exclusive) would otherwise be stale.
    total_tokens: sum(prompt, completion),
    cached_tokens: cached,
    cache_creation_input_tokens: cacheCreation,
  };
  if (incomplete || usage.token_counts_partial === true) {
    // A measured subtotal is not evidence that a missing component was free.
    if (observedPrompt === undefined) {
      delete result.prompt_tokens;
      if (usage.tool_use_prompt_token_count !== undefined) result.tool_use_prompt_token_count = num(usage.tool_use_prompt_token_count);
    }
    if (!creation) delete result.cache_creation_input_tokens;
    if ((!creation || observedPrompt === undefined) && usage.cached_tokens === undefined && usage.cache_read_input_tokens === undefined
        && usage.prompt_tokens_details?.cached_tokens === undefined && usage.input_tokens_details?.cached_tokens === undefined
        && usage.prompt_cache_hit_tokens === undefined) delete result.cached_tokens;
    if (observedCompletion === undefined) delete result.completion_tokens;
    if (usage.total_tokens === undefined) delete result.total_tokens;
    else result.total_tokens = num(usage.total_tokens);
    result.token_counts_partial = true;
  }
  if (cost !== undefined) result.cost = cost;
  if (usage.estimated === true) result.estimated = true;
  if (creation?.fiveMinute !== undefined) result.cache_creation_5m_tokens = creation.fiveMinute;
  if (creation?.oneHour !== undefined) result.cache_creation_1h_tokens = creation.oneHour;
  preserveOpenAICacheWrites(result, usage);
  if (reasoning !== 0 || usage.reasoning_tokens === 0 || usage.output_tokens_details?.thinking_tokens === 0) result.reasoning_tokens = reasoning;
  if (hasInvalidUsageCounters(usage) || creation?.invalid || hasInvalidUsageCounters(result)) result.usage_invalid = true;
  return result;
}

/**
 * Check if usage has valid token data
 * Valid = has at least one token field with value > 0
 * Invalid = empty object {}, null, undefined, no token fields, or all zeros
 */
export function hasValidUsage(usage) {
  if (!usage || typeof usage !== "object") return false;

  // Check for any known token field with value > 0
  const tokenFields = [
    "prompt_tokens", "completion_tokens", "total_tokens",  // OpenAI
    "input_tokens", "output_tokens",                        // Claude
    "promptTokenCount", "candidatesTokenCount"              // Gemini
  ];

  for (const field of tokenFields) {
    if (typeof usage[field] === "number" && usage[field] > 0) {
      return true;
    }
  }

  return false;
}

// Native Messages snapshots carry exclusive input. Folding a cumulative
// delta before combining it with message_start would double-charge cache.
const nativeClaudeUsage = new WeakMap();
function claudeSnapshot(previous, raw) {
  const before = nativeClaudeUsage.get(previous);
  const merged = mergeClaudeUsage(before, raw);
  const normalized = normalizeUsage(merged);
  if (!normalized) return previous || null;
  if (previous?.cost !== undefined && normalized.cost === undefined) normalized.cost = previous.cost;
  nativeClaudeUsage.set(normalized, merged);
  return normalized;
}

function observedUsage(raw, responses) {
  const result = normalizeUsage(raw, responses);
  if (!result) return null;
  // Chat and Responses use inclusive prompts even when a compatible host
  // reports a flat Claude-shaped cache split. Native Messages does not.
  if ((responses || raw.prompt_tokens !== undefined) && result.cached_tokens === undefined) {
    if (result.cache_read_input_tokens !== undefined) result.cached_tokens = result.cache_read_input_tokens;
    else if (result.cache_creation_input_tokens !== undefined && result.prompt_tokens !== undefined) result.cached_tokens = 0;
  }
  const { prompt_tokens: input, completion_tokens: output, total_tokens: total } = result;
  if (input === undefined && output === undefined && total === undefined) {
    if (hasMeteredCounts(result)) result.token_counts_partial = true;
  } else if (input === undefined || (output === undefined && total !== input)) {
    result.token_counts_partial = true;
  }
  if (result.cached_tokens !== undefined && !result.prompt_tokens_details) result.prompt_tokens_details = { cached_tokens: result.cached_tokens };
  return result;
}

/** Extract usage only from protocol-owned envelopes. */
export function extractUsage(chunk) {
  if (!chunk || typeof chunk !== "object") return null;
  if (chunk.type === "message_start" && chunk.message?.usage) return claudeSnapshot(null, chunk.message.usage);
  if (chunk.type === "message_delta" && chunk.usage) return claudeSnapshot(null, chunk.usage);

  // Use the native dialect's primary counters before legacy aliases, even
  // when the primary value is zero. An absent output is not a zero output.
  if (chunk.response?.usage) {
    const usage = observedUsage(chunk.response.usage, true);
    if (usage) return usage;
  }
  const raw = chunk.usage ?? chunk.error?.usage ?? chunk.response?.error?.usage;
  if (raw && (raw.prompt_tokens !== undefined || raw.input_tokens !== undefined || raw.completion_tokens !== undefined
      || raw.output_tokens !== undefined || raw.total_tokens !== undefined || raw.usage_invalid === true
      || raw.token_counts_partial === true || hasMeteredCounts(raw))) {
    return observedUsage(raw, chunk.object === "response");
  }
  // Groq reports stream usage under x_groq.usage on the finish frame, also
  // when the client did not request stream_options.include_usage.
  const cost = reportedUsageCost(raw);
  const groq = chunk.x_groq?.usage ?? chunk.response?.x_groq?.usage;
  if (groq && typeof groq === "object" && !Array.isArray(groq)) {
    const usage = extractUsage({ usage: groq });
    if (usage) return cost === undefined ? usage : { ...usage, cost };
  }
  if (cost !== undefined) return { cost };

  // Gemini format (Antigravity)
  // Antigravity wraps usageMetadata inside response: { response: { usageMetadata: {...} } }
  const usageMeta = geminiUsageMetadata(chunk) || geminiUsageMetadata(chunk.response);
  if (usageMeta) {
    return normalizeUsage(toOpenAIUsage(usageMeta, "gemini"));
  }

  // Ollama NDJSON format (raw from provider, before translation)
  // Ollama sends: {"model":"...","done":true,"prompt_eval_count":N,"eval_count":M}
  if (chunk.done === true || chunk.error) return normalizeUsage(ollamaUsage(chunk));

  return null;
}

// Field-wise max-merge of two usage objects. Anthropic splits usage across
// events: message_start has real input+cache (output is a placeholder 1),
// message_delta has the real cumulative output (input/cache absent). Max keeps
// the meaningful value from each without clobbering. Idempotent for other
// providers that emit a single complete usage object.
export function mergeUsage(prev, next) {
  if (!prev) return next || null;
  if (!next) return prev;
  const merged = { ...prev };
  for (const [k, v] of Object.entries(next)) {
    if (k === "cost") {
      // A later final report can correct an earlier amount, including to zero.
      if (reportedUsageCost(next) !== undefined) merged.cost = v;
    } else if (k === "cache_write_invalid" || k === "usage_invalid" || k === "estimated") {
      if (v === true) merged[k] = true;
    } else if (v === null && ["cache_write_tokens", "cache_write_30m_tokens", "cache_write_12h_tokens", "ttl_30m_tokens", "ttl_12h_tokens"].includes(k)) {
      merged[k] = null;
      // Preserve unknown native counts; never coerce them to a real zero.
    } else if (typeof v === "number" && Number.isFinite(v)) {
      // typeof NaN === "number" — guard so a malformed chunk cannot poison max.
      merged[k] = Math.max(typeof merged[k] === "number" ? merged[k] : 0, v);
    } else if (v && typeof v === "object") {
      merged[k] = Array.isArray(v) ? v : mergeUsage(merged[k], v);
    }
  }
  return merged;
}

// Keep only the native snapshot associated with this live accounting object.
// Inferred candidates and folded tool input cannot be unambiguously reversed
// when a later frame supplies the missing counters. Never serialize this state.
const nativeGeminiUsage = new WeakMap();

function completeUsageReport(raw) {
  return raw && (raw.prompt_tokens !== undefined || raw.input_tokens !== undefined)
    && (raw.completion_tokens !== undefined || raw.output_tokens !== undefined);
}

// Complete upstream snapshots replace earlier estimates and partial counters.
// Split usage (such as Claude's message_start/message_delta) stays cumulative.
export function mergeUsageSnapshot(previous, chunk, extracted) {
  if (chunk?.type === "message_delta" && chunk.usage) return claudeSnapshot(previous, chunk.usage);
  if (extracted === undefined) extracted = extractUsage(chunk);
  if (!extracted) return previous;
  if (chunk?.type === "message_start" && chunk.message?.usage) return extracted;
  const googleUsage = geminiUsageMetadata(chunk) || geminiUsageMetadata(chunk?.response);
  if (googleUsage && !chunk?.usage && !chunk?.response?.usage && !chunk?.x_groq?.usage) {
    const before = previous && (nativeGeminiUsage.get(previous) || toGeminiUsage(previous));
    const merged = mergeGeminiUsageMetadata(before, googleUsage);
    if (merged === before) return previous;
    const usage = before ? normalizeUsage(toOpenAIUsage(merged, "gemini")) : extracted;
    if (usage.cost === undefined && previous?.cost !== undefined) usage.cost = previous.cost;
    nativeGeminiUsage.set(usage, merged);
    return usage;
  }
  const complete = completeUsageReport(chunk?.response?.usage) || completeUsageReport(chunk?.usage)
    || completeUsageReport(chunk?.x_groq?.usage) || completeUsageReport(chunk?.response?.x_groq?.usage);
  const supersedesEstimate = previous?.estimated === true && extracted.estimated !== true && extracted.token_counts_partial === true;
  if (complete || supersedesEstimate) {
    return previous?.cost === undefined || extracted.cost !== undefined ? extracted : { ...extracted, cost: previous.cost };
  }
  const merged = mergeUsage(previous, extracted);
  // Input and output can arrive in different frames, including a final
  // measured zero. Only clear an inferred partial after both legs arrive.
  if (merged?.token_counts_partial && merged.prompt_tokens != null && merged.completion_tokens != null &&
      previous && (previous.prompt_tokens === undefined || previous.completion_tokens === undefined) &&
      !chunk?.usage?.token_counts_partial && !chunk?.response?.usage?.token_counts_partial &&
      (merged.total_tokens === undefined || merged.total_tokens === merged.prompt_tokens + merged.completion_tokens)) {
    delete merged.token_counts_partial;
  }
  return merged;
}

const ENCODED_MEDIA_TYPES = new Set([
  OPENAI_BLOCK.IMAGE_URL, OPENAI_BLOCK.IMAGE, OPENAI_BLOCK.FILE,
  OPENAI_BLOCK.INPUT_AUDIO, OPENAI_BLOCK.AUDIO_URL, OPENAI_BLOCK.INPUT_VIDEO, OPENAI_BLOCK.VIDEO_URL,
  CLAUDE_BLOCK.DOCUMENT, RESPONSES_ITEM.INPUT_IMAGE, RESPONSES_ITEM.INPUT_FILE,
]);
const LITERAL_JSON_FIELDS = new Set([
  "tools", "parameters", "input_schema", "args", "arguments", "json", "response",
  "schema", "responseSchema", "responseJsonSchema",
]);
const PAYLOAD_FIELDS = new Set([
  "data", "bytes", "url", "file_data", "fileUri", "file_uri", "image_url", "image", "audio_url", "video_url",
]);
const MEDIA_CONTAINERS = new Set([
  "source", "file", "image_url", "audio_url", "video_url", "input_audio", "input_video",
  "inlineData", "inline_data", "fileData", "file_data",
]);

// Match the length of a JSON string, including delimiters, without materializing
// an escaped copy of long instructions, file text or tool argument strings.
const JSON_ESCAPE = /["\\\u0000-\u001f\ud800-\udfff]/;
// Index by the ASCII character, once. Newline-heavy tool logs take this path.
const escapeExtra = new Uint8Array(128);
escapeExtra.fill(5, 0, 32);
for (const code of [8, 9, 10, 12, 13, 34, 92]) escapeExtra[code] = 1;
function quotedLength(text) {
  let length = text.length + 2;
  if (!JSON_ESCAPE.test(text)) return length;
  let i = 0;
  // Scan four ASCII codes per bounds check. On the first non-ASCII group,
  // resume at its beginning so a UTF-16 pair is never split across loops.
  for (; i + 3 < text.length; i += 4) {
    const a = text.charCodeAt(i), b = text.charCodeAt(i + 1);
    const c = text.charCodeAt(i + 2), d = text.charCodeAt(i + 3);
    if ((a | b | c | d) >= 128) break;
    length += escapeExtra[a] + escapeExtra[b] + escapeExtra[c] + escapeExtra[d];
  }
  for (; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 128) length += escapeExtra[code];
    else if (code >= 0xd800 && code <= 0xdfff) {
      const next = text.charCodeAt(i + 1);
      if (code < 0xdc00 && next >= 0xdc00 && next <= 0xdfff) i++;
      else length += 5; // JSON escapes lone surrogates as six characters.
    }
  }
  return length;
}

// Count the projected JSON structure directly. Unlike a replacer WeakSet,
// literal-vs-media scope belongs to the current path, not object identity.
function projectedLength(value, literal = false, container = false) {
  if (value === null) return 4;
  switch (typeof value) {
    case "string": return quotedLength(value);
    case "boolean": return value ? 4 : 5;
    case "number": return Number.isFinite(value) ? String(value).length : 4;
    case "object": break;
    case "bigint": throw new TypeError("Invalid JSON counter input");
    default: return 0;
  }
  if (Array.isArray(value)) {
    let length = 2 + Math.max(0, value.length - 1);
    for (let i = 0; i < value.length; i++) length += projectedLength(value[i], literal) || 4;
    return length;
  }
  const media = !literal && !(value.type === CLAUDE_BLOCK.DOCUMENT && value.source?.type === "text") &&
    (ENCODED_MEDIA_TYPES.has(value.type) || value.inlineData || value.inline_data || value.fileData || value.file_data ||
      (value.format && value.source?.bytes));
  let length = 2;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    const item = value[key];
    let count;
    if ((media || container) && typeof item === "string" && PAYLOAD_FIELDS.has(key)) {
      count = 2; // Empty quoted payload; preserve structural and MIME overhead.
    } else if (item && typeof item === "object") {
      const toolInput = key === "input" && (value.type === CLAUDE_BLOCK.TOOL_USE ||
        value.type === CLAUDE_BLOCK.SERVER_TOOL_USE || value.toolUseId !== undefined);
      count = projectedLength(item, literal || toolInput || LITERAL_JSON_FIELDS.has(key), media && MEDIA_CONTAINERS.has(key));
    } else {
      count = projectedLength(item);
    }
    if (count) length += (length > 2 ? 1 : 0) + quotedLength(key) + 1 + count;
  }
  return length;
}

/** Estimated text/structure only; visual and audio charges remain unmeasured. */
export function estimateInputTokens(body) {
  if (!body || typeof body !== "object") return 0;
  try { return Math.ceil(projectedLength(body) / 4); }
  catch { return 0; } // Non-JSON or cyclic values from direct adapter callers.
}

/**
 * Estimate output tokens from content length
 */
export function estimateOutputTokens(contentLength) {
  if (!contentLength || contentLength <= 0) return 0;
  return Math.max(1, Math.floor(contentLength / 4));
}

/**
 * Format usage object based on target format
 * @param {number} inputTokens - Input/prompt tokens
 * @param {number} outputTokens - Output/completion tokens
 * @param {string} targetFormat - Target format from FORMATS
 */
export function formatUsage(inputTokens, outputTokens, targetFormat) {
  // Claude format uses input_tokens/output_tokens
  if (targetFormat === FORMATS.CLAUDE) {
    return { input_tokens: inputTokens, output_tokens: outputTokens, estimated: true };
  }

  // Default: OpenAI format (works for openai, gemini, responses, etc.)
  return {
    prompt_tokens: inputTokens,
    completion_tokens: outputTokens,
    total_tokens: inputTokens + outputTokens,
    estimated: true
  };
}

/**
 * Estimate full usage when provider doesn't return it
 * @param {object} body - Request body for input token estimation
 * @param {number} contentLength - Content length for output token estimation
 * @param {string} targetFormat - Target format from FORMATS constant
 */
export function estimateUsage(body, contentLength, targetFormat = FORMATS.OPENAI) {
  return formatUsage(
    estimateInputTokens(body),
    estimateOutputTokens(contentLength),
    targetFormat
  );
}

/**
 * Log usage with cache info (green color)
 */
export function logUsage(provider, usage, model = null, connectionId = null, apiKey = null) {
  if (!usage || typeof usage !== "object") return;

  // Console output moved to the unified "📊 done" line (streamingHandler). Kept as
  // a no-op hook so callers stay unchanged; usage persistence happens via saveUsageStats.
  if (!DEBUG_USAGE) return;

  const p = provider?.toUpperCase() || "UNKNOWN";

  // Support both formats:
  // - OpenAI: prompt_tokens, completion_tokens
  // - Claude: input_tokens, output_tokens
  const inTokens = usage?.prompt_tokens ?? usage?.input_tokens ?? 0;
  const outTokens = usage?.completion_tokens ?? usage?.output_tokens ?? 0;
  const accountPrefix = connectionId ? connectionId.slice(0, 8) + "..." : "unknown";

  let msg = `[${getTimeString()}] 📊 ${COLORS.green}[USAGE] ${p} | in=${inTokens} | out=${outTokens} | account=${accountPrefix}${COLORS.reset}`;

  // Add estimated flag if present
  if (usage.estimated) {
    msg += ` ${COLORS.yellow}(estimated)${COLORS.reset}`;
  }

  // Add cache info if present (unified from different formats)
  const cacheRead = usage.cache_read_input_tokens || usage.cached_tokens || usage.prompt_tokens_details?.cached_tokens;
  if (cacheRead) msg += ` | cache_read=${cacheRead}`;

  const cacheCreation = usage.cache_creation_input_tokens;
  if (cacheCreation) msg += ` | cache_create=${cacheCreation}`;

  const reasoning = usage.reasoning_tokens;
  if (reasoning) msg += ` | reasoning=${reasoning}`;

  console.log(msg);
}
