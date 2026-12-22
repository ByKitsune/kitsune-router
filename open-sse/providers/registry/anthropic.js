const opus45Lifecycle = {
  deprecated: true,
  deprecationDate: "2027-01-22",
  deprecationNotice: "Anthropic will retire Claude Opus 4.5 on January 22, 2027. Migrate to Claude Opus 5.6, or 5.5 if your account cannot meet the data retention requirement.",
};

export default {
  id: "anthropic",
  priority: 30,
  alias: "anthropic",
  display: {
    name: "Anthropic",
    icon: "smart_toy",
    color: "#D97757",
    textIcon: "AN",
    website: "https://console.anthropic.com",
    notice: {
      apiKeyUrl: "https://console.anthropic.com/settings/keys",
    },
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.anthropic.com/v1/messages",
    format: "claude",
    // Native API-key model discovery is not Claude Code OAuth or a public
    // unauthenticated suggested-model feed. Cursor pages use this same origin.
    modelsFetcher: {
      url: "https://api.anthropic.com/v1/models",
      type: "anthropic",
      authHeader: "x-api-key",
      headers: { "anthropic-version": "2023-06-01" },
      pagination: "anthropic",
    },
    headers: {
      "anthropic-version": "2023-06-01",
      // Native API-key traffic is not the Claude Code OAuth product.
      "Anthropic-Beta": "interleaved-thinking-2025-05-14",
    },
  },
  models: [
    // Native API lineup reviewed 2026-12-22. Mythos is available through
    // authenticated discovery or explicit selection for verified organizations.
    { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
    { id: "claude-fable-5-2", name: "Claude Fable 5.2" },
    { id: "claude-opus-5", name: "Claude Opus 5" },
    { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
    { id: "claude-sonnet-5", name: "Claude Sonnet 5" },
    { id: "claude-haiku-4-5-20251001", name: "Claude Haiku 4.5" },
    { id: "claude-haiku-4-5", name: "Claude Haiku 4.5 (Alias)" },
    { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", description: "Fast Claude for high-volume classification, extraction, routing, and lightweight agents." },
    { id: "claude-fable-5-1", name: "Claude Fable 5.1" },
    { id: "claude-fable-5", name: "Claude Fable 5" },
    { id: "claude-opus-4-8", name: "Claude Opus 4.8" },
    { id: "claude-opus-4-7", name: "Claude Opus 4.7" },
    { id: "claude-opus-4-6", name: "Claude Opus 4.6" },
    { id: "claude-opus-4-5", name: "Claude Opus 4.5 (Alias)", ...opus45Lifecycle },
    { id: "claude-opus-4-5-20251101", name: "Claude Opus 4.5 (2025-11-01)", ...opus45Lifecycle },
    { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
    // Explicit selection only. Keep existing defaults and account restrictions.
    { id: "claude-opus-5-6", name: "Claude Opus 5.6", description: "Requires account eligibility and compatible data retention settings." },
    { id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6", description: "Available on supported accounts and deployments." },
  ],
  serviceKinds: ["llm","imageToText"],
};
