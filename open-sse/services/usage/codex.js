/**
 * Codex (OpenAI) usage handler
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { UPSTREAM_QUOTA_TIMEOUT_MS } from "../../config/runtimeConfig.js";
import { U, parseResetTime, toFiniteNumber } from "./shared.js";

// Codex (OpenAI) API config
const CODEX_CONFIG = {
  usageUrl: U("codex").url,
  resetCreditsUrl: U("codex").resetCreditsUrl,
  resetCreditsConsumeUrl: U("codex").resetCreditsConsumeUrl,
};

function toIsoDate(value) {
  if (!value) return null;
  const date = value instanceof Date
    ? value
    : new Date(typeof value === "number" && value < 1e12 ? value * 1000 : value);
  const time = date.getTime();
  return Number.isFinite(time) ? date.toISOString() : null;
}

function getCodexAccountId(providerSpecificData) {
  return providerSpecificData?.workspaceId || providerSpecificData?.accountId || providerSpecificData?.chatgptAccountId || null;
}

function getCodexRateLimitBody(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
  return snapshot.rate_limit && typeof snapshot.rate_limit === "object"
    ? snapshot.rate_limit
    : snapshot;
}

function formatCodexWindow(window, strict) {
  const percent = toFiniteNumber(window?.used_percent ?? window?.percent_used, null);
  const reset = window?.reset_at ?? window?.resets_at ?? window?.resetAt ?? null;
  const resetAt = parseResetTime(reset);
  if (strict && (percent == null || percent < 0 || percent > 100 || (reset != null && !resetAt))) return null;
  const used = Math.max(0, Math.min(100, percent ?? 0));
  return {
    used,
    total: 100,
    remaining: Math.max(0, 100 - used),
    resetAt,
    unlimited: false,
  };
}

function appendCodexQuotaWindows(quotas, prefix, snapshot, strict) {
  const rateLimit = getCodexRateLimitBody(snapshot);
  if (!rateLimit) return false;

  const primary = rateLimit.primary_window || rateLimit.primary || snapshot.primary_window || snapshot.primary;
  const secondary = rateLimit.secondary_window || rateLimit.secondary || snapshot.secondary_window || snapshot.secondary;
  let added = false;

  for (const [window, fallback] of [[primary, "session"], [secondary, "weekly"]]) {
    if (!window) continue;
    // A weekly-only plan can report its seven-day limit as primary.
    const seconds = window.limit_window_seconds;
    const kind = seconds === 604800 ? "weekly" : seconds === 18000 ? "session" : fallback;
    const key = prefix ? `${prefix}_${kind}` : kind;
    const ambiguous = seconds != null && ![604800, 18000].includes(seconds);
    quotas[key] = strict && (ambiguous || Object.hasOwn(quotas, key)) ? null : formatCodexWindow(window, strict);
    added = true;
  }

  return added;
}

function getCodexReviewRateLimit(data) {
  if (data.code_review_rate_limit || data.review_rate_limit) {
    return data.code_review_rate_limit || data.review_rate_limit;
  }

  const byLimitId = data.rate_limits_by_limit_id;
  if (byLimitId && typeof byLimitId === "object" && !Array.isArray(byLimitId)) {
    return byLimitId.code_review || byLimitId.codex_review || byLimitId.review || null;
  }

  const additional = Array.isArray(data.additional_rate_limits) ? data.additional_rate_limits : [];
  return additional.find((entry) => {
    const id = String(entry?.limit_name || entry?.metered_feature || entry?.id || "").toLowerCase();
    return id === "code_review" || id === "codex_review" || id === "review" || id.includes("review");
  }) || null;
}

function getCodexSparkRateLimit(data) {
  if (data.spark_rate_limit || data.gpt_5_3_codex_spark_rate_limit) {
    return data.spark_rate_limit || data.gpt_5_3_codex_spark_rate_limit;
  }

  const byLimitId = data.rate_limits_by_limit_id;
  if (byLimitId && typeof byLimitId === "object" && !Array.isArray(byLimitId)) {
    return byLimitId["gpt-5.3-codex-spark"] || byLimitId.gpt_5_3_codex_spark || byLimitId.spark || null;
  }

  const additional = Array.isArray(data.additional_rate_limits) ? data.additional_rate_limits : [];
  return additional.find((entry) => {
    const id = String(entry?.limit_name || entry?.metered_feature || entry?.id || "").toLowerCase();
    return id.includes("spark") || id.includes("5.3-codex-spark");
  }) || null;
}

// Only the official usage schema can prove availability for recovery. The
// dashboard's permissive aliases and inferred defaults are display data.
function confirmsCodexAllowance(rateLimit, now) {
  if (rateLimit?.allowed !== true || rateLimit.limit_reached !== false) return false;
  const windows = [rateLimit.primary_window, rateLimit.secondary_window].filter(window => window != null);
  return windows.length > 0 && windows.every(window =>
    Number.isInteger(window?.used_percent) && window.used_percent >= 0 && window.used_percent < 100
    && Number.isSafeInteger(window.reset_at) && window.reset_at * 1000 > now);
}

function codexQuotaRecoveryEvidence(data, accountId, now = Date.now()) {
  if ([data.account_id, data.chatgpt_account_id].some(id => id != null && id !== accountId)
    || data.spend_control?.reached === true || !confirmsCodexAllowance(data.rate_limit, now)) return null;
  const families = ["normal"];
  for (const [family, ids] of [["review", ["code_review", "codex_review", "review"]], ["spark", ["gpt-5.3-codex-spark", "gpt_5_3_codex_spark", "spark"]]]) {
    const limits = Array.isArray(data.additional_rate_limits) ? data.additional_rate_limits : [];
    const matching = limits.filter(entry => [entry?.limit_name, entry?.metered_feature].some(id =>
      typeof id === "string" && ids.includes(id.toLowerCase())));
    const named = family === "review" ? data.code_review_rate_limit : data.spark_rate_limit;
    const applicable = [named, ...matching.map(entry => entry.rate_limit)].filter(limit => limit != null);
    if (applicable.length && matching.every(entry => entry.rate_limit != null)
      && applicable.every(limit => confirmsCodexAllowance(limit, now))) families.push(family);
  }
  return { accountId, families };
}

export async function getCodexUsage(accessToken, proxyOptions = null, options = {}) {
  const signal = options?.signal ?? AbortSignal.timeout(UPSTREAM_QUOTA_TIMEOUT_MS);
  const recoveryAccountId = options?.recoveryAccountId;
  const strict = options?.force === true;
  const accountId = recoveryAccountId || (strict && options.accountId);
  if (accountId && (typeof accountId !== "string" || !/^[\w-]{1,256}$/.test(accountId))) return {};
  try {
    const response = await proxyAwareFetch(CODEX_CONFIG.usageUrl, {
      method: "GET",
      signal,
      ...(recoveryAccountId || strict ? { redirect: "error" } : {}),
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Accept": "application/json",
        ...(accountId ? { "ChatGPT-Account-ID": accountId } : {}),
      },
    }, proxyOptions);

    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return { message: `Codex connected. Usage API temporarily unavailable (${response.status}).` };
    }

    const data = await response.json();
    signal.throwIfAborted();
    if (strict && accountId && [data.account_id, data.chatgpt_account_id].some(id => id != null && id !== accountId)) return {};
    const normalRateLimit = data.rate_limit || data.rate_limits || data.rate_limits_by_limit_id?.codex || {};
    const reviewRateLimit = getCodexReviewRateLimit(data);
    const sparkRateLimit = getCodexSparkRateLimit(data);
    const availableResetCredits = Math.max(0, toFiniteNumber(data.rate_limit_reset_credits?.available_count, 0));
    const quotas = {};

    appendCodexQuotaWindows(quotas, "", normalRateLimit, strict);
    appendCodexQuotaWindows(quotas, "review", reviewRateLimit, strict);
    appendCodexQuotaWindows(quotas, "spark", sparkRateLimit, strict);

    return {
      plan: data.plan_type || data.summary?.plan || "unknown",
      limitReached: getCodexRateLimitBody(normalRateLimit)?.limit_reached || false,
      reviewLimitReached: getCodexRateLimitBody(reviewRateLimit)?.limit_reached || false,
      sparkLimitReached: getCodexRateLimitBody(sparkRateLimit)?.limit_reached || false,
      resetCredits: { availableCount: availableResetCredits },
      quotas,
      ...(recoveryAccountId ? { recoveryEvidence: codexQuotaRecoveryEvidence(data, recoveryAccountId) } : {}),
    };
  } catch (error) {
    throw new Error(`Failed to fetch Codex usage: ${error.message}`);
  }
}

export async function getCodexRateLimitResetCredits(accessToken, proxyOptions = null, providerSpecificData = null) {
  if (!accessToken) {
    throw new Error("No Codex access token available. Please re-authorize the connection.");
  }

  const accountId = getCodexAccountId(providerSpecificData);
  const headers = {
    "Authorization": `Bearer ${accessToken}`,
    "Accept": "application/json",
    "OpenAI-Beta": "codex-1",
    "originator": "codex_cli_rs",
  };
  if (accountId) headers["ChatGPT-Account-ID"] = accountId;

  const response = await proxyAwareFetch(CODEX_CONFIG.resetCreditsUrl, {
    method: "GET",
    headers,
  }, proxyOptions);

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    const message = data?.message || data?.error || data?.detail || `Codex reset credits API unavailable (${response.status}).`;
    throw new Error(message);
  }

  const credits = Array.isArray(data?.credits) ? data.credits : [];
  return {
    availableCount: Math.max(0, toFiniteNumber(data?.available_count ?? data?.availableCount, 0)),
    credits: credits.map((credit) => ({
      id: credit?.id ?? credit?.credit_id ?? null,
      status: String(credit?.status || "unknown"),
      grantedAt: toIsoDate(credit?.granted_at ?? credit?.grantedAt),
      expiresAt: toIsoDate(credit?.expires_at ?? credit?.expiresAt),
    })),
  };
}

// Consume one Codex rate-limit reset credit (irreversible, spends 1 credit)
export async function consumeCodexRateLimitResetCredit(accessToken, redeemRequestId, proxyOptions = null, creditId = null) {
  if (!accessToken) {
    throw new Error("No Codex access token available. Please re-authorize the connection.");
  }
  if (!redeemRequestId || typeof redeemRequestId !== "string") {
    throw new Error("A redeem request id is required to consume a Codex reset credit.");
  }

  let response;
  let data = null;
  try {
    response = await proxyAwareFetch(CODEX_CONFIG.resetCreditsConsumeUrl, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Accept": "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(creditId
        ? { redeem_request_id: redeemRequestId, credit_id: creditId }
        : { redeem_request_id: redeemRequestId }),
    }, proxyOptions);

    const text = await response.text();
    data = text ? JSON.parse(text) : null;
  } catch (error) {
    throw new Error(`Failed to consume Codex reset credit: ${error.message}`);
  }

  const code = data?.code || null;
  const windowsReset = toFiniteNumber(data?.windows_reset, 0);
  const success = response.ok && (code === "reset" || windowsReset > 0);

  return {
    ok: success,
    noCredit: response.ok && code === "no_credit",
    status: response.status,
    code,
    windowsReset,
    message: data?.message || null,
    raw: data,
  };
}
