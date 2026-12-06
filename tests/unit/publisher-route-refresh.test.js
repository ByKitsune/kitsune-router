import { describe, expect, it } from "vitest";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { getProviderRelayOrigins } from "../../open-sse/config/providerRelayOrigins.js";
import { getDefaultModel, isValidModel, filterAdvertisedModels, PROVIDER_MODELS } from "../../open-sse/config/providerModels.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getReviewedModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";
import { getPricingForModel } from "../../open-sse/providers/pricing.js";

describe("publisher-specific inference routes", () => {
  it("keeps Fireworks US-only model traffic on the published US endpoint through a managed relay", () => {
    const executor = new DefaultExecutor("fireworks");
    const us = "accounts/fireworks/routers/glm-5p3-flash-us";
    expect(isValidModel("fireworks", us)).toBe(true);
    expect(executor.buildUrl(us, true)).toBe("https://us.api.fireworks.ai/inference/v1/chat/completions");
    expect(getProviderRelayOrigins()).toContain("https://us.api.fireworks.ai");
    for (const ordinary of ["accounts/fireworks/routers/kimi-k3-spot", "custom-demo-us", "constructor"]) {
      expect(executor.buildUrl(ordinary, false)).toBe("https://api.fireworks.ai/inference/v1/chat/completions");
    }
  });

  it("keeps explicit Together and Kimchi legacy IDs and uses active default models", () => {
    expect(getDefaultModel("together")).toBe("moonshotai/Kimi-K3.1-Pro");
    expect(getDefaultModel("kimchi")).toBe("minimax-m3.1-flash");
    for (const [provider, id] of [["kimchi", "minimax-m3"], ["together", "openai/gpt-oss-120b"]]) {
      expect(isValidModel(provider, id)).toBe(true);
      const advertised = filterAdvertisedModels(provider, PROVIDER_MODELS[provider]).map(row => row.id);
      expect(advertised).toContain(getDefaultModel(provider));
      expect(advertised).not.toContain(id);
    }
  });

  it("uses the NIM request ceiling and the exact hosted token tariffs", () => {
    expect(getCapabilitiesForModel("nvidia", "nvidia/nemotron-3.5-lightning-30b-a3b").maxOutput).toBe(32768);
    const at = { timestamp: "2026-12-06T12:00:00Z" };
    expect(getPricingForModel("together", "stepfun-ai/Step-5", at)).toMatchObject({ input: 1, output: 2.7, cached: 0.1 });
    expect(getPricingForModel("kimchi", "ergo-1.0", at)).toMatchObject({ input: 1, output: 3, cached: 0.03 });
    const agent = getReviewedModelMetadata("perplexity-agent", "openai/gpt-6.2-astra");
    expect(agent.billing.cacheWriteReference).toEqual({ rate: 10, lifetime: null, tier: { threshold: 272000, rate: 20 } });
    expect(getPricingForModel("perplexity-agent", "openai/gpt-5.6-sol", at).input).toBe(5);
    expect(getPricingForModel("perplexity-agent", "openai/gpt-5.6-sol", { timestamp: "2026-12-03T20:00:00Z" }).input).toBe(4);
    expect(getPricingForModel("perplexity-agent", "openai/gpt-6.2-astra", at)).toMatchObject({
      input: 8, output: 40, cached: 0.4, tier: { threshold: 272000, input: 16, output: 60, cached: 0.8 },
    });
  });
});
