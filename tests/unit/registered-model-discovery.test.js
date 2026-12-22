import { describe, expect, it } from "vitest";
import { getProviderModels, getModelTargetFormat } from "../../open-sse/config/providerModels.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import geminiImage from "../../open-sse/handlers/imageProviders/gemini.js";

describe("December publisher catalog additions", () => {
  it.each([
    ["openrouter", "openai/gpt-6.3-astra"],
    ["kilo-gateway", "openai/gpt-6.3-astra-fast"],
    ["vercel-ai-gateway", "meta/muse-ember-1.1"],
    // On December 22 Vercel lists this classifier as type language with text output.
    ["vercel-ai-gateway", "meta/llama-guard-4-12b"],
    ["venice", "openai-gpt-63-astra"],
  ])("keeps %s/%s an account-overridable Chat fallback", (provider, id) => {
    expect(getProviderModels(provider).find(row => row.id === id)).toMatchObject({
      id, kind: "llm", catalogFallback: true,
    });
  });

  it("leaves unsupported or account-gated catalog records out of the new gateway seeds", () => {
    expect(getProviderModels("openrouter").map(({ id }) => id)).not.toContain("openai/gpt-6.3-astra:batch");
    expect(getProviderModels("kilo-gateway").map(({ id }) => id)).not.toContain("anthropic/claude-fable-5.2-fast");
    expect(getProviderModels("vercel-ai-gateway").map(({ id }) => id)).not.toContain("openai/text-embedding-3-large");
  });

  it("constructs the exact Gemini image generation payload without editing claims", () => {
    const id = "gemini-nano-banana-3";
    expect(getProviderModels("gemini").find(row => row.id === id)).toMatchObject({
      id, kind: "image", params: [],
    });
    expect(geminiImage.buildUrl(id)).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent");
    expect(geminiImage.buildBody(id, { prompt: "A blue circle" })).toEqual({
      contents: [{ parts: [{ text: "A blue circle" }] }],
      generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
    });
  });

  it("uses Perplexity Agent Responses for its exact Astra registration", () => {
    const id = "openai/gpt-6.3-astra";
    expect(getModelTargetFormat("perplexity-agent", id)).toBe("openai-responses");
    expect(new DefaultExecutor("perplexity-agent").buildUrl(id, true)).toBe("https://api.perplexity.ai/v1/responses");
  });

  it.each([
    "zai-org/GLM-5.3-Flash",
    "nvidia/Nemotron-3.5-Super-VL",
    "nvidia/Nemotron-3_5-Lightning",
  ])("preserves Nebius Serverless wire spelling for %s", id => {
    expect(getProviderModels("nebius").find(row => row.id === id)?.supportedFormats).toEqual(["openai"]);
    expect(new DefaultExecutor("nebius").buildUrl(id, true)).toBe("https://api.tokenfactory.nebius.com/v1/chat/completions");
  });

  it("uses the hosted NVIDIA NIM Chat route for Cosmos3 Nano Reasoner", () => {
    const id = "nvidia/cosmos3-nano-reasoner";
    expect(getProviderModels("nvidia").find(row => row.id === id)?.supportedFormats).toEqual(["openai"]);
    expect(new DefaultExecutor("nvidia").buildUrl(id, true)).toBe("https://integrate.api.nvidia.com/v1/chat/completions");
  });
});
