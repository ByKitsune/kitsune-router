import { GROK_CLI_CONFIG } from "../constants/oauth.js";
import { decodeJwtPayload, decodeXaiIdTokenEmail, extractEmailFromAccessToken } from "../providerHelpers.js";
import { GROK_CLI_USER_AGENT, GROK_CLI_VERSION } from "open-sse/config/clientVersions.js";
import { FETCH_CONNECT_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { GROK_CLI_BASE_URL } from "open-sse/config/grokCli.js";
import { readOAuthGrantBody, readOAuthGrantError } from "open-sse/utils/oauthDiagnostics.js";
import { refreshedExpiry, validToken } from "open-sse/services/tokenRefresh/grant.js";
import { MAX_DATE_MS, parseExpiresIn, parseOAuthTimeMs } from "open-sse/services/tokenRefresh/time.js";

const acceptedAt = new WeakMap();
const deviceErrors = new Set(["authorization_pending", "slow_down", "access_denied", "expired_token", "invalid_grant", "invalid_client", "invalid_request"]);
const invalidGrant = () => ({ ok: false, data: { error: "invalid_response" } });

function deviceRequest(url, fields, signal) {
  return fetch(url, {
    method: "POST", redirect: "error", signal,
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", "User-Agent": GROK_CLI_USER_AGENT },
    body: new URLSearchParams(fields),
  });
}

// Only the access JWT can shorten the bearer lifetime. Its unverified
// NumericDate is a scheduling bound, never evidence of account permission.
export function grokCliExpiry(tokens, issuedMs) {
  const expiresAt = tokens.expires_at;
  const expiresIn = tokens.expires_in;
  const refreshAt = tokens.refresh_token_expires_at;
  const refreshIn = tokens.refresh_token_expires_in;
  if ((expiresAt != null && parseOAuthTimeMs(expiresAt) === null) ||
      (refreshAt != null && parseOAuthTimeMs(refreshAt) === null) ||
      (expiresIn != null && parseExpiresIn(expiresIn, issuedMs) === null) ||
      (refreshIn != null && parseExpiresIn(refreshIn, issuedMs) === null)) {
    throw new TypeError("Invalid OAuth expiration");
  }
  const exp = decodeJwtPayload(tokens.access_token)?.exp;
  if (exp != null && (!Number.isFinite(exp) || exp <= 0 || exp > MAX_DATE_MS / 1000)) throw new TypeError("Invalid access token expiration");
  const bound = exp == null ? null : Math.floor(exp * 1000);
  const expiry = refreshedExpiry({ expiresAt, expiresIn }, issuedMs, bound);
  const refreshTokenExpiresAt = tokens.refresh_token && (refreshAt != null || refreshIn != null)
    ? refreshedExpiry({ expiresAt: refreshAt, expiresIn: refreshIn }, issuedMs).expiresAt : null;
  return { ...expiry, refreshTokenExpiresAt };
}

function validGrant(data) {
  return data.error == null && data.error_code == null && validToken(data.access_token) &&
    (data.token_type == null || (typeof data.token_type === "string" && /^bearer$/i.test(data.token_type))) &&
    (data.refresh_token == null || (validToken(data.refresh_token) && data.refresh_token !== data.access_token)) &&
    (data.id_token == null || validToken(data.id_token));
}

// Grok CLI / Grok Build — device code flow to auth.x.ai, inference on cli-chat-proxy.grok.com
const grokCli = {
  config: GROK_CLI_CONFIG,
  flowType: "device_code",
  requestDeviceCode: async (config) => {
    const signal = AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS);
    const response = await deviceRequest(config.deviceCodeUrl, {
      client_id: config.clientId, scope: config.scope, ...(config.referrer && { referrer: config.referrer }),
    }, signal);
    const data = await readOAuthGrantBody(response, signal);
    const { device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval } = data;
    if (!response.ok || data.error != null || !validToken(device_code) ||
        (typeof verification_uri !== "string" && typeof verification_uri_complete !== "string")) {
      throw new Error("Grok CLI device authorization failed");
    }
    return { device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval };
  },
  pollToken: async (config, deviceCode) => {
    const signal = AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS);
    const response = await deviceRequest(config.tokenUrl, {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: deviceCode, client_id: config.clientId,
    }, signal);
    if (!response.ok) {
      const data = await readOAuthGrantError(response, signal);
      if (!deviceErrors.has(data?.error) || data.access_token != null || data.refresh_token != null) return invalidGrant();
      const pending = data.error === "authorization_pending" || data.error === "slow_down";
      if (pending && response.status !== 400) return invalidGrant();
      return { ok: pending, data: { error: data.error } };
    }
    try {
      const data = await readOAuthGrantBody(response, signal);
      if ((data.error === "authorization_pending" || data.error === "slow_down") &&
          data.access_token == null && data.refresh_token == null && data.error_code == null) {
        return { ok: true, data: { error: data.error } };
      }
      if (!validGrant(data)) return invalidGrant();
      // The optional profile lookup may stall. Anchor lifetimes at receipt,
      // not at profile completion or the later database write.
      const issued = Date.now();
      const expiry = grokCliExpiry(data, issued);
      if (expiry.expiresAt && !expiry.expiresIn) return invalidGrant();
      acceptedAt.set(data, { issued, expiry });
      return { ok: true, data };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof TypeError || error instanceof SyntaxError) return invalidGrant();
      throw error;
    }
  },
  postExchange: async (tokens) => {
    if (!validGrant(tokens)) return { user: null };
    const signal = AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS);
    try {
      const response = await fetch(`${GROK_CLI_BASE_URL}/user`, {
        headers: {
          Authorization: `Bearer ${tokens.access_token}`,
          Accept: "application/json",
          "User-Agent": GROK_CLI_USER_AGENT,
          "x-xai-token-auth": "xai-grok-cli",
          "x-grok-client-version": GROK_CLI_VERSION,
        },
        redirect: "error", signal,
      });
      const user = await readOAuthGrantBody(response, signal);
      if (response.ok && user.error == null) return { user };
    } catch {
      // Profile metadata is optional; a failed read cannot erase a grant.
    }
    return { user: null };
  },
  mapTokens: (tokens, extra) => {
    if (!validGrant(tokens)) throw new TypeError("Invalid Grok CLI grant");
    const accepted = acceptedAt.get(tokens);
    const issued = accepted?.issued ?? Date.now();
    const { expiresAt, expiresIn, refreshTokenExpiresAt } = accepted?.expiry ?? grokCliExpiry(tokens, issued);
    if (expiresAt && Date.parse(expiresAt) <= Date.now()) throw new TypeError("Expired Grok CLI grant");
    const email = [decodeXaiIdTokenEmail(tokens.id_token), extractEmailFromAccessToken(tokens.access_token), extra?.user?.email].find(validToken);
    const userId = [extra?.user?.userId, extra?.user?.principalId].find(validToken) ?? null;
    const displayName = [extra?.user?.firstName, extra?.user?.lastName].filter(value => typeof value === "string").join(" ").trim();
    return {
      accessToken: tokens.access_token, refreshToken: tokens.refresh_token ?? null,
      ...(!tokens.refresh_token && { allowOverwrite: false }),
      expiresAt, expiresIn, lastRefreshAt: new Date(issued).toISOString(), scope: tokens.scope,
      email, displayName: displayName || undefined,
      providerSpecificData: {
        authMethod: "device_code", idToken: tokens.id_token ?? null, email: email ?? null, userId,
        ...(refreshTokenExpiresAt && { refreshTokenExpiresAt }),
        hasGrokCodeAccess: extra?.user?.hasGrokCodeAccess ?? null,
        subscriptionTier: extra?.user?.subscriptionTier ?? null,
      },
    };
  },
};

export default grokCli;
