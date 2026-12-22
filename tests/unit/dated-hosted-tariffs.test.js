import { describe, expect, it } from "vitest";
import { getDefaultPricing, getPricingForModel } from "../../open-sse/providers/pricing.js";
import { getPublicModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";
import { filterAdvertisedModels, getProviderModels, isValidModel } from "../../open-sse/config/providerModels.js";

describe("hosted model price changes by observation time", () => {
  it.each([
    ["kilo-gateway", "openai/gpt-6.1-terra", "2026-12-03T15:45:39.854Z", [2, 7.5, 0.1], [1, 5, 0.05]],
    ["kilo-gateway", "google/gemini-4-argon", "2026-12-03T15:45:39.854Z", [2, 10, 0.1], [4, 20, 0.2]],
    ["perplexity-agent", "google/gemini-4-argon", "2026-12-03T15:45:39.368Z", [2, 10, 0.1], [4, 20, 0.2]],
    ["morph", "morph-kimik3", "2026-12-03T15:45:39.483Z", [0.814, 14.9, 0.389], [1.324, 9, 0.326]],
    ["morph", "morph-glm53-744b", "2026-12-03T15:45:39.483Z", [0.976, 4.555, 0.197], [1.042, 4.864, 0.211]],
    ["venice", "mistral-small-3-2-24b-instruct", "2026-12-03T15:45:39.342Z", [0.09375, 0.25], [0.075, 0.2]],
    ["groq", "openai/gpt-oss-20b", "2026-12-03T15:47:28.912Z", [0.075, 0.3, 0.0375], [0.17, 0.36, 0.09]],
    ["chutes", "moonshotai/Kimi-K3-TEE", "2026-12-06T09:23:20.015Z", [1.85, 9.5, 0.185], [1.85, 9.5, 0.140045]],
    ["siliconflow", "moonshotai/Kimi-K2.5", "2026-12-06T09:29:53.006Z", [0.45, 2.25, 0.07], [0.5, 2.5, 0.15]],
    ["chutes", "zai-org/GLM-5.1-TEE", "2026-12-12T06:07:20.000Z", [0.9, 2.9, 0.09], [0.94, 2.95, 0.17014]],
    ["chutes", "Qwen/Qwen3.6-27B-TEE", "2026-12-12T06:07:20.000Z", [0.25, 2, 0.025], [0.249, 2.43, 0.09462]],
    ["together", "zai-org/GLM-5.3", "2026-12-12T06:07:21.000Z", [1.4, 4.4, 0.26], [1.26, 3.96, 0.234]],
  ])("retains previous %s/%s rates up to the observed change", (provider, model, boundary, previous, current) => {
    for (const [timestamp, [input, output, cached]] of [[Date.parse(boundary) - 1, previous], [boundary, current]]) {
      const price = getPricingForModel(provider, model, { timestamp });
      expect(price).toMatchObject({ input, output });
      expect(price.cached ?? null).toBe(cached ?? null);
      expect(getDefaultPricing({ timestamp })[provider][model]).toEqual(price);
    }
  });

  it("retains the earlier exact catalog quote for an in-flight request after the first primary review", () => {
    const model = "Qwen/Qwen3-8B";
    const before = getPricingForModel("siliconflow", model, { timestamp: "2026-12-03T16:00:00Z" });
    expect(before?.provenance).toMatchObject({ kind: "models-dev-catalog-estimate", product: "siliconflow", model });
    expect(getPricingForModel("siliconflow", model, { timestamp: "2026-12-07T16:00:00Z" })).toMatchObject({ input: 0.06, output: 0.06 });
    const nanCache = getPricingForModel("siliconflow", "Qwen/Qwen3-Coder-480B-A35B-Instruct");
    expect(nanCache.cached).toBeUndefined();
    expect(getPublicModelMetadata("siliconflow", "Qwen/Qwen3.8-27B")).toMatchObject({
      capabilities: { contextWindow: 262144, maxOutput: 262144 }, limits: { unverifiedCapabilityFields: ["maxInput"] },
    });
  });

  it("keeps unavailable historical Chutes components unknown while applying the verified quote", () => {
    const model = "Qwen/Qwen4-Max";
    const at = "2026-12-12T06:07:20.000Z";
    expect(getPricingForModel("chutes", model, { timestamp: Date.parse(at) - 1 })).toMatchObject({
      input: null, output: null, cached: null,
    });
    expect(getPricingForModel("chutes", model, { timestamp: at })).toMatchObject({ input: 1.5, output: 4.5, cached: 0.075 });
    expect(getPublicModelMetadata("chutes", model).billing).toMatchObject({
      currency: "USD", effectiveFrom: "2026-12-22T16:52:06.830Z", invoiceVerified: false,
    });
  });

  it("keeps Groq contract prices unknown and filters models SiliconFlow marked deprecated", () => {
    expect(getPricingForModel("groq", "meta-models/muse-spark-open")).toMatchObject({ input: null, output: null, cached: null });
    expect(getPublicModelMetadata("groq", "meta-models/muse-spark-open")).toMatchObject({
      billing: { kind: "enterprise-quote" }, capabilities: { contextWindow: 131072, maxOutput: 131072, vision: true },
    });
    expect(getPricingForModel("groq", "openai/gpt-oss-safeguard-20b").cached).toBe(0.09);
    const ids = filterAdvertisedModels("siliconflow", getProviderModels("siliconflow")).map(row => row.id);
    expect(ids).toContain("moonshotai/Kimi-K3.1-Pro");
    for (const deprecated of ["Qwen/Qwen3.5-397B-A17B", "MiniMaxAI/MiniMax-M2.5"]) {
      expect(ids).not.toContain(deprecated);
      expect(isValidModel("siliconflow", deprecated)).toBe(true);
    }
  });

  it("keeps unknown historical intervals and product-specific cache write details", () => {
    const model = "openai/gpt-6.1-terra";
    for (const timestamp of ["invalid", "2026-11-16T00:00:00Z"]) {
      expect(getPricingForModel("kilo-gateway", model, { timestamp })).toMatchObject({ input: null, output: null });
    }
    expect(getPublicModelMetadata("kilo-gateway", model).billing.cacheWriteReference).toEqual({ rate: 1.25, lifetime: null });
    expect(getPricingForModel("kilo-gateway", "google/gemini-4-argon", { timestamp: "2026-12-16T18:00:00Z" }).reasoning).toBe(10);
    expect(getPricingForModel("kilo-gateway", "google/gemini-4-argon")).toMatchObject({
      reasoning: 20, provenance: { product: "kilo-gateway", kind: "published-provider-tariff" },
    });
    expect(getPricingForModel("perplexity-agent", "google/gemini-4-argon").reasoning).toBe(20);
    expect(getPricingForModel("morph", "morph-ergo", { timestamp: "2026-12-02T00:00:00Z" })).toMatchObject({ input: null, output: null });
  });

  it.each(["command-a-plus-05-2026", "command-a-vision-07-2025", "command-a-reasoning-08-2025", "command-a-translate-08-2025"])(
    "distinguishes Cohere evaluation terms and an unquoted production key for %s", model => {
      const at = "2026-12-03T15:52:34.363Z";
      expect(getPricingForModel("cohere", model, { timestamp: Date.parse(at) - 1 })).toMatchObject({ input: 0, output: 0 });
      const price = getPricingForModel("cohere", model, { timestamp: at });
      expect(price).toMatchObject({ input: null, output: null, cached: null, cache_creation: null, cache_creation_1h: null });
      expect(getPricingForModel("cohere", model)).toEqual(price);
      expect(getPublicModelMetadata("cohere", model).billing).toMatchObject({
        kind: "production-quote-required", evaluation: { free: true, requestsPerMinute: 20, monthlyRequests: 1000 },
      });
    }
  );
});
