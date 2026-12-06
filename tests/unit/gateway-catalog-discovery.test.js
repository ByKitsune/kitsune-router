import { describe, expect, it } from "vitest";
import { getDefaultModel, getModelUpstreamId, getProviderModels, isAdvertisedModel } from "open-sse/config/providerModels.js";
import { gatewayChatCatalog } from "open-sse/providers/metadata/gatewayChatCatalog.js";
import { qoderLifecycle } from "open-sse/providers/models/qoderLifecycle.js";
import { normalizeLiveModel } from "@/shared/utils/providerLiveModels.js";
import { FILTERS } from "@/app/api/providers/suggested-models/filters.js";

describe("published gateway chat registrations", () => {
  it("keeps every confirmed model on its exact product and preserves its wire identifier", () => {
    for (const [provider, entries] of Object.entries(gatewayChatCatalog)) {
      const registered = new Map(getProviderModels(provider).map(row => [row.id, row]));
      expect(new Set(entries.map(([id]) => id)).size).toBe(entries.length);
      for (const [id, , date] of entries) {
        expect(registered.has(id), provider + "/" + id).toBe(true);
        expect(getModelUpstreamId(provider, id)).toBe(id);
        if (date) expect(isAdvertisedModel(provider, registered.get(id))).toBe(false);
      }
    }
  });

  it.each([
    ["chutes", "Qwen/Qwen4-35B-A3B-TEE"], ["kilo-gateway", "anthropic/claude-mythos-5.2"],
    ["morph", "morph-qwen4-35b-a3b"], ["ollama", "ergo"],
    ["openrouter", "~z-ai/glm-flash-latest:tee"], ["venice", "qwen-4-35b-a3b"],
    ["vercel-ai-gateway", "alibaba/qwen4-35b-a3b"], ["opencode", "tinsel-alpha-free"],
    ["opencode-go", "subq-savant-1.4-free"],
  ])("exposes the exact newly published %s route %s", (provider, id) => {
    expect(getProviderModels(provider).find(m => m.id === id)).toBeDefined();
  });

  it("uses the same active default for full provider IDs, UI names and aliases", () => {
    expect(getDefaultModel("kgw")).toBe("kilo-auto/free");
    expect(getDefaultModel("kilogateway")).toBe(getDefaultModel("kilo-gateway"));
    expect(getDefaultModel("qoder")).toBe(getDefaultModel("qd"));
  });

  it("omits batch-only rows from OpenRouter live and free suggestions", () => {
    const batch = { id: "model:batch", endpoints: ["/api/v1/batches"], context_length: 256000, pricing: { prompt: "0", completion: "0" } };
    const chat = { ...batch, id: "interactive", endpoints: ["/api/v1/chat/completions"] };
    expect(normalizeLiveModel("openrouter", batch)).toBeNull();
    expect(FILTERS["openrouter-free"]([batch, chat]).map(m => m.id)).toEqual(["interactive"]);
  });

  it("maps Vercel and Venice public types only to service kinds the adapter supports", () => {
    expect(normalizeLiveModel("vercel-ai-gateway", { id: "new", type: "language" })).toMatchObject({ kind: "llm" });
    expect(normalizeLiveModel("vercel-ai-gateway", { id: "judge", type: "evaluation" })).toBeNull();
    expect(normalizeLiveModel("venice", { id: "new", type: "text" })).toMatchObject({ kind: "llm" });
    expect(normalizeLiveModel("venice", { id: "new", type: "image" })).toMatchObject({ kind: "image" });
    const old = normalizeLiveModel("venice", { id: "old", type: "text", model_spec: { deprecation: { removesAt: "2026-12-23T00:00:00.000Z" } } });
    expect(old).toMatchObject({ deprecated: true, deprecationDate: "2026-12-23T00:00:00.000Z" });
    expect(isAdvertisedModel("venice", old)).toBe(false);
  });
});

describe("Qoder published retirements", () => {
  it("keeps saved keys resolvable and follows a fresh display model on a rolling key", () => {
    const id = "qmodel_latest";
    const fallback = getProviderModels("qd").find(model => model.id === id);
    expect(isAdvertisedModel("qd", fallback)).toBe(false);
    expect(isAdvertisedModel("qd", { id })).toBe(false);
    expect(isAdvertisedModel("qd", { id, ...qoderLifecycle(id, "Qwen4-Max-Preview") })).toBe(false);
    expect(isAdvertisedModel("qd", { id, ...qoderLifecycle(id, "Qwen4-Max") })).toBe(true);
    expect(isAdvertisedModel("qd", { id: "performance", ...qoderLifecycle("performance", "Other tier") })).toBe(false);
    expect(getModelUpstreamId("qd", id)).toBe(id);
  });
});
