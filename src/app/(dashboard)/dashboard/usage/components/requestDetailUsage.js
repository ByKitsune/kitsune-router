import { REQUEST_DETAIL_TOKEN_FIELDS as TOKEN_FIELDS, validDetailCount } from "@/shared/constants/requestDetailTokens.js";

const allFields = Object.values(TOKEN_FIELDS).flat();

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
