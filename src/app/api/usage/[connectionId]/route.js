import { requiresOfficialAgent, officialAgentResponse } from "open-sse/services/antigravityAccess.js";
import "open-sse/index.js";

import { getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { getUsageForProvider } from "open-sse/services/usage.js";
import { isUnrecoverableRefreshError } from "open-sse/services/tokenRefresh.js";
import { getAcquiredRefreshResult } from "open-sse/services/tokenRefresh/dedup.js";
import { matchesKiroGrant } from "open-sse/services/tokenRefresh/providers.js";
import { validToken } from "open-sse/services/tokenRefresh/grant.js";
import { getCredentialExpiryMs, mergeRefreshedCredentials } from "open-sse/services/oauthCredentialManager.js";
import { getExecutor } from "open-sse/executors/index.js";
import { getAccountRoutingPolicy } from "open-sse/utils/accountTransport.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { USAGE_APIKEY_PROVIDERS } from "@/shared/constants/providers";
import { CLAUDE_ACCESS, claudeAccessDetails, savedClaudeAccessRestriction } from "open-sse/services/claudeAccountPolicy.js";
import { ACCESS_DECISION, providerAccessDetails, refreshAccessDecision } from "open-sse/services/providerAccess.js";
import { UPSTREAM_ACCOUNT_POLICY_DENIED } from "open-sse/config/errorConfig.js";
import { claudeAccessError, recordClaudeAccessFailure } from "@/sse/services/claudeConnectionState.js";
import { recordProviderAccessFailure } from "@/sse/services/providerAccessState.js";

const headers = { "Cache-Control": "private, no-store", "x-should-retry": "false" };
const json = (body, status = 200) => Response.json(body, { status, headers });
const changed = () => Object.assign(new Error("Connection changed during usage check"), { code: "STALE_CONNECTION_WRITE" });
class UsageAccessError extends Error {
  constructor(decision) {
    super(decision.message);
    this.decision = decision;
  }
}
const denied = decision => new UsageAccessError(decision);
const unauthorized = () => denied({ status: 401, code: "upstream_reauthentication_required", message: "The upstream credential needs to be renewed." });

function checkAccess(connection) {
  const restriction = savedClaudeAccessRestriction(connection);
  if (restriction) throw claudeAccessError(restriction);
  const decision = providerAccessDetails(connection.providerAccessFailure, connection.provider);
  if (decision) throw denied(decision);
  if (connection.testStatus === "needs_reauth") throw unauthorized();
  if (connection.providerAccessFailure || connection.testStatus === "restricted" || requiresOfficialAgent(connection.provider)) {
    throw denied({ status: 403, code: "upstream_account_restricted", message: "The upstream account is restricted." });
  }
}

function sameRegistration(current, original) {
  return current?.id === original.id && current.provider === original.provider && current.authType === original.authType
    && current.credentialEpoch === original.credentialEpoch && current.isActive === original.isActive
    && current.projectId === original.projectId && current._writeFence?.importRevision === original._writeFence?.importRevision;
}

function sameProof(current, original) {
  return current.accessToken === original.accessToken && current.refreshToken === original.refreshToken
    && current.idToken === original.idToken && current.apiKey === original.apiKey
    && current.expiresAt === original.expiresAt && current.tokenExpiresAt === original.tokenExpiresAt
    && current.lastRefreshAt === original.lastRefreshAt
    && JSON.stringify(current.providerSpecificData) === JSON.stringify(original.providerSpecificData);
}

function writeFence(connection, signal) {
  return connection._writeFence && signal ? { ...connection._writeFence, signal } : connection._writeFence;
}

// The request may stop waiting for a rotating grant, but must not leave the
// only issued replacement uncommitted. No other late result authorizes work.
export async function refreshAndUpdateCredentials(connection, force = false, proxyOptions = null, admit = null, signal = null) {
  signal?.throwIfAborted();
  const latest = await getProviderConnectionById(connection.id);
  signal?.throwIfAborted();
  if (!latest || latest.provider !== connection.provider || latest.authType !== connection.authType
    || latest.isActive !== connection.isActive || (connection._writeFence && connection._writeFence.importRevision !== latest._writeFence?.importRevision)
    || JSON.stringify(latest.providerSpecificData) !== JSON.stringify(connection.providerSpecificData)
    || (admit && (connection.credentialEpoch !== latest.credentialEpoch || !admit(latest)))) throw changed();
  connection = latest;
  checkAccess(connection);
  const executor = getExecutor(connection.provider);
  const credentials = {
    accessToken: connection.accessToken, refreshToken: connection.refreshToken, idToken: connection.idToken,
    expiresAt: connection.expiresAt, tokenExpiresAt: connection.tokenExpiresAt, expiresIn: connection.expiresIn,
    lastRefreshAt: connection.lastRefreshAt, connectionId: connection.id, providerSpecificData: connection.providerSpecificData,
    copilotToken: connection.providerSpecificData?.copilotToken,
    copilotTokenExpiresAt: connection.providerSpecificData?.copilotTokenExpiresAt,
  };
  const expires = getCredentialExpiryMs(credentials);
  const expired = expires != null && expires <= Date.now();
  if (!force && !expired && connection.accessToken && !executor.needsRefresh(credentials)) {
    return { connection, refreshed: false };
  }
  if (connection.isActive === false) throw unauthorized();

  let grant;
  try {
    grant = await executor.refreshCredentials(credentials, console, proxyOptions, signal);
  } catch (error) {
    if (!signal?.aborted || !credentials.refreshToken) throw error;
    grant = await getAcquiredRefreshResult(connection.provider, credentials.refreshToken, proxyOptions);
    if (!grant || (connection.provider === "kiro" && !matchesKiroGrant(grant, credentials.providerSpecificData))) throw error;
  }
  if (connection.provider === "claude" && claudeAccessDetails(grant?.claudeAccessFailure)) {
    signal?.throwIfAborted();
    await recordClaudeAccessFailure(connection.id, grant.claudeAccessFailure, writeFence(connection, signal));
    throw claudeAccessError(grant.claudeAccessFailure);
  }
  const decision = refreshAccessDecision(connection.provider, grant);
  if (decision) {
    signal?.throwIfAborted();
    if (decision.providerAccessFailure) {
      await recordProviderAccessFailure(connection.id, decision.providerAccessFailure, writeFence(connection, signal));
    }
    throw denied(decision);
  }
  if (isUnrecoverableRefreshError(grant) || grant?.error || grant?.providerAccessFailure) throw unauthorized();
  // A Copilot service token cannot satisfy a GitHub OAuth quota challenge.
  if (force && !validToken(grant?.accessToken)) throw unauthorized();
  if (!validToken(grant?.accessToken) && !validToken(grant?.copilotToken)) {
    // Early renewal can fail while a known-live token still works. A 401 or
    // expired token is never permission to try the same bearer again.
    if (!force && !grant && connection.accessToken && expires > Date.now()) return { connection, refreshed: false };
    throw unauthorized();
  }
  const update = mergeRefreshedCredentials(connection.provider, credentials, grant);
  if (grant.copilotToken) {
    update.providerSpecificData = {
      ...connection.providerSpecificData, ...update.providerSpecificData, copilotToken: grant.copilotToken,
      ...(grant.copilotTokenExpiresAt && { copilotTokenExpiresAt: grant.copilotTokenExpiresAt }),
    };
    delete update.copilotToken;
    delete update.copilotTokenExpiresAt;
  }
  if (signal?.aborted && (!grant.refreshToken || grant.refreshToken === credentials.refreshToken)) signal.throwIfAborted();
  const updated = await updateProviderConnection(connection.id, update, { expected: connection._writeFence });
  signal?.throwIfAborted();
  if (!updated) throw changed();
  // Repository mutation results are not read snapshots and have no write
  // fence. Reacquire one before a subsequent 401 retry or denial write.
  const current = await getProviderConnectionById(connection.id);
  signal?.throwIfAborted();
  if (!sameRegistration(current, connection) || !sameProof(current, updated)) throw changed();
  checkAccess(current);
  const expiry = getCredentialExpiryMs(current);
  if ((force && current.accessToken === connection.accessToken) || (expiry != null && expiry <= Date.now())) throw unauthorized();
  return { connection: current, refreshed: true };
}

function usageDenial(provider, usage) {
  if ((provider === "gemini-cli" || provider === "antigravity") && usage?.accountPolicyDenied === true
    && usage.httpStatus === 403 && usage.code === UPSTREAM_ACCOUNT_POLICY_DENIED) {
    const decision = providerAccessDetails(usage.policyReason, provider);
    if (decision?.code === UPSTREAM_ACCOUNT_POLICY_DENIED) return decision;
  }
  return providerAccessDetails(usage?.[ACCESS_DECISION], provider);
}

async function readUsage(request, params) {
  const { signal } = request;
  const { connectionId } = await params;
  signal.throwIfAborted();
  const force = new URL(request.url).searchParams.get("force") === "1";
  let connection = await getProviderConnectionById(connectionId);
  signal.throwIfAborted();
  if (!connection) return json({ error: "Connection not found" }, 404);
  if (requiresOfficialAgent(connection.provider)) return officialAgentResponse();
  checkAccess(connection);
  const isOAuth = connection.authType === "oauth";
  const isApikey = ["apikey", "api_key"].includes(connection.authType) && USAGE_APIKEY_PROVIDERS.includes(connection.provider);
  if (!isOAuth && !isApikey) return json({ message: "Usage not available for this connection" });

  const policy = getAccountRoutingPolicy(connection, await resolveConnectionProxyConfig(connection.providerSpecificData));
  signal.throwIfAborted();
  const owns = row => sameRegistration(row, connection) && sameProof(row, connection);
  async function revalidate() {
    signal.throwIfAborted();
    if (policy.proxyPoolId) {
      const currentPolicy = getAccountRoutingPolicy(connection, await resolveConnectionProxyConfig(connection.providerSpecificData));
      signal.throwIfAborted();
      if (JSON.stringify(currentPolicy) !== JSON.stringify(policy)) throw changed();
    }
    const current = await getProviderConnectionById(connectionId);
    signal.throwIfAborted();
    if (!owns(current)) throw changed();
    checkAccess(current);
    connection = current;
  }

  for (let attempt = 0; ; attempt++) {
    if (isOAuth) {
      const result = await refreshAndUpdateCredentials(connection, attempt > 0, policy, owns, signal);
      connection = result.connection;
      if (result.refreshed || policy.proxyPoolId) await revalidate();
    } else await revalidate();
    signal.throwIfAborted();
    const usage = await getUsageForProvider(connection, policy, { force, signal });
    await revalidate();
    signal.throwIfAborted();
    const restriction = connection.provider === "claude" && usage?.claudeAccessFailure;
    if (claudeAccessDetails(restriction)) {
      if (restriction !== CLAUDE_ACCESS.refused) await recordClaudeAccessFailure(connection.id, restriction, writeFence(connection, signal));
      throw claudeAccessError(restriction);
    }
    const decision = usageDenial(connection.provider, usage);
    if (decision) {
      await recordProviderAccessFailure(connection.id, decision.providerAccessFailure, writeFence(connection, signal));
      throw denied(decision);
    }
    // Only a provider adapter's authentication challenge can rotate a token.
    // Do not mine arbitrary provider diagnostics for "expired" or "401".
    const challenged = usage?.httpStatus === 401 || (connection.provider === "kimi"
      && usage?.message === "Kimi authentication expired. Please re-authorize.");
    if (challenged && !usage?.noReplay && !usage?.accountPolicyDenied && !attempt && isOAuth && connection.refreshToken) continue;
    if (challenged) throw unauthorized();
    if (usage?.httpStatus === 403) return json({ error: "Quota access denied." }, 403);
    if (usage?.httpStatus === 429) return json({ error: "Quota checks are rate limited." }, 429);
    return json(usage);
  }
}

/** GET /api/usage/[connectionId] - a read-only observation, not an inference or a cooldown reset. */
export async function GET(request, { params }) {
  const { signal } = request;
  let onAbort;
  try {
    signal.throwIfAborted();
    const cancelled = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    return await Promise.race([readUsage(request, params), cancelled]);
  } catch (error) {
    if (signal.aborted) return json({ error: "Request cancelled" }, 499);
    const reason = error?.claudeAccessFailure;
    const decision = claudeAccessDetails(reason) || (error instanceof UsageAccessError && error.decision);
    if (decision) return json({ error: decision.message, code: reason || decision.code }, decision.status);
    if (error?.code === "STALE_CONNECTION_WRITE") return json({ error: "Connection changed. Reload the account list." }, 409);
    return json({ error: "Unable to load provider usage." }, error?.name === "TimeoutError" ? 504 : 502);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}
