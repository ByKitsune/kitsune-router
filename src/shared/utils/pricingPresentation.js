import { PRICING_RATE_FIELDS } from "open-sse/config/pricingConfig.js";

export function getTokenEstimateStatus(quote) {
  const hasRate = field => Number.isFinite(quote?.[field]) && quote[field] >= 0;
  if (hasRate("input") && hasRate("output")) return "priced";
  return PRICING_RATE_FIELDS.some(hasRate) ? "partial" : "unknown";
}
