import { invalidateQoderJobToken, isQoderPat, resolveQoderCredentials } from "../qoderModels.js";
import { refreshPolicy, validToken } from "../tokenRefresh/grant.js";
import { quotaAmount, quotaSignal, readQuotaSnapshot } from "./observation.js";
import { quotaResetTime } from "./quotaRead.js";
import { U } from "./shared.js";

export { getGlmUsage } from "./glm.js";
export { getOllamaUsage } from "./ollama.js";

export async function getIflowUsage() {
  return { message: "iFlow usage tracked per request. No account quota reported." };
}

// /v1/credits returns separate USD amounts, not a monthly allowance. A key
// with a balance need not have a $5 plan (https://vercel.com/docs/ai-gateway/usage).
export async function getVercelAiGatewayUsage(apiKey, proxyOptions = null, { signal: callerSignal } = {}) {
  if (!validToken(apiKey)) return { message: "Vercel AI Gateway API key not available." };
  const unavailable = { message: "Unable to fetch Vercel AI Gateway credits." };
  try {
    const { status, data } = await readQuotaSnapshot(U("vercel-ai-gateway").url, {
      Authorization: `Bearer ${apiKey}`, Accept: "application/json",
    }, proxyOptions, quotaSignal(callerSignal));
    if (status === 401) return { message: "Vercel AI Gateway API key invalid or expired." };
    if (status === 403) return { message: "Vercel AI Gateway credits access denied (403)." };
    if (!data) return unavailable;

    const balance = quotaAmount(data.balance);
    const used = quotaAmount(data.total_used);
    if (balance === null && used === null) return { message: "Vercel AI Gateway returned no balance or spend data." };
    const quotas = {};
    if (used !== null) quotas["Used (USD)"] = { used, unit: "USD", isSpend: true };
    if (balance !== null) quotas["Remaining (USD)"] = { balance, unit: "USD", currency: "USD", isCreditBalance: true };
    return {
      quotas,
      ...(balance === 0 && used === 0 && {
        message: "Vercel AI Gateway connected. No credit allocation found (BYOK or unfunded account).",
      }),
    };
  } catch {
    callerSignal?.throwIfAborted();
    return unavailable;
  }
}

// A plan's expiry is not the lifetime of a separately redeemed add-on, and
// 9999-12-31 is a sentinel rather than a real reset (9router #4758).
function qoderQuota(row, resetAt, addOn) {
  if (!row || typeof row !== "object") return null;
  const total = quotaAmount(row.total);
  const remaining = quotaAmount(row.remaining);
  let used = quotaAmount(row.used);
  if (used === null && remaining !== null && total !== null && remaining <= total) used = total - remaining;
  if ((total === 0 && used === 0 && remaining === 0) || (total === null && used === null && remaining === null)) return null;
  const unit = typeof row.unit === "string" && /^[a-z]{1,24}$/i.test(row.unit) ? row.unit : "credits";
  if (!(total > 0) && remaining !== null) {
    return { balance: remaining, unit, isCreditBalance: true, resetAt, ...(used !== null && { used }) };
  }
  return { total, used, remaining, unit, resetAt, ...(addOn && { recurring: false }) };
}

export async function getQoderUsage(connection) {
  const { signal: callerSignal, apiKey, accessToken } = connection;
  if (!validToken(apiKey || accessToken)) return { message: "Qoder usage unavailable: no access token" };
  const unavailable = { message: "Unable to fetch Qoder usage." };
  try {
    const signal = quotaSignal(callerSignal);
    const proxyOptions = refreshPolicy(connection, connection.proxyOptions);
    // The key form accepts a PAT with or without its prefix. A failed exchange
    // never authorizes sending the PAT itself or a stale OAuth bearer instead.
    const credentials = apiKey && !isQoderPat(apiKey) ? { ...connection, apiKey: `pt-${apiKey}` } : connection;
    const resolved = await resolveQoderCredentials(credentials, proxyOptions, signal);
    if (!validToken(resolved?.accessToken) || isQoderPat(resolved.accessToken)) return unavailable;
    const { status, data } = await readQuotaSnapshot(U("qoder").url, {
      Authorization: `Bearer ${resolved.accessToken}`, Accept: "application/json",
    }, proxyOptions, signal);
    if (status === 401) {
      invalidateQoderJobToken(resolved);
      return { message: "Qoder authorization expired (401).", ...(!apiKey && !isQoderPat(accessToken) && { httpStatus: 401 }) };
    }
    if (status === 403) return { message: "Qoder quota access denied (403)." };
    if (!data || (data.code != null && ![0, 200, "0", "200"].includes(data.code))) return unavailable;

    const sentinel = data.expiresAt === 253402214400000 || data.expiresAt === "253402214400000";
    const resetAt = sentinel ? null : quotaResetTime(data.expiresAt);
    const quotas = {};
    if (data.expiresAt == null || sentinel || resetAt) {
      const user = qoderQuota(data.userQuota, resetAt, false);
      const organization = qoderQuota(data.orgResourcePackage, resetAt, false);
      if (user) quotas.user = user;
      if (organization) quotas.organization = organization;
    }
    const addOn = qoderQuota(data.addOnQuota, null, true);
    if (addOn) quotas.addOn = addOn;
    return {
      quotas,
      ...(Object.keys(quotas).length === 0 && { message: "Qoder returned no quota data." }),
      totalUsagePercentage: quotaAmount(data.totalUsagePercentage),
      isQuotaExceeded: typeof data.isQuotaExceeded === "boolean" ? data.isQuotaExceeded : null,
      expiresAt: resetAt ? Date.parse(resetAt) : null,
    };
  } catch {
    callerSignal?.throwIfAborted();
    return unavailable;
  }
}
