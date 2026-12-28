import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const timestamp = "2026-12-28T18:00:00Z";
let directory, driver, pricing, usage, db;

beforeEach(async () => {
  vi.resetModules();
  directory = await mkdtemp(join(tmpdir(), "kitsune-metered-pricing-"));
  vi.stubEnv("DATA_DIR", directory);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-28T19:00:00Z"));
  driver = await import("@/lib/db/driver.js");
  db = await driver.getAdapter();
  pricing = await import("@/lib/db/repos/pricingRepo.js");
  usage = await import("@/lib/db/repos/usageRepo.js");
});

afterEach(async () => {
  await driver.closeDb();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(directory, { recursive: true, force: true });
});

function record(eventId, provider, model, tokens) {
  return usage.saveRequestUsage({ eventId, timestamp, provider, model, tokens });
}

describe("operator override precedence on metered receipts", () => {
  it("uses a Codex base override with comparisons off; exact context and effort quotes win across aliases", async () => {
    const { updateSettings } = await import("@/lib/db/repos/settingsRepo.js");
    const model = "gpt-6.2-sol";
    const tokens = { prompt_tokens: 300000, cached_tokens: 100000, completion_tokens: 1000 };
    await updateSettings({ subscriptionApiEstimates: false });
    await record("unknown", "cx", `${model}[1m]`, tokens);
    await pricing.updatePricing({ codex: { [model]: { input: 9, output: 3, cached: 0, tier: { threshold: 272000, input: 5 } } } });
    await record("base", "cx", `cx/${model}[1m](high)`, tokens);
    await record("unrelated", "custom", `${model}[1m]`, tokens);
    await pricing.updatePricing({ cx: { [`${model}[1m]`]: { input: 0 } }, codex: { [`${model}[1m](high)`]: { cached: null } } });
    await updateSettings({ subscriptionApiEstimates: true });
    await record("context", "codex", `cx/${model}[1m]`, tokens);
    await record("outer", "codex", `${model}(high)[1m]`, tokens);
    await record("exact", "cx", `${model}[1m](high)`, tokens);
    const rows = db.all("SELECT cost, meta FROM usageHistory ORDER BY id");
    expect(rows[0].cost).toBeNull();
    expect(rows[1].cost).toBeCloseTo(1.003, 12);
    expect(rows[2].cost).toBeNull();
    for (const row of rows.slice(3, 5)) {
      expect(row.cost).toBeCloseTo(0.035, 12);
      expect(JSON.parse(row.meta).quote.pricing.provenance).toMatchObject({ kind: "operator-override", overriddenFields: ["input"],
        reference: { kind: "codex-api-equivalent", model } });
    }
    expect(rows[5].cost).toBeNull();
    expect(JSON.parse(rows[5].meta).quote.pricing).toMatchObject({ input: 2, cached: null });
    expect(await pricing.getPricingForModel("custom", `${model}[1m]`)).toBeNull();
  });

  it("merges a thin Fast/Priority override with the published equivalent, never with Standard", async () => {
    const model = "gpt-6.2-sol";
    const tokens = { prompt_tokens: 300000, completion_tokens: 1000, cached_tokens: 100000 };
    await pricing.updatePricing({ openai: { [model]: { input: 99, service_tiers: { priority: { cached: 0 } } } } });
    for (const actualServiceTier of ["fast", "priority"]) {
      await record(actualServiceTier, "openai", model, { ...tokens, actualServiceTier });
    }
    await pricing.updatePricing({ openai: { [model]: { service_tiers: { priority: { output: null }, fast: { cached: 1 } } } } });
    await record("separate-fast", "openai", model, { ...tokens, actualServiceTier: "fast" });
    await record("separate-priority", "openai", model, { ...tokens, actualServiceTier: "priority" });
    const rows = await usage.getUsageHistory();
    expect(rows.map(row => row.cost)).toEqual([expect.closeTo(1.63, 12), expect.closeTo(1.63, 12), expect.closeTo(1.73, 12), null]);
    expect(rows[3].cachedCost).toBeCloseTo(0.04, 12);
  });

  it("persists a native nested write and reasoning split once without substituting the reported charge", async () => {
    const tokens = { input_tokens: 1000, output_tokens: 100, total_tokens: 1100, cost: 0.75,
      input_tokens_details: { cached_tokens: 200, cache_write_tokens: 300, cache_write_tokens_details: { ttl_30m_tokens: 200, ttl_12h_tokens: 100 } },
      output_tokens_details: { reasoning_tokens: 60 } };
    await pricing.updatePricing({ openai: { "gpt-6.2-sol": { reasoning: 20 } } });
    await record("nested", "openai", "gpt-6.2-sol", tokens);
    await record("nested", "openai", "gpt-6.2-sol", tokens);
    const [row] = await usage.getUsageHistory();
    expect(row.tokens).toEqual(tokens);
    expect(row.inputCost).toBeCloseTo(0.002, 12);
    expect(row.cachedCost).toBeCloseTo(0.00002, 12);
    expect(row.outputCost).toBeCloseTo(0.0016, 12);
    expect(row.cost).toBeCloseTo(0.00362, 12);
    expect(await usage.getUsageStats("all")).toMatchObject({ totalRequests: 1, totalCost: expect.closeTo(0.00362, 12) });
  });

  it("freezes the measured Omni text, video and thought meters without repricing prior usage", async () => {
    const { geminiVideoUsage } = await import("open-sse/handlers/videoProviders/gemini.js");
    const model = "gemini-omni-1.2-flash";
    const tokens = geminiVideoUsage({ usage: {
      total_input_tokens: 7, total_cached_tokens: 0, total_output_tokens: 23, total_thought_tokens: 49, total_tokens: 79,
      output_tokens_by_modality: [{ modality: "video", tokens: 23 }],
    } });
    await record("omni", "gemini", model, tokens);
    await pricing.updatePricing({ gemini: { [model]: { input: 0 } } });
    await record("omni-next", "gemini", model, tokens);
    const rows = db.all("SELECT cost, meta FROM usageHistory ORDER BY id");
    expect(rows[0].cost).toBeCloseTo((7 * 1.5 + 23 * 12 + 49 * 9) / 1e6, 12);
    expect(JSON.parse(rows[0].meta).quote.pricing.provenance.meters.output.video_tokens).toBe(12);
    expect(rows[1].cost).toBeCloseTo((23 * 12 + 49 * 9) / 1e6, 12);
  });

  it("compares only measured Codex image usage in purchased credits without assigning a USD cost", async () => {
    const { getCurrentUsagePricing } = await import("@/lib/db/repos/currentUsagePricingRepo.js");
    const { updateSettings } = await import("@/lib/db/repos/settingsRepo.js");
    await updateSettings({ subscriptionApiEstimates: true });
    const tokens = { input_tokens: 1000, output_tokens: 500, total_tokens: 1500 };
    await record("unsplit", "codex", "gpt-image-2", tokens);
    await record("split", "codex", "gpt-image-2", { ...tokens,
      input_tokens_details: { image_tokens: 700, text_tokens: 300 }, output_tokens_details: { image_tokens: 500 } });
    expect(await getCurrentUsagePricing("all")).toMatchObject({
      totalRequests: 2, totalCost: null, purchasedCredits: { requests: 2, priced: 1, subtotal: expect.closeTo(0.5525, 12) },
      apiEquivalent: { requests: 2, priced: 0, subtotal: null },
    });
    expect(db.all("SELECT cost FROM usageHistory")).toEqual([{ cost: null }, { cost: null }]);
  });

  it("keeps unmodified native image legs under thin overrides and never fills a saved unknown", async () => {
    const model = "gpt-image-2.5-flare";
    const tokens = { prompt_tokens: 1000, completion_tokens: 500,
      prompt_tokens_details: { image_tokens: 700, text_tokens: 300 }, completion_tokens_details: { image_tokens: 500 } };
    await record("original", "openai", model, tokens);
    await pricing.updatePricing({ openai: { [model]: { input: 0 } } });
    await record("free-input", "openai", model, tokens);
    await pricing.updatePricing({ openai: { [model]: { output: null } } });
    await record("unknown-output", "openai", model, tokens);
    const rows = await usage.getUsageHistory();
    expect(rows[0].cost).toBeCloseTo(0.0221, 12);
    expect(rows[1]).toMatchObject({ inputCost: 0, outputCost: 0.015, cost: 0.015 });
    expect(rows[2]).toMatchObject({ inputCost: expect.closeTo(0.0071, 12), outputCost: null, cost: null });
    expect((await usage.getUsageStats("all")).costCoverage.totalCost).toMatchObject({ knownCost: expect.closeTo(0.0371, 12), unknownRequests: 1 });
    expect(await pricing.getSavedPricing()).toEqual({ openai: { [model]: { output: null } } });
  });
});
