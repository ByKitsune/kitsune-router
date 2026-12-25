import { generatePKCE } from "../utils/pkce.js";
import { spinner as createSpinner, browserLogin, loginFailure } from "../utils/ui.js";

/**
 * Generic OAuth Authorization Code Flow with PKCE
 */
export class OAuthService {
  constructor(config) {
    this.config = config;
  }

  /**
   * Build authorization URL
   */
  buildAuthUrl(redirectUri, state, codeChallenge, extraParams = {}) {
    const params = new URLSearchParams({
      client_id: this.config.clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      state: state,
      code_challenge: codeChallenge,
      code_challenge_method: this.config.codeChallengeMethod,
      ...extraParams,
    });

    return `${this.config.authorizeUrl}?${params.toString()}`;
  }

  /**
   * Exchange authorization code for tokens
   */
  async exchangeCode(code, redirectUri, codeVerifier, contentType = "application/x-www-form-urlencoded") {
    const body =
      contentType === "application/json"
        ? JSON.stringify({
            grant_type: "authorization_code",
            client_id: this.config.clientId,
            code: code,
            redirect_uri: redirectUri,
            code_verifier: codeVerifier,
          })
        : new URLSearchParams({
            grant_type: "authorization_code",
            client_id: this.config.clientId,
            code: code,
            redirect_uri: redirectUri,
            code_verifier: codeVerifier,
          });

    const response = await fetch(this.config.tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": contentType,
        Accept: "application/json",
      },
      body: body,
      redirect: "error",
    });

    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error(`Token exchange failed (HTTP ${response.status})`);
    }
    const tokens = await response.json().catch(() => null);
    if (tokens?.error || typeof tokens?.access_token !== "string" || !/^[!-~]+$/.test(tokens.access_token)) {
      throw new Error("Invalid token response");
    }
    return tokens;
  }

  /**
   * Complete OAuth flow
   */
  async authenticate(providerName, buildAuthUrlFn) {
    // Generate PKCE
    const { codeVerifier, codeChallenge, state } = generatePKCE();

    const progress = createSpinner("Starting local server...").start();
    try {
      const callback = await browserLogin(progress, {
        provider: providerName.toLowerCase(), state,
        buildAuthUrl: redirectUri => buildAuthUrlFn(redirectUri, state, codeChallenge),
      });
      return { ...callback, codeVerifier };
    } catch (error) {
      throw loginFailure(progress, error);
    } finally {
      progress.stop();
    }
  }
}

