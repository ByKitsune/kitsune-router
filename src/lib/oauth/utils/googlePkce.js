// Like 9router 131e447, keep only the S256 challenge and immutable login
// context. The verifier stays with the initiating client until exchange.
import { generateCodeChallenge } from "./pkce.js";
import { readModelCatalogResponse } from "open-sse/utils/modelCatalog.js";
import { FETCH_CONNECT_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { createOAuthEndpointError } from "../endpointErrors.js";

const LOGIN_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_LOGINS = 256;
const pending = new Map();

export function googleAuthorizationUrl(config, redirectUri, state, challenge) {
  if (!state || !challenge || !redirectUri) throw new Error("Incomplete Google sign-in challenge");
  const now = Date.now();
  for (const [key, login] of pending) {
    if (login.expires > now) break;
    pending.delete(key);
  }
  if (pending.size >= MAX_PENDING_LOGINS || pending.has(state)) {
    throw new Error("Too many Google sign-ins in progress. Try again later.");
  }
  const params = new URLSearchParams({
    client_id: config.clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    scope: config.scopes.join(" "),
    state,
    access_type: "offline",
    prompt: "consent",
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  pending.set(state, Object.freeze({ clientId: config.clientId, redirectUri, challenge, expires: now + LOGIN_TTL_MS }));
  return `${config.authorizeUrl}?${params}`;
}

function matchesLogin(config, login, redirectUri, verifier) {
  return login && login.clientId === config.clientId && login.redirectUri === redirectUri
    && typeof verifier === "string" && /^[A-Za-z0-9._~-]{43,128}$/.test(verifier)
    && generateCodeChallenge(verifier) === login.challenge;
}

export function cancelGoogleSignIn(config, redirectUri, verifier, state) {
  if (!matchesLogin(config, pending.get(state), redirectUri, verifier)) return false;
  return pending.delete(state);
}

// Management may attach a receipt to a verified attempt. The provider still
// consumes this challenge exactly once, including for standalone CLI logins.
export function pendingGoogleSignIn(config, redirectUri, verifier, state) {
  const login = pending.get(state);
  return matchesLogin(config, login, redirectUri, verifier) && login.expires > Date.now() ? login : null;
}

export function consumeGoogleSignIn(config, code, redirectUri, verifier, state) {
  if (!pendingGoogleSignIn(config, redirectUri, verifier, state)
      || typeof code !== "string" || !/^[!-~]+$/.test(code) || (code.startsWith("eyJ") && code.includes("."))) {
    throw new Error("Invalid or expired Google sign-in. Start a new login.");
  }
  // Consume before any await. A failed or ambiguous exchange cannot be replayed.
  pending.delete(state);
}

export function googleLoginSignal(caller) {
  const timeout = AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  signal.throwIfAborted();
  return signal;
}

export async function readGoogleLoginResponse(response, operation, signal) {
  if (!response.ok) {
    if (operation === "Token exchange") {
      const error = await createOAuthEndpointError(response, operation, signal);
      // Only the HTTP status and an allowlisted OAuth identifier are public.
      console.warn("Google OAuth token exchange failed", response.status, error.oauthErrorCode || "upstream_error");
      throw error;
    }
    void response.body?.cancel().catch(() => {});
    throw new Error(`${operation} failed (HTTP ${response.status})`);
  }
  let data;
  try {
    data = await readModelCatalogResponse(response, signal, { remaining: 1024 * 1024 });
  } catch {
    signal.throwIfAborted();
    throw new Error(`${operation} returned invalid JSON`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data) || data.error || data.response?.error) {
    throw new Error(`${operation} returned an invalid ${operation === "Token exchange" ? "token " : ""}response`);
  }
  if (operation === "Token exchange") {
    const validToken = value => typeof value === "string" && /^[!-~]+$/.test(value);
    if (!validToken(data.access_token) || (data.refresh_token != null && !validToken(data.refresh_token))
        || (data.token_type !== undefined && (typeof data.token_type !== "string" || data.token_type.toLowerCase() !== "bearer"))
        || (data.expires_in !== undefined && (!Number.isFinite(data.expires_in) || data.expires_in <= 0))
        || (data.scope !== undefined && typeof data.scope !== "string")) {
      throw new Error("Token exchange returned an invalid token response");
    }
  }
  if (operation === "User information request" && data.email != null && (typeof data.email !== "string" || !data.email.trim())) {
    throw new Error("User information request returned an invalid response");
  }
  return data;
}
