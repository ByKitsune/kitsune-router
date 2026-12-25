import { describe, expect, it } from "vitest";
import { filterAdvertisedModels, getProviderModels, getModelTargetFormat } from "../../open-sse/config/providerModels.js";
import { getOpenCodeRegistryModel, isFreeOpenCodeModel, normalizeOpenCodeChatModels, normalizeOpenCodeModel, OPENCODE_CATALOG_URLS } from "../../open-sse/config/opencodeCatalog.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { OpenCodeExecutor } from "../../open-sse/executors/opencode.js";
import { openCodeGoCatalog, openCodeZenCatalog } from "../../open-sse/providers/metadata/opencodeCatalogData.js";
import { getReviewedModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";
import { getPricingForModel, resolveEffectivePricing } from "../../open-sse/providers/pricing.js";
import { resolveTransport } from "../../open-sse/services/provider.js";
import { validateOpenCodeKey } from "../../open-sse/services/opencodeValidation.js";

describe("first-party OpenCode catalogs", () => {
  it("captures the public inference catalogs and registers the new SubQ Responses models", () => {
    expect(OPENCODE_CATALOG_URLS).toEqual({
      zen: "https://opencode.ai/inference/v1/models",
      go: "https://opencode.ai/inference/go/v1/models",
    });
    expect(openCodeZenCatalog.source.url).toBe(OPENCODE_CATALOG_URLS.zen);
    expect(openCodeGoCatalog.source.url).toBe(OPENCODE_CATALOG_URLS.go);
    for (const id of ["subq-savant-1.4", "subq-savant-1.5"]) {
      const row = openCodeGoCatalog.models.find(model => model.id === id);
      expect(row).toMatchObject({ targetFormat: "openai-responses", pricing: { input: 0.1, output: 0.5, cached: 0.01 } });
      expect(row.retainedSource).toBeUndefined();
      expect(getModelTargetFormat("opencode-go", id)).toBe("openai-responses");
    }
  });

  it("advertises listed Free chat models while preserving saved routes and prior evidence", () => {
    const advertised = filterAdvertisedModels("oc", getProviderModels("oc")).map(model => model.id);
    expect(advertised.sort()).toEqual([
      "big-pickle", "deepseek-v4.1-flash-free", "flint-v1.1-free", "hy4-flash-free", "iceman-free",
      "mimo-v2.6-flash-free", "muse-ember-1.1-free", "nemotron-3.5-lightning-free", "nemotron-3.5-super-vl-free",
    ]);
    const id = "subq-savant-1.4-free";
    expect(getModelTargetFormat("oc", id)).toBe("openai-responses");
    expect(getReviewedModelMetadata("oc", id).provenance.catalog.verifiedAtUtc).toBe("2026-12-22T16:52:29.302Z");
    const saved = openCodeZenCatalog.models.find(model => model.id === id);
    const retained = url => getOpenCodeRegistryModel({ ...saved, retainedSource: { url } });
    expect(retained(OPENCODE_CATALOG_URLS.zen).deprecated).toBe(true);
    expect(retained(OPENCODE_CATALOG_URLS.go).deprecated).toBeUndefined();
    expect(getOpenCodeRegistryModel(openCodeZenCatalog.models.find(model => model.id === "claude-sonnet-4-5")).deprecated).toBeUndefined();
  });

  it("uses hosted input modalities and only explicit auto-only Chat declarations", () => {
    expect(getCapabilitiesForModel("opencode", "nemotron-3.5-super-vl-free").vision).toBe(false);
    expect(getCapabilitiesForModel("opencode", "mimo-v2.6-flash-free").vision).toBe(true);
    expect(openCodeZenCatalog.models.filter(row => row.capabilities.toolChoiceAutoOnly).map(row => row.id))
      .toEqual(["mimo-v2.6-flash-free"]);
    expect(getReviewedModelMetadata("oc", "mimo-v2.6-flash-free").capabilities.toolChoiceAutoOnly).toBe(true);
    const normalize = (choice, price = 0) => normalizeOpenCodeModel({
      id: "fixture", type: "chat", cost: { text: { input: { price }, output: { price } } },
      api: { "chat-completions": { base_url: "https://opencode.ai/inference/openai/v1", capabilities: { tools: { choice } } } },
    }, "zen").capabilities.toolChoiceAutoOnly;
    expect(normalize(["auto"])).toBe(true);
    expect(normalize(["auto"], 1)).toBeUndefined();
    expect(normalize(["auto", "none", "required", "tool"])).toBeUndefined();
    expect(normalize(undefined)).toBeUndefined();
  });

  it.each([
    ["deepseek-v4.1-flash", 0.3, 0.12], ["glm-5.3", 1.4, 0.56],
    ["gemini-4-argon", 2, 4], ["gemini-4-carbon", 2, 4],
  ])("uses the observed Zen rate for %s at the event timestamp", (id, oldInput, newInput) => {
    const row = openCodeZenCatalog.models.find(model => model.id === id);
    const boundary = Date.parse(row.priceObservedFrom);
    expect(getPricingForModel("opencode-zen", id, { timestamp: boundary - 1 }).input).toBe(oldInput);
    expect(getPricingForModel("opencode-zen", id, { timestamp: boundary }).input).toBe(newInput);
    expect(getPricingForModel("opencode-zen", id, { timestamp: "2026-10-01T00:00:00Z" }).input).toBeNull();
  });

  it("imports chat lanes from a mixed catalog and rejects malformed chat records", () => {
    const chat = {
      id: "fixture", type: "chat", cost: { text: { input: { price: 0 }, output: { price: 1 } } },
      api: { "chat-completions": { base_url: "https://opencode.ai/inference/go/openai/v1" } },
    };
    const embedding = { id: "vector", type: "embedding", api: { embeddings: {} } };
    const speech = { id: "speech", type: "speech", api: { speech: {} } };
    expect(normalizeOpenCodeChatModels([embedding, chat, speech], "go").map(row => row.id)).toEqual(["fixture"]);
    for (const rows of [[embedding], [chat, chat], [chat, { type: "unknown" }], [chat, { type: "chat" }]]) {
      expect(() => normalizeOpenCodeChatModels(rows, "go")).toThrow(/Unrecognized/);
    }
  });

  it("retains the earlier source and wire format of a saved ID absent from the newer listing", () => {
    const id = "claude-sonnet-4-5";
    const row = openCodeZenCatalog.models.find(model => model.id === id);
    expect(row.retainedSource.verifiedAtUtc).not.toBe(openCodeZenCatalog.source.verifiedAtUtc);
    expect(getProviderModels("opencode-zen").map(model => model.id)).toContain(id);
    expect(getModelTargetFormat("opencode-zen", id)).toBe("claude");
    expect(getReviewedModelMetadata("opencode-zen", id).provenance.catalog).toEqual(row.retainedSource);
  });

  it.each([
    ["muse-ember-1.1-free", "openai-responses", "responses"],
    ["deepseek-v4.1-flash-fast", "openai", "chat/completions"],
  ])("uses the published Go transport for %s", (id, format, path) => {
    expect(getModelTargetFormat("opencode-go", id)).toBe(format);
    expect(resolveTransport("opencode-go", format, id).baseUrl).toBe(`https://opencode.ai/inference/go/openai/v1/${path}`);
  });

  it("uses the publisher endpoints for listed OpenCode Free models and keeps saved legacy routes", () => {
    const executor = new OpenCodeExecutor();
    expect(executor.buildUrl("flint-v1.1-free")).toBe("https://opencode.ai/inference/openai/v1/chat/completions");
    expect(executor.buildUrl("deepseek-v4.1-flash-free(high)")).toBe("https://opencode.ai/inference/openai/v1/chat/completions");
    expect(executor.buildUrl("muse-ember-1.1-free")).toBe("https://opencode.ai/inference/openai/v1/responses");
    expect(executor.buildUrl("big-pickle")).toBe("https://opencode.ai/inference/openai/v1/chat/completions");
    expect(executor.buildUrl("seaglass-alpha-free")).toBe("https://opencode.ai/inference/v1/chat/completions");
  });
  it("registers every captured route under its own billing product", () => {
    const free = new Set(getProviderModels("oc").map(model => model.id));
    const zen = new Set(getProviderModels("opencode-zen").map(model => model.id));
    const go = new Set(getProviderModels("opencode-go").map(model => model.id));
    for (const row of openCodeZenCatalog.models) {
      expect((isFreeOpenCodeModel(row) ? free : zen).has(row.id), row.id).toBe(true);
    }
    for (const row of openCodeGoCatalog.models) {
      expect(go.has(row.id), row.id).toBe(true);
      const metadata = getReviewedModelMetadata("ocg", row.id);
      expect(metadata.billing).toMatchObject({ kind: "subscription-reference", catalogReferencePricing: row.pricing });
      expect(getPricingForModel("ocg", row.id)).toMatchObject({ input: null, output: null });
    }
    expect(getPricingForModel("oc", "big-pickle")).toMatchObject({ input: 0, output: 0, cached: 0 });
    expect(free.has("gpt-6.2-sol")).toBe(false);
    expect(go.has("gpt-6.2-astra")).toBe(false);
  });

  it.each([
    ["gpt-6.2-sol", { input: 2, cached: 0.1, output: 10, cache_write_30m: 2.5, cache_write_12h: 5 }, { input: 4, cached: 0.2, output: 15 }],
    ["gpt-6.2-astra", { input: 8, cached: 0.4, output: 40, cache_write_30m: 10, cache_write_12h: 20 }, { input: 16, cached: 0.8, output: 60 }],
  ])("routes paid Zen %s through Responses and prices its own context tiers", (model, standard, longContext) => {
    const provider = "opencode-zen";
    expect(getModelTargetFormat(provider, model)).toBe("openai-responses");
    const executor = new DefaultExecutor(provider);
    const credentials = { apiKey: "fixture", runtimeTransport: resolveTransport(provider, "openai-responses") };
    const url = executor.buildUrl(model, true, 0, credentials);
    expect(url).toBe("https://opencode.ai/inference/openai/v1/responses");
    expect(executor.buildHeaders(credentials, true, url, model)).toMatchObject({ Authorization: "Bearer fixture" });
    const quote = getPricingForModel(provider, model);
    expect(resolveEffectivePricing(quote, 272000)).toMatchObject(standard);
    expect(resolveEffectivePricing(quote, 272001)).toMatchObject(longContext);
  });

  it.each(["opencode-zen", "opencode-go"])("constructs the Gemini RPC with the correct key for %s", (provider) => {
    const model = "gemini-4-argon";
    const executor = new DefaultExecutor(provider);
    const credentials = { apiKey: "fixture", runtimeTransport: resolveTransport(provider, "gemini") };
    const prefix = provider === "opencode-go" ? "go/" : "";
    expect(getModelTargetFormat(provider, model)).toBe("gemini");
    const url = executor.buildUrl(model, true, 0, credentials);
    expect(url).toBe(`https://opencode.ai/inference/${prefix}google/v1beta/models/${model}:streamGenerateContent?alt=sse`);
    expect(executor.buildHeaders(credentials, true, url, model)).toMatchObject({ "x-goog-api-key": "fixture" });
  });

  it("requires an explicit free tariff and a first-party endpoint instead of trusting the ID suffix", () => {
    const raw = {
      id: "future-free", type: "chat", cost: { text: { input: { price: 0 }, output: { price: 1 } } },
      api: { "chat-completions": { base_url: "https://opencode.ai/inference/openai/v1" } },
    };
    expect(isFreeOpenCodeModel(normalizeOpenCodeModel(raw, "zen"))).toBe(false);
    raw.cost.text.output.price = 0;
    expect(isFreeOpenCodeModel(normalizeOpenCodeModel(raw, "zen"))).toBe(true);
    raw.api["chat-completions"].base_url = "https://example.com/v1";
    expect(normalizeOpenCodeModel(raw, "zen")).toBeNull();
  });

  it("registers Go MiniMax M4 on its published Chat and Messages lanes with allowance pricing", () => {
    const model = "minimax-m4";
    const row = getReviewedModelMetadata("ocg", model);
    expect(row.capabilities).toMatchObject({ contextWindow: 1_000_000, maxInput: null, maxOutput: 262_144, vision: true, tools: true });
    expect(row.billing).toMatchObject({
      kind: "subscription-reference", invoiceVerified: false, catalogReferencePricing: { input: 0.8, output: 3.1, cached: 0.05 },
    });
    expect(getPricingForModel("opencode-go", model)).toMatchObject({ input: null, output: null, cached: null });
    expect(resolveTransport("opencode-go", "openai", model).baseUrl).toBe("https://opencode.ai/inference/go/openai/v1/chat/completions");
    expect(resolveTransport("opencode-go", "claude", model).baseUrl).toBe("https://opencode.ai/inference/go/anthropic/v1/messages");
  });

  it("checks Go usage without starting a generation or inventing a session", async () => {
    const result = await validateOpenCodeKey("opencode-go", "fixture", async (url, { headers, method, body }) => {
      expect(url).toBe("https://opencode.ai/inference/go/v1/usage");
      expect(method).toBe("GET");
      expect(body).toBeUndefined();
      expect(headers.Authorization).toBe("Bearer fixture");
      expect(headers).not.toHaveProperty("x-opencode-session");
      const meter = { status: "ok", percent: 0, resetsAt: "2027-01-01T00:00:00.000Z" };
      return Response.json({ usage: { rolling: meter, weekly: meter, monthly: meter } });
    });
    expect(result).toEqual({ valid: true, error: null });
  });

  it("checks Zen through the authenticated Console list", async () => {
    const result = await validateOpenCodeKey("opencode-zen", "fixture", async (url, { method, body, headers }) => {
      expect(url).toBe("https://opencode.ai/console/api/v1/models");
      expect(method).toBe("GET");
      expect(body).toBeUndefined();
      expect(headers.Authorization).toBe("Bearer fixture");
      return Response.json({ opencode: { id: "opencode", name: "Workspace", models: {
        example: { id: "example", name: "Example", type: "chat" },
      } } });
    });
    expect(result).toEqual({ valid: true, error: null });
  });
});

describe("December 22 OpenCode catalog additions", () => {
  const routes = {
    openai: "openai/v1/chat/completions",
    "openai-responses": "openai/v1/responses",
    claude: "anthropic/v1/messages",
    gemini: "google/v1beta/models",
  };

  it.each([
    ["deepseek-v4.1-flash-fast", "openai", 0.6, 2.4, 0.012, null],
    ["gemini-helium", "gemini", 1.5, 7.5, 0.075, null],
    ["muse-ember-1.1", "openai-responses", 0.07, 0.35, 0.002, null],
    ["glm-5.3-fast", "openai", 2.8, 8.8, 0.52, null],
    ["kimi-k3.1-pro-fast", "openai", 4, 20, 0.4, 4],
    ["minimax-m3.1-flash", "openai", 0.15, 0.6, 0.015, 0.15],
    ["hy4", "openai", 0.834, 2.501, 0.042, null],
    ["nemotron-3.5-super-vl", "openai", 0.15, 0.5, 0.02, null],
    ["claude-opus-5-6", "claude", 4, 20, 0.2, 5],
    ["claude-sonnet-5-6", "claude", 2, 10, 0.1, 2.5],
  ])("routes %s to Zen and prices it from the first observation", (id, format, input, output, cached, cache_creation) => {
    const provider = "opencode-zen";
    const firstSeen = Date.parse("2026-12-22T16:52:29.302Z");
    expect(getModelTargetFormat(provider, id)).toBe(format);
    expect(resolveTransport(provider, format, id).baseUrl).toBe(`https://opencode.ai/inference/${routes[format]}`);
    expect(getPricingForModel(provider, id, { timestamp: firstSeen - 1 }).input).toBeNull();
    expect(getPricingForModel(provider, id, { timestamp: firstSeen })).toMatchObject({ input, output, cached, cache_creation });
  });

  it.each([
    ["muse-ember-1.1", 0.07, 0.35, 0.002, null],
    ["glm-5.3-fast", 2.8, 8.8, 0.52, null],
    ["kimi-k3.1-pro-fast", 4, 20, 0.4, 4],
    ["kimi-k3.2-flash", 0.3, 1.2, 0.006, 0.3],
  ])("keeps Go %s allowance values separate from cash", (id, input, output, cached, cache_creation) => {
    expect(getReviewedModelMetadata("ocg", id).billing).toMatchObject({
      kind: "subscription-reference", invoiceVerified: false,
      catalogReferencePricing: { input, output, cached, cache_creation },
    });
    expect(getPricingForModel("ocg", id)).toMatchObject({ input: null, output: null, cached: null });
  });

  it("retains the previous evidence for removed IDs and keeps the old tariff start for unchanged rates", () => {
    for (const id of ["muse-spark-1.2-contributor", "muse-spark-1.3-contributor", "muse-ember-1.1-free"]) {
      expect(getReviewedModelMetadata("ocg", id).provenance.catalog.verifiedAtUtc).toBe("2026-12-12T06:41:44.096Z");
      expect(getModelTargetFormat("opencode-go", id)).toBe("openai-responses");
    }
    expect(getReviewedModelMetadata("oc", "seaglass-alpha-free").provenance.catalog.verifiedAtUtc).toBe("2026-12-12T06:41:44.141Z");
    const earlier = { timestamp: "2026-12-13T00:00:00Z" };
    expect(getPricingForModel("oc", "seaglass-alpha-free", earlier)).toMatchObject({ input: 0, output: 0 });
    expect(getPricingForModel("opencode-zen", "deepseek-v4.1-flash", earlier)).toMatchObject({ input: 0.12, output: 0.48 });
  });
});
