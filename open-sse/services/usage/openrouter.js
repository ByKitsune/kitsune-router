// OpenRouter /key counters and optional /credits, adapted from 9router 0f4689c.
// https://openrouter.ai/openapi.json — KeyBudget and FreeModelDailyRequests.
import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { parseResetTime } from "./shared.js";

async function fetchCounter(path, apiKey, proxyOptions, signal) {
  const response = await proxyAwareFetch(`https://openrouter.ai/api/v1/${path}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    redirect: "error",
    signal,
  }, proxyOptions);
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return { status: response.status };
  }
  const { data } = await response.json();
  return { data: data && typeof data === "object" && !Array.isArray(data) ? data : null };
}

function addQuota(quotas, id, name, unit, total, used, resetAt = null) {
  // In particular, null (unlimited) is not a zero-dollar budget.
  if (!Number.isFinite(total) || !Number.isFinite(used) || total < 0 || used < 0) return;
  quotas[id] = { name, unit, total, used, resetAt };
}

export async function getOpenRouterUsage(apiKey, proxyOptions) {
  if (typeof apiKey !== "string" || !apiKey.trim()) {
    return { message: "Add an OpenRouter API key to view usage." };
  }

  const signal = AbortSignal.timeout(10000);
  const read = path => fetchCounter(path, apiKey.trim(), proxyOptions, signal).catch(() => ({}));
  const { data: key, status } = await read("key");
  if (!key) {
    return { message: status === 401 || status === 403
      ? "OpenRouter rejected the API key."
      : "OpenRouter usage is currently unavailable." };
  }

  const quotas = {};
  // Some keys may read their own counters but lack access to account credits.
  if (key.is_free_tier === false) {
    const { data: credits } = await read("credits");
    addQuota(quotas, "credits", "Credits", "USD", credits?.total_credits, credits?.total_usage);
  }
  const budget = key.effective_budget;
  if (budget) {
    addQuota(quotas, "budget", "Budget", "USD", budget.limit_usd, budget.spend_usd,
      budget.resets_at ? parseResetTime(budget.resets_at) : null);
  }
  const daily = key.free_model_daily_requests;
  if (Number.isInteger(daily?.limit) && Number.isInteger(daily.used)) {
    const reset = new Date();
    reset.setUTCHours(24, 0, 0, 0);
    addQuota(quotas, "free_requests", "Free requests", "requests", daily.limit, daily.used, reset.toISOString());
  }
  if (!Object.keys(quotas).length) return { message: "OpenRouter did not report quota counters for this key." };
  return { plan: "OpenRouter", quotas };
}
