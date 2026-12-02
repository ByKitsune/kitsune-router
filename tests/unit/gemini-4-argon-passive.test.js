import { describe, expect, it } from "vitest";
import { calculateCostBreakdown, calculateCostFromTokens, getPricingForModel } from "../../open-sse/providers/pricing.js";

describe("Gemini 4 Argon reference billing", () => {
  it.each([
    ["2026-11-30T12:00:00Z", 0.205, { cachedCost: 0.005, outputCost: 0.04, reasoningCost: 0.06 }],
    ["2026-12-02T12:00:00Z", 0.410, { cachedCost: 0.01, outputCost: 0.08, reasoningCost: 0.12 }],
  ])("bills cached input separately from output-inclusive reasoning on %s", (timestamp, total, breakdown) => {
    // https://ai.google.dev/gemini-api/docs/pricing
    const tokens = { prompt_tokens: 100000, cached_tokens: 50000, completion_tokens: 10000, reasoning_tokens: 6000 };
    const pricing = getPricingForModel("gemini", "gemini-4-argon", { timestamp });
    expect(calculateCostFromTokens(tokens, pricing)).toBeCloseTo(total, 12);
    expect(calculateCostBreakdown(tokens, pricing)).toMatchObject(breakdown);
  });
});
