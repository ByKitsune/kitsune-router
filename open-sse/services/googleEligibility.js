// Pure Code Assist eligibility checks. Inputs must come from an authenticated
// server response for this exact credential or a trusted operator configuration.
// Never call this on arbitrary user messages, model output or client headers.
import { ANTIGRAVITY_TOS_DENIAL, GOOGLE_QUOTA_RESET_HINTS, GOOGLE_RPC_HTTP } from "../config/errorConfig.js";

const providers = new Set(["antigravity", "gemini-cli"]);
const codeAssistDomains = new Set([
  "cloudcode-pa.googleapis.com",
  "daily-cloudcode-pa.googleapis.com",
  "staging-cloudcode-pa.googleapis.com",
  "autopush-cloudcode-pa.googleapis.com",
]);
const accountSuspensions = new Set(["ACCOUNT_SUSPENDED", "ACCOUNT_DISABLED", "USER_SUSPENDED", "USER_DISABLED"]);

// Use only for a reason already derived from a trusted RPC. An enum string by
// itself, even in an upstream error message, is not proof of account policy.
export function isGoogleAccountPolicyReason(reason) {
  return ANTIGRAVITY_TOS_DENIAL.reasons.has(reason) || accountSuspensions.has(reason)
    || reason === "SECURITY_POLICY_VIOLATED" || reason === "VALIDATION_REQUIRED";
}

const knownReasons = new Set([
  "DASHER_USER", "INELIGIBLE_ACCOUNT", "NON_USER_ACCOUNT",
  "RESTRICTED_AGE", "RESTRICTED_NETWORK", "UNKNOWN_LOCATION",
  "UNSUPPORTED_LOCATION", "VALIDATION_REQUIRED",
]);

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const identifier = value => typeof value === "string" && value.trim() && !/[\u0000-\u001f\u007f]/.test(value)
  ? value.trim() : null;
export function normalizeCloudCodeProjectId(value) {
  const id = identifier(object(value) ? value.id : value);
  // A project ID or number, never a resource path, URL, JSON or a header.
  return id && /^[a-z0-9](?:[a-z0-9-]{0,126}[a-z0-9])?$/.test(id) ? id : null;
}
const tier = value => {
  const id = identifier(value);
  return id && /^[a-z0-9][a-z0-9_.:-]{0,127}$/i.test(id)
    && !/^(?:no_tier|unknown|(?:tier_)?unspecified)$/i.test(id) ? id : null;
};

// ProtoJSON permits either spelling. Null may stand for an absent field,
// but two different non-null values must never pick the more permissive one.
const ambiguous = Symbol("ambiguous Google field");
export function googleField(row, name, protoName) {
  const value = row?.[name];
  const alternate = row?.[protoName];
  if (value != null && alternate != null && value !== alternate) return ambiguous;
  return value ?? (alternate === undefined ? value : alternate);
}

// Shared by authenticated catalog admission and associated quota readings.
// Ambiguous or non-boolean visibility evidence cannot make a model public.
export function googleDescriptorVisible(row) {
  if (!object(row)) return false;
  const internal = googleField(row, "isInternal", "is_internal");
  const disabled = googleField(row, "isDisabled", "is_disabled");
  const available = googleField(row, "isAvailable", "is_available");
  const enabled = googleField(row, "isEnabled", "is_enabled");
  return (internal == null || internal === false) && (disabled == null || disabled === false)
    && (row.disabled == null || row.disabled === false) && (available == null || available === true)
    && (row.available == null || row.available === true) && (enabled == null || enabled === true)
    && (row.enabled == null || row.enabled === true);
}

// Both catalog and quota readers consume fetchAvailableModels. Never let
// duplicate list entries disagree about visibility or account exhaustion.
export function googleModelRows(data) {
  const models = data?.models;
  if (!models || typeof models !== "object") return null;
  const list = Array.isArray(models);
  const rows = list ? models.map(info => [
    info?.id ?? googleField(info, "modelId", "model_id") ?? info?.model ?? info?.name, info,
  ]) : Object.entries(models);
  const seen = list ? new Set() : null;
  for (const [id, info] of rows) {
    if (typeof id !== "string" || !id.trim() || !object(info) || seen?.has(id)) return null;
    seen?.add(id);
  }
  return rows;
}

// Only the selected registration can supply a project. Null means unbound;
// undefined means contradictory or malformed metadata, never a fallback.
export function googleProjectBinding(connection, data = connection?.providerSpecificData) {
  const direct = googleField(connection, "projectId", "project_id");
  const nested = googleField(data, "projectId", "project_id");
  if (direct == null && nested == null) return null;
  const project = normalizeCloudCodeProjectId(direct ?? nested);
  return project && (nested == null || normalizeCloudCodeProjectId(nested) === project) ? project : undefined;
}

// Only Cloud Code PA is supported here. Absence on a legacy registration is
// not an entitlement; a live provider check is still required. AICode and
// user-info scopes cannot substitute for Cloud Platform on this transport.
export function googleScopeFailure(scope) {
  if (scope == null) return null;
  if (typeof scope !== "string" || !/^[\x21\x23-\x5b\x5d-\x7e]+(?: [\x21\x23-\x5b\x5d-\x7e]+)*$/.test(scope)) {
    return "invalid_scope";
  }
  return scope.split(" ").includes("https://www.googleapis.com/auth/cloud-platform") ? null : "insufficient_scope";
}

export function incompleteGoogleMetadata(row) {
  return (row?.partial != null && row.partial !== false) || (row?.complete != null && row.complete !== true)
    || (row?.hasMore != null && row.hasMore !== false) || (row?.has_more != null && row.has_more !== false)
    || !!(row?.nextPageToken || row?.next_page_token || row?.nextCursor || row?.next_cursor);
}

const acceptedTos = row => googleField(row, "hasAcceptedTos", "has_accepted_tos");
const projectField = row => googleField(row, "cloudaicompanionProject", "cloudaicompanion_project");
const ineligibleTiers = row => googleField(row, "ineligibleTiers", "ineligible_tiers");
const currentTier = row => googleField(row, "currentTier", "current_tier");
const paidTier = row => googleField(row, "paidTier", "paid_tier");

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

// The HTTP body and a single streaming event can both be a batch of frames.
// Only inspect protocol envelope positions, never candidates, tool output,
// rejected values, arbitrary strings or the contents of error.details.
function frameError(frame) {
  if (!object(frame)) return null;
  if (object(frame.error)) return frame.error;
  if (frame.response?.status === "incomplete" || frame.type === "response.incomplete") return null;
  if (object(frame.response?.error)) return frame.response.error;
  if (object(frame.response?.data?.error)) return frame.response.data.error;
  if (GOOGLE_RPC_HTTP.has(frame.status) && !frame.candidates && !frame.choices) return frame;
  return null;
}

export function googleRpcError(body) {
  const data = object(body?.data) || Array.isArray(body?.data) ? body.data : body;
  if (!Array.isArray(data)) return frameError(data);
  for (const frame of data) {
    const error = frameError(frame);
    if (error) return error;
  }
  return null;
}

/**
 * Inspect a complete Google HTTP error or a structured JSON/SSE error envelope.
 * Returns null for ordinary authentication, quota, transport or ambiguous errors.
 * A null result alone does not establish authority to rotate credentials.
 */
export function googlePolicyDenial(provider, status, body) {
  if (!providers.has(provider) || (status != null && status !== 403 && status !== 200 && status !== 7)) return null;
  const frames = Array.isArray(body?.data) ? body.data : body;
  if (!Array.isArray(frames)) return policyForError(status, googleRpcError(body) ?? body);
  // Earlier non-policy errors must not hide a later explicit account refusal.
  // Reject a malformed batch as evidence for persistent account state.
  let denial = null;
  for (const frame of frames) {
    if (!object(frame) || (frame.error != null && !object(frame.error))
      || (frame.response?.error != null && !object(frame.response.error))
      || (frame.response?.data?.error != null && !object(frame.response.data.error))) return null;
    const policy = policyForError(status, frameError(frame));
    if (policy && (!denial || denial.state === "validation_required")) denial = policy;
  }
  return denial;
}

// Permission to use a service or project is not an account suspension. Keep
// these actionable diagnostics separate from persistent policy decisions.
export function googlePermissionReason(error) {
  if (!object(error) || !Array.isArray(error.details) || (error.code != null && error.code !== 403 && error.code !== 7)
    || (error.status != null && error.status !== "PERMISSION_DENIED")) return null;
  for (const detail of error.details.slice(0, GOOGLE_QUOTA_RESET_HINTS.maxDetails)) {
    if (detail?.["@type"] !== GOOGLE_QUOTA_RESET_HINTS.errorInfoType) continue;
    if (detail.reason === "ACCESS_TOKEN_SCOPE_INSUFFICIENT"
      && (detail.domain === "googleapis.com" || codeAssistDomains.has(detail.domain))) return "insufficient_scope";
    if (detail.reason === "SUBSCRIPTION_REQUIRED"
      && (detail.domain === "cloudaicompanion.googleapis.com" || codeAssistDomains.has(detail.domain))) return "subscription_required";
    if (detail.reason === "CONSUMER_INVALID" && detail.domain === "googleapis.com"
      && detail.metadata?.service === "cloudaicompanion.googleapis.com") return "project_access_denied";
  }
  return null;
}

function policyForError(status, error) {
  if (!object(error) || !Array.isArray(error.details)) return null;
  if (error.code != null && error.code !== 403 && error.code !== 7) return null;
  if (error.status != null && error.status !== "PERMISSION_DENIED") return null;
  if (status !== 403 && status !== 7 && error.code == null && error.status == null) return null;
  let validation = false;
  for (const detail of error.details.slice(0, GOOGLE_QUOTA_RESET_HINTS.maxDetails)) {
    if (detail?.["@type"] !== GOOGLE_QUOTA_RESET_HINTS.errorInfoType) continue;
    const { domain, reason } = detail;
    if (ANTIGRAVITY_TOS_DENIAL.domains.has(domain) && ANTIGRAVITY_TOS_DENIAL.reasons.has(reason)) {
      return restricted(reason);
    }
    if (accountSuspensions.has(reason) && codeAssistDomains.has(domain)) return restricted(reason);
    if (reason === "SECURITY_POLICY_VIOLATED" && (domain === "googleapis.com" || codeAssistDomains.has(domain))) {
      return restricted(reason);
    }
    if (reason === "VALIDATION_REQUIRED" && codeAssistDomains.has(domain)) validation = true;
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
  if (incompleteGoogleMetadata(info)) return result("unavailable", "invalid_response");
  const policy = googlePolicyDenial(provider, status, error) || googlePolicyDenial(provider, status, subscriptionInfo);
  if (policy) return policy;
  if (suspended === true || info?.suspended === true) return restricted("account_suspended");
  const paid = paidTier(info);
  const current = currentTier(info);
  const tierId = tier(paid?.id) || tier(current?.id);
  const required = identifier(requiredTierId);

  // The tier list describes specific ineligible offers. A denial for a
  // different offer does not revoke an existing, authorized subscription.
  const ineligible = ineligibleTiers(info);
  if (ineligible != null && !Array.isArray(ineligible)) return result("unavailable", "invalid_response");
  let denial;
  for (const row of ineligible || []) {
    const offered = googleField(row, "tierId", "tier_id");
    const reason = googleField(row, "reasonCode", "reason_code");
    if (!object(row) || (offered != null && !tier(offered)) || reason === ambiguous) {
      return result("unavailable", "invalid_response");
    }
    const id = tier(offered);
    if (tierId && !id) return result("unavailable", "invalid_response");
    if (tierId && id !== tierId && (!required || id !== required)) continue;
    if (reason === "VALIDATION_REQUIRED") return restricted(reason, tierId);
    if (!denial || denial === "ineligible_tier") denial = knownReasons.has(reason) ? reason : "ineligible_tier";
  }
  if (denial) return restricted(denial, tierId);
  for (const row of [info, current, paid]) {
    if (row == null) continue;
    const accepted = acceptedTos(row);
    if (accepted === false) return restricted("terms_not_accepted", tierId);
    if (!object(row) || (accepted != null && typeof accepted !== "boolean")) {
      return result("unavailable", "invalid_response");
    }
  }
  const rawProject = projectField(info);
  const bound = normalizeCloudCodeProjectId(rawProject);
  const configured = normalizeCloudCodeProjectId(projectId);
  if ((info?.suspended != null && typeof info.suspended !== "boolean")
    || (rawProject != null && !bound) || (projectId != null && !configured)) {
    return result("unavailable", "invalid_response");
  }
  if (unavailable || error || info?.error != null || info?.response?.error != null || googleRpcError(subscriptionInfo)
      || (status != null && status !== 200)) return result("unavailable", "lookup_unavailable");
  if (stale) return result("refresh_required", "tier_stale", tierId);
  if ((paid?.id != null && !tier(paid.id)) || (current?.id != null && !tier(current.id))) {
    return result("missing", "tier_missing");
  }
  if (!tierId) return result("missing", "tier_missing");
  if (requiredTierId != null && (!required || tierId !== required)) {
    return result("tier_mismatch", "tier_mismatch", tierId);
  }
  if (!bound && !configured) return result("missing", "project_missing", tierId);
  if (bound && configured && bound !== configured) return result("unavailable", "project_mismatch", tierId);
  return result("eligible", null, tierId);
}

function usableLoad(provider, data) {
  if (!providers.has(provider) || !object(data) || incompleteGoogleMetadata(data)
      || data.error != null || data.response?.error != null || data.response?.data?.error != null
      || (data.suspended != null && data.suspended !== false)
      || (acceptedTos(data) != null && acceptedTos(data) !== true)
      || googleRpcError(data) || googlePolicyDenial(provider, 200, data)) return false;
  const ineligible = ineligibleTiers(data);
  if (ineligible != null && !Array.isArray(ineligible)) return false;
  for (const current of [currentTier(data), paidTier(data)]) {
    if (current != null && (!object(current) || (current.id != null && !tier(current.id))
        || (acceptedTos(current) != null && acceptedTos(current) !== true))) return false;
  }
  return true;
}

/** A returned project is a binding only. Older responses omit tier IDs.
 * The binding alone must never satisfy an explicit tier requirement. */
export function googleLoadedProject(provider, data) {
  if (!usableLoad(provider, data)) return null;
  const id = normalizeCloudCodeProjectId(projectField(data));
  if (!id) return null;
  const decision = assessGoogleEligibility({ provider, subscriptionInfo: data });
  return decision.eligible || decision.reason === "tier_missing" ? id : null;
}

/** Returns a server-offered onboarding ID, never a locally chosen substitute. */
export function googleOnboardingTier(provider, data) {
  const allowed = googleField(data, "allowedTiers", "allowed_tiers");
  if (!usableLoad(provider, data) || currentTier(data) != null || paidTier(data) != null
      || (projectField(data) != null && projectField(data) !== "")
      || ineligibleTiers(data)?.length || !Array.isArray(allowed)) return null;
  const seen = new Set();
  let selected = null;
  for (const option of allowed) {
    const isDefault = googleField(option, "isDefault", "is_default");
    if (!object(option) || (isDefault !== undefined && typeof isDefault !== "boolean")) return null;
    const id = tier(option.id);
    if (!id || seen.has(id)) return null;
    seen.add(id);
    if (isDefault === true) {
      // The gateway does not supply a user-selected Cloud project or accept
      // terms on the user's behalf. Those steps require provider-side setup.
      const customProject = googleField(option, "userDefinedCloudaicompanionProject", "user_defined_cloudaicompanion_project");
      if (selected || (acceptedTos(option) !== undefined && acceptedTos(option) !== true)
          || (customProject != null && customProject !== false)) return null;
      selected = id;
    }
  }
  return selected;
}
