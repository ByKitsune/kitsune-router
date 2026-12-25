import { OLLAMA_USAGE_CONFIG } from "../../config/ollamaUsageConfig.js";
import { UPSTREAM_QUOTA_MAX_RESPONSE_BYTES } from "../../config/runtimeConfig.js";
import { discardAccountResponse } from "../../utils/accountTransport.js";
import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { fetchQuotaJson, parseResetTime, readQuotaJson } from "./shared.js";

// Missing, boolean, empty and non-finite observations are unknown, never zero.
function observation(value) {
  if (typeof value !== "number" && !(typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim()))) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
}

function percentageQuota(remaining, resetAt = null) {
  if (remaining === null || remaining > 100) return null;
  return {
    used: 100 - remaining,
    total: 100,
    remainingPercentage: remaining,
    resetAt: parseResetTime(resetAt),
    unlimited: false,
  };
}

const windows = [["session", "Session (5h)"], ["weekly", "Weekly (7d)"]];

// https://docs.ollama.com/api/balance — purchased credits have no reported
// original budget. A deposit cannot be interpreted as a 100% quota window.
function balanceQuotas(data) {
  const quotas = {};
  for (const [key, name] of windows) {
    const window = data?.included?.[key];
    const quota = percentageQuota(observation(window?.remaining_percent), window?.resets_at);
    if (quota) quotas[name] = quota;
  }
  const allowance = observation(data?.included?.allowance_usd);
  const remaining = observation(data?.included?.balance_usd);
  const resetAt = parseResetTime(data?.included?.period?.until);
  if (allowance > 0 && remaining !== null && remaining <= allowance) {
    quotas["Allowance ($)"] = {
      used: allowance - remaining, total: allowance,
      remainingPercentage: remaining / allowance * 100,
      resetAt, unlimited: false, unit: "USD",
    };
  } else if (remaining !== null) {
    quotas["Included Credits"] = { balance: remaining, isCreditBalance: true, unit: "USD", currency: "USD", resetAt };
  }
  const purchased = observation(data?.purchased?.balance_usd);
  if (purchased !== null) {
    quotas["Purchased Credits"] = { balance: purchased, isCreditBalance: true, currency: "USD", unit: "USD" };
  }
  return quotas;
}

// https://docs.ollama.com/api/cloud-usage — historical USD usage is neither
// an invoice nor the current balance. Legacy activity can omit USD entirely.
function activitySummary(data) {
  if (data?.range !== "7d" || data.scope !== "self" || !data.totals) return null;
  const summary = row => ({
    requests: Number.isSafeInteger(row.request_count) && row.request_count >= 0 ? row.request_count : null,
    usageUsd: observation(row.usage_usd),
  });
  const totals = summary(data.totals);
  if (totals.requests === null && totals.usageUsd === null) return null;
  const models = [];
  if (Array.isArray(data.totals.groups)) {
    for (const group of data.totals.groups.slice(0, 10)) {
      if (typeof group?.model !== "string" || !/^[\w./:-]{1,160}$/.test(group.model)) continue;
      const values = summary(group);
      if (values.requests !== null || values.usageUsd !== null) models.push({ model: group.model, ...values });
    }
  }
  return { range: data.range, ...totals, models };
}

async function readPlan(headers, signal, proxyOptions) {
  const response = await proxyAwareFetch(OLLAMA_USAGE_CONFIG.meUrl, {
    method: "POST", headers: { ...headers, "Content-Length": "0" }, redirect: "error", signal,
  }, proxyOptions);
  if (!response.ok) {
    discardAccountResponse(response);
    return null;
  }
  const { Plan } = await readQuotaJson(response, signal, UPSTREAM_QUOTA_MAX_RESPONSE_BYTES);
  const plan = typeof Plan === "string" ? Plan.trim() : "";
  return /^[\w -]{1,64}$/.test(plan) ? plan.charAt(0).toUpperCase() + plan.slice(1).toLowerCase() : null;
}

const invalidKey = "Ollama Cloud API key invalid or expired.";
const unavailable = "Unable to fetch Ollama Cloud usage.";

/** Only an explicit dashboard request needs model activity or a plan label. */
export async function getOllamaUsage(apiKey, providerSpecificData, proxyOptions = null, { includeActivity = false } = {}) {
  if (!apiKey) return { message: "Ollama Cloud API key not available." };
  const headers = { Authorization: `Bearer ${apiKey}`, Accept: "application/json" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OLLAMA_USAGE_CONFIG.timeoutMs);
  const { signal } = controller;
  const read = url => fetchQuotaJson(url, { headers, signal }, proxyOptions);
  try {
    if (!includeActivity) {
      const { data, status } = await read(OLLAMA_USAGE_CONFIG.balanceUrl);
      if (!data) return { message: status === 401 || status === 403 ? invalidKey : unavailable };
      return { quotas: balanceQuotas(data) };
    }

    const history = await read(`${OLLAMA_USAGE_CONFIG.usageUrl}?range=7d&group_by=model`).catch(() => ({}));
    signal.throwIfAborted();
    if (history.status === 401 || history.status === 403) return { message: invalidKey };
    if (history.status === 429) return { message: "Ollama Cloud usage is rate limited. Try again later." };
    const legacy = {};
    for (const [key, name] of windows) {
      const window = history.data?.limits?.[key];
      const ratio = observation(window?.usage);
      if (ratio !== null && ratio <= 1) legacy[name] = percentageQuota(100 - ratio * 100, window.resets_at);
    }
    const hasLegacy = Object.keys(legacy).length > 0;
    const [plan, balance] = await Promise.all([
      readPlan(headers, signal, proxyOptions).catch(() => null),
      hasLegacy ? null : read(OLLAMA_USAGE_CONFIG.balanceUrl).catch(() => ({})),
    ]);
    const activity = activitySummary(history.data);
    const result = { plan: plan || "Ollama Cloud", quotas: hasLegacy ? legacy : balanceQuotas(balance?.data) };
    if (activity) result.activity = activity;
    if (Object.keys(result.quotas).length) return result;
    if (balance.status === 401 || balance.status === 403) return { message: invalidKey };
    if (balance.status === 429) result.message = "Ollama Cloud usage is rate limited. Try again later.";
    else if (!balance.data && ![404, 410].includes(balance.status)) result.message = unavailable;
    else result.message = "Ollama Cloud connected. No usage limits reported.";
    return result;
  } catch {
    return { message: unavailable };
  } finally {
    clearTimeout(timer);
  }
}
