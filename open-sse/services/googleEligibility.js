// Pure Code Assist eligibility checks. Inputs must come from an authenticated
// server response for this exact credential or a trusted operator configuration.
// Never call this on arbitrary user messages, model output or client headers.
import { ANTIGRAVITY_TOS_DENIAL, GOOGLE_QUOTA_RESET_HINTS } from "../config/errorConfig.js";

const providers = new Set(["antigravity", "gemini-cli"]);
const codeAssistDomains = new Set([
  "cloudcode-pa.googleapis.com",
  "daily-cloudcode-pa.googleapis.com",
  "staging-cloudcode-pa.googleapis.com",
  "autopush-cloudcode-pa.googleapis.com",
]);
const knownReasons = new Set([
  "DASHER_USER", "INELIGIBLE_ACCOUNT", "NON_USER_ACCOUNT",
  "RESTRICTED_AGE", "RESTRICTED_NETWORK", "UNKNOWN_LOCATION",
  "UNSUPPORTED_LOCATION", "VALIDATION_REQUIRED",
]);

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const identifier = value => typeof value === "string" && value.trim() && !/[\u0000-\u001f\u007f]/.test(value)
  ? value.trim() : null;
const project = value => {
  const id = identifier(object(value) ? value.id : value);
  return id && !/\s/.test(id) ? id : null;
};
const tier = value => {
  const id = identifier(value);
  return id && !/\s/.test(id) && id.toLowerCase() !== "no_tier" ? id : null;
};

function result(state, reason, tierId = null) {
  const eligible = state === "eligible";
  const denied = ["restricted", "validation_required", "tier_mismatch"].includes(state);
  return {
    eligible, state, tierId, reason,
    // This check never grants authority to retry on a different identity.
    shouldFallback: false,
    httpStatus: eligible ? 200 : denied ? 403 : 503,
  };
}

function restricted(reason, tierId = null) {
  return result(reason === "VALIDATION_REQUIRED" ? "validation_required" : "restricted", reason, tierId);
}

/**
 * Inspect a complete Google HTTP error or a structured JSON/SSE error envelope.
 * Returns null for ordinary authentication, quota, transport or ambiguous errors.
 * A null result alone does not establish authority to rotate credentials.
 */
export function googlePolicyDenial(provider, status, body) {
  if (!providers.has(provider) || !object(body)) return null;
  if (status != null && status !== 403 && status !== 200 && status !== 7) return null;
  const data = object(body.data) ? body.data : body;
  const candidates = [data.error, data.response?.error, data.response?.data?.error];
  // Also accept the error object directly when supplied by a bounded parser.
  if (Array.isArray(data.details)) candidates.push(data);
  let validation = false;
  for (const error of candidates) {
    if (!object(error) || !Array.isArray(error.details)) continue;
    if (error.code != null && error.code !== 403 && error.code !== 7) continue;
    if (error.status != null && error.status !== "PERMISSION_DENIED") continue;
    if (status !== 403 && status !== 7 && error.code == null && error.status == null) continue;
    for (const detail of error.details.slice(0, GOOGLE_QUOTA_RESET_HINTS.maxDetails)) {
      if (detail?.["@type"] !== GOOGLE_QUOTA_RESET_HINTS.errorInfoType) continue;
      const { domain, reason } = detail;
      if (ANTIGRAVITY_TOS_DENIAL.domains.has(domain) && ANTIGRAVITY_TOS_DENIAL.reasons.has(reason)) {
        return restricted(reason);
      }
      if (reason === "SECURITY_POLICY_VIOLATED" && (domain === "googleapis.com" || codeAssistDomains.has(domain))) {
        return restricted(reason);
      }
      if (reason === "VALIDATION_REQUIRED" && codeAssistDomains.has(domain)) validation = true;
    }
  }
  return validation ? restricted("VALIDATION_REQUIRED") : null;
}

/**
 * Evaluate a specific Code Assist identity. requiredTierId is an explicit
 * expectation supplied by the operator, never inferred from a model name.
 * stale/unavailable come from the caller's account-bound cache and refresh.
 * suspended is optional trusted Directory User evidence, separate from the
 * loadCodeAssist response. Never forward the response or any validation links.
 */
export function assessGoogleEligibility({
  provider, subscriptionInfo, requiredTierId, projectId, stale = false,
  unavailable = false, status, error, suspended = false,
} = {}) {
  if (!providers.has(provider)) return result("unavailable", "unsupported_provider");
  const info = object(subscriptionInfo) ? subscriptionInfo : null;
  const policy = googlePolicyDenial(provider, status, error) || googlePolicyDenial(provider, status, info);
  if (policy) return policy;
  if (suspended === true || info?.suspended === true) return restricted("account_suspended");
  const paid = info?.paidTier;
  const current = info?.currentTier;
  const tierId = tier(paid?.id) || tier(current?.id);
  const required = identifier(requiredTierId);

  // The tier list describes specific ineligible offers. A denial for a
  // different offer does not revoke an existing, authorized subscription.
  if (Array.isArray(info?.ineligibleTiers)) {
    const denied = info.ineligibleTiers.filter(row => {
      if (!object(row)) return false;
      const id = identifier(row.tierId);
      return !tierId || id === tierId || (required && id === required);
    });
    if (denied.length) {
      const reason = denied.find(t => t.reasonCode === "VALIDATION_REQUIRED")?.reasonCode
        || denied.find(t => knownReasons.has(t.reasonCode))?.reasonCode
        || "ineligible_tier";
      return restricted(reason, tierId);
    }
  }
  if (info?.hasAcceptedTos === false || current?.hasAcceptedTos === false || paid?.hasAcceptedTos === false) {
    return restricted("terms_not_accepted", tierId);
  }
  if ((info?.ineligibleTiers != null && (!Array.isArray(info.ineligibleTiers) || !info.ineligibleTiers.every(object)))
      || [current, paid].some(value => value != null && (!object(value)
        || (value.hasAcceptedTos != null && typeof value.hasAcceptedTos !== "boolean")))) {
    return result("unavailable", "invalid_response");
  }
  if (unavailable || error || info?.error || info?.response?.error
      || (status != null && status !== 200)) return result("unavailable", "lookup_unavailable");
  if (stale) return result("refresh_required", "tier_stale", tierId);
  if ((paid?.id != null && !tier(paid.id)) || (current?.id != null && !tier(current.id))) {
    return result("missing", "tier_missing");
  }
  if (!tierId) return result("missing", "tier_missing");
  if (requiredTierId != null && (!required || tierId !== required)) {
    return result("tier_mismatch", "tier_mismatch", tierId);
  }
  const bound = project(info?.cloudaicompanionProject);
  const configured = project(projectId);
  if (!bound && !configured) return result("missing", "project_missing", tierId);
  if (bound && configured && bound !== configured) return result("unavailable", "project_mismatch", tierId);
  return result("eligible", null, tierId);
}

function usableLoad(provider, data) {
  if (!providers.has(provider) || !object(data) || data.error != null || data.response?.error != null
      || data.suspended === true || data.hasAcceptedTos === false || googlePolicyDenial(provider, 200, data)) return false;
  if (data.ineligibleTiers != null && !Array.isArray(data.ineligibleTiers)) return false;
  for (const current of [data.currentTier, data.paidTier]) {
    if (current != null && (!object(current) || (current.id != null && !tier(current.id))
        || (current.hasAcceptedTos != null && current.hasAcceptedTos !== true))) return false;
  }
  return true;
}

/** A returned project is a binding only. Older responses omit tier IDs.
 * The binding alone must never satisfy an explicit tier requirement. */
export function googleLoadedProject(provider, data) {
  if (!usableLoad(provider, data)) return null;
  const id = project(data.cloudaicompanionProject);
  if (!id) return null;
  const decision = assessGoogleEligibility({ provider, subscriptionInfo: data });
  return decision.eligible || decision.reason === "tier_missing" ? id : null;
}

/** Returns a server-offered onboarding ID, never a locally chosen substitute. */
export function googleOnboardingTier(provider, data) {
  if (!usableLoad(provider, data) || data.currentTier != null || data.paidTier != null
      || (data.cloudaicompanionProject != null && data.cloudaicompanionProject !== "")
      || data.ineligibleTiers?.length || !Array.isArray(data.allowedTiers)) return null;
  const seen = new Set();
  let selected = null;
  for (const option of data.allowedTiers) {
    if (!object(option) || (option.isDefault !== undefined && typeof option.isDefault !== "boolean")) return null;
    const id = tier(option.id);
    if (!id || seen.has(id)) return null;
    seen.add(id);
    if (option.isDefault === true) {
      // The gateway does not supply a user-selected Cloud project or accept
      // terms on the user's behalf. Those steps require provider-side setup.
      if (selected || (option.hasAcceptedTos !== undefined && option.hasAcceptedTos !== true)
          || (option.userDefinedCloudaicompanionProject != null && option.userDefinedCloudaicompanionProject !== false)) return null;
      selected = id;
    }
  }
  return selected;
}
