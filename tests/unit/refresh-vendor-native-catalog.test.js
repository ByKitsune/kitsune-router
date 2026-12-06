import { describe, expect, it } from "vitest";
import { isValidModel, getModelUpstreamId } from "../../open-sse/config/providerModels.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { calculateCostFromTokens, getPricingForModel } from "../../open-sse/providers/pricing.js";
import { getReviewedModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";
import { getThinkingLevels } from "../../open-sse/providers/thinkingLevels.js";
import mistral from "../../open-sse/providers/registry/mistral.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";

describe("new documented native text routes", () => {
  it.each(["minimax", "minimax-cn"])("admits MiniMax-M3.1-Flash with its exact wire ID on %s", provider => {
    expect(isValidModel(provider, "MiniMax-M3.1-Flash")).toBe(true);
    expect(getModelUpstreamId(provider, "MiniMax-M3.1-Flash")).toBe("MiniMax-M3.1-Flash");
    expect(getCapabilitiesForModel(provider, "MiniMax-M3.1-Flash")).toMatchObject({
      contextWindow: 1000000, maxOutput: null, vision: true, videoInput: true,
      tools: true, reasoning: true, thinkingCanDisable: false,
    });
  });

  it("uses MiniMax's dollar quote, not the CN catalog's FX-normalized rate", () => {
    const usage = { prompt_tokens: 1000000, cached_tokens: 200000, completion_tokens: 100000, reasoning_tokens: 50000 };
    expect(calculateCostFromTokens(usage, getPricingForModel("minimax", "MiniMax-M3.1-Flash"))).toBeCloseTo(0.183, 12);
    expect(calculateCostFromTokens(usage, getPricingForModel("minimax-cn", "MiniMax-M3.1-Flash"))).toBeNull();
  });

  it("admits the documented Mistral Large 4 API names and preserves existing wire IDs", () => {
    expect(isValidModel("mistral", "mistral-large-4")).toBe(true);
    expect(getModelUpstreamId("mistral", "mistral-large-latest")).toBe("mistral-large-latest");
    expect(getCapabilitiesForModel("mistral", "mistral-large-4")).toMatchObject({ vision: true, tools: true, reasoning: true, maxOutput: null });
    for (const id of ["mistral-large", "mistral-large-4", "mistral-large-4-0", "mistral-large-latest"]) {
      expect(isValidModel("mistral", id)).toBe(true);
      expect(getModelUpstreamId("mistral", id)).toBe(id);
      expect(calculateCostFromTokens({ prompt_tokens: 1000000, cached_tokens: 200000, completion_tokens: 100000 }, getPricingForModel("mistral", id))).toBeCloseTo(0.784, 12);
    }
  });

  it.each([["codestral-latest", "2026-12-31"], ["mistral-medium-latest", "2027-04-30"]])("retains %s as a literal callable route and records its scheduled retirement", (id, retirementDate) => {
    expect(isValidModel("mistral", id)).toBe(true);
    expect(getModelUpstreamId("mistral", id)).toBe(id);
    expect(mistral.models.find(model => model.id === id)).toMatchObject({ deprecated: true, deprecationDate: retirementDate });
    expect(getReviewedModelMetadata("mistral", id).limits.lifecycle).toMatchObject({ status: "scheduled-retirement", retirementDate });
  });

  it.each(["k3.1-pro", "k3.1-pro-highspeed"])("registers %s for Kimi Code without a static account ceiling or USD tariff", id => {
    expect(isValidModel("kimi", id)).toBe(true);
    expect(getModelUpstreamId("kimi", id)).toBe(id);
    expect(getCapabilitiesForModel("kimi", id)).toMatchObject({ contextWindow: null, maxInput: null, maxOutput: null, vision: true, videoInput: true });
    expect(getThinkingLevels("kimi", id)).toEqual(["low", "high", "max"]);
    expect(getReviewedModelMetadata("kimi", id).limits).toMatchObject({ planContextWindowMax: 1048576, apiDefaultReasoningEffort: "high" });
    expect(getPricingForModel("kimi", id)).toMatchObject({ input: null, output: null, cached: null });
  });

  it.each(["alicode", "alicode-intl"])("uses the publisher's documented output budgets for %s", provider => {
    for (const [id, maxOutput] of [["qwen3.7-plus", 65536], ["kimi-k2.5", 98304], ["MiniMax-M2.5", 32768]]) {
      expect(getCapabilitiesForModel(provider, id).maxOutput).toBe(maxOutput);
      expect(getReviewedModelMetadata(provider, id).limits.fieldSources.maxOutput).toMatch(/\/opencode$/);
    }
  });

  it("keeps the published Qwen4 Max Token Plan and Studio limits and pricing separate", () => {
    const id = "qwen4-max";
    for (const provider of ["alims-intl", "alitp-intl"]) expect(isValidModel(provider, id)).toBe(true);
    expect(getModelUpstreamId("alitp-intl", "qwen4-max-preview")).toBe(id);
    expect(getCapabilitiesForModel("alims-intl", id)).toMatchObject({ contextWindow: 1000000, maxInput: 991808, maxOutput: 262144 });
    expect(getReviewedModelMetadata("alims-intl", id).limits).toMatchObject({
      nonThinkingMode: { maxInput: 991808, maxOutput: 131072 }, thinkingMode: { maxInput: 983616, maxOutput: 262144 },
    });
    expect(getPricingForModel("alims-intl", id)).toMatchObject({ input: 1.5, output: 4.5, cached: null, cache_creation: null });
    for (const model of [id, "qwen4-max-preview"]) {
      expect(getCapabilitiesForModel("alitp-intl", model)).toMatchObject({ contextWindow: 1000000, maxInput: null, maxOutput: 262144 });
      expect(getReviewedModelMetadata("alitp-intl", model).limits.nonThinkingMaxOutput).toBe(131072);
      expect(getPricingForModel("alitp-intl", model)).toMatchObject({ input: null, output: null, cached: null });
    }
  });

  it("uses the exact Alibaba Studio Kimi quote, including separate cache creation TTLs", () => {
    const id = "kimi-k3.1-pro";
    expect(isValidModel("alims-intl", id)).toBe(true);
    expect(getModelUpstreamId("alims-intl", id)).toBe(id);
    expect(getCapabilitiesForModel("alims-intl", id)).toMatchObject({ contextWindow: 1048576, maxInput: 1048576, maxOutput: 1048576, vision: true, videoInput: false, structuredOutput: true });
    expect(getPricingForModel("alims-intl", id)).toMatchObject({ input: 2, output: 10, cached: 0.2, cache_creation: 2, cache_creation_1h: 4 });
  });

  it("uses OpenRouter's embedding route metadata instead of chat-family defaults", () => {
    const id = "qwen/qwen3-embedding-8b";
    expect(getCapabilitiesForModel("openrouter", id)).toMatchObject({ contextWindow: 40960, maxOutput: null, reasoning: false, tools: false });
    expect(getReviewedModelMetadata("openrouter", id).limits.topProviderContextWindow).toBe(32768);
    expect(getPricingForModel("openrouter", id)).toMatchObject({ input: 0.01, output: 0, cached: null });
    expect(getPricingForModel("openrouter", "perplexity/pplx-embed-v1-0.6b")).toMatchObject({ input: 0.004, output: 0, cached: null });
  });

  it("preserves Baidu's exact native Flash snapshot output range", () => {
    expect(isValidModel("qianfan", "deepseek-v4.1-flash-1017")).toBe(true);
    expect(getCapabilitiesForModel("baidu", "deepseek-v4.1-flash-1017").maxOutput).toBe(393216);
  });

  it("does not borrow Baidu's output cap for Alibaba Token Plan's same-named snapshot", () => {
    expect(isValidModel("alitp-intl", "deepseek-v4.1-flash-1017")).toBe(true);
    expect(getCapabilitiesForModel("alitp-intl", "deepseek-v4.1-flash-1017")).toMatchObject({ vision: true, reasoning: true, maxOutput: null });
  });

  it("admits the explicitly documented Agent Nemotron route with independent limits", () => {
    const model = "perplexity/nemotron-3.5-super-120b-a12b";
    expect(isValidModel("perplexity-agent", model)).toBe(true);
    expect(getCapabilitiesForModel("perplexity-agent", model)).toMatchObject({ contextWindow: 1048576, maxOutput: 131072, vision: false, reasoning: true });
    expect(calculateCostFromTokens({ prompt_tokens: 1000000, cached_tokens: 200000, completion_tokens: 100000, reasoning_tokens: 50000 }, getPricingForModel("perplexity-agent", model))).toBeCloseTo(0.218, 12);
  });

  it("builds Cohere's published OpenAI compatibility URL with the existing adapter", () => {
    expect(new DefaultExecutor("cohere").buildUrl("command-a-plus-05-2026", true)).toBe("https://api.cohere.ai/compatibility/v1/chat/completions");
  });

  it("admits MiMo's exact PAYG ultraspeed ID without extending Token Plan entitlement", () => {
    const model = "mimo-v2.6-pro-ultraspeed";
    expect(isValidModel("xiaomi-mimo", model)).toBe(true);
    expect(isValidModel("xiaomi-tokenplan", model)).toBe(false);
    expect(getCapabilitiesForModel("xiaomi-mimo", model)).toMatchObject({ vision: true, audioInput: true, videoInput: true, tools: true });
    expect(calculateCostFromTokens({ prompt_tokens: 1000000, cached_tokens: 200000, completion_tokens: 100000 }, getPricingForModel("xiaomi-mimo", model))).toBeCloseTo(4.3572, 12);
  });

  it("uses MiniMax's documented CN text endpoint without changing its international route", () => {
    expect(new DefaultExecutor("minimax-cn").buildUrl("MiniMax-M3.1-Flash", true)).toBe("https://api.minimax.cn/anthropic/v1/messages?beta=true");
    expect(new DefaultExecutor("minimax").buildUrl("MiniMax-M3.1-Flash", true)).toBe("https://api.minimax.io/anthropic/v1/messages?beta=true");
  });
});
