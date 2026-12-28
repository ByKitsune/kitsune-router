import { claudeUsageCreditsOff, validQuotaCaps } from "@/shared/utils/quotaCaps.js";
import { prepareServiceTierRequest } from "open-sse/providers/serviceTiers.js";
import { getModelQuotaFamily, getModelUpstreamId, PROVIDER_ID_TO_ALIAS } from "open-sse/config/providerModels.js";
import { CODEX_REVIEW_SUFFIX } from "open-sse/providers/models/helpers.js";
import { stripThinkingSuffix } from "open-sse/translator/concerns/thinkingUnified.js";
import { stripModelContextMarker } from "open-sse/utils/modelMarkers.js";

export const DEFAULT_QUOTA_CACHE_TTL_MS = 45_000;
export const DEFAULT_STALE_OK_MS = 300_000;

// Also used by the offline planner. A pause is a local gate, not evidence
// that an upstream rate limit or a provider quota window was reached.
export function accountDeadline(connection, now) {
  const deadline = connection.rateLimitedUntil && new Date(connection.rateLimitedUntil).getTime();
  const pause = connection.pausedUntil && new Date(connection.pausedUntil).getTime();
  return Math.max(deadline > now ? deadline : 0, pause > now ? pause : 0);
}

export function accountTierError(provider, model, request, connection) {
  if (!request) return null;
  try {
    prepareServiceTierRequest(provider, model, request.body, request.mode, connection);
    return null;
  } catch (error) {
    if (error.code !== "unsupported_service_tier" && error.code !== "invalid_service_tier") throw error;
    return { code: error.code, param: error.param, message: error.message };
  }
}

const PROVIDER_SESSION_KEYS = {
  claude: "session (5h)",
  codex: "session",
};

export function toFiniteNumber(value, fallback = null) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function isQuotaExhausted(quota) {
  if (!quota || quota.unlimited === true) return false;
  const remainingPercentage = toFiniteNumber(quota.remainingPercentage);
  if (remainingPercentage !== null) return remainingPercentage <= 0;
  const remaining = toFiniteNumber(quota.remaining);
  if (remaining !== null) return remaining <= 0;

  const used = toFiniteNumber(quota.used);
  const total = toFiniteNumber(quota.total);
  return total !== null && total > 0 && used !== null && used >= total;
}

// For these API-key providers the session window is the operative limit:
// an exhausted session quota (with a future reset) blocks selection just
// like a weekly one, instead of only deprioritizing (decolua/9router#6105).
const SESSION_WINDOW_BLOCKING_PROVIDERS = new Set(["glm", "glm-cn", "ollama"]);

export function isBlockingQuotaName(name, sessionKey) {
  if (name === sessionKey) return false;
  return !String(name).toLowerCase().includes("session");
}

export function hasExhaustedBlockingQuota(quotas, sessionKey) {
  return Object.entries(quotas || {}).some(
    ([name, quota]) => isBlockingQuotaName(name, sessionKey) && isQuotaExhausted(quota),
  );
}

function quotaScopeTokens(value) {
  return value.toLowerCase().match(/[a-z0-9]+/g) || [];
}

function applicableQuotas(provider, quotas, model) {
  const entries = Object.entries(quotas);
  const sessionKey = PROVIDER_SESSION_KEYS[provider] || "session";
  const route = typeof model === "string"
    ? stripModelContextMarker(stripThinkingSuffix(stripModelContextMarker(model).model)).model : "";
  if (provider === "codex") {
    const alias = PROVIDER_ID_TO_ALIAS.codex;
    const family = getModelQuotaFamily(alias, route) === "review" || route.endsWith(CODEX_REVIEW_SUFFIX)
      ? "review"
      : /(?:^|[-/])spark(?:$|[-/])/.test(getModelUpstreamId(alias, route)) ? "spark" : null;
    const routeSession = family && `${family}_session`;
    return {
      entries: entries.filter(([name]) => !/^(?:review|spark)_/.test(name) || name.startsWith(`${family}_`)),
      sessionKey: routeSession && quotas[routeSession] ? routeSession : sessionKey,
    };
  }
  if (provider !== "claude") return { entries, sessionKey };

  const wireModel = getModelUpstreamId(PROVIDER_ID_TO_ALIAS.claude, route);
  const modelTokens = quotaScopeTokens(wireModel);
  return { entries: entries.filter(([name]) => {
    const scope = /^weekly\s+(.+)\s+\(7d\)$/i.exec(name)?.[1];
    if (!scope) return true;
    const tokens = quotaScopeTokens(scope);
    if (tokens[0] === "claude") tokens.shift();
    return tokens.length > 0 && modelTokens.some((_, index) =>
      tokens.every((token, offset) => modelTokens[index + offset] === token));
  }), sessionKey };
}

// Unknown, expired or incomplete measurements are not headroom. Only
// windows applicable to the resolved model count toward the configured caps.
export function evaluateQuotaCaps(provider, caps, usage, model, now) {
  const unknown = { blocked: true, unknown: true };
  if (!usage?.quotas || !caps || !validQuotaCaps(caps, provider)) return unknown;
  if (caps.requireExtraUsageOff && !claudeUsageCreditsOff(usage)) return unknown;
  const { entries } = applicableQuotas(provider, usage.quotas, model);
  let reset = 0;
  let blocked = false;
  let missingReset = false;
  for (const [window, limit] of Object.entries(caps)) {
    if (window === "requireExtraUsageOff") continue;
    let found = false;
    for (const [name, quota] of entries) {
      const matches = provider === "codex"
        ? name === window || name === "review_" + window || name === "spark_" + window
        : window === "session" ? name === "session (5h)" : /^weekly(?: .+)? \(7d\)$/.test(name);
      if (!matches) continue;
      found = true;
      const used = quota?.used;
      const total = quota?.total;
      const resetMs = Date.parse(quota?.resetAt);
      if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0 || used < 0 || used > total
        || (quota.resetAt != null && (!Number.isFinite(resetMs) || resetMs <= now))) return unknown;
      if (used * 100 >= limit * total) {
        blocked = true;
        if (!Number.isFinite(resetMs)) missingReset = true;
        else reset = Math.max(reset, resetMs);
      }
    }
    if (!found) return unknown;
  }
  // A configured session cap can be reached at the same time as a longer
  // exhausted weekly/family window, even if the operator set no weekly cap.
  if (blocked && reset && !missingReset) {
    const { blockingResetAt } = normalizeQuotasToSnapshot(provider, usage, model, now);
    if (blockingResetAt) reset = Math.max(reset, Date.parse(blockingResetAt));
  }
  return { blocked, resetAt: reset && !missingReset ? new Date(reset).toISOString() : null };
}

function fractionFromQuota(quota) {
  if (!quota) return null;
  if (quota.unlimited === true) return 1;
  const pct = toFiniteNumber(quota.remainingPercentage);
  if (pct !== null) return Math.max(0, Math.min(1, pct / 100));
  const remaining = toFiniteNumber(quota.remaining);
  const total = toFiniteNumber(quota.total);
  if (remaining !== null && total !== null && total > 0) {
    return Math.max(0, Math.min(1, remaining / total));
  }
  if (remaining !== null && total === null) {
    // Weak signal only — prefer fraction APIs; clamp large remainings.
    return Math.max(0, Math.min(1, remaining / 100));
  }
  const used = toFiniteNumber(quota.used);
  if (used !== null && total !== null && total > 0) {
    return Math.max(0, Math.min(1, (total - used) / total));
  }
  return null;
}

export function normalizeQuotasToSnapshot(providerId, usage, model = null, now = null) {
  const quotas = usage?.quotas || {};
  const { entries, sessionKey } = applicableQuotas(providerId, quotas, model);
  // GLM's interval is dynamic (e.g. "Session (5h)") and may follow the
  // weekly row. A reset window no longer proves either exhaustion or surplus.
  const sessionBlocking = SESSION_WINDOW_BLOCKING_PROVIDERS.has(providerId);
  let primaryKey = null;
  let primary = null;
  let blockingExhausted = false;
  let blockingResetAt = null;
  for (const [name, quota] of entries) {
    if (!quota) continue;
    const resetAt = quota.resetAt || null;
    const resetMs = Date.parse(resetAt);
    if (now !== null && Number.isFinite(resetMs) && resetMs <= now) continue;
    if (!primary || name === sessionKey || (sessionBlocking && /^session \(\d+h\)$/i.test(name))) {
      primaryKey = name;
      primary = quota;
    }
    if ((!sessionBlocking && !isBlockingQuotaName(name, sessionKey)) || !isQuotaExhausted(quota)) continue;
    blockingExhausted = true;
    // All exhausted windows must reset before this account is selectable.
    if (!Number.isFinite(resetMs)) continue;
    if (!blockingResetAt || resetMs > Date.parse(blockingResetAt)) {
      blockingResetAt = resetAt;
    }
  }
  const remainingFraction = fractionFromQuota(primary);
  return {
    remainingFraction,
    remaining: toFiniteNumber(primary?.remaining),
    total: toFiniteNumber(primary?.total),
    resetAt: primary?.resetAt || null,
    blockingResetAt,
    unlimited: primary?.unlimited === true,
    primaryKey,
    blockingExhausted,
    unknown: remainingFraction === null && !primary,
    fetchedAt: Date.now(),
  };
}

export function compareConnectionsByRemaining(a, b) {
  const sa = a._quotaSnapshot || {};
  const sb = b._quotaSnapshot || {};
  const fa = sa.unknown ? -1 : toFiniteNumber(sa.remainingFraction, -1);
  const fb = sb.unknown ? -1 : toFiniteNumber(sb.remainingFraction, -1);
  if (fb !== fa) return fb - fa;
  const ba = toFiniteNumber(a.backoffLevel, 0);
  const bb = toFiniteNumber(b.backoffLevel, 0);
  if (ba !== bb) return ba - bb;
  const ta = a.lastUsedAt ? Date.parse(a.lastUsedAt) : 0;
  const tb = b.lastUsedAt ? Date.parse(b.lastUsedAt) : 0;
  if (ta !== tb) return ta - tb; // older first
  return String(a.id || "").localeCompare(String(b.id || ""));
}

export function sortConnectionsByRemaining(connections) {
  return [...(connections || [])].sort(compareConnectionsByRemaining);
}

export function createQuotaSnapshotCache({
  ttlMs = DEFAULT_QUOTA_CACHE_TTL_MS,
  staleOkMs = DEFAULT_STALE_OK_MS,
  now = () => Date.now(),
  getGeneration = () => 0,
} = {}) {
  const values = new Map();
  const inflight = new Map();
  let generation = getGeneration();

  function syncGeneration() {
    const current = getGeneration();
    if (generation !== current) {
      generation = current;
      values.clear();
      inflight.clear();
    }
    return generation;
  }

  function get(connectionId) {
    syncGeneration();
    return values.get(connectionId) || null;
  }

  function set(connectionId, snap) {
    syncGeneration();
    values.set(connectionId, snap);
    // Recovery can publish a newer observation while an older overlapping
    // advisory read is still settling. Neither its success nor its failure
    // owns this value any more.
    const active = inflight.get(connectionId);
    if (active) active.superseded = true;
  }

  function getInFlight(connectionId) {
    syncGeneration();
    return inflight.get(connectionId)?.promise;
  }

  function withinAge(snapshot, limit) {
    if (!snapshot || limit <= 0) return false;
    const age = now() - snapshot.fetchedAt;
    return age >= 0 && age < limit;
  }

  async function getOrFetch(connectionId, fetcher) {
    const version = syncGeneration();
    const cached = values.get(connectionId);
    if (withinAge(cached, ttlMs)) return cached;

    const active = inflight.get(connectionId);
    if (active) return active.promise;

    const pending = {};
    inflight.set(connectionId, pending);
    pending.promise = (async () => {
      try {
        const snap = await fetcher();
        // The fetcher closes over credentials that an import may have replaced.
        // Discard it instead of publishing or retrying with those credentials.
        if (version !== syncGeneration()) return null;
        if (pending.superseded) return ttlMs === 0 ? null : get(connectionId);
        const stored = { ...snap, fetchedAt: snap.fetchedAt ?? now(), stale: false };
        values.set(connectionId, stored);
        return stored;
      } catch (err) {
        if (version !== syncGeneration()) return null;
        if (pending.superseded) return ttlMs === 0 ? null : get(connectionId);
        // A zero-TTL value is only a witness for overlapping selectors.
        // A failed recheck invalidates that witness, even after a clock rewind.
        if (ttlMs === 0) values.delete(connectionId);
        else if (withinAge(cached, staleOkMs)) return { ...cached, stale: true };
        return {
          remainingFraction: null,
          unknown: true,
          blockingExhausted: false,
          fetchedAt: now(),
          stale: true,
          error: String(err?.message || err),
        };
      } finally {
        if (inflight.get(connectionId) === pending) inflight.delete(connectionId);
      }
    })();

    return pending.promise;
  }

  return { get, set, getInFlight, getOrFetch };
}
