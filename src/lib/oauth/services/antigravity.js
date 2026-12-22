import { googleLoadedProject, googleOnboardingTier } from "open-sse/services/googleEligibility.js";
import googleProfile from "../providers/antigravity.js";
import { generatePKCE } from "../utils/pkce.js";
import { googleOAuthRiskAccepted } from "open-sse/services/antigravityAccess.js";
import open from "open";
import { ANTIGRAVITY_CONFIG, getOAuthClientMetadata } from "../constants/oauth.js";
import { getServerCredentials } from "../config/index.js";
import { startLocalServer, waitForCallbackParams } from "../utils/server.js";
import { spinner as createSpinner } from "../utils/ui.js";

/**
 * Antigravity OAuth Service
 * Uses standard OAuth2 Authorization Code flow (similar to Gemini)
 */
export class AntigravityService {
  constructor() {
    this.config = ANTIGRAVITY_CONFIG;
  }

  /**
   * Build Antigravity authorization URL
   */
  buildAuthUrl(redirectUri, state, challenge) {
    if (!googleOAuthRiskAccepted("antigravity")) throw new Error("Google OAuth disabled. Third-party use may result in suspension.");
    return googleProfile.buildAuthUrl(this.config, redirectUri, state, challenge);
  }

  async exchangeCode(code, redirectUri, verifier, state) {
    if (!googleOAuthRiskAccepted("antigravity")) throw new Error("Google OAuth disabled. Third-party use may result in suspension.");
    return googleProfile.exchangeToken(this.config, code, redirectUri, verifier, state);
  }

  /**
   * Get user info from Google
   */
  async getUserInfo(accessToken) {
    const response = await fetch(`${this.config.userInfoUrl}?alt=json`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
      redirect: "error",
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Failed to get user info: ${error}`);
    }

    return await response.json();
  }

  /**
   * Get common headers for Antigravity API calls
   */
  getApiHeaders(accessToken) {
    return {
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "User-Agent": this.config.loadCodeAssistUserAgent,
    };
  }

  /**
   * Get metadata object for loadCodeAssist / onboardUser API calls.
   * Uses numeric enum values matching Antigravity binary ClientMetadata.
   */
  getMetadata() {
    return getOAuthClientMetadata();
  }

  /**
   * Fetch Project ID and Tier from loadCodeAssist API
   */
  async loadCodeAssist(accessToken) {
    const response = await fetch(this.config.loadCodeAssistEndpoint, {
      method: "POST",
      headers: this.getApiHeaders(accessToken),
      body: JSON.stringify({ metadata: this.getMetadata() }),
      redirect: "error",
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`Load Code Assist failed (HTTP ${response.status})`);
    }
    const data = await response.json().catch(() => null);
    const projectId = googleLoadedProject("antigravity", data);
    const tierId = projectId ? null : googleOnboardingTier("antigravity", data);
    if (!projectId && !tierId) throw new Error("Load Code Assist did not return an eligible project or default onboarding tier");
    return { projectId, tierId, raw: data };
  }

  /**
   * Onboard user to enable Gemini Code Assist for the project
   */
  async onboardUser(accessToken, projectId, tierId) {
    if (projectId || !tierId) throw new Error("Antigravity onboarding requires a provider-offered default tier");
    const response = await fetch(this.config.onboardUserEndpoint, {
      method: "POST",
      headers: this.getApiHeaders(accessToken),
      body: JSON.stringify({ tierId, metadata: this.getMetadata() }),
      redirect: "error",
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`Antigravity onboarding failed (HTTP ${response.status})`);
    }
    return await response.json().catch(() => null);
  }

  /**
   * Complete onboarding flow with retry
   */
  async completeOnboarding(accessToken, projectId, tierId, maxRetries = 10) {
    for (let i = 0; i < maxRetries; i++) {
      const result = await this.onboardUser(accessToken, projectId, tierId);

      if (result?.error || result?.response?.error) throw new Error("Antigravity onboarding returned an error");
      if (result?.done === true) {
        const finalProjectId = googleLoadedProject("antigravity", result.response);
        if (!finalProjectId) throw new Error("Antigravity onboarding completed without a valid project");
        return { success: true, projectId: finalProjectId };
      }
      if (result?.done !== false && !(result?.done === undefined && typeof result?.name === "string" && result.name.trim())) {
        throw new Error("Antigravity onboarding returned an invalid operation");
      }
      if (i + 1 < maxRetries) await new Promise(resolve => setTimeout(resolve, 5000));
    }

    throw new Error("Onboarding timeout - please try again");
  }

  /**
   * Fetch Project ID from loadCodeAssist API (legacy method for compatibility)
   */
  async fetchProjectId(accessToken) {
    const { projectId } = await this.loadCodeAssist(accessToken);
    if (!projectId) {
      throw new Error("No cloudaicompanionProject found in response");
    }
    return projectId;
  }

  /**
   * Save Antigravity tokens to server
   */
  async saveTokens(tokens, userInfo, projectId) {
    const { server, token, userId } = getServerCredentials();

    const response = await fetch(`${server}/api/cli/providers/antigravity`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "X-User-Id": userId,
      },
      body: JSON.stringify({
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiresIn: tokens.expires_in,
        scope: tokens.scope,
        email: userInfo.email,
        projectId: projectId, // Send projectId to server
      }),
      redirect: "error",
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || "Failed to save tokens");
    }

    return await response.json();
  }

  /**
   * Complete Antigravity OAuth flow
   */
  async connect() {
    if (!googleOAuthRiskAccepted("antigravity")) throw new Error("Google OAuth disabled. Third-party use may result in suspension.");
    const spinner = createSpinner("Starting Antigravity OAuth...").start();

    try {
      spinner.text = "Starting local server...";

      // Start local server for callback
      let callbackParams = null;
      const { port, close } = await startLocalServer((params) => {
        callbackParams = params;
      });

      const redirectUri = `http://localhost:${port}/callback`;
      spinner.succeed(`Local server started on port ${port}`);

      // Generate state
      const { state, codeChallenge, codeVerifier } = generatePKCE();

      // Build authorization URL
      const authUrl = this.buildAuthUrl(redirectUri, state, codeChallenge);

      console.log("\nOpening browser for Antigravity authentication...");
      console.log(`If browser doesn't open, visit:\n${authUrl}\n`);

      // Open browser
      await open(authUrl);

      // Wait for callback
      spinner.start("Waiting for Antigravity authorization...");
      try {
        await waitForCallbackParams(() => callbackParams);
      } finally {
        close();
      }

      if (callbackParams.error) {
        throw new Error(callbackParams.error_description || callbackParams.error);
      }

      if (!callbackParams.code) {
        throw new Error("No authorization code received");
      }

      spinner.start("Exchanging code for tokens...");

      // Exchange code for tokens
      const tokens = await this.exchangeCode(callbackParams.code, redirectUri, codeVerifier, callbackParams.state);

      spinner.text = "Fetching user info...";

      // Get user info
      const userInfo = await this.getUserInfo(tokens.access_token);

      spinner.text = "Loading Code Assist configuration...";

      // Load Code Assist to get project ID and tier
      const { projectId, tierId } = await this.loadCodeAssist(tokens.access_token);

      let finalProjectId = projectId;
      if (!finalProjectId) {
        spinner.text = "Onboarding to Gemini Code Assist...";
        const completed = await this.completeOnboarding(tokens.access_token, null, tierId);
        finalProjectId = completed.projectId;
      }

      spinner.text = "Saving tokens to server...";

      // Save tokens to server
      await this.saveTokens(tokens, userInfo, finalProjectId);

      spinner.succeed(`Antigravity connected successfully! (${userInfo.email}, Project: ${finalProjectId})`);
      return true;
    } catch (error) {
      spinner.fail(`Failed: ${error.message}`);
      throw error;
    }
  }
}

