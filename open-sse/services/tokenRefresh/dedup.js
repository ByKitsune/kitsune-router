import { createHash } from "node:crypto";
import { UPSTREAM_DELIVERY_UNCONFIRMED, unconfirmedDelivery } from "../../config/accountTransport.js";
import { singleUseRefresh } from "./grant.js";
import { parseExpiresIn, parseTimeMs } from "./time.js";

const REFRESH_RESULT_TTL_MS = 10_000;
const ROTATED_PROOF_TTL_MS = 5 * 60_000;
export const MAX_DEDUP_CACHE_SIZE = 500;
const refreshDedupCache = new Map();
// Only one transport can own a rotating or uncertain proof. Never return a
// grant to a different route; the secondary index lives exactly as long as
// the corresponding bounded cache entry.
const exclusiveRoutes = new Map();
const grantTimes = new WeakMap();
const commitSignals = new WeakSet();
const retryDeadlines = new WeakMap();

// A late subscriber must not restart a grant's lifetime at cache lookup time.
export function getGrantTime(grant, fallback = Date.now()) {
  return grantTimes.get(grant) ?? fallback;
}

export function deferRefreshUntil(signal, deadline) {
  if (deadline > Date.now()) retryDeadlines.set(signal, deadline);
}

function proofKey(provider, oldToken) {
  return JSON.stringify([provider, createHash("sha256").update(oldToken).digest("hex")]);
}

function forget(key, entry) {
  refreshDedupCache.delete(key);
  if (entry.proof) exclusiveRoutes.delete(entry.proof);
}

// Periodic sweep to clean up expired cache entries and prevent memory leaks
const sweepInterval = setInterval(() => {
  const now = Date.now();
  for (const [key, val] of refreshDedupCache.entries()) {
    if (!val.promise && val.expiresAt && val.expiresAt <= now) {
      forget(key, val);
    }
  }
}, 60_000);

if (sweepInterval.unref) sweepInterval.unref();

function evictOldestIfNeeded() {
  if (refreshDedupCache.size >= MAX_DEDUP_CACHE_SIZE) {
    const now = Date.now();
    // Try to evict expired entry first
    for (const [key, val] of refreshDedupCache.entries()) {
      if (!val.promise && val.expiresAt && val.expiresAt <= now) {
        forget(key, val);
        if (refreshDedupCache.size < MAX_DEDUP_CACHE_SIZE) return;
      }
    }
    // Only completed results may be evicted. Forgetting an in-flight grant
    // starts a second refresh for the same rotating token and can invalidate
    // the credentials that the first caller is about to persist.
    for (const [key, val] of refreshDedupCache) {
      if (!val.promise) {
        forget(key, val);
        return;
      }
    }
    // Bound both memory and concurrent work without breaking single-flight.
    // Existing keys are admitted above; new grants must wait for capacity.
    throw Object.assign(new Error("Token refresh capacity exhausted; retry after an active refresh completes"), {
      code: "TOKEN_REFRESH_CAPACITY_EXCEEDED",
    });
  }
}

// Match the transport policy without retaining relay and proxy credentials in
// callers' cache keys. A changed secret still partitions the operation.
export function getRefreshProxyKey(proxyOptions = null) {
  const normalize = (value) => typeof value === "string" ? value.trim() : "";
  const poolId = normalize(proxyOptions?.proxyPoolId ?? proxyOptions?.connectionProxyPoolId);
  return createHash("sha256").update(JSON.stringify([
    proxyOptions?.enabled === true || proxyOptions?.connectionProxyEnabled === true,
    normalize(proxyOptions?.url ?? proxyOptions?.connectionProxyUrl),
    normalize(proxyOptions?.noProxy ?? proxyOptions?.connectionNoProxy),
    proxyOptions?.strictProxy === true,
    normalize(proxyOptions?.vercelRelayUrl),
    poolId === "__none__" ? "" : poolId,
  ])).digest("hex");
}

// An operation owns its transport signal; callers own only their subscriptions.
// Deferring dispatch one microtask also prevents a same-turn cancellation from
// starting a new OAuth request. A credential commit already in progress may
// finish, but no follow-up network operation may ignore this signal.
export function createRefreshOperation(fn, { retainGrant = false } = {}) {
  const operation = { controller: new AbortController(), waiters: 0, settled: false };
  if (retainGrant) commitSignals.add(operation.controller.signal);
  operation.promise = Promise.resolve().then(() => {
    operation.controller.signal.throwIfAborted();
    return fn(operation.controller.signal);
  }).finally(() => { operation.settled = true; });
  // Every waiter may leave before the shared transport rejects.
  operation.promise.catch(() => {});
  return operation;
}

export function waitForRefresh(operation, signal = null) {
  signal?.throwIfAborted();
  operation.waiters++;
  return new Promise((resolve, reject) => {
    let finished = false;
    const release = () => {
      if (finished) return false;
      finished = true;
      operation.waiters--;
      signal?.removeEventListener("abort", onAbort);
      return true;
    };
    const onAbort = () => {
      if (!release()) return;
      if (!operation.waiters && !operation.settled) operation.controller.abort(signal.reason);
      // HTTP subscribers leave immediately. Internal persistence owners also
      // stop transport, but observe this exact operation until it settles: a
      // successful rotation can still win the race with abort. Never acquire
      // another grant, adopt a negative result, or issue follow-up I/O here.
      if (commitSignals.has(signal)) {
        operation.promise.then(value => {
          if (hasAcquiredToken(value)) resolve(value);
          else reject(signal.reason);
        }, () => reject(signal.reason));
      } else reject(signal.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    operation.promise.then(value => {
      if (release()) resolve(value);
    }, error => {
      if (release()) reject(error);
    });
    if (signal?.aborted) onAbort();
  });
}

function hasAcquiredToken(result) {
  return !!(result?.accessToken || result?.apiKey || result?.token || result?.copilotToken);
}

// Credential commits may need an already-running result after the last HTTP
// waiter cancels optional post-grant enrichment. This observation never invokes
// a refresh function or starts I/O, including on a cache miss.
export async function getAcquiredRefreshResult(provider, oldToken, proxyOptions = null) {
  const key = proofKey(provider, oldToken) + getRefreshProxyKey(proxyOptions);
  const entry = refreshDedupCache.get(key);
  if (!entry) return null;
  try {
    const result = entry.promise ? await entry.promise : entry.expiresAt > Date.now() ? entry.result : null;
    return hasAcquiredToken(result) ? result : null;
  } catch {
    return null;
  }
}

export async function dedupRefresh(provider, oldToken, fn, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!oldToken) return waitForRefresh(createRefreshOperation(fn), signal);
  const proof = proofKey(provider, oldToken);
  const key = proof + getRefreshProxyKey(proxyOptions);
  const owner = exclusiveRoutes.get(proof);
  if (owner && owner !== key) {
    const other = refreshDedupCache.get(owner);
    if (other.promise) throw new Error("[ProxyFetch] Credential renewal already in progress on a different route");
    if (other.expiresAt > Date.now()) {
      if (other.unconfirmed || other.expiresAt === Infinity) throw unconfirmedDelivery();
      throw Object.assign(new Error("Credential has rotated on a different route"), { code: "STALE_CONNECTION_WRITE" });
    }
    forget(owner, other);
  }
  const hit = refreshDedupCache.get(key);
  if (hit) {
    if (hit.promise) {
      if (!hit.controller.signal.aborted) {
        log?.info?.("TOKEN_REFRESH", `Reusing in-flight refresh for ${provider}`);
        return waitForRefresh(hit, signal);
      }
      // Cancellation cannot undo a provider-side rotation. Let the aborted
      // transport settle before reusing its old token; keep any acquired result.
      let acquired;
      try { acquired = await waitForRefresh(hit, signal); }
      catch { signal?.throwIfAborted(); }
      signal?.throwIfAborted();
      if (hasAcquiredToken(acquired)) return acquired;
      if (refreshDedupCache.get(key) === hit) forget(key, hit);
      return dedupRefresh(provider, oldToken, fn, log, proxyOptions, signal);
    }
    if (hit.expiresAt > Date.now()) {
      if (hit.unconfirmed) throw unconfirmedDelivery();
      // The old proof is spent. Do not serve a cached bearer past its own
      // deadline, and do not POST the previous proof to replace it.
      if (hit.bearerDeadline <= Date.now()) return null;
      log?.info?.("TOKEN_REFRESH", `Reusing recent refresh result for ${provider}`);
      return hit.result;
    }
    forget(key, hit);
  }

  evictOldestIfNeeded();

  const operation = createRefreshOperation(fn);
  const singleUse = singleUseRefresh(provider);
  if (singleUse) {
    operation.proof = proof;
    exclusiveRoutes.set(proof, key);
  }
  refreshDedupCache.set(key, operation);
  operation.promise.then(result => {
    if (refreshDedupCache.get(key) !== operation) return;
    const acquired = hasAcquiredToken(result);
    if (operation.controller.signal.aborted && !acquired) {
      forget(key, operation);
      return;
    }
    const now = Date.now();
    if (acquired) grantTimes.set(result, now);
    const retryAt = retryDeadlines.get(operation.controller.signal);
    // Only extend reuse for a real rotation, never a non-rotating token or
    // a service-token exchange. Keep the acquisition instant for late readers.
    const rotated = acquired && singleUse && result.refreshToken && result.refreshToken !== oldToken;
    const seconds = acquired ? parseExpiresIn(result.expiresIn, now) : null;
    const bearerDeadline = acquired
      ? parseTimeMs(result.expiresAt) ?? (seconds === null ? Infinity : now + Math.round(seconds * 1000))
      : Infinity;
    const expiresAt = rotated ? now + ROTATED_PROOF_TTL_MS :
      Math.min(bearerDeadline, Math.max(now + REFRESH_RESULT_TTL_MS, retryAt || 0));
    const exclusive = singleUse && (rotated || expiresAt === Infinity);
    if (singleUse && !exclusive) exclusiveRoutes.delete(proof);
    refreshDedupCache.set(key, { result, expiresAt, bearerDeadline, proof: exclusive ? proof : null });
  }, error => {
    if (refreshDedupCache.get(key) !== operation) return;
    if (singleUse && (retryDeadlines.get(operation.controller.signal) === Infinity
        || (!operation.controller.signal.aborted && error?.code === UPSTREAM_DELIVERY_UNCONFIRMED))) {
      // Keep only the replay veto, never a transport exception or a raw
      // credential. As with other completed entries this is process-bounded.
      refreshDedupCache.set(key, { unconfirmed: true, expiresAt: Infinity, proof: operation.proof });
    } else forget(key, operation);
  });
  return waitForRefresh(operation, signal);
}
