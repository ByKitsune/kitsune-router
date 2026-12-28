/**
 * Claude usage handler
 */

import { ANTHROPIC_API_VERSION } from "../../providers/shared.js";
import { UPSTREAM_QUOTA_TIMEOUT_MS } from "../../config/runtimeConfig.js";
import { U, fetchQuotaJson } from "./shared.js";
import { createQuotaCooldown, createQuotaReader, quotaReadKey, quotaResetTime } from "./quotaRead.js";
import { validToken } from "../tokenRefresh/grant.js";
import { MAX_UPSTREAM_ERROR_BYTES } from "../../utils/error.js";
import { classifyClaudeRequestDenial, claudeAccessDetails } from "../claudeAccountPolicy.js";

// Claude API config (urls from registry, apiVersion is header logic kept here)
const CLAUDE_CONFIG = {
  oauthUsageUrl: U("claude").oauthUrl,
  usageUrl: U("claude").orgUrl,
  settingsUrl: U("claude").settingsUrl,
  apiVersion: ANTHROPIC_API_VERSION,
};

// OAuth usage endpoint rate-limits (429); cool down per-token to stop hammering it.
// Only the quota endpoint is affected — chat with the same token still works.
const oauthCooldown = createQuotaCooldown(180_000);
const readUsage = createQuotaReader(300_000);

export async function getClaudeUsage(accessToken, proxyOptions = null, options = {}) {
  options?.signal?.throwIfAborted();
  if (!validToken(accessToken) || accessToken === "undefined" || accessToken === "null") return {};
  const key = quotaReadKey(accessToken, proxyOptions);
  // A strict cap or generation decision needs a fresh, first-party observation.
  if (options?.strict) {
    const deadline = AbortSignal.timeout(UPSTREAM_QUOTA_TIMEOUT_MS);
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    return fetchClaudeUsageRaw(accessToken, proxyOptions, signal, key, true);
  }
  return readUsage(key, options ?? {}, (signal, owns) => fetchClaudeUsageRaw(accessToken, proxyOptions, signal, key, false, owns));
}

function claudeQuota(window, used) {
  const resetAt = quotaResetTime(window?.resets_at);
  const active = window?.is_active;
  if (!Number.isFinite(used) || used < 0 || used > 100 || (window.resets_at != null && !resetAt)
    || (active != null && typeof active !== "boolean")) return null;
  const precise = window.percent_precise;
  if (precise != null) {
    if (!Number.isFinite(precise) || precise < 0 || precise > 100
      || (precise !== used && Math.round(precise) !== used)) return null;
    used = precise;
  }
  return {
    used, total: 100, remaining: 100 - used, remainingPercentage: 100 - used,
    resetAt, unlimited: false, ...(active != null && { isActive: active }),
  };
}

function claudeWindows(data) {
  const quotas = {};
  const add = (name, window, used) => {
    const value = claudeQuota(window, used);
    if (!Object.hasOwn(quotas, name)) {
      quotas[name] = value;
      return;
    }
    // Two schemas can accompany a rollout. Only identical measurements
    // corroborate each other; never prefer the more generous of two limits.
    const previous = quotas[name];
    if (!previous || !value || previous.used !== value.used || previous.resetAt !== value.resetAt
      || (previous.isActive != null && value.isActive != null && previous.isActive !== value.isActive)) {
      quotas[name] = null;
    } else if (value.isActive != null) previous.isActive = value.isActive;
  };
  if (data.five_hour != null) add("session (5h)", data.five_hour, data.five_hour.utilization);
  if (data.seven_day != null) add("weekly (7d)", data.seven_day, data.seven_day.utilization);
  for (const [key, window] of Object.entries(data)) {
    if (/^seven_day_[a-z0-9_.-]{1,80}$/i.test(key) && window != null) {
      add(`weekly ${key.slice(10).toLowerCase()} (7d)`, window, window.utilization);
    }
  }
  if (data.limits != null && !Array.isArray(data.limits)) return {};
  for (const limit of data.limits || []) {
    if (limit?.kind === "session" || limit?.kind === "weekly" || limit?.kind === "weekly_all") {
      const session = limit.kind === "session";
      const key = session ? "session (5h)" : "weekly (7d)";
      const scope = limit.scope;
      const scoped = scope != null && (typeof scope !== "object" || Array.isArray(scope)
        || Object.entries(scope).some(([key, value]) => !["model", "surface"].includes(key) || value != null));
      if (scoped || (limit.group != null && limit.group !== (session ? "session" : "weekly"))) quotas[key] = null;
      else add(key, limit, limit.percent);
    } else if (limit?.kind === "weekly_scoped") {
      const displayName = limit.scope?.model?.display_name;
      const model = typeof displayName === "string" && displayName.trim().toLowerCase();
      if (!model || !/^[a-z0-9][a-z0-9 _.()-]{0,79}$/.test(model)) quotas["weekly (7d)"] = null;
      else if (limit.scope.surface != null || (limit.group != null && limit.group !== "weekly")) {
        quotas[`weekly ${model} (7d)`] = null;
      } else add(`weekly ${model} (7d)`, limit, limit.percent);
    }
  }
  return quotas;
}

// An in-band denial is not a quota observation. A legacy read must not
// obscure it behind a generic failure or the first endpoint's throttle.
function usageDenial({ status, authError, data }) {
  const body = authError ?? (data?.error != null ? data : null);
  if (!body) return null;
  const claudeAccessFailure = classifyClaudeRequestDenial(status, body);
  return claudeAccessFailure ? { message: claudeAccessDetails(claudeAccessFailure).message, claudeAccessFailure } : null;
}

async function fetchClaudeUsageRaw(accessToken, proxyOptions, signal, key, strict, owns) {
  try {
    if (oauthCooldown.active(key)) return { httpStatus: 429, message: "Claude usage checks are rate limited." };

    // Primary: OAuth usage endpoint (Claude Code consumer OAuth tokens)
    const response = await fetchQuotaJson(CLAUDE_CONFIG.oauthUsageUrl, {
      signal,
      authErrorMaxBytes: MAX_UPSTREAM_ERROR_BYTES,
      includeRetryAfter: true,
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "anthropic-beta": "oauth-2025-04-20",
        "anthropic-version": CLAUDE_CONFIG.apiVersion,
      },
    }, proxyOptions);

    signal.throwIfAborted();
    const denial = usageDenial(response);
    if (denial) return denial;
    const { status, data, retryAfter } = response;
    if (data) {
      if (status !== 200 || data.error != null || data.success === false) return { message: "Unable to load Claude usage." };
      return {
        plan: "Claude Code",
        extraUsage: data.extra_usage ?? null,
        quotas: claudeWindows(data),
      };
    }

    if (status === 401 || status === 403) {
      return { httpStatus: status, message: status === 401 ? "Claude authorization expired" : "Claude usage access was denied." };
    }
    // Cool down OAuth usage polling after a 429 (quota endpoint only)
    if (status === 429) {
      if (!strict && !owns()) return { httpStatus: 429, message: "Claude usage checks are rate limited." };
      oauthCooldown.start(key, retryAfter);
    }

    // Fallback: legacy settings + org usage endpoint
    if (strict) return {};
    console.warn(`[Claude Usage] OAuth endpoint returned ${status}, falling back to legacy`);
    const legacy = await getClaudeUsageLegacy(accessToken, proxyOptions, signal);
    signal.throwIfAborted();
    if (status !== 429 || legacy.claudeAccessFailure) return legacy;
    return legacy.quotas ? { ...legacy, message: "Claude OAuth usage is rate limited. Showing organization data." }
      : { httpStatus: 429, message: "Claude usage checks are rate limited." };
  } catch {
    signal.throwIfAborted();
    return { message: "Unable to load Claude usage." };
  }
}

/**
 * Legacy Claude usage for API key / org admin users
 */
async function getClaudeUsageLegacy(accessToken, proxyOptions, signal) {
  try {
    const headers = {
      "Authorization": `Bearer ${accessToken}`,
      "anthropic-version": CLAUDE_CONFIG.apiVersion,
    };
    const options = { headers, signal, authErrorMaxBytes: MAX_UPSTREAM_ERROR_BYTES };
    const settingsResponse = await fetchQuotaJson(CLAUDE_CONFIG.settingsUrl, options, proxyOptions);
    signal.throwIfAborted();
    const settingsDenial = usageDenial(settingsResponse);
    if (settingsDenial) return settingsDenial;
    const settings = settingsResponse.data;
    if (settingsResponse.status !== 200 || !settings || settings.error != null || settings.success === false) {
      return { message: "Claude usage unavailable. The API may require admin permissions." };
    }

    if (settings.organization_id) {
      const response = await fetchQuotaJson(
        CLAUDE_CONFIG.usageUrl.replace("{org_id}", encodeURIComponent(settings.organization_id)),
        options,
        proxyOptions
      );
      signal.throwIfAborted();
      const denial = usageDenial(response);
      if (denial) return denial;
      const usage = response.data;
      if (response.status === 200 && usage && usage.error == null && usage.success !== false) {
        return {
          plan: settings.plan || "Unknown",
          organization: settings.organization_name,
          organizationUsage: true,
          quotas: usage,
        };
      }
    }

    return {
      plan: settings.plan || "Unknown",
      organization: settings.organization_name,
      message: "Claude usage details require admin access.",
    };
  } catch {
    signal.throwIfAborted();
    return { message: "Unable to load Claude usage." };
  }
}
