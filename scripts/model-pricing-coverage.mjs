const isKnownRate = value => Number.isFinite(value) && value >= 0;
const isModelsDev = source => /^https:\/\/models\.dev(?:\/|$)/.test(source);
const isSupportedTokenService = kind => ["llm", "imageToText", "embedding"].includes(kind);

export function classifyModelPricing({ serviceKind, reviewed, price, catalogStatus, scheduled, publisher }) {
  const billingKind = reviewed?.billing?.kind || "";
  const sources = [...new Set([price?.provenance?.url, reviewed?.provenance?.catalog?.url, ...(reviewed?.sources || [])]
    .filter(source => typeof source === "string" && source.startsWith("https://")))];
  const reference = catalogStatus?.reference;
  const priceFields = serviceKind === "embedding" ? ["input"] : isSupportedTokenService(serviceKind) ? ["input", "output"] : [];
  const known = priceFields.filter(field => isKnownRate(price?.[field]));
  const hasPrimarySource = sources.some(source => !isModelsDev(source));
  const evidence = [...new Set([...sources, ...(reference?.url ? [reference.url] : []), ...(publisher?.url ? [publisher.url] : [])])];
  const result = (coverage, coverageReason) => ({ coverage, coverageReason, requiredRates: priceFields, evidence });

  if (/^(?:subscription(?:-|$)|plan$|usage-credit$|payg-or-subscription$|account-specific$)/.test(billingKind)) {
    return result("subscription-or-account", "plan-or-account-billing");
  }
  if (!isSupportedTokenService(serviceKind)) return result("non-token-or-specialized", "native-service-units");
  if (billingKind === "api-reference") return result("reference-only", "different-product-api-quote");
  if (/(?:production-quote|required|enterprise-quote|account-specific|operator-managed)/.test(billingKind)) {
    return result("unknown", "operator-or-provider-quote-required");
  }
  if (price?.provenance?.kind === "published-provider-tariff" && price.provenance.currency === "USD"
    && hasPrimarySource && known.length === priceFields.length) return result("complete-verified", "publisher-token-quote");
  if (price?.provenance?.kind === "models-dev-catalog-estimate") {
    return result("reference-only", "dated-exact-product-catalog-estimate");
  }
  if (known.length && reviewed?.billing?.currency && reviewed.billing.currency !== "USD") {
    return result("reference-only", "different-currency-quote");
  }
  if (known.length && (scheduled || hasPrimarySource)
    && !/(?:api-reference|catalog-(?:reference|estimate|metadata)|reseller-ratio-quote|global-endpoint-reference|neuron-derived)/.test(billingKind)) {
    return known.length === priceFields.length
      ? result("complete-verified", "publisher-token-quote")
      : result("partial-verified", "publisher-token-quote-missing-components");
  }
  if (known.length || reference || publisher) return result("reference-only", publisher ? "publisher-catalog-quote-requires-conditions" : "catalog-or-legacy-reference");
  return result("unknown", catalogStatus?.status === "expired" ? "catalog-observation-expired" : "no-verified-token-quote");
}
