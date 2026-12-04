// Exact model tariff observations from the provider's own hosted product.
// These records are independent of subscription quotas and upstream vendor rates.
import { PRICING_RATE_FIELDS } from "../../config/pricingConfig.js";

const unknownTokenRates = Object.fromEntries(PRICING_RATE_FIELDS.map(field => [field, null]));
const captures = [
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
];

export function applyHostedModelTariffs(metadata) {
  for (const { provider, source, documentation, note, models, cacheWriteReferences, retainPrevious, billing } of captures) {
    const records = metadata[provider] ||= {};
    for (const [model, pricing] of Object.entries(models)) {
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
          ...(cacheWriteReferences?.[model] !== undefined && {
            cacheWriteReference: { rate: cacheWriteReferences[model], lifetime: null },
          }),
          note: free ? "The current public Kilo catalog lists zero text input and output rates. Availability can change." : note,
        },
        provenance: { ...previous.provenance, catalog: source, ...(history.length && { tariffHistory: history }) },
      };
    }
  }
}

export const HOSTED_TARIFF_MODELS = {};
for (const { provider, models } of captures) {
  const ids = HOSTED_TARIFF_MODELS[provider] ||= new Set();
  for (const model of Object.keys(models)) ids.add(model);
}
