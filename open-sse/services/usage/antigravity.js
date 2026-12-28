import { parseQuotaTimestamp } from "../../utils/error.js";
import { googleDescriptorVisible, googleField } from "../googleEligibility.js";

const QUOTA_FAMILIES = [
  { pattern: /argon/i, key: "argon", name: "Gemini 4 Argon" },
  { pattern: /gemini/i, key: "gemini", name: "Gemini" },
  { pattern: /claude|gpt|\b3p(?:[-_ ]|$)/i, key: "claude_gpt", name: "Claude / GPT" },
];

const label = value => typeof value === "string" ? value : "";

const epochInteger = value => typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value))
  ? Number(value) : NaN;

function quotaReset(value) {
  let timestamp;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const seconds = epochInteger(value.seconds);
    const nanos = value.nanos === undefined ? 0 : value.nanos;
    if (!Number.isSafeInteger(seconds) || !Number.isInteger(nanos) || nanos < 0 || nanos >= 1e9) return null;
    timestamp = seconds * 1000 + Math.ceil(nanos / 1e6);
  } else {
    const epoch = epochInteger(value);
    timestamp = Number.isSafeInteger(epoch) ? (epoch < 1e12 ? epoch * 1000 : epoch) : parseQuotaTimestamp(value);
  }
  // A protobuf Timestamp ends in year 9999, not at Date's extended-year
  // limit. A microsecond counter is not a multi-millennium quota hold.
  return timestamp > 0 && timestamp <= 253402300799999 ? new Date(timestamp).toISOString() : null;
}

/** The 1,000-point scale is a percentage, not a token allowance. Never
 * turn a missing, malformed or ambiguous reading into an exhausted account. */
export function normalizeGoogleQuota(quotaInfo, displayName) {
  const value = googleField(quotaInfo, "remainingFraction", "remaining_fraction");
  if (typeof value !== "number" && !(typeof value === "string" && /^(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value))) return null;
  const fraction = Number(value);
  if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1
    || (fraction === 0 && typeof value === "string" && !/^0(?:\.0+)?(?:e[+-]?\d+)?$/i.test(value))) return null;
  const total = 1000;
  return {
    used: total - Math.round(total * fraction), total,
    resetAt: quotaReset(googleField(quotaInfo, "resetTime", "reset_time")),
    remainingPercentage: fraction * 100, unlimited: false,
    ...(displayName ? { displayName } : {}),
  };
}

export function addGoogleQuota(quotas, key, quota) {
  if (!quota) return;
  const previous = quotas[key];
  if (!previous || quota.remainingPercentage < previous.remainingPercentage
    || (quota.remainingPercentage === 0 && previous.remainingPercentage === 0
      && Date.parse(quota.resetAt) > (Date.parse(previous.resetAt) || 0))) quotas[key] = quota;
}

/** Parse only windows actually present in retrieveUserQuotaSummary. */
export function parseAntigravityQuotaSummary(data) {
  const groups = data?.groups ?? googleField(data, "quotaSummary", "quota_summary")?.groups;
  const quotas = {};
  if (!Array.isArray(groups)) return quotas;
  for (const group of groups) {
    if (!Array.isArray(group?.buckets) || !googleDescriptorVisible(group)) continue;
    const groupName = label(googleField(group, "displayName", "display_name"));
    for (const bucket of group.buckets) {
      if (!googleDescriptorVisible(bucket)) continue;
      const name = `${label(googleField(bucket, "bucketId", "bucket_id"))} ${label(googleField(bucket, "displayName", "display_name"))}`;
      const hints = `${groupName} ${name}`;
      const family = QUOTA_FAMILIES.find(({ pattern }) => pattern.test(name))
        ?? QUOTA_FAMILIES.find(({ pattern }) => pattern.test(hints));
      if (!family || (bucket.window != null && typeof bucket.window !== "string")) continue;
      let window = bucket.window?.trim().toLowerCase();
      if (window === "5h") window = "session";
      if (!window) {
        if (/weekly/i.test(name)) window = "weekly";
        else if (/session|5h|five[ -]hour/i.test(name)) window = "session";
      }
      if (window !== "weekly" && window !== "session") continue;
      const displayName = `${family.name} (${window === "weekly" ? "Weekly" : "Session"})`;
      addGoogleQuota(quotas, `${family.key}_${window}`, normalizeGoogleQuota(bucket, displayName));
    }
  }
  return quotas;
}
