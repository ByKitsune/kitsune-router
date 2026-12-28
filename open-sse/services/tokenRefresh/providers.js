import { requiresOfficialAgent } from "../antigravityAccess.js";
import { CLAUDE_ACCESS } from "../claudeAccountPolicy.js";
import { classifyProviderAccess } from "../providerAccess.js";
import { PROVIDERS, PROVIDER_OAUTH } from "../../config/providers.js";
import { OAUTH_ENDPOINTS, GITHUB_COPILOT, buildKimiHeaders } from "../../config/appConstants.js";
import { ACCOUNT_REDIRECT_STATUSES, UpstreamHeadersTimeout, unconfirmedDelivery } from "../../config/accountTransport.js";
import { MAX_RATE_LIMIT_COOLDOWN_MS, REVOKED_TOKEN_COOLDOWN_MS, TRANSIENT_COOLDOWN_MS } from "../../config/errorConfig.js";
import { FETCH_CONNECT_TIMEOUT_MS } from "../../config/runtimeConfig.js";
import { discardAccountResponse, isAccountRoutingFailure } from "../../utils/accountTransport.js";
import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { MAX_UPSTREAM_ERROR_BYTES } from "../../utils/error.js";
import { extractResetsAtMs } from "../accountFallback.js";
import {
  codexAccessExpiryMs, permitsRefresh, refreshedExpiry, refreshPolicy, refreshTokenDeadline, singleUseRefresh, validToken,
} from "./grant.js";
import { parseExpiresIn, parseOAuthTimeMs } from "./time.js";
import { kiroGrantBinding } from "./kiroBinding.js";
import { dedupRefresh, deferRefreshUntil } from "./dedup.js";
import { KIRO_CLI_USER_AGENT, TRAE_USER_AGENT } from "../../config/clientVersions.js";
import { assertValidAwsRegion } from "../../config/awsRegions.js";
import {
  OAUTH_ENDPOINT_FAILURE, readClaudeOAuthError, readOAuthGrantBody, readOAuthGrantError, safeOAuthErrorCode, safeRefreshErrorType, safeRefreshExpiry,
} from "../../utils/oauthDiagnostics.js";

const GOOGLE_PROFILES = ["antigravity", "gemini-cli"];
const GOOGLE_IDENTITY_SCOPES = new Set([
  "openid", "email", "profile", "https://www.googleapis.com/auth/userinfo.email", "https://www.googleapis.com/auth/userinfo.profile",
]);
const OAUTH_SCOPE = /^[\x21\x23-\x5b\x5d-\x7e]+(?: [\x21\x23-\x5b\x5d-\x7e]+)*$/;
const REJECTED_PROOFS = new Set([
  "refresh_token_expired", "refresh_token_reused", "refresh_token_invalidated",
  "invalid_refresh_token", "token_revoked", "refresh_token_revoked", "invalid_grant",
]);

function rethrowRefreshPolicyOrAbort(signal, error) {
  signal.throwIfAborted();
  if (isAccountRoutingFailure(error)) throw error;
}

function reauthentication(code) {
  return { error: "unrecoverable_refresh_error", code, providerAccessFailure: "credential_reauthentication" };
}

function classifyGrantError(parsed, status, provider) {
  // Only token-endpoint codes establish revocation. Neither prose, an
  // unexpected HTTP status nor conflicting error fields are sufficient.
  const raw = parsed?.error?.code ?? parsed?.error ?? parsed?.error_code;
  const code = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const rejectedCodexProof = provider === "codex" && (code === "token_invalidated" || (status === 401 && code === "token_expired"));
  const permanent = (status === 400 || status === 401) && (REJECTED_PROOFS.has(code) || rejectedCodexProof)
    && (parsed.error_code == null || parsed.error_code === raw);
  return { status, code: permanent ? code : safeOAuthErrorCode(parsed), permanent };
}

export function classifyOAuthRefreshError(errorText = "", status = 0, provider = null) {
  let parsed;
  if (typeof errorText === "string" && errorText.length <= MAX_UPSTREAM_ERROR_BYTES && Buffer.byteLength(errorText) <= MAX_UPSTREAM_ERROR_BYTES) {
    try { parsed = JSON.parse(errorText); } catch { /* The text is not policy evidence. */ }
  }
  return classifyGrantError(parsed, status, provider);
}

async function grantFailure(provider, response, signal, log) {
  const { status } = response;
  // A token endpoint's Retry-After applies to this proof and egress only.
  if (status === 429 || status >= 500) {
    const deadline = extractResetsAtMs(response);
    deferRefreshUntil(signal, deadline ? Math.min(deadline, Date.now() + MAX_RATE_LIMIT_COOLDOWN_MS)
      : Date.now() + TRANSIENT_COOLDOWN_MS);
  }
  let failure = null;
  let code;
  if (provider === "claude") {
    const diagnostic = await readClaudeOAuthError(response, signal);
    code = diagnostic?.code ?? "upstream_error";
    if (diagnostic?.claudeAccessFailure) failure = { claudeAccessFailure: diagnostic.claudeAccessFailure };
  } else {
    const body = await readOAuthGrantError(response, signal);
    const diagnostic = classifyGrantError(body, status, provider);
    code = diagnostic.code;
    // Copilot exchanges an access token for a service token. This is not
    // evidence that the underlying GitHub OAuth refresh proof was revoked.
    if (body && provider !== "copilot") {
      if (diagnostic.permanent) {
        failure = provider === "codex" && REJECTED_PROOFS.has(code) && code !== "refresh_token_revoked"
          ? { error: "unrecoverable_refresh_error", code } : reauthentication(code);
      } else if (provider !== "google") {
        // Only registered Code Assist clients can receive Code Assist policy.
        const denied = classifyProviderAccess(provider, status, body);
        if (denied?.providerAccessFailure && (provider !== "codex" ||
          denied.providerAccessFailure === "account_suspended" || denied.providerAccessFailure === "account_deactivated")) {
          failure = { error: "unrecoverable_refresh_error", code: denied.code, providerAccessFailure: denied.providerAccessFailure };
        }
      }
    }
  }
  signal.throwIfAborted();
  if (failure) deferRefreshUntil(signal, Date.now() + REVOKED_TOKEN_COOLDOWN_MS);
  else if (status === 400 || status === 401 || status === 403) deferRefreshUntil(signal, Date.now() + TRANSIENT_COOLDOWN_MS);
  log?.error?.("TOKEN_REFRESH", `Failed to refresh token for ${provider}`, provider === "kiro" ? { status } : {
    status, error: code, ...(failure?.claudeAccessFailure ? { reason: failure.claudeAccessFailure } : {}),
  });
  return failure;
}

// A replacement transport can ignore its signal. Bound that wait as well,
// dispose any late body, and never authorize a retry of an ambiguous POST.
async function grantHeaders(url, init, policy) {
  init.signal.throwIfAborted();
  const deadline = new AbortController();
  const signal = AbortSignal.any([init.signal, deadline.signal]);
  const pending = proxyAwareFetch(url, {
    ...init, signal, redirect: "error", cache: "no-store", upstreamHeadersTimeoutMs: FETCH_CONNECT_TIMEOUT_MS,
  }, policy);
  let timer;
  try {
    return await Promise.race([pending, new Promise((_, reject) => {
      timer = setTimeout(() => {
        const timeout = new UpstreamHeadersTimeout(FETCH_CONNECT_TIMEOUT_MS);
        reject(init.method === "POST" ? unconfirmedDelivery() : timeout);
        deadline.abort(timeout);
        pending.then(discardAccountResponse, () => {});
      }, FETCH_CONNECT_TIMEOUT_MS);
      timer.unref?.();
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchGrant(provider, url, init, policy, log) {
  const { signal } = init;
  let readingRotation = false;
  try {
    const response = await grantHeaders(url, init, policy);
    if (response.redirected || ACCOUNT_REDIRECT_STATUSES.includes(response.status)) {
      discardAccountResponse(response);
      throw Object.assign(new Error("[ProxyFetch] Token endpoint redirect refused"), { code: "ACCOUNT_REDIRECT_REFUSED" });
    }
    if (!response.ok) return { failure: await grantFailure(provider, response, signal, log) };
    if (signal.aborted && init.method !== "POST") {
      discardAccountResponse(response);
      signal.throwIfAborted();
    }
    // A completed rotation can win the race with cancellation. Only finish
    // reading this already-returned success; never start another exchange or
    // profile lookup. The body still has its own byte and wall-clock bounds.
    readingRotation = init.method === "POST" && response.status === 200 && singleUseRefresh(provider);
    const data = await readOAuthGrantBody(response, signal.aborted ? null : signal);
    if (data.error != null || data.error_code != null || data.response?.error != null || data.success === false) return { failure: null };
    return { data };
  } catch (error) {
    // A 200 can consume a single-use proof even if the caller leaves before
    // the last body byte. Record that boundary before propagating cancellation.
    if (readingRotation) deferRefreshUntil(signal, Infinity);
    rethrowRefreshPolicyOrAbort(signal, error);
    if (!readingRotation) deferRefreshUntil(signal, Date.now() + TRANSIENT_COOLDOWN_MS);
    log?.error?.("TOKEN_REFRESH", `Error refreshing token for ${provider}`, { error: safeRefreshErrorType(error) });
    return { failure: null };
  }
}

function validGrant(accessToken, refreshToken, previousProof, clientSecret) {
  return validToken(accessToken) && accessToken !== previousProof && accessToken !== refreshToken
    && accessToken !== clientSecret && (refreshToken == null || (validToken(refreshToken) && refreshToken !== clientSecret));
}

function bearerGrant(tokens, refreshToken, clientSecret) {
  return tokens?.error == null && validGrant(tokens?.access_token, tokens?.refresh_token, refreshToken, clientSecret)
    && (tokens.token_type === undefined || (typeof tokens.token_type === "string" && tokens.token_type.toLowerCase() === "bearer"));
}

function accessLifetime(relative, absolute, upperBoundMs = null) {
  const issued = Date.now();
  if (absolute == null && upperBoundMs === null) return { expiresIn: parseExpiresIn(relative, issued) };
  return refreshedExpiry({ expiresAt: absolute, expiresIn: relative }, issued, upperBoundMs);
}

function oauthCredentials(tokens, refreshToken, upperBoundMs = null) {
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token || refreshToken,
    ...accessLifetime(tokens.expires_in, tokens.expires_at, upperBoundMs),
  };
}

// RFC 6749 §§5.1 and 6: an omitted scope keeps the original grant. Do not
// require optional sign-in permissions or request a wider grant on refresh.
function scopeFailure(provider, scope, signal) {
  if (scope === undefined) return undefined;
  if (typeof scope !== "string" || !OAUTH_SCOPE.test(scope)) return null;
  const required = provider === "claude" ? "user:inference" : "https://www.googleapis.com/auth/cloud-platform";
  const granted = scope.split(" ");
  if (granted.includes(required)) return undefined;
  // Unknown alternative service scopes are not evidence of an account
  // restriction. Only a conclusively identity-only grant requires sign-in.
  if (!granted.every(value => provider === "claude" ? value === "user:profile" : GOOGLE_IDENTITY_SCOPES.has(value))) return null;
  signal.throwIfAborted();
  deferRefreshUntil(signal, Date.now() + REVOKED_TOKEN_COOLDOWN_MS);
  return provider === "claude" ? { claudeAccessFailure: CLAUDE_ACCESS.reauth } : reauthentication("invalid_scope");
}

let _xaiServiceSingleton = null;
export async function refreshXaiToken(refreshToken, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!validToken(refreshToken)) return null;
  return dedupRefresh("xai", refreshToken, async refreshSignal => {
    try {
      if (!_xaiServiceSingleton) {
        const mod = await import("../../../src/lib/oauth/services/xai.js");
        _xaiServiceSingleton = new mod.XaiService();
      }
      refreshSignal.throwIfAborted();
      const tokens = await _xaiServiceSingleton.refreshAccessToken(refreshToken, proxyOptions, refreshSignal);
      if (!bearerGrant(tokens, refreshToken)) return null;
      return { ...oauthCredentials(tokens, refreshToken), idToken: validToken(tokens.id_token) ? tokens.id_token : undefined };
    } catch (error) {
      rethrowRefreshPolicyOrAbort(refreshSignal, error);
      log?.warn?.("TOKEN_REFRESH", "xai refresh failed", { error: safeRefreshErrorType(error) });
      if ((error?.status === 400 || error?.status === 401) && error[OAUTH_ENDPOINT_FAILURE] === "invalid_grant") {
        deferRefreshUntil(refreshSignal, Date.now() + REVOKED_TOKEN_COOLDOWN_MS);
        return reauthentication("invalid_grant");
      }
      return null;
    }
  }, log, proxyOptions, signal);
}

// Per-provider variants of the generic OAuth refresh grant.
const REFRESH_PROFILES = {
  claude: { json: true, publicClient: true, url: () => OAUTH_ENDPOINTS.anthropic.token },
  iflow: {
    url: () => OAUTH_ENDPOINTS.iflow.token,
    extraHeaders: (_creds, cfg) => ({ Authorization: `Basic ${btoa(`${cfg.clientId}:${cfg.clientSecret}`)}` }),
  },
  github: { url: () => OAUTH_ENDPOINTS.github.token },
  kimi: { extraHeaders: creds => buildKimiHeaders(creds?.providerSpecificData?.deviceId) },
};

export async function refreshAccessToken(provider, refreshToken, credentials, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (requiresOfficialAgent(provider) || (credentials && !permitsRefresh(credentials))) return null;
  if (typeof provider !== "string" || !Object.hasOwn(PROVIDERS, provider)) {
    log?.warn?.("TOKEN_REFRESH", "Unknown refresh provider");
    return null;
  }
  if (!validToken(refreshToken)) {
    log?.warn?.("TOKEN_REFRESH", `No refresh token available for provider: ${provider}`);
    return null;
  }
  const config = PROVIDERS[provider];
  proxyOptions = refreshPolicy(credentials, proxyOptions);
  // Direct engine consumers must not seed a less restrictive result under
  // the same proof as a specialized refresh.
  if (GOOGLE_PROFILES.includes(provider)) {
    return refreshGoogleToken(refreshToken, config.clientId, config.clientSecret, log, proxyOptions, signal);
  }
  if (provider === "codex") return refreshCodexToken(refreshToken, log, proxyOptions, signal);
  if (provider === "kiro") return refreshKiroToken(refreshToken, credentials?.providerSpecificData, log, proxyOptions, signal);
  if (provider === "cline" || provider === "clinepass") return refreshClineToken(refreshToken, log, proxyOptions, signal);
  if (provider === "xai" || provider === "grok-cli") return refreshXaiToken(refreshToken, log, proxyOptions, signal);
  if (provider === "codebuddy-cn" || provider === "codebuddy-intl") return refreshCodebuddy(provider, refreshToken, log, proxyOptions, signal);
  const profile = REFRESH_PROFILES[provider];
  const url = profile?.url?.() || config.refreshUrl || PROVIDER_OAUTH[provider]?.tokenUrl;
  if (!url) {
    log?.warn?.("TOKEN_REFRESH", `No refresh URL configured for provider: ${provider}`);
    return null;
  }
  return dedupRefresh(provider, refreshToken, async refreshSignal => {
    const payload = { grant_type: "refresh_token", refresh_token: refreshToken, client_id: config.clientId };
    if (!profile?.publicClient && config.clientSecret) payload.client_secret = config.clientSecret;
    const { data: tokens, failure } = await fetchGrant(provider, url, {
      method: "POST", signal: refreshSignal,
      headers: {
        "Content-Type": profile?.json ? "application/json" : "application/x-www-form-urlencoded",
        Accept: "application/json",
        ...profile?.extraHeaders?.(credentials, config),
      },
      body: profile?.json ? JSON.stringify(payload) : new URLSearchParams(payload),
    }, proxyOptions, log);
    if (!tokens) return failure;
    if (!bearerGrant(tokens, refreshToken, config.clientSecret)) return null;
    if (provider === "claude") {
      const denied = scopeFailure(provider, tokens.scope, refreshSignal);
      if (denied !== undefined) return denied;
    }
    log?.info?.("TOKEN_REFRESH", `Successfully refreshed token for ${provider}`, {
      hasNewRefreshToken: !!tokens.refresh_token, expiresIn: safeRefreshExpiry(tokens.expires_in),
    });
    const grant = oauthCredentials(tokens, refreshToken);
    if (provider === "claude") {
      const refreshTokenExpiresAt = refreshTokenDeadline(tokens, Date.now());
      if (refreshTokenExpiresAt) grant.providerSpecificData = { refreshTokenExpiresAt };
    }
    return grant;
  }, log, proxyOptions, signal);
}

export async function refreshKimiToken(refreshToken, credentials, log, proxyOptions = null, signal = null) {
  return refreshAccessToken("kimi", refreshToken, credentials, log, proxyOptions, signal);
}

export async function refreshClineToken(refreshToken, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!validToken(refreshToken)) return null;
  return dedupRefresh("cline", refreshToken, async refreshSignal => {
    const { data, failure } = await fetchGrant("cline", PROVIDERS.cline?.refreshUrl, {
      signal: refreshSignal, method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ refreshToken, grantType: "refresh_token", clientType: "extension" }),
    }, proxyOptions, log);
    if (!data) return failure;
    const tokens = data.data ?? data;
    if (tokens.error != null || !validGrant(tokens.accessToken, tokens.refreshToken, refreshToken)) return null;
    return {
      accessToken: tokens.accessToken, refreshToken: tokens.refreshToken || refreshToken,
      ...accessLifetime(tokens.expiresIn ?? tokens.expires_in, tokens.expiresAt ?? tokens.expires_at),
    };
  }, log, proxyOptions, signal);
}

export async function refreshClaudeOAuthToken(refreshToken, log, proxyOptions = null, signal = null) {
  return refreshAccessToken("claude", refreshToken, {}, log, proxyOptions, signal);
}

export async function refreshGoogleToken(refreshToken, clientId, clientSecret, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!validToken(refreshToken) || !validToken(clientId) || !validToken(clientSecret)) return null;
  const registration = GOOGLE_PROFILES.find(id => PROVIDERS[id]?.clientId === clientId);
  if (registration && requiresOfficialAgent(registration)) return null;
  const provider = registration && clientSecret === PROVIDERS[registration].clientSecret ? registration : "google";
  // Registration material belongs in the digested proof, never in dedup's
  // provider label (which is logged). Preserve the native registered key so
  // persistence owners can recover an already-acquired rotation on abort.
  const proof = provider === "google" ? JSON.stringify([clientId, clientSecret, refreshToken]) : refreshToken;
  return dedupRefresh(provider, proof, async refreshSignal => {
    const { data: tokens, failure } = await fetchGrant(provider, OAUTH_ENDPOINTS.google.token, {
      signal: refreshSignal, method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret,
      }),
    }, proxyOptions, log);
    if (!tokens) return failure;
    const expiresIn = parseExpiresIn(tokens.expires_in);
    if (!bearerGrant(tokens, refreshToken, clientSecret) || expiresIn === null || tokens.refresh_token === null) {
      log?.error?.("TOKEN_REFRESH", "Google refresh returned an invalid token response");
      return null;
    }
    if (provider !== "google") {
      const denied = scopeFailure(provider, tokens.scope, refreshSignal);
      if (denied !== undefined) return denied;
    }
    log?.info?.("TOKEN_REFRESH", "Successfully refreshed Google token", { expiresIn });
    return oauthCredentials(tokens, refreshToken);
  }, log, proxyOptions, signal);
}

export async function refreshCodexToken(refreshToken, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!validToken(refreshToken)) return null;
  return dedupRefresh("codex", refreshToken, async refreshSignal => {
    const { data: tokens, failure } = await fetchGrant("codex", OAUTH_ENDPOINTS.openai.token, {
      signal: refreshSignal, method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ client_id: PROVIDERS.codex.clientId, grant_type: "refresh_token", refresh_token: refreshToken }),
    }, proxyOptions, log);
    if (!tokens) return failure;
    if (!bearerGrant(tokens, refreshToken)) return null;
    log?.info?.("TOKEN_REFRESH", "Successfully refreshed Codex token", {
      hasNewRefreshToken: !!tokens.refresh_token, hasIdToken: !!tokens.id_token, expiresIn: safeRefreshExpiry(tokens.expires_in),
    });
    return {
      ...oauthCredentials(tokens, refreshToken, codexAccessExpiryMs(tokens.access_token)),
      idToken: validToken(tokens.id_token) ? tokens.id_token : undefined,
    };
  }, log, proxyOptions, signal);
}

async function resolveKiroProfileArnPatch(providerSpecificData, accessToken, refreshedArn, proxyOptions, signal) {
  // This enrichment follows an already-acquired rotating grant. Cancellation
  // must stop profile I/O, not discard tokens that still need to be committed.
  if (signal.aborted || providerSpecificData?.profileArn) return {};
  let profileArn = typeof refreshedArn === "string" ? refreshedArn.trim() : null;
  if (!validToken(profileArn) || profileArn === accessToken) {
    const { fetchKiroProfileArn } = await import("../../../src/lib/oauth/providerHelpers.js");
    if (signal.aborted) return {};
    try { profileArn = await fetchKiroProfileArn(accessToken, proxyOptions, signal); }
    catch (error) {
      if (signal.aborted) return {};
      throw error;
    }
  }
  return profileArn ? { providerSpecificData: { profileArn } } : {};
}

// Entra may omit offline_access in the access token's scope. If it reports
// a resource scope, a different tenant's conversation permission is not ours.
function matchesKiroScope(requested, granted) {
  if (granted === undefined) return true;
  if (typeof granted !== "string" || !OAUTH_SCOPE.test(granted)) return false;
  const permission = requested.split(" ").find(value =>
    value === "codewhisperer:conversations" || value.endsWith("/codewhisperer:conversations"));
  if (!permission) return true;
  const received = granted.split(" ");
  return received.includes(permission) || received.includes(encodeURIComponent(permission));
}

const kiroRegistrations = new WeakMap();

// Detached persistence may observe an acquired grant directly from dedup,
// without going through the subscriber guard below. The proof alone is not
// enough to bind that result to a Kiro client, tenant, scope and profile.
export function matchesKiroGrant(grant, providerSpecificData) {
  return kiroRegistrations.get(grant) === kiroGrantBinding(providerSpecificData);
}

async function dedupKiroGrant(refreshToken, binding, request, log, proxyOptions, signal) {
  const result = await dedupRefresh("kiro", refreshToken, async shared => {
    const grant = await request(shared);
    if (grant) kiroRegistrations.set(grant, binding);
    return grant;
  }, log, proxyOptions, signal);
  if (result && kiroRegistrations.get(result) !== binding) {
    throw Object.assign(new Error("Selected Kiro registration changed"), { code: "STALE_CONNECTION_WRITE" });
  }
  return result;
}

export async function refreshKiroToken(refreshToken, providerSpecificData, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!validToken(refreshToken)) return null;
  const { authMethod, clientId, clientSecret, region: configuredRegion, profileArn } = providerSpecificData || {};
  if (authMethod === "api_key") return null;
  const region = assertValidAwsRegion(typeof configuredRegion === "string"
    ? configuredRegion.trim() || "us-east-1" : configuredRegion ?? "us-east-1");
  proxyOptions = refreshPolicy({ providerSpecificData }, proxyOptions);
  const binding = kiroGrantBinding(providerSpecificData);
  if (authMethod === "external_idp") {
    const registration = {
      clientId: clientId || providerSpecificData.client_id, profileArn, region: configuredRegion,
      tokenEndpoint: providerSpecificData.tokenEndpoint || providerSpecificData.token_endpoint,
      scope: providerSpecificData.scope || providerSpecificData.scopes,
    };
    const { buildExternalIdpRefreshParams } = await import("../../../src/lib/oauth/kiroExternalIdp.js");
    signal?.throwIfAborted();
    let request;
    try { request = buildExternalIdpRefreshParams(refreshToken, registration); }
    catch (error) {
      log?.warn?.("TOKEN_REFRESH", "Invalid Kiro external_idp refresh config", { error: safeRefreshErrorType(error) });
      return null;
    }
    const { tokenEndpoint, scope, clientId: registeredClient } = request.providerSpecificData;
    const endpoint = new URL(tokenEndpoint);
    if (!validToken(registeredClient) || (profileArn != null && !validToken(profileArn))
        || endpoint.username || endpoint.password || endpoint.port || endpoint.search || endpoint.hash
        || !/^\/[\w.-]+\/oauth2\/(?:v2\.0\/)?token\/?$/.test(endpoint.pathname) || !OAUTH_SCOPE.test(scope)) return null;
    return dedupKiroGrant(refreshToken, binding, async refreshSignal => {
      const { data: tokens, failure } = await fetchGrant("kiro", tokenEndpoint, {
        signal: refreshSignal, method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: request.body,
      }, proxyOptions, log);
      if (!tokens) return failure;
      if (!bearerGrant(tokens, refreshToken) || !matchesKiroScope(scope, tokens.scope)) return null;
      // Never spread the caller's proxy, relay or unrelated account data.
      return {
        ...oauthCredentials(tokens, refreshToken),
        providerSpecificData: { authMethod, clientId: registeredClient, tokenEndpoint, scope, profileArn, region: configuredRegion },
      };
    }, log, proxyOptions, signal);
  }

  // A partial regional registration must not send its proof to the separate
  // Kiro social service just because one client field is missing.
  const regional = authMethod === "idc" || authMethod === "builder-id" || !!clientId || !!clientSecret;
  if (regional && (!validToken(clientId) || !validToken(clientSecret))) return null;
  return dedupKiroGrant(refreshToken, binding, async refreshSignal => {
    const endpoint = regional ? `https://oidc.${region}.amazonaws.com/token` : PROVIDERS.kiro.tokenUrl;
    const { data: tokens, failure } = await fetchGrant("kiro", endpoint, {
      signal: refreshSignal, method: "POST",
      headers: {
        "Content-Type": "application/json", Accept: "application/json",
        ...(!regional ? { "User-Agent": KIRO_CLI_USER_AGENT } : {}),
      },
      body: JSON.stringify(regional ? { clientId, clientSecret, refreshToken, grantType: "refresh_token" } : { refreshToken }),
    }, proxyOptions, log);
    if (!tokens) return failure;
    if (!validGrant(tokens.accessToken, tokens.refreshToken, refreshToken, clientSecret)
        || (regional && tokens.tokenType !== undefined && (typeof tokens.tokenType !== "string" || tokens.tokenType.toLowerCase() !== "bearer"))) return null;
    // Optional profile discovery can outlive a short grant. Its latency must
    // not extend the bearer lifetime, including for late cache subscribers.
    const issued = Date.now();
    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken || refreshToken,
      ...refreshedExpiry(tokens, issued),
      lastRefreshAt: new Date(issued).toISOString(),
      ...(await resolveKiroProfileArnPatch(providerSpecificData, tokens.accessToken, tokens.profileArn, proxyOptions, refreshSignal)),
    };
  }, log, proxyOptions, signal);
}

export async function refreshIflowToken(refreshToken, log, proxyOptions = null, signal = null) {
  return refreshAccessToken("iflow", refreshToken, {}, log, proxyOptions, signal);
}

export async function refreshGitHubToken(refreshToken, log, proxyOptions = null, signal = null) {
  return refreshAccessToken("github", refreshToken, {}, log, proxyOptions, signal);
}

export async function refreshCopilotToken(githubAccessToken, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!validToken(githubAccessToken)) return null;
  return dedupRefresh("copilot", githubAccessToken, async refreshSignal => {
    const { data } = await fetchGrant("copilot", PROVIDER_OAUTH.github?.copilotTokenUrl, {
      signal: refreshSignal,
      headers: {
        Authorization: `token ${githubAccessToken}`,
        "User-Agent": GITHUB_COPILOT.USER_AGENT,
        "Editor-Version": `vscode/${GITHUB_COPILOT.VSCODE_VERSION}`,
        "Editor-Plugin-Version": `copilot-chat/${GITHUB_COPILOT.COPILOT_CHAT_VERSION}`,
        Accept: "application/json",
        "x-github-api-version": GITHUB_COPILOT.TOKEN_API_VERSION,
      },
    }, proxyOptions, log);
    if (!validToken(data?.token) || data.token === githubAccessToken) return null;
    const expiry = parseOAuthTimeMs(data.expires_at);
    if (expiry !== null && expiry <= Date.now()) return null;
    return { token: data.token, expiresAt: expiry === null ? null : expiry / 1000 };
  }, log, proxyOptions, signal);
}

// CodeBuddy carries the proof in a dedicated header, not in the JSON body.
async function refreshCodebuddy(provider, refreshToken, log, proxyOptions, signal) {
  signal?.throwIfAborted();
  if (!validToken(refreshToken)) return null;
  return dedupRefresh(provider, refreshToken, async refreshSignal => {
    const oauth = PROVIDER_OAUTH[provider];
    const { data, failure } = await fetchGrant(provider, oauth.refreshUrl, {
      signal: refreshSignal, method: "POST",
      headers: {
        "Content-Type": "application/json", Accept: "application/json", "User-Agent": oauth.userAgent,
        "X-Requested-With": "XMLHttpRequest",
        "X-Domain": provider === "codebuddy-cn" ? "copilot.tencent.com" : "www.codebuddy.ai",
        "X-Refresh-Token": refreshToken,
        "X-Auth-Refresh-Source": "plugin",
        "X-Product": "SaaS",
      },
      body: "{}",
    }, proxyOptions, log);
    if (!data) return failure;
    const tokens = data.data;
    if (data.code !== 0 || tokens?.error != null || !validGrant(tokens?.accessToken, tokens?.refreshToken, refreshToken)) {
      log?.error?.("TOKEN_REFRESH", "CodeBuddy token refresh returned no token", { error: "missing_access_token" });
      return null;
    }
    return {
      accessToken: tokens.accessToken, refreshToken: tokens.refreshToken || refreshToken,
      ...accessLifetime(tokens.expiresIn, tokens.expiresAt),
    };
  }, log, proxyOptions, signal);
}

export async function refreshCodebuddyToken(refreshToken, log, proxyOptions = null, signal = null) {
  return refreshCodebuddy("codebuddy-cn", refreshToken, log, proxyOptions, signal);
}

export async function refreshCodebuddyIntlToken(refreshToken, log, proxyOptions = null, signal = null) {
  return refreshCodebuddy("codebuddy-intl", refreshToken, log, proxyOptions, signal);
}

export async function refreshTraeToken(refreshToken, credentials, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!validToken(refreshToken)) return null;
  const oauth = PROVIDER_OAUTH.trae || {};
  const url = oauth.exchangeTokenUrl || oauth.tokenUrl;
  if (!url) {
    log?.warn?.("TOKEN_REFRESH", "No Trae exchangeTokenUrl configured");
    return null;
  }
  proxyOptions = refreshPolicy(credentials, proxyOptions);
  return dedupRefresh("trae", refreshToken, async refreshSignal => {
    const { data, failure } = await fetchGrant("trae", url, {
      signal: refreshSignal, method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": TRAE_USER_AGENT },
      body: JSON.stringify({
        ClientID: oauth.clientId || "ono9krqynydwx5", RefreshToken: refreshToken, ClientSecret: oauth.clientSecret || "-", UserID: "",
      }),
    }, proxyOptions, log);
    if (!data) return failure;
    const result = data.Result ?? data.result ?? data;
    const accessToken = result.AccessToken ?? result.accessToken;
    const replacement = result.RefreshToken ?? result.refreshToken;
    if (data.Error != null || result.error != null || result.Error != null || !validGrant(accessToken, replacement, refreshToken, oauth.clientSecret)) {
      log?.error?.("TOKEN_REFRESH", "Trae refresh returned no AccessToken", { status: 200, error: "missing_access_token" });
      return null;
    }
    return {
      accessToken, refreshToken: replacement || refreshToken,
      ...accessLifetime(result.ExpiresIn ?? result.expiresIn, result.ExpiresAt ?? result.expiresAt),
    };
  }, log, proxyOptions, signal);
}

// These long-lived terminal credentials do not support an OAuth refresh grant.
export function refreshZedToken(signal = null) {
  signal?.throwIfAborted();
  return null;
}

export async function refreshWindsurfToken(credentials, log, signal = null) {
  signal?.throwIfAborted();
  log?.info?.("TOKEN_REFRESH", "windsurf: apiKey is long-lived (no refresh_token flow) — skipping");
  return null;
}
