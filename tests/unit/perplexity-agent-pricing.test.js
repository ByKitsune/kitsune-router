import { describe, expect, it } from "vitest";
import { getModelTargetFormat, getProviderModels } from "../../open-sse/config/providerModels.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getReviewedModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";
import { calculateCostFromTokens, getPricingForModel } from "../../open-sse/providers/pricing.js";

const provider = "perplexity-agent";
const timestamp = "2026-12-22T16:52:08.623Z";
const previous = { timestamp: new Date(Date.parse(timestamp) - 1).toISOString() };

describe("Perplexity Agent published tariffs on 22 December", () => {
  it.each([
    ["anthropic/claude-opus-5-6", 4, 20, 0.2, 5],
    ["anthropic/claude-sonnet-5-6", 2, 10, 0.1, 2.5],
    ["openai/gpt-6.1-terra", 1, 5, 0.05, 1.25],
    ["google/gemini-helium", 1.5, 7.5, 0.075, 1.5],
    ["perplexity/hydra-1-flash", 0.15, 0.5, 0.03, 0.15],
  ])("routes %s through Responses and dates the hosted quote", (id, input, output, cached, write) => {
    expect(getProviderModels(provider).filter(model => model.id === id)).toHaveLength(1);
    expect(getModelTargetFormat(provider, id)).toBe("openai-responses");
    expect(new DefaultExecutor(provider).buildUrl(id, true)).toBe("https://api.perplexity.ai/v1/responses");
    expect(getCapabilitiesForModel(provider, id)).toMatchObject({ contextWindow: null, maxInput: null, maxOutput: null });
    expect(getPricingForModel("pa", id, previous)).toMatchObject({ input: null, output: null, cached: null });
    expect(getPricingForModel("pplx-responses", id, { timestamp })).toMatchObject({ input, output, cached, reasoning: output });
    expect(getReviewedModelMetadata("pplx-agent", id).billing).toMatchObject({
      effectiveFrom: timestamp, currency: "USD", unit: "1M tokens", cacheWriteReference: { rate: write, lifetime: null },
    });
  });

  it("applies the strict long input boundary and confirmed processing tiers to Terra", () => {
    const quote = getPricingForModel("pa", "openai/gpt-6.1-terra", { timestamp });
    const price = (count, tier) => calculateCostFromTokens({
      input_tokens: count, cached_tokens: 1000, output_tokens: 2000, actualServiceTier: tier,
    }, quote);
    const standard = (271000 + 50 + 10000) / 1e6;
    const long = (271001 * 2 + 100 + 15000) / 1e6;
    expect(price(272000, "default")).toBeCloseTo(standard, 12);
    expect(price(272001, "default")).toBeCloseTo(long, 12);
    expect(price(272001, "flex")).toBeCloseTo(long / 2, 12);
    expect(price(272001, "priority")).toBeCloseTo(long * 2, 12);
    expect(price(272001, "fast")).toBeCloseTo(long * 2, 12);
    expect(price(272001, "ultrafast")).toBeNull();
    for (const id of ["openai/gpt-6.2-astra", "openai/gpt-6.2-sol", "openai/gpt-6.3-astra"]) {
      expect(getPricingForModel(provider, id, { timestamp }).service_tiers).not.toHaveProperty("flex");
    }
  });

  it("retains the Fable observation and scopes non-ZDR access to the two named routes", () => {
    expect(getPricingForModel("pa", "anthropic/claude-fable-5-2", previous)).toMatchObject({ input: 8, output: 40, cached: 0.2 });
    for (const id of ["anthropic/claude-fable-5-2", "anthropic/claude-opus-5-6"]) {
      expect(getReviewedModelMetadata(provider, id).limits.accountEligibility).toBe("non-zdr-access-required");
    }
    expect(getReviewedModelMetadata(provider, "anthropic/claude-sonnet-5-6").limits.accountEligibility).toBeUndefined();
    expect(getReviewedModelMetadata(provider, "perplexity/hydra-1-flash").limits.note).toContain("every schema key");
  });
});
