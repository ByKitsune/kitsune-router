import { hasInvalidUsageCounters } from "../translator/concerns/usage.js";
import { ROLE } from "../translator/schema/roles.js";

// Provider accounting only: never search prompts, choices, arbitrary error
// text or requested budgets for words that look like a token count.
const counters = [
  "prompt_tokens", "input_tokens", "completion_tokens", "output_tokens", "total_tokens", "reasoning_tokens",
  "cached_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "cache_creation_tokens",
  "cache_creation_5m_tokens", "cache_creation_1h_tokens", "ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens",
  "cache_write_tokens", "cache_write_30m_tokens", "cache_write_12h_tokens", "ttl_30m_tokens", "ttl_12h_tokens",
  "prompt_cache_hit_tokens", "prompt_cache_miss_tokens", "audio_tokens", "image_tokens", "text_tokens",
  "accepted_prediction_tokens", "rejected_prediction_tokens",
  "promptTokenCount", "candidatesTokenCount", "thoughtsTokenCount", "totalTokenCount", "cachedContentTokenCount", "toolUsePromptTokenCount",
  "prompt_token_count", "candidates_token_count", "thoughts_token_count", "total_token_count", "cached_content_token_count", "tool_use_prompt_token_count",
  "inputTokens", "outputTokens", "totalTokens", "cachedTokens", "cachedInputTokens", "cacheReadTokens", "cacheWriteTokens", "reasoningTokens",
  "prompt_eval_count", "prompt_eval_cached_count", "eval_count", "thinking_tokens",
];
const details = [
  "prompt_tokens_details", "input_tokens_details", "completion_tokens_details", "output_tokens_details",
  "cache_creation", "cache_write_tokens_details", "inputTokenDetails", "outputTokenDetails",
];

export function hasMeteredCounts(usage, depth = 0) {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return false;
  for (const key of counters) {
    const count = usage[key];
    if ((typeof count === "number" || typeof count === "string") && Number(count) > 0) return true;
  }
  if (depth < 2) for (const key of details) {
    if (usage[key] && hasMeteredCounts(usage[key], depth + 1)) return true;
  }
  return false;
}

export function hasIncurredUsage(usage) {
  return !!usage && (usage.usage_invalid === true || usage.cache_write_invalid === true
    || (Number.isFinite(usage.cost) && usage.cost > 0) || hasMeteredCounts(usage));
}

// Do not approve a replay by losing accounting or output that is not part of
// the public diagnostic. Native Google array batches have a dedicated reader.
export function hasResponseWork(source) {
  if (!source || typeof source !== "object") return false;
  const nested = source.response;
  if (workInEnvelope(source) || workInEnvelope(nested) || workInEnvelope(source.error) ||
      workInEnvelope(nested?.error) || workInEnvelope(source.data)) return true;
  // Only documented response envelopes, never arbitrary error text, echoed
  // requests, tool inputs or nested examples, can veto a repeated POST.
  if (source.prompt_eval_count !== undefined || source.eval_count !== undefined || source.prompt_eval_cached_count !== undefined) {
    if (hasInvalidUsageCounters(source, "ollama") || Number(source.prompt_eval_count) > 0 ||
        Number(source.eval_count) > 0 || Number(source.prompt_eval_cached_count) > 0) return true;
  }
  if (source.message?.role === ROLE.ASSISTANT && (source.message.content || source.message.thinking || source.message.tool_calls?.length)) return true;
  const event = source.event;
  if (event && typeof event === "object" && (workInEnvelope(event) || workInEnvelope(event.response) ||
      workInEnvelope(event.message) || event.type === "content_block_start" || event.type === "content_block_delta" ||
      event.type === "response.output_item.added" || event.type === "response.output_text.delta" ||
      event.type === "response.function_call_arguments.delta")) return true;
  if (source.statusCodeValue != null && source.body) {
    let body = source.body;
    if (typeof body === "string" && body.trimStart().startsWith("{")) {
      try { body = JSON.parse(body); } catch { return true; }
    }
    return workInEnvelope(body) || workInEnvelope(body?.error);
  }
  return false;
}

function workInEnvelope(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return hasIncurredUsage(value.usage) || hasInvalidUsageCounters(value.usage)
    || (value.totalUsage && (hasIncurredUsage(value.totalUsage) || hasInvalidUsageCounters(value.totalUsage, "commandcode")))
    || hasIncurredUsage(value.usageMetadata) || hasIncurredUsage(value.usage_metadata)
    || hasIncurredUsage(value.cpaUsageMetadata) || hasIncurredUsage(value.cpa_usage_metadata)
    || hasIncurredUsage(value.x_groq?.usage) || hasInvalidUsageCounters(value.x_groq?.usage)
    || (Array.isArray(value.choices) && value.choices.some(choice => choice?.message || choice?.delta || choice?.text))
    || (Array.isArray(value.output) && value.output.length > 0)
    || (Array.isArray(value.candidates) && value.candidates.length > 0);
}
