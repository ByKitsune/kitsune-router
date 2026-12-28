import { OAUTH_REFRESH_ERROR_CODES } from "../config/oauthErrors.js";
import { FETCH_CONNECT_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { unmarkedManagedRelayDenials } from "../config/managedRelay.js";
import { classifyClaudeRefreshDenial } from "../services/claudeAccountPolicy.js";
import { discardAccountResponse } from "./accountTransport.js";
import { completeErrorFraming, hasChallengeHeader, MAX_UPSTREAM_ERROR_BYTES } from "./error.js";
import { readMediaBody } from "./mediaBody.js";

// A transport exception carrying a numeric status and a similarly named
// property is not evidence that the token endpoint rejected this grant.
export const OAUTH_ENDPOINT_FAILURE = Symbol.for("kitsunerouter.oauthEndpointFailure");

const GRANT_MAX_BYTES = 64 * 1024;
const GRANT_TIMEOUT_MS = Math.min(FETCH_CONNECT_TIMEOUT_MS, 8_000);
const ERROR_TIMEOUT_MS = Math.min(FETCH_CONNECT_TIMEOUT_MS, 1_500);

export function safeOAuthErrorCode(payload) {
  const code = payload?.error?.code || payload?.error || payload?.error_code;
  return OAUTH_REFRESH_ERROR_CODES.has(code) ? code : "upstream_error";
}

// The fetch implementation has already decoded any content encoding. Only a
// complete, bounded document may supply a bearer or an account restriction.
export async function readOAuthGrantBody(response, signal) {
  const success = response.status === 200;
  const type = response.headers?.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  const json = type === "application/json" || (type?.startsWith("application/") && type.endsWith("+json"));
  // Some successful native grants omit Content-Type. Never grant the same
  // latitude to a denial: a proxy's text response is not an OAuth error.
  if (response.redirected || (response.ok && !success) || response.headers?.has("content-range")
      || unmarkedManagedRelayDenials.has(response) || hasChallengeHeader(response)
      || ((!success || type != null) && !json)) {
    discardAccountResponse(response);
    signal?.throwIfAborted();
    throw new SyntaxError("Invalid OAuth response envelope");
  }
  let body;
  try {
    const bytes = await readMediaBody(response, {
      signal, maxBytes: success ? GRANT_MAX_BYTES : MAX_UPSTREAM_ERROR_BYTES,
      timeoutMs: success ? GRANT_TIMEOUT_MS : ERROR_TIMEOUT_MS,
    });
    signal?.throwIfAborted();
    if (!completeErrorFraming(response, bytes.length)) throw new SyntaxError("Incomplete OAuth response");
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    // Never propagate a parser excerpt, URL, or response stream exception.
    signal?.throwIfAborted();
    throw new SyntaxError("Invalid OAuth response body");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new TypeError("Invalid OAuth response document");
  return body;
}

export async function readOAuthGrantError(response, signal) {
  if (![400, 401, 403].includes(response.status)) {
    discardAccountResponse(response);
    signal?.throwIfAborted();
    return null;
  }
  try {
    const body = await readOAuthGrantBody(response, signal);
    signal?.throwIfAborted();
    if (body.error != null && body.error_code != null && (body.error?.code ?? body.error) !== body.error_code) return null;
    return body;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

export async function readClaudeOAuthError(response, signal) {
  const body = await readOAuthGrantError(response, signal);
  signal?.throwIfAborted();
  if (!body) return null;
  return { code: safeOAuthErrorCode(body), claudeAccessFailure: classifyClaudeRefreshDenial(response.status, body) };
}

// Failure messages can quote credential-bearing JSON excerpts or request URLs.
export function safeRefreshErrorType(error) {
  return error instanceof SyntaxError ? "SyntaxError" : error instanceof TypeError ? "TypeError" : "Error";
}

// Diagnostic-only normalization: never echo arbitrary provider objects/strings.
// The credential result itself remains untouched for the existing auth layer.
export function safeRefreshExpiry(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
