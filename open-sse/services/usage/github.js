/**
 * GitHub Copilot usage handler
 */

import { PROVIDER_OAUTH } from "../../providers/index.js";
import { quotaAmount, quotaSignal, readQuotaSnapshot } from "./observation.js";
import { quotaResetTime } from "./quotaRead.js";
import { U } from "./shared.js";
import { refreshPolicy, validToken } from "../tokenRefresh/grant.js";
import {
  VSCODE_VERSION,
  COPILOT_CHAT_VERSION,
  COPILOT_TOKEN_API_VERSION,
} from "../../config/clientVersions.js";

// Copilot user-info shares the token API version, not the generic GitHub
// OAuth /user version. Editor identity stays paired with chat and OAuth.
const GITHUB_CONFIG = {
  apiVersion: COPILOT_TOKEN_API_VERSION,
  userAgent: PROVIDER_OAUTH.github?.userAgent,
  editorVersion: `vscode/${VSCODE_VERSION}`,
  editorPluginVersion: `copilot-chat/${COPILOT_CHAT_VERSION}`,
};

function resetTime(value) {
  // Legacy GitHub reset dates refer to midnight UTC, not the host timezone.
  return quotaResetTime(typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) ? `${value}T00:00:00Z` : value);
}

// VS Code parseQuotas: legacy limited_user_quotas are *remaining*, not used.
// https://github.com/microsoft/vscode/blob/main/src/vs/workbench/services/chat/common/chatEntitlementService.ts
function quotaRow(snapshot, resetAt) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
  const unlimited = snapshot.unlimited === true;
  const total = quotaAmount(snapshot.entitlement);
  const remaining = quotaAmount(snapshot.quota_remaining ?? snapshot.remaining);
  const percentage = quotaAmount(snapshot.percent_remaining);
  const creditsUsed = quotaAmount(snapshot.credits_used);
  // A zero credit charge need not mean zero requests. The explicitly
  // remaining request counter wins where the two describe different units.
  const consumed = remaining !== null && total !== null && remaining <= total ? total - remaining : null;
  const used = consumed === null || (remaining === 0 && creditsUsed > total) ? creditsUsed : consumed;
  const measuredPercent = percentage !== null && percentage <= 100;
  if (!unlimited && ((total === 0 && !(creditsUsed > 0)) || (used === null && !measuredPercent))) return null;
  const deadline = snapshot.quota_reset_at == null ? resetAt : resetTime(snapshot.quota_reset_at);
  if (snapshot.quota_reset_at != null && !deadline) return null;
  return {
    unlimited, resetAt: deadline,
    ...(total !== null && { total }),
    ...(used !== null && { used }),
    ...(creditsUsed !== null && { creditsUsed }),
    ...(remaining !== null && { remaining }),
    ...(measuredPercent && { remainingPercentage: percentage }),
  };
}

export async function getGitHubUsage(accessToken, providerSpecificData, proxyOptions = null, callerSignal = null) {
  callerSignal?.throwIfAborted();
  if (!validToken(accessToken)) return { message: "No GitHub access token available. Please re-authorize the connection." };
  const signal = quotaSignal(callerSignal);
  let result;
  try {
    // This endpoint requires the GitHub OAuth access token, not the service token.
    result = await readQuotaSnapshot(U("github").url, {
      "Authorization": `token ${accessToken}`,
      "Accept": "application/json",
      "X-GitHub-Api-Version": GITHUB_CONFIG.apiVersion,
      "User-Agent": GITHUB_CONFIG.userAgent,
      "Editor-Version": GITHUB_CONFIG.editorVersion,
      "Editor-Plugin-Version": GITHUB_CONFIG.editorPluginVersion,
    }, refreshPolicy({ providerSpecificData }, proxyOptions), signal);
  } catch {
    callerSignal?.throwIfAborted();
    return { message: "GitHub Copilot quota is currently unavailable." };
  }
  callerSignal?.throwIfAborted();
  const { data, status } = result;
  if (!data || data.error) {
    if (status === 401) return { httpStatus: 401, message: "GitHub authorization expired (401)." };
    return { message: status === 403 ? "GitHub Copilot quota access was denied." : "GitHub Copilot quota is currently unavailable." };
  }

  const resetAt = resetTime(data.quota_reset_date_utc) ?? resetTime(data.quota_reset_date)
    ?? resetTime(data.limited_user_reset_date);
  const invalidReset = resetAt === null && (data.quota_reset_date_utc ?? data.quota_reset_date ?? data.limited_user_reset_date) != null;
  const quotas = {};
  for (const key of ["chat", "completions", "premium_interactions"]) {
    if (invalidReset && data.quota_snapshots?.[key]?.quota_reset_at == null) continue;
    const snapshot = quotaRow(data.quota_snapshots?.[key], resetAt);
    if (snapshot) quotas[key] = snapshot;
    else if (data.quota_snapshots?.[key] == null && key !== "premium_interactions") {
      const legacy = quotaRow({
        entitlement: data.monthly_quotas?.[key], remaining: data.limited_user_quotas?.[key],
      }, resetAt);
      if (legacy) quotas[key] = legacy;
    }
  }
  if (!Object.keys(quotas).length) return { message: "GitHub Copilot did not report quota counters." };
  const plan = data.copilot_plan || data.access_type_sku;
  return {
    ...(typeof plan === "string" && /^[\w .+-]{1,80}$/.test(plan) && !plan.includes(accessToken) ? { plan } : {}),
    ...(typeof data.token_based_billing === "boolean" && { tokenBasedBilling: data.token_based_billing }),
    resetDate: resetAt, quotas,
  };
}
