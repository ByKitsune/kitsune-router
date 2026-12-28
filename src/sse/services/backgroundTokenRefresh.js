// Background proactive OAuth token refresh — independent of inbound requests.
// Fail-open everywhere: tick errors and per-connection failures never kill the interval.

import * as log from "../utils/logger.js";
import { createHash } from "node:crypto";
import { getRefreshLeadMs, supportsRefreshGrant } from "open-sse/services/tokenRefresh.js";
import { shouldRefreshCredentials } from "open-sse/services/oauthCredentialManager.js";
import { permitsRefresh, validToken } from "open-sse/services/tokenRefresh/grant.js";
import { parseOAuthTimeMs } from "open-sse/services/tokenRefresh/time.js";
import { safeRefreshErrorType } from "open-sse/utils/oauthDiagnostics.js";
import { isShuttingDown } from "../../lib/shutdownLifecycle.js";

/** Refresh when expiry is within 30 minutes (or the provider on-request lead, whichever larger). */
export const BACKGROUND_REFRESH_LEAD_MS = 30 * 60 * 1000;
const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;
const INITIAL_DELAY_MS = 10 * 1000;
const SIGN_IN_NOTICE_MS = 3 * 24 * 60 * 60 * 1000;
// Reserve transport and grant capacity for interactive callers even when a
// large batch of idle connections expires together.
const REFRESH_CONCURRENCY = 4;

let started = false;
let intervalHandle = null;
let initialTimeoutHandle = null;
let tickRunning = false;
let activeTick = null;
let pendingAdmission = null;
let nextAdmissionAt = 0;
let notifiedLogins = new Map();
let draining = false;

function isTruthyEnv(value) {
  if (value == null || value === "") return false;
  const v = String(value).trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

function isNonServerRuntime() {
  if (typeof window !== "undefined") return true;
  const phase = process.env.NEXT_PHASE || "";
  if (
    phase === "phase-production-build" ||
    phase === "phase-export" ||
    phase === "phase-static"
  ) {
    return true;
  }
  // Next.js build / static generation markers
  if (process.env.NEXT_RUNTIME === "edge") return true;
  return false;
}

// Track only active logins currently inside the notice window. An ordinary
// bearer rotation or a metadata edit does not warrant a second warning.
function notifyExpiringLogins(connections, nowMs) {
  const current = new Map();
  for (const row of connections) {
    if (row?.provider !== "claude" || !row.id || !validToken(row.refreshToken)) continue;
    const end = parseOAuthTimeMs(row.providerSpecificData?.refreshTokenExpiresAt);
    if (end === null || end <= nowMs || end - nowMs > SIGN_IN_NOTICE_MS || !permitsRefresh(row, nowMs)) continue;
    current.set(row.id, end);
    if (notifiedLogins.get(row.id) !== end) {
      log.warn("BG_TOKEN_REFRESH", "Claude sign-in expires soon; sign in again before the deadline", {
        id: row.id, expiresAt: new Date(end).toISOString(),
      });
    }
  }
  notifiedLogins = current;
}

function positiveSetting(value, maximum) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 && n <= maximum ? n : 0;
}

function backgroundLead(connection, jitterSeconds) {
  if (!jitterSeconds || !connection.id) return BACKGROUND_REFRESH_LEAD_MS;
  // Advance only the scheduled expiry check. Do not randomize the request
  // path, a provider's age ceiling, or the grant endpoint's retry deadline.
  const seed = createHash("sha256").update(connection.id).digest().readUInt32BE(0);
  return Math.max(BACKGROUND_REFRESH_LEAD_MS, getRefreshLeadMs(connection.provider))
    + seed % (jitterSeconds * 1000 + 1);
}

// Keep the rate gate between ticks, including an early boot pass. Rechecking
// the monotonic clock after wake prevents overdue timers from firing in a burst.
async function admitScheduledRefresh(spacingMs, signal) {
  for (;;) {
    signal.throwIfAborted();
    const now = performance.now();
    if (now >= nextAdmissionAt) {
      nextAdmissionAt = now + spacingMs;
      return;
    }
    await new Promise(resolve => {
      const timer = setTimeout(finish, Math.ceil(nextAdmissionAt - now));
      function finish() {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      }
      signal.addEventListener("abort", finish, { once: true });
    });
  }
}

/**
 * Apply the request path's expiry, age and provider-policy rules with a
 * longer minimum lead for scheduled renewals.
 *
 * @param {Array<object>} connections
 * @param {number} [nowMs]
 * @returns {Array<object>}
 */
export function selectConnectionsNeedingRefresh(connections, nowMs = Date.now(),
  jitterSeconds = positiveSetting(process.env.KITSUNE_ROUTER_BACKGROUND_REFRESH_JITTER_SECONDS, 3600)) {
  if (!Array.isArray(connections) || connections.length === 0) return [];

  const out = [];
  for (const conn of connections) {
    if (!conn?.provider || !validToken(conn.refreshToken) || !/^o_?auth$/i.test(conn.authType)) continue;
    if (!supportsRefreshGrant(conn.provider) || conn.providerSpecificData?.authMethod === "api_key") continue;
    if (shouldRefreshCredentials(conn.provider, conn, nowMs, backgroundLead(conn, jitterSeconds))) out.push(conn);
  }
  return out;
}

function isDraining() {
  return draining || isShuttingDown();
}

async function loadActiveConnections(selection) {
  // Dynamic import avoids circular load with db / app graph at module eval time.
  const { getProviderConnections } = await import("../../lib/db/repos/connectionsRepo.js");
  if (isDraining()) return [];
  return getProviderConnections({ isActive: true }, selection);
}

async function refreshOne(connection, signal, selection) {
  const { checkAndRefreshToken } = await import("./tokenRefresh.js");
  if (isDraining()) return;
  return checkAndRefreshToken(connection.provider, connection, {
    backgroundLeadMs: backgroundLead(connection, selection.jitterSeconds), importRevision: selection.importRevision, signal,
  });
}

/**
 * One scheduler tick. Fail-open at top level and per connection.
 * @param {{ loadConnections?: Function, refreshConnection?: Function, signal?: AbortSignal }} [deps]
 */
export function runBackgroundTokenRefreshTick(deps = {}) {
  if (tickRunning || isDraining() || deps.signal?.aborted) return Promise.resolve();
  tickRunning = true;
  pendingAdmission = new AbortController();
  const task = runTick(deps, deps.signal ?? new AbortController().signal);
  activeTick = task;
  task.finally(() => {
    if (activeTick === task) activeTick = null;
  }).catch(() => {});
  return task;
}

async function runTick(deps, signal) {
  try {
    const load = deps.loadConnections || loadActiveConnections;
    const refresh = deps.refreshConnection || refreshOne;

    const selection = { jitterSeconds: positiveSetting(process.env.KITSUNE_ROUTER_BACKGROUND_REFRESH_JITTER_SECONDS, 3600) };
    const rate = positiveSetting(process.env.KITSUNE_ROUTER_BACKGROUND_REFRESH_MAX_PER_MINUTE, 60_000);
    const admission = AbortSignal.any([signal, pendingAdmission.signal]);
    const connections = await load(selection);
    if (isDraining() || admission.aborted) return;
    const now = Date.now();
    if (Array.isArray(connections)) notifyExpiringLogins(connections, now);
    const due = selectConnectionsNeedingRefresh(connections, now, selection.jitterSeconds);

    if (due.length === 0) {
      log.debug("BG_TOKEN_REFRESH", "No connections due for refresh", {
        active: Array.isArray(connections) ? connections.length : 0,
      });
      return;
    }

    log.info("BG_TOKEN_REFRESH", "Refreshing due OAuth connections", { due: due.length });

    let next = 0;
    async function worker() {
      while (!isDraining() && !admission.aborted && next < due.length) {
        const conn = due[next++];
        if (rate) await admitScheduledRefresh(60_000 / rate, admission);
        if (isDraining() || admission.aborted) return;
        try {
          await refresh(conn, signal, selection);
        } catch (err) {
          if (signal.aborted) return;
          if (err?.code === "STALE_CONNECTION_WRITE") continue;
          log.warn("BG_TOKEN_REFRESH", "Connection refresh failed (swallowed)", {
            id: conn.id,
            provider: conn.provider,
            error: safeRefreshErrorType(err),
          });
        }
      }
    }
    await Promise.allSettled(Array.from({ length: Math.min(due.length, REFRESH_CONCURRENCY) }, worker));
  } catch (err) {
    if (signal.aborted) return;
    log.warn("BG_TOKEN_REFRESH", "Tick failed (swallowed)", {
      error: safeRefreshErrorType(err),
    });
  } finally {
    pendingAdmission = null;
    tickRunning = false;
  }
}

/**
 * Start the background interval. Safe to call multiple times (no-op if already started).
 * @param {{ intervalMs?: number }} [opts]
 * @returns {boolean} true if started this call
 */
export function startBackgroundTokenRefresh({ intervalMs } = {}) {
  if (started || isDraining()) return false;
  if (isTruthyEnv(process.env.DISABLE_BACKGROUND_TOKEN_REFRESH)) {
    log.info("BG_TOKEN_REFRESH", "Disabled via DISABLE_BACKGROUND_TOKEN_REFRESH");
    return false;
  }
  if (isNonServerRuntime()) {
    log.debug("BG_TOKEN_REFRESH", "Skip start outside long-running server runtime");
    return false;
  }

  started = true;
  // Out-of-range timers otherwise collapse to a one-millisecond hot loop.
  const period = Number.isSafeInteger(intervalMs) && intervalMs > 0 && intervalMs <= 2_147_483_647
    ? intervalMs : DEFAULT_INTERVAL_MS;

  const safeTick = () => {
    runBackgroundTokenRefreshTick().catch((err) => {
      log.warn("BG_TOKEN_REFRESH", "Unhandled tick rejection (swallowed)", {
        error: safeRefreshErrorType(err),
      });
    });
  };

  // First pass soon after boot so idle connections don't wait a full interval.
  initialTimeoutHandle = setTimeout(safeTick, INITIAL_DELAY_MS);
  if (initialTimeoutHandle.unref) initialTimeoutHandle.unref();

  intervalHandle = setInterval(safeTick, period);
  if (intervalHandle.unref) intervalHandle.unref();

  log.info("BG_TOKEN_REFRESH", "Scheduler started", {
    intervalMs: period,
    initialDelayMs: INITIAL_DELAY_MS,
    leadMs: BACKGROUND_REFRESH_LEAD_MS,
  });
  return true;
}

export function stopBackgroundTokenRefresh({ drain = false } = {}) {
  if (drain) draining = true;
  // Stop queued starts promptly; an admitted rotating proof must still drain.
  pendingAdmission?.abort();
  if (initialTimeoutHandle) {
    clearTimeout(initialTimeoutHandle);
    initialTimeoutHandle = null;
  }
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
  if (started) {
    started = false;
    log.info("BG_TOKEN_REFRESH", "Scheduler stopped");
  }
  return drain ? activeTick || Promise.resolve() : undefined;
}
