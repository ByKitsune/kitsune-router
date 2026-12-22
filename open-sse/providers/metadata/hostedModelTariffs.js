// Exact model tariff observations from the provider's own hosted product.
// These records are independent of subscription quotas and upstream vendor rates.
import { PRICING_RATE_FIELDS } from "../../config/pricingConfig.js";
import { additionalHostedTariffs } from "./hostedTariffs20261222.js";
import { perplexityAgentTariffs } from "./perplexityAgentTariffs.js";
import { siliconFlowTariffs } from "./siliconFlowTariffs.js";
import { VENICE_TOKEN_PRICING_CAPTURES as priorVenice } from "./veniceTokenPricing20261212.js";
import { VENICE_PRICING_DOCUMENTATION, VENICE_TOKEN_PRICING_CAPTURES } from "./veniceTokenPricing.js";

const unknownTokenRates = Object.fromEntries(PRICING_RATE_FIELDS.map(field => [field, null]));
const nebiusTokenFactorySource = {
  url: "https://tokenfactory.nebius.com/api/public/models_info", verifiedAtUtc: "2026-12-12T06:37:03.000Z",
  sha256: "7043854f282011e815275493850d4ddc3681e4d5ea5508f6f5e1a67d529bc51b",
};
const nebiusDocumentation = "https://tokenfactory.nebius.com/model-catalog.md";
// The Agent API quotes cache writes without specifying a cache lifetime.
function agentGptRate(input, output, longOutput, cachedFraction, flex = false) {
  const rates = multiple => ({
    input: input * multiple, output: output * multiple, cached: input * cachedFraction * multiple,
    reasoning: output * multiple,
    tier: { threshold: 272000, input: input * 2 * multiple, output: longOutput * multiple,
      cached: input * 2 * cachedFraction * multiple, reasoning: longOutput * multiple },
  });
  return { ...rates(1), service_tiers: { priority: rates(2), ...(flex && { flex: rates(0.5) }) } };
}

const captures = [
  ...siliconFlowTariffs,
  {
    provider: "groq", preserveCatalogHistory: true,
    source: { url: "https://console.groq.com/docs/models", verifiedAtUtc: "2026-12-06T09:28:28.227Z",
      sha256: "58b411827a0a299ddba23a9146578fce0dad1e3d48bddb785d1581e912273ebe" },
    documentation: "https://console.groq.com/docs/content-moderation",
    note: "Groq's preview model catalog quotes input and output in USD per million tokens.",
    models: {
      "meta-llama/llama-prompt-guard-2-22m": { input: 0.03, output: 0.03 },
      "meta-llama/llama-prompt-guard-2-86m": { input: 0.04, output: 0.04 },
    },
  },
  {
    provider: "groq", preserveCatalogHistory: true,
    source: { url: "https://console.groq.com/docs/model/openai/gpt-oss-safeguard-20b", verifiedAtUtc: "2026-12-06T09:33:00.980Z",
      sha256: "8d1c23dfff466c649f0a5f4f4d5d0302671e67ded3b861011ac9606cbdf5296d" },
    documentation: "https://console.groq.com/docs/content-moderation",
    note: "Groq publishes separate input, cached-input and output rates for its safety model.",
    models: { "openai/gpt-oss-safeguard-20b": { input: 0.17, output: 0.36, cached: 0.09 } },
  },
  {
    provider: "groq",
    source: { url: "https://console.groq.com/docs/model/meta-models/muse-spark-open", verifiedAtUtc: "2026-12-06T09:33:00.974Z",
      sha256: "9b04ebe68b3320a0401b9a6995b0c4cdbfa5927023667ddbcb523c0acc245c21" },
    documentation: "https://console.groq.com/docs/models",
    note: "Groq directs limited-preview customers to sales for access and pricing.",
    capabilities: { contextWindow: 131072, maxOutput: 131072, vision: true, reasoning: true, tools: true, structuredOutput: true },
    limits: { scope: "hosted-chat-enterprise-preview", unverifiedCapabilityFields: ["maxInput"] },
    billing: { kind: "enterprise-quote", quoteStatus: "quote-required", unverifiedPriceFields: PRICING_RATE_FIELDS },
    models: { "meta-models/muse-spark-open": unknownTokenRates },
  },
  {
    provider: "fireworks",
    source: {
      url: "https://docs.fireworks.ai/guides/spot-serverless.md", verifiedAtUtc: "2026-12-03T15:43:34.947Z",
      sha256: "18c3f5184c96b88e35360ef3189fd89effa4b61e21b4e8bbf25fb1cd2d7639e2",
    },
    documentation: "https://docs.fireworks.ai/serverless/pricing.md",
    note: "The Kimi K3 Spot router uses the published Spot rates for input, cached input, and output. Fireworks describes capacity as best effort.",
    models: { "accounts/fireworks/routers/kimi-k3-spot": { input: 1.5, output: 7.5, cached: 0.15 } },
  },
  {
    provider: "chutes",
    source: {
      url: "https://llm.chutes.ai/v1/models", verifiedAtUtc: "2026-11-17T22:55:16.632Z",
      sha256: "9a26553b5c963652ba155a3eeb9be40a607e12e1e25db6f14f571ec02aeda717",
    },
    documentation: "https://www.chutes.ai/docs/help/faq",
    note: "Published prices for the Chutes hosted API. Subscription allowance and invoice amounts depend on the account.",
    models: {
      "deepseek-ai/DeepSeek-V4.1-Flash-1017": { input: 0.3, output: 1.2, cached: 0.03 },
      "deepseek-ai/DeepSeek-V4-Pro-0813": { input: 0.85, output: 2.65, cached: 0.15 },
      "zai-org/GLM-5.3": { input: 1.225, output: 3.85, cached: 0.245 },
      "zai-org/GLM-5.2-Fast": { input: 2.45, output: 7.7, cached: 0.49 },
      "moonshotai/Kimi-K2.7-Code": { input: 0.832, output: 3.5, cached: 0.167 },
      "Qwen/Qwen3.8-Max-0902": { input: 2, output: 6, cached: 0.25 },
      "Qwen/Qwen3.8-2.4T-A95B": { input: 2, output: 6, cached: 0.25 },
      "moonshotai/Kimi-K2.6-TEE": { input: 0.39, output: 1.8, cached: 0.039 },
      "zai-org/GLM-5.1-TEE": { input: 0.9, output: 2.9, cached: 0.09 },
    },
  },
  {
    provider: "kilo-gateway",
    source: {
      url: "https://api.kilo.ai/api/gateway/models", verifiedAtUtc: "2026-11-17T22:55:16.953Z",
      sha256: "49d5b9801fb91540a97f3a65e1f5ff714aec2c6488ab229e1317a78076a31e42",
    },
    documentation: "https://kilo.ai/docs/gateway/usage-and-billing",
    note: "Public Kilo Gateway text rates converted from USD per token. BYOK and account allowances can change the amount charged by Kilo.",
    cacheWriteReferences: {
      "openai/gpt-6.1-terra": 2.5,
      "openai/gpt-6.1-terra-pro": 2.5,
      "moonshotai/kimi-k3.1-pro": 5,
      "google/gemini-4-argon": 0.1875,
      "openai/gpt-6-astra": 25,
      "anthropic/claude-opus-5.5": 5,
    },
    models: {
      "nvidia/nemotron-3.5-super-vl:free": { input: 0, output: 0 },
      "reflection/beam-free": { input: 0, output: 0 },
      "openai/gpt-6.1-terra": { input: 2, output: 7.5, cached: 0.1 },
      "openai/gpt-6.1-terra-pro": { input: 2, output: 7.5, cached: 0.1 },
      "moonshotai/kimi-k3.1-pro": { input: 4, output: 20, cached: 0.2 },
      "google/gemini-4-argon": { input: 2, output: 10, cached: 0.1, reasoning: 10 },
      "openai/gpt-6-astra": { input: 20, output: 75, cached: 2 },
      "anthropic/claude-opus-5.5": { input: 4, output: 20, cached: 0.2 },
    },
  },
  {
    provider: "morph",
    source: {
      url: "https://www.morphllm.com/api/models/json", verifiedAtUtc: "2026-11-17T22:59:13.316Z",
      sha256: "e2c40f90fcf31bdec960cadfb5e4a5a510c3796c39bbff7e4df6c612d6e13c40",
    },
    documentation: "https://docs.morphllm.com/sdk/components/fast-models",
    note: "Current published USD-per-token pricing for exact Morph catalog rows marked ready. The account determines actual charges.",
    models: {
      "morph-glm52-744b": { input: 0.643, output: 1.978, cached: 0.217, cache_creation: 0, cache_creation_1h: null },
      "morph-dsv41flash-1017": { input: 0.059, output: 0.52, cached: 0.005, cache_creation: 0 },
      "morph-glm53-744b": { input: 0.976, output: 4.555, cached: 0.197, cache_creation: 0 },
      "morph-glm53flash": { input: 0.119, output: 0.342, cached: 0.059, cache_creation: 0 },
    },
  },
  {
    provider: "paraloncloud",
    source: {
      url: "https://paraloncloud.com/resources/pay-as-you-go-inference-api", verifiedAtUtc: "2026-11-17T22:55:16.911Z",
      sha256: "b1a6c312cebc24c759ba7a175872c71f887e04a9a2a7f4ce83bd271667bf4988",
    },
    documentation: "https://paraloncloud.com/docs/inference-api",
    note: "Published cash rates for the ParalonCloud inference API. Trial allowance is managed on the provider account.",
    models: {
      "qwen3.8-27b": { input: 0.12, output: 1.7 },
      "qwen3-3b": { input: 0.05, output: 0.2 },
    },
  },
  {
    provider: "kilo-gateway", retainPrevious: true,
    source: {
      url: "https://api.kilo.ai/api/gateway/models", verifiedAtUtc: "2026-12-03T15:45:39.854Z",
      sha256: "015c4b7ec3c4e0187397327056a070d834a62aee00843f97b167b4a2d88998e1",
    },
    documentation: "https://kilo.ai/docs/gateway/usage-and-billing",
    note: "Kilo Gateway USD per million text tokens. Generic cache writes have no published lifetime. Web search and image units are separate.",
    cacheWriteReferences: {
      "openai/gpt-6.1-terra": 1.25, "openai/gpt-6.1-terra-pro": 1.25,
      "openai/gpt-6-astra": 12.5, "google/gemini-4-argon": 0.1875,
    },
    models: {
      "openai/gpt-6.1-terra": { input: 1, output: 5, cached: 0.05 },
      "openai/gpt-6.1-terra-pro": { input: 1, output: 5, cached: 0.05 },
      "openai/gpt-6-astra": { input: 10, output: 50, cached: 1 },
      "google/gemini-4-argon": { input: 4, output: 20, cached: 0.2, reasoning: 10 },
    },
  },
  {
    provider: "kilocode",
    source: {
      url: "https://api.kilo.ai/api/openrouter/models", verifiedAtUtc: "2026-12-15T18:25:01.000Z",
      sha256: "042ab95cf0c68f6c0213cdb7896119f1233856f9dfc093bf98fa4213b4b4e94d",
    },
    documentation: "https://kilo.ai/docs/gateway/usage-and-billing",
    note: "Live unauthenticated Kilo catalog capture: rows with isFree=true and prompt/completion priced at exactly 0. Exact-id zero tariffs only; :free-suffixed rows with non-zero pricing (e.g. ~z-ai/glm-latest:free) are not free and stay excluded (cheaper-inference/OmniRoute#22966).",
    models: {
      "kilo-auto/free": { input: 0, output: 0 },
      "upstage/solar-mini-4-5-free": { input: 0, output: 0 },
      "meta/muse-ember-1.1:free": { input: 0, output: 0 },
      "recursive/flint-v1.1:free": { input: 0, output: 0 },
      "scaledown/toolcall:free": { input: 0, output: 0 },
      "nvidia/nemotron-3.5-super-vl:free": { input: 0, output: 0 },
      "z-ai/glm-5.3:free": { input: 0, output: 0 },
      "nvidia/nemotron-3.5-lightning:free": { input: 0, output: 0 },
      "nvidia/nemotron-3-ultra-550b-a55b:free": { input: 0, output: 0 },
      "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free": { input: 0, output: 0 },
      "openrouter/free": { input: 0, output: 0 },
      "stealth/glyph-cluster": { input: 0, output: 0 },
    },
  },
  {
    provider: "morph", retainPrevious: true,
    source: {
      url: "https://www.morphllm.com/api/models/json", verifiedAtUtc: "2026-12-03T15:45:39.483Z",
      sha256: "439a8a60aefcf3fba152cfba5bc8e9b9d4cfe5e8bd40f6712790ea20cdee5c50",
    },
    documentation: "https://docs.morphllm.com/sdk/components/fast-models",
    note: "Published online text tariff in USD per million tokens. Batch rows reuse some model IDs and have separate rates. Readiness can change independently of the price.",
    models: {
      "morph-glm53-744b": { input: 1.042, output: 4.864, cached: 0.211, cache_creation: 0 },
      "morph-glm53flash": { input: 0.146, output: 0.421, cached: 0.073, cache_creation: 0 },
      "morph-dsv41flash": { input: 0.045, output: 0.4, cached: 0.004, cache_creation: 0 },
      "morph-kimik3": { input: 1.324, output: 9, cached: 0.326, cache_creation: 0 },
      "morph-ergo": { input: 1, output: 3, cached: 0.03, cache_creation: 0 },
      "morph-dsv41flash-1017-fast": { input: 0.6, output: 2.4, cached: 0.014, cache_creation: 0 },
    },
  },
  {
    provider: "perplexity-agent", retainPrevious: true,
    source: {
      url: "https://docs.perplexity.ai/docs/agent-api/models.md", verifiedAtUtc: "2026-12-03T15:45:39.368Z",
      sha256: "fd821be4f5719027bd3d1cdcd3d4c7f9a271be6069141f6fa659cd123149191f",
    },
    documentation: "https://docs.perplexity.ai/docs/agent-api/models.md",
    note: "Perplexity Agent default-processing rates per million tokens. Reasoning is charged at the output rate. Tool charges are separate.",
    models: {
      "google/gemini-4-argon": { input: 4, output: 20, cached: 0.2 },
      "google/gemini-4-carbon": { input: 4, output: 20, cached: 0.2 },
      "google/gemini-4-hydrogen": { input: 1.5, output: 7.5, cached: 0.075 },
      "google/gemini-4-neon": { input: 3, output: 15, cached: 0.15 },
    },
  },
  {
    provider: "venice", retainPrevious: true,
    source: {
      url: "https://api.venice.ai/api/v1/models", verifiedAtUtc: "2026-12-03T15:45:39.342Z",
      sha256: "0dd29abe068f14d145d3120c6a2c6dfc5c75535145c9a260e86097adc2a219e6",
    },
    documentation: "https://docs.venice.ai/overview/pricing",
    note: "The Venice catalog publishes USD and Diem amounts separately. These fields use its USD text token rates.",
    models: { "mistral-small-3-2-24b-instruct": { input: 0.075, output: 0.2 } },
  },
  {
    provider: "groq", retainPrevious: true,
    source: {
      url: "https://console.groq.com/docs/model/openai/gpt-oss-120b", verifiedAtUtc: "2026-12-03T15:47:28.916Z",
      sha256: "c800eb65ec64a37861fe35afb729f518d28d37e76f97222c8407601abffc49a9",
    },
    documentation: "https://console.groq.com/docs/prompt-caching",
    note: "Groq publishes separate input, cached-input and output prices per million tokens for this model.",
    models: { "openai/gpt-oss-120b": { input: 0.33, output: 0.71, cached: 0.17 } },
  },
  {
    provider: "groq", retainPrevious: true,
    source: {
      url: "https://console.groq.com/docs/model/openai/gpt-oss-20b", verifiedAtUtc: "2026-12-03T15:47:28.912Z",
      sha256: "a9aae590f434ce8920e1fdb1c576274edd54586b309d6fb0d5cbd1d2d6838277",
    },
    documentation: "https://console.groq.com/docs/prompt-caching",
    note: "Groq publishes separate input, cached-input and output prices per million tokens for this model.",
    models: { "openai/gpt-oss-20b": { input: 0.17, output: 0.36, cached: 0.09 } },
  },
  {
    provider: "cohere", retainPrevious: true,
    source: {
      url: "https://docs.cohere.com/docs/rate-limits.md", verifiedAtUtc: "2026-12-03T15:52:34.363Z",
      sha256: "83e5955a25c6cefb2f523bce797ee99d2537766da1edea468d78cb3a39a6411d",
    },
    documentation: "https://docs.cohere.com/v2/docs/how-does-cohere-pricing-work.md",
    note: "Cohere lists free, rate-limited evaluation and directs production users of these four variants to sales. API key and model download fees do not establish production token or cache rates.",
    billing: {
      kind: "production-quote-required", quoteStatus: "quote-required", unverifiedPriceFields: PRICING_RATE_FIELDS,
      evaluation: { free: true, requestsPerMinute: 20, monthlyRequests: 1000 },
    },
    models: {
      "command-a-plus-05-2026": unknownTokenRates, "command-a-reasoning-08-2025": unknownTokenRates,
      "command-a-vision-07-2025": unknownTokenRates, "command-a-translate-08-2025": unknownTokenRates,
    },
  },
  {
    provider: "chutes", retainPrevious: true,
    source: {
      url: "https://llm.chutes.ai/v1/models", verifiedAtUtc: "2026-12-06T09:23:20.015Z",
      sha256: "da2c3ccbe0d06fc21dd7e16ae636c462c94a4a1432fc031524b8aa95b8134c51",
    },
    documentation: "https://chutes.ai/pricing",
    note: "The Chutes inference catalog quotes USD per million input, output and cached input tokens. Cache write prices are unpublished.",
    models: { "moonshotai/Kimi-K3-TEE": { input: 1.85, output: 9.5, cached: 0.140045 } },
  },
  {
    provider: "kimchi", retainPrevious: true,
    source: {
      url: "https://docs.kimchi.dev/docs/model-apis-pricing.md", verifiedAtUtc: "2026-12-06T09:28:23.269Z",
      sha256: "09347c5b7c58d3e85fbf7f7c1f12643e0677798df3bc382e72afd5f96347b838",
    },
    documentation: "https://docs.kimchi.dev/docs/model-apis-pricing.md",
    note: "Serverless Cast AI model rates per million tokens. External providers have separate surcharges.",
    models: {
      "kimi-k3": { input: 3, output: 15, cached: 0.3 },
      "deepseek-v4-flash-0731": { input: 0.14, output: 0.28, cached: 0.07 },
      "glm-5.3": { input: 1.4, output: 4.4, cached: 0.14 },
      "glm-5.3-flash": { input: 0.15, output: 0.5, cached: 0.03 },
      "minimax-m3": { input: 0.3, output: 1.2, cached: 0.06 },
      "gemma-4-31b": { input: 0.09, output: 0.34, cached: 0.05 },
      "deepseek-v4.1-flash-1017": { input: 0.3, output: 1.2, cached: 0.006 },
      "kimi-k3.1-pro": { input: 2, output: 10, cached: 0.2 },
      "minimax-m3.1-flash": { input: 0.15, output: 0.6, cached: 0.015 },
      "muse-spark-open-fp4": { input: 1.25, output: 4.25, cached: 0.15 },
      "ergo-1.0": { input: 1, output: 3, cached: 0.03 }
    },
  },
  {
    provider: "together", retainPrevious: true,
    source: {
      url: "https://docs.together.ai/docs/serverless-models.md", verifiedAtUtc: "2026-12-06T09:24:13.330Z",
      sha256: "f1f0cf3782f7fe94c88184e016b4733364d2f441ee47fda934800d7efb529e90",
    },
    documentation: "https://docs.together.ai/docs/serverless-models.md",
    note: "Together serverless Chat rates per million tokens. Dedicated deployments are priced separately.",
    models: {
      "deepseek-ai/DeepSeek-V4.1-Flash-1017-fast": { input: 0.6, output: 2.4, cached: 0.012 },
      "elorian-labs/glimpse-1.0": { input: 0.6, output: 3, cached: 0.06 },
      "meta-models/Muse-Glimmer-30B": { input: 0.35, output: 1.5, cached: 0.04 },
      "MiniMaxAI/MiniMax-M3.1-Flash": { input: 0.15, output: 0.6, cached: 0.015 },
      "moonshotai/Kimi-K3.1-Pro": { input: 2, output: 10, cached: 0.2 },
      "nvidia/NVIDIA-Nemotron-3.5-Super-VL": { input: 0.15, output: 0.5, cached: 0.02 },
      "Prism-ML/Ternary-Bonsai-27B": { input: 0, output: 0 },
      "Qwen/Qwen4-Max": { input: 1.5, output: 4.5, cached: 0.075 },
      "ricursive-ai/Ripple-65B-Preview": { input: 0.2, output: 0.6, cached: 0.02 },
      "stepfun-ai/Step-5": { input: 1, output: 2.7, cached: 0.1 },
      "tencent/Hy4": { input: 0.834, output: 2.501, cached: 0.042 },
      "thinkingmachines/Inkling-2-Small": { input: 0.3, output: 1, cached: 0.03 }
    },
  },
  {
    provider: "fireworks", retainPrevious: true,
    source: {
      url: "https://docs.fireworks.ai/guides/spot-serverless.md", verifiedAtUtc: "2026-12-06T09:26:54.500Z",
      sha256: "18c3f5184c96b88e35360ef3189fd89effa4b61e21b4e8bbf25fb1cd2d7639e2",
    },
    documentation: "https://docs.fireworks.ai/guides/spot-serverless.md",
    note: "Standard and Spot prices are specific to these model IDs. Spot uses best-effort capacity.",
    models: {
      "accounts/fireworks/models/glm-5p3": { input: 1.4, output: 4.4, cached: 0.26 },
      "accounts/fireworks/models/kimi-k3": { input: 3, output: 15, cached: 0.3 },
      "accounts/fireworks/models/deepseek-v4p1-flash": { input: 0.3, output: 1.2, cached: 0.006 },
      "accounts/fireworks/models/deepseek-v4p1-flash-1017": { input: 0.3, output: 1.2, cached: 0.006 },
      "accounts/fireworks/routers/deepseek-v4p1-flash-spot": { input: 0.15, output: 0.6, cached: 0.003 },
      "accounts/fireworks/routers/deepseek-v4p1-flash-1017-spot": { input: 0.15, output: 0.6, cached: 0.003 }
    },
  },
  {
    provider: "perplexity-agent", retainPrevious: true,
    source: {
      url: "https://docs.perplexity.ai/docs/agent-api/models.md", verifiedAtUtc: "2026-12-06T09:24:13.060Z",
      sha256: "ddd5a0b6be1172c861d6cc570034f503765ddeeb11674324ddda4ca5c5ce6f11",
    },
    documentation: "https://docs.perplexity.ai/docs/agent-api/models.md",
    cacheWriteReferences: {
      "openai/gpt-6.2-sol": { rate: 2.5, tier: { threshold: 272000, rate: 5 } },
      "openai/gpt-6.2-astra": { rate: 10, tier: { threshold: 272000, rate: 20 } },
      "openai/gpt-5.6-sol": { rate: 6.25, tier: { threshold: 272000, rate: 12.5 } },
      "anthropic/claude-haiku-5-5": { rate: 0.125, tier: { threshold: 100000, rate: 0.625 } },
      "anthropic/claude-fable-5-2": 10,
    },
    note: "Agent API default-processing USD per million tokens. GPT-6.2 priority prices are double the published base rates. The explicit Flex request is unavailable.",
    models: {
      "openai/gpt-6.2-sol": agentGptRate(2, 10, 15, 0.05),
      "openai/gpt-6.2-astra": agentGptRate(8, 40, 60, 0.05),
      "openai/gpt-5.6-sol": agentGptRate(5, 30, 45, 0.1, true),
      "anthropic/claude-haiku-5-5": { input: 0.1, output: 0.5, cached: 0.01,
        tier: { threshold: 100000, input: 0.5, output: 2.5, cached: 0.05 } },
      "anthropic/claude-fable-5-2": { input: 8, output: 40, cached: 0.2 },
    },
  },
  {
    provider: "chutes", retainPrevious: true, preserveCatalogHistory: true,
    source: {
      url: "https://llm.chutes.ai/v1/models", verifiedAtUtc: "2026-12-12T06:07:20.000Z",
      sha256: "069094b0b34017ab6bd300271a7f635d43b61d84100f84e5a9d0d0323a771e34",
    },
    documentation: "https://chutes.ai/pricing",
    note: "Public Chutes prompt, completion and cached-input rates in USD per million tokens at the catalog observation. Account charges and cache-write rates are separate.",
    models: {
      "Amazon-FMR/Ergo-TEE": { input: 0.85, output: 2.65, cached: 0.028475 },
      "coder3101/gemma-4-31B-it-heretic-TEE": { input: 0.4, output: 1.2, cached: 0.2 },
      "dealignai/DeepSeek-V4.1-Flash-1017-UNCENSORED-TEE": { input: 0.35, output: 1.4, cached: 0.049 },
      "dealignai/GLM-5.3-Flash-UNCENSORED-TEE": { input: 0.165, output: 0.55, cached: 0.076065 },
      "google/gemma-4-26B-A4B-it-TEE": { input: 0.032, output: 0.117, cached: 0.00864 },
      "google/gemma-4-31B-turbo-TEE": { input: 0.12, output: 0.37, cached: 0.0708 },
      "orcarouter/Qwen3.8-27B-Uncensored-TEE": { input: 0.06, output: 1.5, cached: 0.03 },
      "Qwen/Qwen3.5-27B-TEE": { input: 0.18, output: 1.5, cached: 0.045 },
      "Qwen/Qwen3.6-27B-TEE": { input: 0.249, output: 2.43, cached: 0.09462 },
      "Qwen/Qwen3.8-27B-TEE": { input: 0.06, output: 1.25, cached: 0.01632 },
      "Qwen/Qwen4-35B-A3B-TEE": { input: 0.039, output: 0.29, cached: 0.002925 },
      "Qwen/Qwen4-Max": { input: 1.5, output: 4.5, cached: 0.075 },
      "thinkingmachines/Inkling-2-Mini-TEE": { input: 0.0241, output: 0.0965, cached: 0.0113993 },
      "zai-org/GLM-5.1-TEE": { input: 0.94, output: 2.95, cached: 0.17014 },
    },
  },
  {
    provider: "together", retainPrevious: true,
    source: {
      url: "https://docs.together.ai/docs/serverless/models.md", verifiedAtUtc: "2026-12-12T06:07:21.000Z",
      sha256: "66347715fa215e0ffc8962905bafc6b8daf6e12bc0f8b6309151774baf796590",
    },
    documentation: "https://docs.together.ai/docs/serverless/models.md#chat-models",
    note: "The ordinary serverless chat endpoint uses the standard published list. US-only inference and dedicated deployments have separate pricing.",
    models: { "zai-org/GLM-5.3": { input: 1.26, output: 3.96, cached: 0.234 } },
  },
  {
    provider: "mistral",
    source: {"url": "https://docs.mistral.ai/llms/models/mistral-5-flash/llms.txt", "sha256": "da3ca93ca7582eec2637bed4d426fa10a451c3259b3649d7334ed0043b45ef27", "verifiedAtUtc": "2026-12-22T16:52:58.359Z"},
    documentation: "https://docs.mistral.ai/llms/models/mistral-5-flash/llms.txt",
    note: "Mistral public preview. Standard text rates in USD per million tokens.",
    capabilities: {
      contextWindow: 1048576, maxOutput: 256000, vision: true, structuredOutput: true,
      tools: true, reasoning: true, thinkingEffortSupported: true, thinkingEfforts: ["low", "high", "max"],
    },
    models: {
      "mistral-5-flash": {"input": 0.21, "output": 0.6, "cached": 0.025},
      "mistral-5-0-flash": {"input": 0.21, "output": 0.6, "cached": 0.025},
    },
  },
  {
    provider: "mistral",
    source: {"url": "https://docs.mistral.ai/llms/models/mistral-5-nano/llms.txt", "sha256": "457a8b0cd9dd8fc6dc2676e59b2bf399f0379a69781fd34638d3af91faeb4f3f", "verifiedAtUtc": "2026-12-22T16:52:58.565Z"},
    documentation: "https://docs.mistral.ai/llms/models/mistral-5-nano/llms.txt",
    note: "Mistral public preview. Standard text rates in USD per million tokens.",
    capabilities: {
      contextWindow: 1048576, maxOutput: 256000, vision: true, structuredOutput: true,
      tools: true, reasoning: true, thinkingEffortSupported: true, thinkingEfforts: ["low", "high", "max"],
    },
    models: {
      "mistral-5-nano": {"input": 0.105, "output": 0.3, "cached": 0.0125},
      "mistral-5-0-nano": {"input": 0.105, "output": 0.3, "cached": 0.0125},
    },
  },
  ...[...priorVenice, ...VENICE_TOKEN_PRICING_CAPTURES].map(({ kind, ...capture }) => ({
    ...capture,
    provider: "venice", retainPrevious: true, preserveCatalogHistory: true,
    documentation: VENICE_PRICING_DOCUMENTATION,
    billing: { unit: kind === "embedding" ? "1M input tokens" : "1M tokens" },
    note: kind === "embedding" ? "Venice bills embedding input tokens in USD. Vector dimensions do not enter the quote."
      : "Published Venice USD rates. Service fees, account credits and Diem are separate. The long-context rate applies to the full request above its threshold.",
  })),
  {
    provider: "nebius", retainPrevious: true,
    source: nebiusTokenFactorySource, documentation: nebiusDocumentation,
    billing: { unit: "1M input tokens", region: "eu-north1" },
    note: "Public Token Factory serverless embedding quote for the exact regional flavor. Account access remains unverified.",
    models: { "Qwen/Qwen3-Embedding-8B": { input: 0.01, output: 0 } },
  },
  {
    provider: "nebius", source: nebiusTokenFactorySource, documentation: nebiusDocumentation,
    billing: { region: "us-north1" },
    note: "Public Token Factory serverless quote for the exact regional flavor. Account access remains unverified.",
    models: {
      "zai-org/GLM-5.3-Flash": { input: 0.15, output: 0.5, cached: 0.03 },
      "nvidia/Nemotron-3.5-Super-VL": { input: 0.3, output: 0.9, cached: 0.06 },
    },
  },
  {
    provider: "nebius", source: nebiusTokenFactorySource, documentation: nebiusDocumentation,
    billing: { region: "eu-north1" },
    note: "Public Token Factory serverless quote for the exact regional flavor. Account access remains unverified.",
    models: { "nvidia/Nemotron-3_5-Lightning": { input: 0.06, output: 0.24, cached: 0.03 } },
  },
  {
    provider: "perplexity-agent",
    source: {
      url: "https://docs.perplexity.ai/docs/agent-api/models.md", verifiedAtUtc: "2026-12-12T06:37:35.000Z",
      sha256: "9c5876a90ac770d49e7d3727d25f6c729bce8a038e3fdfa7d465b468c9ebf09c",
    },
    documentation: "https://docs.perplexity.ai/docs/agent-api/models.md#service-tiers",
    note: "Agent API standard USD rates with priority at twice the standard price. This model rejects explicit Flex. The document lists cache writes without a verified lifetime.",
    cacheWriteReferences: { "openai/gpt-6.3-astra": { rate: 10, tier: { threshold: 272000, rate: 20 } } },
    models: { "openai/gpt-6.3-astra": agentGptRate(8, 40, 60, 0.05) },
  },
  ...additionalHostedTariffs,
  ...perplexityAgentTariffs(agentGptRate),
];

export function applyHostedModelTariffs(metadata) {
  for (const { provider, source, documentation, note, models, cacheWriteReferences, retainPrevious, preserveCatalogHistory, billing, limits, capabilities } of captures) {
    const records = metadata[provider] ||= {};
    for (const [model, pricing] of Object.entries(models)) {
      const cacheWrite = cacheWriteReferences?.[model];
      const previous = records[model] || {};
      const free = pricing.input === 0 && pricing.output === 0;
      const rates = { reasoning: pricing.output, ...pricing };
      const history = [...(previous.provenance?.tariffHistory || [])];
      if (retainPrevious && previous.pricing) {
        const priorEnd = previous.billing?.effectiveUntil;
        history.push({
          from: previous.billing?.effectiveFrom,
          until: priorEnd && Date.parse(priorEnd) < Date.parse(source.verifiedAtUtc) ? priorEnd : source.verifiedAtUtc,
          pricing: previous.pricing,
        });
      }
      records[model] = {
        ...previous,
        ...(capabilities && { capabilities: { ...previous.capabilities, ...capabilities } }),
        ...(limits && { limits: { ...previous.limits, ...limits } }),
        pricing,
        sources: [...new Set([...(previous.sources || []), source.url, documentation])],
        billing: {
          ...previous.billing,
          kind: free ? "free-promotion" : "metered",
          currency: "USD", unit: "1M tokens", effectiveFrom: source.verifiedAtUtc, reviewedAt: source.verifiedAtUtc.slice(0, 10), invoiceVerified: false,
          ...(previous.billing?.unverifiedPriceFields && {
            unverifiedPriceFields: PRICING_RATE_FIELDS.filter(field => !Number.isFinite(rates[field])),
          }),
          ...billing,
          ...(cacheWrite !== undefined && {
            cacheWriteReference: { ...(typeof cacheWrite === "number" ? { rate: cacheWrite } : cacheWrite), lifetime: null },
          }),
          note: free ? "The publisher lists zero text input and output rates. Availability can change." : note,
        },
        provenance: { ...previous.provenance, catalog: source, ...(history.length && { tariffHistory: history }),
          ...(preserveCatalogHistory && !Object.keys(previous).length && { catalogEstimateBeforeReview: true }) },
      };
    }
  }
}

export const HOSTED_TARIFF_MODELS = {};
for (const { provider, models } of captures) {
  const ids = HOSTED_TARIFF_MODELS[provider] ||= new Set();
  for (const model of Object.keys(models)) ids.add(model);
}
