import { reportedUsageCost, toOpenAIUsage } from "./usage.js";

// Native chat reports cache-inclusive input and generated output separately.
// An omitted counter is not a measured zero, even on the last NDJSON line.
export function ollamaUsage(record) {
  const cost = reportedUsageCost(record.usage) ?? reportedUsageCost(record);
  if (record.prompt_eval_count === undefined && record.eval_count === undefined && record.prompt_eval_cached_count === undefined) {
    return cost === undefined ? null : { cost };
  }
  return toOpenAIUsage({
    prompt_eval_count: record.prompt_eval_count, eval_count: record.eval_count,
    prompt_eval_cached_count: record.prompt_eval_cached_count, cost,
  }, "ollama");
}
