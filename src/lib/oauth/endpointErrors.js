import { OAUTH_REFRESH_ERROR_CODES } from "open-sse/config/oauthErrors.js";
import { OAUTH_ENDPOINT_FAILURE, readOAuthGrantBody } from "open-sse/utils/oauthDiagnostics.js";

// Token endpoint responses may echo authorization codes, refresh proofs or
// assertions. Retain only authoritative HTTP status and an allowlisted code.
export async function createOAuthEndpointError(response, operation, signal) {
  let oauthErrorCode;
  try {
    const payload = await readOAuthGrantBody(response, signal);
    const code = payload.error?.code ?? payload.error;
    if (OAUTH_REFRESH_ERROR_CODES.has(code) && (payload.error_code == null || payload.error_code === code)) oauthErrorCode = code;
  } catch {
    signal.throwIfAborted();
  }
  return Object.assign(new Error(`${operation} failed (HTTP ${response.status})`), {
    status: response.status,
    ...(oauthErrorCode ? { oauthErrorCode, [OAUTH_ENDPOINT_FAILURE]: oauthErrorCode } : {}),
  });
}
