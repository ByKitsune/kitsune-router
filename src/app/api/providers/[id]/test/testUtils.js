import { getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { validateAudioKey } from "@/lib/network/audioKeyValidation.js";
import { probeSignal } from "@/lib/network/probeResponse.js";
import { isAnthropicCompatibleProvider, isOpenAICompatibleProvider, isCustomEmbeddingProvider } from "@/shared/constants/providerNodeTypes.js";
import { getConnectionHoldStatus } from "@/shared/utils/connectionStatus.js";
import { isConnectionPaused, supportsQuotaCaps } from "@/shared/utils/quotaCaps.js";
import { checkAndRefreshToken } from "@/sse/services/tokenRefresh.js";
import { recordClaudeAccessFailure } from "@/sse/services/claudeConnectionState.js";
import { PROVIDERS, PROVIDER_OAUTH } from "open-sse/config/providers.js";
import { providerAccessDetails } from "open-sse/services/providerAccess.js";
import { recordProviderAccessFailure } from "@/sse/services/providerAccessState.js";
import { requiresOfficialAgent } from "open-sse/services/antigravityAccess.js";
import { blockGoogleAccess } from "open-sse/services/projectId.js";
import { claudeAccessDetails, savedClaudeAccessRestriction } from "open-sse/services/claudeAccountPolicy.js";
import { resolveCursorModels } from "open-sse/services/cursorModels.js";
import { getCredentialExpiryMs, shouldRefreshCredentials } from "open-sse/services/oauthCredentialManager.js";
import { validToken } from "open-sse/services/tokenRefresh/grant.js";
import { validateFalApiKey } from "open-sse/services/falValidation.js";
import { validateTokenRouterKey } from "open-sse/services/tokenRouterValidation.js";
import { getEnvProxyUrl } from "open-sse/utils/proxyFetch.js";
import { getAccountRoutingPolicy, hasAccountProxyPolicy } from "open-sse/utils/accountTransport.js";
import { checkAccount } from "./providerChecks.js";
import { catalogRows, compatibleCatalog, fetchProbe, inconclusive, probeFailure, readMetadata, validProbeKey } from "./probeTransport.js";

const REFRESHABLE = new Set(["claude", "codex", "gemini-cli", "antigravity", "cline", "kiro", "kimi", "kimi-coding",
  "codebuddy-cn", "codebuddy-intl", "grok-cli"]);
const HEALTH_FIELDS = ["testStatus", "lastTested", "lastError", "lastErrorAt", "errorCode", "rateLimitedUntil", "backoffLevel",
  "quotaCaps", "pausedUntil", "providerAccessFailure", "claudeAccessFailure"];
const officialOnly = () => ({ valid: false, error: "Use the official agent.", statusCode: 403, code: "official_agent_required" });
const stale = () => inconclusive("Connection changed during verification. Test it again.", 409);
const cancelled = () => inconclusive("Connection test cancelled.", 499);

function unavailable(connection) {
  if (connection.isActive === false) return { valid: false, skipped: true, statusCode: 409, code: "probe_disabled", error: "Connection disabled." };
  if (isConnectionPaused(connection)) return { valid: false, skipped: true, statusCode: 409, code: "probe_paused", error: "Connection paused." };
  return null;
}

function isKey(connection) {
  return /^api_?key$/i.test(connection.authType) || connection.authType === "cookie"
    || (connection.provider === "kiro" && connection.providerSpecificData?.authMethod === "api_key");
}

export async function testApiKeyConnection(connection, effectiveProxy = null, { signal: callerSignal, request } = {}) {
  const { provider, apiKey } = connection;
  const signal = probeSignal(callerSignal);
  try {
    signal.throwIfAborted();
    if (requiresOfficialAgent(provider)) return officialOnly();
    const skipped = unavailable(connection);
    if (skipped) return skipped;
    if (getConnectionHoldStatus(connection)) return inconclusive("Connection requires operator action.", 409);
    if (PROVIDERS[provider]?.noAuth) return { valid: true, error: null, skipped: true };
    // A Vertex credential may be a multiline document, not a malformed
    // bearer token. The saved check cannot renew a borrowed grant.
    if (provider === "vertex" || provider === "vertex-partner") {
      return { ...inconclusive("Use the credential editor to verify this Vertex credential.", 400), code: "probe_unsupported" };
    }
    if (!(provider === "ollama-local" && (apiKey == null || apiKey === "")) && !validProbeKey(apiKey)) {
      return { valid: false, error: "Missing or invalid API key", statusCode: 401 };
    }
    if (effectiveProxy == null && hasAccountProxyPolicy(getAccountRoutingPolicy(connection))) {
      effectiveProxy = await resolveConnectionProxyConfig(connection.providerSpecificData);
      signal.throwIfAborted();
      if (!hasAccountProxyPolicy(effectiveProxy)) return inconclusive("The configured connection proxy is unavailable.", 503);
    }
    const context = { proxy: effectiveProxy, signal, request };
    if (isOpenAICompatibleProvider(provider) || isAnthropicCompatibleProvider(provider) || isCustomEmbeddingProvider(provider)) {
      const result = await compatibleCatalog(connection, context);
      return result.valid ? { valid: true, error: null, verification: "catalog" } : result;
    }
    switch (provider) {
      case "deepgram":
      case "elevenlabs":
      case "assemblyai":
        return await validateAudioKey(provider, apiKey, effectiveProxy, signal);
      case "tokenrouter":
      case "fal-ai": {
        let statusCode;
        const fetcher = async (url, init) => {
          const combined = AbortSignal.any([signal, init.signal]);
          const response = await fetchProbe(url, init, { ...context, signal: combined });
          statusCode = response.status;
          if (provider === "tokenrouter" && response.ok && !catalogRows(await readMetadata(response, combined, true))) {
            throw new Error("Invalid TokenRouter catalog");
          }
          return response;
        };
        const result = provider === "tokenrouter" ? await validateTokenRouterKey(apiKey, fetcher)
          : await validateFalApiKey(apiKey, fetcher, { signal });
        if (result.valid) return { ...result, verification: "catalog" };
        return { ...result, statusCode, ...(![401, 403].includes(statusCode) && { inconclusive: true }) };
      }
      default:
        return await checkAccount(connection, context, false);
    }
  } catch (error) {
    return callerSignal?.aborted ? cancelled() : probeFailure(error, signal);
  }
}

async function probeOAuth(connection, context) {
  const { signal, proxy } = context;
  if (connection.provider === "cursor") {
    // The native HTTP/2 catalog cannot honor an environment proxy.
    if (!hasAccountProxyPolicy(proxy) && getEnvProxyUrl(PROVIDER_OAUTH.cursor.agentEndpoint)) {
      return inconclusive("Cannot safely check Cursor over the configured proxy.", 503);
    }
    const result = await resolveCursorModels(connection, { proxyOptions: proxy, signal, forceRefresh: true });
    return result?.models?.length ? { valid: true, error: null } : inconclusive("Could not verify the Cursor account.");
  }
  return checkAccount(connection, context, true);
}

async function testOAuthConnection(connection, context) {
  const { signal, proxy } = context;
  const { provider } = connection;
  const canRefresh = REFRESHABLE.has(provider) && validToken(connection.refreshToken);
  const refresh = async force => {
    // URL rewriting cannot keep the rotating proof on the registered token
    // endpoint. A failed refresh never goes direct.
    if (proxy?.vercelRelayUrl) throw new Error("[ProxyFetch] Unsupported token relay");
    const updated = await checkAndRefreshToken(provider, connection, {
      force, signal, proxyOptions: proxy, refreshProject: false,
    });
    signal.throwIfAborted();
    if (!validToken(updated.accessToken) || (updated.accessToken === connection.accessToken
      && updated.lastRefreshAt === connection.lastRefreshAt && updated.refreshToken === connection.refreshToken
      && getCredentialExpiryMs(updated) === getCredentialExpiryMs(connection))) return false;
    connection = updated;
    // The refreshed fence describes the grant actually committed by the
    // credential manager. It may have rotated without changing registration.
    if (updated._writeFence) await ensureCurrent(updated._writeFence.connection, updated._writeFence.importRevision, signal);
    return true;
  };
  let refreshed = false;
  if (canRefresh && (!validToken(connection.accessToken) || shouldRefreshCredentials(provider, connection))) {
    refreshed = await refresh(!validToken(connection.accessToken));
    if (!refreshed) return inconclusive("Could not refresh the access token.", 503);
  }
  if (!validToken(connection.accessToken)) return { valid: false, error: "No access token", statusCode: 401 };
  const expires = getCredentialExpiryMs(connection);
  if (expires !== null && expires <= Date.now()) return { valid: false, error: "Token expired", statusCode: 401 };

  let result = await probeOAuth(connection, context);
  if (result.statusCode === 401 && !result.claudeAccessFailure && !result.providerAccessFailure && canRefresh && !refreshed) {
    await ensureCurrent(connection, connection._writeFence?.importRevision, signal);
    refreshed = await refresh(true);
    if (!refreshed) return inconclusive("Could not refresh the rejected access token.", 503);
    result = await probeOAuth(connection, context);
  }
  return { ...result, refreshed, verificationFence: connection._writeFence };
}

// A batch row can have been disabled, replaced, moved to another account or
// imported again while waiting for its slot. Never test the replacement under
// the original label, even if the same opaque connection ID was reused.
function matchesSelection(connection, selected, importRevision) {
  if (importRevision != null && importRevision !== connection._writeFence?.importRevision) return false;
  if (!selected) return true;
  return ["id", "provider", "authType", "credentialEpoch", "apiKey", "accessToken", "refreshToken"]
    .every(key => connection[key] === selected[key])
    && JSON.stringify(connection.providerSpecificData) === JSON.stringify(selected.providerSpecificData);
}

async function ensureCurrent(selected, revision, signal) {
  signal.throwIfAborted();
  const current = await getProviderConnectionById(selected.id);
  signal.throwIfAborted();
  if (!current || unavailable(current) || getConnectionHoldStatus(current) || !matchesSelection(current, selected, revision)
    || JSON.stringify(current.quotaCaps) !== JSON.stringify(selected.quotaCaps)) {
    throw Object.assign(new Error("Stale probe"), { code: "STALE_CONNECTION_WRITE" });
  }
}

async function saveProbeHealth(connection, result, context, testedAt) {
  const { id } = connection;
  const expected = result.verificationFence || connection._writeFence;
  const original = expected?.connection || connection;
  if (result.claudeAccessFailure) {
    await recordClaudeAccessFailure(id, result.claudeAccessFailure, expected && { ...expected, signal: context.signal });
    return;
  }
  if (result.providerAccessFailure) {
    const committed = await recordProviderAccessFailure(id, result.providerAccessFailure, { ...expected, signal: context.signal });
    if (!committed) throw Object.assign(new Error("Stale probe"), { code: "STALE_CONNECTION_WRITE" });
    if (["antigravity", "gemini-cli"].includes(original.provider)) {
      blockGoogleAccess(id, original.accessToken, original.provider, context.proxy, {
        committed: true, policyReason: result.providerAccessFailure,
      });
    }
    return;
  }
  const locks = Object.entries(original).filter(([field]) => field.startsWith("modelLock_"));
  // testStatus:active is an explicit reactivation in the repository. A metadata
  // lookup cannot release another model's cooldown or an account-wide block.
  const now = Date.now();
  if (result.valid && (new Date(original.rateLimitedUntil).getTime() > now
    || locks.some(([, until]) => new Date(until).getTime() > now))) return;
  const patch = {
    testStatus: result.valid ? "active" : "error",
    lastTested: testedAt, lastError: result.error || null, lastErrorAt: result.error ? testedAt : null,
    errorCode: result.valid ? null : result.statusCode ?? null,
  };
  const updated = await updateProviderConnection(id, patch, {
    expected,
    expectedValues: Object.fromEntries(HEALTH_FIELDS.map(field => [field, original[field]])),
    expectedModelLocks: Object.fromEntries(locks),
    resolveHealth: current => context.signal.aborted || unavailable(current) || getConnectionHoldStatus(current) ? null : patch,
  });
  if (updated === null) throw Object.assign(new Error("Stale probe"), { code: "STALE_CONNECTION_WRITE" });
}

export async function testSingleConnection(id, { request, signal: callerSignal = request?.signal, selected, importRevision } = {}) {
  const start = Date.now();
  const signal = probeSignal(callerSignal);
  const finish = result => ({ ...result, latencyMs: Date.now() - start, testedAt: new Date().toISOString() });
  let connection;
  try {
    signal.throwIfAborted();
    connection = await getProviderConnectionById(id);
    signal.throwIfAborted();
    if (!connection) return finish({ valid: false, error: "Connection not found", statusCode: 404 });
    if (!matchesSelection(connection, selected, importRevision)) return finish(stale());
    if (requiresOfficialAgent(connection.provider)) return finish(officialOnly());
    const restriction = savedClaudeAccessRestriction(connection);
    if (restriction) {
      const { message, status } = claudeAccessDetails(restriction);
      return finish({ valid: false, error: message, statusCode: status });
    }
    const saved = providerAccessDetails(connection.providerAccessFailure, connection.provider);
    if (saved) return finish({ valid: false, error: saved.message, statusCode: saved.status, code: saved.code });
    const hold = getConnectionHoldStatus(connection);
    if (hold) {
      return finish({ valid: false, error: hold === "restricted" ? "Account restricted. Check access with the provider." : "Sign in again to verify this account.",
        statusCode: hold === "restricted" ? 403 : 401 });
    }
    const skipped = unavailable(connection);
    if (skipped) return finish(skipped);
    if (PROVIDERS[connection.provider]?.noAuth) return finish({ valid: true, error: null, skipped: true });
    const capped = supportsQuotaCaps(connection.provider) && connection.quotaCaps != null;
    if (capped && isKey(connection)) return finish(inconclusive("Synthetic probes are disabled for connections with quota caps.", 409));
    const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
    signal.throwIfAborted();
    if (proxy?.source === "error" || (proxy?.connectionProxyEnabled && !proxy.connectionProxyUrl)
      || (!hasAccountProxyPolicy(proxy) && hasAccountProxyPolicy(getAccountRoutingPolicy(connection)))) {
      return finish(inconclusive("The configured connection proxy is unavailable.", 503));
    }
    await ensureCurrent(connection, connection._writeFence?.importRevision, signal);
    const context = { proxy, request, signal };
    let result;
    if (capped && connection.provider === "codex") {
      // No refresh, synthetic inference or health mutation on a capped account.
      if (!validToken(connection.accessToken)) return finish(inconclusive("Unable to verify capped Codex usage."));
      result = await checkAccount(connection, context, true);
    } else if (isKey(connection)) {
      const account = connection.provider === "kiro" && !connection.apiKey ? { ...connection, apiKey: connection.accessToken } : connection;
      result = await testApiKeyConnection(account, proxy, context);
    } else {
      result = await testOAuthConnection(connection, context);
    }
    signal.throwIfAborted();
    // Never serialize a credential fence, grant, URL or provider response.
    const { valid, error, code, statusCode, inconclusive: uncertain, refreshed } = result;
    const report = finish({ valid, error, refreshed: !!refreshed, ...(code && { code }), ...(statusCode && { statusCode }),
      ...(valid && { verification: result.verification || "metadata" }), ...(uncertain && { inconclusive: true }) });
    if (!uncertain && (!capped || result.providerAccessFailure) && !result.skipHealth && !result.skipped) {
      await saveProbeHealth(connection, result, context, report.testedAt);
    }
    return report;
  } catch (error) {
    if (callerSignal?.aborted) return finish(cancelled());
    const denial = providerAccessDetails(error?.providerAccessFailure, connection?.provider);
    if (denial) return finish({ valid: false, error: denial.message, statusCode: denial.status, code: denial.code });
    const restriction = claudeAccessDetails(error?.claudeAccessFailure);
    if (restriction) return finish({ valid: false, error: restriction.message, statusCode: restriction.status });
    return finish(probeFailure(error, signal));
  }
}
