// https://openrouter.ai/openapi.json — KeyBudget and FreeModelDailyRequests.
import { validToken } from "../tokenRefresh/grant.js";
import { quotaSignal, readQuotaSnapshot } from "./observation.js";
import { quotaResetTime } from "./quotaRead.js";

function amount(value) {
  return Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}

function addQuota(quotas, id, name, unit, total, used, remaining, resetAt = null) {
  // A null/unlimited limit is not a zero budget. Legacy /key usage can be
  // lifetime spend; only a matching remaining balance can recover period use.
  if (!amount(total)) return;
  if (used == null && amount(remaining) && remaining <= total) used = total - remaining;
  if (!amount(used)) return;
  if (unit === "requests" && (!Number.isSafeInteger(total) || !Number.isSafeInteger(used))) return;
  quotas[id] = { name, unit, total, used, resetAt };
}

export async function getOpenRouterUsage(apiKey, proxyOptions, { signal: callerSignal } = {}) {
  const token = typeof apiKey === "string" && apiKey.trim();
  if (!validToken(token)) return { message: "Add an OpenRouter API key to view usage." };
  const signal = quotaSignal(callerSignal);
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  async function read(path) {
    try {
      const { status, data: envelope } = await readQuotaSnapshot(`https://openrouter.ai/api/v1/${path}`, headers, proxyOptions, signal);
      const data = envelope?.data;
      return { status, data: data && typeof data === "object" && !Array.isArray(data) && !data.error ? data : null };
    } catch {
      callerSignal?.throwIfAborted();
      return {};
    }
  }
  const { data: key, status } = await read("key");
  if (!key) return { message: status === 401 || status === 403
    ? "OpenRouter rejected the API key." : "OpenRouter usage is currently unavailable." };

  const quotas = {};
  // Capture the key's UTC day before a potentially slow optional credits read.
  const daily = key.free_model_daily_requests;
  const reset = daily ? new Date() : null;
  reset?.setUTCHours(24, 0, 0, 0);
  if (key.is_free_tier === false) {
    const { data: credits } = await read("credits");
    addQuota(quotas, "credits", "Credits", "USD", credits?.total_credits, credits?.total_usage);
  }
  callerSignal?.throwIfAborted();
  const budget = key.effective_budget;
  if (budget != null) {
    const resetAt = quotaResetTime(budget.resets_at);
    if (budget.resets_at == null || resetAt) {
      addQuota(quotas, "budget", "Budget", "USD", budget.limit_usd, budget.spend_usd, budget.remaining_usd, resetAt);
    }
  } else if (!Object.hasOwn(key, "effective_budget")) {
    addQuota(quotas, "budget", "Budget", "USD", key.limit, null, key.limit_remaining);
  }
  if (daily) addQuota(quotas, "free_requests", "Free requests", "requests", daily.limit, daily.used, daily.remaining, reset.toISOString());
  if (!Object.keys(quotas).length) return { message: "OpenRouter did not report quota counters for this key." };
  return { plan: "OpenRouter", quotas };
}
