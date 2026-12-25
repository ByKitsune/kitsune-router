// Background proactive OAuth token refresh — independent of inbound requests.
// Fail-open everywhere: tick errors and per-connection failures never kill the interval.

import * as log from "../utils/logger.js";
import { shouldRefreshCredentials } from "open-sse/services/oauthCredentialManager.js";
import { validToken } from "open-sse/services/tokenRefresh/grant.js";
import { safeRefreshErrorType } from "open-sse/utils/oauthDiagnostics.js";
import { isShuttingDown } from "../../lib/shutdownLifecycle.js";

/** Refresh when expiry is within 30 minutes (or the provider on-request lead, whichever larger). */
export const BACKGROUND_REFRESH_LEAD_MS = 30 * 60 * 1000;
const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;
const INITIAL_DELAY_MS = 10 * 1000;
// Reserve transport and grant capacity for interactive callers even when a
// large batch of idle connections expires together.
const REFRESH_CONCURRENCY = 4;

let started = false;
let intervalHandle = null;
let initialTimeoutHandle = null;
let tickRunning = false;
let activeTick = null;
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

/**
 * Apply the request path's expiry, age and provider-policy rules with a
 * longer minimum lead for scheduled renewals.
 *
 * @param {Array<object>} connections
 * @param {number} [nowMs]
 * @returns {Array<object>}
 */
export function selectConnectionsNeedingRefresh(connections, nowMs = Date.now()) {
  if (!Array.isArray(connections) || connections.length === 0) return [];

  const out = [];
  for (const conn of connections) {
    if (!conn?.provider || !validToken(conn.refreshToken) || !/^o_?auth$/i.test(conn.authType)) continue;
    if (shouldRefreshCredentials(conn.provider, conn, nowMs, BACKGROUND_REFRESH_LEAD_MS)) out.push(conn);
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
    backgroundLeadMs: BACKGROUND_REFRESH_LEAD_MS, importRevision: selection.importRevision, signal,
  });
}

/**
 * One scheduler tick. Fail-open at top level and per connection.
 * @param {{ loadConnections?: Function, refreshConnection?: Function }} [deps]
 */
export function runBackgroundTokenRefreshTick(deps = {}) {
  if (tickRunning || isDraining()) return Promise.resolve();
  tickRunning = true;
  const task = runTick(deps, new AbortController().signal);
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

    const selection = {};
    const connections = await load(selection);
    if (isDraining()) return;
    signal.throwIfAborted();
    const due = selectConnectionsNeedingRefresh(connections, Date.now());

    if (due.length === 0) {
      log.debug("BG_TOKEN_REFRESH", "No connections due for refresh", {
        active: Array.isArray(connections) ? connections.length : 0,
      });
      return;
    }

    log.info("BG_TOKEN_REFRESH", "Refreshing due OAuth connections", { due: due.length });

    let next = 0;
    async function worker() {
      while (!isDraining() && next < due.length) {
        signal.throwIfAborted();
        const conn = due[next++];
        try {
          await refresh(conn, signal, selection);
        } catch (err) {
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
    log.warn("BG_TOKEN_REFRESH", "Tick failed (swallowed)", {
      error: safeRefreshErrorType(err),
    });
  } finally {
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
