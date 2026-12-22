import { describe, expect, it } from "vitest";
import { getModelSupportedFormats, getModelTargetFormat, getModelType, getProviderModels } from "../../open-sse/config/providerModels.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getPublicModelMetadata, getReviewedModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";
import { VertexExecutor } from "../../open-sse/executors/vertex.js";
import { resolveTransport } from "../../open-sse/services/provider.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { calculateCostFromTokens, getDefaultPricing, getPricingForModel } from "../../open-sse/providers/pricing.js";

describe("primary-evidence model product boundaries", () => {
  it.each([
    ["gpt-6.2-astra-healthcare", 8, 40, 0.4, 10, 20, 32],
    ["gpt-6.2-sol-healthcare", 2, 10, 0.1, 2.5, 5, 8],
    ["gpt-6-astra-healthcare", 10, 50, 1, null, null, 40],
    ["gpt-6.1-sol-healthcare", 2, 10, 0.1, null, null, 8],
  ])("scopes %s to OpenAI Responses and bounds its promotional tariffs", (model, input, output, cached, shortWrite, longWrite, fastLongInput) => {
    expect(getProviderModels("openai").map(row => row.id)).toContain(model);
    expect(getProviderModels("cx").map(row => row.id)).not.toContain(model);
    const transport = resolveTransport("openai", getModelTargetFormat("openai", model));
    expect(getModelSupportedFormats("openai", model)).toEqual(["openai-responses"]);
    expect(new DefaultExecutor("openai").buildUrl(model, false, 0, { runtimeTransport: transport })).toBe("https://api.openai.com/v1/responses");
    expect(getCapabilitiesForModel("openai", model)).toMatchObject({ contextWindow: 1050000, maxInput: 922000, maxOutput: 128000 });
    expect(getPricingForModel("openai", model, { timestamp: "2026-12-31T23:59:59Z" })).toMatchObject({
      input, output, cached, cache_write_30m: shortWrite, cache_write_12h: longWrite, tier: { threshold: 272000, inclusive: false },
      service_tiers: { fast: { cache_write_30m: null, tier: { input: fastLongInput } } },
    });
    expect(getPricingForModel("openai", model, { timestamp: "2026-11-24T03:00:00Z" }).input).toBeNull();
    expect(getDefaultPricing({ timestamp: "2027-01-01T00:00:00Z" }).openai[model].input).toBeNull();
  });

  it.each([
    ["gemini-4-neon", 65536, 3, 15, 0.15, 3.75],
    ["gemini-4-hydrogen", 65536, 1.5, 7.5, 0.075, 1.875],
    ["gemini-4-carbon", 32768, 4, 20, 0.2, null],
    ["gemini-4-argon", 32768, 4, 20, 0.2, null],
  ])("registers %s on Vertex GenerateContent with its single-segment limits", (model, nonStreamMaxOutput, input, output, cached, futureWrite) => {
    expect(getProviderModels("vertex").map(row => row.id)).toContain(model);
    const caps = getCapabilitiesForModel("vx", model);
    expect(caps).toMatchObject({ contextWindow: 1048576, maxInput: null, maxOutput: nonStreamMaxOutput });
    expect(getPublicModelMetadata("vx", model, caps).limits).toMatchObject({ nonStreamMaxOutput, streamMaxOutput: 65536, continuationImplemented: false });
    const executor = new VertexExecutor();
    for (const location of [undefined, "eu"]) {
      const credentials = { accessToken: "test", providerSpecificData: { projectId: "catalog-project", location } };
      expect(new URL(executor.buildUrl(model, true, 0, credentials)).pathname)
        .toBe(`/v1/projects/catalog-project/locations/${location || "global"}/publishers/google/models/${model}:streamGenerateContent`);
    }
    expect(getPricingForModel("vx", model, { timestamp: "2026-12-04T00:00:00Z" })).toMatchObject({ input, output, cached, cache_creation: null });
    expect(getDefaultPricing({ timestamp: "2027-01-12T00:00:00Z" }).vertex[model].cache_creation).toBe(futureWrite);
  });

  it("exposes subscription Fable 5.2 without applying API-key token prices", () => {
    const model = "claude-fable-5-2";
    expect(getProviderModels("cc").map(row => row.id)).toContain(model);
    expect(getReviewedModelMetadata("cc", model)).toMatchObject({
      billing: { kind: "plan" }, limits: { authenticatedRouteVerified: false, cliDefaultEffort: "medium", routeMaxOutput: null },
    });
    expect(getPricingForModel("cc", model)).toMatchObject({ input: null, output: null, cached: null });
    expect(getPricingForModel("anthropic", model).input).toBe(8);
  });

  it.each(["gpt-5.5-pro", "gpt-5.4-pro", "gpt-5.2-pro", "o3-pro", "o1-pro"])("routes %s through Responses instead of unsupported Chat passthrough", model => {
    expect(getModelSupportedFormats("openai", model)).toEqual(["openai-responses"]);
    expect(getModelTargetFormat("openai", model)).toBe("openai-responses");
    const transport = resolveTransport("openai", getModelTargetFormat("openai", model));
    expect(new DefaultExecutor("openai").buildUrl(model, false, 0, { runtimeTransport: transport })).toBe("https://api.openai.com/v1/responses");
    expect(getCapabilitiesForModel("openai", model).audioOutput).toBe(false);
  });

  it.each(["gpt-daybreak-blue-latest", "gpt-daybreak-red-latest"])("keeps approval-required hidden %s out of the universal API and Codex suggestions", model => {
    expect(getProviderModels("openai").some(row => row.id === model)).toBe(false);
    expect(getProviderModels("cx").some(row => row.id === model)).toBe(false);
  });

  it.each(["claude-mythos-5-2", "claude-mythos-5-1", "claude-mythos-5"])("retains verification-only %s tariff facts without promising account eligibility in default suggestions", model => {
    expect(getProviderModels("anthropic").some(row => row.id === model)).toBe(false);
    expect(getProviderModels("cc").some(row => row.id === model)).toBe(false);
  });

  it("keeps Haiku 5.5 Claude Code defaults separate from native API pricing and eligibility", () => {
    expect(getProviderModels("cc").some(model => model.id === "claude-haiku-5-5")).toBe(true);
    expect(getCapabilitiesForModel("anthropic", "claude-haiku-5-5")).toMatchObject({ contextWindow: 1000000, maxInput: null, maxOutput: 128000 });
    expect(getReviewedModelMetadata("cc", "claude-haiku-5-5")).toMatchObject({
      billing: { kind: "api-reference" }, capabilities: { thinkingCanDisable: false },
      limits: { authenticatedRouteVerified: false, cliDefaultEffort: "medium" },
    });
    expect(getProviderModels("cc").some(model => model.id === "claude-mythos-5-1")).toBe(false);
  });

  it("retains exact Haiku 4.5 API aliases and their non-free tariff", () => {
    expect(getProviderModels("anthropic").some(model => model.id === "claude-haiku-4-5")).toBe(true);
    expect(getCapabilitiesForModel("anthropic", "claude-haiku-4-5")).toMatchObject({ contextWindow: 200000, maxOutput: 64000 });
    expect(calculateCostFromTokens({ prompt_tokens: 1000000 }, getPricingForModel("anthropic", "claude-haiku-4-5"))).toBe(1);
  });

  it("includes the stable Gemini CLI custom-tools endpoint without conflating Code Assist with native API access", () => {
    expect(getProviderModels("gc").some(model => model.id === "gemini-3.1-pro-preview-customtools")).toBe(true);
    expect(getCapabilitiesForModel("gc", "gemini-3.1-pro-preview-customtools")).toMatchObject({ contextWindow: 1048576, maxOutput: 65536, audioOutput: false });
    expect(getReviewedModelMetadata("gc", "gemini-3.1-pro-preview-customtools").billing.kind).toBe("api-reference");
    expect(new DefaultExecutor("gemini").buildUrl("gemini-3.8-flash", false)).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
  });

  it("retains Code Assist's literal legacy Flash wire ID without guessing a paid API model behind it", () => {
    expect(getProviderModels("gc").some(model => model.id === "gemini-3-flash")).toBe(true);
    expect(calculateCostFromTokens({ prompt_tokens: 1000000 }, getPricingForModel("gc", "gemini-3-flash"))).toBeNull();
    expect(getCapabilitiesForModel("gc", "gemini-3-flash").contextWindow).toBeNull();
  });

  it("retains deprecated Gemini 2.5 Flash metadata without imposing API lifecycle on OAuth", () => {
    expect(getProviderModels("gemini").some(model => model.id === "gemini-2.5-flash")).toBe(true);
    expect(getReviewedModelMetadata("gemini", "gemini-2.5-flash").limits).toMatchObject({ lifecycleStatus: "deprecated", accountEligibility: "prior-use-required", shutdownDate: "2026-12-01" });
    expect(getReviewedModelMetadata("gc", "gemini-2.5-flash").limits).not.toHaveProperty("accountEligibility");
  });

  it("registers Nano Banana 2.1 as image generation, never chat, with modality-specific unknown totals", () => {
    expect(getModelType("gemini", "gemini-nano-banana-2.1")).toBe("image");
    expect(getCapabilitiesForModel("gemini", "gemini-nano-banana-2.1")).toMatchObject({ imageOutput: true, tools: false, audioOutput: false, contextWindow: null, maxInput: 131072, maxOutput: 32768 });
    expect(calculateCostFromTokens({ prompt_tokens: 1000, completion_tokens: 1000 }, getPricingForModel("gemini", "gemini-nano-banana-2.1"))).toBeNull();
  });

  it.each(["grok-4.20-multi-agent", "grok-4.20-multi-agent-0309"])("sends %s research requests to xAI Responses, not a Chat URL carrying a Responses body", model => {
    expect(getModelSupportedFormats("xai", model)).toEqual(["openai-responses"]);
    const transport = resolveTransport("xai", getModelTargetFormat("xai", model));
    expect(new DefaultExecutor("xai").buildUrl(model, true, 0, { runtimeTransport: transport })).toBe("https://api.x.ai/v1/responses");
  });

  it.each(["gpt-6-sol", "gpt-6-luna"])("accepts %s's documented native API effort range independently of the Codex CLI range", model => {
    expect(getCapabilitiesForModel("openai", model).thinkingEfforts).toEqual(["none", "low", "medium", "high", "xhigh", "max"]);
    expect(getReviewedModelMetadata("cx", model).limits.cliReasoningEfforts).not.toContain("none");
  });

  it.each(["grok-4.7", "grok-4.6", "grok-4.5"])("does not claim that %s reasoning can be disabled", model => {
    expect(getCapabilitiesForModel("xai", model).thinkingCanDisable).toBe(false);
    expect(getCapabilitiesForModel("gcli", model).thinkingCanDisable).toBe(false);
    expect(getCapabilitiesForModel("xai", model).maxOutput).toBeNull();
  });

  it("makes the primary-documented Gemma 4 MoE route discoverable without inventing independent input tokens", () => {
    expect(getProviderModels("gemini").some(row => row.id === "gemma-4-26b-a4b-it")).toBe(true);
    expect(getCapabilitiesForModel("gemini", "gemma-4-26b-a4b-it")).toMatchObject({ contextWindow: 262144, maxInput: null, maxOutput: 32768, vision: true, imageOutput: false });
  });
});
