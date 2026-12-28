/**
 * Zed usage — GET https://cloud.zed.dev/client/users/me
 * Auth: Authorization: {user_id} {access_token}
 *
 * Quota rows are derived from plan.usage (edit_predictions, optional model_requests)
 * and subscription_period.ended_at for billing-cycle reset.
 */

import { fetchZedAuthenticatedUser } from "../../shared/zedAuth.js";
import { quotaSignal } from "./observation.js";
import { parseResetTime } from "./shared.js";

/** Map plan_v3 ids to dashboard labels (CodexBar-compatible). */
export function formatZedPlanLabel(rawPlan) {
  const raw = String(rawPlan || "").trim();
  if (!raw) return "Zed";
  switch (raw.toLowerCase()) {
    case "zed_free":
      return "Zed Free";
    case "zed_pro":
      return "Zed Pro";
    case "zed_pro_trial":
      return "Zed Pro Trial";
    case "zed_student":
      return "Zed Student";
    case "zed_business":
      return "Zed Business";
    default:
      return raw
        .replace(/_/g, " ")
        .split(/\s+/)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
        .join(" ");
  }
}

function count(value) {
  if (typeof value === "string" && /^\d+$/.test(value.trim())) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** A missing/malformed limit is neither a zero allocation nor unlimited. */
export function parseZedUsageLimit(limit) {
  if ((typeof limit === "string" && limit.trim() === "unlimited") || limit?.unlimited === true) {
    return { unlimited: true, total: 0 };
  }
  return { unlimited: false, total: count(limit?.limited ?? limit?.Limited ?? limit) };
}

function addBucket(quotas, name, bucket, resetAt) {
  if (!bucket || typeof bucket !== "object") return;
  const { unlimited, total } = parseZedUsageLimit(bucket.limit);
  const used = count(bucket.used);
  if (unlimited) {
    quotas[name] = { used, total, remainingPercentage: 100, resetAt, unlimited };
  } else if (total > 0 && used !== null) {
    quotas[name] = { used, total, remainingPercentage: Math.max(0, total - used) / total * 100, resetAt, unlimited };
  }
}

/**
 * Map /client/users/me JSON → { plan, quotas, message } for the dashboard.
 */
export function parseZedAuthenticatedUserUsage(userInfo) {
  const plan = userInfo?.plan || {};
  const planId =
    plan.plan_v3 || plan.plan_v2 || plan.plan || userInfo?.plan_v3 || null;
  const resetAt =
    parseResetTime(plan.subscription_period?.ended_at) ||
    parseResetTime(plan.subscriptionPeriod?.endedAt) ||
    null;

  const quotas = {};
  const usage = plan.usage || {};

  const editPredictions = usage.edit_predictions || usage.editPredictions;
  const modelRequests = usage.model_requests || usage.modelRequests;
  addBucket(quotas, "Edit Predictions", editPredictions, resetAt);
  addBucket(quotas, "Hosted Model Requests", modelRequests, resetAt);

  // https://zed.dev/docs/account/plans-and-pricing — Free excludes hosted
  // inference. A zero request counter on a paid plan is not a token budget.
  const id = typeof planId === "string" ? planId.trim().toLowerCase() : "";
  const hasOverdueInvoices = plan.has_overdue_invoices === true || plan.hasOverdueInvoices === true;
  let message = null;
  if (hasOverdueInvoices) {
    message = "This Zed account has overdue invoices. Usage may be blocked until billing is resolved.";
  } else if (id === "zed_free") {
    message = "Zed Free does not include hosted models or Edit Predictions.";
  } else if (["zed_pro", "zed_student", "zed_business", "zed_pro_trial"].includes(id)
      && parseZedUsageLimit(modelRequests?.limit).total === 0 && !quotas["Hosted Model Requests"]) {
    message = "Zed bills hosted models by token. Check token usage at dashboard.zed.dev.";
  }

  return {
    plan: formatZedPlanLabel(id),
    quotas,
    message,
    hasOverdueInvoices,
    trialStarted: !!(plan.trial_started_at || plan.trialStartedAt),
    planId: id || null,
    resetAt,
  };
}

/**
 * @param {string|null|undefined} accessToken
 * @param {object|null|undefined} providerSpecificData
 * @param {object|null|undefined} proxyOptions
 */
export async function getZedUsage(
  accessToken = null,
  providerSpecificData = {},
  proxyOptions = null,
  { signal: callerSignal } = {},
) {
  const psd = providerSpecificData || {};
  const userId = psd.userId;

  if (!accessToken || typeof accessToken !== "string" || !accessToken.trim()) {
    return { message: "Zed access token not available. Re-connect Zed to view quota." };
  }
  if (!userId) {
    return { message: "Zed credential is missing user id. Re-connect Zed to view quota." };
  }

  const credentials = {
    accessToken: accessToken.trim(),
    providerSpecificData: psd,
  };

  try {
    const signal = quotaSignal(callerSignal);
    const userInfo = await fetchZedAuthenticatedUser(credentials, { proxyOptions, signal });
    signal.throwIfAborted();
    return parseZedAuthenticatedUserUsage(userInfo);
  } catch (error) {
    callerSignal?.throwIfAborted();
    const status = error?.status;
    if (status === 401 || status === 403) {
      return {
        message: "Zed authentication failed. Sign in again from the dashboard or Zed editor.",
      };
    }
    return { message: "Unable to load Zed usage." };
  }
}
