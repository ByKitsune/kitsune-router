import { googleAuthorizationUrl, consumeGoogleSignIn, googleLoginSignal, readGoogleLoginResponse } from "../utils/googlePkce.js";
import { setTimeout as delay } from "node:timers/promises";
import { CLOUD_CODE_API } from "open-sse/config/appConstants.js";
import { googleLoadedProject, googleOnboardingTier } from "open-sse/services/googleEligibility.js";
import { GEMINI_CONFIG, getGeminiOAuthClientMetadata } from "../constants/oauth.js";
import { GEMINI_AUTH_USER_AGENT, GEMINI_CLI_API_CLIENT } from "open-sse/config/clientVersions.js";

const geminiCli = {
  config: GEMINI_CONFIG,
  flowType: "authorization_code_pkce",
  buildAuthUrl: googleAuthorizationUrl,
  exchangeToken: async (config, code, redirectUri, codeVerifier, state, meta, context) => {
    const signal = googleLoginSignal(context?.signal);
    consumeGoogleSignIn(config, code, redirectUri, codeVerifier, state);
    const response = await fetch(config.tokenUrl, {
      method: "POST",
      signal,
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

    return readGoogleLoginResponse(response, "Token exchange", signal);
  },
  postExchange: async (tokens, context) => {
    const signal = googleLoginSignal(context?.signal);
    const authorization = `Bearer ${tokens.access_token}`;
    const userInfo = await readGoogleLoginResponse(await fetch(`${GEMINI_CONFIG.userInfoUrl}?alt=json`, {
      headers: { Authorization: authorization }, redirect: "error", signal,
    }), "User information request", signal);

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
      return readGoogleLoginResponse(response, operation, signal);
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
