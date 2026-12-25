// Only these public listings have a free-model filter. An authenticated
// modelsFetcher contract (e.g. type "openai") is not a free suggestion source.
export const MODEL_SUGGESTION_FILTERS = Object.freeze({
  openrouter: "openrouter-free",
  opencode: "opencode-free",
  mimo: "mimo-free",
});
export const MODEL_SUGGESTION_TIMEOUT_MS = 10_000;
