import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { calculateCostBreakdown, getPricingForModel } from "../../open-sse/providers/pricing.js";
import {
  BUNDLED_MODELS_DEV_PRICING_OBSERVATIONS, createModelsDevPricingObservation,
  getModelsDevPricingEstimate, getModelsDevPricingReference, getModelsDevPricingStatus,
  setModelsDevPricingObservationSource, validateModelsDevPricingObservation,
} from "../../open-sse/providers/metadata/modelsDevPricing.js";
import current from "../../open-sse/providers/metadata/modelsDevPricingCurrent.js";
import december6 from "../../open-sse/providers/metadata/modelsDevPricing20261206.js";
import december12 from "../../open-sse/providers/metadata/modelsDevPricing20261212.js";
import december16 from "../../open-sse/providers/metadata/modelsDevPricing20261216.js";
import december13 from "../../open-sse/providers/metadata/modelsDevPricing20261213.js";
import december3 from "../../open-sse/providers/metadata/modelsDevPricing20261203.js";
import december2 from "../../open-sse/providers/metadata/modelsDevPricing20261202.js";
import november17 from "../../open-sse/providers/metadata/modelsDevPricing20261117.js";
import october29 from "../../open-sse/providers/metadata/modelsDevPricing20261029.js";
import october30 from "../../open-sse/providers/metadata/modelsDevPricing20261030.js";

const model = "nvidia/nemotron-3-super-120b-a12b";
const before = { timestamp: "2026-10-29T06:00:00Z" };
const after = { timestamp: "2026-10-29T07:00:00Z" };
const currentAt = { timestamp: Date.parse(current.source.verifiedAtUtc) + 3600000 };
const october30At = { timestamp: Date.parse(october30.source.verifiedAtUtc) + 3600000 };
const source = (suffix = "a", at = "2026-10-29T08:00:00Z") => ({
  url: "https://models.dev/api.json", verifiedAtUtc: at,
  sha256: suffix.repeat(64), snapshotDate: "2026-10-29",
});
const textModel = (id, cost = { input: 3, output: 6, cache_read: 0.5 }) => ({ id, cost, modalities: { input: ["text"], output: ["text"] } });
const catalog = (models) => ({ openrouter: { models } });
const importer = fileURLToPath(new URL("../../scripts/import-modelsdev-pricing.mjs", import.meta.url));

afterEach(() => setModelsDevPricingObservationSource(null));

describe("versioned models.dev pricing observations", () => {
  it("retains older event quotes alongside the live HTTP source", () => {
    const old = getModelsDevPricingEstimate("openrouter", model, before);
    const now = getModelsDevPricingEstimate("openrouter", model, after);
    expect(old).toMatchObject({ input: 0.3, output: 2.4, cached: null });
    expect(old.provenance.sha256).toBe("bb81b8bddd68fe7cba6504ce9a8cb217fdafb8cf1fd29b56232138b0860bb82f");
    expect(now).toMatchObject({ input: 0.3, output: 2.4, cached: 0.15, reasoning: null });
    expect(now.provenance).toMatchObject({ sha256: "d1f9cdad590fc031c5633132107d0818efec98f2ba8d27e4ba9cf952f473fc4b", repositoryCommit: "91395aca0144ed1a54cdd527dc9d7eb682e1e4cd" });
    expect(getModelsDevPricingEstimate("openrouter", model, october30At).provenance).toMatchObject({
      sha256: "d8efcc4d8abe4748b0739826df309d7af8de15f3026d71cac6db8dc459f66b9c", repositoryCommit: "971a07c53cdb688185015776b76151d514b7bde5",
    });
    expect(getModelsDevPricingReference("openrouter", model, october30At).retrieval).toMatch(/not an HTTP API (?:response )?capture/);
    expect(getModelsDevPricingReference("openrouter", model, { timestamp: december16.source.verifiedAtUtc })).toMatchObject({
      retrieval: "validated-https-response", sha256: "9df0967d6f2960cc6f97835014854aa4a6ecffd838d3f211d403c54e6b0d163c",
    });
    expect(getModelsDevPricingReference("openrouter", model)).toMatchObject({
      retrieval: "validated-https-response", sha256: "5509bd16af0353f1d5e9b9a7d366093fac92a5c0752d9b15284da53ee580329d",
    });
    expect(getModelsDevPricingReference("openrouter", model, { timestamp: december6.source.verifiedAtUtc })).toMatchObject({
      retrieval: "validated-https-response", sha256: "afc3b2fba9ee5025ad6f7e5646f786e8194ae8d102d97fe2b0c39dbb5bf576d6",
    });
    expect(getModelsDevPricingReference("openrouter", model, { timestamp: december3.source.verifiedAtUtc })).toMatchObject({
      retrieval: "validated-https-response", sha256: "a1758ad5eaca52d9b1af6d048ee296f31fdf48a40bdb60ff3c22d5ab105bba5a",
    });
    expect(getModelsDevPricingReference("openrouter", model, { timestamp: december2.source.verifiedAtUtc })?.sha256)
      .toBe("7198d3f3ef68ce9ae148c35278e60c250b32651dfa8ca6e1bac8b9221b8cb5bd");
    expect(getModelsDevPricingReference("openrouter", model, { timestamp: november17.source.verifiedAtUtc })).toMatchObject({
      sha256: "152e5625c5a807eb0a7f2517f277f6b7eda66ca5ba1ac773acdc7e488d54cfd0",
    });
    expect(getModelsDevPricingReference("openrouter", model, before).sha256).toBe(old.provenance.sha256);
  });

  it("covers dynamic exact-product IDs without borrowing another host's quote", () => {
    expect(Object.values(october30.references).reduce((sum, rows) => sum + Object.keys(rows).length, 0)).toBe(1410);
    expect(Object.values(october30.estimates).flat()).toHaveLength(357);
    expect(Object.values(november17.references).reduce((sum, rows) => sum + Object.keys(rows).length, 0)).toBe(2296);
    expect(Object.values(november17.estimates).flat()).toHaveLength(508);
    expect(Object.values(december2.references).reduce((sum, rows) => sum + Object.keys(rows).length, 0)).toBe(2184);
    expect(Object.values(december2.estimates).flat()).toHaveLength(456);
    expect(Object.values(december3.references).reduce((sum, rows) => sum + Object.keys(rows).length, 0)).toBe(2212);
    expect(Object.values(december3.estimates).flat()).toHaveLength(453);
    expect(Object.values(december6.references).reduce((sum, rows) => sum + Object.keys(rows).length, 0)).toBe(2231);
    expect(Object.values(december6.estimates).flat()).toHaveLength(442);
    expect(Object.values(december13.references).reduce((sum, rows) => sum + Object.keys(rows).length, 0)).toBe(2253);
    expect(Object.values(december13.estimates).flat()).toHaveLength(442);
    expect(Object.values(december16.references).reduce((sum, rows) => sum + Object.keys(rows).length, 0)).toBe(2279);
    expect(Object.values(december16.estimates).flat()).toHaveLength(441);
    expect(Object.values(current.references).reduce((sum, rows) => sum + Object.keys(rows).length, 0)).toBe(2328);
    expect(Object.values(current.estimates).flat()).toHaveLength(434);
    expect(getPricingForModel("mistral", "devstral-2512", after)).toMatchObject({ input: 0.4, output: 2 });
    expect(getPricingForModel("unknown-host", "devstral-2512", after)).toBeNull();
    expect(getPricingForModel("openrouter", model, after).input).toBe(0.3);
    expect(getPricingForModel("vercel", model, after).input).toBe(0.15);
    expect(getPricingForModel("openrouter", model.toUpperCase(), after)).toBeNull();
  });

  it("keeps capability-only rows neutral for prior and current multimodal observations", () => {
    for (const seed of [december16, current]) {
      const options = { timestamp: seed.source.verifiedAtUtc };
      for (const [provider, id] of [["cf", "@cf/google/gemma-4-26b-a4b-it"],
        ["cloudflare-ai", "@cf/deepseek-ai/deepseek-v4.1-flash-1214"], ["alims-intl", "qwen4-35b-a3b"]]) {
        expect(getModelsDevPricingStatus(provider, id, options).status).toBe("reference-only");
        expect(getPricingForModel(provider, id, options)).toBeNull();
      }
      expect(getPricingForModel("cf", "@cf/deepseek-ai/deepseek-v4.1-flash-1017", options))
        .toMatchObject({ input: 0.300003, output: 1.200001 });
    }
  });

  it("preserves only a dated, literal, eligible estimate across a capability-only review", () => {
    const id = "qwen4-35b-a3b";
    const observed = "2030-02-01T12:00:00Z";
    const controls = { [id]: textModel(id), [id.toUpperCase()]: textModel(id.toUpperCase()), "glm-5": textModel("glm-5") };
    const next = createModelsDevPricingObservation({ alibaba: { models: controls }, "alibaba-token-plan": { models: controls } },
      source("f", observed));
    setModelsDevPricingObservationSource(() => [next]);
    const options = { timestamp: observed };
    expect(getPricingForModel("alims-intl", id, options)).toMatchObject({
      input: 3, output: 6, cached: 0.5, provenance: { kind: "models-dev-catalog-estimate", product: "alibaba", model: id },
    });
    expect(getPricingForModel("alims-intl", id, { timestamp: Date.parse(observed) - 1 })).toBeNull();
    expect(getPricingForModel("alims-intl", id, { timestamp: Date.parse(observed) + 86400000 })).toBeNull();
    expect(getPricingForModel("alims-intl", id.toUpperCase(), options)).toBeNull();
    expect(getPricingForModel("alims-intl", "glm-5", options)).toMatchObject({ input: null, output: null });
    expect(getPricingForModel("alitp-intl", id, options)).toMatchObject({ input: null, output: null });
  });

  it("uses the latest exact gateway quote and leaves other products separate", () => {
    expect(getPricingForModel("kilo-gateway", "aion-labs/aion-2.0", currentAt)).toMatchObject({
      input: 0.8, output: 1.6, cached: 0.2, provenance: { product: "kilo-gateway", kind: "published-provider-tariff", url: "https://api.kilo.ai/api/gateway/models" },
    });
    expect(getPricingForModel("kilocode", "aion-labs/aion-2.0", currentAt)).toBeNull();
    expect(getModelsDevPricingStatus("opencode-go", "gpt-6-luna", currentAt).status).toBe("reference-only");
    expect(getModelsDevPricingEstimate("opencode-go", "gpt-6-luna", currentAt)).toBeNull();
    expect(getModelsDevPricingStatus("volcengine-ark", "glm-5.4", currentAt)).toMatchObject({
      status: "reference-only", reference: { product: "volcengine-coding-plan", cost: { input: 0, output: 0 } },
    });
    expect(getModelsDevPricingStatus("kimchi", "minimax-m3", currentAt)).toMatchObject({
      status: "reference-only", reference: { product: "kimchi" },
    });
    expect(getModelsDevPricingStatus("byteplus", "seed-2-0-pro-260328", currentAt).reference).toBeNull();
    expect(getModelsDevPricingReference("codex", "gpt-6.2-sol", currentAt)).toBeNull();
    expect(getPricingForModel("openai", "gpt-6.2-sol", currentAt)).toMatchObject({ input: 2, output: 10 });
  });

  it("selects refreshed rates without rewriting older quotes or filling in an absent cache rate", () => {
    const id = "qwen/qwen3-235b-a22b-2507";
    const earlier = { timestamp: december6.source.verifiedAtUtc };
    const currentTime = { timestamp: current.source.verifiedAtUtc };
    expect(getPricingForModel("openrouter", id, earlier)).toMatchObject({
      input: 0.14, output: 0.8, cached: 0.05, provenance: { sha256: december6.source.sha256 },
    });
    const previous = { timestamp: december16.source.verifiedAtUtc };
    expect(getPricingForModel("openrouter", id, previous)).toMatchObject({
      input: 0.09, output: 0.55, cached: null, provenance: { sha256: december16.source.sha256 },
    });
    expect(getPricingForModel("openrouter", id, currentTime)).toMatchObject({
      input: 0.14, output: 0.8, cached: 0.05, provenance: { sha256: current.source.sha256 },
    });
    expect(getModelsDevPricingReference("kilo-gateway", id, currentTime)).toMatchObject({
      product: "kilo", cost: { input: 0.14, output: 0.8, cache_read: 0.05 },
    });
    expect(getModelsDevPricingReference("kilo-gateway", id, previous)).toMatchObject({
      product: "kilo", cost: { input: 0.072, output: 0.44 },
    });
  });

  it("keeps the GPT-6.3 Astra direct API catalog separate from the Codex plan", () => {
    const id = "gpt-6.3-astra";
    expect(getModelsDevPricingStatus("openai", id, currentAt)).toMatchObject({
      status: "reference-only", reference: { product: "openai", cost: { input: 8, output: 40, cache_read: 0.4 } },
    });
    expect(getModelsDevPricingReference("codex", id, currentAt)).toBeNull();
    expect(getModelsDevPricingEstimate("codex", id, currentAt)).toBeNull();
  });

  it("uses a current explicit cached rate but does not invent reasoning or speed tariffs", () => {
    const quote = getPricingForModel("openrouter", model, october30At);
    expect(calculateCostBreakdown({ prompt_tokens: 1000000, cached_tokens: 100000, completion_tokens: 1000000 }, quote).totalCost).toBeCloseTo(2.685);
    expect(calculateCostBreakdown({ prompt_tokens: 100, completion_tokens: 100, reasoning_tokens: 10 }, quote).totalCost).toBeNull();
    expect(calculateCostBreakdown({ prompt_tokens: 100, completion_tokens: 100, actualServiceTier: "fast" }, quote).totalCost).toBeNull();
  });

  it("uses v2's explicit reasoning price without inferring a write lifetime or rewriting v1 history", () => {
    const row = textModel("m", { input: 2, output: 6, cache_read: 0.5, reasoning: 9, cache_write: 3 });
    const next = createModelsDevPricingObservation(catalog({ m: row }), source("d", "2030-01-02T08:00:00Z"));
    const prior = validateModelsDevPricingObservation({ ...structuredClone(next), format: october30.format,
      source: source("e", "2030-01-01T08:00:00Z"), estimates: {} });
    setModelsDevPricingObservationSource(() => [prior, next]);
    expect(getModelsDevPricingStatus("openrouter", "m", { timestamp: "2030-01-01T09:00:00Z" }).status).toBe("reference-only");
    const quote = getModelsDevPricingEstimate("openrouter", "m", { timestamp: "2030-01-02T09:00:00Z" });
    expect(quote).toMatchObject({ input: 2, output: 6, cached: 0.5, reasoning: 9, cache_creation: null,
      cache_write_30m: null, cache_write_12h: null });
    expect(calculateCostBreakdown({ prompt_tokens: 1000, completion_tokens: 1000, reasoning_tokens: 500 }, quote).totalCost).toBe(0.0095);
    expect(calculateCostBreakdown({ prompt_tokens: 1000, cache_write_30m_tokens: 500 }, quote).totalCost).toBeNull();
  });

  it("requires a recorded timestamp and expires exactly24h after a real observation", () => {
    const start = Date.parse(current.source.verifiedAtUtc);
    expect(getModelsDevPricingEstimate("openrouter", model)).toBeNull();
    expect(getModelsDevPricingStatus("openrouter", model).status).toBe("timestamp-required");
    expect(getModelsDevPricingEstimate("openrouter", model, { timestamp: start + 86400000 - 1 })).not.toBeNull();
    expect(getModelsDevPricingEstimate("openrouter", model, { timestamp: start + 86400000 })).toBeNull();
    expect(getModelsDevPricingStatus("openrouter", model, { timestamp: start + 86400000 })).toMatchObject({ status: "expired", eligible: true });
    expect(getModelsDevPricingStatus("openrouter", model, { timestamp: "2026-10-29T07:00:00" }).status).toBe("timestamp-required");
  });

  it("treats every new observation as a whole replacement and preserves in-flight older instants", () => {
    const empty = createModelsDevPricingObservation(catalog({}), source());
    setModelsDevPricingObservationSource(() => [empty]);
    expect(getModelsDevPricingEstimate("openrouter", model, after)).not.toBeNull();
    expect(getModelsDevPricingEstimate("openrouter", model, { timestamp: "2026-10-29T08:00:00Z" })).toBeNull();
    expect(getModelsDevPricingStatus("openrouter", model, { timestamp: "2026-10-29T08:00:00Z" }).status).toBe("unmapped");
  });

  it("selects rates by instant across refreshed, changed and removed observations", () => {
    const changed = createModelsDevPricingObservation(catalog({ [model]: textModel(model) }), source());
    const removed = createModelsDevPricingObservation(catalog({}), source("b", "2026-10-29T09:00:00Z"));
    setModelsDevPricingObservationSource(() => [removed, changed]);
    expect(getModelsDevPricingEstimate("openrouter", model, after).input).toBe(0.3);
    expect(getModelsDevPricingEstimate("openrouter", model, { timestamp: "2026-10-29T08:30:00Z" }).input).toBe(3);
    expect(getModelsDevPricingEstimate("openrouter", model, { timestamp: "2026-10-29T09:00:00Z" })).toBeNull();
  });

  it("uses an eligible newer exact quote before a legacy catalog-derived provider default", () => {
    const id = "deepseek-ai/DeepSeek-V3.2";
    const from = "2026-12-12T07:00:00Z";
    const observation = createModelsDevPricingObservation({
      siliconflow: { models: { [id]: textModel(id, { input: 0.2, output: 0.32 }) } },
    }, source("a", from));
    setModelsDevPricingObservationSource(() => [observation]);
    expect(getPricingForModel("siliconflow", id, { timestamp: "2026-12-12T06:30:00Z" })).toMatchObject({
      input: 0.27, output: 0.42, provenance: { sha256: december12.source.sha256 },
    });
    expect(getPricingForModel("siliconflow", id, { timestamp: from })).toMatchObject({
      input: 0.2, output: 0.32, cached: null, reasoning: null,
      provenance: { product: "siliconflow", model: id, verifiedAtUtc: from },
    });
    expect(getPricingForModel("siliconflow", id, { timestamp: "2026-12-13T07:00:00Z" })).toMatchObject({
      input: 0.27, output: 0.42,
    });
  });

  it("keeps first-party quotes above an otherwise eligible refreshed catalog amount", () => {
    const id = "moonshotai/Kimi-K2.5";
    const at = { timestamp: "2026-12-12T07:00:00Z" };
    const observation = createModelsDevPricingObservation({
      siliconflow: { models: { [id]: textModel(id, { input: 0.2, output: 0.32 }) } },
    }, source("a", at.timestamp));
    setModelsDevPricingObservationSource(() => [observation]);
    expect(getModelsDevPricingEstimate("siliconflow", id, at)).toMatchObject({ input: 0.2, output: 0.32 });
    expect(getPricingForModel("siliconflow", id, at)).toMatchObject({ input: 0.5, output: 2.5, cached: 0.15 });
  });

  it("fails closed when a persisted reader is unavailable or capture times conflict", () => {
    setModelsDevPricingObservationSource(() => { throw new Error("Corrupt observation"); });
    expect(getModelsDevPricingStatus("openrouter", model, after).status).toBe("source-unavailable");
    expect(getModelsDevPricingEstimate("openrouter", model, after)).toBeNull();
    const a = createModelsDevPricingObservation(catalog({ [model]: textModel(model) }), source("a"));
    const b = createModelsDevPricingObservation(catalog({ [model]: textModel(model) }), source("b"));
    setModelsDevPricingObservationSource(() => [a, b]);
    expect(getModelsDevPricingEstimate("openrouter", model, { timestamp: "2026-10-29T08:01:00Z" })).toBeNull();
    expect(getModelsDevPricingEstimate("openrouter", model, before)).not.toBeNull();
  });

  it("keeps media, tiers, zero and subscription references from becoming USD token estimates", () => {
    for (const row of [
      { ...textModel("m"), modalities: { input: ["text", "audio"], output: ["text"] } },
      textModel("m", { input: 0, output: 0 }),
      textModel("m", { input: 1, output: 2, tiers: [{ input: 3, tier: { type: "context", size: 200000 } }] }),
      textModel("m", { input: 1, output: 2, cache_read: -1 }),
    ]) {
      const observation = createModelsDevPricingObservation(catalog({ m: row }), source());
      expect(observation.references.openrouter.m).toBeDefined();
      expect(observation.estimates.openrouter).toBeUndefined();
    }
    const plan = createModelsDevPricingObservation({ "zai-coding-plan": { models: { m: textModel("m") } } }, source());
    expect(plan.references.glm.m).toBeDefined();
    expect(plan.estimates.glm).toBeUndefined();
    expect(getPricingForModel("glm", "glm-5.3", after)).toMatchObject({ input: null, output: null });
    expect(getPricingForModel("groq", "llama-3.3-70b-versatile", after)).toMatchObject({ input: null, output: null });
  });

  it("validates persisted eligibility rather than trusting a supplied estimate whitelist", () => {
    const observation = structuredClone(createModelsDevPricingObservation(catalog({ m: textModel("m") }), source()));
    expect(validateModelsDevPricingObservation(observation)).toBe(observation);
    const forged = structuredClone(observation);
    forged.references.openrouter.m.cost.input = 0;
    expect(() => validateModelsDevPricingObservation(forged)).toThrow(/eligibility/);
    const plan = structuredClone(createModelsDevPricingObservation({ "zai-coding-plan": { models: { m: textModel("m") } } }, source()));
    plan.estimates.glm = ["m"];
    expect(() => validateModelsDevPricingObservation(plan)).toThrow(/eligibility/);
    expect(Object.isFrozen(observation.references.openrouter.m.cost)).toBe(true);
    const wrongProduct = structuredClone(observation);
    wrongProduct.products.openrouter = "openai";
    expect(() => validateModelsDevPricingObservation(wrongProduct)).toThrow(/product/);
    expect(() => createModelsDevPricingObservation(catalog({ m: textModel("m") }), source(), { openrouter: "openai" })).toThrow(/approved route/);
  });

  it("keeps current generated source and importer check mode offline and deterministic", () => {
    expect(BUNDLED_MODELS_DEV_PRICING_OBSERVATIONS[1]).toBe(october29);
    expect(BUNDLED_MODELS_DEV_PRICING_OBSERVATIONS[2]).toBe(october30);
    expect(BUNDLED_MODELS_DEV_PRICING_OBSERVATIONS.at(-1)).toBe(current);
    const directory = mkdtempSync(join(tmpdir(), "pricing-source-check-"));
    try {
      const snapshot = join(directory, "snapshot.json"), evidence = join(directory, "evidence.json");
      writeFileSync(snapshot, "{}\n");
      writeFileSync(evidence, JSON.stringify({ ...source(), sourceUrl: "https://models.dev/api.json", retrieval: "synthetic test fixture" }));
      const target = fileURLToPath(new URL("../../open-sse/providers/metadata/modelsDevPricingCurrent.js", import.meta.url));
      const unchanged = readFileSync(target, "utf8");
      const rejected = spawnSync(process.execPath, [importer, snapshot, evidence], { encoding: "utf8" });
      expect(rejected.status).not.toBe(0);
      expect(rejected.stderr).toContain("SHA-256 differs");
      expect(readFileSync(target, "utf8")).toBe(unchanged);
    } finally { rmSync(directory, { recursive: true, force: true }); }
    const result = spawnSync(process.execPath, [importer], { encoding: "utf8" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Usage:");
    expect(result.stdout).toBe("");
  });
});
