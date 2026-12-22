/**
 * Claude usage handler
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { ANTHROPIC_API_VERSION } from "../../providers/shared.js";
import { UPSTREAM_QUOTA_TIMEOUT_MS } from "../../config/runtimeConfig.js";
import { U, parseResetTime } from "./shared.js";
import { setBounded, sweepExpired, CACHE_LIMITS } from "../../utils/boundedCache.js";
import { getRefreshProxyKey } from "../tokenRefresh/dedup.js";
import { parseUpstreamError } from "../../utils/error.js";

// Claude API config (urls from registry, apiVersion is header logic kept here)
const CLAUDE_CONFIG = {
  oauthUsageUrl: U("claude").oauthUrl,
  usageUrl: U("claude").orgUrl,
  settingsUrl: U("claude").settingsUrl,
  apiVersion: ANTHROPIC_API_VERSION,
};

// OAuth usage endpoint rate-limits (429); cool down per-token to stop hammering it.
// Only the quota endpoint is affected — chat with the same token still works.
const OAUTH_429_COOLDOWN_MS = 180000;
// Bounded: keyed by raw access token, and tokens rotate — every rotation
// leaves an entry nothing reads again.
const oauthCooldown = new Map();

// Dedup + short TTL cache per access token. Many tabs / many accounts / auto-refresh
// all funnel through here; without this each call hits Anthropic and triggers 429.
const USAGE_CACHE_TTL_MS = 300000;
// Bounded: same rotation concern as oauthCooldown above. Entries also carry
// their own expiresAt, so expired ones are swept as well.
const usageCache = new Map(); // token -> { promise } | { result, expiresAt }

export async function getClaudeUsage(accessToken, proxyOptions = null, options = {}) {
  // A strict selector has its own scoped in-flight cache. Never share
  // malformed-window sentinels or a stale dashboard observation with it.
  if (options?.strict) return fetchClaudeUsageRaw(accessToken, proxyOptions, options.signal ?? AbortSignal.timeout(UPSTREAM_QUOTA_TIMEOUT_MS), true);
  const force = options?.force === true;
  const cacheKey = accessToken ? JSON.stringify([accessToken, getRefreshProxyKey(proxyOptions)]) : null;

  // Drop expired entries opportunistically (size cap alone would keep a dead
  // token's entry until 500 newer tokens appeared, which on a single gateway
  // can take a very long time). Cheap: the map is tiny by construction.
  sweepExpired(usageCache, (entry) => entry?.expiresAt ?? null);

  // Serve in-flight or fresh cached result (skip on manual force)
  if (!force && accessToken) {
    const hit = usageCache.get(cacheKey);
    if (hit?.promise) return hit.promise;
    if (hit && hit.expiresAt > Date.now()) return hit.result;
  }

  const entry = {};
  const signal = options?.signal ?? AbortSignal.timeout(UPSTREAM_QUOTA_TIMEOUT_MS);
  const promise = (async () => {
    try {
      const result = await fetchClaudeUsageRaw(accessToken, proxyOptions, signal);
      // A forced refresh may supersede this read while it is awaiting HTTP.
      // Only the current operation may publish cache state for this identity.
      if (cacheKey && result?.quotas && usageCache.get(cacheKey) === entry) {
        setBounded(usageCache, cacheKey, {
          result,
          expiresAt: Date.now() + USAGE_CACHE_TTL_MS,
        }, CACHE_LIMITS.usageCache);
      }
      return result;
    } finally {
      // Keeping a completed soft-failure promise would make all future normal
      // polls reuse that failure forever, without reaching the provider again.
      if (cacheKey && usageCache.get(cacheKey) === entry) usageCache.delete(cacheKey);
    }
  })();

  entry.promise = promise;
  if (cacheKey) setBounded(usageCache, cacheKey, entry, CACHE_LIMITS.usageCache);
  return promise;
}

async function fetchClaudeUsageRaw(accessToken, proxyOptions, signal, strict = false) {
  try {
    // Skip OAuth usage call while this token is cooling down from a recent 429
    const cooldownUntil = oauthCooldown.get(accessToken);
    if (cooldownUntil && Date.now() < cooldownUntil) {
      return strict ? {} : await getClaudeUsageLegacy(accessToken, proxyOptions, signal);
    }
    // Expired cooldown: sweep so a rotated token cannot leave a permanent entry.
    if (cooldownUntil) sweepExpired(oauthCooldown, (until) => until);

    // Primary: OAuth usage endpoint (Claude Code consumer OAuth tokens)
    const oauthResponse = await proxyAwareFetch(CLAUDE_CONFIG.oauthUsageUrl, {
      method: "GET",
      signal,
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "anthropic-beta": "oauth-2025-04-20",
        "anthropic-version": CLAUDE_CONFIG.apiVersion,
      },
    }, proxyOptions);

    if (oauthResponse.ok) {
      const data = await oauthResponse.json();
      signal.throwIfAborted();
      const quotas = {};

      // utilization = % USED (e.g. 87 means 87% used, 13% remaining)
      const hasUtilization = (window) =>
        window && typeof window === "object" && typeof window.utilization === "number";

      const createQuotaObject = (window) => {
        const used = window.utilization;
        const resetAt = parseResetTime(window.resets_at);
        if (strict && (!Number.isFinite(used) || used < 0 || used > 100 || (window.resets_at != null && !resetAt))) return null;
        const remaining = Math.max(0, 100 - used);
        return {
          used,
          total: 100,
          remaining,
          remainingPercentage: remaining,
          resetAt,
          unlimited: false,
        };
      };

      if (hasUtilization(data.five_hour) || (strict && data.five_hour != null)) {
        quotas["session (5h)"] = createQuotaObject(data.five_hour);
      }

      if (hasUtilization(data.seven_day) || (strict && data.seven_day != null)) {
        quotas["weekly (7d)"] = createQuotaObject(data.seven_day);
      }

      // Parse model-specific weekly windows (e.g. seven_day_sonnet, seven_day_opus)
      for (const [key, value] of Object.entries(data)) {
        if (key.startsWith("seven_day_") && key !== "seven_day" && (hasUtilization(value) || (strict && value != null))) {
          const modelName = key.replace("seven_day_", "");
          quotas[`weekly ${modelName} (7d)`] = createQuotaObject(value);
        }
      }

      // Model-scoped weekly limits (e.g. Fable) arrive in limits[], not as
      // seven_day_* keys: { kind: "weekly_scoped", percent, resets_at,
      // scope: { model: { display_name: "Fable" } } }. No limits entry means
      // the account has no such window — omit the row, never fabricate one.
      if (Array.isArray(data.limits)) {
        for (const limit of data.limits) {
          if (limit?.kind !== "weekly_scoped") continue;
          const modelName = String(limit?.scope?.model?.display_name || "").trim().toLowerCase();
          if (!modelName || (!strict && typeof limit.percent !== "number")) continue;
          const key = `weekly ${modelName} (7d)`;
          quotas[key] = strict && Object.hasOwn(quotas, key) ? null : createQuotaObject({
            utilization: strict ? limit.percent : Math.max(0, Math.min(100, limit.percent)),
            resets_at: limit.resets_at,
          });
        }
      }

      return {
        plan: "Claude Code",
        extraUsage: data.extra_usage ?? null,
        quotas,
      };
    }

    if (oauthResponse.status === 401 || oauthResponse.status === 403) {
      const diagnostics = await parseUpstreamError(oauthResponse, { provider: "claude" }, null, { signal });
      if (diagnostics.claudeAccessFailure) {
        return { message: diagnostics.message, claudeAccessFailure: diagnostics.claudeAccessFailure };
      }
      return { message: oauthResponse.status === 401 ? "Claude authorization expired" : "Claude usage access was denied." };
    }
    void oauthResponse.body?.cancel().catch(() => {});
    // Cool down OAuth usage polling after a 429 (quota endpoint only)
    if (oauthResponse.status === 429) {
      setBounded(oauthCooldown, accessToken, Date.now() + OAUTH_429_COOLDOWN_MS, CACHE_LIMITS.oauthCooldown);
    }

    // Fallback: legacy settings + org usage endpoint
    console.warn(`[Claude Usage] OAuth endpoint returned ${oauthResponse.status}, falling back to legacy`);
    return strict ? {} : await getClaudeUsageLegacy(accessToken, proxyOptions, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return { message: "Unable to load Claude usage." };
  }
}

/**
 * Legacy Claude usage for API key / org admin users
 */
async function getClaudeUsageLegacy(accessToken, proxyOptions, signal) {
  try {
    const settingsResponse = await proxyAwareFetch(CLAUDE_CONFIG.settingsUrl, {
      method: "GET",
      signal,
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "anthropic-version": CLAUDE_CONFIG.apiVersion,
      },
    }, proxyOptions);

    if (settingsResponse.ok) {
      const settings = await settingsResponse.json();
      signal.throwIfAborted();

      if (settings.organization_id) {
        const usageResponse = await proxyAwareFetch(
          CLAUDE_CONFIG.usageUrl.replace("{org_id}", settings.organization_id),
          {
            method: "GET",
            signal,
            headers: {
              "Authorization": `Bearer ${accessToken}`,
              "anthropic-version": CLAUDE_CONFIG.apiVersion,
            },
          },
          proxyOptions
        );

        if (usageResponse.ok) {
          const usage = await usageResponse.json();
          signal.throwIfAborted();
          return {
            plan: settings.plan || "Unknown",
            organization: settings.organization_name,
            quotas: usage,
          };
        }
        void usageResponse.body?.cancel().catch(() => {});
      }

      return {
        plan: settings.plan || "Unknown",
        organization: settings.organization_name,
        message: "Claude connected. Usage details require admin access.",
      };
    }

    void settingsResponse.body?.cancel().catch(() => {});
    return { message: "Claude connected. Usage API requires admin permissions." };
  } catch (error) {
    return { message: `Claude connected. Unable to fetch usage: ${error.message}` };
  }
}
