// Reference quotes only. An API equivalent, a credit estimate and a negotiated
// Enterprise USD bill are different units/products. None is a captured invoice.
import { canonicalizeProviderId, getDeclaredUpstreamModelId } from "../providers/identity.js";
import { getModelImpliedServiceTier } from "../providers/serviceTiers.js";
import { calculateCostFromTokens } from "../providers/pricing.js";
import { parseSuffix } from "../translator/concerns/thinkingUnified.js";
import { canonicalizeUsage } from "../utils/usageTracking.js";
import {
  getOpenAIPublishedTokenPricing, OPENAI_GPT_62_TOKEN_PRICING_SOURCE, OPENAI_GPT_63_TOKEN_PRICING_SOURCE,
  OPENAI_GPT_62_ULTRAFAST_LIST_RATE_FROM, OPENAI_TERRA_TOKEN_PRICING_SOURCE, OPENAI_TOKEN_PRICING_SOURCE,
} from "./processingSpeedPricing.js";
import { parsePricingTimestamp } from "./timeOfUsePricing.js";
import { stripModelContextMarker } from "../utils/modelMarkers.js";
import { CODEX_IMAGE_DEFAULT_MODEL } from "./codexImage.js";
import { isMediaPricingUnavailable } from "./pricingConfig.js";
import {
  CODEX_CREDIT_SOURCE, CODEX_ENTERPRISE_SOURCE, CODEX_RATE_CARD_VERIFIED_AT as VERIFIED_AT, CODEX_TOKEN_RATES as rates,
} from "./codexRateCard.js";

const API = "https://developers.openai.com/api/docs/pricing.md";
const CREDIT_CARD = "https://help.openai.com/en/articles/11481834-chatgpt-rate-card-for-enterprise-and-edu-credit-based-pricing";

const firstApiSource = {
  "gpt-6.3-astra": OPENAI_GPT_63_TOKEN_PRICING_SOURCE,
  "gpt-6.2-astra": OPENAI_GPT_62_TOKEN_PRICING_SOURCE,
  "gpt-6.2-sol": OPENAI_GPT_62_TOKEN_PRICING_SOURCE,
  "gpt-6.1-terra": OPENAI_TERRA_TOKEN_PRICING_SOURCE,
};
// A corresponding public API card exists for these historical IDs. Do not
// extend this list to Spark, Reserve, image aliases or codex-auto-review.
const legacy = new Set(["gpt-5.5", "gpt-5.4", "gpt-5.4-mini"]);
const ultrafast = new Set(["gpt-6-astra", "gpt-6.1-sol", "gpt-6.2-sol", "gpt-6.2-astra"]);

function resolve(provider, model, timestamp) {
  if (canonicalizeProviderId(provider) !== "codex" || typeof model !== "string" || !model) return null;
  const at = parsePricingTimestamp(timestamp === undefined ? Date.now() : timestamp);
  if (!at) return null;
  const raw = model.replace(/^(?:cx|codex)\//, "");
  // Historical clients can place the context marker on either side of the
  // effort suffix. Accept just one marker and a recognized effort.
  const outer = stripModelContextMarker(raw);
  const { cleanModel, override } = parseSuffix(outer.model);
  if (!override && cleanModel !== outer.model) return null;
  const id = outer.contextMarker ? cleanModel : cleanModel.replace(/\[(?:1m|\d+k)\]$/i, "");
  const base = getDeclaredUpstreamModelId("codex", id);
  if (!Object.hasOwn(rates, base) && !legacy.has(base)) return null;
  const source = firstApiSource[base] || OPENAI_TOKEN_PRICING_SOURCE;
  if (at.getTime() < Date.parse(source.capturedAtUtc)) return null;
  const implied = getModelImpliedServiceTier("codex", id);
  return { at, routeModel: id, model: base, implied, source };
}

function evidence(row, kind, currency, sources, effectiveFrom) {
  return {
    kind, currency, unit: "1M tokens", provider: "codex", product: kind === "codex-api-equivalent" ? "openai" : "codex",
    model: row.model, routeModel: row.routeModel, verifiedAtUtc: VERIFIED_AT, effectiveFrom, url: sources[0], sources,
    ...(row.implied ? { impliedServiceTier: row.implied } : {}),
  };
}

export function getCodexReferencePricing(provider, model, { timestamp } = {}) {
  const row = resolve(provider, model, timestamp);
  if (!row) return null;
  const price = getOpenAIPublishedTokenPricing(row.model, { timestamp: row.at });
  if (price?.input == null || price.output == null) return null;
  // Batch and Flex are API products, not processing modes offered by Codex.
  const service_tiers = {};
  for (const name of ["fast", "ultrafast"]) {
    if (price.service_tiers?.[name]) service_tiers[name] = price.service_tiers[name];
  }
  const provenance = evidence(row, "codex-api-equivalent", "USD", price.provenance?.sources ?? [API],
    price.provenance?.effectiveFrom || row.source.capturedAtUtc);
  if (price.provenance?.effectiveUntil) provenance.effectiveUntil = price.provenance.effectiveUntil;
  return structuredClone({ ...price, service_tiers, provenance });
}

function scaled([input, cached, output], factor = 1) {
  // Codex has no additional cache-write fee. Writes are normal input and
  // reasoning is part of output. Never apply the API long-context surcharge.
  return {
    input: input * factor, cached: cached * factor, output: output * factor, reasoning: output * factor,
    cache_write_30m: input * factor, cache_write_12h: input * factor,
  };
}

function subscription(provider, model, { timestamp, plan }, enterprise) {
  const row = resolve(provider, model, timestamp);
  if (!row || !Object.hasOwn(rates, row.model) || plan === "enterprise_legacy") return null;
  // A prior API price is not evidence for earlier purchased-credit or
  // Enterprise rates. Historical API equivalents have their own dated card.
  if (row.at.getTime() < Date.parse(VERIFIED_AT)) return null;
  const values = rates[row.model][enterprise ? "usd" : "credits"];
  const service_tiers = {};
  const businessPromo = plan === "business" && row.at.getTime() < Date.parse("2027-01-01T00:00:00Z");
  // The Enterprise USD card explicitly names GPT-5.6. The credit rate card
  // only lists the six-series models for Fast.
  if (row.model.startsWith("gpt-6") || (enterprise && row.model.startsWith("gpt-5.6-"))) {
    service_tiers.fast = scaled(values, !enterprise && businessPromo ? 1 : 2);
  }
  if (ultrafast.has(row.model)) {
    const promo = row.model.startsWith("gpt-6.2-") && row.at.getTime() < Date.parse(OPENAI_GPT_62_ULTRAFAST_LIST_RATE_FROM);
    service_tiers.ultrafast = scaled(values, promo ? 3 : 6);
  }
  const provenance = enterprise
    ? evidence(row, "codex-enterprise-usd-reference", "USD", [CODEX_ENTERPRISE_SOURCE], VERIFIED_AT)
    : evidence(row, "codex-purchased-credits", "credits", [CODEX_CREDIT_SOURCE, CREDIT_CARD], VERIFIED_AT);
  if (rates[row.model].scope) provenance.scope = rates[row.model].scope;
  return { ...scaled(values), service_tiers, provenance };
}

// https://learn.chatgpt.com/docs/pricing.md#token-rates — purchased credits
// only. Image and text have distinct meters, including for cached inputs.
const imageCardObservedAt = "2026-12-28T15:30:09Z";
export function getCodexCreditPricing(provider, model, options = {}) {
  if (canonicalizeProviderId(provider) === "codex" && typeof model === "string") {
    const routeModel = model.replace(/^(?:cx|codex)\//, "");
    if (getDeclaredUpstreamModelId("codex", routeModel) === CODEX_IMAGE_DEFAULT_MODEL) {
      const at = parsePricingTimestamp(options.timestamp === undefined ? Date.now() : options.timestamp);
      if (options.plan === "enterprise_legacy" || !at || at < Date.parse(imageCardObservedAt)) return null;
      return { provenance: {
        kind: "codex-purchased-credits", currency: "credits", unit: "1M tokens by modality",
        provider: "codex", product: "codex", model: CODEX_IMAGE_DEFAULT_MODEL, routeModel,
        url: CODEX_CREDIT_SOURCE, sources: [CODEX_CREDIT_SOURCE],
        verifiedAtUtc: imageCardObservedAt, effectiveFrom: imageCardObservedAt,
        meters: {
          input: { text_tokens: 125, image_tokens: 200 },
          cached: { text_tokens: 31.25, image_tokens: 50 },
          output: { text_tokens: 250, image_tokens: 750 },
        },
      } };
    }
  }
  return subscription(provider, model, options, false);
}

export function getCodexEnterprisePricing(provider, model, options = {}) {
  return subscription(provider, model, options, true);
}

/** Estimate purchased credits, never included allowance or an account balance. */
export function calculateCodexCreditEstimate(provider, model, tokens, options = {}) {
  if (!tokens || isMediaPricingUnavailable(tokens) || tokens.usage_invalid || tokens.cache_write_invalid || tokens.token_counts_partial || tokens.token_counts_missing) return null;
  if (![tokens.prompt_tokens ?? tokens.input_tokens, tokens.completion_tokens ?? tokens.output_tokens]
    .every(value => Number.isSafeInteger(value) && value >= 0)) return null;
  const price = getCodexCreditPricing(provider, model, options);
  if (!price) return null;
  const usage = canonicalizeUsage(tokens);
  if (!usage || usage.usage_invalid || usage.token_counts_partial
    || (tokens.total_tokens != null && tokens.total_tokens !== usage.total_tokens)) return null;
  usage.actualServiceTier = tokens.actualServiceTier ?? tokens.service_tier;
  usage.requestedServiceTier = tokens.requestedServiceTier;
  usage.serviceTierCostStatus = tokens.serviceTierCostStatus;
  return calculateCostFromTokens(usage, price);
}
