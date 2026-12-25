import { parseQuotaTimestamp } from "../../utils/error.js";
import { googleDescriptorVisible, googleField } from "../googleEligibility.js";
import { parseResetTime } from "./shared.js";

const QUOTA_FAMILIES = [
  { pattern: /argon/i, key: "argon", name: "Gemini 4 Argon" },
  { pattern: /gemini/i, key: "gemini", name: "Gemini" },
  { pattern: /claude|gpt/i, key: "claude_gpt", name: "Claude / GPT" },
];

const label = value => typeof value === "string" ? value : "";

function quotaReset(value) {
  if (typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value))) {
    const epoch = Number(value);
    return Number.isSafeInteger(epoch) && epoch > 0 ? parseResetTime(epoch) : null;
  }
  const timestamp = parseQuotaTimestamp(value);
  return timestamp == null ? null : new Date(timestamp).toISOString();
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
      const family = QUOTA_FAMILIES.find(({ pattern }) => pattern.test(hints));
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
