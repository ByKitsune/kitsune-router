import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { calculateCostBreakdown } from "open-sse/providers/pricing.js";
import { getCodexReferencePricing, getCodexCreditPricing } from "open-sse/config/codexPricing.js";
import { getClaudeReferencePricing } from "open-sse/config/claudePricing.js";
import { canonicalizeProviderId } from "open-sse/providers/identity.js";
import { measuredPricingTokens } from "../helpers/usageRepricing.js";
import { getSettings } from "./settingsRepo.js";
import { getAdapter } from "../driver.js";
import { parseJson } from "../helpers/jsonCol.js";
import { usagePeriodStart } from "../helpers/usagePeriod.js";
import { CANONICAL_USAGE_TIMESTAMP_SQL } from "../helpers/usageTimestamp.js";
import { createCurrentUsagePricingResolver } from "./pricingRepo.js";

const PAGE_SIZE = 512;

function emptyCost() {
  return { totalRequests: 0, knownCost: 0, unknownRequests: 0 };
}

function comparisons(provider, model, timestamp) {
  const product = canonicalizeProviderId(provider);
  if (product === "codex") return {
    apiEquivalent: getCodexReferencePricing(provider, model, { timestamp }),
    purchasedCredits: getCodexCreditPricing(provider, model, { timestamp }),
  };
  if (product === "claude") return { apiEquivalent: getClaudeReferencePricing(provider, model, { timestamp }) };
  return {};
}

function addComparison(group, unit, value) {
  const summary = group[unit] ??= { requests: 0, priced: 0, subtotal: null };
  summary.requests++;
  if (Number.isFinite(value)) {
    summary.priced++;
    summary.subtotal = (summary.subtotal ?? 0) + value;
  }
}

function addCost(group, value) {
  group.totalRequests++;
  if (Number.isFinite(value)) group.knownCost += value;
  else group.unknownRequests++;
}

function summarize({ totalRequests, knownCost, unknownRequests, ...identity }) {
  return {
    ...identity, totalRequests, totalCost: unknownRequests ? null : knownCost,
    costCoverage: { totalCost: { knownCost: unknownRequests === totalRequests && totalRequests > 0 ? null : knownCost, unknownRequests } },
  };
}

export async function getCurrentUsagePricing(period, { now = new Date(), signal } = {}) {
  signal?.throwIfAborted();
  const from = usagePeriodStart(period, now);
  const pricedAt = now.toISOString();
  const db = await getAdapter();
  const subscriptionApiEstimates = (await getSettings()).subscriptionApiEstimates === true;
  const resolveQuote = await createCurrentUsagePricingResolver(pricedAt, { includeApiReferences: subscriptionApiEstimates });
  const maxId = db.get("SELECT MAX(id) AS id FROM usageHistory")?.id ?? 0;
  const models = new Map();
  const quotes = new Map();
  const total = emptyCost();
  let afterTimestamp = from ?? "";
  let afterId = 0;
  for (;;) {
    signal?.throwIfAborted();
    const rows = db.all(`SELECT id, timestamp, provider, model, tokens FROM usageHistory
      WHERE timestamp >= ? AND timestamp <= ? AND id <= ? AND (timestamp, id) > (?, ?)
        AND ${CANONICAL_USAGE_TIMESTAMP_SQL}
      ORDER BY timestamp, id LIMIT ?`, [afterTimestamp, pricedAt, maxId, afterTimestamp, afterId, PAGE_SIZE]);
    for (const row of rows) {
      const { provider, model } = row;
      const key = JSON.stringify([provider, model]);
      if (!quotes.has(key)) {
        quotes.set(key, {
          rate: provider && model ? resolveQuote(provider, model) : null,
          comparisons: provider && model ? Object.entries(comparisons(provider, model, pricedAt)) : [],
        });
        models.set(key, { provider, model, ...emptyCost() });
      }
      const group = models.get(key);
      const quote = quotes.get(key);
      const tokens = measuredPricingTokens(parseJson(row.tokens, null));
      const cost = tokens ? calculateCostBreakdown(tokens, quote.rate).totalCost : null;
      addCost(total, cost);
      addCost(group, cost);
      for (const [unit, rate] of quote.comparisons) {
        const estimate = tokens && rate ? calculateCostBreakdown(tokens, rate).totalCost : null;
        addComparison(total, unit, estimate);
        addComparison(group, unit, estimate);
      }
    }
    if (rows.length < PAGE_SIZE) break;
    const last = rows.at(-1);
    afterTimestamp = last.timestamp;
    afterId = last.id;
    await yieldToEventLoop(undefined, { signal });
  }
  return { pricedAt, period, historyOnly: true, subscriptionApiEstimates, ...summarize(total), models: [...models.values()].map(summarize) };
}
