import { getDeclaredUpstreamModelId } from "../providers/identity.js";
import { stripModelContextMarker } from "../utils/modelMarkers.js";

// Published Codex ChatGPT sign-in rates per million tokens, in
// (input, cached input, output) order. Each column has its own source.
export const CODEX_RATE_CARD_VERIFIED_AT = "2026-12-22T16:50:10Z";
export const CODEX_CREDIT_SOURCE = "https://learn.chatgpt.com/docs/pricing.md";
export const CODEX_ENTERPRISE_SOURCE = "https://help.openai.com/en/articles/20001415-chatgpt-rate-card-for-enterprise-usd-pricing";
export const CODEX_TOKEN_RATES = {
  "gpt-6.3-astra": { credits: [200, 10, 1000], usd: [8, 0.4, 40] },
  "gpt-6.2-astra": { credits: [200, 10, 1000], usd: [8, 0.4, 40] },
  "gpt-6.2-sol": { credits: [50, 2.5, 250], usd: [2, 0.1, 10] },
  "gpt-6.1-sol": { credits: [50, 2.5, 250], usd: [2, 0.1, 10] },
  "gpt-6.1-terra": { credits: [25, 1.25, 125], usd: [1, 0.05, 5] },
  "gpt-6-astra": { credits: [250, 25, 1250], usd: [10, 1, 50] },
  "gpt-6-sol": { credits: [50, 5, 250], usd: [2, 0.2, 10] },
  "gpt-6-luna": { credits: [2.5, 0.25, 12.5], usd: [0.1, 0.01, 0.5] },
  "gpt-5.6-sol": { credits: [125, 12.5, 750], usd: [5, 0.5, 30] },
  "gpt-5.6-terra": { credits: [50, 5, 300], usd: [2, 0.2, 12] },
  "gpt-5.6-luna": { credits: [5, 0.5, 30], usd: [0.2, 0.02, 1.2] },
  // Historical usage with an explicit model ID. These are absent from
  // current discovery. Spark and gateway review aliases remain distinct.
  "gpt-5.3-codex": { credits: [43.75, 4.375, 350], usd: [1.75, 0.175, 14], scope: "code-review" },
  "gpt-5.2": { credits: [43.75, 4.375, 350], usd: [1.75, 0.175, 14], scope: "legacy-usage" },
};

// A context annotation changes neither the selected text product nor its
// published rates. Do not apply this to unknown products or image aliases.
export function getCodexContextBase(model) {
  const { model: base, contextMarker } = stripModelContextMarker(model.replace(/^(?:cx|codex)\//, ""));
  return contextMarker && Object.hasOwn(CODEX_TOKEN_RATES, getDeclaredUpstreamModelId("codex", base)) ? base : null;
}

export function getCodexStandardCreditRates(id) {
  const values = CODEX_TOKEN_RATES[id]?.credits;
  if (!values) return null;
  const [input, cached, output] = values;
  return {
    input, cached, output, currency: "credits", unit: "1M tokens", speed: "standard",
    separateCacheWriteCharge: false, source: CODEX_CREDIT_SOURCE, verifiedAtUtc: CODEX_RATE_CARD_VERIFIED_AT,
    note: "Published rates for purchased credits. Included usage, discounts and legacy Enterprise agreements vary by plan.",
  };
}
