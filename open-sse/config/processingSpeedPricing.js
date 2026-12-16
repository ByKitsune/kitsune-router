// Native public OpenAI API quotes only, USD per million tokens. These are not
// Codex subscription credits, reseller estimates, or account entitlement.
// Every numeric rate is a literal table cell, never a speed multiplier.
import { parsePricingTimestamp } from "./timeOfUsePricing.js";
import { OPENAI_HEALTHCARE_MODELS } from "./serviceTierConfig.js";

export const OPENAI_TOKEN_PRICING_SOURCE = {
  url: "https://developers.openai.com/api/docs/pricing.md",
  capturedAtUtc: "2026-10-21T10:47:37.142421Z",
  sha256: "129d6019819379a6f30edc0811d4631ddb085dcd4b3b1d0012a945cd1af1bfbf",
  currency: "USD",
  unit: "1M tokens",
};

// Terra was published after the 2026-10-21 capture. Regional pricing is
// informational: the current cost calculator has no regional-endpoint input and
// cannot apply the documented uplift to these global token rates.
export const OPENAI_TERRA_TOKEN_PRICING_SOURCE = {
  url: "https://developers.openai.com/api/docs/pricing.md",
  capturedAtUtc: "2026-10-28T18:02:28Z",
  sha256: "93d302a9b7a384877533bc3ab5bb48eebf4b56bd6add0f194095054b2a13f952",
  currency: "USD",
  unit: "1M tokens",
  regionalProcessing: {
    uplift: 0.1,
    source: "https://developers.openai.com/api/docs/guides/your-data.md",
    capturedAtUtc: "2026-10-28T18:12:00Z",
    sha256: "d527075387065bc57754b177f356d86dc65dcf7a7434d67ea4e7fdbeafbc82f3",
    note: "Eligible regional data-residency endpoints incur a 10% uplift. GPT-6.1 Terra supports US and EU residency; EU supports Standard, Fast, Flex and Batch. Eligibility is account-specific.",
  },
};

export const OPENAI_GPT_62_TOKEN_PRICING_SOURCE = {
  url: "https://developers.openai.com/api/docs/pricing.md",
  capturedAtUtc: "2026-11-17T21:32:11Z",
  sha256: "427698a0c4f1cf4abb2569cb0f9a4ca7fcacfa2f45d61a75f221f0b590ac5114",
  currency: "USD",
  unit: "1M tokens",
};

export const OPENAI_GPT_63_TOKEN_PRICING_SOURCE = {
  url: "https://developers.openai.com/api/docs/pricing.md",
  capturedAtUtc: "2026-12-12T06:05:23Z",
  sha256: "2301e924118d49f37bc8260114bde9bef306e20ba1676746f84f9ac4d80bebde",
  currency: "USD",
  unit: "1M text tokens",
};

export const OPENAI_GPT_56_SOL_TOKEN_PRICING_SOURCE = {
  url: "https://developers.openai.com/api/docs/pricing.md",
  capturedAtUtc: "2026-12-02T12:25:55.735Z",
  sha256: "432daad44eba4b9fab3ced8bd72d58c15bbb28080d4e4742dfa0a8644f87e00d",
};

// The announcement gives a minimum promotional period. The first confirmed
// list observation is later than that period and does not date the transition.
export const OPENAI_GPT_56_SOL_PROMOTION = Object.freeze({
  from: "2026-08-22T00:00:00Z",
  guaranteedThrough: "2026-11-21",
  guaranteedUntil: "2026-11-22T00:00:00Z",
  source: "https://developers.openai.com/api/docs/changelog#aug-21",
});

// March 1 at midnight in Pacific Standard Time (UTC−08:00).
export const OPENAI_GPT_62_ULTRAFAST_LIST_RATE_FROM = "2027-03-01T08:00:00Z";

// A dash/unpublished component is unknown, not free or a Standard fallback.
// Output includes reasoning. Native 30m/12h writes replace ordinary input for
// those tokens; they are not Anthropic 5m/1h cache_creation fees.
const unknownComponents = {
  input: null, output: null, cached: null, reasoning: null,
  cache_creation: null, cache_creation_1h: null,
  cache_write_30m: null, cache_write_12h: null,
};
const tokenQuote = rates => ({
  ...unknownComponents,
  reasoning: rates.output ?? null,
  ...rates,
  ...(rates.tier ? { tier: { ...unknownComponents, reasoning: rates.tier.output ?? null, ...rates.tier } } : {}),
});
const tokenQuotes = rows => Object.fromEntries(Object.entries(rows).map(([model, rates]) => [model, tokenQuote(rates)]));

// Launch was announced November 24 without a UTC start time. Bound estimates
// to complete days covered by the published promotion.
export const OPENAI_HEALTHCARE_PROMOTION = {
  effectiveFrom: "2026-11-25T00:00:00Z", effectiveUntil: "2027-01-01T00:00:00Z",
  source: "https://developers.openai.com/api/docs/pricing#healthcare-model-configurations",
};

// All literal Standard text-token rows: flagship/legacy, Cyber, Rosalind, and
// specialized text/embedding/moderation tables. Audio/image modality tariffs,
// per-character/minute prices, tools, and fine-tuned rates are separate units.
// Restricted IDs here are factual quotes, not registry recommendations.
export const OPENAI_STANDARD_TOKEN_PRICING = tokenQuotes({
  "gpt-6.3-astra-healthcare": { input: 8, output: 40, cached: 0.4, cache_write_30m: 10, cache_write_12h: 20, tier: { threshold: 272000, inclusive: false, input: 16, output: 60, cached: 0.8, cache_write_30m: 20, cache_write_12h: 40 } },
  "gpt-6.2-astra-healthcare": { input: 8, output: 40, cached: 0.4, cache_write_30m: 10, cache_write_12h: 20, tier: { threshold: 272000, inclusive: false, input: 16, output: 60, cached: 0.8, cache_write_30m: 20, cache_write_12h: 40 } },
  "gpt-6.2-sol-healthcare": { input: 2, output: 10, cached: 0.1, cache_write_30m: 2.5, cache_write_12h: 5, tier: { threshold: 272000, inclusive: false, input: 4, output: 15, cached: 0.2, cache_write_30m: 5, cache_write_12h: 10 } },
  "gpt-6-astra-healthcare": { input: 10, output: 50, cached: 1, tier: { threshold: 272000, inclusive: false, input: 20, output: 75, cached: 2 } },
  "gpt-6.1-sol-healthcare": { input: 2, output: 10, cached: 0.1, tier: { threshold: 272000, inclusive: false, input: 4, output: 15, cached: 0.2 } },
  "gpt-6.1-terra-healthcare": { input: 1, output: 5, cached: 0.05, cache_write_30m: 1.25, cache_write_12h: 2.5, tier: { threshold: 272000, inclusive: false, input: 2, output: 7.5, cached: 0.1, cache_write_30m: 2.5, cache_write_12h: 5 } },
  "gpt-6-luna-healthcare": { input: 0.1, output: 0.5, cached: 0.01, cache_write_30m: 0.125, cache_write_12h: 0.25, tier: { threshold: 272000, inclusive: false, input: 0.2, output: 0.75, cached: 0.02, cache_write_30m: 0.25, cache_write_12h: 0.5 } },
  "gpt-6.3-astra": { input: 8, output: 40, cached: 0.4, cache_write_30m: 10, cache_write_12h: 20, tier: { threshold: 272000, inclusive: false, input: 16, output: 60, cached: 0.8, cache_write_30m: 20, cache_write_12h: 40 } },
  "gpt-6.2-astra": { input: 8, output: 40, cached: 0.4, cache_write_30m: 10, cache_write_12h: 20, tier: { threshold: 272000, inclusive: false, input: 16, output: 60, cached: 0.8, cache_write_30m: 20, cache_write_12h: 40 } },
  "gpt-6.2-sol": { input: 2, output: 10, cached: 0.1, cache_write_30m: 2.5, cache_write_12h: 5, tier: { threshold: 272000, inclusive: false, input: 4, output: 15, cached: 0.2, cache_write_30m: 5, cache_write_12h: 10 } },
  "gpt-6-astra": { input: 10, output: 50, cached: 1, cache_write_30m: 12.5, cache_write_12h: 25, tier: { threshold: 272000, inclusive: false, input: 20, output: 75, cached: 2, cache_write_30m: 25, cache_write_12h: 50 } },
  "gpt-6.1-sol": { input: 2, output: 10, cached: 0.1, cache_write_30m: 2.5, cache_write_12h: 5, tier: { threshold: 272000, inclusive: false, input: 4, output: 15, cached: 0.2, cache_write_30m: 5, cache_write_12h: 10 } },
  "gpt-6.1-terra": { input: 1, output: 5, cached: 0.05, cache_write_30m: 1.25, cache_write_12h: 2.5, tier: { threshold: 272000, inclusive: false, input: 2, output: 7.5, cached: 0.1, cache_write_30m: 2.5, cache_write_12h: 5 } },
  "gpt-6-luna": { input: 0.1, output: 0.5, cached: 0.01, cache_write_30m: 0.125, cache_write_12h: 0.25, tier: { threshold: 272000, inclusive: false, input: 0.2, output: 0.75, cached: 0.02, cache_write_30m: 0.25, cache_write_12h: 0.5 } },
  "gpt-6-sol": { input: 2, output: 10, cached: 0.2, cache_write_30m: 2.5, cache_write_12h: 5, tier: { threshold: 272000, inclusive: false, input: 4, output: 15, cached: 0.4, cache_write_30m: 5, cache_write_12h: 10 } },
  "gpt-5.6-sol": { input: 5, output: 30, cached: 0.5, cache_write_30m: 6.25, cache_write_12h: 12.5, tier: { threshold: 272000, inclusive: false, input: 10, output: 45, cached: 1, cache_write_30m: 12.5, cache_write_12h: 25 } },
  "gpt-5.6-terra": { input: 2, output: 12, cached: 0.2, cache_write_30m: 2.5, cache_write_12h: 5, tier: { threshold: 272000, inclusive: false, input: 4, output: 18, cached: 0.4, cache_write_30m: 5, cache_write_12h: 10 } },
  "gpt-5.6-luna": { input: 0.2, output: 1.2, cached: 0.02, cache_write_30m: 0.25, cache_write_12h: 0.5, tier: { threshold: 272000, inclusive: false, input: 0.4, output: 1.8, cached: 0.04, cache_write_30m: 0.5, cache_write_12h: 1 } },
  "gpt-5.5": { input: 5, output: 30, cached: 0.5, tier: { threshold: 272000, inclusive: false, input: 10, output: 45, cached: 1 } },
  "gpt-5.5-pro": { input: 30, output: 180, tier: { threshold: 272000, inclusive: false, input: 60, output: 270 } },
  "gpt-5.4": { input: 2.5, output: 15, cached: 0.25, tier: { threshold: 272000, inclusive: false, input: 5, output: 22.5, cached: 0.5 } },
  "gpt-5.4-pro": { input: 30, output: 180, tier: { threshold: 272000, inclusive: false, input: 60, output: 270 } },
  "gpt-5.4-mini": { input: 0.75, output: 4.5, cached: 0.075 },
  "gpt-5.4-nano": { input: 0.2, output: 1.25, cached: 0.02 },
  "gpt-5.2": { input: 1.75, output: 14, cached: 0.175 },
  "gpt-5.2-pro": { input: 21, output: 168 },
  "gpt-5.1": { input: 1.25, output: 10, cached: 0.125 },
  "gpt-5": { input: 1.25, output: 10, cached: 0.125 },
  "gpt-5-mini": { input: 0.25, output: 2, cached: 0.025 },
  "gpt-5-nano": { input: 0.05, output: 0.4, cached: 0.005 },
  "gpt-5-pro": { input: 15, output: 120 },
  "gpt-4.1": { input: 2, output: 8, cached: 0.5 },
  "gpt-4.1-mini": { input: 0.4, output: 1.6, cached: 0.1 },
  "gpt-4.1-nano": { input: 0.1, output: 0.4, cached: 0.025 },
  "gpt-4o": { input: 2.5, output: 10, cached: 1.25 },
  "gpt-4o-2024-08-06": { input: 2.5, output: 10, cached: 1.25 },
  "gpt-4o-2024-11-20": { input: 2.5, output: 10, cached: 1.25 },
  "gpt-4o-2024-05-13": { input: 5, output: 15 },
  "gpt-4o-mini": { input: 0.15, output: 0.6, cached: 0.075 },
  "o1": { input: 15, output: 60, cached: 7.5 },
  "o1-pro": { input: 150, output: 600 },
  "o3-pro": { input: 20, output: 80 },
  "o3": { input: 2, output: 8, cached: 0.5 },
  "o4-mini": { input: 1.1, output: 4.4, cached: 0.275 },
  "o3-mini": { input: 1.1, output: 4.4, cached: 0.55 },
  "gpt-4-turbo-2024-04-09": { input: 10, output: 30 },
  "gpt-4-0613": { input: 30, output: 60 },
  "gpt-3.5-turbo": { input: 0.5, output: 1.5 },
  "gpt-3.5-turbo-0125": { input: 0.5, output: 1.5 },
  "gpt-5.6-cyber": { input: 12.5, output: 75, cached: 1.25, cache_write_30m: 15.625, cache_write_12h: 31.25, tier: { threshold: 272000, inclusive: false, input: null, output: null, cached: null } },
  "gpt-5.5-cyber": { input: 12.5, output: 75, cached: 1.25, tier: { threshold: 272000, inclusive: false, input: null, output: null, cached: null } },
  "gpt-rosalind-research": { input: 5, output: 25, cached: 0.5 },
  "gpt-rosalind-discovery": { input: 5, output: 25, cached: 0.5 },
  "chat-latest": { input: 5, output: 30, cached: 0.5 },
  "gpt-5.3-codex": { input: 1.75, output: 14, cached: 0.175 },
  "gpt-5-search-api": { input: 1.25, output: 10, cached: 0.125 },
  "text-embedding-3-small": { input: 0.02 },
  "text-embedding-3-large": { input: 0.13 },
  "text-embedding-ada-002": { input: 0.1 },
  "omni-moderation-latest": { input: 0 },
});

// Complete, independent mode quotes. A missing mode (including Scale) is not
// priced. Explicit-null >272K cells prevent extrapolating short Fast prices.
// Batch rows describe published tariffs for Batch usage, separate from online
// service_tier values.
export const OPENAI_PROCESSING_SPEED_PRICING = Object.fromEntries(Object.entries({
  "gpt-6.2-astra-healthcare": { fast: { input: 16, output: 80, cached: 0.8, tier: { threshold: 272000, inclusive: false, input: 32, output: 120, cached: 1.6 } } },
  "gpt-6.2-sol-healthcare": { fast: { input: 4, output: 20, cached: 0.2, tier: { threshold: 272000, inclusive: false, input: 8, output: 30, cached: 0.4 } } },
  "gpt-6-astra-healthcare": { fast: { input: 20, output: 100, cached: 2, tier: { threshold: 272000, inclusive: false, input: 40, output: 150, cached: 4 } } },
  "gpt-6.1-sol-healthcare": { fast: { input: 4, output: 20, cached: 0.2, tier: { threshold: 272000, inclusive: false, input: 8, output: 30, cached: 0.4 } } },
  "gpt-6.3-astra-healthcare": { fast: { input: 16, output: 80, cached: 0.8, tier: { threshold: 272000, inclusive: false, input: 32, output: 120, cached: 1.6 } } },
  "gpt-6.1-terra-healthcare": { fast: { input: 2, output: 10, cached: 0.1, tier: { threshold: 272000, inclusive: false, input: 4, output: 15, cached: 0.2 } } },
  "gpt-6-luna-healthcare": { fast: { input: 0.2, output: 1, cached: 0.02, tier: { threshold: 272000, inclusive: false, input: 0.4, output: 1.5, cached: 0.04 } } },
  "gpt-6.3-astra": {
    batch: { input: 4, output: 20, cached: 0.2, cache_write_30m: 5, cache_write_12h: 10, tier: { threshold: 272000, inclusive: false, input: 8, output: 30, cached: 0.4, cache_write_30m: 10, cache_write_12h: 20 } },
    fast: { input: 16, output: 80, cached: 0.8, cache_write_30m: 20, cache_write_12h: 40, tier: { threshold: 272000, inclusive: false, input: 32, output: 120, cached: 1.6, cache_write_30m: 40, cache_write_12h: 80 } },
  },
  "gpt-6.2-astra": {
    batch: { input: 4, output: 20, cached: 0.2, cache_write_30m: 5, cache_write_12h: 10, tier: { threshold: 272000, inclusive: false, input: 8, output: 30, cached: 0.4, cache_write_30m: 10, cache_write_12h: 20 } },
    fast: { input: 16, output: 80, cached: 0.8, cache_write_30m: 20, cache_write_12h: 40, tier: { threshold: 272000, inclusive: false, input: 32, output: 120, cached: 1.6, cache_write_30m: 40, cache_write_12h: 80 } },
    ultrafast: { input: 24, output: 120, cached: 1.2, cache_write_30m: 30, cache_write_12h: 60, tier: { threshold: 272000, inclusive: false, input: 48, output: 180, cached: 2.4, cache_write_30m: 60, cache_write_12h: 120 } },
  },
  "gpt-6.2-sol": {
    batch: { input: 1, output: 5, cached: 0.05, cache_write_30m: 1.25, cache_write_12h: 2.5, tier: { threshold: 272000, inclusive: false, input: 2, output: 7.5, cached: 0.1, cache_write_30m: 2.5, cache_write_12h: 5 } },
    fast: { input: 4, output: 20, cached: 0.2, cache_write_30m: 5, cache_write_12h: 10, tier: { threshold: 272000, inclusive: false, input: 8, output: 30, cached: 0.4, cache_write_30m: 10, cache_write_12h: 20 } },
    ultrafast: { input: 6, output: 30, cached: 0.3, cache_write_30m: 7.5, cache_write_12h: 15, tier: { threshold: 272000, inclusive: false, input: 12, output: 45, cached: 0.6, cache_write_30m: 15, cache_write_12h: 30 } },
  },
  "gpt-6-astra": {
    batch: { input: 5, output: 25, cached: 0.5, cache_write_30m: 6.25, cache_write_12h: 12.5, tier: { threshold: 272000, inclusive: false, input: 10, output: 37.5, cached: 1, cache_write_30m: 12.5, cache_write_12h: 25 } },
    fast: { input: 20, cached: 2, output: 100, cache_write_30m: 25, cache_write_12h: 50, tier: { threshold: 272000, inclusive: false, input: 40, cached: 4, output: 150, cache_write_30m: 50, cache_write_12h: 100 } },
    ultrafast: { input: 60, cached: 6, output: 300, cache_write_30m: 75, cache_write_12h: 150, tier: { threshold: 272000, inclusive: false, input: 120, cached: 12, output: 450, cache_write_30m: 150, cache_write_12h: 300 } },
    flex: { input: 5, cached: 0.5, output: 25, cache_write_30m: 6.25, cache_write_12h: 12.5, tier: { threshold: 272000, inclusive: false, input: 10, cached: 1, output: 37.5, cache_write_30m: 12.5, cache_write_12h: 25 } },
  },
  "gpt-6.1-sol": {
    batch: { input: 1, output: 5, cached: 0.05, cache_write_30m: 1.25, cache_write_12h: 2.5, tier: { threshold: 272000, inclusive: false, input: 2, output: 7.5, cached: 0.1, cache_write_30m: 2.5, cache_write_12h: 5 } },
    fast: { input: 4, cached: 0.2, output: 20, cache_write_30m: 5, cache_write_12h: 10, tier: { threshold: 272000, inclusive: false, input: 8, cached: 0.4, output: 30, cache_write_30m: 10, cache_write_12h: 20 } },
    ultrafast: { input: 12, cached: 0.6, output: 60, cache_write_30m: 15, cache_write_12h: 30, tier: { threshold: 272000, inclusive: false, input: 24, cached: 1.2, output: 90, cache_write_30m: 30, cache_write_12h: 60 } },
    flex: { input: 1, cached: 0.05, output: 5, cache_write_30m: 1.25, cache_write_12h: 2.5, tier: { threshold: 272000, inclusive: false, input: 2, cached: 0.1, output: 7.5, cache_write_30m: 2.5, cache_write_12h: 5 } },
  },
  "gpt-6.1-terra": {
    batch: { input: 0.5, output: 2.5, cached: 0.025, cache_write_30m: 0.625, cache_write_12h: 1.25, tier: { threshold: 272000, inclusive: false, input: 1, output: 3.75, cached: 0.05, cache_write_30m: 1.25, cache_write_12h: 2.5 } },
    fast: { input: 2, cached: 0.1, output: 10, cache_write_30m: 2.5, cache_write_12h: 5, tier: { threshold: 272000, inclusive: false, input: 4, cached: 0.2, output: 15, cache_write_30m: 5, cache_write_12h: 10 } },
    flex: { input: 0.5, cached: 0.025, output: 2.5, cache_write_30m: 0.625, cache_write_12h: 1.25, tier: { threshold: 272000, inclusive: false, input: 1, cached: 0.05, output: 3.75, cache_write_30m: 1.25, cache_write_12h: 2.5 } },
  },
  "gpt-6-luna": {
    batch: { input: 0.05, output: 0.25, cached: 0.005, cache_write_30m: 0.0625, cache_write_12h: 0.125, tier: { threshold: 272000, inclusive: false, input: 0.1, output: 0.375, cached: 0.01, cache_write_30m: 0.125, cache_write_12h: 0.25 } },
    fast: { input: 0.2, cached: 0.02, output: 1, cache_write_30m: 0.25, cache_write_12h: 0.5, tier: { threshold: 272000, inclusive: false, input: 0.4, cached: 0.04, output: 1.5, cache_write_30m: 0.5, cache_write_12h: 1 } },
    flex: { input: 0.05, cached: 0.005, output: 0.25, cache_write_30m: 0.0625, cache_write_12h: 0.125, tier: { threshold: 272000, inclusive: false, input: 0.1, cached: 0.01, output: 0.375, cache_write_30m: 0.125, cache_write_12h: 0.25 } },
  },
  "gpt-6-sol": {
    batch: { input: 1, output: 5, cached: 0.1, cache_write_30m: 1.25, cache_write_12h: 2.5, tier: { threshold: 272000, inclusive: false, input: 2, output: 7.5, cached: 0.2, cache_write_30m: 2.5, cache_write_12h: 5 } },
    fast: { input: 4, output: 20, cached: 0.4, cache_write_30m: 5, cache_write_12h: 10, tier: { threshold: 272000, inclusive: false, input: 8, output: 30, cached: 0.8, cache_write_30m: 10, cache_write_12h: 20 } },
    flex: { input: 1, output: 5, cached: 0.1, cache_write_30m: 1.25, cache_write_12h: 2.5, tier: { threshold: 272000, inclusive: false, input: 2, output: 7.5, cached: 0.2, cache_write_30m: 2.5, cache_write_12h: 5 } },
  },
  "gpt-5.6-sol": {
    batch: { input: 2.5, output: 15, cached: 0.25, cache_write_30m: 3.125, cache_write_12h: 6.25, tier: { threshold: 272000, inclusive: false, input: 5, output: 22.5, cached: 0.5, cache_write_30m: 6.25, cache_write_12h: 12.5 } },
    fast: { input: 10, output: 60, cached: 1, cache_write_30m: 12.5, cache_write_12h: 25, tier: { threshold: 272000, inclusive: false, input: 20, output: 90, cached: 2, cache_write_30m: 25, cache_write_12h: 50 } },
    flex: { input: 2.5, output: 15, cached: 0.25, cache_write_30m: 3.125, cache_write_12h: 6.25, tier: { threshold: 272000, inclusive: false, input: 5, output: 22.5, cached: 0.5, cache_write_30m: 6.25, cache_write_12h: 12.5 } },
  },
  "gpt-5.6-terra": {
    batch: { input: 1, output: 6, cached: 0.1, cache_write_30m: 1.25, cache_write_12h: 2.5, tier: { threshold: 272000, inclusive: false, input: 2, output: 9, cached: 0.2, cache_write_30m: 2.5, cache_write_12h: 5 } },
    fast: { input: 4, output: 24, cached: 0.4, cache_write_30m: 5, cache_write_12h: 10, tier: { threshold: 272000, inclusive: false, input: 8, output: 36, cached: 0.8, cache_write_30m: 10, cache_write_12h: 20 } },
    flex: { input: 1, output: 6, cached: 0.1, cache_write_30m: 1.25, cache_write_12h: 2.5, tier: { threshold: 272000, inclusive: false, input: 2, output: 9, cached: 0.2, cache_write_30m: 2.5, cache_write_12h: 5 } },
  },
  "gpt-5.6-luna": {
    batch: { input: 0.1, output: 0.6, cached: 0.01, cache_write_30m: 0.125, cache_write_12h: 0.25, tier: { threshold: 272000, inclusive: false, input: 0.2, output: 0.9, cached: 0.02, cache_write_30m: 0.25, cache_write_12h: 0.5 } },
    fast: { input: 0.4, output: 2.4, cached: 0.04, cache_write_30m: 0.5, cache_write_12h: 1, tier: { threshold: 272000, inclusive: false, input: 0.8, output: 3.6, cached: 0.08, cache_write_30m: 1, cache_write_12h: 2 } },
    flex: { input: 0.1, output: 0.6, cached: 0.01, cache_write_30m: 0.125, cache_write_12h: 0.25, tier: { threshold: 272000, inclusive: false, input: 0.2, output: 0.9, cached: 0.02, cache_write_30m: 0.25, cache_write_12h: 0.5 } },
  },
  "gpt-5.5": {
    batch: { input: 2.5, output: 15, cached: 0.25, tier: { threshold: 272000, inclusive: false, input: 5, output: 22.5, cached: 0.5 } },
    fast: { input: 12.5, output: 75, cached: 1.25, tier: { threshold: 272000, inclusive: false, input: null, output: null, cached: null } },
    flex: { input: 2.5, output: 15, cached: 0.25, tier: { threshold: 272000, inclusive: false, input: 5, output: 22.5, cached: 0.5 } },
  },
  "gpt-5.5-pro": {
    batch: { input: 15, output: 90, tier: { threshold: 272000, inclusive: false, input: null, output: null, cached: null } },
    flex: { input: 15, output: 90, tier: { threshold: 272000, inclusive: false, input: null, output: null, cached: null } },
  },
  "gpt-5.4": {
    batch: { input: 1.25, output: 7.5, cached: 0.13, tier: { threshold: 272000, inclusive: false, input: 2.5, output: 11.25, cached: 0.25 } },
    fast: { input: 5, output: 30, cached: 0.5, tier: { threshold: 272000, inclusive: false, input: null, output: null, cached: null } },
    flex: { input: 1.25, output: 7.5, cached: 0.13, tier: { threshold: 272000, inclusive: false, input: 2.5, output: 11.25, cached: 0.25 } },
  },
  "gpt-5.4-pro": {
    batch: { input: 15, output: 90, tier: { threshold: 272000, inclusive: false, input: 30, output: 135 } },
    flex: { input: 15, output: 90, tier: { threshold: 272000, inclusive: false, input: 30, output: 135 } },
  },
  "gpt-5.4-mini": {
    batch: { input: 0.375, output: 2.25, cached: 0.0375 },
    fast: { input: 1.5, output: 9, cached: 0.15 },
    flex: { input: 0.375, output: 2.25, cached: 0.0375 },
  },
  "gpt-5.4-nano": {
    batch: { input: 0.1, output: 0.625, cached: 0.01 },
    flex: { input: 0.1, output: 0.625, cached: 0.01 },
  },
  "gpt-5.2": {
    batch: { input: 0.875, output: 7, cached: 0.0875 },
    fast: { input: 3.5, output: 28, cached: 0.35 },
    flex: { input: 0.875, output: 7, cached: 0.0875 },
  },
  "gpt-5.2-pro": { batch: { input: 10.5, output: 84 } },
  "gpt-5.1": {
    batch: { input: 0.625, output: 5, cached: 0.0625 },
    fast: { input: 2.5, output: 20, cached: 0.25 },
    flex: { input: 0.625, output: 5, cached: 0.0625 },
  },
  "gpt-5": {
    batch: { input: 0.625, output: 5, cached: 0.0625 },
    fast: { input: 2.5, output: 20, cached: 0.25 },
    flex: { input: 0.625, output: 5, cached: 0.0625 },
  },
  "gpt-5-mini": {
    batch: { input: 0.125, output: 1, cached: 0.0125 },
    fast: { input: 0.45, output: 3.6, cached: 0.045 },
    flex: { input: 0.125, output: 1, cached: 0.0125 },
  },
  "gpt-5-nano": {
    batch: { input: 0.025, output: 0.2, cached: 0.0025 },
    flex: { input: 0.025, output: 0.2, cached: 0.0025 },
  },
  "gpt-5-pro": { batch: { input: 7.5, output: 60 } },
  "gpt-4.1": {
    batch: { input: 1, output: 4 },
    fast: { input: 3.5, output: 14, cached: 0.875 },
  },
  "gpt-4.1-mini": {
    batch: { input: 0.2, output: 0.8 },
    fast: { input: 0.7, output: 2.8, cached: 0.175 },
  },
  "gpt-4.1-nano": { fast: { input: 0.2, output: 0.8, cached: 0.05 } },
  "gpt-4o": {
    batch: { input: 1.25, output: 5 },
    fast: { input: 4.25, output: 17, cached: 2.125 },
  },
  "gpt-4o-2024-05-13": { fast: { input: 8.75, output: 26.25 } },
  "gpt-4o-mini": {
    batch: { input: 0.075, output: 0.3 },
    fast: { input: 0.25, output: 1, cached: 0.125 },
  },
  "o3-pro": { batch: { input: 10, output: 40 } },
  "o3": {
    batch: { input: 1, output: 4 },
    fast: { input: 3.5, output: 14, cached: 0.875 },
    flex: { input: 1, output: 4, cached: 0.25 },
  },
  "o4-mini": {
    fast: { input: 2, output: 8, cached: 0.5 },
    flex: { input: 0.55, output: 2.2, cached: 0.138 },
  },
  "gpt-5.3-codex": { fast: { input: 3.5, output: 28, cached: 0.35 } },
}).map(([model, modes]) => [model, tokenQuotes(modes)]));

export const OPENAI_GPT_62_ULTRAFAST_LIST_PRICING = tokenQuotes({
  "gpt-6.2-astra": { input: 48, output: 240, cached: 2.4, cache_write_30m: 60, cache_write_12h: 120, tier: { threshold: 272000, inclusive: false, input: 96, output: 360, cached: 4.8, cache_write_30m: 120, cache_write_12h: 240 } },
  "gpt-6.2-sol": { input: 12, output: 60, cached: 0.6, cache_write_30m: 15, cache_write_12h: 30, tier: { threshold: 272000, inclusive: false, input: 24, output: 90, cached: 1.2, cache_write_30m: 30, cache_write_12h: 60 } },
});

const gpt56SolPromotionPricing = tokenQuotes({
  standard: { input: 4, output: 20, cached: 0.4, cache_write_30m: 5, cache_write_12h: 10, tier: { threshold: 272000, inclusive: false, input: 8, output: 30, cached: 0.8, cache_write_30m: 10, cache_write_12h: 20 } },
  batch: { input: 2, output: 10, cached: 0.2, cache_write_30m: 2.5, cache_write_12h: 5, tier: { threshold: 272000, inclusive: false, input: 4, output: 15, cached: 0.4, cache_write_30m: 5, cache_write_12h: 10 } },
  fast: { input: 8, output: 40, cached: 0.8, cache_write_30m: 10, cache_write_12h: 20, tier: { threshold: 272000, inclusive: false, input: 16, output: 60, cached: 1.6, cache_write_30m: 20, cache_write_12h: 40 } },
  flex: { input: 2, output: 10, cached: 0.2, cache_write_30m: 2.5, cache_write_12h: 5, tier: { threshold: 272000, inclusive: false, input: 4, output: 15, cached: 0.4, cache_write_30m: 5, cache_write_12h: 10 } },
});

/** Public OpenAI API token rates, including independently published speed tiers. */
export function getOpenAIPublishedTokenPricing(model, { timestamp } = {}) {
  if (OPENAI_HEALTHCARE_MODELS.includes(model)) {
    const at = parsePricingTimestamp(timestamp === undefined ? Date.now() : timestamp)?.getTime();
    if (!(at >= Date.parse(OPENAI_HEALTHCARE_PROMOTION.effectiveFrom) && at < Date.parse(OPENAI_HEALTHCARE_PROMOTION.effectiveUntil))) return { ...unknownComponents };
  }
  // https://developers.openai.com/api/docs/models/gpt-5.6-sol
  if (model === "gpt-5.6") model = "gpt-5.6-sol";
  if (!Object.hasOwn(OPENAI_STANDARD_TOKEN_PRICING, model)) return null;
  if (model === "gpt-5.6-sol" && timestamp !== undefined) {
    const at = parsePricingTimestamp(timestamp)?.getTime();
    if (at >= Date.parse(OPENAI_GPT_56_SOL_PROMOTION.from) && at < Date.parse(OPENAI_GPT_56_SOL_PROMOTION.guaranteedUntil)) {
      const { standard, ...service_tiers } = gpt56SolPromotionPricing;
      return { ...standard, service_tiers, provenance: {
        kind: "published-provider-tariff", provider: "openai", model,
        effectiveFrom: OPENAI_GPT_56_SOL_PROMOTION.from, effectiveUntil: OPENAI_GPT_56_SOL_PROMOTION.guaranteedUntil,
        sources: [OPENAI_GPT_56_SOL_PROMOTION.source, OPENAI_TOKEN_PRICING_SOURCE.url],
      } };
    }
    if (!(at >= Date.parse(OPENAI_GPT_56_SOL_TOKEN_PRICING_SOURCE.capturedAtUtc))) return { ...unknownComponents };
    return { ...OPENAI_STANDARD_TOKEN_PRICING[model], service_tiers: OPENAI_PROCESSING_SPEED_PRICING[model], provenance: {
      kind: "published-provider-tariff", provider: "openai", model,
      effectiveFrom: OPENAI_GPT_56_SOL_TOKEN_PRICING_SOURCE.capturedAtUtc, sources: [OPENAI_GPT_56_SOL_TOKEN_PRICING_SOURCE.url],
    } };
  }
  const standard = OPENAI_STANDARD_TOKEN_PRICING[model];
  if (!Object.hasOwn(OPENAI_PROCESSING_SPEED_PRICING, model)) return standard;
  const serviceTiers = OPENAI_PROCESSING_SPEED_PRICING[model];
  if (!Object.hasOwn(OPENAI_GPT_62_ULTRAFAST_LIST_PRICING, model)) return { ...standard, service_tiers: serviceTiers };

  const at = parsePricingTimestamp(timestamp === undefined ? Date.now() : timestamp);
  const ultrafast = !at ? null : at.getTime() < Date.parse(OPENAI_GPT_62_ULTRAFAST_LIST_RATE_FROM)
    ? serviceTiers.ultrafast
    : OPENAI_GPT_62_ULTRAFAST_LIST_PRICING[model];
  return { ...standard, service_tiers: { ...serviceTiers, ultrafast } };
}

// Compatibility projection for existing native cache-write consumers. Every
// Standard key is present (including unknown writes) so the old integration
// loop can import this safely. This is NOT a replacement for integrating the
// complete Standard quotes: write fields alone cannot supply missing input,
// cached-input or output prices, especially dated GPT-4o.
export const OPENAI_NATIVE_CACHE_WRITE_PRICING = Object.fromEntries(
  Object.entries(OPENAI_STANDARD_TOKEN_PRICING).map(([model, quote]) => [model, {
    cache_creation: null,
    cache_creation_1h: null,
    cache_write_30m: quote.cache_write_30m,
    cache_write_12h: quote.cache_write_12h,
    ...(quote.tier ? { tier: {
      cache_creation: null,
      cache_creation_1h: null,
      cache_write_30m: quote.tier.cache_write_30m,
      cache_write_12h: quote.tier.cache_write_12h,
    } } : {}),
  }]),
);
