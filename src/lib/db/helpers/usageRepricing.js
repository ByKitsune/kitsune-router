// An accepted quote is immutable. Only replace the derived USD estimate, and
// only when we can identify its previous contribution to every retained axis.
import { canonicalizeUsage } from "../../../../open-sse/utils/usageTracking.js";
import { isMediaPricingUnavailable } from "../../../../open-sse/config/pricingConfig.js";
import { parseJson, stringifyJson } from "./jsonCol.js";
import { canonicalUsageTimestamp } from "./usageTimestamp.js";
import { addNullableCost } from "../../../shared/utils/cost.js";

const API_REFERENCES = new Set(["codex-api-equivalent", "claude-api-equivalent"]);
const ESTIMATES = new Set(["built-in-estimate", "models-dev-catalog-estimate", "published-provider-tariff", ...API_REFERENCES]);
const fields = ["cost", "inputCost", "cachedCost", "outputCost"];
const validAmount = value => Number.isFinite(value) && value >= 0;
const sameValue = (a, b) => a === b || (validAmount(a) && validAmount(b)
  && Math.abs(a - b) <= 8 * Number.EPSILON * Math.max(a, b));

function components(breakdown) {
  return {
    cost: breakdown.totalCost,
    inputCost: addNullableCost(breakdown.inputCost, breakdown.cacheCreationCost),
    cachedCost: breakdown.cachedCost,
    outputCost: addNullableCost(breakdown.outputCost, breakdown.reasoningCost),
  };
}

export function isUsd(quote) {
  return [quote?.currency, quote?.provenance?.currency, quote?.provenance?.reference?.currency]
    .every(unit => unit == null || unit === "USD");
}

function canReplace(row, meta) {
  const latest = meta.revaluedQuote ?? meta.recoveredQuote ?? meta.quote;
  for (const item of [meta.quote, meta.recoveredQuote, meta.revaluedQuote]) {
    if (!item) continue;
    if (!isUsd(item)) return false;
    if (item.pricing) {
      const source = item.pricing.provenance;
      if (!ESTIMATES.has(source?.kind) || source.overriddenFields?.length || !isUsd(item.pricing)) return false;
    }
    if ((item.provider != null && item.provider !== row.provider) || (item.model != null && item.model !== row.model)) return false;
  }
  // A legacy positive or free amount without evidence may be operator-entered
  // or an invoice. Never treat it as an old estimate by guessing from its size.
  if (row.cost != null && (!validAmount(row.cost) || !latest?.pricing || !latest.breakdown)) return false;
  if (latest?.breakdown) {
    const recorded = components(latest.breakdown);
    if (!sameValue(row.cost, recorded.cost)) return false;
    if (fields.slice(1).some(field => Object.hasOwn(meta, field) && !sameValue(meta[field], recorded[field]))) return false;
  }
  return true;
}

// Recorded provider amounts are distinct from computed token costs, even at 0.
export function hasReportedAmount(raw) {
  return raw?.cost != null || raw?.cost_usd != null || raw?.total_cost != null;
}

export function measuredPricingTokens(raw) {
  // Dated recovery and current-price previews share this gate. Native media
  // counts remain measured, but a text quote cannot value those units.
  if (!raw || isMediaPricingUnavailable(raw) || raw.token_counts_missing || raw.token_counts_partial || raw.usage_invalid || raw.cache_write_invalid) return null;
  const measured = [raw.prompt_tokens ?? raw.input_tokens, raw.completion_tokens ?? raw.output_tokens];
  if (!measured.every(count => Number.isSafeInteger(count) && count >= 0)) return null;
  const tokens = canonicalizeUsage(raw);
  if (!tokens || tokens.usage_invalid || tokens.token_counts_missing || tokens.token_counts_partial) return null;
  if (raw.total_tokens != null && raw.total_tokens !== tokens.total_tokens
      && !Object.hasOwn(raw, "cache_read_input_tokens") && !Object.hasOwn(raw, "cache_creation_input_tokens")) return null;
  tokens.actualServiceTier = raw.actualServiceTier;
  tokens.requestedServiceTier = raw.requestedServiceTier;
  tokens.serviceTierCostStatus = raw.serviceTierCostStatus;
  return tokens;
}

export function revalueCandidate(row, resolveQuote, calculateBreakdown, pricedAt) {
  if (!row.provider || !row.model || (row.sourceTimestamp && canonicalUsageTimestamp(row.sourceTimestamp) !== row.timestamp)) {
    return { reason: "invalidUsage" };
  }
  const meta = row.meta == null ? {} : parseJson(row.meta);
  const raw = parseJson(row.tokens);
  if (!meta || typeof meta !== "object" || Array.isArray(meta) || hasReportedAmount(raw)
    || !isUsd(raw) || !isUsd(meta) || !canReplace(row, meta)) {
    return { reason: "protected" };
  }
  if (isMediaPricingUnavailable(raw)) return { reason: "unavailable" };
  const tokens = measuredPricingTokens(raw);
  if (!tokens || !(tokens.total_tokens > 0)) return { reason: "invalidUsage" };
  const pricing = resolveQuote(row.provider, row.model);
  if (!pricing || !isUsd(pricing)) return { reason: "unavailable" };
  const breakdown = calculateBreakdown(tokens, pricing);
  const after = components(breakdown);
  if (!fields.every(field => validAmount(after[field]))) return { reason: "unavailable" };
  const before = { cost: row.cost, inputCost: meta.inputCost, cachedCost: meta.cachedCost, outputCost: meta.outputCost };
  if (fields.every(field => sameValue(before[field], after[field]))) return { reason: "unchanged" };

  const { cost, ...parts } = after;
  const revaluedQuote = { timestamp: pricedAt, basis: "current-estimate", currency: "USD", pricing, breakdown };
  return {
    cost, before, after, dateKey: meta.dateKey,
    apiReference: API_REFERENCES.has(pricing.provenance?.kind) || API_REFERENCES.has(pricing.provenance?.reference?.kind),
    meta: stringifyJson({ ...meta, ...parts, revaluedQuote }),
  };
}

// Validate the whole adjustment before mutating any cached object. Failure on
// one endpoint or key cannot leak a partial adjustment into the next event.
function adjust(buckets, before, after) {
  const changes = [];
  for (const bucket of buckets) {
    if (!bucket || !Number.isSafeInteger(bucket.requests) || bucket.requests < 1) return false;
    for (const field of fields) {
      const old = before[field];
      if (sameValue(old, after[field])) continue;
      if (old !== null && !validAmount(old)) return false;
      const current = bucket.costCoverage?.[field === "cost" ? "totalCost" : field];
      if (!validAmount(current?.knownCost) || !Number.isSafeInteger(current.unknownRequests)
          || current.unknownRequests < 0 || current.unknownRequests > bucket.requests
          || !sameValue(bucket[field], current.unknownRequests ? null : current.knownCost)) return false;
      const unknownRequests = current.unknownRequests - Number(old === null);
      if (unknownRequests < 0 || unknownRequests >= bucket.requests) return false;
      const subtotal = current.knownCost - (old ?? 0);
      if (subtotal < 0 && !sameValue(current.knownCost, old)) return false;
      const knownCost = Math.max(0, subtotal) + after[field];
      if (!validAmount(knownCost)) return false;
      changes.push({ bucket, field, current, knownCost, unknownRequests });
    }
  }
  for (const { bucket, field, current, knownCost, unknownRequests } of changes) {
    Object.assign(current, { knownCost, unknownRequests });
    bucket[field] = unknownRequests ? null : knownCost;
  }
  return true;
}

export function dailyPricingBatch(db) {
  const days = new Map();
  const dirty = new Set();
  function patch(row, dateKey, before, after, axisKeys) {
    const dayStart = typeof dateKey === "string" && canonicalUsageTimestamp(`${dateKey}T00:00:00Z`);
    if (!dayStart || Math.abs(Date.parse(dayStart) - Date.parse(row.timestamp.slice(0, 10))) > 86400000) {
      // A worker may now have a different time zone. Do not guess which day
      // an old row belongs to when any potential summary still exists.
      const at = Date.parse(row.timestamp);
      const dates = [-1, 1].map(n => new Date(at + n * 86400000).toISOString().slice(0, 10));
      return !db.get("SELECT 1 FROM usageDaily WHERE dateKey BETWEEN ? AND ? LIMIT 1", dates);
    }
    if (!days.has(dateKey)) {
      const record = db.get("SELECT data FROM usageDaily WHERE dateKey = ?", [dateKey]);
      days.set(dateKey, record ? parseJson(record.data) : undefined);
    }
    const day = days.get(dateKey);
    if (day === undefined) return true;
    if (!day) return false;
    const buckets = [day];
    for (const [axis, key] of Object.entries(axisKeys(row))) {
      if (!Object.hasOwn(day[axis] ?? {}, key)) return false;
      buckets.push(day[axis][key]);
    }
    if (!adjust(buckets, before, after)) return false;
    dirty.add(dateKey);
    return true;
  }
  function flush() {
    for (const date of dirty) {
      const update = db.run("UPDATE usageDaily SET data = ? WHERE dateKey = ?", [stringifyJson(days.get(date)), date]);
      if (update.changes !== 1) throw new Error("Daily usage changed during repricing");
    }
  }
  return { patch, flush };
}
