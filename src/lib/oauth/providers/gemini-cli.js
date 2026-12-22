import { googleAuthorizationUrl, consumeGoogleSignIn } from "../utils/googlePkce.js";
import { setTimeout as delay } from "node:timers/promises";
import { CLOUD_CODE_API } from "open-sse/config/appConstants.js";
import { FETCH_CONNECT_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { googleLoadedProject, googleOnboardingTier } from "open-sse/services/googleEligibility.js";
import { GEMINI_CONFIG, getGeminiOAuthClientMetadata } from "../constants/oauth.js";
import { GEMINI_AUTH_USER_AGENT, GEMINI_CLI_API_CLIENT } from "open-sse/config/clientVersions.js";

async function readOAuthJson(response, operation) {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`${operation} failed (HTTP ${response.status})`);
  }
  const data = await response.json().catch(() => null);
  if (!data || typeof data !== "object" || Array.isArray(data) || data.error || data.response?.error) {
    throw new Error(`${operation} returned an invalid response`);
  }
  return data;
}

const geminiCli = {
  config: GEMINI_CONFIG,
  flowType: "authorization_code_pkce",
  buildAuthUrl: googleAuthorizationUrl,
  exchangeToken: async (config, code, redirectUri, codeVerifier, state) => {
    consumeGoogleSignIn(config, code, redirectUri, codeVerifier, state);
    const response = await fetch(config.tokenUrl, {
      method: "POST",
      signal: AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
      }),
      redirect: "error",
    });

    const tokens = await readOAuthJson(response, "Token exchange");
    if (typeof tokens.access_token !== "string" || !tokens.access_token || /\s/.test(tokens.access_token)
        || (tokens.token_type !== undefined && String(tokens.token_type).toLowerCase() !== "bearer")
        || (tokens.refresh_token != null && (typeof tokens.refresh_token !== "string" || !tokens.refresh_token || /\s/.test(tokens.refresh_token)))
        || (tokens.expires_in !== undefined && (!Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0))) {
      throw new Error("Token exchange returned an invalid token response");
    }
    return tokens;
  },
  postExchange: async (tokens) => {
    const signal = AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS);
    const authorization = `Bearer ${tokens.access_token}`;
    const userInfo = await readOAuthJson(await fetch(`${GEMINI_CONFIG.userInfoUrl}?alt=json`, {
      headers: { Authorization: authorization }, redirect: "error", signal,
    }), "User information request");

    const endpoints = CLOUD_CODE_API["gemini-cli"];
    const metadata = getGeminiOAuthClientMetadata();
    const send = async (url, body, operation) => {
      signal.throwIfAborted();
      const response = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: authorization,
          "Content-Type": "application/json",
          "User-Agent": GEMINI_AUTH_USER_AGENT,
          "X-Goog-Api-Client": GEMINI_CLI_API_CLIENT,
        },
        body: JSON.stringify(body), redirect: "error", signal,
      });
      return readOAuthJson(response, operation);
    };
    const data = await send(endpoints.loadCodeAssist, { metadata, mode: 1 }, "Load Code Assist");
    const projectId = googleLoadedProject("gemini-cli", data);
    if (projectId) return { userInfo, projectId };

    // Only explicit login can consume an unambiguous provider-issued offer.
    // Never create an identity, accept terms or choose a replacement tier.
    const tierId = googleOnboardingTier("gemini-cli", data);
    if (!tierId) throw new Error("Load Code Assist did not return an eligible project or default onboarding tier");
    for (let attempt = 0; attempt < 5; attempt++) {
      const operation = await send(endpoints.onboardUser, { tierId, metadata }, "Gemini CLI onboarding");
      if (operation.done === true) {
        const bound = googleLoadedProject("gemini-cli", operation.response);
        if (!bound) throw new Error("Gemini CLI onboarding completed without a valid project");
        return { userInfo, projectId: bound };
      }
      if (operation.done !== false && !(operation.done === undefined && typeof operation.name === "string" && operation.name.trim())) {
        throw new Error("Gemini CLI onboarding returned an invalid operation");
      }
      if (attempt < 4) await delay(2000, undefined, { signal });
    }
    throw new Error("Gemini CLI onboarding did not complete");
  },
  mapTokens: (tokens, extra) => ({
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresIn: tokens.expires_in,
    scope: tokens.scope,
    email: extra?.userInfo?.email,
    projectId: extra?.projectId,
  }),
};

export default geminiCli;
