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
  const { cleanModel, override } = parseSuffix(raw);
  if (!override && cleanModel !== raw) return null;
  const id = cleanModel.replace(/\[(?:1m|\d+k)\]$/i, "");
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
  // This is today's card. Do not project its expired GPT-5.6 Sol promotion
  // into history. Historical USD API references use their own dated sources.
  if (row.model === "gpt-5.6-sol" && row.at.getTime() < Date.parse(VERIFIED_AT)) return null;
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

export function getCodexCreditPricing(provider, model, options = {}) {
  return subscription(provider, model, options, false);
}

export function getCodexEnterprisePricing(provider, model, options = {}) {
  return subscription(provider, model, options, true);
}

/** Estimate purchased credits, never included allowance or an account balance. */
export function calculateCodexCreditEstimate(provider, model, tokens, options = {}) {
  if (!tokens || tokens.usage_invalid || tokens.cache_write_invalid || tokens.token_counts_partial || tokens.token_counts_missing) return null;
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
