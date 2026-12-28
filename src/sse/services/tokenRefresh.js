import { requiresOfficialAgent } from "open-sse/services/antigravityAccess.js";
// Re-export from open-sse with local logger
import * as log from "../utils/logger.js";
import { getProviderConnectionById, updateProviderConnection } from "../../lib/localDb.js";
import { resolveConnectionProxyConfig } from "../../lib/network/connectionProxy.js";
import { createRefreshOperation, getGrantTime, getRefreshProxyKey, waitForRefresh } from "open-sse/services/tokenRefresh/dedup.js";
import { kiroGrantBinding } from "open-sse/services/tokenRefresh/kiroBinding.js";
import { permitsRefresh, refreshedExpiry, refreshPolicy, validToken } from "open-sse/services/tokenRefresh/grant.js";
import { hasAccountProxyPolicy } from "open-sse/utils/accountTransport.js";
import { safeRefreshErrorType } from "open-sse/utils/oauthDiagnostics.js";
import { isShuttingDown, registerShutdownHook } from "../../lib/shutdownLifecycle.js";
import { savedClaudeAccessRestriction } from "open-sse/services/claudeAccountPolicy.js";
import { claudeAccessError, recordClaudeAccessFailure } from "./claudeConnectionState.js";
import { providerAccessDetails, refreshAccessDecision } from "open-sse/services/providerAccess.js";
import { recordProviderAccessFailure } from "./providerAccessState.js";
import {
  getProjectIdForConnection,
  invalidateProjectId,
  removeConnection,
} from "open-sse/services/projectId.js";
import {
  TOKEN_EXPIRY_BUFFER_MS as BUFFER_MS,
  refreshAccessToken as _refreshAccessToken,
  refreshClaudeOAuthToken as _refreshClaudeOAuthToken,
  refreshGoogleToken as _refreshGoogleToken,
  refreshCodexToken as _refreshCodexToken,
  refreshIflowToken as _refreshIflowToken,
  refreshGitHubToken as _refreshGitHubToken,
  refreshCopilotToken as _refreshCopilotToken,
  getAccessToken as _getAccessToken,
  refreshTokenByProvider as _refreshTokenByProvider,
  formatProviderCredentials as _formatProviderCredentials,
  refreshKiroToken as _refreshKiroToken,
  getRefreshLeadMs as _getRefreshLeadMs
} from "open-sse/services/tokenRefresh.js";
import {
  parseTimeMs,
  getCredentialExpiryMs,
  getCredentialLastRefreshMs,
  refreshProviderCredentials as _refreshProviderCredentials,
  shouldRefreshCredentials as _shouldRefreshCredentials,
} from "open-sse/services/oauthCredentialManager.js";

export const TOKEN_EXPIRY_BUFFER_MS = BUFFER_MS;

// ─── Re-exports wrapped with local logger ─────────────────────────────────────

async function refreshProxyOptions(providerSpecificData, proxyOptions, signal) {
  signal?.throwIfAborted();
  if (proxyOptions != null) return proxyOptions;
  if (!providerSpecificData?.proxyPoolId && (providerSpecificData?.connectionProxyPoolId || providerSpecificData?.vercelRelayUrl)) {
    return refreshPolicy({ providerSpecificData });
  }
  const resolved = await resolveConnectionProxyConfig(providerSpecificData || {});
  signal?.throwIfAborted();
  return resolved;
}

export const refreshAccessToken = async (provider, refreshToken, credentials, proxyOptions = null, signal = null) =>
  _refreshAccessToken(provider, refreshToken, credentials, log,
    await refreshProxyOptions(credentials?.providerSpecificData, proxyOptions, signal), signal);

export const refreshClaudeOAuthToken = (refreshToken, proxyOptions = null, signal = null) =>
  _refreshClaudeOAuthToken(refreshToken, log, proxyOptions, signal);

export const refreshGoogleToken = (refreshToken, clientId, clientSecret, proxyOptions = null, signal = null) =>
  _refreshGoogleToken(refreshToken, clientId, clientSecret, log, proxyOptions, signal);

export const refreshCodexToken = (refreshToken, proxyOptions = null, signal = null) =>
  _refreshCodexToken(refreshToken, log, proxyOptions, signal);

export const refreshIflowToken = (refreshToken, proxyOptions = null, signal = null) =>
  _refreshIflowToken(refreshToken, log, proxyOptions, signal);

export const refreshGitHubToken = (refreshToken, proxyOptions = null, signal = null) =>
  _refreshGitHubToken(refreshToken, log, proxyOptions, signal);

export const refreshCopilotToken = (githubAccessToken, proxyOptions = null, signal = null) =>
  _refreshCopilotToken(githubAccessToken, log, proxyOptions, signal);

export const refreshKiroToken = async (refreshToken, providerSpecificData, proxyOptions = null, signal = null) =>
  _refreshKiroToken(refreshToken, providerSpecificData, log,
    await refreshProxyOptions(providerSpecificData, proxyOptions, signal), signal);

export const getAccessToken = async (provider, credentials, proxyOptions = null, signal = null) =>
  _getAccessToken(provider, credentials, log,
    await refreshProxyOptions(credentials?.providerSpecificData, proxyOptions, signal), signal);

export const refreshTokenByProvider = async (provider, credentials, proxyOptions = null, signal = null) =>
  _refreshTokenByProvider(provider, credentials, log,
    await refreshProxyOptions(credentials?.providerSpecificData, proxyOptions, signal), signal);

export const formatProviderCredentials = (provider, credentials) =>
  _formatProviderCredentials(provider, credentials, log);

export const getAllAccessTokens = async (userInfo, signal = null) => {
  signal?.throwIfAborted();
  const results = {};
  for (const connection of userInfo.connections || []) {
    if (!connection.isActive || !connection.provider || connection.providerAccessFailure
        || connection.testStatus === "restricted" || connection.testStatus === "needs_reauth") continue;
    const token = await getAccessToken(connection.provider, connection, null, signal);
    signal?.throwIfAborted();
    if (validToken(token?.accessToken) && token.accessToken !== connection.accessToken
      && (getCredentialExpiryMs(token) ?? Infinity) > Date.now()) results[connection.provider] = token;
  }
  return results;
};

export const shouldRefreshCredentials = (provider, credentials) =>
  _shouldRefreshCredentials(provider, credentials);

// ─── Lifecycle hook ───────────────────────────────────────────────────────────

/**
 * Call this when a connection is fully closed / removed.
 * Aborts any in-flight projectId fetch and evicts its cache entry,
 * preventing the module-level Maps from accumulating stale entries.
 *
 * @param {string} connectionId
 */
export function releaseConnection(connectionId) {
  if (!connectionId) return;
  removeConnection(connectionId);
  log.debug("TOKEN_REFRESH", "Released connection resources", { connectionId });
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

function staleCredentials() {
  return Object.assign(new Error("Selected credentials changed; select the account again"), { code: "STALE_CONNECTION_WRITE" });
}

// Resolution projects pool URLs and managed relay credentials onto a request.
// These fields belong to operator configuration, not a provider's token patch.
const ROUTING_FIELDS = ["proxyPoolId", "connectionProxyPoolId", "connectionProxyEnabled", "connectionProxyUrl",
  "connectionNoProxy", "strictProxy", "vercelRelayUrl"];
const BINDING_FIELDS = ["workspaceId", "chatgptAccountId", "accountId", "authMethod", "clientId", "clientSecret",
  "tokenEndpoint", "region"];

// A successful conditional write does not authorize a different registration
// that happens to appear before the following read (even with identical tokens).
async function committedFence(connectionId, expected, changes) {
  const latest = await getProviderConnectionById(connectionId);
  const prior = expected.connection;
  if (!latest || latest._writeFence?.importRevision !== expected.importRevision
    || latest.credentialEpoch !== prior.credentialEpoch || latest.provider !== prior.provider
    || latest.isActive !== prior.isActive || latest.testStatus === "needs_reauth" || latest.testStatus === "restricted"
    || latest.accessToken !== (changes.accessToken ?? prior.accessToken)
    || latest.refreshToken !== (changes.refreshToken ?? prior.refreshToken)
    || latest.idToken !== (changes.idToken ?? prior.idToken)
    || latest.providerAccessFailure || savedClaudeAccessRestriction(latest)
    || (changes.lastRefreshAt && latest.lastRefreshAt !== changes.lastRefreshAt)
    || (changes.accessToken && getCredentialExpiryMs(latest) !== getCredentialExpiryMs(changes))
    || (changes.copilotToken && latest.providerSpecificData?.copilotToken !== changes.copilotToken)) {
    throw staleCredentials();
  }
  return latest._writeFence;
}

/**
 * Providers that carry a real Google project ID.
 * @param {string} provider
 * @returns {boolean}
 */
function needsProjectId(provider) {
  return provider === "antigravity" || provider === "gemini-cli";
}

/**
 * Non-blocking: fetch the project ID for a connection after a token refresh and
 * persist it to localDb.  Invalidates the stale cached value first so the fetch
 * always retrieves a fresh one.
 *
 * @param {string} provider
 * @param {string} connectionId
 * @param {string} accessToken
 * @param {object|null} proxyOptions
 */
function _refreshProjectId(provider, connectionId, accessToken, proxyOptions = null, signal = null, expected = null) {
  if (signal?.aborted || !needsProjectId(provider) || !connectionId || !accessToken) return;

  // Evict the stale cached entry so getProjectIdForConnection does a real fetch
  invalidateProjectId(connectionId);

  getProjectIdForConnection(connectionId, accessToken, provider, proxyOptions, signal, false)
    .then((projectId) => {
      if (!projectId || signal?.aborted) return;
      updateProviderCredentials(connectionId, { projectId }, { expected }).catch((err) => {
        log.debug("TOKEN_REFRESH", "Failed to persist refreshed projectId", {
          connectionId,
          error: safeRefreshErrorType(err),
        });
      });
    })
    .catch((err) => {
      if (signal?.aborted) return;
      log.debug("TOKEN_REFRESH", "Failed to fetch projectId after token refresh", {
        connectionId,
        error: safeRefreshErrorType(err),
      });
    });
}

// ─── Local-specific: persist credentials to localDb ──────────────────────────

/**
 * Persist updated credentials for a connection to localDb.
 * Only fields that are present in `newCredentials` are written.
 *
 * @param {string} connectionId
 * @param {object} newCredentials
 * @returns {Promise<boolean>}
 */
export async function updateProviderCredentials(connectionId, newCredentials, { expected } = {}) {
  try {
    const updates = {};

    if (!connectionId || !newCredentials || newCredentials.error || newCredentials.providerAccessFailure || newCredentials.claudeAccessFailure) return false;
    if (newCredentials.accessToken != null && !validToken(newCredentials.accessToken)) return false;
    if (newCredentials.refreshToken != null && !validToken(newCredentials.refreshToken)) return false;
    if (newCredentials.copilotToken != null && !validToken(newCredentials.copilotToken)) return false;
    const previous = expected?.connection;
    const sameAccess = previous && newCredentials.accessToken === previous.accessToken;
    const rotated = newCredentials.refreshToken && newCredentials.refreshToken !== previous?.refreshToken;
    if (newCredentials.accessToken && (!sameAccess || rotated)) {
      const issued = parseTimeMs(newCredentials.lastRefreshAt) ?? getGrantTime(newCredentials);
      if (previous && issued < getCredentialLastRefreshMs(previous)) return false;
      updates.accessToken = newCredentials.accessToken;
      if (rotated) updates.refreshToken = newCredentials.refreshToken;
      if (validToken(newCredentials.idToken)) updates.idToken = newCredentials.idToken;
      updates.lastRefreshAt = new Date(issued).toISOString();
      Object.assign(updates, refreshedExpiry(newCredentials, issued, sameAccess ? getCredentialExpiryMs(previous) : null));
      if (!previous || previous.tokenExpiresAt != null) updates.tokenExpiresAt = null;
    }
    if (sameAccess && !rotated && !newCredentials.copilotToken && !newCredentials.projectId) return false;
    const existing = expected ? expected.connection.providerSpecificData : newCredentials.existingProviderSpecificData;
    if (newCredentials.providerSpecificData) {
      updates.providerSpecificData = { ...existing, ...newCredentials.providerSpecificData };
      if (expected) {
        for (const key of ROUTING_FIELDS) {
          if (existing && Object.hasOwn(existing, key)) updates.providerSpecificData[key] = existing[key];
          else delete updates.providerSpecificData[key];
        }
      }
    }
    if (newCredentials.copilotToken || newCredentials.copilotTokenExpiresAt) {
      const expiry = parseTimeMs(newCredentials.copilotTokenExpiresAt);
      updates.providerSpecificData = {
        ...(updates.providerSpecificData || existing),
        ...(newCredentials.copilotToken ? { copilotToken: newCredentials.copilotToken } : {}),
        copilotTokenExpiresAt: expiry === null ? null : expiry / 1000,
      };
    }
    if (newCredentials.projectId)            updates.projectId = newCredentials.projectId;

    if (!Object.keys(updates).length) return false;
    const result = await updateProviderConnection(connectionId, updates, ...(expected ? [{
      expected,
      expectedValues: {
        expiresIn: previous.expiresIn, tokenExpiresAt: previous.tokenExpiresAt,
        providerAccessFailure: previous.providerAccessFailure, claudeAccessFailure: previous.claudeAccessFailure,
      },
    }] : []));
    log.info("TOKEN_REFRESH", "Credentials updated in localDb", {
      connectionId,
      success: !!result
    });
    // Save a consumed proof even if its bearer expired in transit. Reactive
    // callers use this return value as admission for a second upstream send.
    return !!result && (!updates.accessToken || (getCredentialExpiryMs(updates) ?? Infinity) > Date.now());
  } catch (error) {
    log.error("TOKEN_REFRESH", "Error updating credentials in localDb", {
      connectionId,
      error: safeRefreshErrorType(error),
    });
    return false;
  }
}

// ─── Local-specific: proactive token refresh ─────────────────────────────────

// Next can load this service in multiple route bundles. The queue and the
// shutdown barrier must observe every writer using this process's SQLite DB.
const proactiveRefreshTails = globalThis[Symbol.for("kitsunerouter.proactiveRefreshTails")] ??= new Map();
if (process.env.KITSUNE_ROUTER_MANAGED_SHUTDOWN === "1") {
  registerShutdownHook("oauth-credential-commits", 25, async () => {
    await Promise.all(Array.from(proactiveRefreshTails.values(), operation => operation.barrier));
  });
}

/**
 * Check whether the provider token (and, for GitHub, the Copilot token) is
 * about to expire and refresh it proactively.
 *
 * @param {string} provider
 * @param {object} credentials
 * @param {{ force?: boolean, proxyOptions?: object, signal?: AbortSignal, backgroundLeadMs?: number, importRevision?: string, refreshProject?: boolean }} [options]
 *   Explicit force and scheduled due checks are distinct. Scheduled jobs must
 *   still be due after waiting for earlier rotations to commit. Google probes
 *   that own project verification disable the separate post-grant lookup.
 * @returns {Promise<object>} updated credentials object
 */
export async function checkAndRefreshToken(provider, credentials, options = {}) {
  options.signal?.throwIfAborted();
  if (requiresOfficialAgent(provider)) {
    throw Object.assign(new Error("This connection requires the official agent."), { status: 403, code: "official_agent_required" });
  }
  const creds = { ...credentials, providerSpecificData: structuredClone(credentials?.providerSpecificData || {}) };
  if (creds.id === "noauth" && (creds.connectionId === "noauth" || creds.connectionId?.startsWith("noauth:"))) return creds;
  if (!creds.connectionId && creds.id) {
    creds.connectionId = creds.id;
  }

  if (isShuttingDown()) throw staleCredentials();
  if (!creds.connectionId) {
    return waitForRefresh(createRefreshOperation(signal => checkAndRefreshTokenInternal(provider, creds, { ...options, signal, projectSignal: options.signal })), options.signal);
  }

  const registration = credentials._healthWriteFence ?? credentials._writeFence;

  const connectionId = creds.connectionId;
  const previous = proactiveRefreshTails.get(connectionId);
  // Queue each caller's own operation, including its DB reread and persistence.
  // A failed predecessor must not reject the following caller's operation.
  // A queued caller also subscribes to its predecessor. Cancelling the first
  // HTTP request therefore cannot abort a refresh still needed by a follower.
  // Retain the tail until actual settlement, including acquired token commits.
  let predecessor;
  const operation = createRefreshOperation(async signal => {
    if (previous) {
      try { await predecessor; }
      catch { /* Cancellation releases a caller, not an acquired-token commit. */ }
      await previous.barrier;
    }
    signal.throwIfAborted();
    if (options.backgroundLeadMs && isShuttingDown()) return creds;
    return checkAndRefreshTokenInternal(provider, creds, { ...options, registration, signal, projectSignal: options.signal });
  }, { retainGrant: true });
  if (previous) {
    // Subscribe synchronously, before this queued caller can cancel its parent.
    predecessor = waitForRefresh(previous, operation.controller.signal);
    predecessor.catch(() => {});
  }
  // A cancelled tail may settle before a predecessor's persistence finishes.
  // Carry that barrier forward separately so no later request can reread stale
  // rotating credentials, even after the lower ten-second result cache expires.
  operation.barrier = (previous?.barrier || Promise.resolve())
    .then(() => operation.promise).catch(() => {});
  proactiveRefreshTails.set(connectionId, operation);
  const cleanup = () => {
    if (proactiveRefreshTails.get(connectionId) === operation) {
      proactiveRefreshTails.delete(connectionId);
    }
  };
  operation.barrier.then(cleanup, cleanup);
  return waitForRefresh(operation, options.signal);
}

async function checkAndRefreshTokenInternal(provider, creds, options) {
  const signal = options.signal;
  signal?.throwIfAborted();

  let credentialFence;
  let latest;
  // A queued job belongs to the selected registration, not just its opaque ID.
  if (creds.connectionId) {
    latest = await getProviderConnectionById(creds.connectionId);
    signal?.throwIfAborted();
    if (!latest) throw staleCredentials();
    credentialFence = latest._writeFence;
    const restriction = savedClaudeAccessRestriction(latest);
    if (restriction) throw claudeAccessError(restriction);
    const blocked = providerAccessDetails(latest.providerAccessFailure, provider);
    if (blocked) throw Object.assign(new Error(blocked.message), blocked);
    const original = options.registration?.connection ?? creds._connection ?? creds;
    const revision = options.registration?.importRevision ?? options.importRevision;
    if (latest.isActive === false || latest.testStatus === "restricted" || latest.testStatus === "needs_reauth"
      || (latest.provider && latest.provider !== provider)
      || (original.authType && latest.authType && original.authType !== latest.authType)
      || (credentialFence && (original.credentialEpoch !== latest.credentialEpoch
        || (revision != null && revision !== credentialFence.importRevision)
        || original.apiKey !== latest.apiKey
        || (provider === "kiro" && kiroGrantBinding(original.providerSpecificData) !== kiroGrantBinding(latest.providerSpecificData))
        || BINDING_FIELDS.some(field => original.providerSpecificData?.[field] !== latest.providerSpecificData?.[field])))) {
      throw staleCredentials();
    }
    if (options.backgroundLeadMs && (original.refreshToken !== latest.refreshToken || original.accessToken !== latest.accessToken
      || !_shouldRefreshCredentials(provider, latest, Date.now(), options.backgroundLeadMs))) return creds;
    const latestRefreshMs = getCredentialLastRefreshMs(latest);
    const credsRefreshMs = getCredentialLastRefreshMs(creds);
    const dbIsNewer = latestRefreshMs !== null && (credsRefreshMs === null || latestRefreshMs > credsRefreshMs);
    // An actual SQLite snapshot is authoritative within its registration.
    // Concurrent exchanges can have equal millisecond stamps; legacy rows can
    // also lack a stamp entirely. Never reuse the prior proof or its expiry.
    if (credentialFence && revision == null && latest.refreshToken !== creds.refreshToken && !dbIsNewer) {
      throw staleCredentials();
    }
    if (credentialFence || dbIsNewer) {
      creds.refreshToken = latest.refreshToken;
      creds.accessToken = latest.accessToken;
      creds.idToken = latest.idToken;
      creds.expiresAt = latest.expiresAt ?? latest.tokenExpiresAt;
      creds.expiresIn = latest.expiresIn;
      creds.lastRefreshAt = latestRefreshMs === null ? undefined : new Date(latestRefreshMs).toISOString();
      if (creds.tokenExpiresAt != null || latest.tokenExpiresAt != null) creds.tokenExpiresAt = latest.tokenExpiresAt;
      if (credentialFence) {
        creds.projectId = latest.projectId;
        // Current operator metadata wins over stale projected fields. Keep the
        // selected transport on the request, not in the saved credential.
        const data = latest.providerSpecificData;
        if (data?.refreshTokenExpiresAt != null) creds.providerSpecificData.refreshTokenExpiresAt = data.refreshTokenExpiresAt;
        else delete creds.providerSpecificData.refreshTokenExpiresAt;
      }
    }

    // Copilot service-token freshness is independent of the GitHub OAuth grant.
    // Adopt only token fields; the caller's proxy and other metadata stay intact.
    if (provider === "github" && latest?.providerSpecificData?.copilotToken) {
      const latestSpecific = latest.providerSpecificData;
      const currentSpecific = creds.providerSpecificData;
      const latestExpiryMs = parseTimeMs(latestSpecific.copilotTokenExpiresAt);
      const currentExpiryMs = parseTimeMs(currentSpecific?.copilotTokenExpiresAt);
      if (latestExpiryMs !== null && (
        !currentSpecific?.copilotToken || currentExpiryMs === null || latestExpiryMs > currentExpiryMs
      )) {
        creds.providerSpecificData = {
          ...currentSpecific,
          copilotToken: latestSpecific.copilotToken,
          copilotTokenExpiresAt: latestSpecific.copilotTokenExpiresAt,
        };
      }
    }
  }

  const renew = permitsRefresh(creds) && validToken(creds.refreshToken)
    && (options.force === true || !!options.backgroundLeadMs || !validToken(creds.accessToken) || _shouldRefreshCredentials(provider, creds));
  let proxyOptions;
  if (renew || provider === "github") {
    proxyOptions = await refreshProxyOptions(creds.providerSpecificData, options.proxyOptions, signal);
    if (credentialFence) {
      const current = await refreshProxyOptions(latest.providerSpecificData, null, signal);
      if ((options.registration || hasAccountProxyPolicy(current)) && getRefreshProxyKey(current) !== getRefreshProxyKey(proxyOptions)) {
        throw staleCredentials();
      }
    }
  }

  // ── 1. Regular access-token expiry ────────────────────────────────────────
  if (renew) {
    const expiresAt = getCredentialExpiryMs(creds);
    const remaining = expiresAt ? expiresAt - Date.now() : null;
    const refreshLead = _getRefreshLeadMs(provider);

    log.info("TOKEN_REFRESH", "Refreshing provider credentials proactively", {
      provider,
      expiresIn: remaining === null ? null : Math.round(remaining / 1000),
      refreshLeadMs: refreshLead,
      lastRefreshAt: getCredentialLastRefreshMs(creds),
    });

    const input = credentialFence ? latest : creds;
    const newCreds = await _refreshProviderCredentials(provider, input, log, proxyOptions, signal);
    if (provider === "claude" && newCreds?.claudeAccessFailure) {
      signal?.throwIfAborted();
      await recordClaudeAccessFailure(creds.connectionId, newCreds.claudeAccessFailure, credentialFence && { ...credentialFence, signal });
      throw claudeAccessError(newCreds.claudeAccessFailure);
    }
    const denied = refreshAccessDecision(provider, newCreds);
    if (denied) {
      signal?.throwIfAborted();
      await recordProviderAccessFailure(creds.connectionId, denied.providerAccessFailure, credentialFence && { ...credentialFence, signal });
      throw Object.assign(new Error(denied.message), denied);
    }
    if (newCreds?.accessToken || newCreds?.apiKey || newCreds?.copilotToken) {
      const mergedCreds = {
        ...newCreds,
        existingProviderSpecificData: creds.providerSpecificData,
      };

      // Keep following proactive callers behind this credential commit.
      const committed = await updateProviderCredentials(creds.connectionId, mergedCreds, { expected: credentialFence });
      if (!committed && credentialFence) throw Object.assign(new Error("Credential refresh could not commit to the selected account"), { code: "STALE_CONNECTION_WRITE" });
      if (credentialFence) credentialFence = await committedFence(creds.connectionId, credentialFence, newCreds);

      creds = {
        ...creds,
        ...newCreds,
        providerSpecificData: newCreds.providerSpecificData
          ? { ...creds.providerSpecificData, ...newCreds.providerSpecificData }
          : creds.providerSpecificData,
      };

      if (options.backgroundLeadMs && needsProjectId(provider)) {
        // Scheduled rotation must not start a fleet of project probes.
        invalidateProjectId(creds.connectionId);
      } else if (options.refreshProject !== false && !signal?.aborted) {
        _refreshProjectId(provider, creds.connectionId, creds.accessToken, proxyOptions, options.projectSignal || signal, credentialFence);
      }
    }
  }
  signal?.throwIfAborted();

  // A transient renewal failure can leave a still-valid bearer available.
  // A known expired one is not a credential for a new inference attempt.
  if (/^o_?auth$/i.test(creds.authType) && (getCredentialExpiryMs(creds) ?? Infinity) <= Date.now()) {
    throw Object.assign(new Error("Selected access token expired without a usable renewal"), { code: "STALE_CONNECTION_WRITE" });
  }

  // ── 2. GitHub Copilot token expiry ────────────────────────────────────────
  if (provider === "github") {
    const copilotToken = creds.providerSpecificData?.copilotToken;
    if (copilotToken) creds.copilotToken = copilotToken;
    const copilotExpiresAt = parseTimeMs(creds.providerSpecificData?.copilotTokenExpiresAt) ?? 0;
    const now              = Date.now();
    const remaining        = copilotExpiresAt - now;

    if (!copilotToken || remaining < TOKEN_EXPIRY_BUFFER_MS) {
      log.info("TOKEN_REFRESH", "Copilot token expiring soon or missing, refreshing proactively", {
        provider,
        expiresIn: copilotToken ? Math.round(remaining / 1000) : "missing",
      });

      const copilotTokenResult = await refreshCopilotToken(creds.accessToken, proxyOptions, signal);
      if (copilotTokenResult) {
        const updatedSpecific = {
          ...creds.providerSpecificData,
          copilotToken:          copilotTokenResult.token,
          copilotTokenExpiresAt: copilotTokenResult.expiresAt,
        };

        const committed = await updateProviderCredentials(creds.connectionId, {
          existingProviderSpecificData: creds.providerSpecificData,
          copilotToken: copilotTokenResult.token,
          copilotTokenExpiresAt: copilotTokenResult.expiresAt,
        }, { expected: credentialFence });
        if (!committed && credentialFence) throw Object.assign(new Error("Copilot refresh could not commit to the selected account"), { code: "STALE_CONNECTION_WRITE" });

        if (credentialFence) credentialFence = await committedFence(creds.connectionId, credentialFence, { copilotToken: copilotTokenResult.token });
        creds.providerSpecificData = updatedSpecific;
        creds.copilotToken = copilotTokenResult.token;
      }
    }
  }

  if (credentialFence) Object.defineProperty(creds, "_writeFence", { value: credentialFence, configurable: true });
  return creds;
}

// ─── Local-specific: combined GitHub + Copilot refresh ───────────────────────

/**
 * Refresh the GitHub OAuth token and immediately exchange it for a fresh
 * Copilot token.
 *
 * @param {object} credentials  – must contain `refreshToken`
 * @returns {Promise<object|null>} merged credentials or the raw GitHub credentials on Copilot failure
 */
export async function refreshGitHubAndCopilotTokens(credentials, proxyOptions = null, signal = null) {
  proxyOptions = await refreshProxyOptions(credentials.providerSpecificData, proxyOptions, signal);
  const newGitHubCreds = await refreshGitHubToken(credentials.refreshToken, proxyOptions, signal);
  if (!newGitHubCreds?.accessToken) return newGitHubCreds;

  const copilotToken = await refreshCopilotToken(newGitHubCreds.accessToken, proxyOptions, signal);
  if (!copilotToken) return newGitHubCreds;

  return {
    ...newGitHubCreds,
    providerSpecificData: {
      copilotToken:          copilotToken.token,
      copilotTokenExpiresAt: copilotToken.expiresAt,
    },
  };
}
