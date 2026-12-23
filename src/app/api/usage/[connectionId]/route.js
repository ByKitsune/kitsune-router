import { requiresOfficialAgent, officialAgentResponse } from "open-sse/services/antigravityAccess.js";
// Ensure proxyFetch is loaded to patch globalThis.fetch
import "open-sse/index.js";

import { getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { getUsageForProvider } from "open-sse/services/usage.js";
import { isUnrecoverableRefreshError } from "open-sse/services/tokenRefresh.js";
import { getAcquiredRefreshResult } from "open-sse/services/tokenRefresh/dedup.js";
import { mergeRefreshedCredentials } from "open-sse/services/oauthCredentialManager.js";
import { getExecutor } from "open-sse/executors/index.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { USAGE_APIKEY_PROVIDERS } from "@/shared/constants/providers";
import { CLAUDE_ACCESS, claudeAccessDetails, savedClaudeAccessRestriction } from "open-sse/services/claudeAccountPolicy.js";
import { claudeAccessError, recordClaudeAccessFailure } from "@/sse/services/claudeConnectionState.js";

function deniedClaudeUsage(reason) {
  const { status, message } = claudeAccessDetails(reason);
  return Response.json({ error: message, code: reason }, { status, headers: { "Cache-Control": "no-store", "x-should-retry": "false" } });
}

// Detect auth-expired messages returned by usage providers instead of throwing
const AUTH_EXPIRED_PATTERNS = ["expired", "authentication", "unauthorized", "401", "re-authorize"];
function isAuthExpiredMessage(usage) {
  if (!usage?.message) return false;
  const msg = usage.message.toLowerCase();
  return AUTH_EXPIRED_PATTERNS.some((p) => msg.includes(p));
}

/**
 * Refresh credentials using executor and update database
 * @param {boolean} force - Skip needsRefresh check and always attempt refresh
 * @param {object|null} proxyOptions - Egress policy resolved for this connection
 * @param {((latest: object) => boolean)|null} admit - Optional admission check before acquiring a rotating grant
 * @param {AbortSignal|null} signal - Stop before acquisition; a received rotation still needs to commit
 * @returns Promise<{ connection, refreshed: boolean }>
 */
export async function refreshAndUpdateCredentials(connection, force = false, proxyOptions = null, admit = null, signal = null) {
  signal?.throwIfAborted();
  // Re-read latest tokens: OpenAI rotates the refresh token on every refresh, and
  // refreshing with a stale snapshot (reuse) revokes the whole session → account logout.
  const latest = await getProviderConnectionById(connection.id);
  signal?.throwIfAborted();
  // A new token for the same account is safe to adopt, but a replacement
  // connection must not inherit the previous caller's proxy or permissions.
  if (!latest || latest.provider !== connection.provider || latest.authType !== connection.authType
      || latest.isActive !== connection.isActive
      || (connection._writeFence && connection._writeFence.importRevision !== latest._writeFence?.importRevision)
      || JSON.stringify(latest.providerSpecificData) !== JSON.stringify(connection.providerSpecificData)
      || (admit && !admit(latest))) {
    throw Object.assign(new Error("Connection changed before refresh"), { code: "STALE_CONNECTION_WRITE" });
  }
  connection = latest;
  const restriction = savedClaudeAccessRestriction(connection);
  if (restriction) throw claudeAccessError(restriction);

  const executor = getExecutor(connection.provider);

  // Build credentials object from connection
  const credentials = {
    accessToken: connection.accessToken,
    refreshToken: connection.refreshToken,
    idToken: connection.idToken,
    expiresAt: connection.expiresAt || connection.tokenExpiresAt,
    lastRefreshAt: connection.lastRefreshAt,
    connectionId: connection.id,
    providerSpecificData: connection.providerSpecificData,
    // For GitHub
    copilotToken: connection.providerSpecificData?.copilotToken,
    copilotTokenExpiresAt: connection.providerSpecificData?.copilotTokenExpiresAt,
  };

  // Check if refresh is needed (skip when force=true)
  const needsRefresh = force || executor.needsRefresh(credentials);

  if (!needsRefresh) {
    return { connection, refreshed: false };
  }

  // Use executor's refreshCredentials method (with optional proxy)
  let refreshResult;
  try {
    refreshResult = await executor.refreshCredentials(credentials, console, proxyOptions, signal);
  } catch (error) {
    if (connection.provider !== "codex" || !signal?.aborted || !credentials.refreshToken) throw error;
    // Cancellation can detach the last waiter as a rotating grant settles.
    // Observe that grant without ever starting a second network request.
    const acquired = await getAcquiredRefreshResult("codex", credentials.refreshToken, proxyOptions);
    if (!acquired) throw error;
    refreshResult = mergeRefreshedCredentials("codex", credentials, acquired);
  }
  if (connection.provider === "claude" && refreshResult?.claudeAccessFailure) {
    await recordClaudeAccessFailure(connection.id, refreshResult.claudeAccessFailure, connection._writeFence);
    throw claudeAccessError(refreshResult.claudeAccessFailure);
  }

  // Refresh token reused/invalidated — token family is revoked; do not continue with the dead token.
  if (refreshResult && isUnrecoverableRefreshError(refreshResult)) {
    throw new Error("Refresh token invalid or reused. Please re-authorize the connection.");
  }

  if (!refreshResult) {
    // Refresh failed but we still have an accessToken — try with existing token
    if (connection.accessToken) {
      return { connection, refreshed: false };
    }
    throw new Error("Failed to refresh credentials. Please re-authorize the connection.");
  }

  // Build update object
  const now = new Date().toISOString();
  const updateData = {
    updatedAt: now,
  };

  // Update accessToken if present
  if (refreshResult.accessToken) {
    updateData.accessToken = refreshResult.accessToken;
  }

  // Update refreshToken if present
  if (refreshResult.refreshToken) {
    updateData.refreshToken = refreshResult.refreshToken;
  }

  if (refreshResult.idToken) {
    updateData.idToken = refreshResult.idToken;
  }

  if (refreshResult.lastRefreshAt) {
    updateData.lastRefreshAt = refreshResult.lastRefreshAt;
  }

  // Update token expiry
  if (refreshResult.expiresIn) {
    updateData.expiresAt = new Date(Date.now() + refreshResult.expiresIn * 1000).toISOString();
    updateData.expiresIn = refreshResult.expiresIn;
  } else if (refreshResult.expiresAt) {
    updateData.expiresAt = refreshResult.expiresAt;
  }

  // Handle provider-specific data (copilotToken for GitHub, etc.)
  const providerSpecificUpdates = {
    ...(refreshResult.providerSpecificData || {}),
    ...(refreshResult.copilotToken ? { copilotToken: refreshResult.copilotToken } : {}),
    ...(refreshResult.copilotTokenExpiresAt ? { copilotTokenExpiresAt: refreshResult.copilotTokenExpiresAt } : {}),
  };
  if (Object.keys(providerSpecificUpdates).length > 0) {
    updateData.providerSpecificData = {
      ...(connection.providerSpecificData || {}),
      ...providerSpecificUpdates,
    };
  }

  // Commit only against the account that actually supplied the grant.
  const updatedConnection = await updateProviderConnection(connection.id, updateData, { expected: connection._writeFence });
  if (!updatedConnection) {
    throw Object.assign(new Error("Connection removed during refresh"), { code: "STALE_CONNECTION_WRITE" });
  }

  signal?.throwIfAborted();
  return {
    connection: updatedConnection,
    refreshed: true,
  };
}

/**
 * GET /api/usage/[connectionId] - Get usage data for a specific connection
 */
export async function GET(request, { params }) {
  let connection;
  try {
    const { connectionId } = await params;
    const force = new URL(request.url).searchParams.get("force") === "1";


    // Get connection from database
    connection = await getProviderConnectionById(connectionId);
    if (!connection) {
      return Response.json({ error: "Connection not found" }, { status: 404 });
    }
    if (requiresOfficialAgent(connection.provider)) return officialAgentResponse();
    const restriction = savedClaudeAccessRestriction(connection);
    if (restriction) return deniedClaudeUsage(restriction);

    // Allow OAuth connections, plus whitelisted apikey providers (glm/minimax/kiro/...)
    // Kiro's headless api-key flow persists authType "api_key" (underscore) while
    // generic apikey providers persist "apikey" — accept both spellings here.
    const isOAuth = connection.authType === "oauth";
    const isApikeyAuth =
      connection.authType === "apikey" || connection.authType === "api_key";
    const isApikeyEligible =
      isApikeyAuth && USAGE_APIKEY_PROVIDERS.includes(connection.provider);

    if (!isOAuth && !isApikeyEligible) {
      return Response.json({ message: "Usage not available for this connection" });
    }

    // Quota requests and credential refresh must honor the configured egress policy.
    const proxyConfig = await resolveConnectionProxyConfig(connection.providerSpecificData);
    const proxyOptions = {
      connectionProxyEnabled: proxyConfig.connectionProxyEnabled === true,
      connectionProxyUrl: proxyConfig.connectionProxyUrl || "",
      connectionNoProxy: proxyConfig.connectionNoProxy || "",
      vercelRelayUrl: proxyConfig.vercelRelayUrl || "",
      strictProxy: proxyConfig.strictProxy === true,
    };

    // Refresh credentials only for OAuth connections (apikey has no token refresh)
    if (isOAuth) {
      try {
        const result = await refreshAndUpdateCredentials(connection, false, proxyOptions);
        connection = result.connection;
      } catch (refreshError) {
        if (refreshError?.claudeAccessFailure) return deniedClaudeUsage(refreshError.claudeAccessFailure);
        console.error("[Usage API] Credential refresh failed:", refreshError);
        return Response.json({
          error: `Credential refresh failed: ${refreshError.message}`
        }, { status: 401 });
      }
    }

    // Fetch usage from provider API
    let usage = await getUsageForProvider(connection, proxyOptions, { force });

    // If provider returned an auth-expired message instead of throwing,
    // force-refresh token and retry once (OAuth only)
    if (isOAuth && !usage?.claudeAccessFailure && isAuthExpiredMessage(usage) && connection.refreshToken) {
      try {
        const retryResult = await refreshAndUpdateCredentials(connection, true, proxyOptions);
        connection = retryResult.connection;
        usage = await getUsageForProvider(connection, proxyOptions, { force });
      } catch (retryError) {
        if (retryError?.claudeAccessFailure) return deniedClaudeUsage(retryError.claudeAccessFailure);
        console.warn(`[Usage] ${connection.provider}: force refresh failed: ${retryError.message}`);
      }
    }
    if (connection.provider === "claude" && usage?.claudeAccessFailure) {
      if (usage.claudeAccessFailure !== CLAUDE_ACCESS.refused) {
        const observed = connection._writeFence ? connection : await getProviderConnectionById(connection.id);
        if (observed?.accessToken === connection.accessToken) {
          await recordClaudeAccessFailure(connection.id, usage.claudeAccessFailure, observed?._writeFence);
        }
      }
      return deniedClaudeUsage(usage.claudeAccessFailure);
    }

    return Response.json(usage);
  } catch (error) {
    const provider = connection?.provider ?? "unknown";
    console.warn(`[Usage] ${provider}: ${error.message}`);
    return Response.json({ error: error.message }, { status: 500 });
  }
}
