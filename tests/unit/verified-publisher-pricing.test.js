import { describe, expect, it } from "vitest";
import { calculateCostFromTokens, getPricingForModel, resolveEffectivePricing } from "../../open-sse/providers/pricing.js";
import { getReviewedModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";

describe("verified provider billing rates", () => {
  it("preserves Venice historical catalog estimates and exact provider identity", () => {
    const model = "amazon-ergo-1-0";
    const observed = "2026-12-12T06:37:02.000Z";
    expect(getPricingForModel("venice", model, { timestamp: Date.parse(observed) - 1 })).toMatchObject({
      input: 1, output: 3, provenance: { kind: "models-dev-catalog-estimate", product: "venice" },
    });
    expect(getPricingForModel("vn", model, { timestamp: observed })).toMatchObject({ input: 1, output: 3, cached: 0.03 });
    expect(getPricingForModel("openrouter", model, { timestamp: observed })).toBeNull();
  });

  it("uses the exclusive Venice context threshold and keeps unspecified cache lifetimes unknown", () => {
    const quote = getPricingForModel("venice", "claude-haiku-5-5", { timestamp: "2026-12-12T06:37:02Z" });
    expect(resolveEffectivePricing(quote, 100000)).toMatchObject({ input: 0.1, output: 0.5, cached: 0.01, cache_creation_1h: 0.2 });
    expect(resolveEffectivePricing(quote, 100001)).toMatchObject({ input: 0.5, output: 2.5, cached: 0.05, cache_creation_1h: 1 });
    expect(quote.cache_creation).toBeUndefined();
    expect(calculateCostFromTokens({ prompt_tokens: 10, cache_creation_tokens: 10 }, quote)).toBeNull();
    expect(getReviewedModelMetadata("venice", "claude-haiku-5-5").billing.cacheWriteReference).toEqual({
      rate: 0.125, lifetime: null, tier: { threshold: 100000, rate: 0.625 },
    });
  });

  it("resolves Venice and Nebius embeddings against their own input meter", () => {
    const quote = getPricingForModel("venice", "text-embedding-bge-m3", { timestamp: "2026-12-12T06:39:40Z" });
    expect(quote).toMatchObject({ input: 0.15, output: null });
    expect(calculateCostFromTokens({ prompt_tokens: 1000000, completion_tokens: 0 }, quote)).toBe(0.15);
    expect(calculateCostFromTokens({ prompt_tokens: 1000000, completion_tokens: 1 }, quote)).toBeNull();
    expect(getReviewedModelMetadata("nebius", "Qwen/Qwen3-Embedding-8B").billing).toMatchObject({ region: "eu-north1", unit: "1M input tokens" });
    expect(getPricingForModel("nebius", "Qwen/Qwen3-Embedding-8B", { timestamp: "2026-12-12T06:37:03Z" })).toMatchObject({ input: 0.01, output: 0 });
  });

  it.each([
    ["zai-org/GLM-5.3-Flash", "us-north1", 0.15, 0.5, 0.03],
    ["nvidia/Nemotron-3.5-Super-VL", "us-north1", 0.3, 0.9, 0.06],
    ["nvidia/Nemotron-3_5-Lightning", "eu-north1", 0.06, 0.24, 0.03],
  ])("keeps the exact regional model quote for %s", (model, region, input, output, cached) => {
    expect(getReviewedModelMetadata("nebius", model).billing).toMatchObject({ region, invoiceVerified: false });
    expect(getPricingForModel("nebius", model, { timestamp: "2026-12-12T06:37:03Z" })).toMatchObject({ input, output, cached });
  });

  it("uses the Perplexity Agent Astra tier quote only for delivered priority", () => {
    const quote = getPricingForModel("perplexity-agent", "openai/gpt-6.3-astra", { timestamp: "2026-12-12T06:37:35Z" });
    expect(quote).toMatchObject({ input: 8, output: 40, cached: 0.4, tier: { threshold: 272000, input: 16, output: 60, cached: 0.8 } });
    const usage = { prompt_tokens: 300000, completion_tokens: 1000 };
    expect(calculateCostFromTokens({ ...usage, actualServiceTier: "priority" }, quote)).toBeCloseTo(9.72);
    expect(calculateCostFromTokens({ ...usage, actualServiceTier: "flex" }, quote)).toBeNull();
    expect(getReviewedModelMetadata("perplexity-agent", "openai/gpt-6.3-astra").billing.cacheWriteReference).toMatchObject({ rate: 10, lifetime: null });
  });

  it("retains native Venice images and Gemini image-token types without a generic token quote", () => {
    expect(getReviewedModelMetadata("venice", "gpt-image-2").billing).toMatchObject({ unit: "image_by_quality_and_resolution", rates: { high: { "4K": 0.83 } } });
    expect(getReviewedModelMetadata("gemini", "gemini-nano-banana-3").billing).toMatchObject({
      unit: "million_tokens_by_modality", rates: { standard: { image_output: 30 }, batch: { image_output: 15 } }, imageOutputTokens: { "8K": 11340 },
    });
    for (const [provider, model] of [["venice", "gpt-image-2"], ["gemini", "gemini-nano-banana-3"]]) {
      expect(getPricingForModel(provider, model)).toMatchObject({ input: null, output: null });
    }
  });
});
