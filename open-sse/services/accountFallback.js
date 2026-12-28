import {
  ERROR_RULES, ERROR_TYPES, CLIENT_REFUSAL_TEXTS, BACKOFF_CONFIG, TRANSIENT_COOLDOWN_MS, MAX_RATE_LIMIT_COOLDOWN_MS,
  FALLBACK_SCOPE, NON_RETRYABLE_ROUTER_CODES, REQUEST_SAFETY_ERROR_CODES, GROQ_REQUEST_TOKEN_BUDGET_CODE,
  CODEX_SUBSCRIPTION_SHARING_QUOTA_CODE, CONTEXT_OVERFLOW, REQUEST_REFUSAL_CODES, REQUEST_REFUSAL_PATTERN,
} from "../config/errorConfig.js";
import { getModelUpstreamId, getModelQuotaFamily, PROVIDER_ID_TO_ALIAS } from "../config/providerModels.js";
import { CODEX_REVIEW_SUFFIX } from "../providers/models/helpers.js";
import { stripThinkingSuffix } from "../translator/concerns/thinkingUnified.js";
import { googleRpcError } from "./googleEligibility.js";
import { parseHttpDate, parseQuotaTimestamp } from "../utils/quotaTimestamp.js";
import { hasExplicitVeto, retryVetoed } from "../config/accountTransport.js";

const QUOTA_CODES = new Set(["rate_limit", "rate_limit_exceeded", "quota_exceeded", "quota_exhausted", "insufficient_quota", "usage_limit_reached", "resource_exhausted", "too_many_requests", CODEX_SUBSCRIPTION_SHARING_QUOTA_CODE]);
const QUOTA_TYPES = new Set(["rate_limit_error", "quota_error", "resource_exhausted"]);
const BILLING_CODES = new Set(["insufficient_credits", "insufficient_credit", "insufficient_balance", "insufficient_funds", "credit_balance_exhausted", "balance_zero", "payment_required"]);
const REQUEST_VALIDATION_CODES = new Set([...REQUEST_SAFETY_ERROR_CODES, "invalid_parameter", "invalid_value", "invalid_argument", "invalid_role", "invalid_type", "invalid_enum", "missing_parameter", "validation_error", "malformed_request", "unsupported_parameter", "invalid_thinking_budget", "invalid_output_budget", "context_length_exceeded", "context_window_exceeded"]);
const DESTINATION_VALIDATION_CODES = new Set(["unsupported_parameter", "context_length_exceeded", "context_window_exceeded", "model_not_found", "request_rate_limited", GROQ_REQUEST_TOKEN_BUDGET_CODE]);

function unquotedDiagnostic(message) {
  // A clipped quotation is still rejected input. Apostrophes in contractions
  // such as "You've reached..." are not opening delimiters.
  return message.replace(/"(?:\\[\s\S]|[^"\\])*(?:"|\\?$)|(?<![\p{L}\p{N}])'(?:\\[\s\S]|[^'\\])*(?:'|\\?$)|`(?:\\[\s\S]|[^`\\])*(?:`|\\?$)|“[^”]*(?:”|$)|‘[^’]*(?:’|$)/gu, " ");
}

const INVALID_MODEL_IDS = new Set(["INVALID_MODEL_ID", "invalid_model_id"]);
const INVALID_MODEL_MESSAGE = /^invalid model(?: id)?(?:\. please select a different model to continue)?(?:\.|\.\.\.)?$/i;
const LOW_CREDIT_MESSAGE = /^(?:usage credits too low|(?:your )?credit balance is too low(?: to access the anthropic api(?:\. please go to plans & billing to upgrade or purchase credits)?)?)\.?$/i;

// These two native 400s have different scopes. Match only the complete error,
// before redaction could clip contradictory parameters or policy diagnostics.
export function classifySpecificBadRequest(body) {
  const wrapped = body?.error != null;
  if (wrapped && ((body.type != null && body.type !== "error")
    || Object.keys(body).some(key => !["type", "error", "request_id"].includes(key)))) return null;
  const error = wrapped ? body.error : body;
  const message = typeof error === "string" ? error.trim() : typeof error?.message === "string" ? error.message.trim() : "";
  if (typeof error !== "string" && (!error || typeof error !== "object" || Array.isArray(error)
    || (error.type != null && error.type !== "invalid_request_error")
    || Object.keys(error).some(key => !["type", "code", "message", "reason", "request_id"].includes(key) && error[key] != null))) return null;
  if (INVALID_MODEL_IDS.has(error.code) || INVALID_MODEL_IDS.has(error.reason)) {
    if ((error.code != null && !INVALID_MODEL_IDS.has(error.code)) || (error.reason != null && !INVALID_MODEL_IDS.has(error.reason))
      || (error.message != null && !INVALID_MODEL_MESSAGE.test(message))) return null;
    return ERROR_TYPES[404];
  }
  return error.code == null && error.reason == null && LOW_CREDIT_MESSAGE.test(message) ? ERROR_TYPES[402] : null;
}

function errorEvidence(value, diagnostics, status) {
  let source = value;
  if (typeof value === "string" && /^\s*(?:upstream error:\s*|\[\d{3}\]:\s*)?(?:\{|\[\s*[{"])/i.test(value)) {
    // Never scan an unrecognized/partial JSON document as prose: it may
    // contain an entire rejected request, headers, or unrelated tool output.
    source = null;
    if (value.length <= 8192) {
      try { source = JSON.parse(value.replace(/^\s*(?:upstream error|\[\d{3}\]):\s*/i, "")); } catch { /* incomplete */ }
    }
  }
  const veto = hasExplicitVeto(source);
  // Core supplies its own diagnostics from the bounded, original document.
  // Direct fallback callers can also supply that document themselves.
  if (diagnostics == null && status === 400) diagnostics = classifySpecificBadRequest(source);
  diagnostics ??= {};
  if (source && typeof source === "object") source = googleRpcError(source) || source;
  const scalar = value => typeof value === "string" ? value.trim().toLowerCase() : "";
  const rawCode = diagnostics.code ?? source?.code ?? source?.error_code;
  return {
    message: typeof source?.message === "string" ? source.message : typeof source?.detail === "string" ? source.detail
      : typeof source?.error === "string" ? source.error : typeof source === "string" ? source : "",
    code: scalar(rawCode),
    hasCode: rawCode != null && rawCode !== "",
    type: scalar(diagnostics.type ?? source?.type ?? source?.status),
    details: source?.details,
    requestScoped: diagnostics.requestScoped === true || source?.requestScoped === true,
    noReplay: veto || hasExplicitVeto(diagnostics) || source?.noReplay === true,
  };
}

// Substrings (lowercase) identifying account-state denials that fail every
// model on a connection identically. Mirrors the terminal ERROR_RULES
// entries; auth.js uses this to widen the lock to the whole credential.
export const ACCOUNT_STATE_DENIAL_TEXTS = [
  "real-name verified",
  "real-name verification",
  "bind your alibaba cloud account",
];

export function isAccountStateDenial(status, errorText) {
  if (Number(status) !== 403) return false;
  const text = unquotedDiagnostic(errorEvidence(errorText).message).toLowerCase();
  return ACCOUNT_STATE_DENIAL_TEXTS.some((needle) => text.includes(needle));
}

// Google AI Ultra monthly allowance exhaustion (router-for-me/CLIProxyAPI#9104):
// a single account-wide pool whose 429 body names no reset time. Provider
// gating lives in auth.js; this only recognizes the message shapes.
export function isGoogleMonthlyAllowanceDenial(status, errorText) {
  if (Number(status) !== 429) return false;
  const text = unquotedDiagnostic(errorEvidence(errorText).message).toLowerCase();
  return text.includes("monthly google ai ultra allowance") ||
    (text.includes("google ai ultra") && text.includes("wait for it to reset"));
}

// A specific server, quota, billing or credential diagnostic always outranks
// matching prose. Never scan a rejected parameter or nested tool output.
const GENERIC_REQUEST_TYPES = new Set(["", "error", "response.failed", "invalid_request", "invalid_request_error",
  "invalid_argument", "bad_request", "bad_request_error", "permission_error", "permission_denied", "forbidden_error"]);
function refusalEvidence(evidence) {
  if (evidence.hasCode) return REQUEST_REFUSAL_CODES.has(evidence.code);
  return GENERIC_REQUEST_TYPES.has(evidence.type) && REQUEST_REFUSAL_PATTERN.test(evidence.message.trimStart());
}

export function isRequestRefusal(errorText, diagnostics = {}) {
  return refusalEvidence(errorEvidence(errorText, diagnostics));
}

export function isRequestValidationError(status, errorText, diagnostics) {
  return validationEvidence(Number(status), errorEvidence(errorText, diagnostics, Number(status)));
}

function isNativeContextOverflow(status, { message, type, code }) {
  if (status !== 400 || (type && type !== "invalid_request_error")) return false;
  const text = message.trim();
  if (code === "quota_limit_reached") return type === "invalid_request_error" && CONTEXT_OVERFLOW.inputLimit.test(text);
  if (code && code !== "bad_request" && code !== "invalid_request_error") return false;
  if (CONTEXT_OVERFLOW.exceeded.test(text)) return true;
  const match = CONTEXT_OVERFLOW.counted.exec(text);
  if (!match) return false;
  const requested = Number(match[1]);
  const limit = Number(match[2]);
  return Number.isSafeInteger(requested) && Number.isSafeInteger(limit) && limit > 0 && requested > limit;
}

function validationEvidence(status, evidence, unquoted) {
  // The HTTP/stream boundary classifies untyped prose once, while it still
  // has the complete error. A later health notification can contain only
  // the message of a typed server failure. Never reinterpret that as a refusal.
  if (evidence.requestScoped || evidence.code === "client_not_allowed" || REQUEST_REFUSAL_CODES.has(evidence.code)) return true;
  if (status === 429 && evidence.code === "request_rate_limited") return true;
  if (status === 403) {
    const text = unquoted ?? unquotedDiagnostic(evidence.message).toLowerCase();
    return /^(?:\[403\]:\s*)?error code:\s*1010$/i.test(evidence.message.trim())
      || CLIENT_REFUSAL_TEXTS.some(phrase => text.includes(phrase));
  }
  if ((status === 400 || status === 401) && evidence.code === "model_not_found" && evidence.type === "invalid_request_error") return true;
  if (status === 413) return evidence.code === GROQ_REQUEST_TOKEN_BUDGET_CODE;
  if (status !== 400 && status !== 422) return false;
  if (REQUEST_VALIDATION_CODES.has(evidence.code) || evidence.type === "invalid_argument" || isNativeContextOverflow(status, evidence)) return true;
  const message = unquoted ?? unquotedDiagnostic(evidence.message);
  return /\b(?:invalid|unsupported|unknown|unrecognized|unexpected|missing|malformed)\s+(?:(?:request|input|body)\s+)?(?:role|parameter|param|field|value|argument|property|enum|messages?|json)\b|\b(?:role|parameter|param|field|argument|property|enum|messages?)\s+(?:is |was )?(?:invalid|unsupported|unknown|not allowed|not supported|must\b)|\b(?:improperly formed request|expected one of|received value)\b/i.test(message);
}

export function classifyAvailabilityError(status, errorText, diagnostics) {
  const statusCode = Number(status);
  const evidence = errorEvidence(errorText, diagnostics, statusCode);
  const text = unquotedDiagnostic(evidence.message).toLowerCase();
  if (validationEvidence(statusCode, evidence, text)) return { statusCode, kind: null };
  return availabilityEvidence(statusCode, evidence, text);
}

function availabilityEvidence(statusCode, evidence, text) {
  if (statusCode === 401 || statusCode === 410 || statusCode === 499 || NON_RETRYABLE_ROUTER_CODES.has(evidence.code)
      || (statusCode === 403 && (evidence.type === "permission_denied" || (evidence.noReplay && evidence.type !== "quota_error")))) return { statusCode, kind: null };
  if (statusCode === 402 || BILLING_CODES.has(evidence.code) || evidence.type === "billing_error" || /\binsufficient (?:credits?|balance|funds)\b|\b(?:credit|balance) (?:exhausted|zero)\b|balance is at \$0|余额不足|请充值/.test(text)) {
    return { statusCode: 503, kind: "billing", code: "insufficient_credits" };
  }
  if (statusCode === 429 || QUOTA_CODES.has(evidence.code) || QUOTA_TYPES.has(evidence.type) || /\brate[- ]limit (?:exceeded|reached|hit)\b|\brate[- ]limited\b|\btoo many requests\b|\bquota (?:has been |is )?(?:exceeded|exhausted)\b|\bresource exhausted\b|\b(?:usage|plan|subscription) limit(?: for (?:your |the )?plan)? (?:has been |was )?(?:reached|exceeded|exhausted)\b|\b(?:reached|exceeded|exhausted) (?:your |the )?(?:\w+ )?(?:usage|plan|subscription) limit\b/.test(text)) {
    return { statusCode: 429, kind: "quota", code: "rate_limit_exceeded" };
  }
  if (statusCode >= 500 && /overload|(?:service|server|upstream|temporarily).{0,40}(?:at capacity|capacity exhausted|capacity unavailable)|model is unavailable/.test(text)) {
    return { statusCode: 503, kind: "capacity", code: "service_unavailable" };
  }
  return { statusCode, kind: null };
}

export function retryAfterDateMs(value, now = Date.now()) {
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const seconds = Number(text);
    const ms = now + Math.ceil(seconds * 1000);
    // A finite number can still be outside the ECMAScript Date range.
    // Reject it before a caller turns it into an ISO deadline.
    return seconds > 0 && ms > now && ms <= 8.64e15 ? ms : null;
  }
  const ms = /^\d{4}-/.test(text) ? parseQuotaTimestamp(text.toUpperCase()) : parseHttpDate(text, now);
  return Number.isFinite(ms) && ms > now ? ms : null;
}

/**
 * Calculate exponential backoff cooldown for rate limits (429)
 * The configured ladder applies only when there is no upstream reset hint.
 * @param {number} backoffLevel - Current backoff level
 * @returns {number} Cooldown in milliseconds
 */
export function getQuotaCooldown(backoffLevel = 0) {
  const level = Math.max(0, backoffLevel - 1);
  const cooldown = BACKOFF_CONFIG.base * Math.pow(2, level);
  return Math.min(cooldown, BACKOFF_CONFIG.max);
}

/**
 * Best-effort extraction of a precise rate-limit reset time from common
 * provider error shapes. Handles GLM/Z.AI "reset at" datetime, "retry in N"
 * relative phrases, and standard Retry-After header (seconds or HTTP-date).
 * Returns epoch ms or null.
 * Ported from PR #3612 (generic parser for provider-reported reset times).
 * @param {Response|null} response - Fetch response (for Retry-After header)
 * @param {string} message - Error message text
 * @returns {number|null} Epoch ms when rate limit resets, or null
 */
export function extractResetsAtMs(response, message, now = Date.now()) {
  const header = response?.headers?.get?.("retry-after");
  const headerReset = retryAfterDateMs(header, now);
  if (headerReset) return headerReset;
  const millis = response?.headers?.get?.("retry-after-ms")?.trim();
  if (millis && /^\d+$/.test(millis)) {
    const ms = Number(millis);
    const deadline = now + ms;
    if (ms > 0 && deadline <= 8.64e15) return deadline;
  }
  if (!message) return null;
  const text = unquotedDiagnostic(errorEvidence(message).message);
  const resetAt = text.match(/\bresets? at\s+(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:\d{2})?(?![\w:+-]|\.\d)/i);
  if (resetAt) {
    const ms = parseQuotaTimestamp(`${resetAt[1]}T${resetAt[2]}${resetAt[3]?.toUpperCase() || "Z"}`);
    if (Number.isFinite(ms) && ms > now) return ms;
  }
  // Daily limits often only name a UTC time-of-day ("Resets at 00:00 UTC").
  // Without a date this fell through to the 5-minute backoff cap and was
  // re-probed all day (decolua/9router#6085). Use the next UTC occurrence.
  const timeOfDay = text.match(/resets?(?: at)?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*UTC\b/i);
  if (timeOfDay) {
    const [hours, minutes, seconds] = [Number(timeOfDay[1]), Number(timeOfDay[2]), Number(timeOfDay[3] || 0)];
    if (hours <= 23 && minutes <= 59 && seconds <= 59) {
      const today = new Date(now);
      let ms = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), hours, minutes, seconds);
      if (ms <= now) ms += 24 * 60 * 60 * 1000;
      return ms;
    }
  }
  const start = /\b(?:retry|try again|resets?)\s+(?:after|in)\s+(?=\d)/i.exec(text);
  if (!start) return null;
  // Consume complete units; "350ms" is neither 350 minutes nor a prefix of
  // an arbitrary word. Never turn a malformed compound unit into a short wait.
  const unit = /\s*(\d+(?:\.\d+)?)\s*(milliseconds?|ms|hours?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z_])/iy;
  unit.lastIndex = start.index + start[0].length;
  let duration = 0;
  do {
    const match = unit.exec(text);
    if (!match) return null;
    const name = match[2].toLowerCase();
    const scale = name === "ms" || name.startsWith("milli") ? 1 : name[0] === "h" ? 3600000 : name[0] === "m" ? 60000 : 1000;
    duration += Number(match[1]) * scale;
  } while (/^\s*\d/.test(text.slice(unit.lastIndex)));
  const ms = now + Math.ceil(duration);
  return duration > 0 && ms <= 8.64e15 ? ms : null;
}

/**
 * Permanent OAuth/org-policy denial substrings (lowercase). Mirrors the
 * terminal ERROR_RULES entries above: a server-side policy decision that
 * token refresh can never heal (Anthropic `oauth_not_allowed_for_organization`,
 * Claude Code `oauth_org_not_allowed`). Matched against the lowercased
 * error text; deliberately specific so ordinary quota/permission 403s
 * keep their transient handling.
 */
export const PERMANENT_AUTH_DENIAL_TEXTS = [
  "oauth_not_allowed",
  "oauth_org_not_allowed",
  "oauth authentication is currently not allowed",
  "organization has disabled",
];

/**
 * Revoked / invalidated OAuth credential substrings (lowercase).
 *
 * Deliberately SEPARATE from PERMANENT_AUTH_DENIAL_TEXTS. An org-policy denial
 * provably cannot be healed by refreshing (the policy is server-side), so that
 * path skips refresh entirely. A revoked token is different: the provider
 * rejected this credential, but a still-valid refresh token may legitimately
 * mint a working access token, and providers also emit these codes when only
 * the access token was invalidated. Skipping refresh here would lock a
 * recoverable account for an hour — a worse failure than the retry storm we
 * are fixing. So these codes keep the normal refresh attempt (one bounded HTTP
 * call, which fails fast with `invalid_grant` when truly dead) and only change
 * the COOLDOWN once the retry also fails.
 *
 * Production evidence (0.9.7, journal): Codex returned
 * `{"code":"token_revoked","message":"Encountered invalidated oauth token for
 * user"}` 31 times across 8h, retrying one account 16 times and another 15
 * times, because the text matched no rule and fell through to the generic 401
 * rule (2 min cooldown, forever).
 */
export const REVOKED_CREDENTIAL_TEXTS = [
  "token_revoked",
  "token revoked",
  "token has been revoked",
  "revoked token",
  "invalidated oauth token",
  "invalidated token",
  "credentials revoked",
  "refresh token has been revoked",
  "refresh_token_reused",
];

function hasAuthEvidence(errorText, patterns) {
  const { message, code, details } = errorEvidence(errorText);
  const text = unquotedDiagnostic(message).toLowerCase();
  const matchesCode = value => typeof value === "string" && (patterns.includes(value)
    || (patterns === PERMANENT_AUTH_DENIAL_TEXTS && value === "oauth_not_allowed_for_organization"));
  return matchesCode(code) || patterns.some(pattern => text.includes(pattern))
    || matchesCode(details?.error_code)
    || (Array.isArray(details) && details.slice(0, 32).some(detail => matchesCode(detail?.error_code)));
}

/**
 * True when an upstream 401/403 carries a permanent org-policy denial.
 * Callers must skip token refresh AND retry for these — refreshing a
 * denied credential only burns rate-limit budget and locks every sibling
 * account in turn (retry storm).
 * @param {number} status - HTTP status code
 * @param {string} errorText - Error message text (any shape)
 * @returns {boolean}
 */
export function isPermanentAuthDenial(status, errorText) {
  if (status !== 401 && status !== 403) return false;
  if (!errorText) return false;
  return hasAuthEvidence(errorText, PERMANENT_AUTH_DENIAL_TEXTS);
}

/**
 * True when an upstream error reports a revoked/invalidated credential.
 * These get the long revocation cooldown and the `needs_reauth` status (the
 * operator must re-auth if a refresh attempt also fails), but they still get
 * one refresh attempt first — see REVOKED_CREDENTIAL_TEXTS.
 * @param {number} status - HTTP status code
 * @param {string} errorText - Error message text (any shape)
 * @returns {boolean}
 */
export function isRevokedCredentialError(status, errorText) {
  if (status !== 401 && status !== 403) return false;
  if (!errorText) return false;
  return hasAuthEvidence(errorText, REVOKED_CREDENTIAL_TEXTS);
}

/**
 * True when the credential needs operator action (re-auth) rather than an
 * automatic cooldown: either a server-side org-policy denial or a revoked
 * token. Drives the `needs_reauth` connection status so the dashboard stops
 * rendering a dead account as a temporary cooldown.
 * @param {number} status
 * @param {string} errorText
 * @returns {boolean}
 */
export function needsOperatorReauth(status, errorText) {
  return isPermanentAuthDenial(status, errorText) || isRevokedCredentialError(status, errorText);
}

/**
 * Check if error should trigger account fallback (switch to next account)
 * Config-driven: matches ERROR_RULES top-to-bottom (text rules first, then status)
 * @param {number} status - HTTP status code
 * @param {string} errorText - Error message text
 * @param {number} backoffLevel - Current backoff level for exponential backoff
 * @param {Response|null} [response] - Optional fetch Response for Retry-After header parsing (PR #3612)
 * @param {"account"|"combo"} [scope] - Retry accounts or advance across different models
 * @returns {{ shouldFallback: boolean, cooldownMs: number, newBackoffLevel?: number, resetsAtMs?: number }}
 */
export function checkFallbackError(status, errorText, backoffLevel = 0, response = null, scope = FALLBACK_SCOPE.ACCOUNT) {
  status = Number(status);
  const evidence = errorEvidence(errorText, undefined, status);
  const lowerError = unquotedDiagnostic(evidence.message).toLowerCase();
  if (evidence.noReplay || NON_RETRYABLE_ROUTER_CODES.has(evidence.code) || retryVetoed(response)) return { shouldFallback: false, cooldownMs: 0 };

  // Cancellation is terminal; Google's typed ABORTED quota status is not a
  // client disconnect merely because its name contains "aborted".
  if (Number(status) === 499 || /client_aborted|aborterror|^(?:error:\s*)?aborted\s*$|\b(?:client|request|operation)(?: was)? aborted\b/.test(lowerError)) {
    return { shouldFallback: false, cooldownMs: 0 };
  }

  if (validationEvidence(status, evidence, lowerError)) {
    const destination = scope === FALLBACK_SCOPE.COMBO && (DESTINATION_VALIDATION_CODES.has(evidence.code)
      || (!evidence.requestScoped && isNativeContextOverflow(status, evidence)));
    return { shouldFallback: destination, cooldownMs: 0 };
  }
  const availability = availabilityEvidence(status, evidence, lowerError);
  if ((Number(status) === 404 || Number(status) === 410) && !availability.kind) {
    return { shouldFallback: true, cooldownMs: 0 };
  }
  // A hint does not make a malformed request an account fault. Require an
  // availability status or explicit quota/billing evidence before honoring it.
  const resetBearing = availability.kind || [403, 500, 502, 503, 504, 529].includes(Number(status));
  const resetsAtMs = resetBearing ? extractResetsAtMs(response, evidence.message) : null;
  if (resetsAtMs) {
    const cooldownMs = Math.min(resetsAtMs - Date.now(), MAX_RATE_LIMIT_COOLDOWN_MS);
    if (cooldownMs > 0) return { shouldFallback: true, cooldownMs, resetsAtMs };
  }
  // Explicit quota/billing evidence cannot become a zero-cooldown model
  // restriction merely because its message also mentions a ChatGPT account.
  const applicableRules = availability.kind === "quota" || availability.kind === "billing"
    ? ERROR_RULES.filter(rule => !rule.accountModelRestriction) : ERROR_RULES;
  // A confirmed Claude extra-usage denial uses the same backoff as insufficient
  // credit, without matching fragments of arbitrary provider diagnostics.
  if ((availability.kind === "billing" && errorText?.claudeExtraUsageExhausted === true) ||
      (availability.kind === "quota" && !applicableRules.some(rule => rule.text && lowerError.includes(rule.text)))) {
    const newLevel = Math.min(backoffLevel + 1, BACKOFF_CONFIG.maxLevel);
    return { shouldFallback: true, cooldownMs: getQuotaCooldown(newLevel), newBackoffLevel: newLevel };
  }

  for (const rule of applicableRules) {
    // Text-based rule: match substring in error message
    if (rule.backoff && status < 500 && !availability.kind) continue;
    if (rule.text === "capacity" && status < 500 && !availability.kind) continue;
    if (rule.text && lowerError && lowerError.includes(rule.text)) {
      // Request-only errors never lock a healthy account. Only explicitly
      // model-dependent failures can advance a combo on a client status.
      if (rule.accountFault === false) {
        return { shouldFallback: status >= 500 || (scope === FALLBACK_SCOPE.COMBO && rule.comboFallback === true), cooldownMs: 0 };
      }
      if (rule.terminal) {
        return { shouldFallback: true, cooldownMs: rule.cooldownMs, terminal: true };
      }
      if (rule.backoff) {
        const newLevel = Math.min(backoffLevel + 1, BACKOFF_CONFIG.maxLevel);
        return { shouldFallback: true, cooldownMs: getQuotaCooldown(newLevel), newBackoffLevel: newLevel };
      }
      return { shouldFallback: true, cooldownMs: rule.cooldownMs };
    }

    // Status-based rule: match HTTP status code
    if (rule.status && rule.status === status) {
      if (rule.terminal) {
        return { shouldFallback: true, cooldownMs: rule.cooldownMs, terminal: true };
      }
      if (rule.backoff) {
        const newLevel = Math.min(backoffLevel + 1, BACKOFF_CONFIG.maxLevel);
        return { shouldFallback: true, cooldownMs: getQuotaCooldown(newLevel), newBackoffLevel: newLevel };
      }
      return { shouldFallback: true, cooldownMs: rule.cooldownMs };
    }
  }

  // Direct callers can still pass typed billing on HTTP 400 before core has
  // normalized it to 503. Retain account fallback and a positive cooldown when
  // no more specific rule matched, just like the normalized public path.
  if (availability.kind === "billing") {
    return { shouldFallback: true, cooldownMs: TRANSIENT_COOLDOWN_MS };
  }

  // Request-scoped client errors that matched no rule above: a 4xx caused by the
  // request itself (context overflow, malformed body, payload too large, unsupported parameter)
  // says nothing about credential health, so cooling the account down only removes a
  // healthy connection from rotation (#20a43f5a2).
  // Account-scoped statuses keep their rules above (401/402/403/404/429), and the
  // text rules still win for rate-limit / quota / capacity wording.
  if (status >= 400 && status < 500 && status !== 401 && status !== 402 && status !== 403 && status !== 429) {
    return { shouldFallback: false, cooldownMs: 0 };
  }

  // Default: transient cooldown for any unmatched error
  return { shouldFallback: true, cooldownMs: TRANSIENT_COOLDOWN_MS };
}

/**
 * Check if account is currently unavailable (cooldown not expired)
 */
export function isAccountUnavailable(unavailableUntil) {
  if (!unavailableUntil) return false;
  return new Date(unavailableUntil).getTime() > Date.now();
}

/**
 * Calculate unavailable until timestamp
 */
export function getUnavailableUntil(cooldownMs) {
  return new Date(Date.now() + cooldownMs).toISOString();
}

/**
 * Format rateLimitedUntil to human-readable "reset after Xm Ys"
 * @param {string} rateLimitedUntil - ISO timestamp
 * @returns {string} e.g. "reset after 2m 30s"
 */
export function formatRetryAfter(rateLimitedUntil) {
  if (!rateLimitedUntil) return "";
  const diffMs = new Date(rateLimitedUntil).getTime() - Date.now();
  if (diffMs <= 0) return "reset after 0s";
  const totalSec = Math.ceil(diffMs / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const parts = [];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  if (s > 0 || parts.length === 0) parts.push(`${s}s`);
  return `reset after ${parts.join(" ")}`;
}

/** Prefix for model lock flat fields on connection record */
export const MODEL_LOCK_PREFIX = "modelLock_";

/** Special key used when no model is known (account-level lock) */
export const MODEL_LOCK_ALL = `${MODEL_LOCK_PREFIX}__all`;

/** Build the flat field key for a model lock */
export function getModelLockKey(model) {
  return model ? `${MODEL_LOCK_PREFIX}${model}` : MODEL_LOCK_ALL;
}

/**
 * Check if a model lock on a connection is still active.
 * Reads flat field `modelLock_${model}` (or `modelLock___all` when model=null).
 */
export function getModelLockIdentity(provider, model) {
  const alias = PROVIDER_ID_TO_ALIAS[provider] || provider;
  if (!alias || !model) return model;
  // These endpoints carry effort separately from the wire model. Antigravity
  // can encode distinct quota tiers in a suffix, so never strip it globally.
  const codex = alias === PROVIDER_ID_TO_ALIAS.codex;
  const route = codex || alias === PROVIDER_ID_TO_ALIAS.claude || provider === "openai" || provider === "anthropic"
    ? stripThinkingSuffix(model) : model;
  const family = codex && route.endsWith(CODEX_REVIEW_SUFFIX) ? "review" : getModelQuotaFamily(alias, route);
  return `${family || "normal"}:${getModelUpstreamId(alias, route)}`;
}

function readModelLockUntil(connection, model, equivalentModel, now = Date.now()) {
  if (!connection) return null;
  let latest = null;
  for (const key of Object.keys(connection)) {
    if (!key.startsWith(MODEL_LOCK_PREFIX) || !connection[key]) continue;
    const value = connection[key];
    const until = new Date(value).getTime();
    if (!Number.isFinite(until) || until <= now || (latest !== null && until <= latest)) continue;
    const lockedModel = key.slice(MODEL_LOCK_PREFIX.length);
    if (key === MODEL_LOCK_ALL || lockedModel === model || equivalentModel?.(lockedModel)) latest = until;
  }
  return latest === null ? null : new Date(latest).toISOString();
}

export function getModelLockUntil(connection, model, provider = connection?.provider) {
  return readModelLockUntil(connection, model, provider
    ? lockedModel => getModelLockIdentity(provider, lockedModel) === getModelLockIdentity(provider, model) : null);
}

// One selector checks a single requested model across many accounts. Canonical
// aliases only need resolving once per distinct active lock in that selection.
export function createModelLockReader(provider, model) {
  let target;
  const matchingModels = new Map();
  const equivalentModel = provider ? lockedModel => {
    if (!matchingModels.has(lockedModel)) {
      target ??= getModelLockIdentity(provider, model);
      matchingModels.set(lockedModel, getModelLockIdentity(provider, lockedModel) === target);
    }
    return matchingModels.get(lockedModel);
  } : null;
  return (connection, now) => readModelLockUntil(connection, model, equivalentModel, now);
}

export function isModelLockActive(connection, model, provider = connection?.provider) {
  return getModelLockUntil(connection, model, provider) !== null;
}

/**
 * Get earliest active model lock expiry across all modelLock_* fields.
 * Used for UI cooldown display.
 */
export function getEarliestModelLockUntil(connection) {
  if (!connection) return null;
  let earliest = null;
  const now = Date.now();
  for (const [key, val] of Object.entries(connection)) {
    if (!key.startsWith(MODEL_LOCK_PREFIX) || !val) continue;
    const t = new Date(val).getTime();
    if (t <= now) continue;
    if (!earliest || t < earliest) earliest = t;
  }
  return earliest ? new Date(earliest).toISOString() : null;
}

/**
 * Build update object to set a model lock on a connection.
 */
export function buildModelLockUpdate(model, cooldownMs, now = Date.now()) {
  const key = getModelLockKey(model);
  return { [key]: new Date(now + cooldownMs).toISOString() };
}

/**
 * Build update object to clear all model locks on a connection.
 */
export function buildClearModelLocksUpdate(connection) {
  const cleared = {};
  for (const key of Object.keys(connection)) {
    if (key.startsWith(MODEL_LOCK_PREFIX)) cleared[key] = null;
  }
  return cleared;
}

/**
 * Filter available accounts (not in cooldown)
 */
export function filterAvailableAccounts(accounts, excludeId = null) {
  const now = Date.now();
  return accounts.filter(acc => {
    if (excludeId && acc.id === excludeId) return false;
    if (acc.rateLimitedUntil) {
      const until = new Date(acc.rateLimitedUntil).getTime();
      if (until > now) return false;
    }
    return true;
  });
}

