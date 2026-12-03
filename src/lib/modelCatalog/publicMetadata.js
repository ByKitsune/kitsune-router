import { getModelsDevProviderId } from "open-sse/providers/catalogProviders.js";
import { canonicalizeProviderId } from "open-sse/providers/identity.js";
import { getModelsDevPricingReference } from "open-sse/providers/metadata/modelsDevPricing.js";
import { MODELS_DEV_PUBLIC_TOKEN_PRODUCTS } from "open-sse/providers/metadata/modelsDevPricingObservation.js";
import { getPublicModelMetadata as projectMetadata } from "open-sse/providers/metadata/reviewed.js";

// Historical pricing observations belong on the server. Shared model capability
// code is also imported by browser features that do not need the price history.
export function getPublicModelMetadata(provider, model, capabilities, declaredCapabilities) {
  const price = getModelsDevPricingReference(provider, model, { timestamp: Date.now() });
  let catalog;
  if (price && price.product === getModelsDevProviderId(provider)) {
    catalog = {
      source: price.url, asOf: price.verifiedAtUtc.slice(0, 10), product: price.product, model: price.model,
      kind: "exact-product-catalog-reference", cost: price.cost,
    };
    if (MODELS_DEV_PUBLIC_TOKEN_PRODUCTS[canonicalizeProviderId(provider)] === price.product) {
      catalog.currency = "USD";
      catalog.unit = "1M tokens";
    }
  }
  return projectMetadata(provider, model, capabilities, declaredCapabilities, catalog);
}
