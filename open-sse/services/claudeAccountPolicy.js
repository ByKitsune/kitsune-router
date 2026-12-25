import { canonicalizeProviderId } from "../providers/identity.js";

export function isClaudeOAuthProvider(provider) {
  return typeof provider === "string" && canonicalizeProviderId(provider.trim().toLowerCase()) === "claude";
}

export const CLAUDE_ACCESS = Object.freeze({
  hold: "claude_account_on_hold",
  policy: "claude_oauth_policy_denied",
  reauth: "claude_reauth_required",
  refused: "claude_request_refused",
});

const DETAILS = {
  [CLAUDE_ACCESS.hold]: { status: 403, message: "Claude has restricted this account. Check its status directly with Anthropic.",
    clientCode: "upstream_account_restricted", clientMessage: "The upstream account is restricted." },
  [CLAUDE_ACCESS.policy]: { status: 403, message: "The Claude account or organization does not allow this OAuth access. Check the policy with Anthropic.",
    clientCode: "upstream_oauth_access_denied", clientMessage: "The upstream account or organization does not allow this OAuth access." },
  [CLAUDE_ACCESS.reauth]: { status: 401, message: "The Claude OAuth credential needs reauthentication. Sign in again with Anthropic.",
    clientCode: "upstream_reauthentication_required", clientMessage: "The upstream account needs reauthentication." },
  [CLAUDE_ACCESS.refused]: { status: 403, message: "Claude refused this request.",
    clientCode: "upstream_request_refused", clientMessage: "The upstream provider refused this request." },
};

const POLICY_CODES = new Set(["oauth_not_allowed_for_organization", "oauth_org_not_allowed"]);
const GRANT_CODES = new Set(["refresh_token_expired", "refresh_token_reused", "refresh_token_invalidated", "refresh_token_revoked"]);
const GRANT_DESCRIPTIONS = new Set(["refresh token expired", "refresh token not found or invalid", "refresh token has been revoked", "token_revoked"]);
const POLICY_MESSAGES = new Set([
  "your organization has been disabled", "your organization has disabled claude subscription access",
  "oauth authentication is currently not allowed", "oauth authentication is currently not allowed for this organization",
]);
// These are third-party access notices, not evidence that the credential is
// suspended or that the account has exhausted its ordinary subscription quota.
const THIRD_PARTY_NOTICES = new Set([
  "third-party apps now draw from your extra usage, not your plan limits",
  "third-party apps now draw from your extra usage, not your plan limits. add more at claude.ai/settings/usage and keep going",
  "third-party apps now draw from extra usage, not plan limits. ask your workspace admin to add more and keep going",
]);

const isRecord = value => !!value && typeof value === "object" && !Array.isArray(value);

function normalized(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function restrictedUri(value) {
  // Match the actual restriction page, not an arbitrary link normalized by
  // URL parsing (including backslashes, credentials or dot segments).
  return typeof value === "string" && /^https:\/\/claude\.ai(?::443)?\/restricted\/?(?:\?[^\s#\\]*)?$/.test(value);
}

// Reported by CLIProxyAPI #8797. A generic invalid_grant, an arbitrary URL,
// or text that merely mentions a restriction is insufficient evidence.
export function classifyClaudeRefreshDenial(status, body) {
  if ((status !== 400 && status !== "400") || !isRecord(body)) return null;
  const code = normalized(body.error);
  if (GRANT_CODES.has(code)) return CLAUDE_ACCESS.reauth;
  if (code !== "invalid_grant") return null;
  const description = normalized(body.error_description).replace(/\.$/, "");
  if (description === "account_on_hold" || restrictedUri(body.error_uri)) return CLAUDE_ACCESS.hold;
  return GRANT_CODES.has(description) || GRANT_DESCRIPTIONS.has(description) ? CLAUDE_ACCESS.reauth : null;
}

function accessCode(value) {
  const code = normalized(value);
  if (code === "account_on_hold") return CLAUDE_ACCESS.hold;
  if (POLICY_CODES.has(code)) return CLAUDE_ACCESS.policy;
  // A revoked access token can still be refreshed. Only a rejected refresh
  // grant requires a new sign-in.
  return GRANT_CODES.has(code) ? CLAUDE_ACCESS.reauth : null;
}

// First-party Claude OAuth only. Accept either the native HTTP error or a
// decoded error event inside a 200 stream, never assistant/tool content.
// https://platform.claude.com/docs/en/api/errors#error-codes
export function classifyClaudeRequestDenial(status, body) {
  if (!isRecord(body) || body.role != null || body.messages != null || body.choices != null) return null;
  const wrapped = Object.hasOwn(body, "error");
  if (wrapped && (!isRecord(body.error) || (body.type != null && body.type !== "error"))) return null;
  const error = wrapped ? body.error : body;
  if (error.param != null || body.param != null) return null;
  if (typeof status === "string" && /^\d{3}$/.test(status)) status = Number(status);
  if (status === 200 && !wrapped && body.type !== "error") return null;
  const explicit = error.status ?? error.status_code ?? error.statusCode;
  if (explicit != null) {
    const http = typeof explicit === "string" && /^\d{3}$/.test(explicit) ? Number(explicit) : explicit;
    if ((status !== 200 && status !== http) || http === 200) return null;
    status = http;
  }
  const type = normalized(error.type);
  if (status === 400 || (status === 200 && type === "invalid_request_error")) {
    if (type !== "invalid_request_error" || error.code != null || error.error_code != null || error.details != null) return null;
    return THIRD_PARTY_NOTICES.has(normalized(error.message).replace(/\.$/, "")) ? CLAUDE_ACCESS.refused : null;
  }
  if (status !== 401 && status !== 403 && status !== 200) return null;
  if (error.type != null && type !== "authentication_error" && type !== "permission_error" && type !== "error") return null;
  const direct = accessCode(error.code) || accessCode(error.error_code);
  if (direct) return direct;
  if (error.code != null && error.code !== status && error.code !== String(status) && error.code !== type) return null;

  const details = error.details;
  if (Array.isArray(details)) {
    for (let i = 0; i < details.length && i < 32; i++) {
      const reason = accessCode(details[i]?.error_code);
      if (reason) return reason;
    }
  } else {
    const reason = accessCode(details?.error_code);
    if (reason) return reason;
  }
  if (type === "authentication_error" && (status === 401 || status === 200)) {
    // The documented organization CORS check is not a renewable token error.
    return /^cors requests are not allowed for this organization because of (?:custom retention settings|its settings)\.?$/i
      .test(normalized(error.message)) ? CLAUDE_ACCESS.refused : null;
  }
  if (type !== "permission_error" || status === 401) return null;
  const message = normalized(error.message).replace(/\.$/, "");
  if (POLICY_MESSAGES.has(message)) return CLAUDE_ACCESS.policy;
  return message === "request not allowed" ? CLAUDE_ACCESS.refused : null;
}

export function claudeAccessDetails(reason) {
  return typeof reason === "string" && Object.hasOwn(DETAILS, reason) ? DETAILS[reason] : null;
}

export function savedClaudeAccessRestriction(connection) {
  const reason = connection?.claudeAccessFailure;
  return reason && reason !== CLAUDE_ACCESS.refused && claudeAccessDetails(reason) && isClaudeOAuthProvider(connection.provider) ? reason : null;
}
