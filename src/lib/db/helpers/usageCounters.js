import { REQUEST_DETAIL_TOKEN_FIELDS, validDetailCount } from "@/shared/constants/requestDetailTokens.js";
import { redactClientDiagnostic } from "open-sse/utils/clientErrors.js";
import { reportedUsageCost } from "open-sse/translator/concerns/usage.js";

// In stored reports the first present counter wins, including zero, null or
// an invalid value. A stale alternate must not repair a missing measurement.
export function usageCount(raw) {
  return validDetailCount(raw) ? Number(raw) : null;
}

// Only repository constants supply the column and paths. The caller guards
// malformed documents with json_valid before evaluating any JSON functions.
// SQLite otherwise sums booleans as 1, and strings like "4bad" as 4.
export function usageCountSql(column, fields, fallback = "NULL") {
  return fields.reduceRight((next, field) => {
    const path = `${column}, '$.${field}'`;
    const value = `json_extract(${path})`;
    const integer = `CAST(${value} AS INTEGER)`;
    return `CASE json_type(${path})
      WHEN 'integer' THEN CASE WHEN ${value} BETWEEN 0 AND 9007199254740991 THEN ${value} END
      WHEN 'real' THEN CASE WHEN ${value} BETWEEN 0 AND 9007199254740991 AND ${value} = ${integer} THEN ${integer} END
      WHEN 'text' THEN CASE WHEN trim(${value}) <> '' AND trim(${value}) NOT GLOB '*[^0-9]*'
         AND ${integer} BETWEEN 0 AND 9007199254740991 THEN ${integer} END
      ${next === "NULL" ? "" : `ELSE CASE WHEN json_type(${path}) IS NULL THEN ${next} END`} END`;
  }, fallback);
}

// These fallbacks are also used directly on legacy JSON before pagination.
// Preserve independent OpenAI and Anthropic cache-write lifetimes.
export const detailCounterPaths = {
  ...REQUEST_DETAIL_TOKEN_FIELDS,
  cached: [...REQUEST_DETAIL_TOKEN_FIELDS.cached, "prompt_cache_hit_tokens", "prompt_tokens_details.cached_tokens", "input_tokens_details.cached_tokens"],
  creation: [...REQUEST_DETAIL_TOKEN_FIELDS.creation, "prompt_tokens_details.cache_creation_tokens", "input_tokens_details.cache_creation_tokens"],
  reasoning: [...REQUEST_DETAIL_TOKEN_FIELDS.reasoning, "output_tokens_details.thinking_tokens", "completion_tokens_details.reasoning_tokens", "output_tokens_details.reasoning_tokens"],
  creation5m: ["cache_creation_5m_tokens", "cache_creation.ephemeral_5m_input_tokens", "prompt_tokens_details.cache_creation_5m_tokens", "input_tokens_details.cache_creation_5m_tokens"],
  creation1h: ["cache_creation_1h_tokens", "cache_creation.ephemeral_1h_input_tokens", "prompt_tokens_details.cache_creation_1h_tokens", "input_tokens_details.cache_creation_1h_tokens"],
  write: ["cache_write_tokens", "prompt_tokens_details.cache_write_tokens", "input_tokens_details.cache_write_tokens"],
  write30m: ["cache_write_30m_tokens", "prompt_tokens_details.cache_write_tokens_details.ttl_30m_tokens", "input_tokens_details.cache_write_tokens_details.ttl_30m_tokens"],
  write12h: ["cache_write_12h_tokens", "prompt_tokens_details.cache_write_tokens_details.ttl_12h_tokens", "input_tokens_details.cache_write_tokens_details.ttl_12h_tokens"],
};
const detailCounters = [...new Set([...Object.values(detailCounterPaths).flat().filter(field => !field.includes(".")), "prompt_cache_miss_tokens"])];
const fallbackCounters = Object.entries(detailCounterPaths).flatMap(([kind, fields]) => {
  const primary = REQUEST_DETAIL_TOKEN_FIELDS[kind] ?? [fields[0]];
  return fields.length === primary.length ? [] : [{ primary, paths: fields.slice(primary.length).map(field => field.split(".")) }];
});
const modalityFields = ["text_tokens", "audio_tokens", "image_tokens", "video_tokens", "file_tokens"];

// This is a projection, not a copy of the payload or its nested metadata.
// It is safe to use even for old requests captured before metadata-only logs.
export function usageTokenMetadata(value) {
  const out = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  function put(target, key, raw) {
    if (raw === undefined) return;
    target[key] = usageCount(raw);
    if (raw !== null && target[key] === null) out.usage_invalid = true;
  }
  for (const field of detailCounters) put(out, field, value[field]);
  for (const { primary, paths } of fallbackCounters) {
    if (primary.some(field => value[field] !== undefined)) continue;
    for (const path of paths) {
      let count = value;
      for (const field of path) count = count?.[field];
      if (count === undefined) continue;
      put(out, primary[0], count);
      break;
    }
  }
  for (const name of ["prompt_tokens_details", "input_tokens_details", "completion_tokens_details", "output_tokens_details"]) {
    const detail = value[name];
    if (!detail || typeof detail !== "object" || Array.isArray(detail)) continue;
    for (const field of modalityFields) {
      if (detail[field] !== undefined) put(out[name] ??= {}, field, detail[field]);
      const cached = detail.cached_tokens_details?.[field];
      if (cached !== undefined) put((out[name] ??= {}).cached_tokens_details ??= {}, field, cached);
    }
  }
  for (const field of ["estimated", "usage_invalid", "cache_write_invalid", "token_counts_missing", "token_counts_partial"]) {
    if (value[field] === true) out[field] = true;
  }
  for (const field of ["requestedServiceTier", "actualServiceTier", "serviceTierCostStatus"]) {
    const tier = value[field];
    if (tier === null || (typeof tier === "string" && /^[a-z_0-9-]{1,40}$/i.test(tier) && redactClientDiagnostic(tier) === tier)) {
      out[field] = tier;
    }
  }
  const cost = reportedUsageCost(value);
  if (cost !== undefined) out.cost = cost;
  return out;
}
