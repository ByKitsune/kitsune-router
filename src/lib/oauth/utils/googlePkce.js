// Like 9router 131e447, keep only the S256 challenge and immutable login
// context. The verifier stays with the initiating client until exchange.
import { generateCodeChallenge } from "./pkce.js";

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
  pending.set(state, { clientId: config.clientId, redirectUri, challenge, expires: now + LOGIN_TTL_MS });
  return `${config.authorizeUrl}?${params}`;
}

export function consumeGoogleSignIn(config, code, redirectUri, verifier, state) {
  const login = pending.get(state);
  if (!login || login.expires <= Date.now() || login.clientId !== config.clientId
      || login.redirectUri !== redirectUri || typeof code !== "string" || !code.trim()
      || typeof verifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)
      || generateCodeChallenge(verifier) !== login.challenge) {
    throw new Error("Invalid or expired Google sign-in. Start a new login.");
  }
  // Consume before any await. A failed or ambiguous exchange cannot be replayed.
  pending.delete(state);
}
