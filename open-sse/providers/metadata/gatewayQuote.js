import { parsePricingTimestamp } from "../../config/timeOfUsePricing.js";
import { gatewayTokenRates } from "./gatewayTokenRates.js";

// A publisher quote starts at observation time. Never apply a new price
// retroactively, even if the model ID was available on a different gateway.
export function gatewayQuote(provider, model, timestamp) {
  if (!Object.hasOwn(gatewayTokenRates, provider)) return null;
  const { source, models } = gatewayTokenRates[provider];
  if (!Object.hasOwn(models, model)) return null;
  const at = timestamp === undefined ? Date.now() : parsePricingTimestamp(timestamp);
  if (!at || at < Date.parse(source.verifiedAtUtc)) return null;
  return {
    ...models[model],
    provenance: { kind: "published-provider-tariff", product: provider, provider, model,
      ...source, sources: [source.url], currency: "USD", unit: "1M tokens", effectiveFrom: source.verifiedAtUtc },
  };
}
