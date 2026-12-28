import { UPSTREAM_ACCOUNT_POLICY_DENIED, UPSTREAM_REQUEST_BLOCKED } from "../config/errorConfig.js";
import { isCodeBuddy, isCodeBuddyChannelDenial } from "../config/codebuddy.js";
import { googlePolicyDenial, isGoogleAccountPolicyReason } from "./googleEligibility.js";
import { googleOAuthProfile } from "../config/googleOAuth.js";

// No upstream JSON field can manufacture this evidence. The private marker
// survives in-process diagnostic spreads but cannot appear on the client wire.
export const ACCESS_DECISION = Symbol.for("kitsunerouter.accessDecision");

const SUSPENDED = new Set(["account_suspended", "account_banned", "user_suspended", "user_banned", "organization_suspended"]);
const DEACTIVATED = new Set(["account_disabled", "account_deactivated", "workspace_deactivated", "organization_deactivated", "user_deactivated", "user_disabled"]);
// A revoked *access* token alone may still have a usable refresh grant.
const REVOKED = new Set(["api_key_revoked", "credential_revoked", "refresh_token_reused", "refresh_token_invalidated"]);
const REFUSED = new Set(["unsupported_country_region_territory", "country_not_supported", "region_not_supported", "client_not_allowed", "unsupported_client", "official_client_required", "third_party_model_access_restricted", "abuse_detected", "content_policy_violation"]);

// Translate only private, allowlisted decisions to public fields. Neither a
// leaked upstream message nor an arbitrary error code is persisted as a ban.
export function providerAccessDetails(reason, provider) {
  if (typeof reason !== "string") return null;
  if (reason === "credential_reauthentication" || reason === "credential_revoked") {
    return { status: 401, code: "upstream_reauthentication_required", message: "The upstream credential must be renewed.",
      noReplay: true, providerAccessFailure: reason, [ACCESS_DECISION]: reason };
  }
  if (googleOAuthProfile(provider)) {
    if (!isGoogleAccountPolicyReason(reason)) return null;
    return { status: 403, code: UPSTREAM_ACCOUNT_POLICY_DENIED, message: reason === "VALIDATION_REQUIRED"
      ? "Account verification is required. Complete it directly with the provider."
      : "The upstream account is restricted. Check account access directly with the provider.",
      noReplay: true, providerAccessFailure: reason, policyReason: reason, [ACCESS_DECISION]: reason };
  }
  if (reason === "account_suspended" || reason === "account_deactivated") {
    return { status: 403, code: "upstream_account_restricted", message: "The upstream account is restricted.",
      noReplay: true, providerAccessFailure: reason, [ACCESS_DECISION]: reason };
  }
  return null;
}

const isRecord = value => !!value && typeof value === "object" && !Array.isArray(value);
const requestRefusal = () => ({ status: 403, code: UPSTREAM_REQUEST_BLOCKED,
  message: "The upstream service does not permit this request.", noReplay: true, requestScoped: true });

// Call only with a complete upstream error document. Explicit provider fields
// outrank prose; messages, rejected parameters, details and tool outputs are
// never searched for substrings. A generic 403 is not a permanent diagnosis.
export function classifyProviderAccess(provider, status, body) {
  // A relay may wrap a typed Free refusal as a 5xx. It cannot be repaired by
  // another send or another egress, and says nothing about account health.
  if (provider === "opencode" && (status === 200 || status === 403 || status === 429 || status >= 500)) {
    const error = body?.error ?? body?.response?.error ?? (status === 403 ? body : null);
    if (error?.type === "FreeTierError") {
      if (error.message === "OpenCode's free tier can only be used from within OpenCode.") {
        return { ...requestRefusal(), message: "This free model requires an eligible session in the official client." };
      }
      if (error.message === "Forbidden, OpenCode Free Model Gateway Detect Abuse Traffic") return requestRefusal();
    }
  }
  if (provider === "opencode-go" && (status === 400 || status === 200) && body?.error?.type === "MissingSessionID") {
    return { ...requestRefusal(), status: 400, code: "missing_session_id",
      message: "The selected model requires a stable conversation session ID." };
  }
  // This is a requirement of the request, not exhausted account quota.
  // A shorter request on the same account can still be served. Never opt a
  // caller into an extra-usage charge or replay it on another subscription.
  if (provider === "claude" && (status === 429 || status === 200) && body?.type === "error" &&
      body.error?.type === "rate_limit_error" && body.error.code == null && body.error.error_code == null &&
      body.error.param == null && body.error.details == null && body.param == null &&
      (body.error.status == null || Number(body.error.status) === 429) &&
      typeof body.error.message === "string" && /^Extra usage is required for long context requests\.?$/i.test(body.error.message.trim())) {
    return { status: 429, code: "extra_usage_required", requestScoped: true, noReplay: true,
      message: "This context length requires extra usage. Shorten the request or review the account's usage credits." };
  }
  if (status !== 200 && status !== 400 && status !== 401 && status !== 403) return null;
  const google = googleOAuthProfile(provider);
  if (google) {
    const policy = googlePolicyDenial(google, status, body);
    return policy ? providerAccessDetails(policy.reason, google) : null;
  }
  if (!isRecord(body)) return null;
  const error = isRecord(body.error) ? body.error : isRecord(body.response?.error) ? body.response.error : body;
  if (status === 200 && error === body && body.type !== "error" && typeof body.error !== "string") return null;
  // A partial choice, rejected parameter, assistant message or conflicting
  // status is not authoritative evidence about an account registration.
  if (body.role != null || body.messages != null || body.choices != null || body.param != null || error.param != null ||
      body.type === "tool_result" || body.type === "content_block_delta" || body.response?.status === "completed") return null;
  const reportedStatus = error.status ?? error.status_code ?? error.statusCode;
  if (status !== 200 && reportedStatus != null && Number.isInteger(Number(reportedStatus)) && Number(reportedStatus) !== status) return null;
  // 11128 is a channel check, not evidence of bad credentials, a timed
  // quota or a ban. Never rotate identities to retry the refused request.
  if (isCodeBuddy(provider) && status !== 401 && isCodeBuddyChannelDenial(error.code)) {
    const explicit = error.status ?? error.status_code ?? error.statusCode;
    if (explicit == null || [400, 403, "400", "403"].includes(explicit)) {
      return { ...requestRefusal(), message: "Request blocked: upstream channel verification failed (11128). Use a supported client." };
    }
  }
  if (status === 200 && (error.status != null || error.status_code != null || error.statusCode != null)) {
    const explicit = Number(error.status ?? error.status_code ?? error.statusCode);
    if (explicit !== 401 && explicit !== 403) return null;
    status = explicit;
  }
  const rawCode = error.code ?? error.error_code ?? (typeof error.error === "string" ? error.error : error.type);
  const code = typeof rawCode === "string" && rawCode.length <= 80 ? rawCode.trim().toLowerCase() : "";
  if (REFUSED.has(code)) return requestRefusal();
  if (provider === "grok-cli" && (status === 403 || status === 200) && code === "permission-denied"
      && /^I['’]m sorry, I can['’]t help with that request\.?$/i.test(typeof error.error === "string"
        ? error.error.trim() : typeof error.message === "string" ? error.message.trim() : "")) {
    return { ...requestRefusal(), message: "Request blocked: the upstream service declined this prompt." };
  }
  if (provider === "qoder" && status !== 400) {
    let expired = rawCode === 105 || code === "105" || code === "login_expired";
    if (!expired && [401, 403, "401", "403"].includes(rawCode) && typeof error.message === "string" && error.message.length <= 8192) {
      try {
        const nested = JSON.parse(error.message);
        expired = nested?.code === 105 || nested?.code === "105";
      } catch { /* Non-JSON text is not an authentication decision. */ }
    }
    if (expired) return providerAccessDetails("credential_reauthentication", provider);
  }
  if (provider === "codex" && (status === 403 || status === 200) && error.type === "forbidden_error" &&
      /^this account only allows codex official clients\.?$/i.test(typeof error.message === "string" ? error.message.trim() : "")) return requestRefusal();
  if (status === 400 || code === "") return null;
  if (SUSPENDED.has(code)) return providerAccessDetails("account_suspended", provider);
  if (DEACTIVATED.has(code)) return providerAccessDetails("account_deactivated", provider);
  if (REVOKED.has(code)) return providerAccessDetails("credential_revoked", provider);
  return null;
}

// Grant rejections are an authentication boundary, not a request to try
// another identity. A transport failure is never evidence of revocation.
export function refreshAccessDecision(provider, result) {
  if (result?.providerAccessFailure) return providerAccessDetails(result.providerAccessFailure, provider);
  if (result?.error !== "unrecoverable_refresh_error") return null;
  const explicit = classifyProviderAccess(provider, 401, result);
  if (explicit) return explicit;
  if (["invalid_grant", "invalid_refresh_token", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused", "token_revoked"].includes(result.code)) {
    return providerAccessDetails("credential_reauthentication", provider);
  }
  return null;
}
