// Model metadata registry
// Only define models that differ from DEFAULT_MODEL_INFO
// Custom entries are merged over default
const DEFAULT_MODEL_INFO = {
  type: ["chat"],
  contextWindow: 200000,
};

export const MODEL_INFO = {};

export function getModelInfo(modelId) {
  return { ...DEFAULT_MODEL_INFO, ...MODEL_INFO[modelId] };
}

export function isGemini4Model(model) {
  return /(?:^|\/)gemini-(?:4(?:$|[-.])|helium$)/i.test(String(model || ""));
}

export function isGpt62Model(model) {
  return /(?:^|\/)gpt-6\.2-(?:astra|sol)$/i.test(String(model || ""));
}

export function isGpt63AstraModel(model) {
  return model === "gpt-6.3-astra";
}

export function usesOpenAIModernPromptCache(model) {
  return isGpt63AstraModel(model) || /^(?:gpt-5\.6(?:-(?:sol|terra|luna))?|gpt-6-(?:astra|sol|luna)|gpt-6\.1-(?:sol|terra)|gpt-6\.2-(?:astra|sol))$/.test(model);
}

export const OPENAI_PROMPT_CACHE_TTLS = ["30m", "12h"];

export const OPENAI_REASONING_NONE_OMIT_MODELS = ["gpt-6-astra"];
export const OPENAI_REASONING_MINIMAL_AS_LOW_MODELS = ["gpt-6-astra", "gpt-6.1-sol"];
