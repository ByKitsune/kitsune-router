import { UPSTREAM_QUOTA_MAX_RESPONSE_BYTES, UPSTREAM_QUOTA_TIMEOUT_MS } from "../../config/runtimeConfig.js";
import { discardAccountResponse, fetchWithAccountPolicy } from "../../utils/accountTransport.js";
import { readMediaBody } from "../../utils/mediaBody.js";
import { refreshPolicy, validToken } from "../tokenRefresh/grant.js";
import { quotaAmount, quotaSignal, readQuotaSnapshot } from "./observation.js";
import { quotaResetTime } from "./quotaRead.js";
import { U } from "./shared.js";
import {
  GROK_CLI_CLIENT_IDENTIFIER,
  GROK_CLI_USER_AGENT,
  GROK_CLI_VERSION,
} from "../../config/clientVersions.js";
import { decodeGrokCreditsFrame } from "./grokCliQuotaFrame.js";

const USAGE = U("grok-cli");
const GRPC_CREDITS_URL = "https://grok.com/grok_api_v2.GrokBuildBilling/GetGrokCreditsConfig";
const GRPC_WEB_EMPTY_REQUEST_FRAME = Buffer.from([0, 0, 0, 0, 0]);

function amount(value) {
  return quotaAmount(value?.val ?? value);
}

function buildGrokCliHeaders(accessToken, data) {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: "application/json",
    "User-Agent": GROK_CLI_USER_AGENT,
    "x-xai-token-auth": "xai-grok-cli",
    "x-grok-client-identifier": GROK_CLI_CLIENT_IDENTIFIER,
    "x-grok-client-version": GROK_CLI_VERSION,
    "x-grok-client-mode": "headless",
  };
  const userId = data?.userId || data?.principalId;
  if (data?.email) headers["x-email"] = data.email;
  if (userId) headers["x-userid"] = userId;
  return headers;
}

// Display only, never evidence of subscription access.
function planFromAccessToken(accessToken) {
  try {
    const { tier } = JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url"));
    const labels = ["Free", "SuperGrok", "X Basic", "X Premium", "X Premium Plus", "SuperGrok Heavy", "SuperGrok Lite"];
    return Number.isInteger(tier) ? labels[tier] : null;
  } catch {
    return null;
  }
}

function quota(used, total, resetAt) {
  const remainingPercentage = used === null ? null : Math.max(0, total - used) / total * 100;
  return { used, total, remainingPercentage, resetAt, unlimited: false };
}

/** Map protobuf-JSON billing observations, not unverified token claims. */
export function parseGrokCliBilling(billing, user = null) {
  const root = billing || {};
  const config = root.config || root;
  const deadline = config.billingPeriodEnd ?? config.billing_period_end ?? config.currentPeriod?.end
    ?? config.resetAt ?? config.resetsAt ?? config.periodEnd ?? root.billingPeriodEnd ?? root.billing_period_end
    ?? root.resetAt ?? root.resetsAt ?? root.periodEnd;
  const periodEnd = quotaResetTime(deadline);
  const validPeriod = deadline == null || periodEnd !== null;
  const raw = user?.subscriptionTier ?? user?.subscription_tier ?? user?.subscription?.tier
    ?? config.subscriptionTier ?? config.subscription_tier;
  const tier = typeof raw === "string" && /^[\w +.-]{1,64}$/.test(raw) ? raw.trim() : "";
  const subscriptionAccess = Boolean(tier) && !/^(free|none|null)$/i.test(tier);
  const plan = tier ? tier.replace(/[_-]+/g, " ").replace(/\b\w/g, c => c.toUpperCase())
    : user?.hasGrokCodeAccess === true ? "Grok Code" : "Grok Build";
  const quotas = {};
  const monthly = amount(config.monthlyLimit ?? config.monthly_limit ?? root.monthlyLimit ?? root.monthly_limit);
  if (validPeriod && monthly > 0) {
    const used = amount(config.includedUsed ?? config.included_used ?? root.includedUsed ?? root.included_used
      ?? config.totalUsed ?? config.total_used ?? root.totalUsed ?? root.total_used);
    quotas["Monthly included"] = quota(used, monthly, periodEnd);
  }
  const cap = amount(config.onDemandCap ?? root.onDemandCap);
  const spent = amount(config.onDemandUsed ?? root.onDemandUsed);
  // A spending cap of zero says nothing about included allocation. It is
  // neither a synthetic 1/1 exhausted quota nor an unlimited subscription.
  if (validPeriod && cap > 0) quotas["On-demand"] = quota(spent, cap, periodEnd);
  const prepaid = amount(config.prepaidBalance ?? root.prepaidBalance);
  if (prepaid > 0) quotas.Prepaid = { balance: prepaid, unit: "credits", isCreditBalance: true };
  // productUsage is a breakdown of this shared pool, not independent bars.
  const percent = amount(config.creditUsagePercent ?? config.credit_usage_percent ?? root.creditUsagePercent);
  const weekEnd = config.currentPeriod?.end ?? deadline;
  const weeklyReset = quotaResetTime(weekEnd);
  if (percent !== null && percent <= 100 && (weekEnd == null || weeklyReset)) {
    quotas["Weekly SuperGrok"] = quota(percent, 100, weeklyReset);
  }
  for (const bag of [root.credits, root.creditBalance, root.usage, config.credits, config.includedCredits, config.subscriptionCredits]) {
    if (!bag || typeof bag !== "object" || Array.isArray(bag)) continue;
    const total = amount(bag.total ?? bag.limit ?? bag.cap ?? bag.allocation ?? bag.amount);
    const remaining = amount(bag.remaining ?? bag.balance ?? bag.left);
    if (total > 0) {
      let used = amount(bag.used ?? bag.spent ?? bag.consumed);
      if (used === null && remaining !== null && remaining <= total) used = total - remaining;
      const end = bag.resetAt ?? bag.resetsAt ?? bag.end ?? deadline;
      const resetAt = quotaResetTime(end);
      if (end != null && !resetAt) continue;
      quotas.Credits = quota(used, total, resetAt);
      break;
    }
    if (remaining !== null) {
      quotas.Credits = { balance: remaining, unit: "credits", isCreditBalance: true };
      break;
    }
  }
  const rows = Object.values(quotas);
  return {
    plan, quotas, periodEnd, subscriptionAccess,
    exhausted: rows.length > 0 && rows.every(row => row.remainingPercentage === 0),
  };
}

/** A single bounded, non-generating gRPC-web request for the SuperGrok pool. */
export async function fetchGrokCliCreditsConfig(accessToken, proxyOptions = null, signal = quotaSignal()) {
  if (!validToken(accessToken)) return null;
  try {
    const response = await fetchWithAccountPolicy(GRPC_CREDITS_URL, {
      method: "POST", signal, body: GRPC_WEB_EMPTY_REQUEST_FRAME,
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/grpc-web+proto",
        "X-Grpc-Web": "1", Accept: "application/grpc-web+proto" },
    }, proxyOptions);
    const { headers } = response;
    if (response.status !== 200 || response.redirected || headers.has("content-range")
      || (headers.has("grpc-status") && headers.get("grpc-status") !== "0")) {
      discardAccountResponse(response);
      return null;
    }
    const bytes = await readMediaBody(response, { signal, maxBytes: UPSTREAM_QUOTA_MAX_RESPONSE_BYTES, timeoutMs: UPSTREAM_QUOTA_TIMEOUT_MS });
    signal.throwIfAborted();
    const length = headers.get("content-length");
    if (length !== null && (!headers.has("content-encoding") || headers.get("content-encoding") === "identity")
      && (!/^\d+$/.test(length) || Number(length) !== bytes.length)) return null;
    return decodeGrokCreditsFrame(bytes);
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

export async function getGrokCliUsage(accessToken, providerSpecificData = null, proxyOptions = null, { signal: callerSignal } = {}) {
  if (!validToken(accessToken)) return { message: "Grok CLI access token not available." };
  const unavailable = { message: "Unable to fetch Grok CLI usage." };
  try {
    const headers = buildGrokCliHeaders(accessToken, providerSpecificData);
    const policy = refreshPolicy({ providerSpecificData }, proxyOptions);
    const signal = quotaSignal(callerSignal);
    const [billing, profile] = await Promise.all([
      readQuotaSnapshot(USAGE.url, headers, policy, signal),
      readQuotaSnapshot(USAGE.userUrl, headers, policy, signal).catch(() => ({})),
    ]);
    signal.throwIfAborted();
    if (billing.status === 401) return { message: "Grok CLI authentication expired. Please re-authorize." };
    if (billing.status === 403) return { message: "Grok CLI billing access denied (403)." };
    if (!billing.data) return unavailable;
    const parsed = parseGrokCliBilling(billing.data, profile.data);
    const plan = planFromAccessToken(accessToken) || (parsed.plan.includes(accessToken) ? "Grok Build" : parsed.plan);
    if (Object.keys(parsed.quotas).length) return { plan, quotas: parsed.quotas };
    if (!profile.data) return unavailable;
    if (!parsed.subscriptionAccess) return { plan, message: "Grok Build reported no quota allocation.", quotas: {} };
    const grpc = await fetchGrokCliCreditsConfig(accessToken, policy, signal);
    signal.throwIfAborted();
    if (grpc) {
      // Remove float32 noise at ordinary values without rounding genuine
      // fractional headroom into a false 0% or 100% reading.
      const rounded = Number(grpc.percentUsed.toPrecision(7));
      const used = rounded === 100 ? grpc.percentUsed : rounded;
      return { plan, quotas: { "Weekly SuperGrok": quota(used, 100, grpc.resetAt) } };
    }
    return { plan, message: "Subscription access is active; Grok does not expose a numeric included quota.", quotas: {} };
  } catch {
    callerSignal?.throwIfAborted();
    return unavailable;
  }
}
