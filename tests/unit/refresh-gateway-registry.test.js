import { describe, expect, it } from "vitest";
import { getDefaultModel, getModelSupportedFormats, getModelTargetFormat, getModelUpstreamId, getProviderModels, isValidModel, PROVIDER_ID_TO_ALIAS } from "../../open-sse/config/providerModels.js";
import { parseModel } from "../../open-sse/services/model.js";

describe("public gateway catalog at the client registry boundary", () => {
  it.each([
    ["chutes", "google/gemma-4-31B-turbo-TEE"],
    ["nebius", "deepseek-ai/DeepSeek-V4.1-Flash"],
    ["nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b"],
    ["ollama", "minimax-m3.1-flash"],
    ["siliconflow", "deepseek-ai/DeepSeek-V4-Pro-0813"],
    ["together", "meta-models/Muse-Spark-Open-816B-A42B"],
    ["venice", "deepseek-v4-1-flash-1017"],
    ["kgw", "kilo-auto/efficient"],
    ["openrouter", "minimax/minimax-m3.1-flash:free"],
    ["tokenrouter", "deepseek/deepseek-v4.1-flash-1017"],
    ["morph", "morph-dsv41flash-1017"],
    ["oc", "deepseek-v4.1-flash-free"],
    ["kgw", "minimax/minimax-m3.1-flash:free"],
    ["oc", "minimax-m3.1-flash-free"],
  ])("advertises the exact public text ID %s/%s without namespace rewriting", (provider, model) => {
    expect(isValidModel(provider, model)).toBe(true);
    expect(getModelUpstreamId(provider, model)).toBe(model);
    expect(getProviderModels(provider).find(row => row.id === model)?.kind || "llm").toBe("llm");
  });

  it.each([
    ["tokenrouter", "anthropic/claude-haiku-5.5"],
    ["tokenrouter", "google/gemini-4-argon"],
    ["tokenrouter", "typesafe/jev-1.13"],
  ])("does not advertise a new %s/%s route requiring an unsupported native wire", (provider, model) => {
    expect(isValidModel(provider, model)).toBe(false);
  });

  it("keeps existing literal aliases even when an anonymous catalog no longer lists them", () => {
    for (const [provider, model] of [["ollama", "qwen3.5"], ["tokenrouter", "moonshotai/kimi-k3-free"], ["oc", "muse-spark-1.2-contributor-free"]]) {
      expect(isValidModel(provider, model)).toBe(true);
      expect(getModelUpstreamId(provider, model)).toBe(model);
    }
  });

  it.each([
    ["ch", "Amazon-FMR/Ergo-TEE"], ["kgw", "~deepseek/deepseek-flash-latest:tee"],
    ["kgw", "recursive/flint-v1.1:free"], ["vercel", "subquadratic/subq-savant-1.4"],
    ["fireworks", "accounts/fireworks/routers/kimi-k3-spot"], ["nebius", "zai-org/GLM-5.4"],
    ["morph", "morph-ergo"], ["ollama", "glm-5.4"], ["ark", "kimi-k3.1-pro"],
    ["venice", "amazon-ergo-1-0"], ["pplx-agent", "google/gemini-4-neon"],
  ])("retains the publisher's wire ID for %s/%s", (provider, id) => {
    const parsed = parseModel(`${provider}/${id}`);
    const registryKey = PROVIDER_ID_TO_ALIAS[parsed.provider] || parsed.provider;
    expect(parsed.model).toBe(id);
    expect(isValidModel(registryKey, parsed.model)).toBe(true);
    expect(getModelUpstreamId(registryKey, parsed.model)).toBe(id);
  });

  it("keeps removed Venice IDs for saved requests and separates decision-only routes", () => {
    const rows = getProviderModels("venice");
    for (const id of ["zai-org-glm-5", "hermes-3-llama-3.1-405b"]) {
      expect(rows.find(model => model.id === id)).toMatchObject({ deprecated: true });
    }
    expect(isValidModel("morph", "reflex")).toBe(false);
    expect(isValidModel("ollama", "clef:27b")).toBe(false);
  });

  it("uses the exact published hosted caps and tariffs for Mistral and Fireworks", async () => {
    const { getCapabilitiesForModel } = await import("../../open-sse/providers/capabilities.js");
    const { getPricingForModel } = await import("../../open-sse/providers/pricing.js");
    expect(getCapabilitiesForModel("mistral", "zai-glm-5-4")).toMatchObject({
      contextWindow: 1000000, maxInput: null, maxOutput: 128000, vision: null,
    });
    const model = "accounts/fireworks/routers/kimi-k3-spot";
    expect(getPricingForModel("fireworks", model)).toMatchObject({ input: 1.5, output: 7.5, cached: 0.15 });
    expect(getPricingForModel("fireworks", model, { timestamp: "2026-12-01T00:00:00Z" }).input).toBeNull();
    expect(getPricingForModel("ark", "glm-5.4")).toMatchObject({ input: null, output: null });
  });

  it.each([
    ["chutes", "moonshotai/Kimi-K3-TEE"],
    ["nebius", "deepseek-ai/DeepSeek-V4-Flash-0731"],
    ["nvidia", "minimaxai/minimax-m2.7"],
    ["ollama", "gpt-oss:120b"],
    ["siliconflow", "deepseek-ai/DeepSeek-V4-Pro"],
    ["together", "moonshotai/Kimi-K3.1-Pro"],
    ["venice", "venice-uncensored-1-2"],
    ["kgw", "kilo-auto/free"],
    ["openrouter", "openai/text-embedding-3-large"],
    ["tokenrouter", "MiniMax-Hailuo-2.3"],
    ["morph", "morph-v3-large"],
    ["oc", "deepseek-v4.1-flash-free"],
  ])("selects the first active catalog model for %s", (provider, expected) => {
    expect(getDefaultModel(provider)).toBe(expected);
  });

  it("limits new OpenCode Chat routes to the adapter's actual supported format", async () => {
    expect(getModelTargetFormat("oc", "deepseek-v4.1-flash-free")).toBe("openai");
    expect(getModelSupportedFormats("oc", "deepseek-v4.1-flash-free")).toEqual(["openai"]);
    const { getCapabilitiesForModel } = await import("../../open-sse/providers/capabilities.js");
    expect(getCapabilitiesForModel("opencode", "deepseek-v4.1-flash-free")).toMatchObject({
      contextWindow: 200000, maxInput: null, maxOutput: 32000, thinkingEfforts: ["low", "high", "max"],
      audioInput: false, videoInput: false, imageOutput: false, audioOutput: false,
    });
  });

  it("uses the NVIDIA Super VL request schema for video input and its completion ceiling", async () => {
    const { getCapabilitiesForModel } = await import("../../open-sse/providers/capabilities.js");
    expect(getCapabilitiesForModel("nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b")).toMatchObject({ audioInput: false, videoInput: true, imageOutput: false, audioOutput: false, contextWindow: null, maxInput: null, maxOutput: 131072 });
  });

  it.each([
    ["tokenrouter", "openai/gpt-6.1-sol"],
    ["opencode", "minimax-m3.1-flash-free"],
  ])("does not manufacture %s/%s route limits from another vendor's model name", async (provider, model) => {
    const { getCapabilitiesForModel } = await import("../../open-sse/providers/capabilities.js");
    expect(getCapabilitiesForModel(provider, model)).toMatchObject({ contextWindow: null, maxInput: null, maxOutput: null });
  });
});
