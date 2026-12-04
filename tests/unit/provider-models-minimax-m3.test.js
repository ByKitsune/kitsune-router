/**
 * Unit tests verifying MiniMax-M3 is registered as a first-class
 * built-in model for both the `minimax` (international) and
 * `minimax-cn` (China) providers.
 *
 * Run: cd tests && NODE_PATH=/tmp/node_modules /tmp/node_modules/.bin/vitest run tests/unit/provider-models-minimax-m3.test.js --reporter=verbose
 */

import { describe, it, expect } from "vitest";
import { PROVIDER_MODELS, getModelsByProviderId, isAdvertisedModel } from "../../open-sse/config/providerModels.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getReviewedModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";
import { getPricingForModel } from "../../open-sse/providers/pricing.js";

describe("MiniMax regional catalog", () => {
  it.each(["minimax", "minimax-cn"])("lists M4 while retaining legacy IDs on %s", (provider) => {
    const models = getModelsByProviderId(provider);
    expect(models.filter(row => isAdvertisedModel(provider, row)).map(row => row.id)).toContain("MiniMax-M4");
    expect(models.find(row => row.id === "MiniMax-M2.1-highspeed")?.deprecated).toBe(true);
    expect(getCapabilitiesForModel(provider, "MiniMax-M4")).toMatchObject({
      contextWindow: 1_000_000, maxInput: null, maxOutput: null, thinkingCanDisable: false,
    });
  });

  it("keeps the USD and CNY price cards separate and time-bounds the public API quote", () => {
    const options = { timestamp: "2026-12-03T16:00:00Z" };
    expect(getPricingForModel("minimax", "MiniMax-M4", options)).toMatchObject({
      input: 0.8, output: 3.1, cached: 0.05, cache_creation: null,
    });
    expect(getPricingForModel("minimax", "MiniMax-M4", { timestamp: "2026-12-02T10:00:00Z" })?.input).toBeNull();
    expect(getPricingForModel("minimax-cn", "MiniMax-M4", options)?.input).toBeNull();
    expect(getReviewedModelMetadata("minimax-cn", "MiniMax-M4").billing).toMatchObject({
      currency: "CNY", nativeQuote: { input: 5, output: 20, cached: 0.3 },
    });
  });
});

describe("MiniMax-M3 model registration", () => {
  it("includes MiniMax-M3 in PROVIDER_MODELS.minimax", () => {
    const models = PROVIDER_MODELS.minimax || [];
    const m3 = models.find((m) => m.id === "MiniMax-M3");
    expect(m3).toBeDefined();
    expect(m3).toMatchObject({
      id: "MiniMax-M3",
      name: "MiniMax M3",
    });
    expect(m3).not.toHaveProperty("targetFormat");
  });

  it("includes MiniMax-M3 in PROVIDER_MODELS['minimax-cn']", () => {
    const models = PROVIDER_MODELS["minimax-cn"] || [];
    const m3 = models.find((m) => m.id === "MiniMax-M3");
    expect(m3).toBeDefined();
    expect(m3).toMatchObject({
      id: "MiniMax-M3",
      name: "MiniMax M3",
    });
    expect(m3).not.toHaveProperty("targetFormat");
  });

  it("exposes MiniMax-M3 through getModelsByProviderId for both provider IDs", () => {
    const intlModels = getModelsByProviderId("minimax");
    const cnModels = getModelsByProviderId("minimax-cn");

    expect(intlModels.some((m) => m.id === "MiniMax-M3")).toBe(true);
    expect(cnModels.some((m) => m.id === "MiniMax-M3")).toBe(true);
  });

  it("does not regress the existing M2.7 / M2.5 / M2.1 entries", () => {
    const intlIds = (PROVIDER_MODELS.minimax || []).map((m) => m.id);
    const cnIds = (PROVIDER_MODELS["minimax-cn"] || []).map((m) => m.id);

    for (const id of ["MiniMax-M2.7", "MiniMax-M2.5", "MiniMax-M2.1"]) {
      expect(intlIds).toContain(id);
      expect(cnIds).toContain(id);
    }
  });
});
