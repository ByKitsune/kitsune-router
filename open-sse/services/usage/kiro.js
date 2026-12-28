import { KIRO_AMZ_USER_AGENT, KIRO_USER_AGENT } from "../../config/clientVersions.js";
import { KIRO_DEFAULT_REGION, kiroServiceRegion } from "../../config/kiroRegions.js";
import { UPSTREAM_QUOTA_MAX_RESPONSE_BYTES } from "../../config/runtimeConfig.js";
import { discardAccountResponse, fetchWithAccountPolicy } from "../../utils/accountTransport.js";
import { refreshPolicy, validToken } from "../tokenRefresh/grant.js";
import { quotaAmount, quotaSignal, readQuotaSnapshot } from "./observation.js";
import { quotaResetTime } from "./quotaRead.js";
import { U, readQuotaJson } from "./shared.js";

function resourceQuota(row, deadline) {
  const resetAt = quotaResetTime(deadline);
  if (deadline != null && !resetAt) return null;
  // GetUsageLimits can return the plain counters without their precision
  // counterparts. A missing side must not create headroom in a Kiro sum.
  const used = quotaAmount(row.currentUsageWithPrecision ?? row.currentUsage);
  const total = quotaAmount(row.usageLimitWithPrecision ?? row.usageLimit);
  if (used === null && total === null) return null;
  const remaining = used !== null && total !== null ? Math.max(0, total - used) : null;
  return { used, total, remaining, resetAt, unlimited: false };
}

function kiroUsage(data, token) {
  if (!Array.isArray(data.usageBreakdownList) || data.__type || data.error || data.success === false) return null;
  const quotas = {};
  const seen = new Set();
  for (const row of data.usageBreakdownList) {
    const resource = row?.resourceType;
    if (typeof resource !== "string" || !/^[a-z][a-z0-9_]{0,63}$/i.test(resource) || resource.includes(token)) continue;
    const name = resource.toLowerCase();
    if (name.endsWith("_freetrial")) continue;
    const trialName = `${name}_freetrial`;
    // Conflicting rows for a single resource have no stable identity to
    // aggregate across accounts. Neither first nor last is authoritative.
    if (seen.has(name)) {
      delete quotas[name];
      delete quotas[trialName];
      continue;
    }
    seen.add(name);
    const main = resourceQuota(row, row.nextDateReset ?? data.nextDateReset ?? data.resetDate);
    if (main) quotas[name] = main;
    const trial = row.freeTrialInfo;
    if (!trial || (trial.freeTrialStatus != null && trial.freeTrialStatus !== "ACTIVE")) continue;
    // A one-off grant does not reset at the account's next monthly refill.
    const grant = resourceQuota(trial, trial.freeTrialExpiry);
    if (grant && (!grant.resetAt || Date.parse(grant.resetAt) > Date.now())) {
      quotas[trialName] = { ...grant, recurring: false };
    }
  }
  const title = data.subscriptionInfo?.subscriptionTitle;
  const plan = typeof title === "string" && /^[\w .+-]{1,80}$/.test(title) && !title.includes(token) ? title : "Kiro";
  return { plan, quotas };
}

async function readKiroQuota(token, binding, policy, signal) {
  const region = kiroServiceRegion(binding);
  const { authMethod } = binding;
  const { cwHost, qHost, limitsPath } = U("kiro");
  const isKey = authMethod === "api_key";
  const headers = {
    Authorization: `Bearer ${token}`, Accept: "application/json",
    "x-amz-user-agent": KIRO_AMZ_USER_AGENT, "user-agent": KIRO_USER_AGENT,
    ...(isKey ? { TokenType: "API_KEY" } : authMethod === "external_idp" && { TokenType: "EXTERNAL_IDP" }),
  };
  const query = { origin: "AI_EDITOR", resourceType: "AGENTIC_REQUEST" };
  if (!isKey && binding.profileArn) query.profileArn = binding.profileArn;
  const params = new URLSearchParams(query);
  // API keys and enterprise sessions use their bound Q region. An IdC
  // registration need not have a profile; never substitute a public ARN.
  if (region === KIRO_DEFAULT_REGION && !isKey && authMethod !== "idc" && authMethod !== "external_idp") {
    const result = await readQuotaSnapshot(`${cwHost}${limitsPath}?${params}&isEmailRequired=false`, headers, policy, signal);
    if (result.status !== 404 && result.status !== 405) return result;
    // Older deployments expose only the named RPC. An authentication,
    // quota or policy denial is not a reason to try another surface.
    if (query.profileArn) {
      const response = await fetchWithAccountPolicy(cwHost, {
        method: "POST", signal, cache: "no-store", body: JSON.stringify(query),
        headers: { ...headers, "Content-Type": "application/x-amz-json-1.0", "x-amz-target": "AmazonCodeWhispererService.GetUsageLimits" },
      }, policy);
      const { status } = response;
      if (status === 200 && !response.redirected) return { status, data: await readQuotaJson(response, signal, UPSTREAM_QUOTA_MAX_RESPONSE_BYTES) };
      discardAccountResponse(response);
      if (status !== 404 && status !== 405) return { status };
    }
  }
  const host = qHost.replace(`q.${KIRO_DEFAULT_REGION}.`, `q.${region}.`);
  return readQuotaSnapshot(`${host}${limitsPath}?${params}`, headers, policy, signal);
}

export async function getKiroUsage(accessToken, providerSpecificData, proxyOptions = null, { signal: callerSignal, apiKey, authType } = {}) {
  const keyMode = authType === "api_key" || authType === "apikey" || providerSpecificData?.authMethod === "api_key"
    || (!authType && !providerSpecificData?.authMethod && !accessToken && !!apiKey);
  const token = keyMode ? apiKey || accessToken : accessToken;
  if (!validToken(token)) return { message: "Kiro credential not available." };
  const binding = keyMode ? { ...providerSpecificData, authMethod: "api_key" } : providerSpecificData || {};
  const unavailable = { message: "Unable to fetch Kiro usage right now.", quotas: {} };
  try {
    const policy = refreshPolicy({ providerSpecificData }, proxyOptions);
    const { status, data } = await readKiroQuota(token, binding, policy, quotaSignal(callerSignal));
    callerSignal?.throwIfAborted();
    if (data) return kiroUsage(data, token) || unavailable;
    if (status === 401 || status === 403) {
      if (binding.authMethod === "idc") return {
        message: "Kiro quota API is unavailable for the current AWS IAM Identity Center session. Chat may still work. If this persists after renewing your session, reconnect Kiro.",
        quotas: {},
      };
      return { message: `Kiro quota access denied (${status}). Chat may still work.`, quotas: {} };
    }
    return unavailable;
  } catch {
    callerSignal?.throwIfAborted();
    return unavailable;
  }
}
