import { describe, expect, it } from "vitest";
import { getPublicModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";
import { getProviderModels } from "../../open-sse/config/providerModels.js";
import { gatewayTokenRates } from "../../open-sse/providers/metadata/gatewayTokenRates.js";
import { gatewayQuote } from "../../open-sse/providers/metadata/gatewayQuote.js";
import { calculateCostFromTokens, getDefaultPricing, getPricingForModel, resolveEffectivePricing } from "../../open-sse/providers/pricing.js";

const timestamp = "2026-12-22T17:00:00Z";
const quote = (provider, model) => getPricingForModel(provider, model, { timestamp });
const ids = provider => new Set(getProviderModels(provider).map(row => row.id));

describe("published prices observed December 22", () => {
  it("resolves all normalized quotes against literal registered chat IDs at their respective capture times", () => {
    const defaults = getDefaultPricing({ timestamp });
    const counts = {};
    for (const [provider, { models, source }] of Object.entries(gatewayTokenRates)) {
      const known = ids(provider);
      const at = Date.parse(source.verifiedAtUtc);
      counts[provider] = Object.keys(models).length;
      for (const [model, price] of Object.entries(models)) {
        expect(known.has(model), provider + "/" + model).toBe(true);
        expect(gatewayQuote(provider, model, at - 1)).toBeNull();
        const result = getPricingForModel(provider, model, { timestamp: at });
        expect(result).toMatchObject({ ...price, provenance: { ...source, product: provider, model, currency: "USD" } });
        expect(defaults[provider][model]).toEqual(result);
        expect(price.input).toBeGreaterThan(0);
        expect(price.output).toBeGreaterThan(0);
      }
    }
    expect(counts).toEqual({ openrouter: 337, "kilo-gateway": 424, "vercel-ai-gateway": 221, chutes: 25 });
  });

  it("does not expose an audit hash in the public API or blend the two UTC observations", () => {
    const id = "anthropic/claude-sonnet-5.6";
    const meta = getPublicModelMetadata("openrouter", id);
    expect(meta).toMatchObject({ pricing: { input: 2, output: 10, cached: 0.1, cache_creation: 2.5, cache_creation_1h: 4 },
      billing: { currency: "USD", kind: "metered", invoiceVerified: false } });
    expect(meta.sources).toContain("https://openrouter.ai/api/v1/models");
    expect(JSON.stringify(meta)).not.toMatch(/[a-f0-9]{64}/);
    expect(quote("kilo-gateway", id).cache_creation_1h).toBeUndefined();
    for (const key of ["unknown", "__proto__", "constructor", id.toUpperCase()]) {
      expect(gatewayQuote("openrouter", key, timestamp)).toBeNull();
      expect(gatewayQuote(key, id, timestamp)).toBeNull();
    }
    expect(gatewayQuote("openrouter", id, "invalid")).toBeNull();
  });

  it("keeps provider-specific context thresholds and native price units", () => {
    const model = "openai/gpt-6.3-astra";
    const vercel = quote("vercel", model);
    const router = quote("openrouter", model);
    expect(resolveEffectivePricing(router, 271999).input).toBe(8);
    expect(resolveEffectivePricing(router, 272000).input).toBe(16);
    expect(resolveEffectivePricing(vercel, 272000).input).toBe(8);
    expect(resolveEffectivePricing(vercel, 272001).input).toBe(16);
    expect(calculateCostFromTokens({ prompt_tokens: 1_000_000, completion_tokens: 1_000_000, actualServiceTier: "priority" }, vercel)).toBe(152);
    expect(quote("chutes", "Qwen/Qwen4-35B-A3B-TEE")).toMatchObject({ input: 0.036, output: 0.22, cached: 0.0018 });
  });

  it("resolves exact Gemini and Mistral service variants with supported capabilities", () => {
    const helium = quote("gemini", "gemini-helium");
    expect(helium).toMatchObject({ input: 1.5, cached: 0.075, output: 7.5, service_tiers: {
      priority: { input: 2.7, output: 13.5 }, batch: { input: 0.75 }, flex: { output: 3.75 },
    } });
    expect(getPublicModelMetadata("gemini", "gemini-helium").capabilities).toMatchObject({
      thinkingEfforts: ["minimal", "low", "medium", "high", "xhigh"], contextWindow: 1048576, maxOutput: 65536,
    });
    expect(getPricingForModel("gemini", "gemini-helium", { timestamp: "2026-12-15T00:00:00Z" }).input).toBeNull();
    for (const suffix of ["flash", "nano"]) {
      const id = "mistral-5-" + suffix;
      expect(ids("mistral").has(id)).toBe(true);
      const price = quote("mistral", id);
      expect(price).toEqual(quote("mistral", "mistral-5-0-" + suffix));
      expect(price.cached).toBe(suffix === "nano" ? 0.0125 : 0.025);
    }
  });

  it("retains Morph history, handles batch explicitly, and prices Nebius regional flavors independently", () => {
    const previous = getPricingForModel("morph", "morph-ergo", { timestamp: "2026-12-16T09:00:00Z" });
    expect(previous).toMatchObject({ input: 1, output: 3, cached: 0.03 });
    const ergo = quote("morph", "morph-ergo");
    expect(ergo).toMatchObject({ input: 0.877, output: 2.644, cached: 0.03 });
    expect(calculateCostFromTokens({ prompt_tokens: 1_000_000, completion_tokens: 0, actualServiceTier: "batch" }, ergo)).toBe(0.439);
    expect(quote("morph", "morph-dsv41flash-1214-fast").input).toBe(0.585);
    expect(quote("nebius", "deepseek-ai/DeepSeek-V4.1-Flash-1017-fast").input).toBe(0.6);
    expect(getPublicModelMetadata("nebius", "deepseek-ai/DeepSeek-V4.1-Flash-1017-fast").billing.region).toBe("eu-south1");
    expect(quote("nebius", "deepseek-ai/DeepSeek-V4.1-Flash-1017").input).toBe(0.3);
  });
});
