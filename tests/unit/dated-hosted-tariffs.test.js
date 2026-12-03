import { describe, expect, it } from "vitest";
import { getDefaultPricing, getPricingForModel } from "../../open-sse/providers/pricing.js";
import { getPublicModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";

describe("hosted model price changes by observation time", () => {
  it.each([
    ["kilo-gateway", "openai/gpt-6.1-terra", "2026-12-03T15:45:39.854Z", [2, 7.5, 0.1], [1, 5, 0.05]],
    ["kilo-gateway", "google/gemini-4-argon", "2026-12-03T15:45:39.854Z", [2, 10, 0.1], [4, 20, 0.2]],
    ["perplexity-agent", "google/gemini-4-argon", "2026-12-03T15:45:39.368Z", [2, 10, 0.1], [4, 20, 0.2]],
    ["morph", "morph-kimik3", "2026-12-03T15:45:39.483Z", [0.814, 14.9, 0.389], [1.324, 9, 0.326]],
    ["morph", "morph-glm53-744b", "2026-12-03T15:45:39.483Z", [0.976, 4.555, 0.197], [1.042, 4.864, 0.211]],
    ["venice", "mistral-small-3-2-24b-instruct", "2026-12-03T15:45:39.342Z", [0.09375, 0.25], [0.075, 0.2]],
    ["groq", "openai/gpt-oss-20b", "2026-12-03T15:47:28.912Z", [0.075, 0.3, 0.0375], [0.17, 0.36, 0.09]],
  ])("retains previous %s/%s rates up to the observed change", (provider, model, boundary, previous, current) => {
    for (const [timestamp, [input, output, cached]] of [[Date.parse(boundary) - 1, previous], [boundary, current]]) {
      const price = getPricingForModel(provider, model, { timestamp });
      expect(price).toMatchObject({ input, output });
      expect(price.cached ?? null).toBe(cached ?? null);
      expect(getDefaultPricing({ timestamp })[provider][model]).toEqual(price);
    }
  });

  it("keeps unknown historical intervals and product-specific cache write details", () => {
    const model = "openai/gpt-6.1-terra";
    for (const timestamp of ["invalid", "2026-11-16T00:00:00Z"]) {
      expect(getPricingForModel("kilo-gateway", model, { timestamp })).toMatchObject({ input: null, output: null });
    }
    expect(getPublicModelMetadata("kilo-gateway", model).billing.cacheWriteReference).toEqual({ rate: 1.25, lifetime: null });
    expect(getPricingForModel("kilo-gateway", "google/gemini-4-argon").reasoning).toBe(10);
    expect(getPricingForModel("perplexity-agent", "google/gemini-4-argon").reasoning).toBe(20);
    expect(getPricingForModel("morph", "morph-ergo", { timestamp: "2026-12-02T00:00:00Z" })).toMatchObject({ input: null, output: null });
  });
});
