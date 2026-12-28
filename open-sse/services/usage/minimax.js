import { validToken } from "../tokenRefresh/grant.js";
import { quotaAmount, quotaSignal, readQuotaSnapshot } from "./observation.js";
import { quotaResetTime } from "./quotaRead.js";
import { U } from "./shared.js";

function formatQuotaName(model, token) {
  const name = model?.model_name ?? model?.modelName;
  if (!name) return "MiniMax";
  if (typeof name !== "string" || !/^[\w .+*-]{1,96}$/.test(name) || name.includes(token)) return null;
  if (name === "MiniMax-M*" || name === "general") return "M-series";
  return name.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim()
    .replace(/\b\w/g, ch => ch.toUpperCase()).replace(/\bTo\b/g, "to")
    .replace(/\bTts\b/g, "TTS").replace(/\bHd\b/g, "HD");
}

function quotaWindow(model, weekly, countMeansRemaining, now) {
  const total = quotaAmount(weekly ? model.current_weekly_total_count ?? model.currentWeeklyTotalCount
    : model.current_interval_total_count ?? model.currentIntervalTotalCount);
  const count = quotaAmount(weekly ? model.current_weekly_usage_count ?? model.currentWeeklyUsageCount
    : model.current_interval_usage_count ?? model.currentIntervalUsageCount);
  const percent = quotaAmount(weekly ? model.current_weekly_remaining_percent ?? model.currentWeeklyRemainingPercent
    : model.current_interval_remaining_percent ?? model.currentIntervalRemainingPercent);
  const measured = percent !== null && percent <= 100;
  if (!(total > 0) && !measured) return null;

  const end = weekly ? model.weekly_end_time ?? model.weeklyEndTime : model.end_time ?? model.endTime;
  const remainsMs = quotaAmount(weekly ? model.weekly_remains_time ?? model.weeklyRemainsTime : model.remains_time ?? model.remainsTime);
  let resetAt = quotaResetTime(end);
  if (!resetAt && remainsMs > 0 && remainsMs <= 8.64e15 - now) resetAt = new Date(now + remainsMs).toISOString();
  if (!resetAt && end != null && end !== 0 && end !== "0") return null;

  // M-series percentage-only buckets use zero as a placeholder for count
  // fields. Retain fractional observations, including a real remaining zero.
  if (!(total > 0)) return { used: 100 - percent, total: 100, remaining: percent, remainingPercentage: percent, resetAt, unlimited: false };
  // The two endpoints use opposite meanings for *_usage_count. Absence is
  // neither an untouched token plan nor an exhausted coding plan.
  const known = count !== null && (!countMeansRemaining || count <= total);
  const used = known ? (countMeansRemaining ? total - count : count) : null;
  const remaining = known ? (countMeansRemaining ? count : Math.max(0, total - count)) : null;
  const remainingPercentage = measured ? percent : known ? remaining / total * 100 : null;
  return { used, total, remaining, remainingPercentage, resetAt, unlimited: false };
}

export async function getMiniMaxUsage(apiKey, provider, proxyOptions = null, { signal: callerSignal } = {}) {
  if (!validToken(apiKey)) return { message: "MiniMax API key not available." };
  const unavailable = { message: "Unable to fetch MiniMax usage." };
  if (provider !== "minimax" && provider !== "minimax-cn") return unavailable;
  const signal = quotaSignal(callerSignal);
  try {
    for (const url of U(provider).urls) {
      const { status, data } = await readQuotaSnapshot(url, {
        Authorization: `Bearer ${apiKey}`, Accept: "application/json", "Content-Type": "application/json",
      }, proxyOptions, signal);
      const base = data?.base_resp ?? data?.baseResp;
      const code = base?.status_code ?? base?.statusCode;
      if (status === 401 || code === 1004 || code === "1004") {
        return { message: "MiniMax API key invalid or inactive. Use an active Token/Coding Plan key." };
      }
      // Only documented regional alternatives, never following a redirect,
      // trying another host after a denial, or matching arbitrary plan prose.
      if (status === 404 || status === 405 || status >= 500) continue;
      if (status !== 200) return { message: `MiniMax usage endpoint error (${status}).` };
      if (!data || (base != null && code !== 0 && code !== "0")) return unavailable;
      const models = data.model_remains ?? data.modelRemains;
      if (!Array.isArray(models)) return unavailable;
      const countMeansRemaining = url.includes("/coding_plan/remains");
      const now = Date.now();
      const quotas = {};
      for (const model of models) {
        if (!model || typeof model !== "object") continue;
        const name = formatQuotaName(model, apiKey);
        if (!name) continue;
        const session = quotaWindow(model, false, countMeansRemaining, now);
        const week = quotaWindow(model, true, countMeansRemaining, now);
        if (session) quotas[`${name} (5h)`] = session;
        if (week) quotas[`${name} (7d)`] = week;
      }
      return Object.keys(quotas).length ? { quotas } : { message: "MiniMax connected. No quota data was returned." };
    }
    return unavailable;
  } catch {
    callerSignal?.throwIfAborted();
    return unavailable;
  }
}
