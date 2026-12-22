import { describe, expect, it } from "vitest";
import { getProviderModels } from "../../open-sse/config/providerModels.js";
import { getClaudeReferencePricing } from "../../open-sse/config/claudePricing.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getReviewedModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";
import { calculateCostFromTokens, getPricingForModel, resolveEffectivePricing } from "../../open-sse/providers/pricing.js";
import { stripUnsupportedParams } from "../../open-sse/translator/concerns/paramSupport.js";

const asOf = { timestamp: "2026-12-22T16:49:17Z" };
const forTokens = (quote, tokens, fields = {}) => calculateCostFromTokens({ prompt_tokens: tokens, ...fields }, quote);

describe("Anthropic native model prices and Claude Code reference quotes", () => {
  it.each([
    ["opus-5-6", 4, 20, 0.2, 5, 8],
    ["sonnet-5-6", 2, 10, 0.1, 2.5, 4],
    ["opus-5-5", 4, 20, 0.2, 5, 8],
    ["sonnet-5-5", 2, 10, 0.1, 2.5, 4],
    ["haiku-5-5", 0.1, 0.5, 0.01, 0.125, 0.2],
    ["opus-5", 5, 25, 0.5, 6.25, 10],
    ["sonnet-5", 2, 10, 0.2, 2.5, 4],
    ["fable-5-2", 8, 40, 0.2, 10, 16],
    ["fable-5-1", 10, 50, 0.25, 12.5, 20],
    ["fable-5", 10, 50, 1, 12.5, 20],
    ["opus-4-8", 5, 25, 0.5, 6.25, 10],
    ["opus-4-7", 5, 25, 0.5, 6.25, 10],
    ["opus-4-6", 5, 25, 0.5, 6.25, 10],
    ["sonnet-4-6", 3, 15, 0.3, 3.75, 6],
    ["opus-4-5", 5, 25, 0.5, 6.25, 10],
    ["opus-4-5-20251101", 5, 25, 0.5, 6.25, 10],
    ["haiku-4-5", 1, 5, 0.1, 1.25, 2],
    ["haiku-4-5-20251001", 1, 5, 0.1, 1.25, 2],
  ])("matches the published USD tariff for claude-%s", (suffix, input, output, cached, cache_creation, cache_creation_1h) => {
    const model = "claude-" + suffix;
    const expected = { input, output, cached, cache_creation, cache_creation_1h };
    expect(getProviderModels("anthropic").some(row => row.id === model)).toBe(true);
    expect(getPricingForModel("anthropic", model, asOf)).toMatchObject(expected);
    expect(getClaudeReferencePricing("cc", model, asOf)).toMatchObject({
      ...expected, provenance: { kind: "claude-api-equivalent", provider: "claude", product: "anthropic", model, currency: "USD", unit: "1M tokens" },
    });
  });

  it.each(["5-2", "5-1", "5"])("prices verified-organization Mythos %s without listing it for every account", version => {
    const model = "claude-mythos-" + version;
    const equivalent = "claude-fable-" + version;
    expect(getReviewedModelMetadata("anthropic", model).limits).toMatchObject({
      accountEligibility: "verified-organization-required", documentedEquivalentModel: equivalent,
    });
    for (const provider of ["anthropic", "cc"]) {
      expect(getProviderModels(provider).some(row => row.id === model)).toBe(false);
    }
    expect(getPricingForModel("anthropic", model, asOf)).toEqual(getPricingForModel("anthropic", equivalent, asOf));
    expect(getClaudeReferencePricing("claude", model, asOf)).toBeNull();
  });

  it("applies fast pricing only to the documented product and delivered speed", () => {
    const quote = getPricingForModel("anthropic", "claude-mythos-5-2", asOf);
    expect(forTokens(quote, 1_000_000)).toBe(8);
    expect(forTokens(quote, 1_000_000, { actualServiceTier: "fast" })).toBe(16);
    expect(quote.service_tiers.fast).toMatchObject({ output: 80, cached: 0.4, cache_creation: 20, cache_creation_1h: 32 });
    expect(getPricingForModel("anthropic", "claude-opus-5-6", asOf).service_tiers?.fast).toBeUndefined();
    expect(forTokens(getPricingForModel("cc", "claude-fable-5-2", asOf), 1_000_000)).toBeNull();
  });

  it("keeps Haiku 5.5's threshold, sampling limits and route-specific thinking behavior", () => {
    const model = "claude-haiku-5-5";
    for (const quote of [
      getPricingForModel("anthropic", model, asOf),
      getClaudeReferencePricing("claude", "cc/claude-haiku-5.5[1m](xhigh)", asOf),
    ]) {
      expect(forTokens(quote, 100000)).toBeCloseTo(0.01, 12);
      expect(forTokens(quote, 100001)).toBeCloseTo(0.0500005, 12);
      expect(resolveEffectivePricing(quote, 100001)).toMatchObject({
        input: 0.5, output: 2.5, reasoning: 2.5, cached: 0.05, cache_creation: 0.625, cache_creation_1h: 1,
      });
    }
    for (const provider of ["anthropic", "claude"]) {
      expect(getCapabilitiesForModel(provider, model)).toMatchObject({
        thinkingFormat: "claude-adaptive", thinkingCanDisable: provider === "anthropic", temperature: false,
        thinkingEfforts: ["low", "medium", "high", "xhigh", "max"],
      });
      expect(stripUnsupportedParams(provider, model, { temperature: 0, top_k: 2, top_p: 1 })).toEqual({});
    }
  });

  it("retains Sonnet 5.5's launch cache rate until October 7", () => {
    const id = "claude-sonnet-5-5";
    const boundary = Date.parse("2026-10-07T00:00:00Z");
    const earlier = { timestamp: boundary - 1 };
    const later = { timestamp: boundary };
    for (const quote of [
      options => getPricingForModel("anthropic", id, options),
      options => getClaudeReferencePricing("cc", id, options),
    ]) {
      expect(quote(earlier)).toMatchObject({ cached: 0.2, input: 2, output: 10, cache_creation: 2.5, cache_creation_1h: 4 });
      expect(quote(later)).toMatchObject({ cached: 0.1, input: 2, output: 10, cache_creation: 2.5, cache_creation_1h: 4 });
    }
    expect(getClaudeReferencePricing("cc", id, earlier).provenance).toMatchObject({
      effectiveFrom: "2026-09-28T00:00:00Z", effectiveUntil: "2026-10-07T00:00:00Z",
    });
  });

  it("honors publication, retirement and invalid date boundaries", () => {
    for (const [model, timestamp] of [
      ["claude-sonnet-5-6", "2026-12-20T23:59:59Z"],
      ["claude-opus-4-5", "2027-01-22T00:00:00Z"],
      ["claude-haiku-5-5", "2026-11-31T12:00:00Z"],
    ]) {
      expect(getClaudeReferencePricing("cc", model, { timestamp })).toBeNull();
      expect(forTokens(getPricingForModel("anthropic", model, { timestamp }), 1000)).toBeNull();
    }
    const onLaunch = { timestamp: "2026-11-09T12:00:00Z" };
    expect(getPricingForModel("anthropic", "claude-fable-5-2", onLaunch).input).toBe(8);
    expect(getClaudeReferencePricing("cc", "claude-fable-5-2", onLaunch).input).toBe(8);
  });

  it("rejects unknown mappings and prevents a caller editing future quotes", () => {
    for (const model of ["opus", "claude-opus-5-5-20260922", "openrouter/claude-opus-5-6", "claude-opus-5-6(fake)", "__proto__"]) {
      expect(getClaudeReferencePricing("cc", model, asOf)).toBeNull();
    }
    expect(getClaudeReferencePricing("anthropic", "claude-opus-5-6", asOf)).toBeNull();
    const reference = () => getClaudeReferencePricing("claude", "claude/claude-fable-5-2", asOf);
    reference().service_tiers.fast.input = 0;
    expect(reference().service_tiers.fast.input).toBe(16);
  });
});
