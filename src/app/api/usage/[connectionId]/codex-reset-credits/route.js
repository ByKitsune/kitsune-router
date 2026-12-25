import "open-sse/index.js";

import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";
import { getAdapterSync } from "@/lib/db/driver.js";
import { acquireCodexResetLease } from "@/lib/db/helpers/codexResetLease.js";
import { getProviderConnectionById } from "@/lib/localDb";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { getConnectionHoldStatus } from "@/shared/utils/connectionStatus.js";
import { isConnectionPaused } from "@/shared/utils/quotaCaps.js";
import { UPSTREAM_QUOTA_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { getCredentialExpiryMs } from "open-sse/services/oauthCredentialManager.js";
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
const restricted = () => failure(403, "The Codex account is restricted.", "upstream_account_restricted");
const changed = () => failure(409, "Codex connection changed. Review the account before trying again.", "connection_changed");
const unavailable = () => failure(409, "The selected Codex reset credit is no longer available. Review the credit list.", "no_credit");

function admissionFailure(connection, redeem) {
  const hold = getConnectionHoldStatus(connection);
  if (hold === "restricted") return restricted();
  if (hold === "needs_reauth") return unauthorized();
  // An operator can inspect a valid credential without enabling it for spending.
  if (redeem && (connection.isActive === false || isConnectionPaused(connection))) return changed();
  return null;
}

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
  const revision = original._writeFence?.importRevision;
  const epoch = original.credentialEpoch;
  const metadata = JSON.stringify(original.providerSpecificData);
  const canRefresh = original.authType === "oauth" && original.isActive !== false;
  const proxyConfig = await resolveConnectionProxyConfig(original.providerSpecificData);
  checkDeadline();
  const policy = getAccountRoutingPolicy(original, proxyConfig);
  let connection = original;

  function registrationFailure(row) {
    const owned = !redeem || action.lease.isCurrent();
    checkDeadline();
    // Only our own fenced OAuth rotation may replace the bearer. The original
    // registration, workspace and policy must survive even a same-token edit.
    if (!owned || row?.id !== original.id || row.provider !== original.provider
        || row.authType !== original.authType || row.isActive !== original.isActive
        || row.credentialEpoch !== epoch || row.projectId !== original.projectId
        || row._writeFence?.importRevision !== revision
        || row.accessToken !== connection.accessToken || row.refreshToken !== connection.refreshToken
        || row.idToken !== connection.idToken || row.expiresAt !== connection.expiresAt
        || row.tokenExpiresAt !== connection.tokenExpiresAt || row.lastRefreshAt !== connection.lastRefreshAt
        || JSON.stringify(row.providerSpecificData) !== metadata) return changed();
    return admissionFailure(row, redeem);
  }

  function dispatchFailure(row) {
    const denied = registrationFailure(row);
    if (denied) return denied;
    const expiry = getCredentialExpiryMs(row);
    return expiry != null && expiry <= Date.now() ? unauthorized() : null;
  }

  async function refresh(force) {
    let blocked;
    const admit = row => {
      blocked = registrationFailure(row);
      return !blocked;
    };
    try {
      const result = await refreshAndUpdateCredentials(connection, force, policy, admit, signal);
      checkDeadline();
      if (!isCodexResetToken(result.connection.accessToken)
          || (force && (!result.refreshed || result.connection.accessToken === connection.accessToken))) return unauthorized();
      connection = result.connection;
      return null;
    } catch (error) {
      checkDeadline();
      if (blocked) return blocked;
      if (error?.decision?.code === "upstream_account_restricted") return restricted();
      return error?.code === "STALE_CONNECTION_WRITE" ? changed() : unauthorized();
    }
  }

  if (canRefresh) {
    const error = await refresh(false);
    if (error) return error;
  }

  let selected;
  let redeemRequestId;
  async function attempt() {
    checkDeadline();
    // Proxy resolution, a lease wait and an OAuth grant can all outlive
    // admission. Access-token connections never pass through OAuth checks.
    const denied = dispatchFailure(await getProviderConnectionById(original.id));
    if (denied) return denied;
    if (!selected) {
      const list = await getCodexRateLimitResetCredits(connection.accessToken, policy, original.providerSpecificData, { signal });
      checkDeadline();
      if (redeem) selected = earliestCredit(list);
      const stale = dispatchFailure(await getProviderConnectionById(original.id));
      if (stale) return stale;
      if (!redeem) return json(list);
      if (!selected) return failure(409, "No Codex reset credits available.", "no_credit");
      redeemRequestId = crypto.randomUUID();
    }
    if (Date.parse(selected.expiresAt) <= Date.now()) return unavailable();
    action.unconfirmed = true;
    const result = await consumeCodexRateLimitResetCredit(
      connection.accessToken, redeemRequestId, policy, selected.id, original.providerSpecificData, { signal },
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
    if (!canRefresh || !isCodexResetToken(connection.refreshToken)) return unauthorized();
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
    const denied = admissionFailure(connection, redeem);
    if (denied) return denied;
    if (!isCodexResetToken(connection.accessToken)
        || (connection.authType === "oauth" && connection.refreshToken && !isCodexResetToken(connection.refreshToken))) {
      return unauthorized();
    }
    if (redeem) {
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
