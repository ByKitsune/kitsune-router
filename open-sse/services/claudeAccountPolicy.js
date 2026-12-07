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
const EXPIRED_GRANTS = new Set(["refresh token expired", "refresh_token_expired", "refresh_token_reused", "refresh_token_invalidated", "token_revoked"]);
const POLICY_MESSAGES = new Set(["your organization has been disabled", "your organization has disabled claude subscription access", "oauth authentication is currently not allowed"]);

function normalized(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function restrictedUri(value) {
  if (typeof value !== "string" || !value) return false;
  try {
    const url = new URL(value);
    return url.origin === "https://claude.ai" && !url.username && !url.password &&
      /^\/restricted(?:\/|$)/i.test(url.pathname);
  } catch {
    return false;
  }
}

// Reported by CLIProxyAPI #8797. A generic invalid_grant, an arbitrary URL,
// or text that merely mentions a restriction is insufficient evidence.
export function classifyClaudeRefreshDenial(status, body) {
  if (Number(status) !== 400 || normalized(body?.error) !== "invalid_grant") return null;
  const description = normalized(body.error_description);
  if (description === "account_on_hold" || restrictedUri(body.error_uri)) return CLAUDE_ACCESS.hold;
  return EXPIRED_GRANTS.has(description) ? CLAUDE_ACCESS.reauth : null;
}

// Only call for the first-party Claude OAuth route and a decoded provider
// error. Do not infer an account policy from a generic 401/403 or from a quota.
export function classifyClaudeRequestDenial(status, body) {
  if (![401, 403].includes(Number(status)) || !body || typeof body !== "object") return null;
  const error = body.error && typeof body.error === "object" ? body.error : body;
  const code = normalized(error.code || error.error_code);
  const details = Array.isArray(error.details) ? error.details.slice(0, 32) : [error.details];
  if (code === "account_on_hold") return CLAUDE_ACCESS.hold;
  if (POLICY_CODES.has(code) || details.some(detail => POLICY_CODES.has(normalized(detail?.error_code)))) return CLAUDE_ACCESS.policy;
  if (Number(status) !== 403 || normalized(error.type) !== "permission_error") return null;
  const message = normalized(error.message).replace(/\.$/, "");
  if (POLICY_MESSAGES.has(message)) return CLAUDE_ACCESS.policy;
  return message === "request not allowed" ? CLAUDE_ACCESS.refused : null;
}

export function claudeAccessDetails(reason) {
  return Object.hasOwn(DETAILS, reason) ? DETAILS[reason] : null;
}

export function savedClaudeAccessRestriction(connection) {
  const reason = connection?.claudeAccessFailure;
  return connection?.provider === "claude" && reason !== CLAUDE_ACCESS.refused && claudeAccessDetails(reason) ? reason : null;
}
