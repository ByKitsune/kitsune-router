/**
 * Codex (OpenAI) usage handler
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { discardAccountResponse } from "../../utils/accountTransport.js";
import { UPSTREAM_QUOTA_MAX_RESPONSE_BYTES, UPSTREAM_QUOTA_TIMEOUT_MS } from "../../config/runtimeConfig.js";
import { U, fetchQuotaJson, parseResetTime, readQuotaJson, toFiniteNumber } from "./shared.js";

// Codex (OpenAI) API config
const CODEX_CONFIG = {
  usageUrl: U("codex").url,
  resetCreditsUrl: U("codex").resetCreditsUrl,
  resetCreditsConsumeUrl: U("codex").resetCreditsConsumeUrl,
};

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
    const { status, data } = await fetchQuotaJson(CODEX_CONFIG.usageUrl, {
      signal,
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Accept": "application/json",
        ...(accountId ? { "ChatGPT-Account-ID": accountId } : {}),
      },
    }, proxyOptions);

    if (!data) return { message: `Codex connected. Usage API temporarily unavailable (${status}).` };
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
  } catch {
    signal.throwIfAborted();
    throw new Error("Failed to fetch Codex usage.");
  }
}

const creditStatuses = new Set(["available", "redeemed", "expired", "revoked", "consumed", "unavailable"]);
const validId = value => typeof value === "string" && /^[\w-]{1,256}$/.test(value);

export function isCodexResetToken(value) {
  return typeof value === "string" && value !== "undefined" && value !== "null" && /^[\x21-\x7e]+$/.test(value);
}

// Match the execution account, including imported ChatGPT and legacy connections.
export function getCodexAccountId(data) {
  const id = data?.workspaceId || data?.chatgptAccountId || data?.accountId;
  if (id != null && !validId(id)) throw new Error("Invalid Codex workspace.");
  return id ?? null;
}

function creditTime(value) {
  // Never treat missing, local-time or calendar-normalized expiries as usable.
  // Eleven/twelve digits could be expired milliseconds mistaken for future seconds.
  if ((typeof value === "number" || typeof value === "string") && /^\d{10}(?:\d{3})?$/.test(value)) {
    return parseResetTime(Number(value));
  }
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/i.test(value)) return null;
  const iso = parseResetTime(value);
  return iso && new Date(value.slice(0, 10)).getUTCDate() === Number(value.slice(8, 10)) ? iso : null;
}

function normalizeCredit(credit) {
  const id = credit?.id ?? credit?.credit_id;
  let status = creditStatuses.has(credit?.status) ? credit.status : "unknown";
  if (status === "available" && [credit.usable_now, credit.usableNow, credit.usable, credit.available]
    .some(flag => flag != null && flag !== true)) status = "unavailable";
  return {
    id: validId(id) && (credit.credit_id == null || credit.credit_id === id) ? id : null,
    status,
    grantedAt: creditTime(credit?.granted_at ?? credit?.grantedAt),
    expiresAt: creditTime(credit?.expires_at ?? credit?.expiresAt),
  };
}

// Only an upstream HTTP authentication rejection permits an OAuth retry.
// Never promote a transport exception, credit expiry or provider prose to one.
export class CodexResetAuthError extends Error {
  constructor() {
    super("Codex reset credits API unavailable (401).");
  }
}

async function requestResetCredits(accessToken, proxyOptions, providerSpecificData, signal, redemption) {
  signal.throwIfAborted();
  if (!isCodexResetToken(accessToken)) {
    throw new Error("No valid Codex access token available.");
  }
  const accountId = getCodexAccountId(providerSpecificData);
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: "application/json",
    "OpenAI-Beta": "codex-1",
    originator: "codex_cli_rs",
    ...(accountId ? { "ChatGPT-Account-ID": accountId } : {}),
  };
  const url = redemption ? CODEX_CONFIG.resetCreditsConsumeUrl : CODEX_CONFIG.resetCreditsUrl;
  let response;
  try {
    if (redemption) headers["Content-Type"] = "application/json";
    response = await proxyAwareFetch(url, {
      method: redemption ? "POST" : "GET", headers, signal, redirect: "error", cache: "no-store",
      ...(redemption ? { body: JSON.stringify(redemption) } : {}),
    }, proxyOptions);
  } catch {
    signal.throwIfAborted();
    throw new Error("Provider quota request failed.");
  }

  const rejected = response.status === 401;
  if (signal.aborted || response.redirected || response.headers.has("content-range")) {
    discardAccountResponse(response);
    signal.throwIfAborted();
    throw new Error("Codex reset credits API unavailable.");
  }
  if (response.status !== 200 && !(redemption && rejected && response.body)) {
    discardAccountResponse(response);
    if (rejected) throw new CodexResetAuthError();
    if (redemption && [404, 409, 410].includes(response.status)) return { code: "no_credit" };
    throw new Error("Codex reset credits API unavailable.");
  }

  let data;
  try {
    data = await readQuotaJson(response, signal, UPSTREAM_QUOTA_MAX_RESPONSE_BYTES);
  } catch {
    signal.throwIfAborted();
    throw new Error("Provider quota request failed.");
  }
  if (accountId) {
    const mismatch = entry => [entry?.account_id, entry?.chatgpt_account_id, entry?.workspace_id]
      .some(id => id != null && id !== accountId);
    if (mismatch(data) || mismatch(data.credit) || (Array.isArray(data.credits) && data.credits.some(mismatch))) {
      throw new Error("Codex reset credit workspace mismatch.");
    }
  }
  if (rejected) {
    // Do not replay a contradictory or incomplete redemption receipt, even
    // if an intermediary labelled it 401.
    if (data.reset != null || data.windows_reset != null || data.credit != null || data.credit_id != null
        || (data.code != null && !["unauthorized", "invalid_token", "token_expired", "authentication_error"].includes(data.code))) {
      throw new Error("Unconfirmed Codex reset credit redemption.");
    }
    throw new CodexResetAuthError();
  }
  return data;
}

export async function getCodexRateLimitResetCredits(accessToken, proxyOptions = null, providerSpecificData = null,
  { signal = AbortSignal.timeout(UPSTREAM_QUOTA_TIMEOUT_MS) } = {}) {
  const data = await requestResetCredits(accessToken, proxyOptions, providerSpecificData, signal);
  if (!Array.isArray(data.credits) || data.error != null) throw new Error("Invalid Codex reset credit list.");
  const credits = data.credits.map(normalizeCredit);
  const count = data.available_count ?? data.availableCount;
  return {
    availableCount: count == null ? credits.reduce((n, credit) => n + Number(credit.status === "available"), 0)
      : Math.max(0, toFiniteNumber(count, 0)),
    credits,
  };
}

// Irreversible: never let upstream choose a credit, even for non-dashboard callers.
export async function consumeCodexRateLimitResetCredit(accessToken, redeemRequestId, proxyOptions, creditId,
  providerSpecificData = null, { signal = AbortSignal.timeout(UPSTREAM_QUOTA_TIMEOUT_MS) } = {}) {
  if (!validId(redeemRequestId) || !validId(creditId)) throw new Error("Explicit Codex redemption and credit IDs required.");
  const data = await requestResetCredits(accessToken, proxyOptions, providerSpecificData, signal, {
    redeem_request_id: redeemRequestId, credit_id: creditId,
  });
  if (["no_credit", "credit_expired", "credit_not_found", "credit_unavailable", "already_redeemed"].includes(data.code)) {
    return { ok: false, noCredit: true };
  }

  const credit = data.credit == null ? null : normalizeCredit(data.credit);
  const windowsReset = data.windows_reset ?? 0;
  if (data.error != null || data.reset === false || !Number.isSafeInteger(windowsReset) || windowsReset < 0
      || (data.code !== "reset" && !(data.code == null && windowsReset > 0))
      || (data.redeem_request_id != null && data.redeem_request_id !== redeemRequestId)
      || (data.credit_id != null && data.credit_id !== creditId) || (credit && credit.id !== creditId)) {
    throw new Error("Unconfirmed Codex reset credit redemption.");
  }
  return { ok: true, code: "reset", windowsReset, credit };
}
