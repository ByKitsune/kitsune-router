import { toOpenAIUsage } from "./usage.js";

const isCount = value => Number.isSafeInteger(value) && value >= 0;

// Strict Codex clients require all three counters. A buffered terminal
// can expose a partial report by omitting the unmeasured fields.
export function toResponsesUsage(usage, buffered = false) {
  return projectResponsesUsage(usage, buffered, false);
}

// Private metadata must retain invalid/partial evidence for accounting,
// not add those markers to the public Responses usage object.
export function toResponsesUsageEvidence(usage) {
  return projectResponsesUsage(usage, true, true);
}

function projectResponsesUsage(usage, buffered, evidence) {
  const projected = toOpenAIUsage(usage, usage?.input_tokens !== undefined ? "responses" : "openai");
  if (!projected) return null;
  const { prompt_tokens: input, completion_tokens: output,
    prompt_tokens_details: inputDetails, completion_tokens_details: outputDetails } = projected;
  const complete = isCount(input) && isCount(output);
  const total = !evidence && complete && !projected.token_counts_partial ? input + output
    : usage.total_tokens !== undefined ? projected.total_tokens : undefined;
  if (!buffered && (!complete || !isCount(total))) return null;
  if (!isCount(input) && !isCount(output) && !isCount(total) && !inputDetails && !outputDetails &&
      !(evidence && (projected.usage_invalid || projected.cache_write_invalid || usage.token_counts_partial === true))) return null;

  // Preserve measured legacy TTLs without relabelling them as native writes.
  // Keep the narrow streaming shape when only the legacy aggregate is known.
  if (!buffered && inputDetails?.cache_creation_tokens !== undefined &&
      inputDetails.cache_creation_5m_tokens === undefined && inputDetails.cache_creation_1h_tokens === undefined) {
    delete inputDetails.cache_creation_tokens;
  }
  return {
    ...(isCount(input) ? { input_tokens: input } : {}),
    ...(isCount(output) ? { output_tokens: output } : {}),
    ...(isCount(total) ? { total_tokens: total } : {}),
    ...(inputDetails && Object.keys(inputDetails).length ? { input_tokens_details: inputDetails } : {}),
    ...(outputDetails ? { output_tokens_details: outputDetails } : {}),
    ...(projected.estimated && { estimated: true }),
    ...(evidence && projected.usage_invalid && { usage_invalid: true }),
    ...(evidence && projected.cache_write_invalid && { cache_write_invalid: true }),
    ...(evidence && usage.token_counts_partial === true && { token_counts_partial: true }),
  };
}
