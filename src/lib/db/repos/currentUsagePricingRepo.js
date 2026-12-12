import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { calculateCostBreakdown } from "open-sse/providers/pricing.js";
import { canonicalizeUsage } from "open-sse/utils/usageTracking.js";
import { getAdapter } from "../driver.js";
import { parseJson } from "../helpers/jsonCol.js";
import { usagePeriodStart } from "../helpers/usagePeriod.js";
import { CANONICAL_USAGE_TIMESTAMP_SQL } from "../helpers/usageTimestamp.js";
import { createCurrentUsagePricingResolver } from "./pricingRepo.js";

const PAGE_SIZE = 512;

function revalueTokens(raw, quote) {
  if (!raw || raw.token_counts_missing || raw.token_counts_partial) return null;
  const input = raw.prompt_tokens ?? raw.input_tokens;
  const output = raw.completion_tokens ?? raw.output_tokens;
  if (![input, output].every(value => Number.isSafeInteger(value) && value >= 0)) return null;
  const tokens = canonicalizeUsage(raw);
  if (!tokens || tokens.token_counts_partial || tokens.usage_invalid) return null;
  if (Number.isFinite(raw.total_tokens) && raw.total_tokens > 0 && raw.total_tokens !== tokens.total_tokens
    && !Object.hasOwn(raw, "cache_read_input_tokens") && !Object.hasOwn(raw, "cache_creation_input_tokens")) return null;
  tokens.actualServiceTier = raw.actualServiceTier;
  tokens.requestedServiceTier = raw.requestedServiceTier;
  tokens.serviceTierCostStatus = raw.serviceTierCostStatus;
  return calculateCostBreakdown(tokens, quote).totalCost;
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
  const resolveQuote = await createCurrentUsagePricingResolver(pricedAt);
  const maxId = db.get("SELECT MAX(id) AS id FROM usageHistory")?.id ?? 0;
  const models = new Map();
  const quotes = new Map();
  const total = { totalRequests: 0, knownCost: 0, unknownRequests: 0 };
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
      if (!quotes.has(key)) quotes.set(key, provider && model ? resolveQuote(provider, model) : null);
      if (!models.has(key)) models.set(key, { provider, model, totalRequests: 0, knownCost: 0, unknownRequests: 0 });
      const cost = revalueTokens(parseJson(row.tokens, null), quotes.get(key));
      addCost(total, cost);
      addCost(models.get(key), cost);
    }
    if (rows.length < PAGE_SIZE) break;
    const last = rows.at(-1);
    afterTimestamp = last.timestamp;
    afterId = last.id;
    await yieldToEventLoop(undefined, { signal });
  }
  return { pricedAt, period, historyOnly: true, ...summarize(total), models: [...models.values()].map(summarize) };
}
