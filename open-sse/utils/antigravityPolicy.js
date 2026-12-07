import { ANTIGRAVITY_TOS_DENIAL, ERROR_TYPES, GOOGLE_QUOTA_RESET_HINTS, UPSTREAM_ACCOUNT_POLICY_DENIED } from "../config/errorConfig.js";

export function readAntigravityPolicyDenial(body) {
  const data = body?.data && typeof body.data === "object" ? body.data : body;
  const policyDenied = [data?.error, data?.response?.error].some(error =>
    (error?.code == null || error.code === 403 || error.code === 7) &&
    (error?.status == null || error.status === "PERMISSION_DENIED") &&
    Array.isArray(error?.details) && error.details.slice(0, GOOGLE_QUOTA_RESET_HINTS.maxDetails).some(detail =>
      detail?.["@type"] === GOOGLE_QUOTA_RESET_HINTS.errorInfoType &&
      ANTIGRAVITY_TOS_DENIAL.domains.has(detail.domain) && ANTIGRAVITY_TOS_DENIAL.reasons.has(detail.reason)));
  if (!policyDenied) return null;
  return {
    message: ANTIGRAVITY_TOS_DENIAL.message,
    status: "PERMISSION_DENIED",
    type: ERROR_TYPES[403].type,
    code: UPSTREAM_ACCOUNT_POLICY_DENIED,
  };
}
