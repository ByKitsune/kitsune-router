import { withGatewayChatModels } from "../models/gatewayChatModels.js";

export default {
  id: "vercel-ai-gateway",
  priority: 160,
  alias: "vercel-ai-gateway",
  aliases: [
    "vercel",
  ],
  uiAlias: "vercel",
  display: {
    name: "Vercel AI Gateway",
    icon: "deployed_code",
    color: "#111827",
    textIcon: "VG",
    website: "https://vercel.com/ai-gateway",
    notice: {
      text: "Unified OpenAI-compatible endpoint from Vercel. Use your AI Gateway API key, then pick models with provider/model IDs like anthropic/claude-sonnet-4.6 or openai/gpt-5.4.",
      apiKeyUrl: "https://vercel.com/dashboard/~/ai-gateway",
    },
  },
  category: "apikey",
  transport: {
    baseUrl: "https://ai-gateway.vercel.sh/v1/chat/completions",
    thinkingFormat: "openai",
    retry: {
      "429": 2,
    },
    usage: {
      url: "https://ai-gateway.vercel.sh/v1/credits",
    },
  },
  models: withGatewayChatModels("vercel-ai-gateway", [
    { id: "recursive/flint-v1.1", name: "Flint v1.1", supportedFormats: ["openai"] },
    { id: "subquadratic/subq-savant-1.4", name: "SubQ Savant 1.4", supportedFormats: ["openai"] },
    // Chat routes verified in the December 12 publisher catalog.
    { id: "meta/muse-ember-1.1", name: "Muse Ember 1.1", kind: "llm", catalogFallback: true },
    { id: "openai/gpt-6.3-astra", name: "GPT-6.3 Astra", kind: "llm", catalogFallback: true },
    { id: "openai/gpt-6.3-astra-fast", name: "GPT-6.3 Astra (Fast)", kind: "llm", catalogFallback: true },
  ]),
  serviceKinds: ["llm","embedding","image","imageToText","webSearch"],
  embeddingConfig: { baseUrl: "https://ai-gateway.vercel.sh/v1/embeddings" },
  imageConfig: { baseUrl: "https://ai-gateway.vercel.sh/v1/images/generations" },
  searchViaChat: { defaultModel: "openai/gpt-4o-mini", pricingUrl: "https://vercel.com/docs/ai-gateway/pricing" },
  modelsFetcher: { url: "https://ai-gateway.vercel.sh/v1/models", type: "openai" },
  passthroughModels: true,
  features: {
    usage: true,
    usageApikey: true,
  },
};
