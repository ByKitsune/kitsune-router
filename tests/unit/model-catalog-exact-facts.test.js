import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const previousDataDir = process.env.DATA_DIR;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "zen-catalog-facts-"));
process.env.DATA_DIR = dataDir;
const provider = "openai-compatible-catalog-contract";
const current = { contextWindow: 200000, maxInput: null, maxOutput: 64000 };
let build, reader, capabilities;
beforeAll(async () => {
  ({ build } = await import("../../src/lib/modelCatalog/sync.js"));
  reader = await import("../../open-sse/providers/catalogOverride.js");
  capabilities = await import("../../open-sse/providers/capabilities.js");
});
afterEach(() => {
  vi.restoreAllMocks();
  capabilities.setCatalogSource(null);
  delete capabilities.MODEL_CAPABILITIES["catalog-partial-opaque"];
  delete capabilities.MODEL_CAPABILITIES["catalog-explicit-opaque"];
});
afterAll(() => {
  if (previousDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = previousDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});
async function publish(catalog, entries, syncedAt = Date.UTC(2030, 0, 1)) {
  const built = build(catalog, entries);
  fs.writeFileSync(reader.CATALOG_FILE, JSON.stringify({ v: reader.CATALOG_VERSION, syncedAt, ...built }));
  reader.invalidateCatalog();
  await reader.installCatalogSource();
  return built;
}
function row(model, extra = {}) { return { provider, model, current, ...extra }; }
function source(model, facts) { return { [provider]: { models: { [model]: facts } } }; }

describe("exact provider catalog facts at the live capability reader", () => {
  it("uses a newer exact capture for request limits, reviewed discovery and field provenance", async () => {
    const { applyReviewedCapabilities, getPublicModelMetadata } = await import("../../open-sse/providers/metadata/reviewed.js");
    const { getModelsDevCapabilityReference } = await import("../../open-sse/providers/metadata/modelsDevCapabilityResolution.js");
    const product = "cerebras", model = "gpt-oss-120b";
    const pinned = getModelsDevCapabilityReference(product, model);
    const observed = Date.parse(pinned.source.retrievedAtUtc) + 86400000;
    const entry = { provider: product, model, current: capabilities.getCapabilitiesForModel(product, model) };
    const publishCurrent = (limit, at) => publish({ [product]: { models: { [model]: { limit } } } }, [entry], at);
    const changed = { context: 222222, input: 200000, output: 22222 };
    await publishCurrent(changed, observed);
    const caps = capabilities.getCapabilitiesForModel(product, model);
    expect(caps).toMatchObject({ contextWindow: 222222, maxInput: 200000, maxOutput: 22222 });
    expect(applyReviewedCapabilities(caps, product, model)).toMatchObject(caps);
    expect(getPublicModelMetadata(product, model, caps)).toMatchObject({
      capabilityVerification: { maxInput: { kind: "catalog-reference" } },
      capabilityCatalog: { asOf: new Date(observed).toISOString().slice(0, 10) },
    });
    const { buildStaticModelsList } = await import("../../src/app/api/v1/models/route.js");
    const list = await buildStaticModelsList(["llm"]);
    const listed = list.find(row => row.id === "cerebras/gpt-oss-120b");
    expect(listed).toMatchObject({ context_length: 222222, max_input_tokens: 200000, max_completion_tokens: 22222 });

    await publishCurrent({ output: 12345 }, observed + 1000);
    expect(capabilities.getCapabilitiesForModel(product, model)).toMatchObject({ contextWindow: null, maxOutput: 12345 });

    await publishCurrent(changed, Date.parse(pinned.source.retrievedAtUtc) - 1000);
    expect(capabilities.getCapabilitiesForModel(product, model).contextWindow).toBe(pinned.capabilities.contextWindow);
  });

  it("publishes literal product and cache rates separately from the effective account quote", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2030, 0, 1));
    const { getPublicModelMetadata } = await import("../../src/lib/modelCatalog/publicMetadata.js");
    const { getModelsDevPricingReference } = await import("../../open-sse/providers/metadata/modelsDevPricing.js");
    const model = "nvidia/nemotron-3.5-lightning";
    const source = getModelsDevPricingReference("openrouter", model, { timestamp: Date.now() });
    const metadata = getPublicModelMetadata("openrouter", model);
    expect(metadata.pricingCatalog).toEqual({
      source: "https://models.dev/api.json", asOf: source.verifiedAtUtc.slice(0, 10),
      kind: "exact-product-catalog-reference", product: "openrouter", model, cost: source.cost, currency: "USD", unit: "1M tokens",
    });
    expect(metadata.pricingCatalog.cost.cache_read).toBeGreaterThan(0);
    expect(metadata.pricingCatalog.cost).not.toHaveProperty("cache_write");
    // OpenRouter now publishes its own literal text tariff. The catalog
    // remains a separate advisory field and neither exposes an account price.
    expect(metadata.pricing).toEqual({ input: 0.025, output: 0.1, cached: 0.005 });
    expect(metadata.billing).toMatchObject({ kind: "metered", currency: "USD", invoiceVerified: false });
    expect(metadata.sources).toContain("https://openrouter.ai/api/v1/models");
    expect(getPublicModelMetadata("unrelated-private-route", model)?.pricing).toBeUndefined();
    expect(getPublicModelMetadata("unrelated-private-route", model)?.pricingCatalog).toBeUndefined();
  });

  it("resolves newly discovered literal model limits without requiring a static registry entry", async () => {
    const { getPublicModelMetadata } = await import("../../open-sse/providers/metadata/reviewed.js");
    const id = "vendor/new-live-model";
    await publish({ openrouter: { models: { [id]: { limit: { context: 90000, input: 80000 } } } } }, []);
    const caps = capabilities.getCapabilitiesForModel("openrouter", id);
    expect(caps).toMatchObject({ contextWindow: 90000, maxInput: 80000, maxOutput: null });
    expect(getPublicModelMetadata("openrouter", id, caps)).toMatchObject({
      capabilityCatalog: { product: "openrouter", model: id }, capabilityVerification: { maxInput: { kind: "catalog-reference" } },
    });
    expect(reader.getCatalogLimits("openrouter", "new-live-model")).toBeNull();
  });

  it("keeps exact input/context/output limits even when they differ by less than ten percent", async () => {
    const model = "opaque-exact-window";
    await publish(source(model, { limit: { context: 1048576, input: 1024000, output: 65536 } }), [
      row(model, { current: { contextWindow: 1000000, maxInput: 900000, maxOutput: 64000 } }),
    ]);
    expect(capabilities.getCapabilitiesForModel(provider, model)).toMatchObject({ contextWindow: 1048576, maxInput: 1024000, maxOutput: 65536 });
  });

  it("fills unknown independent limits rather than losing them to NaN comparisons", async () => {
    const model = "opaque-unknown-window";
    await publish(source(model, { limit: { context: 500000, input: 450000, output: 50000 } }), [row(model, { current: { contextWindow: null, maxInput: null, maxOutput: null } })]);
    expect(capabilities.getCapabilitiesForModel(provider, model)).toMatchObject({ contextWindow: 500000, maxInput: 450000, maxOutput: 50000 });
  });

  it("does not invent a separate input maximum when only a context window is published", async () => {
    const model = "opaque-shared-context";
    await publish(source(model, { limit: { context: 500000, output: 50000 } }), [row(model)]);
    expect(capabilities.getCapabilitiesForModel(provider, model).maxInput).toBeNull();
  });

  it("lets explicit text-only/nonreasoning/no-tools facts beat name-based guesses", async () => {
    const model = "qwen3.8-vl-catalog-canary";
    await publish(source(model, { modalities: { input: ["text"], output: ["text"] }, reasoning: false, tool_call: false }), [row(model)]);
    expect(capabilities.getCapabilitiesForModel(provider, model)).toMatchObject({ vision: false, pdf: false, audioInput: false, videoInput: false, reasoning: false, tools: false });
  });

  it("does not turn omitted input modalities into an explicit negative", async () => {
    const model = "qwen3.8-vl-missing-input";
    const built = await publish(source(model, { reasoning: false }), [row(model)]);
    expect(built.models[`${provider}:${model}`]).not.toHaveProperty("vision");
    expect(capabilities.getCapabilitiesForModel(provider, model).vision).toBe(true);
  });

  it("fills limits absent from a partial exact table without replacing its explicit capabilities", async () => {
    const model = "catalog-partial-opaque";
    capabilities.MODEL_CAPABILITIES[model] = { vision: true };
    await publish(source(model, { modalities: { input: ["text"] }, limit: { context: 262144, input: 240000, output: 32768 } }), [row(model)]);
    expect(capabilities.getCapabilitiesForModel(provider, model)).toMatchObject({ vision: true, contextWindow: 262144, maxInput: 240000, maxOutput: 32768 });
  });

  it("preserves explicit exact flags and independently declared route ceilings", async () => {
    const model = "catalog-explicit-opaque";
    const declared = { vision: false, reasoning: true, tools: false, contextWindow: 123456, maxInput: 98765, maxOutput: 20000 };
    capabilities.MODEL_CAPABILITIES[model] = declared;
    await publish(source(model, { modalities: { input: ["text", "image"] }, reasoning: false, tool_call: true, limit: { context: 1000000, input: 900000, output: 100000 } }), [row(model)]);
    expect(capabilities.getCapabilitiesForModel(provider, model)).toMatchObject(declared);
  });

  it.each([false, true])("prefers the declared Kimi coding-plan product over an identically named direct catalog regardless of order (%s)", async (reverse) => {
    const model = "opaque-product-collision";
    const records = [
      ["kimi", { models: { [model]: { modalities: { input: ["text", "image"] }, limit: { context: 1000000, output: 128000 } } } }],
      ["kimi-code-plan-cn", { models: { [model]: { modalities: { input: ["text"] }, limit: { context: 262144, output: 32768 } } } }],
    ];
    await publish(Object.fromEntries(reverse ? [...records].reverse() : records), [{ provider: "kimi", model, current }]);
    expect(capabilities.getCapabilitiesForModel("kimi", model)).toMatchObject({ vision: false, contextWindow: 262144, maxOutput: 32768 });
  });

  it("prefers a literal reseller row to a vendor leaf match, including a requested effort", async () => {
    const model = "vendor/claude-opus-4-6";
    await publish({ openrouter: { models: { [model]: {
      modalities: { input: ["text"] }, tool_call: false, limit: { context: 90000, input: 88000, output: 2000 },
    } } } }, []);
    expect(capabilities.getCapabilitiesForModel("openrouter", `${model}(high)`)).toMatchObject({
      vision: false, pdf: false, tools: false, contextWindow: 90000, maxInput: 88000, maxOutput: 2000,
    });
    expect(capabilities.getCapabilitiesForModel("openrouter", `other/${model.split("/")[1]}`)).toMatchObject({
      vision: true, pdf: true, tools: true, contextWindow: 1000000,
    });
  });

  it("updates an older unbundled secondary review without raising the NIM schema ceiling", async () => {
    const provider = "nvidia", model = "deepseek-ai/deepseek-v4-flash";
    const { getPublicModelMetadata, applyReviewedCapabilities } = await import("../../open-sse/providers/metadata/reviewed.js");
    await publish({ nvidia: { models: { [model]: {
      modalities: { input: ["text", "image"] }, limit: { context: 90000, output: 120000 },
    } } } }, []);
    const caps = capabilities.getCapabilitiesForModel(provider, model);
    expect(caps).toMatchObject({ contextWindow: 90000, vision: true, maxOutput: 16384, thinkingFormat: "openai" });
    expect(applyReviewedCapabilities(caps, provider, model)).toEqual(caps);
    expect(getPublicModelMetadata(provider, model, caps).capabilityVerification).toMatchObject({
      contextWindow: { kind: "catalog-reference" }, maxOutput: { kind: "primary-field-reference" },
    });
  });

  it("does not manufacture a bare alias from a lone namespaced upstream model", async () => {
    const built = await publish({ openrouter: { models: { "vendor/opaque-single": { modalities: { input: ["text", "image"] }, limit: { context: 500000, output: 32000 } } } } }, [
      { provider: "openrouter", model: "opaque-single", current },
    ]);
    expect(built.providers.openrouter?.["opaque-single"]).toBeUndefined();
    expect(reader.getCatalogModalities("openrouter", "opaque-single")).toBeNull();
    expect(reader.getCatalogModalities("openrouter", "vendor/opaque-single").vision).toBe(true);
  });

  it("follows an explicitly declared upstream alias without changing the local identity", async () => {
    const model = "friendly-local-model";
    await publish(source("vendor/native-model", { modalities: { input: ["text", "image"] }, limit: { context: 500000, input: 450000, output: 32000 } }), [row(model, { upstreamModelId: "vendor/native-model" })]);
    expect(capabilities.getCapabilitiesForModel(provider, model)).toMatchObject({ vision: true, contextWindow: 500000, maxInput: 450000, maxOutput: 32000 });
  });

  it("makes a global catalog uninstall authoritative for every module copy", async () => {
    const other = await import("../../open-sse/providers/capabilities.js?catalog-uninstall-contract");
    other.setCatalogSource({ getModalities: () => ({ vision: true }), getLimits: () => null });
    capabilities.setCatalogSource(null);
    expect(other.getCapabilitiesForModel(provider, "opaque-uninstalled").vision).toBe(false);
  });
});
