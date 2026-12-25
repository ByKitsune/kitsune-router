/**
 * Codex (OpenAI) usage handler
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { discardAccountResponse } from "../../utils/accountTransport.js";
import { UPSTREAM_QUOTA_MAX_RESPONSE_BYTES, UPSTREAM_QUOTA_TIMEOUT_MS } from "../../config/runtimeConfig.js";
import { U, fetchQuotaJson, parseResetTime, readQuotaJson, toFiniteNumber } from "./shared.js";
import { createQuotaCooldown, createQuotaReader, quotaReadKey, quotaResetTime } from "./quotaRead.js";
import { classifyProviderAccess } from "../providerAccess.js";
import { MAX_UPSTREAM_ERROR_BYTES } from "../../utils/error.js";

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

const readDashboardUsage = createQuotaReader(60_000);
const dashboardCooldown = createQuotaCooldown(60_000);
const families = {
  review: ["code_review", "codex_review", "review"],
  spark: ["gpt-5.3-codex-spark", "gpt_5_3_codex_spark", "spark"],
};

function formatCodexWindow(window) {
  const used = window?.used_percent ?? window?.percent_used;
  const reset = window?.reset_at ?? window?.resets_at ?? window?.resetAt;
  const resetAt = quotaResetTime(reset);
  if (!Number.isFinite(used) || used < 0 || used > 100 || (reset != null && !resetAt)
    || (window.percent_used != null && window.percent_used !== used)
    || (window.resets_at != null && window.resets_at !== reset)
    || (window.resetAt != null && window.resetAt !== reset)) return null;
  return { used, total: 100, remaining: 100 - used, resetAt, unlimited: false };
}

function codexWindowKind(window, fallback) {
  const seconds = window?.limit_window_seconds;
  if (seconds == null) return fallback;
  // A weekly-only plan can report its seven-day limit as primary.
  return seconds === 604800 ? "weekly" : seconds === 18000 ? "session" : null;
}

function appendCodexQuotaWindows(quotas, prefix, snapshot, strict) {
  const rateLimit = getCodexRateLimitBody(snapshot);
  if (!rateLimit) return;
  const denied = (rateLimit.allowed != null && rateLimit.allowed !== true)
    || (rateLimit.limit_reached != null && rateLimit.limit_reached !== false);
  for (const [position, fallback] of [["primary", "session"], ["secondary", "weekly"]]) {
    const canonical = `${position}_window`;
    const window = rateLimit[canonical] ?? rateLimit[position] ?? snapshot[canonical] ?? snapshot[position];
    if (window == null) continue;
    const kind = codexWindowKind(window, fallback);
    const key = prefix ? `${prefix}_${kind || fallback}` : kind || fallback;
    const duplicate = (rateLimit[canonical] != null && rateLimit[position] != null)
      || (snapshot !== rateLimit && (snapshot[canonical] != null || snapshot[position] != null));
    quotas[key] = !kind || duplicate || Object.hasOwn(quotas, key) || (strict && denied) ? null : formatCodexWindow(window);
  }
}

// Use exact family identities. A feature called "preview" is not code review.
// Conflicting reports for the same family do not establish any headroom.
function familyLimits(data, family) {
  const ids = families[family];
  const sources = family === "review" ? [data.code_review_rate_limit, data.review_rate_limit]
    : [data.spark_rate_limit, data.gpt_5_3_codex_spark_rate_limit];
  const byId = data.rate_limits_by_limit_id;
  for (const id of ids) if (byId?.[id] != null) sources.push(byId[id]);
  if (Array.isArray(data.additional_rate_limits)) {
    for (const item of data.additional_rate_limits) {
      if ([item?.limit_name, item?.metered_feature, item?.id].some(id =>
        typeof id === "string" && ids.includes(id.toLowerCase()))) sources.push(item);
    }
  }
  return sources.filter(limit => limit != null);
}

// Recovery is stricter than display. It requires an explicit, unambiguous
// allowance with a current seconds-based reset on every reported window.
function confirmsCodexAllowance(limit, accountId, now) {
  if (limit?.allowed !== true || limit.limit_reached !== false || limit.error != null
    || [limit.account_id, limit.chatgpt_account_id, limit.workspace_id].some(id => id != null && id !== accountId)
    || limit.primary != null || limit.secondary != null || limit.rate_limit != null) return false;
  const seen = new Set();
  for (const [window, fallback] of [[limit.primary_window, "session"], [limit.secondary_window, "weekly"]]) {
    if (window == null) continue;
    const kind = codexWindowKind(window, fallback);
    if (!kind || seen.has(kind) || !Number.isInteger(window.used_percent)
      || window.used_percent < 0 || window.used_percent >= 100
      || !Number.isInteger(window.reset_at) || window.reset_at < 1e9 || window.reset_at >= 1e10 || window.reset_at * 1000 <= now
      || window.percent_used != null || window.resets_at != null || window.resetAt != null) return false;
    seen.add(kind);
  }
  return seen.size > 0;
}

function codexQuotaRecoveryEvidence(data, accountId, limits, now = Date.now()) {
  if ((data.spend_control != null && data.spend_control.reached !== false)
    || data.rate_limits != null || data.rate_limits_by_limit_id?.codex != null || data.model_usage != null
    || (data.additional_rate_limits != null && !Array.isArray(data.additional_rate_limits))
    || !confirmsCodexAllowance(data.rate_limit, accountId, now)) return null;
  const confirmed = ["normal"];
  for (const family of Object.keys(families)) {
    const [source] = limits[family];
    if (limits[family].length !== 1) continue;
    const named = family === "review" ? data.code_review_rate_limit : data.spark_rate_limit;
    const additional = data.additional_rate_limits?.includes(source) &&
      [source.limit_name, source.metered_feature].some(id => typeof id === "string" && families[family].includes(id.toLowerCase()));
    const limit = named === source ? source : additional ? source.rate_limit : null;
    if (!limit || limits[family === "review" ? "spark" : "review"].includes(source)
      || source.allowed === false || source.limit_reached === true
      || [source.account_id, source.chatgpt_account_id, source.workspace_id].some(id => id != null && id !== accountId)) continue;
    if (confirmsCodexAllowance(limit, accountId, now)) confirmed.push(family);
  }
  return { accountId, families: confirmed };
}

export async function getCodexUsage(accessToken, proxyOptions = null, options = {}) {
  options?.signal?.throwIfAborted();
  if (!isCodexResetToken(accessToken)) return {};
  const recoveryAccountId = options?.recoveryAccountId;
  const accountId = recoveryAccountId ?? options?.accountId ?? getCodexAccountId(options?.providerSpecificData);
  if (accountId != null && !validId(accountId)) return {};
  const strict = options?.strict === true || !!recoveryAccountId || (options?.force === true && !options.dashboard);
  if (options?.dashboard && !strict) {
    const key = quotaReadKey(accessToken, proxyOptions, accountId);
    if (dashboardCooldown.active(key)) return { httpStatus: 429, message: "Codex usage checks are rate limited." };
    return readDashboardUsage(key, options, (signal, owns) =>
      fetchCodexUsage(accessToken, proxyOptions, signal, accountId, false, null, retryAfter => {
        if (owns()) dashboardCooldown.start(key, retryAfter);
      }));
  }
  const deadline = AbortSignal.timeout(UPSTREAM_QUOTA_TIMEOUT_MS);
  const signal = options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  return fetchCodexUsage(accessToken, proxyOptions, signal, accountId, strict, recoveryAccountId);
}

async function fetchCodexUsage(accessToken, proxyOptions, signal, accountId, strict, recoveryAccountId, onThrottle) {
  try {
    const { status, data, authError, retryAfter } = await fetchQuotaJson(CODEX_CONFIG.usageUrl, {
      signal,
      authErrorMaxBytes: MAX_UPSTREAM_ERROR_BYTES,
      includeRetryAfter: !!onThrottle,
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Accept": "application/json",
        ...(accountId ? { "ChatGPT-Account-ID": accountId } : {}),
      },
    }, proxyOptions);

    const document = data ?? authError;
    if (accountId && document && [document.account_id, document.chatgpt_account_id, document.workspace_id]
      .some(id => id != null && id !== accountId)) return {};
    if (status !== 200 || !data || data.error != null || data.success === false) {
      if (status === 429) onThrottle?.(retryAfter);
      const decision = classifyProviderAccess("codex", status, document);
      if (decision) return { ...decision, httpStatus: decision.status };
      return { httpStatus: status, message: "Codex usage is unavailable." };
    }
    if (strict && data.spend_control != null && data.spend_control.reached !== false) return {};
    const normal = [data.rate_limit, data.rate_limits, data.rate_limits_by_limit_id?.codex].filter(limit => limit != null);
    const limits = { review: familyLimits(data, "review"), spark: familyLimits(data, "spark") };
    const quotas = {};
    const reached = items => {
      if (items.length !== 1) return null;
      const flag = getCodexRateLimitBody(items[0])?.limit_reached;
      return typeof flag === "boolean" ? flag : null;
    };
    if (normal.length === 1) appendCodexQuotaWindows(quotas, "", normal[0], strict);
    else if (normal.length > 1) quotas.session = quotas.weekly = null;
    for (const [family, sources] of Object.entries(limits)) {
      if (sources.length === 1) appendCodexQuotaWindows(quotas, family, sources[0], strict);
      else if (sources.length > 1) quotas[`${family}_session`] = quotas[`${family}_weekly`] = null;
    }
    const count = data.rate_limit_reset_credits?.available_count;
    return {
      plan: data.plan_type || data.summary?.plan || "unknown",
      limitReached: reached(normal),
      reviewLimitReached: reached(limits.review),
      sparkLimitReached: reached(limits.spark),
      resetCredits: { availableCount: Number.isSafeInteger(count) && count >= 0 ? count : null },
      quotas,
      ...(recoveryAccountId ? { recoveryEvidence: codexQuotaRecoveryEvidence(data, recoveryAccountId, limits) } : {}),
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
