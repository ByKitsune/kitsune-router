import { CLAUDE_CONFIG } from "../constants/oauth.js";
import { claudeAccessDetails } from "open-sse/services/claudeAccountPolicy.js";
import { readClaudeOAuthError } from "open-sse/utils/oauthDiagnostics.js";
import { refreshTokenDeadline } from "open-sse/services/tokenRefresh/grant.js";
import { readModelCatalogResponse } from "open-sse/utils/modelCatalog.js";
import { FETCH_CONNECT_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { OAuthInputError } from "../utils/server.js";

// Only provider-issued plan labels. These are descriptive metadata, never an
// entitlement or a routing decision. Do not copy organization/profile objects.
function planLabel(value) {
  return typeof value === "string" && /^[a-z][a-z0-9_-]{0,63}$/i.test(value) && !/^sk-/i.test(value) ? value : undefined;
}

const claude = {
  config: CLAUDE_CONFIG,
  flowType: "authorization_code_pkce",
  buildAuthUrl: (config, redirectUri, state, codeChallenge) => {
    const params = new URLSearchParams({
      code: "true",
      client_id: config.clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      scope: config.scopes.join(" "),
      code_challenge: codeChallenge,
      code_challenge_method: config.codeChallengeMethod,
      state: state,
    });
    return `${config.authorizeUrl}?${params.toString()}`;
  },
  exchangeToken: async (config, code, redirectUri, codeVerifier, state, meta, context) => {
    // Parse code - may contain state after #
    let authCode = code;
    let codeState = "";
    if (authCode.includes("#")) {
      const parts = authCode.split("#");
      authCode = parts[0];
      codeState = parts[1] || "";
    }

    const deadline = AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS);
    const signal = context?.signal ? AbortSignal.any([context.signal, deadline]) : deadline;
    signal.throwIfAborted();
    const response = await fetch(config.tokenUrl, {
      signal,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        code: authCode,
        state: codeState || state,
        grant_type: "authorization_code",
        client_id: config.clientId,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      }),
      redirect: "error",
    });

    if (!response.ok) {
      const failure = await readClaudeOAuthError(response, signal);
      const reason = claudeAccessDetails(failure?.claudeAccessFailure);
      throw new OAuthInputError(reason?.message || "Claude sign-in failed.", reason?.status || 502);
    }

    const tokens = await readModelCatalogResponse(response, signal, { remaining: 128 * 1024 });
    if (tokens?.error || typeof tokens?.access_token !== "string" || !tokens.access_token) throw new Error("Claude sign-in did not return an access token.");
    return tokens;
  },
  mapTokens: (tokens) => {
    const organizationType = planLabel(tokens.organization?.organization_type);
    const rateLimitTier = planLabel(tokens.organization?.rate_limit_tier);
    const issued = Date.now();
    const refreshTokenExpiresAt = tokens.refresh_token ? refreshTokenDeadline(tokens, issued) : null;
    const mapped = {
      lastRefreshAt: new Date(issued).toISOString(),
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresIn: tokens.expires_in,
      scope: tokens.scope,
    };
    if (organizationType || rateLimitTier || refreshTokenExpiresAt) {
      mapped.providerSpecificData = {
        ...(refreshTokenExpiresAt ? { refreshTokenExpiresAt } : {}),
        ...(organizationType ? { organizationType } : {}),
        ...(rateLimitTier ? { rateLimitTier } : {}),
      };
    }
    return mapped;
  },
};

export default claude;
