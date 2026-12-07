import { OAUTH_REFRESH_ERROR_CODES } from "../config/oauthErrors.js";
import { classifyClaudeRefreshDenial } from "../services/claudeAccountPolicy.js";
import { discardAccountResponse } from "./accountTransport.js";
import { readMediaBody } from "./mediaBody.js";

const MAX_CLAUDE_OAUTH_ERROR_BYTES = 8192;
const CLAUDE_OAUTH_ERROR_TIMEOUT_MS = 1500;

export function safeOAuthErrorCode(payload) {
  const code = payload?.error?.code || payload?.error || payload?.error_code;
  return OAUTH_REFRESH_ERROR_CODES.has(code) ? code : "upstream_error";
}

export async function readClaudeOAuthError(response, signal) {
  const type = response.headers?.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (type !== "application/json" && !type?.endsWith("+json")) {
    discardAccountResponse(response);
    signal?.throwIfAborted();
    return null;
  }

  try {
    const bytes = await readMediaBody(response, { signal, maxBytes: MAX_CLAUDE_OAUTH_ERROR_BYTES, timeoutMs: CLAUDE_OAUTH_ERROR_TIMEOUT_MS });
    const body = JSON.parse(bytes.toString("utf8"));
    return { code: safeOAuthErrorCode(body), claudeAccessFailure: classifyClaudeRefreshDenial(response.status, body) };
  } catch {
    signal?.throwIfAborted();
    return null;
  }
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
