import crypto from "crypto";
import { XAI_CONFIG, XAI_PKCE_VERIFIER_BYTES } from "../constants/xai.js";
import { decodeXaiIdTokenEmail } from "../providerHelpers.js";
import { createOAuthEndpointError } from "../endpointErrors.js";
import { buildXaiAuthorizeUrl, readXaiTokenResponse, requestXaiDiscovery, validateXaiOAuthEndpoint } from "../xaiEndpoints.js";
import { FETCH_CONNECT_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";

// Inlined from services/xai.js to keep web route bundle free of `open` (CLI-only) package
let cachedXaiDiscovery = null;

async function discoverXaiEndpoints() {
  if (cachedXaiDiscovery) return cachedXaiDiscovery;
  try {
    const discovered = await requestXaiDiscovery(fetch, XAI_CONFIG, AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS));
    if (discovered) {
      cachedXaiDiscovery = discovered;
      return cachedXaiDiscovery;
    }
  } catch { /* fall through to static fallback */ }
  cachedXaiDiscovery = { authorizeUrl: XAI_CONFIG.authorizeUrl, tokenUrl: XAI_CONFIG.tokenUrl };
  return cachedXaiDiscovery;
}

const xai = {
  config: XAI_CONFIG,
  flowType: "authorization_code_pkce",
  fixedPort: XAI_CONFIG.loopbackPort,
  callbackPath: XAI_CONFIG.callbackPath,
  pkceVerifierBytes: XAI_PKCE_VERIFIER_BYTES,
  prepareConfig: async (config) => {
    const endpoints = await discoverXaiEndpoints();
    return {
      ...config,
      authorizeUrl: endpoints.authorizeUrl,
      tokenUrl: endpoints.tokenUrl,
    };
  },
  buildAuthUrl: (config, redirectUri, state, codeChallenge) => {
    // Mirror CLIProxyAPI BuildAuthorizeURL: includes nonce, plan, referrer
    const nonce = crypto.randomBytes(16).toString("hex");
    const params = {
      response_type: "code",
      client_id: config.clientId,
      redirect_uri: redirectUri,
      scope: config.scope,
      code_challenge: codeChallenge,
      code_challenge_method: config.codeChallengeMethod,
      state,
      nonce,
      plan: "generic",
      referrer: "cli-proxy-api",
    };
    return buildXaiAuthorizeUrl(config.authorizeUrl, params);
  },
  exchangeToken: async (config, code, redirectUri, codeVerifier) => {
    const signal = AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS);
    const response = await fetch(validateXaiOAuthEndpoint(config.tokenUrl, "token_endpoint"), {
      signal,
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: config.clientId,
        code,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      }),
      redirect: "error",
    });
    if (!response.ok) {
      throw await createOAuthEndpointError(response, "xAI token exchange", signal);
    }
    return readXaiTokenResponse(response, signal);
  },
  mapTokens: (tokens) => {
    const mapped = {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresIn: tokens.expires_in,
      scope: tokens.scope,
    };
    const email = decodeXaiIdTokenEmail(tokens.id_token);
    if (email) mapped.email = email;
    if (tokens.id_token) {
      mapped.providerSpecificData = { idToken: tokens.id_token };
    }
    return mapped;
  },
};

export default xai;
