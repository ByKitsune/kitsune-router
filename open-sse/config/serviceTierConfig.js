// First-party evidence captured 2026-10-21. Speed is not a reasoning level or a
// different model. Keep exact capabilities separate from account entitlement.
// https://developers.openai.com/api/docs/pricing (Fast table)
export const OPENAI_HEALTHCARE_MODELS = ["gpt-6.3-astra-healthcare", "gpt-6.2-astra-healthcare", "gpt-6.2-sol-healthcare", "gpt-6-astra-healthcare", "gpt-6.1-sol-healthcare", "gpt-6.1-terra-healthcare", "gpt-6-luna-healthcare"];
export const OPENAI_FAST_MODELS = [
  "gpt-6.3-astra",
  // GPT-6.2: OpenAI public pricing capture 2026-11-17 UTC.
  "gpt-6.2-astra", "gpt-6.2-sol",
  ...OPENAI_HEALTHCARE_MODELS,
  // GPT-6.1 Terra: independently reviewed public pricing capture 2026-10-28 UTC.
  "gpt-6-astra", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-sol", "gpt-6-luna",
  "gpt-5.6", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5", "gpt-5.4",
  "gpt-5.4-mini", "gpt-5.2", "gpt-5.1", "gpt-5", "gpt-5-mini",
  "gpt-4.1", "gpt-4.1-mini", "gpt-4.1-nano", "gpt-4o", "gpt-4o-2024-05-13",
  "gpt-4o-mini", "o3", "o4-mini", "gpt-5.3-codex",
];
// https://developers.openai.com/api/docs/guides/ultrafast-mode
// https://developers.openai.com/api/docs/changelog (2026-10-08 Sol 6.1)
export const OPENAI_ULTRAFAST_MODELS = ["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-astra", "gpt-6.1-sol"];
export const OPENAI_MODELS_WITHOUT_FLEX = ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol"];
// A newer account-specific catalog may override these documented model limits.
export const CODEX_NO_ULTRAFAST_MODELS = [
  "gpt-6.3-astra",
  "gpt-6-sol", "gpt-6-luna", "gpt-5.6-terra", "gpt-5.6-luna",
  "gpt-5.5", "gpt-5.4", "gpt-5.4-mini", "gpt-5.3-codex", "gpt-5.3-codex-spark",
];
// https://developers.openai.com/codex/agent-configuration/speed
// Generic `pro`/`enterprise`/`edu` are deliberately NOT enough to decide access.
export const CODEX_NO_ULTRAFAST_PLANS = ["free", "go", "plus", "team", "business", "pro_100", "enterprise_legacy"];
export const CODEX_LIMITED_ULTRAFAST_PLANS = { pro_200: ["gpt-6.2-sol"] };
export const OPENAI_ULTRAFAST_REGIONS = {
  "gpt-6.2-astra": ["global", "us"],
  "gpt-6.2-sol": ["global", "us"],
  "gpt-6-astra": ["global", "us"],
  "gpt-6.1-sol": ["global", "us", "eu"],
};
// The Fast guide lists these exclusions for European inference residency.
export const OPENAI_FAST_UNSUPPORTED_REGIONS = {
  "gpt-6-astra": ["eu"],
  "gpt-6-sol": ["eu"],
};
export const SERVICE_TIER_MODES = ["auto", "default", "fast", "ultrafast"];
export const SERVICE_TIER_WIRE_VALUES = [...SERVICE_TIER_MODES, "priority", "flex", "scale"];
