/**
 * GitHub Copilot usage handler
 */

import { PROVIDER_OAUTH } from "../../providers/index.js";
import { UPSTREAM_QUOTA_TIMEOUT_MS } from "../../config/runtimeConfig.js";
import { fetchQuotaJson, U, parseResetTime } from "./shared.js";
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

function counter(value) {
  if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)) value = Number(value);
  return Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER ? value : undefined;
}

// VS Code parseQuotas: legacy limited_user_quotas are *remaining*, not used.
// https://github.com/microsoft/vscode/blob/main/src/vs/workbench/services/chat/common/chatEntitlementService.ts
function quotaRow(snapshot, resetAt) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
  const unlimited = snapshot.unlimited === true;
  const total = counter(snapshot.entitlement);
  const remaining = counter(snapshot.quota_remaining ?? snapshot.remaining);
  const percentage = counter(snapshot.percent_remaining);
  const used = counter(snapshot.credits_used) ?? (remaining <= total ? total - remaining : undefined);
  if (!unlimited && (total === 0 || (used === undefined && !(percentage <= 100)))) return null;
  return {
    unlimited, resetAt: parseResetTime(snapshot.quota_reset_at) ?? resetAt,
    ...(total !== undefined ? { total } : {}),
    ...(used !== undefined ? { used } : {}),
    ...(remaining !== undefined ? { remaining } : {}),
    ...(percentage <= 100 ? { remainingPercentage: percentage } : {}),
  };
}

export async function getGitHubUsage(accessToken, providerSpecificData, proxyOptions = null, callerSignal = null) {
  callerSignal?.throwIfAborted();
  if (!validToken(accessToken)) return { message: "No GitHub access token available. Please re-authorize the connection." };
  const deadline = AbortSignal.timeout(UPSTREAM_QUOTA_TIMEOUT_MS);
  const signal = callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline;
  let result;
  try {
    // This endpoint requires the GitHub OAuth access token, not the service token.
    result = await fetchQuotaJson(U("github").url, {
      signal,
      headers: {
        "Authorization": `token ${accessToken}`,
        "Accept": "application/json",
        "X-GitHub-Api-Version": GITHUB_CONFIG.apiVersion,
        "User-Agent": GITHUB_CONFIG.userAgent,
        "Editor-Version": GITHUB_CONFIG.editorVersion,
        "Editor-Plugin-Version": GITHUB_CONFIG.editorPluginVersion,
      },
    }, refreshPolicy({ providerSpecificData }, proxyOptions));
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

  const resetAt = parseResetTime(data.quota_reset_date_utc) ?? parseResetTime(data.quota_reset_date)
    ?? parseResetTime(data.limited_user_reset_date);
  const quotas = {};
  for (const key of ["chat", "completions", "premium_interactions"]) {
    const snapshot = quotaRow(data.quota_snapshots?.[key], resetAt);
    if (snapshot) quotas[key] = snapshot;
    else if (key !== "premium_interactions") {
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
    resetDate: resetAt, quotas,
  };
}
