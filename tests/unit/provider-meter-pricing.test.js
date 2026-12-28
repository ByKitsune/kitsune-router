import { describe, expect, it } from "vitest";
import { calculateCostBreakdown as cost, getPricingForModel as price } from "open-sse/providers/pricing.js";
import { calculateCodexCreditEstimate as credits, getCodexReferencePricing, getCodexCreditPricing } from "open-sse/config/codexPricing.js";
import { reportedImageUsage } from "open-sse/handlers/imageProviders/_base.js";
import { canonicalizeUsage, extractUsage } from "open-sse/utils/usageTracking.js";

const today = { timestamp: "2026-12-28T18:00:00Z" };
const openai = price("openai", "gpt-6.2-sol", today);
const image = { input_tokens: 1000, output_tokens: 500, total_tokens: 1500,
  input_tokens_details: { text_tokens: 300, image_tokens: 700 },
  output_tokens_details: { text_tokens: 0, image_tokens: 500 } };

describe("receipts with nested billing details", () => {
  it("prices native cache reads, both write lifetimes and thinking once at the delivered long tier", () => {
    const report = { input_tokens: 300000, output_tokens: 10000, total_tokens: 310000,
      input_tokens_details: { cached_tokens: 100000, cache_write_tokens: 50000,
        cache_write_tokens_details: { ttl_30m_tokens: 20000, ttl_12h_tokens: 30000 } },
      output_tokens_details: { reasoning_tokens: 4000 }, requestedServiceTier: "default", actualServiceTier: "priority" };
    const before = structuredClone(report);
    const result = cost(report, openai);
    expect(result).toMatchObject({ inputCost: 1.2, cachedCost: 0.04, cacheCreationCost: 0.8, outputCost: 0.18, reasoningCost: 0.12 });
    expect(result.totalCost).toBeCloseTo(2.34, 12);
    expect(cost({ ...canonicalizeUsage(report), actualServiceTier: "priority" }, openai)).toEqual(result);
    expect(report).toEqual(before);
  });

  it("uses nested Messages lifetimes without adding them to inclusive Chat input", () => {
    const rates = price("anthropic", "claude-sonnet-5-5", today);
    const details = { cached_tokens: 200, cache_creation_tokens: 50, cache_creation_5m_tokens: 30, cache_creation_1h_tokens: 20 };
    const report = { prompt_tokens: 350, completion_tokens: 5, prompt_tokens_details: details };
    expect(cost(report, rates).totalCost).toBeCloseTo(0.000425, 12);
    expect(cost({ ...report, prompt_tokens_details: { ...details, cache_creation_5m_tokens: 0 } }, rates)).toMatchObject({
      inputCost: 0.0002, cachedCost: 0.00002, cacheCreationCost: null, totalCost: null,
    });
    expect(cost({ ...report, prompt_tokens_details: { ...details, cache_creation_1h_tokens: null } }, rates).totalCost).toBeNull();
  });

  it("bills a distinct reasoning rate on compatible reports and honors primary zeroes", () => {
    const report = { prompt_cache_hit_tokens: 80, prompt_cache_miss_tokens: 20, completion_tokens: 12,
      completion_tokens_details: { thinking_tokens: 7 } };
    const rates = { input: 2, cached: 0.1, output: 8, reasoning: 20 };
    expect(cost(report, rates).totalCost).toBeCloseTo(0.000228, 12);
    expect(cost({ ...report, prompt_tokens: 100, cached_tokens: 0, reasoning_tokens: 0 }, rates))
      .toMatchObject({ inputCost: 0.0002, cachedCost: 0, outputCost: 0.000096, reasoningCost: 0 });
    expect(cost(report, { ...rates, reasoning: null })).toMatchObject({ outputCost: 0.00004, reasoningCost: null, totalCost: null });
  });

  it.each([
    null, { token_counts_missing: true }, { total_tokens: 37 }, { cost: 0.013 }, { prompt_tokens: 10, total_tokens: 25 },
    { prompt_tokens: 10, completion_tokens: 5, total_tokens: 20 },
    { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: null } },
    { input_tokens: 10, output_tokens: 5, output_tokens_details: { reasoning_tokens: 6 } },
    { prompt_tokens: 10, prompt_tokens_details: { cache_write_tokens: 5, cache_write_tokens_details: { ttl_30m_tokens: 3 } } },
  ])("keeps incomplete/contradictory usage unknown: %j", report => {
    expect(cost(report, openai).totalCost).toBeNull();
  });

  it("can price TTL-less writes only when their token rates are identical", () => {
    const report = { input_tokens: 1000, output_tokens: 100, input_tokens_details: { cached_tokens: 200, cache_write_tokens: 400 } };
    expect(cost(report, openai)).toMatchObject({ inputCost: 0.0008, cacheCreationCost: null, totalCost: null });
    expect(credits("cx", "gpt-6.2-sol[1m]", report, today)).toBeCloseTo(0.0655, 12);
    expect(cost(report, price("cline", "cline-free/deepseek-v4-pro", today)).totalCost).toBe(0);
    expect(cost(report, price("iflow", "qwen3-coder-plus", today)).totalCost).toBeNull();
    expect(cost({ ...report, cache_write_30m_tokens: 1 }, { ...openai, cache_write_30m: 0, cache_write_12h: 0 }).totalCost).toBeNull();
  });
});

describe("measured native modality prices", () => {
  it.each(["gpt-image-2", "gpt-image-2.5-flare", "gpt-image-2.6-sunburst"])("prices only the reconciled direct Images meters on %s", model => {
    const usage = reportedImageUsage({ usage: image }, "openai");
    const rates = price("openai", model, today);
    expect(rates).toMatchObject({ input: null, output: null, provenance: { currency: "USD" } });
    expect(cost(usage, rates)).toMatchObject({ inputCost: expect.closeTo(0.0071, 12), outputCost: 0.015, cachedCost: 0 });
    expect(cost(usage, rates).totalCost).toBeCloseTo(0.0221, 12);
    expect(cost({ ...usage, cached_tokens: 100 }, rates).totalCost).toBeNull();
    expect(cost({ ...usage, actualServiceTier: "priority" }, rates).totalCost).toBeNull();
    expect(cost({ ...image, output_tokens_details: undefined }, rates)).toMatchObject({ outputCost: null, totalCost: null });
    expect(cost({ ...image, output_tokens_details: { text_tokens: 1, image_tokens: 499 } }, rates).totalCost).toBeNull();
    expect(cost({ ...image, input_tokens_details: { image_tokens: 700 } }, rates).totalCost).toBeNull();
    expect(cost(usage, price("venice", model, today)).totalCost).toBeNull();
    expect(cost(usage, price("openai", model, { timestamp: "2026-09-01T00:00:00Z" })).totalCost).toBeNull();
  });

  it("values GPT Image 2 in ChatGPT purchased credits, never as the API image bill", () => {
    const usage = { ...image, input_tokens_details: { ...image.input_tokens_details, cached_tokens: 100,
      cached_tokens_details: { image_tokens: 80, text_tokens: 20 } }, output_tokens_details: { text_tokens: 50, image_tokens: 450 } };
    const expected = (280 * 125 + 620 * 200 + 20 * 31.25 + 80 * 50 + 50 * 250 + 450 * 750) / 1e6;
    expect(credits("cx", "gpt-image-2", usage, today)).toBeCloseTo(expected, 12);
    expect(credits("codex", "gpt-5.5-image", usage, today)).toBeCloseTo(expected, 12);
    expect(credits("cx", "gpt-6-sol-image", usage, today)).toBeNull();
    expect(credits("cx", "gpt-image-2", { ...usage, input_tokens_details: { ...image.input_tokens_details, cached_tokens: 100 } }, today)).toBeNull();
    expect(credits("cx", "gpt-image-2", usage, { ...today, plan: "enterprise_legacy" })).toBeNull();
    expect(getCodexReferencePricing("cx", "gpt-image-2", today)).toBeNull();
    expect(getCodexCreditPricing("cx", "gpt-image-2", { timestamp: "2026-12-26T00:00:00Z" })).toBeNull();
  });

  it("does not backdate the purchased-credit card from a public API observation", () => {
    const at = { timestamp: "2026-12-15T00:00:00Z" };
    expect(getCodexCreditPricing("cx", "gpt-6.2-sol", at)).toBeNull();
    expect(getCodexReferencePricing("cx", "gpt-6.2-sol", at)?.input).toBe(2);
  });

  it("keeps cached audio separate from regular cached input and ignores unrelated storage units", () => {
    const usage = canonicalizeUsage(extractUsage({ usageMetadata: {
      promptTokenCount: 1000, cachedContentTokenCount: 300, candidatesTokenCount: 50, thoughtsTokenCount: 50, totalTokenCount: 1100,
      promptTokensDetails: [{ modality: "TEXT", tokenCount: 400 }, { modality: "AUDIO", tokenCount: 600 }],
      cacheTokensDetails: [{ modality: "TEXT", tokenCount: 100 }, { modality: "AUDIO", tokenCount: 200 }],
    } }));
    const rates = price("gemini", "gemini-3.1-flash-lite", today);
    const result = cost(usage, rates);
    expect(result.inputCost).toBeCloseTo((300 * 0.25 + 400 * 0.5) / 1e6, 12);
    expect(result.cachedCost).toBeCloseTo((100 * 0.025 + 200 * 0.05) / 1e6, 12);
    expect(result.totalCost).toBeCloseTo(0.0004375, 12);
    expect(cost({ ...usage, prompt_tokens_details: { text_tokens: 400, audio_tokens: 600 } }, rates).totalCost).toBeNull();
    expect(cost({ ...usage, cache_creation_input_tokens: 1 }, rates).totalCost).toBeNull();
  });

  it("prices mixed Gemini output without charging thoughts twice or guessing image counts", () => {
    const usage = reportedImageUsage({ usageMetadata: {
      promptTokenCount: 100, candidatesTokenCount: 1200, thoughtsTokenCount: 40, totalTokenCount: 1340,
      promptTokensDetails: [{ modality: "TEXT", tokenCount: 100 }],
      candidatesTokensDetails: [{ modality: "TEXT", tokenCount: 80 }, { modality: "IMAGE", tokenCount: 1120 }],
    } }, "gemini");
    const rates = price("gemini", "gemini-nano-banana-3", today);
    const result = cost(usage, rates);
    expect(result.reasoningCost).toBeCloseTo(0.0003, 12);
    expect(result.totalCost).toBeCloseTo((100 * 1.5 + 120 * 7.5 + 1120 * 30) / 1e6, 12);
    expect(cost({ ...usage, completion_tokens_details: { image_tokens: 1120 } }, rates).totalCost).toBeNull();
  });

  it("values only the documented Standard split for direct Omni, never an inferred duration or an older observation", () => {
    const model = "gemini-omni-1.2-flash";
    const rates = price("gemini", model, today);
    const tokens = { prompt_tokens: 100, completion_tokens: 1014, total_tokens: 1114,
      completion_tokens_details: { video_tokens: 1000, text_tokens: 10, reasoning_tokens: 4 } };
    expect(rates).toMatchObject({ input: 1.5, output: null, provenance: {
      meters: { output: { text_tokens: 9, video_tokens: 12 } }, effectiveFrom: "2026-12-28T16:53:58Z",
    } });
    expect(cost(tokens, rates)).toMatchObject({ inputCost: 0.00015, outputCost: expect.closeTo(0.01209, 12),
      reasoningCost: 0.000036, totalCost: expect.closeTo(0.012276, 12) });
    expect(cost(tokens, price("gemini", model, { timestamp: "2026-12-28T16:53:57Z" })).totalCost).toBeNull();
    expect(cost(tokens, price("vertex", model, today)).totalCost).toBeNull();
    expect(cost({ ...tokens, completion_tokens_details: { video_tokens: 1000 } }, rates).totalCost).toBeNull();
    expect(cost({ ...tokens, cached_tokens: 1 }, rates).totalCost).toBeNull();
    expect(cost({ ...tokens, video_pricing_unavailable: true }, rates).totalCost).toBeNull();
  });

  it("estimates embedding tokens in their native units without treating dimensions as output", () => {
    const rates = price("gemini", "gemini-embedding-2", today);
    const usage = { prompt_tokens: 1000, completion_tokens: 0, prompt_tokens_details: {
      text_tokens: 200, image_tokens: 200, audio_tokens: 200, video_tokens: 400,
    } };
    expect(cost(usage, rates).totalCost).toBeCloseTo(0.00623, 12);
    expect(cost({ prompt_tokens: 1000 }, rates).totalCost).toBe(0.0002);
    expect(cost({ ...usage, completion_tokens: 1 }, rates).totalCost).toBeNull();
    expect(cost({ ...usage, audio_pricing_unavailable: true }, rates).totalCost).toBeNull();
    expect(cost({ ...usage, video_pricing_unavailable: true }, rates).totalCost).toBeNull();
  });
});

describe("Gemini Developer API cache-write calendar", () => {
  it.each([
    ["gemini-4-carbon", "default", 5], ["gemini-4-argon", "priority", 9],
    ["gemini-4-neon", "flex", 1.875], ["gemini-4-hydrogen", "priority", 3.375],
    ["gemini-4-carbon", "batch", 2],
  ])("prices measured %s writes for delivered %s only after the civil cutover", (model, actualServiceTier, rate) => {
    const usage = { prompt_tokens: 1000, cache_creation_input_tokens: 1000, cache_creation_5m_tokens: 1000, actualServiceTier };
    const before = price("gemini", model, { timestamp: "2027-01-12T07:59:59Z" });
    const after = price("gemini", model, { timestamp: "2027-01-12T08:00:00Z" });
    expect(cost(usage, before).totalCost).toBeNull();
    expect(cost(usage, after)).toMatchObject({ inputCost: 0, cacheCreationCost: rate / 1000, totalCost: rate / 1000 });
    expect(cost({ ...usage, cache_creation_5m_tokens: 0, cache_creation_1h_tokens: 1000 }, after).totalCost).toBeNull();
    expect(cost(usage, price("gemini", "gemini-3.8-flash", { timestamp: "2027-01-13T12:00:00Z" })).totalCost).toBeNull();
  });
});
