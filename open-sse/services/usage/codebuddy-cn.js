import { CODEBUDDY_CN, CODEBUDDY_INTL, isCodeBuddyChannelDenial } from "../../config/codebuddy.js";
import { UPSTREAM_QUOTA_MAX_RESPONSE_BYTES, UPSTREAM_QUOTA_TIMEOUT_MS } from "../../config/runtimeConfig.js";
import { PROVIDERS } from "../../providers/index.js";
import { discardAccountResponse, fetchWithAccountPolicy } from "../../utils/accountTransport.js";
import { redactClientDiagnostic } from "../../utils/clientErrors.js";
import { refreshPolicy, validToken } from "../tokenRefresh/grant.js";
import { quotaAmount } from "./observation.js";
import { quotaResetTime } from "./quotaRead.js";
import { U, readQuotaJson } from "./shared.js";

// Tencent returns epoch seconds, milliseconds or explicit-zone dates. Compare
// cycle and resource deadlines in the same units, independent of host TZ.
function instant(value) {
  const time = quotaResetTime(value);
  return time ? Date.parse(time) : null;
}

function amount(precise, plain) {
  return quotaAmount(precise) ?? quotaAmount(plain);
}

function cadence(start, end) {
  if (!start) return "Cycle";
  const days = (end - start) / 86400000;
  if (days <= 1.5) return "Daily";
  if (days <= 10) return "Weekly";
  return days >= 27 && days <= 32 ? "Monthly" : "Cycle";
}

function packageLabel(account, token) {
  for (const name of [account.PackageName, account.SubProductName]) {
    if (typeof name !== "string" || name.length > 128 || name.includes(token)) continue;
    const label = name.trim();
    if (label && label === redactClientDiagnostic(label)) return label;
  }
  return null;
}

function creditPackages(accounts, region, token) {
  const now = Date.now();
  const packages = [];
  for (const account of accounts) {
    if (!account || typeof account !== "object" || Array.isArray(account)) continue;
    const start = instant(account.CycleStartTime);
    const end = instant(account.CycleEndTime);
    const validFrom = instant(account.DeductionStartTime);
    const expiry = instant(account.DeductionEndTime);
    if ((account.CycleStartTime != null && start === null) || (account.CycleEndTime != null && end === null)
        || (account.DeductionStartTime != null && validFrom === null) || (account.DeductionEndTime != null && expiry === null)) continue;
    // A past cycle does not describe the new allowance, even if the account
    // remains valid. A future cycle isn't spendable yet either.
    if (start > now || validFrom > now || (end !== null && end <= now) || (expiry !== null && expiry <= now)) continue;
    // Refills use *cycle* counters. When the current cycle ends with the
    // resource, no refill is promised; display its actual final expiry.
    const recurring = end !== null && expiry !== null && end < expiry;
    const used = recurring ? amount(account.CycleCapacityUsedPrecise, account.CycleCapacityUsed)
      : amount(account.CapacityUsedPrecise, account.CapacityUsed);
    const total = recurring ? amount(account.CycleCapacitySizePrecise, account.CycleCapacitySize)
      : amount(account.CapacitySizePrecise, account.CapacitySize);
    if (used === null && total === null) continue;
    packages.push({ account, recurring, used, total, start, deadline: recurring ? end : expiry ?? end });
  }
  if (!packages.length) return { message: `${region}: no current credit package data available.` };
  packages.sort((a, b) => Number(b.recurring) - Number(a.recurring) || (a.deadline ?? Infinity) - (b.deadline ?? Infinity));
  const quotas = {};
  const counts = {};
  for (const { recurring, used, total, start, deadline } of packages) {
    const base = recurring ? cadence(start, deadline) : "Bonus Pack";
    const count = counts[base] = (counts[base] || 0) + 1;
    const label = recurring && count === 1 ? base : `${base} ${count}`;
    quotas[label] = { used, total, resetAt: deadline === null ? null : new Date(deadline).toISOString(), unlimited: false, recurring };
  }
  return { plan: packageLabel(packages[0].account, token) || region, quotas };
}

async function getCodeBuddyUsage(provider, accessToken, apiKey, providerSpecificData, proxyOptions, { signal: callerSignal, authType }) {
  callerSignal?.throwIfAborted();
  const region = provider === CODEBUDDY_CN ? "CodeBuddy CN" : "CodeBuddy Intl";
  // API keys are verified via /v3/config, not the personal billing endpoint.
  if (apiKey || authType === "api_key" || authType === "apikey" || (typeof accessToken === "string" && accessToken.startsWith("ck_"))) {
    return { message: `${region} personal credit packages require an OAuth connection.` };
  }
  if (!validToken(accessToken)) return { message: `${region} credential not available.` };
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), UPSTREAM_QUOTA_TIMEOUT_MS);
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeout.signal]) : timeout.signal;
  const unavailable = { message: `Unable to load ${region} credit packages.` };
  try {
    const response = await fetchWithAccountPolicy(U(provider).url, {
      method: "POST", body: "{}", signal, cache: "no-store",
      headers: { ...PROVIDERS[provider].headers, Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json", Accept: "application/json" },
    }, refreshPolicy({ providerSpecificData }, proxyOptions));
    if (response.status !== 200 || response.redirected) {
      discardAccountResponse(response);
      if (response.status === 401) return { message: `${region} authorization expired.` };
      if (response.status === 403) return { message: `${region} credit package access was denied.` };
      return { message: `${region} quota API error (${response.status}).` };
    }
    const json = await readQuotaJson(response, signal, UPSTREAM_QUOTA_MAX_RESPONSE_BYTES);
    if (isCodeBuddyChannelDenial(json.code)) return { message: `${region} rejected channel verification (11128).` };
    const result = json.data?.Response;
    const accounts = result?.Data?.Accounts;
    if (json.code !== 0 || json.error || json.success === false || result?.Error || !Array.isArray(accounts)) return unavailable;
    if (!accounts.length) return { message: `${region} connected. No credit package found.` };
    return creditPackages(accounts, region, accessToken);
  } catch {
    callerSignal?.throwIfAborted();
    // Transport and parser exceptions can contain secrets and private payloads.
    return unavailable;
  } finally {
    clearTimeout(timer);
  }
}

export function getCodeBuddyCnUsage(accessToken, apiKey, providerSpecificData, proxyOptions = null, options = {}) {
  return getCodeBuddyUsage(CODEBUDDY_CN, accessToken, apiKey, providerSpecificData, proxyOptions, options);
}

export function getCodeBuddyIntlUsage(accessToken, apiKey, providerSpecificData, proxyOptions = null, options = {}) {
  return getCodeBuddyUsage(CODEBUDDY_INTL, accessToken, apiKey, providerSpecificData, proxyOptions, options);
}
