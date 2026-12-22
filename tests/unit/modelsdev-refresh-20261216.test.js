import { describe, expect, it } from "vitest";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getPricingForModel } from "../../open-sse/providers/pricing.js";
import { getProviderModels } from "../../open-sse/config/providerModels.js";
import { getModelsDevProviderId } from "../../open-sse/providers/catalogProviders.js";
import { getModelsDevPricingReference, getModelsDevPricingStatus } from "../../open-sse/providers/metadata/modelsDevPricing.js";
import { getPublicModelMetadata, getReviewedModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";

// December 16, 2026 models.dev refresh (docs/audit/2026-12-16-modelsdev-refresh.md):
// healthcare configurations and dated GPT-4o snapshots registered on the OpenAI
// route, GPT-6 family rows on Copilot, Inkling on Cerebras, and the Codex
// provider mapped to the exact openai catalog product for capability facts.
const at = { timestamp: "2026-12-16T12:00:00Z" };

describe("models.dev refresh 2026-12-16 registrations", () => {
  it("registers the new OpenAI healthcare configurations with full limits and pricing", () => {
    const registered = getProviderModels("openai");
    for (const id of ["gpt-6.3-astra-healthcare", "gpt-6.1-terra-healthcare", "gpt-6-luna-healthcare"]) {
      const row = registered.find(model => model.id === id);
      expect(row, id).toBeTruthy();
      expect(row.supportedFormats).toEqual(["openai-responses"]);
      expect(getCapabilitiesForModel("openai", id)).toMatchObject({
        contextWindow: 1050000, maxInput: 922000, maxOutput: 128000, vision: true, reasoning: true, tools: true,
      });
    }
    expect(getPricingForModel("openai", "gpt-6.3-astra-healthcare", at)).toMatchObject({ input: 8, output: 40, cached: 0.4 });
    expect(getPricingForModel("openai", "gpt-6.1-terra-healthcare", at)).toMatchObject({ input: 1, output: 5, cached: 0.05 });
    expect(getPricingForModel("openai", "gpt-6-luna-healthcare", at)).toMatchObject({ input: 0.1, output: 0.5, cached: 0.01 });
  });

  it("registers dated GPT-4o snapshots as deprecated with the family shutdown", () => {
    const registered = getProviderModels("openai");
    for (const id of ["gpt-4o-2024-08-06", "gpt-4o-2024-11-20"]) {
      const row = registered.find(model => model.id === id);
      expect(row, id).toMatchObject({ deprecated: true, deprecationDate: "2027-01-14" });
      expect(getCapabilitiesForModel("openai", id)).toMatchObject({ contextWindow: 128000, maxOutput: 16384 });
      expect(getPricingForModel("openai", id, at)).toMatchObject({ input: 2.5, output: 10, cached: 1.25 });
    }
  });

  it("registers the GPT-6 family on Copilot and Inkling on Cerebras", () => {
    expect(getProviderModels("gh").some(model => model.id === "gpt-6.3-astra")).toBe(true);
    expect(getCapabilitiesForModel("github", "gpt-6.3-astra")).toMatchObject({
      contextWindow: 1050000, maxInput: 922000, maxOutput: 128000,
    });
    expect(getProviderModels("cerebras").some(model => model.id === "inkling-2-small")).toBe(true);
    expect(getCapabilitiesForModel("cerebras", "inkling-2-small")).toMatchObject({
      contextWindow: 262144, maxOutput: 40960, vision: true,
    });
    // Multimodal catalog rows stay reference-only extracts; no estimate is invented.
    expect(getModelsDevPricingReference("cerebras", "inkling-2-small")).toMatchObject({
      product: "cerebras", cost: { input: 0.19, output: 1.5 },
    });
    expect(getModelsDevPricingStatus("cerebras", "inkling-2-small").status).toBe("reference-only");
    expect(getPricingForModel("cerebras", "inkling-2-small")).toBeNull();
  });

  it("maps Codex capability facts to the exact openai catalog product without touching plan billing", () => {
    expect(getModelsDevProviderId("codex")).toBe("openai");
    const caps = getCapabilitiesForModel("codex", "gpt-6.3-astra");
    expect(caps).toMatchObject({ contextWindow: 1050000, maxInput: 922000, maxOutput: 128000, pdf: false });
    const pub = getPublicModelMetadata("codex", "gpt-6.3-astra", caps);
    expect(pub.capabilityCatalog).toMatchObject({
      product: "openai", model: "gpt-6.3-astra", asOf: "2026-12-22", authenticatedRouteVerified: false,
    });
    // The Codex route restriction is recorded in reviewed facts, not only forced later.
    expect(getReviewedModelMetadata("codex", "gpt-6-astra")?.capabilities?.pdf).toBe(false);
    expect(getReviewedModelMetadata("codex", "gpt-5.4")?.capabilities?.pdf).toBe(false);
    // Subscription billing separation is unchanged: catalog estimates never apply to Codex.
    expect(getModelsDevPricingReference("codex", "gpt-6.3-astra", at)).toBeNull();
  });
});
