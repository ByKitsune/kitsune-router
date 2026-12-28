import { REQUEST_DETAIL_TOKEN_FIELDS as TOKEN_FIELDS, validDetailCount } from "@/shared/constants/requestDetailTokens.js";

const WRITE_PERIODS = [
  ["cache_creation_5m_tokens", "Cache Write (5m/default)"],
  ["cache_creation_1h_tokens", "Cache Write (1h)"],
  ["cache_write_30m_tokens", "Cache Write (OpenAI 30m)"],
  ["cache_write_12h_tokens", "Cache Write (OpenAI 12h)"],
];
const allFields = [...Object.values(TOKEN_FIELDS).flat(), ...WRITE_PERIODS.map(([field]) => field)];

// TTLs are recorded subsets, never additional input or an inferred default.
export function cacheWriteDetails(tokens) {
  const rows = [];
  for (const [field, label] of WRITE_PERIODS) {
    if (validDetailCount(tokens?.[field])) rows.push({ label, value: Number(tokens[field]).toLocaleString() });
  }
  return rows;
}

export function getTokenCount(tokens, kind) {
  const fields = TOKEN_FIELDS[kind];
  // Presence determines alias priority: explicit zero/null must not fall
  // through to a conflicting legacy alias. Canonical input is cache-inclusive;
  // this view must not manufacture an input count from a cache counter.
  for (const field of fields) {
    const value = tokens?.[field];
    if (value !== undefined) return validDetailCount(value) ? Number(value) : null;
  }
  return null;
}

export function formatTokens(tokens, kind) {
  return getTokenCount(tokens, kind)?.toLocaleString() ?? "—";
}

export function formatMilliseconds(value) {
  return Number.isFinite(value) && value >= 0 ? `${value.toLocaleString()}ms` : "—";
}

export function hasInvalidTokens(tokens) {
  return tokens?.usage_invalid === true || tokens?.cache_write_invalid === true
    || allFields.some(field => tokens?.[field] != null
      && !validDetailCount(tokens[field]));
}
