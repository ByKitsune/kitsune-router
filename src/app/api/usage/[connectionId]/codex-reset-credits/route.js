import "open-sse/index.js";

import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";
import { getAdapterSync } from "@/lib/db/driver.js";
import { acquireCodexResetLease } from "@/lib/db/helpers/codexResetLease.js";
import { getProviderConnectionById } from "@/lib/localDb";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { UPSTREAM_QUOTA_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import {
  CodexResetAuthError, consumeCodexRateLimitResetCredit, getCodexAccountId, getCodexRateLimitResetCredits, isCodexResetToken,
} from "open-sse/services/usage.js";
import { getAccountRoutingPolicy } from "open-sse/utils/accountTransport.js";
import { readMediaBody } from "open-sse/utils/mediaBody.js";
import { refreshAndUpdateCredentials } from "../route.js";

const headers = { "Cache-Control": "private, no-store", "x-should-retry": "false" };
const json = (body, status = 200) => Response.json(body, { status, headers });
const failure = (status, message, code) => json({ code, reset: false, windows_reset: 0, message }, status);
const unauthorized = () => failure(401, "Re-authorize the Codex connection.", "codex_auth_required");
const changed = () => failure(409, "Codex connection changed. Review the account before trying again.", "connection_changed");
const unavailable = () => failure(409, "The selected Codex reset credit is no longer available. Review the credit list.", "no_credit");

function crossOrigin(request) {
  const site = request.headers.get("sec-fetch-site");
  if (site) return site !== "same-origin" && site !== "none";
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host !== (request.headers.get("host") || new URL(request.url).host);
  } catch {
    return true;
  }
}

function earliestCredit({ availableCount, credits }) {
  if (!Number.isSafeInteger(availableCount) || availableCount < 1) return null;
  const now = Date.now();
  let selected = null;
  for (const credit of credits) {
    if (credit.status !== "available" || !credit.id || !(Date.parse(credit.expiresAt) > now)
        || Date.parse(credit.grantedAt) > now) continue;
    // The service returns normalized UTC timestamps. Keep listing order on ties.
    if (!selected || credit.expiresAt < selected.expiresAt) selected = credit;
  }
  if (selected && credits.some(credit => credit !== selected && credit.id === selected.id)) return null;
  return selected;
}

async function handleAccount(original, redeem, action) {
  const { signal, checkDeadline } = action;
  const proxyConfig = await resolveConnectionProxyConfig(original.providerSpecificData);
  checkDeadline();
  const policy = getAccountRoutingPolicy(original, proxyConfig);
  const revision = original._writeFence?.importRevision;
  const metadata = JSON.stringify(original.providerSpecificData);
  let connection = original;
  const current = row => {
    const owned = !redeem || action.lease.isCurrent();
    checkDeadline();
    return owned && row?.id === original.id && row.provider === original.provider
      && row.authType === original.authType && row.isActive === original.isActive
      && row._writeFence?.importRevision === revision
      && row.accessToken === connection.accessToken && row.refreshToken === connection.refreshToken
      && row.idToken === connection.idToken
      && JSON.stringify(row.providerSpecificData) === metadata;
  };

  async function refresh(force) {
    try {
      const result = await refreshAndUpdateCredentials(connection, force, policy, current, signal);
      checkDeadline();
      if (!isCodexResetToken(result.connection.accessToken)
          || (force && (!result.refreshed || result.connection.accessToken === connection.accessToken))) return unauthorized();
      connection = result.connection;
      return null;
    } catch (error) {
      checkDeadline();
      return error?.code === "STALE_CONNECTION_WRITE" ? changed() : unauthorized();
    }
  }

  if (connection.authType === "oauth") {
    const error = await refresh(false);
    if (error) return error;
  }

  let selected;
  let redeemRequestId;
  async function attempt() {
    checkDeadline();
    if (!selected) {
      const list = await getCodexRateLimitResetCredits(connection.accessToken, policy, original.providerSpecificData, { signal });
      if (!redeem) return json(list);
      selected = earliestCredit(list);
      if (!selected) return failure(409, "No Codex reset credits available.", "no_credit");
      redeemRequestId = crypto.randomUUID();
    }

    // The list or an OAuth refresh can outlive a connection edit or an import.
    const latest = await getProviderConnectionById(original.id);
    if (!current(latest)) return changed();
    if (Date.parse(selected.expiresAt) <= Date.now()) return unavailable();
    action.unconfirmed = true;
    const result = await consumeCodexRateLimitResetCredit(
      latest.accessToken, redeemRequestId, policy, selected.id, original.providerSpecificData, { signal },
    );
    action.unconfirmed = false;
    if (!result.ok) return unavailable();
    return json({ code: result.code, reset: true, windows_reset: result.windowsReset, redeemRequestId, credit: result.credit });
  }

  try {
    return await attempt();
  } catch (error) {
    checkDeadline();
    if (!(error instanceof CodexResetAuthError)) throw error;
    action.unconfirmed = false;
    if (connection.authType !== "oauth" || !isCodexResetToken(connection.refreshToken)) return unauthorized();
    // Retry only a definite authentication rejection, once. A selected credit
    // and its server-generated redemption ID belong to the entire action.
    const denied = await refresh(true);
    return denied || attempt();
  }
}

async function handle(request, { params }, redeem) {
  const deadline = Date.now() + UPSTREAM_QUOTA_TIMEOUT_MS;
  const stopAt = performance.now() + UPSTREAM_QUOTA_TIMEOUT_MS;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(UPSTREAM_QUOTA_TIMEOUT_MS)]);
  const action = {
    signal, lease: null, unconfirmed: false,
    checkDeadline() {
      signal.throwIfAborted();
      // A synchronous SQLite wait can delay delivery of the timeout signal.
      if (Date.now() >= deadline || performance.now() >= stopAt) throw new DOMException("Reset timed out", "TimeoutError");
    },
  };
  let onAbort;

  async function run() {
    if (!await hasValidCliToken(request) && !await isAuthenticated(request)) return json({ error: "Unauthorized" }, 401);
    if (redeem && crossOrigin(request)) return json({ error: "Cross-origin request denied" }, 403);
    if (redeem && request.body) {
      // This action takes no caller-controlled credit or idempotency key.
      try {
        await readMediaBody(request, { signal, maxBytes: 0, timeoutMs: UPSTREAM_QUOTA_TIMEOUT_MS });
      } catch {
        signal.throwIfAborted();
        return json({ error: "Codex credit reset takes no request body." }, 400);
      }
    }

    const { connectionId } = await params;
    const connection = await getProviderConnectionById(connectionId);
    action.checkDeadline();
    if (!connection) return json({ error: "Connection not found" }, 404);
    if (connection.provider !== "codex" || !["oauth", "access_token"].includes(connection.authType)) {
      return json({ error: "Codex reset credits require a Codex OAuth or access-token connection." }, 400);
    }
    if (!isCodexResetToken(connection.accessToken)
        || (connection.authType === "oauth" && connection.refreshToken && !isCodexResetToken(connection.refreshToken))) {
      return unauthorized();
    }
    if (redeem) {
      if (connection.isActive === false) return changed();
      const accountId = getCodexAccountId(connection.providerSpecificData);
      // The connection lookup initialized this adapter. All route bundles and
      // same-host workers contend on both scopes before listing any credits.
      action.lease = acquireCodexResetLease(getAdapterSync(), connection, accountId, deadline + UPSTREAM_QUOTA_TIMEOUT_MS);
      action.checkDeadline();
      if (!action.lease) return failure(409, "A Codex reset is already in progress for this account.", "reset_in_progress");
    }
    return handleAccount(connection, redeem, action);
  }

  try {
    signal.throwIfAborted();
    const stopped = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    // Even a stalled dependency cannot extend the caller's deadline. Late
    // grants can still settle, but all dispatches check this same signal.
    return await Promise.race([run(), stopped]);
  } catch (error) {
    if (request.signal.aborted) return json({ error: "Request cancelled" }, 499);
    if (error instanceof CodexResetAuthError) {
      action.unconfirmed = false;
      return unauthorized();
    }
    return json({ error: redeem
      ? "Could not confirm the Codex reset. Check usage and credits before trying again."
      : "Unable to load Codex reset credits." }, signal.aborted || error?.name === "TimeoutError" ? 504 : 502);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
    // If delivery is uncertain, retain the lease through its recovery margin.
    // Never turn a confirmed redemption into a retryable error on cleanup failure.
    if (action.lease && !action.unconfirmed) {
      try { action.lease.release(); }
      catch { console.warn("[Codex Reset Credits] Could not release reset lease; waiting for expiry."); }
    }
  }
}

export async function GET(request, context) {
  return handle(request, context, false);
}

export async function POST(request, context) {
  return handle(request, context, true);
}
