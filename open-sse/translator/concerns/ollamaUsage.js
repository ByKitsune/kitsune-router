import { toOpenAIUsage } from "./usage.js";

// Native chat reports cache-inclusive input and generated output separately.
// An omitted counter is not a measured zero, even on the last NDJSON line.
export function ollamaUsage(record) {
  const input = record.prompt_eval_count !== undefined;
  const output = record.eval_count !== undefined;
  if (!input && !output && record.prompt_eval_cached_count === undefined) return null;
  const usage = toOpenAIUsage({
    prompt_eval_count: record.prompt_eval_count, eval_count: record.eval_count,
    prompt_eval_cached_count: record.prompt_eval_cached_count, cost: record.cost,
  }, "ollama");
  if (!input || !output) {
    if (!input) delete usage.prompt_tokens;
    if (!output) delete usage.completion_tokens;
    delete usage.total_tokens;
    usage.token_counts_partial = true;
  }
  return usage;
}
