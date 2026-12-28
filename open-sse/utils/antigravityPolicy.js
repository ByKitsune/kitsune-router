import { ANTIGRAVITY_TOS_DENIAL, ERROR_TYPES, GOOGLE_QUOTA_RESET_HINTS, UPSTREAM_ACCOUNT_POLICY_DENIED, UPSTREAM_REQUEST_BLOCKED } from "../config/errorConfig.js";
import { googlePolicyDenial, googleRpcError } from "../services/googleEligibility.js";
import { ACCESS_DECISION } from "../services/providerAccess.js";

export function readAntigravityPolicyDenial(body, provider = "antigravity", status = 200) {
  const policy = googlePolicyDenial(provider, status, body);
  if (policy) {
    return {
      message: ANTIGRAVITY_TOS_DENIAL.reasons.has(policy.reason)
        ? ANTIGRAVITY_TOS_DENIAL.message : "Account authorization or verification is required.",
      status: "PERMISSION_DENIED",
      type: ERROR_TYPES[403].type,
      code: UPSTREAM_ACCOUNT_POLICY_DENIED, noReplay: true,
      providerAccessFailure: policy.reason, policyReason: policy.reason, [ACCESS_DECISION]: policy.reason,
    };
  }
  // These refusals concern the client, not account eligibility. They must not
  // replace a simultaneous terms/validation denial or create a credential lock.
  if (provider !== "antigravity" || (status !== 403 && status !== 200)) return null;
  const error = googleRpcError(body);
  if (!error || (error.code != null && error.code !== 403 && error.code !== 7)
      || (error.status != null && error.status !== "PERMISSION_DENIED")
      || (status === 200 && error.code == null && error.status == null) || !Array.isArray(error.details)) return null;
  const requestOnly = error.details.slice(0, GOOGLE_QUOTA_RESET_HINTS.maxDetails).some(detail =>
    detail?.["@type"] === GOOGLE_QUOTA_RESET_HINTS.errorInfoType && ANTIGRAVITY_TOS_DENIAL.domains.has(detail.domain)
    && (detail.reason === "AI_POLICY_REQUIRED" || detail.reason === "UNSUPPORTED_CLIENT"
      || detail.reason === "THIRD_PARTY_MODEL_ACCESS_RESTRICTED"
      || (detail.domain === "aicode.googleapis.com" && detail.metadata?.aicode_error_reason === "THIRD_PARTY_MODEL_ACCESS_RESTRICTED")));
  return requestOnly ? {
    message: "Request blocked: this client does not meet the service's access policy.",
    status: "PERMISSION_DENIED", type: ERROR_TYPES[403].type,
    code: UPSTREAM_REQUEST_BLOCKED, requestScoped: true,
  } : null;
}
