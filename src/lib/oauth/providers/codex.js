import { CODEX_CONFIG } from "../constants/oauth.js";
import { decodeJwtPayload, extractCodexAccountInfo } from "../providerHelpers.js";
import { FETCH_CONNECT_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { readModelCatalogResponse } from "open-sse/utils/modelCatalog.js";

const proof = value => typeof value === "string" && /^[!-~]+$/.test(value);

const codex = {
  config: CODEX_CONFIG,
  flowType: "authorization_code_pkce",
  fixedPort: CODEX_CONFIG.fixedPort,
  callbackPath: CODEX_CONFIG.callbackPath,
  buildAuthUrl: (config, redirectUri, state, codeChallenge) => {
    const params = {
      response_type: "code",
      client_id: config.clientId,
      redirect_uri: redirectUri,
      scope: config.scope,
      code_challenge: codeChallenge,
      code_challenge_method: config.codeChallengeMethod,
      ...config.extraParams,
      state: state,
    };
    const queryString = Object.entries(params)
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
      .join("&");
    return `${config.authorizeUrl}?${queryString}`;
  },
  exchangeToken: async (config, code, redirectUri, codeVerifier, state, meta, context) => {
    const timeout = AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS);
    const signal = context?.signal ? AbortSignal.any([context.signal, timeout]) : timeout;
    signal.throwIfAborted();
    const response = await fetch(config.tokenUrl, {
      signal,
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: config.clientId,
        code: code,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      }),
      redirect: "error",
    });

    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error(`Token exchange failed (HTTP ${response.status})`);
    }
    const tokens = await readModelCatalogResponse(response, signal, { remaining: 128 * 1024 }).catch(() => {
      signal.throwIfAborted();
      throw new Error("Token exchange returned invalid JSON");
    });
    if (!proof(tokens?.access_token) || tokens.error != null || (tokens.refresh_token != null && (!proof(tokens.refresh_token) || tokens.refresh_token === tokens.access_token))
        || (tokens.id_token != null && !proof(tokens.id_token))
        || (tokens.token_type != null && !(typeof tokens.token_type === "string" && tokens.token_type.toLowerCase() === "bearer"))
        || (tokens.expires_in != null && (!Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0
          || Date.now() + tokens.expires_in * 1000 > 8.64e15))) {
      throw new Error("Token exchange returned an invalid grant");
    }
    return tokens;
  },
  mapTokens: (tokens) => {
    const info = extractCodexAccountInfo(tokens.id_token);
    const access = extractCodexAccountInfo(tokens.access_token);
    const claims = decodeJwtPayload(tokens.access_token);
    const profileEmail = claims?.["https://api.openai.com/profile"]?.email;
    const email = info.email ?? access.email ?? profileEmail;
    if ((info.chatgptAccountId && access.chatgptAccountId && info.chatgptAccountId !== access.chatgptAccountId)
        || [info.email, access.email, profileEmail].some(value => value != null && (value !== email || typeof value !== "string" || !value.trim()))) {
      throw new Error("Codex returned inconsistent accounts");
    }
    const chatgptAccountId = info.chatgptAccountId || access.chatgptAccountId;
    const chatgptPlanType = info.chatgptPlanType || access.chatgptPlanType;
    if ((chatgptAccountId != null && !proof(chatgptAccountId)) || (chatgptPlanType != null && !proof(chatgptPlanType))) {
      throw new Error("Codex returned invalid account metadata");
    }
    const issued = Date.now();
    // An access JWT may shorten, never extend, the endpoint lifetime. Its
    // deadline is independent of the ID token or a subscription end date.
    const end = claims?.exp;
    if (end !== undefined && (!Number.isFinite(end) || end * 1000 <= issued || end * 1000 > 8.64e15)) {
      throw new Error("Codex returned an invalid access deadline");
    }
    const mapped = {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      idToken: tokens.id_token,
      expiresIn: end == null ? tokens.expires_in : Math.min(tokens.expires_in ?? Infinity, (end * 1000 - issued) / 1000),
      lastRefreshAt: new Date(issued).toISOString(),
    };
    const label = email || claims?.preferred_username || claims?.sub;
    if (label) mapped.email = label;
    if (chatgptAccountId || chatgptPlanType) {
      mapped.providerSpecificData = { chatgptAccountId, chatgptPlanType };
    }
    return mapped;
  },
};

export default codex;
