// Perplexity's Agent API prices are specific to the namespaced Responses routes.
// Source capture retained in docs/audit/data/2026-12-22-primary-pricing-captures.json.
const source = {
  url: "https://docs.perplexity.ai/docs/agent-api/models.md",
  verifiedAtUtc: "2026-12-22T16:52:08.623Z",
  sha256: "827ada6bc982283a4a4edee47508db912f933ec827665680217090b7bb227e75",
};
const limits = {
  authenticatedRouteVerified: false,
  unverifiedCapabilityFields: ["contextWindow", "maxInput", "maxOutput"],
};
const capture = {
  provider: "perplexity-agent", source, documentation: source.url, limits,
  retainPrevious: true, preserveCatalogHistory: true,
  note: "Agent API default processing per million tokens. Tool fees are separate.",
};

export function perplexityAgentTariffs(agentGptRate) {
  return [
    {
      ...capture,
      models: {
        "anthropic/claude-opus-5-6": { input: 4, output: 20, cached: 0.2 },
        "anthropic/claude-fable-5-2": { input: 8, output: 40, cached: 0.2 },
      },
      limits: { ...limits, accountEligibility: "non-zdr-access-required" },
      cacheWriteReferences: { "anthropic/claude-opus-5-6": 5, "anthropic/claude-fable-5-2": 10 },
      note: "Agent API default processing requires non-ZDR model access. Tool fees are separate.",
    },
    {
      ...capture,
      models: { "anthropic/claude-sonnet-5-6": { input: 2, output: 10, cached: 0.1 } },
      cacheWriteReferences: { "anthropic/claude-sonnet-5-6": 2.5 },
    },
    {
      ...capture,
      models: { "openai/gpt-6.1-terra": agentGptRate(1, 5, 7.5, 0.05, true) },
      cacheWriteReferences: { "openai/gpt-6.1-terra": { rate: 1.25, tier: { threshold: 272000, rate: 2.5 } } },
      documentation: source.url + "#service-tiers",
      note: "Agent API Flex uses half the listed rate. Priority and its Fast alias use twice the listed rate. Tool fees are separate.",
    },
    {
      ...capture,
      models: { "google/gemini-helium": { input: 1.5, output: 7.5, cached: 0.075 } },
      cacheWriteReferences: { "google/gemini-helium": 1.5 },
    },
    {
      ...capture,
      models: { "perplexity/hydra-1-flash": { input: 0.15, output: 0.5, cached: 0.03 } },
      cacheWriteReferences: { "perplexity/hydra-1-flash": 0.15 },
      limits: { ...limits, note: "For structured output, request a JSON object and list every schema key in the prompt." },
    },
  ];
}
