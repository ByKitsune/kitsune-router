import { validToken } from "../tokenRefresh/grant.js";
import { quotaAmount, quotaSignal, readQuotaSnapshot } from "./observation.js";
import { quotaResetTime } from "./quotaRead.js";
import { U } from "./shared.js";

function intervalName(limit) {
  const count = quotaAmount(limit.number);
  const unit = quotaAmount(limit.unit);
  if (Number.isSafeInteger(count) && count > 0) {
    if (unit === 3) return `Session (${count}h)`;
    if (unit === 6 && Number.isSafeInteger(count * 7)) return `Weekly (${count * 7}d)`;
    if (limit.type === "CREDIT_LIMIT") return `Limit (${count})`;
  }
  return limit.type === "TOKENS_LIMIT" ? "Tokens" : "Credits";
}

/** GLM Coding Plan (international + China). Routing also consumes these windows. */
export async function getGlmUsage(apiKey, provider, proxyOptions = null, { signal: callerSignal } = {}) {
  if (!validToken(apiKey)) return { message: "GLM API key not available." };
  const unavailable = { message: "Unable to fetch GLM usage." };
  if (provider !== "glm" && provider !== "glm-cn") return unavailable;
  try {
    const { status, data: json } = await readQuotaSnapshot(U(provider).url, {
      Authorization: `Bearer ${apiKey}`, Accept: "application/json",
    }, proxyOptions, quotaSignal(callerSignal));
    if (status === 401) return { message: "GLM API key invalid or expired." };
    if (status !== 200) return { message: `GLM quota API error (${status}).` };
    const data = json?.data;
    if (!Array.isArray(data?.limits) || (json.code != null && ![200, "200"].includes(json.code))) return unavailable;

    const quotas = {};
    const counts = new Map();
    for (const limit of data.limits) {
      if (limit?.type !== "TOKENS_LIMIT" && limit?.type !== "CREDIT_LIMIT") continue;
      const used = quotaAmount(limit.percentage);
      if (used === null || used > 100) continue;
      const raw = limit.nextResetTime;
      const resetAt = quotaResetTime(raw);
      if (raw != null && raw !== 0 && raw !== "0" && !resetAt) continue;
      const remaining = 100 - used;
      // A token and credit window can share the same interval. Keep both,
      // including a zero which must survive later unexhausted rows.
      const name = intervalName(limit);
      const count = (counts.get(name) || 0) + 1;
      counts.set(name, count);
      const key = count === 1 ? name : `${name} ${limit.type === "TOKENS_LIMIT" ? "Tokens" : "Credits"} ${count}`;
      quotas[key] = { used, total: 100, remaining, remainingPercentage: remaining, resetAt, unlimited: false };
    }
    const level = data.level;
    const plan = typeof level === "string" && /^[\w +.-]{1,64}$/.test(level) && !level.includes(apiKey)
      ? level.charAt(0).toUpperCase() + level.slice(1).toLowerCase() : "Unknown";
    return { plan, quotas };
  } catch {
    callerSignal?.throwIfAborted();
    return unavailable;
  }
}
