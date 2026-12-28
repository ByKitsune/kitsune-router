import { buildKimiHeaders } from "../../config/appConstants.js";
import { refreshPolicy, validToken } from "../tokenRefresh/grant.js";
import { quotaAmount, quotaSignal, readQuotaSnapshot } from "./observation.js";
import { quotaResetTime } from "./quotaRead.js";

const USAGE_URL = "https://api.kimi.com/coding/v1/usages";
const PLAN_LEVELS = {
  LEVEL_BASIC: "Moderato",
  LEVEL_INTERMEDIATE: "Allegretto",
  LEVEL_ADVANCED: "Allegro",
  LEVEL_STANDARD: "Vivace",
};

// A 403 can be an account without the Kimi Code usage feature. Only HTTP
// 401 can challenge OAuth. Never echo a provider's diagnostic into the UI.
export function formatKimiUsageError(status) {
  if (status === 401) return "Kimi authentication expired. Please re-authorize.";
  if (status === 403) return "Kimi denied permission to view usage. Check your Kimi Code subscription.";
  return `Kimi Coding quota API error (${status}).`;
}

function windowName(window) {
  const duration = quotaAmount(window?.duration);
  const rawUnit = window?.timeUnit ?? window?.time_unit ?? window?.unit;
  if (!Number.isSafeInteger(duration) || duration <= 0 || typeof rawUnit !== "string") return "Ratelimit";
  const unit = rawUnit.toUpperCase().replace(/^TIME_UNIT_/, "");
  if (unit === "MONTH" && duration === 1) return "Monthly";
  const factor = { MINUTE: 1, HOUR: 60, DAY: 1440, WEEK: 10080 }[unit];
  const minutes = duration * factor;
  if (!Number.isSafeInteger(minutes)) return "Ratelimit";
  if (minutes === 300) return "Session (5h)";
  if (minutes === 10080) return "Weekly";
  if (minutes % 1440 === 0) return `Limit (${minutes / 1440}d)`;
  return minutes % 60 === 0 ? `Limit (${minutes / 60}h)` : `Limit (${minutes}m)`;
}

function kimiQuota(row) {
  const total = quotaAmount(row?.limit ?? row?.Limit);
  if (!(total > 0)) return null;
  const remaining = quotaAmount(row.remaining ?? row.Remaining);
  let used = quotaAmount(row.used ?? row.Used);
  const deadline = row.resetTime ?? row.ResetTime ?? row.reset_at ?? row.resetAt;
  const resetAt = quotaResetTime(deadline);
  if (deadline != null && !resetAt) return null;
  if (remaining !== null && remaining <= total) {
    used ??= total - remaining;
    return { total, used, remainingPercentage: remaining / total * 100, resetAt, unlimited: false };
  }
  // An observed limit with no used or remaining counter is not a full bucket.
  return { total, used, resetAt, unlimited: false,
    ...(used !== null && { remainingPercentage: Math.max(0, total - used) / total * 100 }) };
}

export async function getKimiUsage(accessToken, apiKey, proxyOptions = null, providerSpecificData = null, { signal: callerSignal } = {}) {
  if (!validToken(apiKey || accessToken)) return { message: "Kimi access token or API key not available." };
  const unavailable = { message: "Unable to fetch Kimi Coding usage." };
  try {
    const headers = apiKey ? { "x-api-key": apiKey } : {
      Authorization: `Bearer ${accessToken}`, ...buildKimiHeaders(providerSpecificData?.deviceId),
    };
    const { status, data } = await readQuotaSnapshot(USAGE_URL, {
      ...headers, "Content-Type": "application/json", Accept: "application/json",
    }, refreshPolicy({ providerSpecificData }, proxyOptions), quotaSignal(callerSignal));
    if (!data) {
      if (status === 200) return unavailable;
      return { plan: "Kimi Coding", message: formatKimiUsageError(status) };
    }
    const quotas = {};
    const weekly = kimiQuota(data.usage);
    if (weekly) quotas.Weekly = weekly;
    const counts = new Map();
    for (const item of Array.isArray(data.limits) ? data.limits : []) {
      const row = kimiQuota(item?.detail);
      if (!row) continue;
      const name = windowName(item.window);
      if (name === "Weekly" && weekly && weekly.used !== null) continue;
      const count = (counts.get(name) || 0) + 1;
      counts.set(name, count);
      quotas[count === 1 ? name : `${name} ${count}`] = row;
    }
    const level = data.user?.membership?.level;
    const plan = typeof level === "string" && Object.hasOwn(PLAN_LEVELS, level) ? PLAN_LEVELS[level] : "Kimi Coding";
    return Object.keys(quotas).length ? { plan, quotas } : { plan, message: "Kimi Coding connected. Usage tracked per request." };
  } catch {
    callerSignal?.throwIfAborted();
    return unavailable;
  }
}
