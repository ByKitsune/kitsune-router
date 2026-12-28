import { AttemptWindowExpired, checkAttemptWindow } from "./attemptBudget.js";
import { requiresOfficialAgent } from "./antigravityAccess.js";
import { PROVIDERS, PROVIDER_OAUTH } from "../config/providers.js";
import { OAUTH_ENDPOINTS, REFRESH_LEAD_MS } from "../config/appConstants.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { dedupRefresh, getRefreshProxyKey, MAX_DEDUP_CACHE_SIZE } from "./tokenRefresh/dedup.js";
import { isAccountRoutingFailure } from "../utils/accountTransport.js";
import { ManagedRelayConfigurationError } from "../config/managedRelay.js";
import { permitsRefresh, refreshPolicy, validToken } from "./tokenRefresh/grant.js";
import { parseExpiresIn, parseTimeMs } from "./tokenRefresh/time.js";
import { safeRefreshErrorType } from "../utils/oauthDiagnostics.js";
import { CLAUDE_ACCESS } from "./claudeAccountPolicy.js";
import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { setBounded } from "../utils/boundedCache.js";
import { parseVertexCredentialJson, readVertexMetadata, validVertexServiceAccount, validVertexBearer } from "./vertexCredentials.js";
import { VERTEX_CONFIG } from "../config/vertexConfig.js";
import {
  refreshXaiToken,
  refreshAccessToken,
  refreshKimiToken,
  refreshClineToken,
  refreshClaudeOAuthToken,
  refreshGoogleToken,
  refreshCodexToken,
  refreshKiroToken,
  refreshIflowToken,
  refreshGitHubToken,
  refreshCopilotToken,
  refreshCodebuddyToken,
  refreshCodebuddyIntlToken,
  refreshTraeToken,
  refreshZedToken,
  refreshWindsurfToken,
  classifyOAuthRefreshError,
} from "./tokenRefresh/providers.js";

// Re-export all provider refresh functions (preserves public API for all consumers)
export {
  refreshAccessToken,
  refreshKimiToken,
  refreshClineToken,
  refreshClaudeOAuthToken,
  refreshGoogleToken,
  refreshCodexToken,
  refreshKiroToken,
  refreshIflowToken,
  refreshGitHubToken,
  refreshCopilotToken,
  refreshCodebuddyToken,
  refreshCodebuddyIntlToken,
  refreshTraeToken,
  refreshZedToken,
  refreshWindsurfToken,
  classifyOAuthRefreshError,
};

export const TOKEN_EXPIRY_BUFFER_MS = 5 * 60 * 1000;

export function isUnrecoverableRefreshError(result) {
  return (
    result &&
    typeof result === "object" &&
    (result.claudeAccessFailure === CLAUDE_ACCESS.hold || result.claudeAccessFailure === CLAUDE_ACCESS.reauth ||
      result.error === "unrecoverable_refresh_error" ||
      result.error === "refresh_token_reused" ||
      result.error === "invalid_request" ||
      result.error === "invalid_grant")
  );
}

export function getRefreshLeadMs(provider) {
  if (Number.isFinite(REFRESH_LEAD_MS[provider])) return REFRESH_LEAD_MS[provider];
  // Legacy id after kimi-coding → kimi merge
  if (provider === "kimi-coding" && REFRESH_LEAD_MS.kimi) return REFRESH_LEAD_MS.kimi;
  return TOKEN_EXPIRY_BUFFER_MS;
}

export function parseVertexSaJson(apiKey) {
  const document = parseVertexCredentialJson(apiKey);
  return document?.type === "service_account" ? document : null;
}

// Bind bearer reuse to the supplied signing proof as well as account and policy.
const vertexTokenCache = new Map();

export async function refreshVertexToken(saJson, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!validVertexServiceAccount(saJson)) return null;
  const signingProof = saJson.private_key.replace(/\\n/g, "\n");
  const cacheKey = createHash("sha256").update(JSON.stringify([
    saJson.client_email, saJson.project_id, saJson.private_key_id, getRefreshProxyKey(proxyOptions),
  ])).update(signingProof).digest("hex");
  const cached = vertexTokenCache.get(cacheKey);

  if (cached && cached.expiresAt - Date.now() > 5 * 60 * 1000) {
    return { accessToken: cached.token, expiresAt: cached.expiresAt };
  }

  return dedupRefresh("vertex", cacheKey, async refreshSignal => {
  try {
    const { SignJWT, importPKCS8 } = await import("jose");
    log?.debug?.("TOKEN_REFRESH", "Vertex minting service-account token");
    const privateKey = await importPKCS8(signingProof, "RS256");
    const now = Math.floor(Date.now() / 1000);

    const jwt = await new SignJWT({ scope: "https://www.googleapis.com/auth/cloud-platform" })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(saJson.client_email)
      .setAudience(OAUTH_ENDPOINTS.google.token)
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(privateKey);

    const grantSignal = AbortSignal.any([refreshSignal, AbortSignal.timeout(VERTEX_CONFIG.metadataTimeoutMs)]);
    grantSignal.throwIfAborted();
    const res = await proxyAwareFetch(OAUTH_ENDPOINTS.google.token, {
      signal: grantSignal,
      redirect: "error",
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: jwt,
      }),
    }, proxyOptions);

    if (res.status !== 200) {
      try { void res.body?.cancel().catch(() => {}); } catch { /* Already closed. */ }
      log?.error?.("TOKEN_REFRESH", "Vertex token mint failed", { status: res.status });
      return null;
    }

    const tokens = await readVertexMetadata(res, grantSignal);
    const access_token = tokens?.access_token;
    const expiresIn = parseExpiresIn(tokens?.expires_in);
    if (tokens?.error != null || !validVertexBearer(access_token) || access_token === jwt || expiresIn === null ||
      (tokens.token_type !== undefined && (typeof tokens.token_type !== "string" || tokens.token_type.toLowerCase() !== "bearer"))) {
      log?.error?.("TOKEN_REFRESH", "Vertex token response has invalid credentials", { status: res.status });
      return null;
    }
    const expiresAt = Date.now() + Math.round(expiresIn * 1000);

    setBounded(vertexTokenCache, cacheKey, { token: access_token, expiresAt }, MAX_DEDUP_CACHE_SIZE);
    log?.info?.("TOKEN_REFRESH", "Vertex token minted");

    return { accessToken: access_token, expiresAt };
  } catch (error) {
    refreshSignal.throwIfAborted();
    if (isAccountRoutingFailure(error)) throw error;
    log?.error?.("TOKEN_REFRESH", "Vertex token error", { error: safeRefreshErrorType(error) });
    return null;
  }
  }, log, proxyOptions, signal);
}

function vertexRefreshHandler(c, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  const saJson = parseVertexSaJson(c.apiKey);
  if (!saJson) return null;
  return refreshVertexToken(saJson, log, proxyOptions, signal);
}

const REFRESH_HANDLERS = {
  "gemini-cli": (c, log, proxyOptions, signal) => refreshGoogleToken(c.refreshToken, PROVIDERS["gemini-cli"].clientId, PROVIDERS["gemini-cli"].clientSecret, log, proxyOptions, signal),
  antigravity: (c, log, proxyOptions, signal) => refreshGoogleToken(c.refreshToken, PROVIDERS.antigravity.clientId, PROVIDERS.antigravity.clientSecret, log, proxyOptions, signal),
  claude: (c, log, proxyOptions, signal) => refreshClaudeOAuthToken(c.refreshToken, log, proxyOptions, signal),
  codex: (c, log, proxyOptions, signal) => refreshCodexToken(c.refreshToken, log, proxyOptions, signal),
  iflow: (c, log, proxyOptions, signal) => refreshIflowToken(c.refreshToken, log, proxyOptions, signal),
  github: (c, log, proxyOptions, signal) => refreshGitHubToken(c.refreshToken, log, proxyOptions, signal),
  kiro: (c, log, proxyOptions, signal) => refreshKiroToken(c.refreshToken, c.providerSpecificData, log, proxyOptions, signal),
  xai: (c, log, proxyOptions, signal) => refreshXaiToken(c.refreshToken, log, proxyOptions, signal),
  // Grok CLI shares xAI OAuth client + token endpoint (device-code tokens refresh the same way)
  "grok-cli": (c, log, proxyOptions, signal) => refreshXaiToken(c.refreshToken, log, proxyOptions, signal),
  gcli: (c, log, proxyOptions, signal) => refreshXaiToken(c.refreshToken, log, proxyOptions, signal),
  "codebuddy-cn": (c, log, proxyOptions, signal) => refreshCodebuddyToken(c.refreshToken, log, proxyOptions, signal),
  "codebuddy-intl": (c, log, proxyOptions, signal) => refreshCodebuddyIntlToken(c.refreshToken, log, proxyOptions, signal),
  trae: (c, log, proxyOptions, signal) => refreshTraeToken(c.refreshToken, c, log, proxyOptions, signal),
  cline: (c, log, proxyOptions, signal) => refreshClineToken(c.refreshToken, log, proxyOptions, signal),
  clinepass: (c, log, proxyOptions, signal) => refreshClineToken(c.refreshToken, log, proxyOptions, signal),
  zed: (c, log, proxyOptions, signal) => refreshZedToken(signal),
  windsurf: (c, log, proxyOptions, signal) => refreshWindsurfToken(c, log, signal),
  // Kimi Code OAuth (merged into id `kimi`); legacy id still routes here
  kimi: (c, log, proxyOptions, signal) => refreshKimiToken(c.refreshToken, c, log, proxyOptions, signal),
  "kimi-coding": (c, log, proxyOptions, signal) => refreshKimiToken(c.refreshToken, c, log, proxyOptions, signal),
  vertex: vertexRefreshHandler,
  "vertex-partner": vertexRefreshHandler
};

export function supportsRefreshGrant(provider) {
  if (provider === "zed" || provider === "windsurf") return false;
  return Object.hasOwn(REFRESH_HANDLERS, provider) || (Object.hasOwn(PROVIDERS, provider)
    && !!(PROVIDERS[provider].refreshUrl || PROVIDER_OAUTH[provider]?.tokenUrl));
}

export async function getAccessToken(provider, credentials, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (requiresOfficialAgent(provider)) return null;
  if (!permitsRefresh(credentials) || !validToken(credentials.refreshToken)) {
    log?.warn?.("TOKEN_REFRESH", `No valid refresh token available for provider: ${provider}`);
    return null;
  }
  try {
    return await _getAccessTokenInternal(provider, credentials, log, refreshPolicy(credentials, proxyOptions), signal);
  } catch (error) {
    signal?.throwIfAborted();
    // A passive lookup returns no token when its configured route is down.
    // Never let this obscure an uncertain delivery or a confirmed relay denial.
    if (!isAccountRoutingFailure(error) || error.code || error instanceof ManagedRelayConfigurationError) throw error;
    const label = provider.charAt(0).toUpperCase() + provider.slice(1);
    log?.error?.("TOKEN_REFRESH", `Network error refreshing ${label} token`, { error: safeRefreshErrorType(error) });
    return null;
  }
}

async function _getAccessTokenInternal(provider, credentials, log, proxyOptions = null, signal = null) {
  if (provider === "gemini") {
    return refreshGoogleToken(credentials.refreshToken, PROVIDERS.gemini.clientId, PROVIDERS.gemini.clientSecret, log, proxyOptions, signal);
  }
  const handler = Object.hasOwn(REFRESH_HANDLERS, provider) && REFRESH_HANDLERS[provider];
  if (!handler) {
    log?.warn?.("TOKEN_REFRESH", `Unsupported provider for token refresh: ${provider}`);
    return null;
  }
  return handler(credentials, log, proxyOptions, signal);
}

export async function refreshTokenByProvider(provider, credentials, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (requiresOfficialAgent(provider)) return null;
  if (!permitsRefresh(credentials) || !validToken(credentials.refreshToken)) return null;
  const policy = refreshPolicy(credentials, proxyOptions);
  const handler = Object.hasOwn(REFRESH_HANDLERS, provider) && REFRESH_HANDLERS[provider];
  return handler ? handler(credentials, log, policy, signal) : refreshAccessToken(provider, credentials.refreshToken, credentials, log, policy, signal);
}

export function formatProviderCredentials(provider, credentials, log) {
  const config = PROVIDERS[provider];
  if (!config) {
    log?.warn?.("TOKEN_REFRESH", `No configuration found for provider: ${provider}`);
    return null;
  }

  switch (provider) {
    case "gemini":
      return {
        apiKey: credentials.apiKey,
        accessToken: credentials.accessToken,
        projectId: credentials.projectId
      };

    case "claude":
      return {
        apiKey: credentials.apiKey,
        accessToken: credentials.accessToken
      };

    case "codex":
    case "iflow":
    case "openai":
    case "openrouter":
    case "xai":
    case "grok-cli":
      return {
        apiKey: credentials.apiKey,
        accessToken: credentials.accessToken
      };

    case "antigravity":
    case "gemini-cli":
      return {
        accessToken: credentials.accessToken,
        refreshToken: credentials.refreshToken,
        projectId: credentials.projectId
      };

    default:
      return {
        apiKey: credentials.apiKey,
        accessToken: credentials.accessToken,
        refreshToken: credentials.refreshToken
      };
  }
}

export async function getAllAccessTokens(userInfo, log, signal = null) {
  signal?.throwIfAborted();
  const results = {};

  if (userInfo.connections && Array.isArray(userInfo.connections)) {
    for (const connection of userInfo.connections) {
      if (connection.isActive && connection.provider) {
        const token = await getAccessToken(connection.provider, connection, log, null, signal);
        signal?.throwIfAborted();

        if (validToken(token?.accessToken) && token.accessToken !== connection.accessToken
          && (parseTimeMs(token.expiresAt) ?? Infinity) > Date.now()) {
          results[connection.provider] = token;
        }
      }
    }
  }

  return results;
}

export async function refreshWithRetry(refreshFn, maxRetries = 3, log = null, signal = null, attemptBudget = null) {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    signal?.throwIfAborted();
    if (attempt > 0) {
      const delayMs = attempt * 1000;
      if (attemptBudget?.expired(delayMs)) throw new AttemptWindowExpired();
      log?.debug?.("TOKEN_REFRESH", `Retry ${attempt}/${maxRetries} after ${delayMs}ms`);
      try {
        await delay(delayMs, undefined, { signal: signal || undefined });
      } catch (error) {
        signal?.throwIfAborted();
        throw error;
      }
    }

    checkAttemptWindow(attemptBudget, signal);
    try {
      const result = await refreshFn();
      signal?.throwIfAborted();
      if (result) return result;
    } catch (error) {
      signal?.throwIfAborted();
      if (isAccountRoutingFailure(error) || error?.code === "ACCOUNT_REDIRECT_REFUSED" || error?.providerAccessFailure
          || error?.claudeAccessFailure || error?.code === "STALE_CONNECTION_WRITE") throw error;
      log?.warn?.("TOKEN_REFRESH", `Attempt ${attempt + 1}/${maxRetries} failed`, { error: safeRefreshErrorType(error) });
    }
  }

  log?.error?.("TOKEN_REFRESH", `All ${maxRetries} retry attempts failed`);
  return null;
}
