const firstDefined = (...values) => values.find(value => value !== undefined);
const validCount = value => (typeof value === "number" || typeof value === "string" && /^\d+$/.test(value.trim()))
  && Number.isSafeInteger(Number(value)) && Number(value) >= 0;
const usageObject = value => value && typeof value === "object" && !Array.isArray(value) ? value : null;
export const optionalCount = value => value === undefined ? undefined : validCount(value) ? Number(value) : null;
const geminiCount = (camel, snake) => camel ?? snake ?? undefined;
const geminiCounters = [
  ["promptTokenCount", "prompt_token_count"],
  ["candidatesTokenCount", "candidates_token_count"],
  ["totalTokenCount", "total_token_count"],
  ["thoughtsTokenCount", "thoughts_token_count"],
  ["cachedContentTokenCount", "cached_content_token_count"],
  ["toolUsePromptTokenCount", "tool_use_prompt_token_count"],
];

export function geminiUsageMetadata(chunk) {
  const primary = usageObject(chunk?.usageMetadata);
  const alternate = usageObject(chunk?.usage_metadata);
  const early = usageObject(chunk?.cpaUsageMetadata) || usageObject(chunk?.cpa_usage_metadata);
  const fallback = alternate && early ? mergeGeminiUsageMetadata(early, alternate) : alternate || early;
  return primary && fallback ? mergeGeminiUsageMetadata(fallback, primary) : primary || fallback;
}

function normalizeGeminiCounters(metadata) {
  let result = metadata;
  for (const [key, alias] of geminiCounters) {
    if (metadata[key] !== null && metadata[alias] === undefined) continue;
    if (result === metadata) result = { ...metadata };
    const count = geminiCount(metadata[key], metadata[alias]);
    if (count === undefined) delete result[key];
    else result[key] = count;
    delete result[alias];
  }
  return result;
}

export function hasCompleteGeminiUsage(metadata) {
  return Boolean(metadata && metadata.token_counts_partial !== true && validCount(metadata.promptTokenCount ?? metadata.prompt_token_count) &&
    (validCount(metadata.candidatesTokenCount ?? metadata.candidates_token_count) ||
      validCount(metadata.totalTokenCount ?? metadata.total_token_count)));
}

// Google usage is a sequence of cumulative snapshots, not deltas. Merge before
// folding thoughts or inferring candidates: doing either separately on each
// frame would count a late reasoning breakdown twice or erase earlier input.
export function mergeGeminiUsageMetadata(previous, current) {
  if (!current) return previous;
  const next = normalizeGeminiCounters(current);
  if (!previous || previous === current) return next;
  const before = normalizeGeminiCounters(previous);
  if (!Object.keys(next).length) return before;
  if (Boolean(before.estimated) !== Boolean(next.estimated)) {
    // An estimate and a measurement are not complementary pieces of a report.
    // Even a measured total alone supersedes a previously guessed split.
    const measured = before.estimated ? next : before;
    if (geminiCounters.some(([key]) => validCount(measured[key]))) {
      const cost = reportedUsageCost(next) ?? reportedUsageCost(before);
      return cost === undefined || measured.cost === cost ? measured : { ...measured, cost };
    }
  }
  const zeroSnapshot = (next.totalTokenCount !== undefined || hasCompleteGeminiUsage(next)) &&
    geminiCounters.every(([key]) => next[key] === undefined || validCount(next[key]) && Number(next[key]) === 0);
  if (zeroSnapshot && !before.estimated && !next.usage_invalid &&
      geminiCounters.some(([key]) => validCount(before[key]) && Number(before[key]) > 0)) {
    return reportedUsageCost(next) === undefined ? before : { ...before, cost: next.cost };
  }
  const merged = { ...before, ...next };
  const cost = reportedUsageCost(next) ?? reportedUsageCost(before);
  if (cost !== undefined) merged.cost = cost;
  else delete merged.cost;
  if (before.token_counts_partial && !next.token_counts_partial && validCount(merged.promptTokenCount) &&
      validCount(merged.candidatesTokenCount)) delete merged.token_counts_partial;
  if (before.usage_invalid || geminiCounters.some(([key]) => before[key] !== undefined && !validCount(before[key]))) {
    merged.usage_invalid = true;
  }
  if (merged.totalTokenCount !== undefined && merged.promptTokenCount !== undefined && merged.candidatesTokenCount !== undefined &&
      geminiCounters.every(([key]) => merged[key] === undefined || validCount(merged[key]))) {
    const sum = Number(merged.promptTokenCount) + Number(merged.toolUsePromptTokenCount ?? 0) +
      Number(merged.candidatesTokenCount) + Number(merged.thoughtsTokenCount ?? 0);
    if (sum !== Number(merged.totalTokenCount)) {
      // A new total supersedes a stale candidate count. Conversely, a change
      // to the components can make a previously reported total obsolete.
      if (next.totalTokenCount !== undefined && next.candidatesTokenCount === undefined) delete merged.candidatesTokenCount;
      else if (next.totalTokenCount === undefined && (next.promptTokenCount !== undefined || next.candidatesTokenCount !== undefined ||
          next.thoughtsTokenCount !== undefined || next.toolUsePromptTokenCount !== undefined)) delete merged.totalTokenCount;
    }
  }
  return merged;
}

// Some Chat providers return an explicit charge. Keep this independent of the
// token counters and the router's tariff estimate. A reported zero is valid.
export function reportedUsageCost(usage) {
  const cost = usage?.cost;
  return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

// Inspect only documented accounting fields, never arbitrary response/tool payloads.
// Run before normalizers/optional-detail builders can omit malformed counters.
export function hasInvalidUsageCounters(raw, kind) {
  if (!raw || typeof raw !== "object") return false;
  if (raw.usage_invalid === true) return true;
  const thinking = raw.output_tokens_details?.thinking_tokens;
  if (validCount(thinking) && validCount(raw.output_tokens) && Number(thinking) > Number(raw.output_tokens)) return true;
  const values = [raw.prompt_tokens, raw.input_tokens, raw.completion_tokens, raw.output_tokens, raw.total_tokens,
    raw.cached_tokens, raw.cache_read_input_tokens, raw.prompt_cache_hit_tokens, raw.prompt_cache_miss_tokens,
    raw.cached_text_tokens, raw.cached_image_tokens, raw.cached_audio_tokens,
    raw.reasoning_tokens, raw.thinking_tokens, raw.completion_tokens_details?.thinking_tokens,
    raw.cache_creation_input_tokens, raw.cache_creation_tokens,
    raw.cache_creation_5m_tokens, raw.cache_creation_1h_tokens,
    raw.cache_creation?.ephemeral_5m_input_tokens, raw.cache_creation?.ephemeral_1h_input_tokens];
  for (const details of [raw.prompt_tokens_details, raw.input_tokens_details]) {
    values.push(details?.cached_tokens, details?.cache_creation_tokens, details?.cache_creation_5m_tokens, details?.cache_creation_1h_tokens);
  }
  values.push(raw.completion_tokens_details?.reasoning_tokens, raw.output_tokens_details?.reasoning_tokens, thinking);
  for (const key of detailFields) {
    const details = raw[key];
    if (!details) continue;
    for (const field of modalities) values.push(details[field], details.cached_tokens_details?.[field]);
    values.push(details.accepted_prediction_tokens, details.rejected_prediction_tokens);
  }
  if (kind === "gemini") for (const [key, alias] of geminiCounters) values.push(geminiCount(raw[key], raw[alias]));
  if (kind === "kiro") values.push(raw.inputTokens, raw.outputTokens, raw.cachedTokens);
  if (kind === "ollama") values.push(raw.prompt_eval_count, raw.eval_count, raw.prompt_eval_cached_count);
  if (kind === "commandcode") values.push(raw.inputTokens, raw.outputTokens, raw.totalTokens, raw.cachedInputTokens,
    raw.cacheReadTokens, raw.reasoningTokens, raw.inputTokenDetails?.cacheReadTokens,
    raw.inputTokenDetails?.cacheWriteTokens, raw.outputTokenDetails?.reasoningTokens);
  return values.some(value => value !== undefined && !validCount(value));
}

// Some Messages tool loops report the TTLs only on message iterations.
// Compactions and advisor invocations are accounted separately. Accept the
// breakdown only when every message is fully measured and reconciles exactly
// to the independent top-level counter; never assign an unknown remainder.
function iterationCreation(raw, total) {
  if (!Array.isArray(raw?.iterations) || !validCount(total)) return null;
  let five = 0, hour = 0, observed = false;
  for (const iteration of raw.iterations) {
    if (iteration?.type === "compaction" || iteration?.type === "advisor") continue;
    if (iteration?.type !== "message") return null;
    const short = optionalCount(iteration.cache_creation?.ephemeral_5m_input_tokens);
    const long = optionalCount(iteration.cache_creation?.ephemeral_1h_input_tokens);
    if (short == null || long == null || (iteration.cache_creation_input_tokens !== undefined &&
        optionalCount(iteration.cache_creation_input_tokens) !== short + long)) return null;
    five += short;
    hour += long;
    observed = true;
  }
  return observed && five + hour === Number(total) ? { five, hour } : null;
}

// Cache TTL counters are subsets of the aggregate write count, never extra input.
export function getCacheCreationUsage(raw, responses = raw?.prompt_tokens === undefined) {
  const primary = responses ? raw?.input_tokens_details : raw?.prompt_tokens_details;
  const fallback = responses ? raw?.prompt_tokens_details : raw?.input_tokens_details;
  const total = firstDefined(primary?.cache_creation_tokens, raw?.cache_creation_input_tokens,
    raw?.cache_creation_tokens, fallback?.cache_creation_tokens);
  let five = firstDefined(primary?.cache_creation_5m_tokens, raw?.cache_creation?.ephemeral_5m_input_tokens,
    raw?.cache_creation_5m_tokens, fallback?.cache_creation_5m_tokens);
  let hour = firstDefined(primary?.cache_creation_1h_tokens, raw?.cache_creation?.ephemeral_1h_input_tokens,
    raw?.cache_creation_1h_tokens, fallback?.cache_creation_1h_tokens);
  if (five === undefined && hour === undefined && raw?.iterations) {
    const split = iterationCreation(raw, raw.cache_creation_input_tokens);
    five = split?.five;
    hour = split?.hour;
  }
  if (total === undefined && five === undefined && hour === undefined) return null;
  const count = value => value === undefined ? 0 : validCount(value) ? Number(value) : null;
  const fiveMinute = count(five), oneHour = count(hour);
  const splitTotal = fiveMinute === null || oneHour === null ? null : fiveMinute + oneHour;
  const aggregate = total === undefined ? splitTotal : count(total);
  const invalid = aggregate === null || !Number.isSafeInteger(aggregate) || splitTotal === null || splitTotal > aggregate;
  return {
    total: Number.isSafeInteger(aggregate) ? aggregate : null,
    ...(five === undefined ? {} : { fiveMinute }),
    ...(hour === undefined ? {} : { oneHour }),
    ...(invalid ? { invalid: true } : {}),
  };
}

const claudeThinking = raw => raw ? firstDefined(raw.output_tokens_details?.thinking_tokens, openAIReasoning(raw, true)) : undefined;

// Messages deltas are cumulative. Keep only native accounting fields, not the
// rest of the provider envelope. Null input counters on a delta mean no update;
// a reported zero, including a full-cache-hit correction, is authoritative.
// https://platform.claude.com/docs/en/api/messages/create#response
export function mergeClaudeUsage(previous, current) {
  if (!usageObject(current)) return previous;
  const cost = reportedUsageCost(current) ?? reportedUsageCost(previous);
  if (previous && Boolean(previous.estimated) !== Boolean(current.estimated)) {
    const measured = previous.estimated ? current : previous;
    if (validCount(measured.input_tokens) || validCount(measured.output_tokens) || validCount(measured.total_tokens)) {
      if (previous.estimated) previous = null;
      else current = {};
    }
  }
  const merged = {};
  for (const field of ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "total_tokens"]) {
    const value = current[field];
    const unchanged = value === undefined || (value === null && previous && field !== "output_tokens" && field !== "total_tokens");
    const count = optionalCount(unchanged ? previous?.[field] : value);
    if (count !== undefined) merged[field] = count;
  }
  const thinking = optionalCount(firstDefined(claudeThinking(current), claudeThinking(previous)));
  if (thinking !== undefined) merged.output_tokens_details = { thinking_tokens: thinking };

  // Keep the aggregate separate from any inferred sum. Otherwise a 5m-only
  // update followed by a 1h-only update would pin the first subtotal forever.
  // A changed aggregate supersedes the old TTL breakdown (e.g. a tool loop).
  const before = getCacheCreationUsage(previous);
  const changed = current.cache_creation_input_tokens != null && merged.cache_creation_input_tokens !== before?.total &&
    (previous?.cache_creation_input_tokens !== undefined || before?.total > merged.cache_creation_input_tokens);
  const reported = getCacheCreationUsage(current);
  const five = firstDefined(reported?.fiveMinute, changed ? undefined : before?.fiveMinute);
  const hour = firstDefined(reported?.oneHour, changed ? undefined : before?.oneHour);
  if (five !== undefined || hour !== undefined) {
    merged.cache_creation = {};
    if (five !== undefined) merged.cache_creation.ephemeral_5m_input_tokens = five;
    if (hour !== undefined) merged.cache_creation.ephemeral_1h_input_tokens = hour;
  }
  if (previous?.usage_invalid || current.usage_invalid === true || hasInvalidUsageCounters(merged) || getCacheCreationUsage(merged)?.invalid) {
    merged.usage_invalid = true;
  }
  if (previous?.estimated || current.estimated === true) merged.estimated = true;
  if (current.token_counts_partial === true ||
      (merged.input_tokens === undefined || merged.output_tokens === undefined) && Object.keys(merged).length) {
    merged.token_counts_partial = true;
  }
  if (cost !== undefined) merged.cost = cost;
  return merged;
}

function openAICached(raw, responses) {
  const chat = raw.prompt_tokens_details?.cached_tokens;
  const native = raw.input_tokens_details?.cached_tokens;
  return firstDefined(responses ? native : chat, responses ? chat : native,
    raw.prompt_cache_hit_tokens, raw.cached_tokens, raw.cache_read_input_tokens);
}

export function openAIReasoning(raw, responses) {
  const primary = responses ? raw.output_tokens_details : raw.completion_tokens_details;
  const alternate = responses ? raw.completion_tokens_details : raw.output_tokens_details;
  return firstDefined(primary?.reasoning_tokens, primary?.thinking_tokens, alternate?.reasoning_tokens,
    alternate?.thinking_tokens, raw.reasoning_tokens, raw.thinking_tokens);
}

const inputAliases = ["cached_tokens", "prompt_cache_hit_tokens", "prompt_cache_miss_tokens", "cache_read_input_tokens",
  "cache_creation_input_tokens", "cache_creation_tokens", "cache_creation_5m_tokens", "cache_creation_1h_tokens",
  "cache_write_tokens", "cache_write_30m_tokens", "cache_write_12h_tokens",
  "cached_text_tokens", "cached_image_tokens", "cached_audio_tokens"];
const outputAliases = ["reasoning_tokens", "thinking_tokens"];
const accountingFields = ["prompt_tokens", "input_tokens", "completion_tokens", "output_tokens", "total_tokens",
  ...inputAliases, ...outputAliases, "tool_use_prompt_token_count"];
const detailFields = ["prompt_tokens_details", "input_tokens_details", "completion_tokens_details", "output_tokens_details"];

const googleModalityKeys = {
  TEXT: "text_tokens", IMAGE: "image_tokens", AUDIO: "audio_tokens", VIDEO: "video_tokens", DOCUMENT: "file_tokens",
};
const modalities = Object.values(googleModalityKeys);
const googleModalitiesByName = Object.entries(googleModalityKeys);
const outputBreakdowns = [...modalities, "accepted_prediction_tokens", "rejected_prediction_tokens"];
const detailCounters = [...outputBreakdowns, "cached_tokens", "cache_creation_tokens",
  "cache_creation_5m_tokens", "cache_creation_1h_tokens", "cache_write_tokens", "cache_write_tokens_details", ...outputAliases];

export function hasOpenAICounters(report) {
  if (!usageObject(report)) return false;
  if (report.usage_invalid === true || report.cache_write_invalid === true ||
      report.cache_creation?.ephemeral_5m_input_tokens !== undefined || report.cache_creation?.ephemeral_1h_input_tokens !== undefined) return true;
  for (const key of accountingFields) if (report[key] !== undefined) return true;
  for (const key of detailFields) {
    const details = usageObject(report[key]);
    if (!details) continue;
    if (detailCounters.some(field => details[field] !== undefined) ||
        (details.cached_tokens_details && modalities.some(field => details.cached_tokens_details[field] !== undefined))) return true;
  }
  return false;
}

// DeepSeek supplies two disjoint input buckets. Neither a hit alone nor a
// miss alone establishes the prompt size. An explicit total, even zero, wins.
export function openAIInput(raw, responses) {
  const input = responses ? firstDefined(raw.input_tokens, raw.prompt_tokens) : firstDefined(raw.prompt_tokens, raw.input_tokens);
  if (input !== undefined || raw.prompt_cache_hit_tokens === undefined || raw.prompt_cache_miss_tokens === undefined) return input;
  const hit = optionalCount(raw.prompt_cache_hit_tokens), miss = optionalCount(raw.prompt_cache_miss_tokens);
  return hit !== null && miss !== null && Number.isSafeInteger(hit + miss) ? hit + miss : null;
}

// Copy numeric breakdowns only. These are subsets of the parent counters,
// never additions to prompt, completion, cache or reasoning. Do not carry a
// provider's arbitrary detail objects into another protocol or a receipt.
export function copyTokenBreakdowns(target, raw, responses = false) {
  const input = responses ? raw.input_tokens_details : raw.prompt_tokens_details;
  const alternateInput = responses ? raw.prompt_tokens_details : raw.input_tokens_details;
  const output = responses ? raw.output_tokens_details : raw.completion_tokens_details;
  const alternateOutput = responses ? raw.completion_tokens_details : raw.output_tokens_details;
  if (input || alternateInput || raw.cached_text_tokens !== undefined || raw.cached_image_tokens !== undefined || raw.cached_audio_tokens !== undefined) {
    for (const key of modalities) {
      const count = optionalCount(firstDefined(input?.[key], alternateInput?.[key]));
      if (count != null) (target.prompt_tokens_details ??= {})[key] = count;
      const cached = optionalCount(firstDefined(input?.cached_tokens_details?.[key], alternateInput?.cached_tokens_details?.[key], raw[`cached_${key}`]));
      if (cached != null) ((target.prompt_tokens_details ??= {}).cached_tokens_details ??= {})[key] = cached;
    }
  }
  if (output || alternateOutput) {
    for (const key of outputBreakdowns) {
      const count = optionalCount(firstDefined(output?.[key], alternateOutput?.[key]));
      if (count != null) (target.completion_tokens_details ??= {})[key] = count;
    }
  }
}

function googleTokenBreakdown(target, entries, output = false, cached = false) {
  if (!Array.isArray(entries)) return;
  for (const entry of entries) {
    if (typeof entry?.modality !== "string" || !Object.hasOwn(googleModalityKeys, entry.modality)) continue;
    const key = googleModalityKeys[entry.modality];
    const count = optionalCount(geminiCount(entry.tokenCount, entry.token_count));
    if (count === null) target.usage_invalid = true;
    if (count == null) continue;
    const details = target[output ? "completion_tokens_details" : "prompt_tokens_details"] ??= {};
    if (cached) (details.cached_tokens_details ??= {})[key] = count;
    else details[key] = count;
  }
}

function withCost(report, cost) {
  if (report.cost === cost) return report;
  if (cost !== undefined) return { ...report, cost };
  const result = { ...report };
  delete result.cost;
  return result;
}

function mergeDetails(before, next) {
  if (!before || !next) return next || before;
  const result = { ...before, ...next };
  for (const key of ["cached_tokens_details", "cache_write_tokens_details"]) {
    if (usageObject(before[key]) && usageObject(next[key])) result[key] = { ...before[key], ...next[key] };
  }
  return result;
}

function mergeOpenAILeg(result, previous, next, responses, input) {
  const primary = input ? (responses ? "input_tokens" : "prompt_tokens") : (responses ? "output_tokens" : "completion_tokens");
  const alias = input ? (responses ? "prompt_tokens" : "input_tokens") : (responses ? "completion_tokens" : "output_tokens");
  const oldValue = firstDefined(previous[primary], previous[alias]);
  const value = firstDefined(next[primary], next[alias]);
  const count = value === undefined ? oldValue : value;
  if (count !== undefined) result[primary] = count;
  delete result[alias];

  const key = `${primary}_details`, alternate = `${alias}_details`;
  const previousDetails = mergeDetails(usageObject(previous[alternate]), usageObject(previous[key]));
  const currentDetails = mergeDetails(usageObject(next[alternate]), usageObject(next[key]));
  // A new zero leg supersedes its earlier nonzero subsets. Other sparse
  // snapshots (including a repeated pair of totals) often omit the details.
  const reset = optionalCount(value) === 0 && (optionalCount(oldValue) > 0 ||
    optionalCount(input ? openAICached(previous, responses) : openAIReasoning(previous, responses)) > 0);
  if (reset) {
    for (const field of input ? inputAliases : outputAliases) if (next[field] === undefined) delete result[field];
    if (input && next.cache_creation === undefined) delete result.cache_creation;
  }
  const prior = reset ? null : previousDetails;
  let details = mergeDetails(prior, currentDetails);
  const subset = input ? openAICached(next, responses) : openAIReasoning(next, responses);
  const subsetKey = input ? "cached_tokens" : "reasoning_tokens";
  if (subset !== undefined) {
    // A flat correction must outrank an old nested counter, and vice versa.
    if (prior && details[subsetKey] !== subset) details = { ...details, [subsetKey]: subset };
    for (const field of input ? ["cached_tokens", "prompt_cache_hit_tokens", "cache_read_input_tokens"] : outputAliases) {
      if (next[field] === undefined) delete result[field];
    }
    const previousRead = input ? openAICached(previous, responses) : undefined;
    if (previousRead !== undefined && optionalCount(previousRead) !== optionalCount(subset)) {
      for (const field of ["cached_text_tokens", "cached_image_tokens", "cached_audio_tokens"]) {
        if (next[field] === undefined) delete result[field];
      }
      if (prior?.cached_tokens_details) {
        details = { ...details };
        if (currentDetails?.cached_tokens_details) details.cached_tokens_details = currentDetails.cached_tokens_details;
        else delete details.cached_tokens_details;
      }
    }
  }
  if (input && !reset) {
    // A replacement aggregate invalidates a prior lifetime breakdown, not
    // the independent bucket for the other provider's write family.
    const writes = firstDefined(next.cache_write_tokens, currentDetails?.cache_write_tokens);
    const oldWrites = firstDefined(previous.cache_write_tokens, prior?.cache_write_tokens);
    if (writes !== undefined && oldWrites !== undefined && writes !== oldWrites) {
      if (prior) {
        details = { ...details, cache_write_tokens: writes };
        if (currentDetails?.cache_write_tokens_details) details.cache_write_tokens_details = currentDetails.cache_write_tokens_details;
        else delete details.cache_write_tokens_details;
      }
      for (const field of ["cache_write_tokens", "cache_write_30m_tokens", "cache_write_12h_tokens"]) {
        if (next[field] === undefined) delete result[field];
      }
    }
    const creation = firstDefined(currentDetails?.cache_creation_tokens, next.cache_creation_input_tokens, next.cache_creation_tokens);
    const oldCreation = firstDefined(prior?.cache_creation_tokens, previous.cache_creation_input_tokens, previous.cache_creation_tokens);
    if (creation !== undefined && (oldCreation !== undefined ? optionalCount(creation) !== optionalCount(oldCreation)
      : getCacheCreationUsage(previous, responses)?.total > optionalCount(creation))) {
      if (prior) {
        details = { ...details, cache_creation_tokens: creation };
        if (currentDetails?.cache_creation_5m_tokens === undefined) delete details.cache_creation_5m_tokens;
        if (currentDetails?.cache_creation_1h_tokens === undefined) delete details.cache_creation_1h_tokens;
      }
      for (const field of ["cache_creation_input_tokens", "cache_creation_tokens", "cache_creation",
        "cache_creation_5m_tokens", "cache_creation_1h_tokens"]) {
        if (next[field] === undefined) delete result[field];
      }
    } else if (usageObject(previous.cache_creation) && usageObject(next.cache_creation)) {
      result.cache_creation = { ...previous.cache_creation, ...next.cache_creation };
    }
  }
  if (details) result[key] = details;
  else if (reset) delete result[key];
  delete result[alternate];
  return optionalCount(count);
}

// Raw Chat and Responses usage frames are cumulative, not increments. They can
// supply different legs, detail buckets and a corrected charge independently.
// This helper preserves native extensions; filter private envelopes *before*
// merging them with a public report. It never mutates either snapshot.
// Observers keep only supplied totals; a destination can sum measured legs.
export function mergeOpenAIUsage(previous, next, responses = false, deriveTotal = true) {
  if (!usageObject(next) || !Object.keys(next).length) return previous ?? null;
  const cost = reportedUsageCost(next) ?? reportedUsageCost(previous);
  if (!usageObject(previous) || previous === next) return withCost(next, cost);
  if (Boolean(previous.estimated) !== Boolean(next.estimated)) {
    const measured = previous.estimated ? next : previous;
    if (hasOpenAICounters(measured)) return withCost(measured, cost);
  }

  const result = { ...previous, ...next };
  if (cost === undefined) delete result.cost;
  else result.cost = cost;
  if (hasInvalidUsageCounters(previous)) result.usage_invalid = true;
  const explicitInput = mergeOpenAILeg(result, previous, next, responses, true);
  const input = explicitInput === undefined ? openAIInput(result, responses) : explicitInput;
  const output = mergeOpenAILeg(result, previous, next, responses, false);
  if (result.token_counts_missing && hasOpenAICounters(result)) delete result.token_counts_missing;
  if (input != null && output != null) {
    const updatedInput = next.prompt_tokens !== undefined || next.input_tokens !== undefined ||
      (explicitInput === undefined && (next.prompt_cache_hit_tokens !== undefined || next.prompt_cache_miss_tokens !== undefined));
    const updatedOutput = next.completion_tokens !== undefined || next.output_tokens !== undefined;
    const total = input + output;
    if (!Number.isSafeInteger(total)) result.usage_invalid = true;
    else if (next.total_tokens !== undefined && validCount(next.total_tokens) && Number(next.total_tokens) !== total &&
        (!updatedInput || !updatedOutput)) {
      // A new aggregate alone cannot tell us which former split changed.
      result.token_counts_partial = true;
    } else if (updatedInput || updatedOutput) {
      if (next.total_tokens === undefined) {
        if (deriveTotal) result.total_tokens = total;
        else if (previous.total_tokens !== undefined && optionalCount(previous.total_tokens) !== total) delete result.total_tokens;
      }
      const complementary = (!updatedInput || !updatedOutput) &&
        ((previous.prompt_tokens === undefined && previous.input_tokens === undefined) ||
          (previous.completion_tokens === undefined && previous.output_tokens === undefined));
      if (!next.token_counts_partial || complementary) delete result.token_counts_partial;
    }
  }
  return result;
}

/**
 * OpenAI writes are inclusive input subsets, independent of Anthropic creation.
 * Missing TTLs stay missing; an aggregate alone does not prove a 30m lifetime.
 * Invalid supplied counts stay null and carry a marker through JSON round trips.
 * Native split: cache_write_tokens_details.{ttl_30m_tokens, ttl_12h_tokens}.
 * https://developers.openai.com/api/docs/guides/prompt-caching (2026-10-21)
 */
export function getOpenAICacheWriteUsage(raw, responses = raw?.prompt_tokens === undefined) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const details = [raw.input_tokens_details, raw.prompt_tokens_details]
    .filter(value => value && typeof value === "object" && !Array.isArray(value));
  let invalid = raw.cache_write_invalid === true;
  let present = invalid;
  const count = (field, nestedField) => {
    const values = [raw[field], ...details.map(detail => nestedField
      ? detail.cache_write_tokens_details?.[nestedField] : detail[field])]
      .filter(value => value !== undefined);
    if (values.length === 0) return undefined;
    present = true;
    if (values.some(value => !Number.isSafeInteger(value) || value < 0 || value !== values[0])) invalid = true;
    return Number.isSafeInteger(values[0]) && values[0] >= 0 ? values[0] : null;
  };
  let total = count("cache_write_tokens");
  const thirtyMinute = count("cache_write_30m_tokens", "ttl_30m_tokens");
  const twelveHour = count("cache_write_12h_tokens", "ttl_12h_tokens");
  for (const detail of details) {
    const split = detail.cache_write_tokens_details;
    if (split === undefined) continue;
    present = true;
    if (!split || typeof split !== "object" || Array.isArray(split) ||
        (split.ttl_30m_tokens === undefined && split.ttl_12h_tokens === undefined)) invalid = true;
  }
  if (!present) return null;

  const hasSplit = thirtyMinute !== undefined || twelveHour !== undefined;
  const splitTotal = (thirtyMinute ?? 0) + (twelveHour ?? 0);
  if (hasSplit && (!Number.isSafeInteger(splitTotal) || thirtyMinute === null || twelveHour === null)) invalid = true;
  if (total === undefined) {
    total = hasSplit && thirtyMinute !== null && twelveHour !== null && Number.isSafeInteger(splitTotal) ? splitTotal : null;
  } else if (hasSplit && total !== splitTotal) {
    // A remainder is unknown, not evidence it was written at the other TTL.
    invalid = true;
  }

  const prompt = responses ? firstDefined(raw.input_tokens, raw.prompt_tokens) : firstDefined(raw.prompt_tokens, raw.input_tokens);
  if (prompt !== undefined) {
    const cached = firstDefined(openAICached(raw, responses), 0);
    const legacyCreation = getCacheCreationUsage(raw, responses)?.total ?? 0;
    // The write counters are strictly typed, but compatible providers also
    // supply prompt/read counts as integer strings. Never concatenate them.
    const accounted = validCount(cached) ? Number(cached) + legacyCreation + (total ?? 0) : null;
    if (!validCount(prompt) || !Number.isSafeInteger(accounted) || accounted > Number(prompt)) {
      invalid = true;
    }
  }
  return {
    total,
    ...(thirtyMinute === undefined ? {} : { thirtyMinute }),
    ...(twelveHour === undefined ? {} : { twelveHour }),
    ...(invalid ? { invalid: true } : {}),
  };
}

export function putCacheWriteDetails(usage, writes) {
  if (!writes) return;
  const details = usage.prompt_tokens_details ??= {};
  details.cache_write_tokens = writes.total;
  if (writes.thirtyMinute !== undefined || writes.twelveHour !== undefined) {
    details.cache_write_tokens_details = {
      ...(writes.thirtyMinute === undefined ? {} : { ttl_30m_tokens: writes.thirtyMinute }),
      ...(writes.twelveHour === undefined ? {} : { ttl_12h_tokens: writes.twelveHour }),
    };
  }
  if (writes.invalid) usage.cache_write_invalid = true;
}

// Build OpenAI usage object. Caller computes prompt/completion/total (provider math).
// A missing leg is not a measured zero. Preserve presence through JSON too.
export function buildUsage({ promptTokens, completionTokens, totalTokens, cachedTokens, cacheCreationTokens, cacheCreation5mTokens, cacheCreation1hTokens, cacheWriteTokens, cacheWrite30mTokens, cacheWrite12hTokens, cacheWriteInvalid, reasoningTokens, usageInvalid = false, estimated = false }) {
  const usage = {};
  if (promptTokens !== undefined) usage.prompt_tokens = optionalCount(promptTokens);
  if (completionTokens !== undefined) usage.completion_tokens = optionalCount(completionTokens);
  if (totalTokens !== undefined) usage.total_tokens = optionalCount(totalTokens);
  if (estimated === true) usage.estimated = true;
  if (usageInvalid || hasInvalidUsageCounters({ ...usage, cached_tokens: cachedTokens, reasoning_tokens: reasoningTokens,
    cache_creation_input_tokens: cacheCreationTokens, cache_creation_5m_tokens: cacheCreation5mTokens,
    cache_creation_1h_tokens: cacheCreation1hTokens })) usage.usage_invalid = true;
  if (!usage.usage_invalid && ((usage.prompt_tokens !== undefined &&
      Number(cachedTokens ?? 0) + Number(cacheCreationTokens ?? 0) > usage.prompt_tokens) ||
      (usage.completion_tokens !== undefined && reasoningTokens > usage.completion_tokens))) usage.usage_invalid = true;
  const hasCreationSplit = cacheCreation5mTokens !== undefined || cacheCreation1hTokens !== undefined;
  const hasCacheRead = validCount(cachedTokens);
  const hasCreation = validCount(cacheCreationTokens);
  if (hasCacheRead || hasCreation || hasCreationSplit) {
    usage.prompt_tokens_details = {};
    if (hasCacheRead) usage.prompt_tokens_details.cached_tokens = Number(cachedTokens);
    if (hasCreation || (hasCreationSplit && cacheCreationTokens !== undefined)) {
      usage.prompt_tokens_details.cache_creation_tokens = optionalCount(cacheCreationTokens);
    }
    if (cacheCreation5mTokens !== undefined) usage.prompt_tokens_details.cache_creation_5m_tokens = optionalCount(cacheCreation5mTokens);
    if (cacheCreation1hTokens !== undefined) usage.prompt_tokens_details.cache_creation_1h_tokens = optionalCount(cacheCreation1hTokens);
  }
  const writes = (cacheWriteTokens !== undefined || cacheWrite30mTokens !== undefined || cacheWrite12hTokens !== undefined || cacheWriteInvalid) && getOpenAICacheWriteUsage({
    prompt_tokens: promptTokens, cached_tokens: cachedTokens, cache_creation_input_tokens: cacheCreationTokens,
    cache_write_tokens: cacheWriteTokens, cache_write_30m_tokens: cacheWrite30mTokens,
    cache_write_12h_tokens: cacheWrite12hTokens, cache_write_invalid: cacheWriteInvalid,
  });
  putCacheWriteDetails(usage, writes);
  if (validCount(reasoningTokens)) {
    usage.completion_tokens_details = { reasoning_tokens: Number(reasoningTokens) };
  }
  return usage;
}

function inclusiveCounts(input, output, total) {
  const promptTokens = optionalCount(input);
  const completionTokens = optionalCount(output);
  return {
    promptTokens, completionTokens,
    totalTokens: total !== undefined ? optionalCount(total) :
      promptTokens != null && completionTokens != null ? promptTokens + completionTokens : undefined,
  };
}

function openAICounts(raw, responses) {
  const input = openAIInput(raw, responses);
  const output = responses ? firstDefined(raw.output_tokens, raw.completion_tokens) : firstDefined(raw.completion_tokens, raw.output_tokens);
  return {
    ...inclusiveCounts(input, output, raw.total_tokens),
    cachedTokens: optionalCount(openAICached(raw, responses)),
    reasoningTokens: optionalCount(openAIReasoning(raw, responses)),
  };
}

// Per-provider raw token field-map + math. Returns buildUsage() args (NOT the usage object).
// Keeps each provider's exact semantics: claude/gemini fold cache+reasoning, others don't.
const USAGE_EXTRACTORS = {
  claude(raw, creation) {
    const input = optionalCount(raw.input_tokens);
    const cacheRead = optionalCount(raw.cache_read_input_tokens);
    const prompt = input == null ? input : input + (cacheRead ?? 0) + (creation?.total ?? 0);
    // output_tokens already includes the provider's measured thinking tokens.
    return {
      ...inclusiveCounts(prompt, raw.output_tokens, prompt == null || raw.output_tokens == null ? raw.total_tokens : undefined),
      cachedTokens: cacheRead, reasoningTokens: optionalCount(claudeThinking(raw)),
    };
  },
  gemini(raw) {
    const cached = optionalCount(geminiCount(raw.cachedContentTokenCount, raw.cached_content_token_count));
    const input = optionalCount(geminiCount(raw.promptTokenCount, raw.prompt_token_count));
    const toolInput = optionalCount(geminiCount(raw.toolUsePromptTokenCount, raw.tool_use_prompt_token_count));
    const prompt = input == null ? input : toolInput === null ? null : input + (toolInput ?? 0);
    const thoughts = optionalCount(geminiCount(raw.thoughtsTokenCount, raw.thoughts_token_count));
    const total = optionalCount(geminiCount(raw.totalTokenCount, raw.total_token_count));
    const candidates = optionalCount(geminiCount(raw.candidatesTokenCount, raw.candidates_token_count));
    let completion;
    if (candidates === null || thoughts === null) completion = null;
    else if (!raw.token_counts_partial && (candidates === undefined || candidates === 0) &&
        prompt != null && total != null && total >= prompt + (thoughts ?? 0)) {
      // The native Google total includes both tool prompts and thoughts.
      // Derive inclusive output only with a valid, measured input watermark.
      completion = total - prompt;
    } else if (candidates !== undefined) completion = candidates + (thoughts ?? 0);
    else if (!raw.token_counts_partial && prompt != null && total === undefined) completion = thoughts;
    return {
      ...inclusiveCounts(prompt, completion, total),
      cachedTokens: cached, reasoningTokens: thoughts,
      toolInputOnly: input === undefined ? toolInput : undefined,
    };
  },
  kiro(raw) {
    return {
      ...inclusiveCounts(raw.inputTokens, raw.outputTokens),
      cachedTokens: optionalCount(firstDefined(raw.cache_read_input_tokens, raw.cachedTokens, raw.cached_tokens)),
    };
  },
  ollama(raw) {
    // Ollama's prompt count is cache-inclusive, even on partial NDJSON records.
    return {
      ...inclusiveCounts(raw.prompt_eval_count, raw.eval_count),
      cachedTokens: optionalCount(raw.prompt_eval_cached_count),
    };
  },
  commandcode(raw) {
    // CommandCode's `inputTokens` is INCLUSIVE of cache reads (upstream sends
    // inputTokenDetails.noCacheTokens + cacheReadTokens === inputTokens), so
    // promptTokens stays as-is and the cached count is passed through as a
    // detail only. That lets usage tracking + billing charge those tokens at
    // the cached rate instead of the full input rate. Do NOT add it to
    // promptTokens or the cache portion gets billed twice.
    return {
      ...inclusiveCounts(raw.inputTokens, raw.outputTokens, raw.totalTokens),
      cachedTokens: optionalCount(firstDefined(raw.cachedInputTokens, raw.inputTokenDetails?.cacheReadTokens, raw.cacheReadTokens)),
      cacheCreationTokens: optionalCount(raw.inputTokenDetails?.cacheWriteTokens),
      reasoningTokens: optionalCount(firstDefined(raw.reasoningTokens, raw.outputTokenDetails?.reasoningTokens)),
    };
  },
  openai: raw => openAICounts(raw, false),
  responses: raw => openAICounts(raw, true),
  codex: raw => openAICounts(raw, true),
};

// Convert provider-native usage object → OpenAI usage. Returns null if no extractor/raw.
export function toOpenAIUsage(raw, kind) {
  const extract = USAGE_EXTRACTORS[kind];
  if (!Object.hasOwn(USAGE_EXTRACTORS, kind) || !usageObject(raw)) return null;
  const responses = kind === "responses" || kind === "codex";
  const creation = getCacheCreationUsage(raw, responses);
  const args = extract(raw, creation);
  args.estimated = raw.estimated === true;
  args.usageInvalid = hasInvalidUsageCounters(raw, kind) || creation?.invalid === true;
  if (creation) {
    // Flat zeroes can be canonical defaults on Chat, but a native Messages
    // measurement and explicit detail zeroes are actual observations.
    if (kind === "claude" || creation.total !== 0 || creation.fiveMinute !== undefined || creation.oneHour !== undefined ||
        raw.prompt_tokens_details?.cache_creation_tokens !== undefined || raw.input_tokens_details?.cache_creation_tokens !== undefined) {
      args.cacheCreationTokens = creation.total;
    }
    args.cacheCreation5mTokens = creation.fiveMinute;
    args.cacheCreation1hTokens = creation.oneHour;
  }
  const writes = getOpenAICacheWriteUsage(raw, responses);
  if (writes) {
    args.cacheWriteTokens = writes.total;
    args.cacheWrite30mTokens = writes.thirtyMinute;
    args.cacheWrite12hTokens = writes.twelveHour;
    args.cacheWriteInvalid = writes.invalid;
  }
  const usage = buildUsage(args);
  if (kind === "openai" || responses) copyTokenBreakdowns(usage, raw, responses);
  if (kind === "gemini") {
    googleTokenBreakdown(usage, raw.promptTokensDetails ?? raw.prompt_tokens_details);
    googleTokenBreakdown(usage, raw.candidatesTokensDetails ?? raw.candidates_tokens_details, true);
    googleTokenBreakdown(usage, raw.cacheTokensDetails ?? raw.cache_tokens_details, false, true);
  }
  const cost = reportedUsageCost(raw);
  if (cost !== undefined) usage.cost = cost;
  const toolInputOnly = args.toolInputOnly ?? (raw.token_counts_partial === true && usage.prompt_tokens === undefined
    ? optionalCount(raw.tool_use_prompt_token_count) : undefined);
  if (toolInputOnly !== undefined) usage.tool_use_prompt_token_count = toolInputOnly;
  const missing = usage.prompt_tokens === undefined || usage.completion_tokens === undefined;
  const inputOnly = (kind === "openai" || responses) &&
    usage.prompt_tokens != null && usage.total_tokens === usage.prompt_tokens;
  // An unmarked, matching embedding report is complete. A typed partial
  // report is not, even if its known subtotal happens to equal its total.
  if (raw.token_counts_partial === true || (missing && !inputOnly && (
    usage.prompt_tokens !== undefined || usage.completion_tokens !== undefined || usage.total_tokens !== undefined ||
    usage.prompt_tokens_details || usage.completion_tokens_details || args.toolInputOnly !== undefined
  ))) usage.token_counts_partial = true;
  if (raw.token_counts_missing === true) usage.token_counts_missing = true;
  if (missing && !Object.keys(usage).length) return null;
  return usage;
}

// Both Chat and Responses include cache hits in the input total. Messages
// reports them separately. Leave OpenAI-specific write TTLs in accounting.
export function toClaudeUsage(raw, kind) {
  return chatUsageToClaude(toOpenAIUsage(raw, kind));
}

// Use an already-projected Chat snapshot after merging split stream frames.
export function chatUsageToClaude(usage) {
  if (!usage) return {};
  const creation = getCacheCreationUsage(usage);
  const promptTokens = usage.prompt_tokens;
  const outputTokens = usage.completion_tokens;
  const cacheReadTokens = usage.prompt_tokens_details?.cached_tokens ?? 0;
  const cacheCreateTokens = creation?.total ?? 0;

  // input_tokens = prompt_tokens - cached_tokens - cache_creation_tokens
  // Because OpenAI's prompt_tokens includes all prompt-side tokens
  const inputTokens = promptTokens - cacheReadTokens - cacheCreateTokens;
  const inputValid = Number.isSafeInteger(promptTokens) && Number.isSafeInteger(inputTokens) && inputTokens >= 0;
  const outputValid = Number.isSafeInteger(outputTokens) && outputTokens >= 0;

  const result = {};
  if (promptTokens !== undefined) result.input_tokens = inputValid ? inputTokens : 0;
  if (outputTokens !== undefined) result.output_tokens = outputValid ? outputTokens : 0;
  if (usage.usage_invalid || usage.cache_write_invalid ||
      (promptTokens !== undefined && !inputValid) || (outputTokens !== undefined && !outputValid)) result.usage_invalid = true;
  if (usage.estimated) result.estimated = true;
  if (usage.token_counts_partial) {
    result.token_counts_partial = true;
    if (usage.total_tokens !== undefined) result.total_tokens = usage.total_tokens;
  }

  // Add cache_read_input_tokens if present
  if (Number.isSafeInteger(cacheReadTokens) && cacheReadTokens > 0) {
    result.cache_read_input_tokens = cacheReadTokens;
  }

  // Add cache_creation_input_tokens if present
  if (cacheCreateTokens > 0) {
    result.cache_creation_input_tokens = cacheCreateTokens;
  }
  const validFiveMinute = Number.isSafeInteger(creation?.fiveMinute) && creation.fiveMinute >= 0;
  const validOneHour = Number.isSafeInteger(creation?.oneHour) && creation.oneHour >= 0;
  if (validFiveMinute || validOneHour) {
    result.cache_creation = {
      ...(validFiveMinute ? { ephemeral_5m_input_tokens: creation.fiveMinute } : {}),
      ...(validOneHour ? { ephemeral_1h_input_tokens: creation.oneHour } : {}),
    };
  }

  // Preserve the observed reasoning subset, including a measured zero.
  const reasoningTokens = usage.completion_tokens_details?.reasoning_tokens;
  if (Number.isSafeInteger(reasoningTokens) && reasoningTokens >= 0 && (!outputValid || reasoningTokens <= outputTokens)) {
    result.reasoning_tokens = reasoningTokens;
  }
  return result;
}

function googleModalities(primary, alternate) {
  if (!primary && !alternate) return undefined;
  let details;
  for (const [modality, key] of googleModalitiesByName) {
    const tokenCount = optionalCount(firstDefined(primary?.[key], alternate?.[key]));
    if (tokenCount != null) (details ??= []).push({ modality, tokenCount });
  }
  return details;
}

// Chat/Responses output counts include reasoning; Gemini reports that slice separately.
export function toGeminiUsage(usage) {
  const { promptTokens: prompt, completionTokens: output, totalTokens: total, cachedTokens: cached, reasoningTokens } =
    openAICounts(usage, usage.prompt_tokens === undefined);
  // A contradictory subset cannot be subtracted and added back as extra output.
  const invalidThoughts = output != null && reasoningTokens > output;
  const thoughts = invalidThoughts ? undefined : reasoningTokens;
  const responses = usage.prompt_tokens === undefined;
  const inputDetails = responses ? usage.input_tokens_details : usage.prompt_tokens_details;
  const alternateInput = responses ? usage.prompt_tokens_details : usage.input_tokens_details;
  const promptTokensDetails = googleModalities(inputDetails, alternateInput);
  const cacheTokensDetails = googleModalities(inputDetails?.cached_tokens_details, alternateInput?.cached_tokens_details);
  const candidatesTokensDetails = responses ? googleModalities(usage.output_tokens_details, usage.completion_tokens_details)
    : googleModalities(usage.completion_tokens_details, usage.output_tokens_details);
  return {
    ...(promptTokensDetails && { promptTokensDetails }),
    ...(cacheTokensDetails && { cacheTokensDetails }),
    ...(candidatesTokensDetails && { candidatesTokensDetails }),
    ...(prompt != null ? { promptTokenCount: prompt } : {}),
    ...(output != null ? { candidatesTokenCount: output - (thoughts ?? 0) } : {}),
    ...(total != null ? { totalTokenCount: total } : {}),
    ...(thoughts != null ? { thoughtsTokenCount: thoughts } : {}),
    ...(cached != null ? { cachedContentTokenCount: cached } : {}),
    ...(prompt === undefined && validCount(usage.tool_use_prompt_token_count)
      ? { toolUsePromptTokenCount: Number(usage.tool_use_prompt_token_count) } : {}),
    ...(usage.estimated ? { estimated: true } : {}),
    ...(usage.token_counts_partial === true || (output === undefined && (prompt !== undefined || thoughts !== undefined))
      ? { token_counts_partial: true } : {}),
    ...(invalidThoughts || (prompt != null && cached > prompt) || usage.cache_write_invalid || hasInvalidUsageCounters(usage)
      ? { usage_invalid: true } : {}),
  };
}
