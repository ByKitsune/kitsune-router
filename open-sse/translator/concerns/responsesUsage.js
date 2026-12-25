import { getOpenAICacheWriteUsage } from "./usage.js";

export const isCount = value => Number.isSafeInteger(value) && value >= 0;
const inputDetails = ["cached_tokens", "audio_tokens"];
const outputDetails = ["reasoning_tokens", "audio_tokens", "accepted_prediction_tokens", "rejected_prediction_tokens"];

function copyCounts(target, key, fields, native, chat) {
  for (const field of fields) {
    const value = native?.[field] ?? chat?.[field];
    if (isCount(value)) (target[key] ??= {})[field] = value;
  }
}

// Codex streaming clients require the three counters together. Buffered
// clients can also consume a measured total without a fabricated split.
export function toResponsesUsage(usage, buffered = false) {
  if (!usage || typeof usage !== "object") return null;
  const input = usage.input_tokens ?? usage.prompt_tokens;
  const output = usage.output_tokens ?? usage.completion_tokens;
  const complete = isCount(input) && isCount(output);
  if (!complete && (!buffered || !(isCount(input) || isCount(output) || isCount(usage.total_tokens)))) return null;
  const total = complete ? input + output : usage.total_tokens;
  const responseUsage = {
    ...(isCount(input) ? { input_tokens: input } : {}),
    ...(isCount(output) ? { output_tokens: output } : {}),
    ...(isCount(total) ? { total_tokens: total } : {}),
    ...(usage.estimated === true ? { estimated: true } : {}),
    ...(usage.usage_invalid === true ? { usage_invalid: true } : {}),
  };
  copyCounts(responseUsage, "input_tokens_details", inputDetails, usage.input_tokens_details, usage.prompt_tokens_details);
  copyCounts(responseUsage, "output_tokens_details", outputDetails, usage.output_tokens_details, usage.completion_tokens_details);
  const cached = usage.prompt_cache_hit_tokens ?? usage.cached_tokens;
  if (isCount(cached)) (responseUsage.input_tokens_details ??= {}).cached_tokens ??= cached;
  if (isCount(usage.reasoning_tokens)) (responseUsage.output_tokens_details ??= {}).reasoning_tokens ??= usage.reasoning_tokens;
  if (buffered) copyCounts(responseUsage, "input_tokens_details",
    ["cache_creation_tokens", "cache_creation_5m_tokens", "cache_creation_1h_tokens"], usage.input_tokens_details, usage.prompt_tokens_details);
  const writes = getOpenAICacheWriteUsage(usage);
  if (writes) {
    const details = responseUsage.input_tokens_details ||= {};
    details.cache_write_tokens = writes.total;
    if (writes.thirtyMinute !== undefined || writes.twelveHour !== undefined) {
      details.cache_write_tokens_details = {
        ...(writes.thirtyMinute === undefined ? {} : { ttl_30m_tokens: writes.thirtyMinute }),
        ...(writes.twelveHour === undefined ? {} : { ttl_12h_tokens: writes.twelveHour }),
      };
    }
    if (writes.invalid) responseUsage.cache_write_invalid = true;
  }

  return responseUsage;
}
