// Native pricing keys, independent from reasoning effort and model aliases.
export const PRICING_SERVICE_TIERS = ["fast", "ultrafast", "flex", "scale", "batch", "priority"];
export const PRICING_RATE_FIELDS = ["input", "output", "cached", "reasoning", "cache_creation", "cache_creation_1h", "cache_write_30m", "cache_write_12h"];
export const LITERAL_ONLY_PRICING_PROVIDERS = ["tokenharbor"];

// When only one spelling is published, Fast and Priority refer to the same
// delivered tier. Explicit independent rows take precedence in either case.
export function pricingTierAlias(tier) {
  return tier === "priority" ? "fast" : tier === "fast" ? "priority" : null;
}

// A text-token rate cannot price audio or video generation. Keep measured
// counters and native charges even when every reported token count is zero.
export function isMediaPricingUnavailable(tokens) {
  return tokens?.audio_pricing_unavailable === true || tokens?.video_pricing_unavailable === true;
}

// Primary public quotes can identify a custom-compatible node without relying
// on its mutable display name, operator prefix, or installation-specific UUID.
export const CUSTOM_PRICING_ORIGINS = {
  "https://tokenharbor.ai": "tokenharbor",
};

export function getCustomPricingProvider(baseUrl) {
  if (!baseUrl) return null;
  try {
    const url = new URL(baseUrl);
    if (url.username || url.password || url.search || url.hash) return null;
    return Object.hasOwn(CUSTOM_PRICING_ORIGINS, url.origin) ? CUSTOM_PRICING_ORIGINS[url.origin] : null;
  } catch {
    return null;
  }
}
