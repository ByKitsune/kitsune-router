// First present field wins, including explicit zero or null. The SQLite
// history filter and the dashboard must select the same counter.
export const REQUEST_DETAIL_TOKEN_FIELDS = {
  input: ["prompt_tokens", "input_tokens", "promptTokenCount", "prompt_token_count"],
  cached: ["cached_tokens", "cache_read_input_tokens", "cachedContentTokenCount", "cached_content_token_count"],
  creation: ["cache_creation_input_tokens", "cache_creation_tokens"],
  output: ["completion_tokens", "output_tokens", "candidatesTokenCount", "candidates_token_count"],
  reasoning: ["reasoning_tokens", "thoughtsTokenCount", "thoughts_token_count"],
  toolInput: ["tool_use_prompt_token_count", "toolUsePromptTokenCount"],
  total: ["total_tokens", "totalTokenCount", "total_token_count"],
};

export function validDetailCount(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0;
  return typeof value === "string" && /^ *[0-9]+ *$/.test(value) && Number.isSafeInteger(Number(value));
}
