import { GITLAB_CONFIG } from "../constants/oauth.js";
import { FETCH_CONNECT_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { readModelCatalogResponse } from "open-sse/utils/modelCatalog.js";
import { getEnvProxyUrl } from "open-sse/utils/proxyFetch.js";
import { fetchPublic, fetchTrustedLocal } from "@/shared/utils/ssrfGuard.js";

export function gitlabBaseUrl(value, allowLocal) {
  if (typeof value !== "string" || !/^https?:\/\/[^/]/.test(value) || /[?#\\\s]/.test(value)) throw new Error("Invalid GitLab URL");
  const url = new URL(value);
  if (url.username || url.password || (url.protocol !== "https:" && !allowLocal)) throw new Error("Invalid GitLab URL");
  return url.href.replace(/\/+$/, "");
}

// GitLab Duo - Authorization Code Flow with PKCE
// Supports two login modes via loginMode metadata: "oauth" (default) or "pat"
const gitlab = {
  config: GITLAB_CONFIG,
  flowType: "authorization_code_pkce",
  buildAuthUrl: (config, redirectUri, state, codeChallenge, meta = {}) => {
    const baseUrl = meta.baseUrl || config.defaultBaseUrl;
    const clientId = meta.clientId || "";
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      state,
      scope: config.scope,
      code_challenge: codeChallenge,
      code_challenge_method: config.codeChallengeMethod,
    });
    return `${baseUrl}${config.authorizeUrlPath}?${params.toString()}`;
  },
  exchangeToken: async (config, code, redirectUri, codeVerifier, state, meta = {}, { local = false, signal: caller } = {}) => {
    const baseUrl = gitlabBaseUrl(meta.baseUrl || config.defaultBaseUrl, local);
    const dispatch = local ? fetchTrustedLocal : fetchPublic;
    const timeout = AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS);
    const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
    const send = async (path, options) => {
      signal.throwIfAborted();
      const url = new URL(baseUrl + path);
      if (getEnvProxyUrl(url)) throw new Error("GitLab login requires a direct, DNS-pinned connection");
      const response = await dispatch(url, { ...options, signal }, { maxRedirects: 0 });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new Error(`GitLab login failed (HTTP ${response.status})`);
      }
      return readModelCatalogResponse(response, signal, { remaining: 256 * 1024 });
    };
    const clientId = meta.clientId || "";
    const clientSecret = meta.clientSecret || "";
    const body = new URLSearchParams({
      client_id: clientId,
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    });
    if (clientSecret) body.set("client_secret", clientSecret);
    const tokens = await send(config.tokenUrlPath, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: body.toString(),
      redirect: "error",
    });
    if (tokens?.error || typeof tokens?.access_token !== "string" || !/^[!-~]+$/.test(tokens.access_token)) {
      throw new Error("Invalid GitLab token response");
    }
    const user = await send(config.userInfoUrlPath, {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      redirect: "error",
    });
    return { ...tokens, _user: user, _baseUrl: baseUrl, _clientId: clientId };
  },
  mapTokens: (tokens) => ({
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresIn: tokens.expires_in,
    scope: tokens.scope,
    providerSpecificData: {
      username: tokens._user?.username || "",
      email: tokens._user?.email || tokens._user?.public_email || "",
      name: tokens._user?.name || "",
      baseUrl: tokens._baseUrl,
      clientId: tokens._clientId,
      authKind: "oauth",
    },
  }),
};

export default gitlab;
