import { createHash } from "node:crypto";
import { UPSTREAM_QUOTA_TIMEOUT_MS } from "../../config/runtimeConfig.js";
import { CACHE_LIMITS, setBounded } from "../../utils/boundedCache.js";
import { parseQuotaTimestamp } from "../../utils/error.js";
import { retryAfterDateMs } from "../accountFallback.js";
import { createRefreshOperation, getRefreshProxyKey, waitForRefresh } from "../tokenRefresh/dedup.js";

// Usage APIs return explicit-zone deadlines or Unix seconds/milliseconds. Do
// not let Date.parse roll invalid calendar dates or infer the server timezone.
export function quotaResetTime(value) {
  let ms;
  if (typeof value === "number" || (typeof value === "string" && /^\d{10}(?:\d{3})?$/.test(value))) {
    const timestamp = Number(value);
    if (timestamp >= 1e9 && timestamp < 1e10) ms = Math.ceil(timestamp * 1000);
    else if (Number.isInteger(timestamp) && timestamp >= 1e12 && timestamp < 1e13) ms = timestamp;
  } else {
    ms = parseQuotaTimestamp(value);
  }
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function quotaReadKey(token, proxy, accountId) {
  return createHash("sha256").update(JSON.stringify([token, getRefreshProxyKey(proxy), accountId])).digest("hex");
}

// A quota endpoint's throttle is not a subscription reset, an account lock,
// or permission to replay inference. Keep only the bounded private deadline.
export function createQuotaCooldown(fallbackMs) {
  const deadlines = new Map();
  return {
    active(key) {
      const until = deadlines.get(key);
      const remaining = until - Date.now();
      if (remaining > 0 && remaining <= 300_000) return true;
      if (until) deadlines.delete(key);
      return false;
    },
    start(key, retryAfter) {
      const now = Date.now();
      const text = retryAfter?.trim();
      const ms = text && text.length <= 64 ? retryAfterDateMs(text, now) : null;
      const valid = ms != null && (/^\d+$/.test(text) || new Date(ms).toUTCString() === text);
      const delay = valid ? Math.max(15_000, Math.min(300_000, ms - now)) : fallbackMs;
      setBounded(deadlines, key, now + delay, CACHE_LIMITS.oauthCooldown);
    },
  };
}

// For dashboard/advisory GETs only. Strict selection, recovery, and explicit
// generation checks must not rely on an earlier consumer's cached evidence.
export function createQuotaReader(ttlMs) {
  const entries = new Map();
  const pending = new Map();
  let active = 0;
  async function read(key, { signal, force } = {}, load) {
    signal?.throwIfAborted();
    const cached = entries.get(key);
    if (!force && cached) {
      const now = Date.now();
      if (now >= cached.observedAt && now < cached.expiresAt) {
        // The dashboard measures freshness on its own clock. A new subscriber
        // must not turn an older provider observation into a fresh reading.
        return { ...cached.result, quotaAgeMs: now - cached.observedAt };
      }
    }
    if (cached) entries.delete(key);
    let operation = pending.get(key);
    if (force || !operation || operation.controller.signal.aborted || operation.deadline.aborted) {
      if (active >= CACHE_LIMITS.usageCache) throw new Error("Quota probe capacity exceeded");
      active++;
      operation = createRefreshOperation(async transportSignal => {
        const result = await load(transportSignal, () => pending.get(key) === operation);
        transportSignal.throwIfAborted();
        if (pending.get(key) === operation && result?.quotas && !result.message && !result.organizationUsage) {
          const observedAt = Date.now();
          let expiresAt = observedAt + ttlMs;
          let measured = false;
          for (const quota of Object.values(result.quotas)) {
            if (!quota || !Number.isFinite(quota.used)) return result;
            measured = true;
            if (quota.resetAt != null) expiresAt = Math.min(expiresAt, Date.parse(quota.resetAt));
          }
          if (measured && expiresAt > observedAt) {
            setBounded(entries, key, { result, observedAt, expiresAt }, CACHE_LIMITS.usageCache);
          }
        }
        return result;
      });
      operation.deadline = AbortSignal.timeout(UPSTREAM_QUOTA_TIMEOUT_MS);
      // The operation can be cancelled before its first microtask runs.
      const release = () => {
        active--;
        if (pending.get(key) === operation) pending.delete(key);
      };
      operation.promise.then(release, release);
      pending.set(key, operation);
    }
    return waitForRefresh(operation, signal ? AbortSignal.any([signal, operation.deadline]) : operation.deadline);
  }

  // A remote mutation invalidates even an already-running pre-mutation GET.
  // Do not let that response repopulate the cache or reach a waiting reader.
  read.invalidate = key => {
    entries.delete(key);
    pending.get(key)?.controller.abort();
    pending.delete(key);
  };
  return read;
}
