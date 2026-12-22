import { requiresOfficialAgent } from "../antigravityAccess.js";
import { PROVIDERS, PROVIDER_OAUTH } from "../../config/providers.js";
import { OAUTH_ENDPOINTS, GITHUB_COPILOT, buildKimiHeaders } from "../../config/appConstants.js";
import { ManagedRelayConfigurationError } from "../../config/managedRelay.js";
import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { parseTimeMs } from "../oauthCredentialManager.js";
import { dedupRefresh } from "./dedup.js";
import { KIRO_CLI_USER_AGENT, TRAE_USER_AGENT } from "../../config/clientVersions.js";
import { assertValidAwsRegion } from "../../config/awsRegions.js";
import { readClaudeOAuthError, safeOAuthErrorCode, safeRefreshErrorType, safeRefreshExpiry } from "../../utils/oauthDiagnostics.js";

// A local policy rejection never reached the token endpoint. Preserve it so
// callers can correct the relay without retrying refresh or locking an account.
function rethrowRefreshPolicyOrAbort(signal, error) {
  signal.throwIfAborted();
  if (error instanceof ManagedRelayConfigurationError) throw error;
}

function safeRefreshErrorCode(text) {
  try {
    return safeOAuthErrorCode(JSON.parse(text));
  } catch { /* Non-JSON failure responses must not enter logs either. */ }
  return "upstream_error";
}

let _xaiServiceSingleton = null;
export async function refreshXaiToken(refreshToken, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!refreshToken) return null;
  return dedupRefresh("xai", refreshToken, async (refreshSignal) => {
    try {
      if (!_xaiServiceSingleton) {
        const mod = await import("../../../src/lib/oauth/services/xai.js");
        _xaiServiceSingleton = new mod.XaiService();
      }
      refreshSignal.throwIfAborted();
      const tokens = await _xaiServiceSingleton.refreshAccessToken(refreshToken, proxyOptions, refreshSignal);
      return {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token || refreshToken,
        expiresIn: tokens.expires_in,
        idToken: tokens.id_token,
      };
    } catch (e) {
      rethrowRefreshPolicyOrAbort(refreshSignal, e);
      log?.warn?.("TOKEN_REFRESH", "xai refresh failed", { error: safeRefreshErrorType(e) });
      if ((e?.status === 400 || e?.status === 401)
        && (e.oauthErrorCode === "invalid_grant" || e.oauthErrorCode === "invalid_request")) {
        return { error: "invalid_grant" };
      }
      return null;
    }
  }, log, proxyOptions, signal);
}

// Per-provider refresh variants for the generic path. Keys not listed fall back
// to the default form-encoded OAuth2 refresh with client_id + client_secret.
const REFRESH_PROFILES = {
  claude: {
    bodyFormat: "json",
    includeClientSecret: false,
    url: () => OAUTH_ENDPOINTS.anthropic.token,
    dedupKey: "claude",
  },
  iflow: {
    url: () => OAUTH_ENDPOINTS.iflow.token,
    dedupKey: "iflow",
    extraHeaders: (creds, cfg) => ({
      Authorization: `Basic ${btoa(`${cfg.clientId}:${cfg.clientSecret}`)}`,
    }),
  },
  github: {
    url: () => OAUTH_ENDPOINTS.github.token,
    dedupKey: "github",
    includeClientSecret: (cfg) => !!cfg?.clientSecret,
  },
  kimi: {
    dedupKey: "kimi",
    extraHeaders: (creds) => buildKimiHeaders(creds?.providerSpecificData?.deviceId),
  },
};

function resolveRefreshUrl(provider, config, profile) {
  if (profile?.url) {
    try { return profile.url(); } catch { /* fall through */ }
  }
  return config?.refreshUrl || PROVIDER_OAUTH[provider]?.tokenUrl || null;
}

function buildRefreshBody(profile, config, refreshToken) {
  const fmt = profile?.bodyFormat === "json" ? "json" : "form";
  const includeSecret = profile?.includeClientSecret === undefined
    ? true
    : typeof profile.includeClientSecret === "function"
      ? profile.includeClientSecret(config)
      : profile.includeClientSecret;
  const payload = {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: config.clientId,
  };
  if (includeSecret && config.clientSecret) payload.client_secret = config.clientSecret;
  if (fmt === "json") return { format: "json", body: JSON.stringify(payload) };
  return { format: "form", body: new URLSearchParams(payload) };
}

export async function refreshAccessToken(provider, refreshToken, credentials, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (requiresOfficialAgent(provider)) return null;
  const config = PROVIDERS[provider];
  const profile = REFRESH_PROFILES[provider] || {};
  const url = resolveRefreshUrl(provider, config, profile);

  if (!config || !url) {
    log?.warn?.("TOKEN_REFRESH", `No refresh URL configured for provider: ${provider}`);
    return null;
  }

  if (!refreshToken) {
    log?.warn?.("TOKEN_REFRESH", `No refresh token available for provider: ${provider}`);
    return null;
  }

  const dedupKey = profile.dedupKey || provider;

  return dedupRefresh(dedupKey, refreshToken, async (refreshSignal) => {
  try {
    const { format: bodyFormat, body } = buildRefreshBody(profile, config, refreshToken);
    const headers = {
      "Content-Type": bodyFormat === "json" ? "application/json" : "application/x-www-form-urlencoded",
      Accept: "application/json",
      ...(profile.extraHeaders ? (profile.extraHeaders(credentials, config) || {}) : {}),
    };
    refreshSignal.throwIfAborted();
    const response = await proxyAwareFetch(url, { method: "POST", redirect: "error", headers, body, signal: refreshSignal }, proxyOptions);

    if (!response.ok) {
      const diagnostic = provider === "claude"
        ? (await readClaudeOAuthError(response, refreshSignal) ?? { code: "upstream_error" })
        : { code: safeRefreshErrorCode(await response.text()) };
      log?.error?.("TOKEN_REFRESH", `Failed to refresh token for ${provider}`, {
        status: response.status,
        error: diagnostic.code,
        ...(diagnostic.claudeAccessFailure ? { reason: diagnostic.claudeAccessFailure } : {}),
      });
      return diagnostic.claudeAccessFailure ? { claudeAccessFailure: diagnostic.claudeAccessFailure } : null;
    }

    const tokens = await response.json();

    log?.info?.("TOKEN_REFRESH", `Successfully refreshed token for ${provider}`, {
      hasNewAccessToken: !!tokens.access_token,
      hasNewRefreshToken: !!tokens.refresh_token,
      expiresIn: safeRefreshExpiry(tokens.expires_in),
    });

    return {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || refreshToken,
      expiresIn: tokens.expires_in,
      ...(profile.parse ? (profile.parse(tokens) || {}) : {}),
    };
  } catch (error) {
    rethrowRefreshPolicyOrAbort(refreshSignal, error);
    log?.error?.("TOKEN_REFRESH", `Error refreshing token for ${provider}`, {
      error: safeRefreshErrorType(error),
    });
    return null;
  }
  }, log, proxyOptions, signal);
}

// CLIProxyAPI DeviceFlowClient.RefreshToken: form body (no client_secret) + X-Msh-* headers
// Delegate to refreshAccessToken("kimi", ...) — profile carries the X-Msh headers.
export async function refreshKimiToken(refreshToken, credentials, log, proxyOptions = null, signal = null) {
  return refreshAccessToken("kimi", refreshToken, credentials, log, proxyOptions, signal);
}

export async function refreshClineToken(refreshToken, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!refreshToken) return null;

  return dedupRefresh("cline", refreshToken, async (refreshSignal) => {
    try {
      const response = await proxyAwareFetch(PROVIDERS.cline?.refreshUrl, {
        signal: refreshSignal,
        redirect: "error",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          refreshToken,
          grantType: "refresh_token",
          clientType: "extension",
        }),
      }, proxyOptions);

      if (!response.ok) {
        const errorText = await response.text();
        log?.error?.("TOKEN_REFRESH", "Failed to refresh Cline token", {
          status: response.status,
          error: safeRefreshErrorCode(errorText),
        });
        return null;
      }

      const body = await response.json();
      const tokens = body?.data || body;
      if (!tokens?.accessToken) return null;

      const expiresIn = tokens.expiresAt
        ? Math.max(1, Math.floor((new Date(tokens.expiresAt).getTime() - Date.now()) / 1000))
        : (tokens.expiresIn || tokens.expires_in || 3600);

      return {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken || refreshToken,
        expiresIn,
      };
    } catch (error) {
      rethrowRefreshPolicyOrAbort(refreshSignal, error);
      log?.error?.("TOKEN_REFRESH", "Error refreshing Cline token", { error: safeRefreshErrorType(error) });
      return null;
    }
  }, log, proxyOptions, signal);
}

// Claude OAuth: JSON body, client_id only. Delegate to refreshAccessToken("claude", ...).
export async function refreshClaudeOAuthToken(refreshToken, log, proxyOptions = null, signal = null) {
  return refreshAccessToken("claude", refreshToken, {}, log, proxyOptions, signal);
}

export async function refreshGoogleToken(refreshToken, clientId, clientSecret, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!refreshToken) return null;
  // Executors can call this grant directly without naming the originating
  // provider. Only the registered CLI clients are gated. Vertex ADC uses its own ID.
  if (clientId && ["antigravity", "gemini-cli"].some(id =>
    requiresOfficialAgent(id) && PROVIDERS[id]?.clientId === clientId)) return null;
  return dedupRefresh(`google:${clientId}`, refreshToken, async (refreshSignal) => {
  try {
    const response = await proxyAwareFetch(OAUTH_ENDPOINTS.google.token, {
      signal: refreshSignal,
      redirect: "error",
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
      }),
    }, proxyOptions);

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      log?.error?.("TOKEN_REFRESH", "Failed to refresh Google token", { status: response.status });
      return null;
    }

    const tokens = await response.json();
    const validToken = token => typeof token === "string" && token.length > 0 && !/\s/.test(token);
    const expiresIn = Number(tokens?.expires_in);
    if (tokens?.error || !validToken(tokens?.access_token) || !["number", "string"].includes(typeof tokens?.expires_in) ||
        !Number.isFinite(expiresIn) || expiresIn <= 0 ||
        (tokens.refresh_token !== undefined && !validToken(tokens.refresh_token)) ||
        (tokens.token_type !== undefined && (typeof tokens.token_type !== "string" || tokens.token_type.toLowerCase() !== "bearer"))) {
      log?.error?.("TOKEN_REFRESH", "Google refresh returned an invalid token response");
      return null;
    }
    log?.info?.("TOKEN_REFRESH", "Successfully refreshed Google token", { hasNewAccessToken: !!tokens.access_token, expiresIn: safeRefreshExpiry(tokens.expires_in) });
    return { accessToken: tokens.access_token, refreshToken: validToken(tokens.refresh_token) ? tokens.refresh_token : refreshToken, expiresIn };
  } catch (error) {
    rethrowRefreshPolicyOrAbort(refreshSignal, error);
    log?.error?.("TOKEN_REFRESH", "Google token refresh failed", { error: safeRefreshErrorType(error) });
    return null;
  }
  }, log, proxyOptions, signal);
}

export function classifyOAuthRefreshError(errorText = "", status = 0) {
  let parsed = null;
  try {
    parsed = errorText ? JSON.parse(errorText) : null;
  } catch {
    parsed = null;
  }

  const code = parsed?.error?.code || parsed?.error || parsed?.error_code || "";
  const description = parsed?.error_description || parsed?.message || errorText || "";
  const combined = `${code} ${description}`.toLowerCase();
  const permanent = [
    "refresh_token_expired",
    "refresh_token_reused",
    "refresh_token_invalidated",
    "invalid_grant",
  ].some((marker) => combined.includes(marker));

  return { status, code, description, permanent };
}

export async function refreshCodexToken(refreshToken, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!refreshToken) return null;
  return dedupRefresh("codex", refreshToken, async (refreshSignal) => {
    try {
      const response = await proxyAwareFetch(OAUTH_ENDPOINTS.openai.token, {
        signal: refreshSignal,
        redirect: "error",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          client_id: PROVIDERS.codex.clientId,
          grant_type: "refresh_token",
          refresh_token: refreshToken,
        }),
      }, proxyOptions);

      if (!response.ok) {
        const errorText = await response.text();
        const failure = classifyOAuthRefreshError(errorText, response.status);
        if (failure.permanent) {
          log?.error?.("TOKEN_REFRESH", "Codex refresh token already used or invalid. Re-auth required.", {
            status: response.status,
            code: safeRefreshErrorCode(errorText),
          });
          return { error: "unrecoverable_refresh_error", code: failure.code };
        }

        log?.error?.("TOKEN_REFRESH", "Failed to refresh Codex token", {
          status: response.status,
          error: safeRefreshErrorCode(errorText),
          code: safeRefreshErrorCode(errorText),
          permanent: failure.permanent,
        });
        return null;
      }

      const tokens = await response.json();

      log?.info?.("TOKEN_REFRESH", "Successfully refreshed Codex token", {
        hasNewAccessToken: !!tokens.access_token,
        hasNewRefreshToken: !!tokens.refresh_token,
        hasIdToken: !!tokens.id_token,
        expiresIn: safeRefreshExpiry(tokens.expires_in),
      });

      return {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token || refreshToken,
        idToken: tokens.id_token,
        expiresIn: tokens.expires_in,
      };
    } catch (error) {
      rethrowRefreshPolicyOrAbort(refreshSignal, error);
      log?.error?.("TOKEN_REFRESH", "Network error refreshing Codex token", { error: safeRefreshErrorType(error) });
      return null;
    }
  }, log, proxyOptions, signal);
}

async function resolveKiroProfileArnPatch(providerSpecificData, accessToken, refreshedArn, proxyOptions = null, signal = null) {
  // This enrichment follows an already-acquired rotating grant. Cancellation
  // must stop profile I/O, not discard tokens that still need to be committed.
  if (signal?.aborted) return {};
  if (providerSpecificData?.profileArn) return {};
  let profileArn = refreshedArn?.trim?.() || null;
  if (!profileArn) {
    const { fetchKiroProfileArn } = await import("../../../src/lib/oauth/providers.js");
    if (signal?.aborted) return {};
    try { profileArn = await fetchKiroProfileArn(accessToken, proxyOptions, signal); }
    catch (error) {
      if (signal?.aborted) return {};
      throw error;
    }
  }
  return profileArn ? { providerSpecificData: { profileArn } } : {};
}

export async function refreshKiroToken(refreshToken, providerSpecificData, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!refreshToken) return null;
  const configuredRegion = providerSpecificData?.region;
  const region = assertValidAwsRegion(typeof configuredRegion === "string"
    ? configuredRegion.trim() || "us-east-1" : configuredRegion ?? "us-east-1");
  const validToken = token => typeof token === "string" && token.length > 0 && !/\s/.test(token);
  return dedupRefresh("kiro", refreshToken, async (refreshSignal) => {
  const authMethod = providerSpecificData?.authMethod;
  const clientId = providerSpecificData?.clientId;
  const clientSecret = providerSpecificData?.clientSecret;

  if (authMethod === "external_idp") {
    let refreshRequest;
    try {
      // Lazy import: this crosses the open-sse → src boundary, and a static
      // edge here gets externalized under vitest (native ESM can't resolve
      // the src-side "@/"/open-sse aliases).
      const { buildExternalIdpRefreshParams } = await import("../../../src/lib/oauth/kiroExternalIdp.js");
      refreshRequest = buildExternalIdpRefreshParams(refreshToken, providerSpecificData);
    } catch (error) {
      log?.warn?.("TOKEN_REFRESH", `Invalid Kiro external_idp refresh config: ${error.message}`);
      return null;
    }

    refreshSignal.throwIfAborted();
    const response = await proxyAwareFetch(refreshRequest.tokenEndpoint, {
      signal: refreshSignal,
      redirect: "error",
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: refreshRequest.body,
    }, proxyOptions);

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      log?.error?.("TOKEN_REFRESH", "Failed to refresh Kiro external_idp token", {
        status: response.status,
      });
      return null;
    }

    const tokens = await response.json();
    if (!validToken(tokens?.access_token)) return null;
    if (tokens.refresh_token != null && !validToken(tokens.refresh_token)) return null;

    log?.info?.("TOKEN_REFRESH", "Successfully refreshed Kiro external_idp token", {
      hasNewAccessToken: !!tokens.access_token,
      hasNewRefreshToken: !!tokens.refresh_token,
      expiresIn: safeRefreshExpiry(tokens.expires_in),
    });

    return {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || refreshToken,
      expiresIn: tokens.expires_in,
      providerSpecificData: refreshRequest.providerSpecificData,
    };
  }

  if (clientId && clientSecret) {
    // Builder-ID and IDC clients are both registered on a regional OIDC host.
    // Refresh on that same host instead of moving Builder-ID grants to us-east-1.
    const endpoint = `https://oidc.${region}.amazonaws.com/token`;

    const response = await proxyAwareFetch(endpoint, {
      signal: refreshSignal,
      redirect: "error",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        clientId: clientId,
        clientSecret: clientSecret,
        refreshToken: refreshToken,
        grantType: "refresh_token",
      }),
    }, proxyOptions);

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      log?.error?.("TOKEN_REFRESH", "Failed to refresh Kiro AWS token", {
        status: response.status,
      });
      return null;
    }

    const tokens = await response.json();
    if (!validToken(tokens?.accessToken)) return null;
    if (tokens.refreshToken != null && !validToken(tokens.refreshToken)) return null;

    log?.info?.("TOKEN_REFRESH", "Successfully refreshed Kiro AWS token", {
      hasNewAccessToken: !!tokens.accessToken,
      expiresIn: safeRefreshExpiry(tokens.expiresIn),
    });

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken || refreshToken,
      expiresIn: tokens.expiresIn,
      ...(await resolveKiroProfileArnPatch(providerSpecificData, tokens.accessToken, tokens.profileArn, proxyOptions, refreshSignal)),
    };
  }

  const response = await proxyAwareFetch(PROVIDERS.kiro.tokenUrl, {
    signal: refreshSignal,
    redirect: "error",
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": KIRO_CLI_USER_AGENT,
    },
    body: JSON.stringify({
      refreshToken: refreshToken,
    }),
  }, proxyOptions);

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    log?.error?.("TOKEN_REFRESH", "Failed to refresh Kiro social token", {
      status: response.status,
    });
    return null;
  }

  const tokens = await response.json();
  if (!validToken(tokens?.accessToken)) return null;
  if (tokens.refreshToken != null && !validToken(tokens.refreshToken)) return null;

  log?.info?.("TOKEN_REFRESH", "Successfully refreshed Kiro social token", {
    hasNewAccessToken: !!tokens.accessToken,
    expiresIn: safeRefreshExpiry(tokens.expiresIn),
  });

  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken || refreshToken,
    expiresIn: tokens.expiresIn,
    ...(await resolveKiroProfileArnPatch(providerSpecificData, tokens.accessToken, tokens.profileArn, proxyOptions, refreshSignal)),
  };
  }, log, proxyOptions, signal);
}

// iFlow: Basic Auth + client_id+client_secret in body. Delegate to refreshAccessToken("iflow", ...).
export async function refreshIflowToken(refreshToken, log, proxyOptions = null, signal = null) {
  return refreshAccessToken("iflow", refreshToken, {}, log, proxyOptions, signal);
}

// GitHub: optional client_secret. Delegate to refreshAccessToken("github", ...).
export async function refreshGitHubToken(refreshToken, log, proxyOptions = null, signal = null) {
  return refreshAccessToken("github", refreshToken, {}, log, proxyOptions, signal);
}

export async function refreshCopilotToken(githubAccessToken, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!githubAccessToken) return null;
  return dedupRefresh("copilot", githubAccessToken, async (refreshSignal) => {
  try {
    const response = await proxyAwareFetch(PROVIDER_OAUTH["github"]?.copilotTokenUrl, {
      signal: refreshSignal,
      redirect: "error",
      headers: {
        "Authorization": `token ${githubAccessToken}`,
        "User-Agent": GITHUB_COPILOT.USER_AGENT,
        "Editor-Version": `vscode/${GITHUB_COPILOT.VSCODE_VERSION}`,
        "Editor-Plugin-Version": `copilot-chat/${GITHUB_COPILOT.COPILOT_CHAT_VERSION}`,
        "Accept": "application/json",
        "x-github-api-version": GITHUB_COPILOT.TOKEN_API_VERSION
      }
    }, proxyOptions);

    if (!response.ok) {
      const errorText = await response.text();
      log?.error?.("TOKEN_REFRESH", "Failed to refresh Copilot token", {
        status: response.status,
        error: safeRefreshErrorCode(errorText)
      });
      return null;
    }

    const data = await response.json();

    log?.info?.("TOKEN_REFRESH", "Successfully refreshed Copilot token", {
      hasToken: !!data.token,
      expiresAt: safeRefreshExpiry(data.expires_at)
    });

    return {
      token: data.token,
      expiresAt: data.expires_at
    };
  } catch (error) {
    rethrowRefreshPolicyOrAbort(refreshSignal, error);
    log?.error?.("TOKEN_REFRESH", "Error refreshing Copilot token", {
      error: safeRefreshErrorType(error)
    });
    return null;
  }
  }, log, proxyOptions, signal);
}

// CodeBuddy (Tencent) refresh — POST /v2/plugin/auth/token/refresh with the
// refresh token carried in the X-Refresh-Token header (not a form body),
// matching the official CodeBuddy CLI. Response: { code: 0, data: <token> }.
export async function refreshCodebuddyToken(refreshToken, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!refreshToken) return null;
  return dedupRefresh("codebuddy-cn", refreshToken, async (refreshSignal) => {
    const oauth = PROVIDER_OAUTH["codebuddy-cn"] || {};
    const response = await proxyAwareFetch(oauth.refreshUrl, {
      signal: refreshSignal,
      redirect: "error",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": oauth.userAgent,
        "X-Requested-With": "XMLHttpRequest",
        "X-Domain": "copilot.tencent.com",
        "X-Refresh-Token": refreshToken,
        "X-Auth-Refresh-Source": "plugin",
        "X-Product": "SaaS",
      },
      body: "{}",
    }, proxyOptions);

    if (!response.ok) {
      const errorText = await response.text();
      log?.error?.("TOKEN_REFRESH", "Failed to refresh CodeBuddy token", {
        status: response.status,
        error: safeRefreshErrorCode(errorText),
      });
      return null;
    }

    const data = await response.json();
    if (data.code !== 0 || !data.data?.accessToken) {
      log?.error?.("TOKEN_REFRESH", "CodeBuddy token refresh returned no token", {
        code: Number.isFinite(data.code) ? data.code : null,
        error: "missing_access_token",
      });
      return null;
    }

    log?.info?.("TOKEN_REFRESH", "Successfully refreshed CodeBuddy token", {
      hasNewAccessToken: !!data.data.accessToken,
      hasNewRefreshToken: !!data.data.refreshToken,
      expiresIn: safeRefreshExpiry(data.data.expiresIn),
    });

    return {
      accessToken: data.data.accessToken,
      refreshToken: data.data.refreshToken || refreshToken,
      expiresIn: data.data.expiresIn,
    };
  }, log, proxyOptions, signal);
}

export async function refreshCodebuddyIntlToken(refreshToken, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!refreshToken) return null;
  return dedupRefresh("codebuddy-intl", refreshToken, async (refreshSignal) => {
    const oauth = PROVIDER_OAUTH["codebuddy-intl"] || {};
    const response = await proxyAwareFetch(oauth.refreshUrl, {
      signal: refreshSignal,
      redirect: "error",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": oauth.userAgent,
        "X-Requested-With": "XMLHttpRequest",
        "X-Domain": "www.codebuddy.ai",
        "X-Refresh-Token": refreshToken,
        "X-Auth-Refresh-Source": "plugin",
        "X-Product": "SaaS",
      },
      body: "{}",
    }, proxyOptions);

    if (!response.ok) {
      const errorText = await response.text();
      log?.error?.("TOKEN_REFRESH", "Failed to refresh CodeBuddy intl token", {
        status: response.status,
        error: safeRefreshErrorCode(errorText),
      });
      return null;
    }

    const data = await response.json();
    if (data.code !== 0 || !data.data?.accessToken) {
      log?.error?.("TOKEN_REFRESH", "CodeBuddy intl token refresh returned no token", {
        code: Number.isFinite(data.code) ? data.code : null,
        error: "missing_access_token",
      });
      return null;
    }

    log?.info?.("TOKEN_REFRESH", "Successfully refreshed CodeBuddy intl token", {
      hasNewAccessToken: !!data.data.accessToken,
      hasNewRefreshToken: !!data.data.refreshToken,
      expiresIn: safeRefreshExpiry(data.data.expiresIn),
    });

    return {
      accessToken: data.data.accessToken,
      refreshToken: data.data.refreshToken || refreshToken,
      expiresIn: data.data.expiresIn,
    };
  }, log, proxyOptions, signal);
}

// Trae refresh — POST ExchangeToken with JSON body {ClientID, RefreshToken, ClientSecret, UserID}.
// Response: {Result: {AccessToken, RefreshToken, TokenType, ExpiresAt}}.
export async function refreshTraeToken(refreshToken, credentials, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!refreshToken) return null;
  const oauth = PROVIDER_OAUTH.trae || {};
  const url = oauth.exchangeTokenUrl || oauth.tokenUrl;
  if (!url) {
    log?.warn?.("TOKEN_REFRESH", "No Trae exchangeTokenUrl configured");
    return null;
  }

  return dedupRefresh("trae", refreshToken, async (refreshSignal) => {
    try {
      const response = await proxyAwareFetch(url, {
        signal: refreshSignal,
        redirect: "error",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": TRAE_USER_AGENT,
        },
        body: JSON.stringify({
          ClientID: oauth.clientId || "ono9krqynydwx5",
          RefreshToken: refreshToken,
          ClientSecret: oauth.clientSecret || "-",
          UserID: "",
        }),
      }, proxyOptions);

      if (!response.ok) {
        const errorText = await response.text();
        log?.error?.("TOKEN_REFRESH", "Failed to refresh Trae token", {
          status: response.status,
          error: safeRefreshErrorCode(errorText),
        });
        return null;
      }

      const payload = await response.json();
      const result = payload?.Result || payload?.result || payload;
      const accessToken = result?.AccessToken || result?.accessToken;
      if (!accessToken) {
        log?.error?.("TOKEN_REFRESH", "Trae refresh returned no AccessToken", { status: response.status, error: "missing_access_token" });
        return null;
      }

      const newRefresh = result?.RefreshToken || result?.refreshToken || refreshToken;
      const expiresAt = result?.ExpiresAt || result?.expiresAt;
      let expiresIn;
      const parsedExpiryMs = parseTimeMs(expiresAt);
      if (parsedExpiryMs) {
        const ms = parsedExpiryMs - Date.now();
        expiresIn = ms > 0 ? Math.floor(ms / 1000) : undefined;
      }

      log?.info?.("TOKEN_REFRESH", "Successfully refreshed Trae token", {
        hasNewAccessToken: !!accessToken,
        hasNewRefreshToken: newRefresh !== refreshToken,
        expiresIn,
      });

      return {
        accessToken,
        refreshToken: newRefresh,
        expiresIn,
      };
    } catch (error) {
      rethrowRefreshPolicyOrAbort(refreshSignal, error);
      log?.error?.("TOKEN_REFRESH", "Error refreshing Trae token", { error: safeRefreshErrorType(error) });
      return null;
    }
  }, log, proxyOptions, signal);
}

// Zed access_token is long-lived; auth flow returns no refresh_token.
// No refresh possible — re-login required when token expires/revoked.
// Mirrors cursor/kilocode null-refresh pattern.
export function refreshZedToken(signal = null) {
  signal?.throwIfAborted();
  return null;
}

// Windsurf apiKey is the long-lived terminal credential (no OAuth2 refresh_token
// grant yields a fresh apiKey). Refresh handled out-of-band by the caller.
// TODO(firebase): if short-lived Firebase JWT credentials must be refreshed,
// re-run RegisterUser with the refreshed Firebase JWT (separate code path).
export async function refreshWindsurfToken(credentials, log, signal = null) {
  signal?.throwIfAborted();
  log?.info?.(
    "TOKEN_REFRESH",
    "windsurf: apiKey is long-lived (no refresh_token flow) — skipping"
  );
  return null;
}
