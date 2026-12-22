import { describe, expect, it } from "vitest";
import {
  calculateCodexCreditEstimate as credits, getCodexCreditPricing,
  getCodexEnterprisePricing, getCodexReferencePricing as api,
} from "../../open-sse/config/codexPricing.js";
import { getModelQuotaFamily, getModelUpstreamId, getProviderModels } from "../../open-sse/config/providerModels.js";
import { CodexExecutor } from "../../open-sse/executors/codex.js";
import { getReviewedModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";
import { calculateCostFromTokens as cost, getPricingForModel } from "../../open-sse/providers/pricing.js";

const now = { timestamp: "2026-12-22T18:00:00Z" };
const tokens = { input_tokens: 1000, output_tokens: 1000 };
const standard = "gpt-6.3-astra";
const fast = "gpt-6.3-astra-fast";
const ultrafast = "gpt-6.2-sol-ultrafast";

describe("Codex reference rates", () => {
  it.each([
    [standard, 200, 10, 1000, 8, 0.4, 40],
    ["gpt-6.2-astra", 200, 10, 1000, 8, 0.4, 40],
    ["gpt-6.2-sol", 50, 2.5, 250, 2, 0.1, 10],
    ["gpt-6.1-sol", 50, 2.5, 250, 2, 0.1, 10],
    ["gpt-6.1-terra", 25, 1.25, 125, 1, 0.05, 5],
    ["gpt-6-astra", 250, 25, 1250, 10, 1, 50],
    ["gpt-6-sol", 50, 5, 250, 2, 0.2, 10],
    ["gpt-6-luna", 2.5, 0.25, 12.5, 0.1, 0.01, 0.5],
    ["gpt-5.6-sol", 125, 12.5, 750, 5, 0.5, 30],
    ["gpt-5.6-terra", 50, 5, 300, 2, 0.2, 12],
    ["gpt-5.6-luna", 5, 0.5, 30, 0.2, 0.02, 1.2],
  ])("keeps purchased credits, Enterprise USD and public API pricing separate for %s",
    (model, input, cached, output, usdInput, usdCached, usdOutput) => {
      expect(getReviewedModelMetadata("cx", model).billing.planPricing)
        .toMatchObject({ currency: "credits", input, cached, output, separateCacheWriteCharge: false });
      expect(getCodexCreditPricing("cx", model, now)).toMatchObject({
        input, cached, output, provenance: { currency: "credits", model, kind: "codex-purchased-credits" },
      });
      expect(getCodexEnterprisePricing("cx", model, now)).toMatchObject({
        input: usdInput, cached: usdCached, output: usdOutput,
        provenance: { currency: "USD", model, product: "codex", kind: "codex-enterprise-usd-reference" },
      });
      expect(api("cx", model, now)).toMatchObject({
        input: usdInput, cached: usdCached, output: usdOutput,
        provenance: { currency: "USD", model, product: "openai", kind: "codex-api-equivalent" },
      });
      // The older catalog explicitly exposes API-reference prices in discovery.
      // A plan row, however, has no built-in dollar price.
      const billing = getReviewedModelMetadata("cx", model).billing;
      const builtIn = getPricingForModel("codex", model);
      if (billing.kind === "api-reference") expect(builtIn).toMatchObject({ input: usdInput, output: usdOutput, cached: usdCached });
      else expect(builtIn).toMatchObject({ input: null, output: null, cached: null });
    });

  it.each([standard, "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra"])("routes and prices the %s review alias", upstream => {
    const model = upstream + "-review";
    expect(getProviderModels("cx").some(row => row.id === model)).toBe(true);
    expect(getModelQuotaFamily("cx", model)).toBe("review");
    expect(getModelUpstreamId("cx", model)).toBe(upstream);
    expect(getReviewedModelMetadata("cx", model).limits).toMatchObject({
      upstreamModelId: upstream, nativeReviewWireIdVerified: false, idKind: "gateway-review-alias",
    });
    const body = new CodexExecutor().transformRequest(model, { model, input: [{ role: "user", content: "fixture" }] }, true, {});
    expect(body.model).toBe(upstream);
    expect(api("codex", model, now).provenance).toMatchObject({ model: upstream, routeModel: model });
    expect(credits("cx", model, tokens, now)).toBe(credits("cx", upstream, tokens, now));
  });

  it("limits references to exact known text products and native aliases", () => {
    expect(api("cx", "cx/gpt-6.2-sol-fast[1m](xhigh)", now).provenance)
      .toMatchObject({ model: "gpt-6.2-sol", impliedServiceTier: "fast" });
    expect(api("codex", "codex/gpt-5.4-mini-fast", now).service_tiers.fast.input).toBe(1.5);
    for (const id of ["gpt-reserve", "gpt-reserve-review", "gpt-5.3-codex-spark", "codex-auto-review",
      "gpt-5.5-image", "gpt-image-2", "gpt-6.3-astra-ultrafast", "openai/gpt-6.3-astra", "gpt-6.3-astra-experimental"]) {
      expect(api("cx", id, now)).toBeNull();
      expect(credits("cx", id, tokens, now)).toBeNull();
    }
    expect(api("openai", standard, now)).toBeNull();
    expect(api("custom", standard, now)).toBeNull();
    expect(credits("cx", "gpt-5.4-mini", tokens, now)).toBeNull();
  });

  it.each([["gpt-5.3-codex", "code-review"], ["gpt-5.2", "legacy-usage"]])("keeps historical %s rows scoped", (model, scope) => {
    expect(getCodexCreditPricing("cx", model, now)).toMatchObject({
      input: 43.75, cached: 4.375, output: 350, provenance: { scope },
    });
    expect(getCodexEnterprisePricing("cx", model, now)).toMatchObject({
      input: 1.75, cached: 0.175, output: 14, provenance: { scope },
    });
    expect(credits("cx", model, { ...tokens, actualServiceTier: "fast" }, now)).toBeNull();
    expect(getProviderModels("cx").some(row => row.id === model)).toBe(false);
  });

  it("guards historical quotes and the gap between promotion expiry and next capture", () => {
    expect(api("cx", standard, { timestamp: "2026-12-11T00:00:00Z" })).toBeNull();
    expect(api("cx", standard, { timestamp: "invalid" })).toBeNull();
    expect(api("cx", "gpt-5.6-sol", { timestamp: "2026-11-19T00:00:00Z" }).input).toBe(4);
    expect(api("cx", "gpt-5.6-sol", { timestamp: "2026-11-25T00:00:00Z" })).toBeNull();
    expect(api("cx", "gpt-5.6-sol", now).input).toBe(5);
  });

  it("uses the delivered tier before any request or implicit speed alias", () => {
    expect(credits("cx", fast, tokens, now)).toBeCloseTo(2.4);
    expect(cost(tokens, api("cx", fast, now))).toBeCloseTo(0.096);
    const quote = api("cx", fast, now);
    const override = { ...quote, input: 99, provenance: { kind: "operator-override", reference: quote.provenance } };
    expect(cost(tokens, override)).toBeCloseTo(0.096);
    const fallback = { ...tokens, requestedServiceTier: "fast", actualServiceTier: "default" };
    expect(cost(fallback, override)).toBeCloseTo(0.139);
    expect(credits("cx", fast, fallback, now)).toBeCloseTo(1.2);
    expect(cost(fallback, api("cx", fast, now))).toBeCloseTo(0.048);
    expect(credits("cx", standard, { ...tokens, service_tier: "priority" }, now)).toBeCloseTo(2.4);
    expect(credits("cx", standard, { ...tokens, actualServiceTier: "fast", serviceTierCostStatus: "unpriced" }, now))
      .toBeCloseTo(2.4);
    for (const tier of [
      { requestedServiceTier: "fast" }, { serviceTierCostStatus: "unconfirmed" }, { actualServiceTier: "auto" },
      { serviceTierCostStatus: "unpriced" }, { actualServiceTier: "flex" }, { actualServiceTier: "batch" },
    ]) {
      expect(credits("cx", fast, { ...tokens, ...tier }, now)).toBeNull();
      expect(cost({ ...tokens, ...tier }, api("cx", fast, now))).toBeNull();
    }
  });

  it("applies only documented purchased-credit speed and plan adjustments", () => {
    const end = { timestamp: "2027-03-01T08:00:00Z" };
    const promo = { timestamp: "2027-03-01T07:59:59Z" };
    expect(credits("cx", ultrafast, tokens, promo)).toBeCloseTo(0.9);
    expect(credits("cx", ultrafast, tokens, end)).toBeCloseTo(1.8);
    expect(cost(tokens, api("cx", ultrafast, promo))).toBeCloseTo(0.036);
    expect(cost(tokens, api("cx", ultrafast, end))).toBeCloseTo(0.072);
    expect(credits("cx", "gpt-6.1-sol-ultrafast", tokens, promo)).toBeCloseTo(1.8);
    expect(credits("cx", fast, tokens, { ...now, plan: "business" })).toBeCloseTo(1.2);
    expect(credits("cx", fast, tokens, { ...end, plan: "business" })).toBeCloseTo(2.4);
    expect(credits("cx", fast, tokens, { ...now, plan: "enterprise_legacy" })).toBeNull();
    expect(credits("cx", "gpt-5.6-sol-fast", tokens, now)).toBeNull();
    expect(cost(tokens, getCodexEnterprisePricing("cx", "gpt-5.6-sol-fast", now))).toBeCloseTo(0.07);
  });

  it("keeps API long-context and cache-write fees out of purchased credits", () => {
    const long = { input_tokens: 272001, output_tokens: 1000 };
    expect(cost(long, api("cx", fast, now))).toBeCloseTo((272001 * 32 + 1000 * 120) / 1e6);
    expect(credits("cx", fast, long, now)).toBeCloseTo((272001 * 400 + 1000 * 2000) / 1e6);
    const usage = { ...tokens, input_tokens_details: { cached_tokens: 500 }, cache_write_30m_tokens: 250,
      cache_write_12h_tokens: 250, output_tokens_details: { reasoning_tokens: 900 } };
    expect(credits("cx", standard, usage, now)).toBeCloseTo((500 * 200 + 500 * 10 + 1000 * 1000) / 1e6);
  });

  it("rejects incomplete or conflicting usage", () => {
    for (const usage of [
      { input_tokens: 100 }, { ...tokens, token_counts_partial: true }, { ...tokens, cache_write_invalid: true },
      { ...tokens, cached_tokens: 1100 }, { ...tokens, total_tokens: 3000 }, { ...tokens, reasoning_tokens: 1200 },
      { ...tokens, output_tokens: -1 }, { ...tokens, usage_invalid: true },
    ]) expect(credits("cx", standard, usage, now)).toBeNull();
  });
});
