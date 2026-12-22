// Public API comparison for Claude Code. Each review covers one exact
// Anthropic model. Subscription usage credits have a different unit.
import core from "../providers/metadata/coreModels.js";
import { canonicalizeProviderId } from "../providers/identity.js";
import { parseSuffix } from "../translator/concerns/thinkingUnified.js";
import { parsePricingTimestamp } from "./timeOfUsePricing.js";

const pricingUrl = "https://platform.claude.com/docs/en/about-claude/pricing";

export function getClaudeReferencePricing(provider, model, { timestamp } = {}) {
  if (canonicalizeProviderId(provider) !== "claude" || typeof model !== "string") return null;
  const date = parsePricingTimestamp(timestamp === undefined ? Date.now() : timestamp);
  if (!date) return null;

  // Limit normalization to router decorations. A reseller namespace,
  // family shortcut ("opus") or made-up release is ambiguous.
  const raw = model.trim().toLowerCase().replace(/^(?:cc|claude)\//, "");
  const { cleanModel, override } = parseSuffix(raw);
  if (!override && cleanModel !== raw) return null;
  const routeModel = cleanModel.replace(/\[(?:1m|\d+k)\]$/, "");
  const id = routeModel.replace(/(\d)\.(\d)/, "$1-$2");
  if (!Object.hasOwn(core.claude, id) || !Object.hasOwn(core.anthropic, id)) return null;
  const { billing, sources, pricing: current, provenance } = core.anthropic[id];
  const prior = provenance.tariffHistory?.find(period => date >= Date.parse(period.from) && date < Date.parse(period.until));
  const effectiveFrom = prior?.from || billing.effectiveFrom;
  const effectiveUntil = prior?.until || billing.effectiveUntil;
  const pricing = prior?.pricing || current;
  if (!effectiveFrom || billing.kind !== "api" || billing.currency !== "USD") return null;
  if (date < Date.parse(effectiveFrom) || (effectiveUntil && date >= Date.parse(effectiveUntil))) return null;

  return {
    reasoning: pricing.output,
    ...structuredClone(pricing),
    provenance: {
      kind: "claude-api-equivalent", provider: "claude", product: "anthropic", model: id, routeModel,
      currency: billing.currency, unit: billing.unit, effectiveFrom, ...(effectiveUntil && { effectiveUntil }),
      url: pricingUrl, verifiedAtUtc: provenance.primaryPricing.capturedAtUtc,
      sources: [pricingUrl, ...sources.filter(source => source.includes("/models/") || source.includes("/fast-mode") || source.includes("/release-notes/"))],
    },
  };
}
