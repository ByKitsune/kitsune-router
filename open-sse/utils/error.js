import { googlePolicyDenial } from "../services/googleEligibility.js";
import { CLAUDE_EXTRA_USAGE_DENIAL, ERROR_TYPES, DEFAULT_ERROR_MESSAGES, GOOGLE_QUOTA_RESET_HINTS, GROQ_REQUEST_TOKEN_BUDGET_CODE, MAX_RATE_LIMIT_COOLDOWN_MS, NON_RETRYABLE_ROUTER_CODES, OPENCODE_FREE_LIMIT_MESSAGE, OPENCODE_QUOTA_CODES, OPENCODE_QUOTA_PROVIDERS, UPSTREAM_ACCOUNT_POLICY_DENIED, UPSTREAM_ERROR_BODY_TIMEOUT_MS, UPSTREAM_ERROR_DETAIL_LIMITS } from "../config/errorConfig.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { classifyAvailabilityError, extractResetsAtMs, isRequestRefusal, isRequestValidationError, retryAfterDateMs } from "../services/accountFallback.js";
import { classifyClaudeRequestDenial, claudeAccessDetails } from "../services/claudeAccountPolicy.js";
import { reportedUsageCost } from "../translator/concerns/usage.js";
import { redactClientDiagnostic, sanitizeClientError } from "./clientErrors.js";
import { readAntigravityPolicyDenial } from "./antigravityPolicy.js";

export { extractResetsAtMs } from "../services/accountFallback.js";

export const MAX_UPSTREAM_ERROR_BYTES = 8192;
export const MAX_UPSTREAM_ACCOUNTING_BYTES = 128 * 1024;

async function readBoundedErrorBody(response, maxBytes = MAX_UPSTREAM_ERROR_BYTES, signal) {
  const reader = response.body?.getReader?.();
  if (!reader) return { body: "", diagnostic: "", complete: true, bytes: 0 };
  const decoder = new TextDecoder();
  const diagnosticDecoder = new TextDecoder();
  const chunks = [];
  const diagnosticChunks = [];
  let bytesRead = 0;
  let complete = false;
  let cancelled = false;
  const cancel = reason => {
    if (cancelled) return;
    cancelled = true;
    // Cancel closes local reads immediately even when transport cleanup is pending.
    void reader.cancel(reason).catch(() => {});
  };
  const onAbort = () => cancel(signal.reason);
  const timer = setTimeout(cancel, UPSTREAM_ERROR_BODY_TIMEOUT_MS);
  timer.unref?.();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (signal?.aborted) onAbort();
    while (bytesRead < maxBytes) {
      const { done, value } = await reader.read();
      if (done) { complete = !cancelled; break; }
      const remaining = maxBytes - bytesRead;
      const chunk = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(decoder.decode(chunk, { stream: true }));
      if (bytesRead < MAX_UPSTREAM_ERROR_BYTES) {
        diagnosticChunks.push(diagnosticDecoder.decode(chunk.subarray(0, MAX_UPSTREAM_ERROR_BYTES - bytesRead), { stream: true }));
      }
      bytesRead += chunk.byteLength;
      if (value.byteLength > remaining) break;
    }
  } catch {} finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    if (!complete) cancel();
    reader.releaseLock();
  }
  chunks.push(decoder.decode());
  diagnosticChunks.push(diagnosticDecoder.decode());
  // An aborted read is a deliberate stop, not truncated input: the caller left,
  // so the body is treated as complete-but-uncertain rather than as a stall.
  if (signal?.aborted) complete = true;
  return { body: chunks.join(""), diagnostic: diagnosticChunks.join(""), complete, truncated: bytesRead >= maxBytes, bytes: bytesRead };
}

const usageFields = new Set([
    "input_tokens", "output_tokens", "prompt_tokens", "completion_tokens", "total_tokens", "cached_tokens", "reasoning_tokens",
    "cache_read_input_tokens", "cache_creation_input_tokens", "cache_creation_tokens", "cache_creation_5m_tokens", "cache_creation_1h_tokens",
    "prompt_cache_hit_tokens", "prompt_cache_miss_tokens", "cache_write_tokens", "cache_write_30m_tokens", "cache_write_12h_tokens",
    "promptTokenCount", "candidatesTokenCount", "thoughtsTokenCount", "totalTokenCount", "cachedContentTokenCount",
    "prompt_token_count", "candidates_token_count", "thoughts_token_count", "total_token_count", "cached_content_token_count",
    "estimated", "usage_invalid", "cache_write_invalid", "ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens", "ttl_30m_tokens", "ttl_12h_tokens",
]);
const usageDetailFields = new Set(["prompt_tokens_details", "input_tokens_details", "completion_tokens_details", "output_tokens_details", "cache_creation", "cache_write_tokens_details"]);

function boundedUsageFields(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const copy = (source, depth = 0) => {
    const target = {};
    let invalid = false;
    for (const [key, item] of Object.entries(source)) {
      if (usageFields.has(key)) {
        if (item === null || ["number", "boolean"].includes(typeof item) || typeof item === "string" && item.length <= 128) target[key] = item;
        else invalid = true;
      } else if (usageDetailFields.has(key)) {
        if (depth < 2 && item && typeof item === "object" && !Array.isArray(item)) {
          const child = copy(item, depth + 1);
          target[key] = child;
          // An invalid nested projection invalidates every parent usage group,
          // so hasInvalidUsageCounters() cannot price invalid counters as known
          // numbers. Explicit upstream `usage_invalid:false` does not win over
          // evidence discovered inside nested details.
          if (child.usage_invalid) invalid = true;
        } else invalid = true;
      }
    }
    if (invalid) target.usage_invalid = true;
    return target;
  };
  const result = copy(value);
  const cost = reportedUsageCost(value);
  if (cost !== undefined) result.cost = cost;
  return result;
}

function accountingEvidence(value) {
  const project = source => {
    if (!source || typeof source !== "object" || Array.isArray(source)) return undefined;
    const result = {};
    for (const key of ["usage", "usageMetadata", "usage_metadata"]) {
      const usage = boundedUsageFields(source[key]);
      if (usage) result[key] = usage;
    }
    if (typeof source.service_tier === "string" && source.service_tier.length <= 128) result.service_tier = source.service_tier;
    return result;
  };
  const result = project(value);
  if (!result) return null;
  const response = project(value.response);
  if (response) result.response = response;
  const error = value.error && typeof value.error === "object" && !Array.isArray(value.error) ? value.error : value;
  const scalar = value => typeof value === "string" && /^[a-z][a-z0-9_]{0,127}$/.test(value) ? value : undefined;
  const detail = value => value && typeof value === "object" && scalar(value.error_code) ? { error_code: scalar(value.error_code) } : null;
  result.error = {};
  for (const key of ["code", "error_code"]) if (scalar(error[key])) result.error[key] = error[key];
  if (Array.isArray(error.details)) result.error.details = error.details.slice(0, 32).map(detail).filter(Boolean);
  else if (detail(error.details)) result.error.details = detail(error.details);
  return result;
}

/**
 * Build OpenAI-compatible error response body
 * @param {number} statusCode - HTTP status code
 * @param {string} message - Error message
 * @returns {object} Error response object
 */
export function buildErrorBody(statusCode, message, diagnostics = {}) {
  return { error: sanitizeClientError({
    ...diagnostics,
    message: typeof message === "string" ? message : DEFAULT_ERROR_MESSAGES[statusCode],
  }, { status: statusCode }) };
}

/**
 * Create error Response object (for non-streaming)
 * @param {number} statusCode - HTTP status code
 * @param {string} message - Error message
 * @returns {Response} HTTP Response object
 */
export function errorResponse(statusCode, message, diagnostics = {}, retryAfterSec = null) {
  const body = buildErrorBody(statusCode, message, diagnostics);
  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "x-request-id, x-should-retry, Retry-After",
    "x-request-id": body.error.request_id,
  };
  if (NON_RETRYABLE_ROUTER_CODES.has(body.error.code)) headers["x-should-retry"] = "false";
  else if (Number.isFinite(retryAfterSec) && retryAfterSec > 0 && (statusCode === 429 || statusCode === 503)) {
    headers["Retry-After"] = String(Math.ceil(retryAfterSec));
  }
  return new Response(JSON.stringify(body), { status: statusCode, headers });
}

export function modelRetiredResponse() {
  return errorResponse(HTTP_STATUS.GONE, "The requested model is no longer available. Select another available model.", { code: "model_retired" });
}

/**
 * Write error to SSE stream (for streaming)
 * @param {WritableStreamDefaultWriter} writer - Stream writer
 * @param {number} statusCode - HTTP status code
 * @param {string} message - Error message
 */
export async function writeStreamError(writer, statusCode, message) {
  const errorBody = buildErrorBody(statusCode, message);
  const encoder = new TextEncoder();
  await writer.write(encoder.encode(`data: ${JSON.stringify(errorBody)}\n\n`));
}


// Google's location precondition does not identify which eligibility check failed.
// Keep the diagnostic separate from the fallback and cooldown rules.
const GOOGLE_LOCATION_GATE_RE = /user location is not supported/i;
const ROUTER_LOCATION_GATE_HINT = "[Kitsune Router hint: Check service availability for your account and region. Compare the official client on the same host and network with the same account and model. For support, keep the timestamp and any request or trace ID. See docs/antigravity-location-error.md.]";

export function withLocationGateHint(message) {
  if (typeof message !== "string" || message.length === 0) return message;
  if (!GOOGLE_LOCATION_GATE_RE.test(message)) return message;
  if (message.includes("[Kitsune Router hint:")) return message;
  return `${message} ${ROUTER_LOCATION_GATE_HINT}`;
}

// Copilot uses a generic validation code for this specific, model-dependent
// rejection. Match only its structured, complete error and known wording, not
// arbitrary text (which can contain quoted request values). Inspect the raw
// message before redaction so redaction cannot turn a longer value into a match.
function isCopilotContextOverflow(response, executor, bodyText) {
  if (response.status !== 400 || executor?.provider !== "github") return false;
  let error;
  try { error = JSON.parse(bodyText)?.error; } catch { return false; }
  if (!error || typeof error !== "object" || Array.isArray(error) || error.code !== "invalid_request_body") return false;
  const type = error.type ?? error.status;
  if (type != null && type !== "invalid_request_error") return false;
  return typeof error.message === "string" &&
    /^Your input exceeds the context window of this model\.(?:\s+Please adjust your input and try again\.)?$/i.test(error.message.trim());
}

// Check the native error before any redaction or clipping. Only an ordinary
// rejection envelope is safe to promote: usage, policy, parameter or other
// conflicting evidence must not turn a 400 into a replay on another account.
function isClaudeExtraUsageDenial(body) {
  const error = body?.error;
  return error?.type === ERROR_TYPES[HTTP_STATUS.BAD_REQUEST].type &&
    typeof error.message === "string" && CLAUDE_EXTRA_USAGE_DENIAL.pattern.test(error.message.trim()) &&
    (body.type == null || body.type === "error") &&
    Object.keys(body).every(key => key === "type" || key === "error" || key === "request_id") &&
    Object.keys(error).every(key => key === "type" || key === "message" || key === "request_id" || error[key] == null);
}

function isGroqRequestOverTokenBudget({ message, code, type }) {
  if (code !== "rate_limit_exceeded" || type !== "tokens" || typeof message !== "string") return false;
  // This request exceeds a model/tier's entire TPM ceiling. A reset does not
  // make it fit, but another combo destination may fit it.
  const budget = /^Request too large for model .*?\bon tokens per minute \(TPM\): Limit (\d+), Requested (\d+)(?=[,.\s]|$)/is.exec(message);
  if (!budget) return false;
  const limit = Number(budget[1]);
  const requested = Number(budget[2]);
  return Number.isSafeInteger(limit) && Number.isSafeInteger(requested) && limit > 0 && requested > limit;
}

/**
 * Parse upstream provider error response
 * @param {Response} response - Fetch response from provider
 * @param {object} [executor] - Optional executor with parseError() override for provider-specific parsing
 * @returns {Promise<{statusCode: number, message: string, type?: string, param?: string, code?: string|number, request_id?: string, resetsAtMs?: number}>}
 */
export async function parseUpstreamError(response, executor = null, onResponseBody = null, { signal } = {}) {
  const capture = await readBoundedErrorBody(response, onResponseBody ? MAX_UPSTREAM_ACCOUNTING_BYTES : MAX_UPSTREAM_ERROR_BYTES, signal);
  const bodyText = capture.diagnostic;
  const inspectPolicyDenial = ["antigravity","gemini-cli"].includes(executor?.provider) && response.status === 403 && capture.complete && !capture.truncated && !signal?.aborted;
  const inspectClaudeDenial = executor?.provider === "claude" && [401, 403].includes(response.status) && capture.complete && !capture.truncated && !signal?.aborted;
  const inspectExtraUsage = executor?.provider === "claude" && response.status === HTTP_STATUS.BAD_REQUEST &&
    capture.complete && !capture.truncated && capture.body === bodyText && !signal?.aborted;
  let parsed;
  if (onResponseBody || inspectPolicyDenial || inspectClaudeDenial || inspectExtraUsage) {
    try { parsed = JSON.parse(capture.body); } catch {}
  }
  if (onResponseBody) {
    const object = parsed && typeof parsed === "object" && !Array.isArray(parsed);
    const uncertain = capture.truncated === true || !capture.complete || (!object && /^\s*\{/.test(capture.body)) || Array.isArray(parsed);
    onResponseBody(object ? accountingEvidence(parsed) : null, { complete: capture.complete, uncertain });
  }
  const generic = parseUpstreamErrorBody(response, bodyText);
  if (!generic.message) unreadErrorBodies.set(response, describeErrorBody(response, capture));
  if (inspectExtraUsage && isClaudeExtraUsageDenial(parsed)) {
    return {
      statusCode: response.status, type: ERROR_TYPES[HTTP_STATUS.PAYMENT_REQUIRED].type,
      message: CLAUDE_EXTRA_USAGE_DENIAL.message, request_id: generic.request_id,
      claudeExtraUsageExhausted: true, resetsAtMs: retryAfterDateMs(response.headers.get("retry-after")),
    };
  }
  const claudeAccessFailure = inspectClaudeDenial ? classifyClaudeRequestDenial(response.status, parsed) : null;
  if (claudeAccessFailure) {
    const { status, message } = claudeAccessDetails(claudeAccessFailure);
    return { statusCode: status, message, type: ERROR_TYPES[status].type, code: claudeAccessFailure,
      request_id: generic.request_id, claudeAccessFailure };
  }
  const policyDenial = inspectPolicyDenial && executor?.provider === "antigravity" && readAntigravityPolicyDenial(parsed);
  if (policyDenial) return { ...policyDenial, statusCode: response.status, request_id: generic.request_id };
  if (inspectPolicyDenial && googlePolicyDenial(executor.provider, response.status, parsed)) {
    return { statusCode: 403, message: "Google account authorization or verification is required.",
      type: ERROR_TYPES[403].type, code: UPSTREAM_ACCOUNT_POLICY_DENIED, request_id: generic.request_id };
  }
  if (capture.complete && !capture.truncated && !signal?.aborted && capture.body === bodyText &&
      isCopilotContextOverflow(response, executor, bodyText)) {
    generic.code = "context_length_exceeded";
  }
  if (executor?.provider === "groq" && response.status === 413 && capture.complete && !capture.truncated &&
      !signal?.aborted && isGroqRequestOverTokenBudget(generic)) {
    generic.code = GROQ_REQUEST_TOKEN_BUDGET_CODE;
  }
  const { message, ...diagnostics } = generic;
  // A content refusal is the caller's to fix, even when it arrives as 403 or 5xx.
  if (isRequestRefusal(message, diagnostics)) {
    return { statusCode: HTTP_STATUS.BAD_REQUEST, message, ...diagnostics };
  }
  // Validation diagnostics are authoritative even when rejected input contains
  // quoted quota/reset phrases or a provider-specific parser would expand them.
  if (isRequestValidationError(response.status, message, diagnostics)) {
    return { statusCode: response.status, message, ...diagnostics };
  }
  if (OPENCODE_QUOTA_PROVIDERS.has(executor?.provider) && RESET_BEARING_STATUSES.has(response.status)) {
    const openCode = parseOpenCodeQuota(response, capture.complete && !capture.truncated ? bodyText : "");
    if (openCode) return { statusCode: response.status, message: message || DEFAULT_ERROR_MESSAGES[response.status], ...diagnostics, ...openCode };
  }
  let structuredReset = null;
  if (GOOGLE_QUOTA_RESET_HINTS.providers.has(executor?.provider)
      && capture.complete && !capture.truncated && capture.body === bodyText && !signal?.aborted) {
    try {
      const error = JSON.parse(bodyText)?.error;
      structuredReset = (executor.provider === "antigravity" && parseAntigravityIndividualQuotaDeadline(response.status, error))
        || parseGoogleRetryDeadline(response.status, error);
    } catch { /* Non-JSON error. */ }
  }
  let structuredHeaderReset = structuredReset ? retryAfterDateMs(response.headers.get("retry-after")) : null;
  if (structuredReset?.individualQuota && structuredHeaderReset <= structuredReset.resetsAtMs) structuredHeaderReset = null;
  const quotaEvidence = structuredReset?.googleQuota ? { type: "quota_error", googleQuota: true } : null;

  // Let executor-specific parser extract provider-specific fields (e.g. codex resetsAtMs)
  if (executor && typeof executor.parseError === "function") {
    try {
      const parsed = executor.parseError(response, bodyText, generic, structuredReset);
      if (parsed && typeof parsed === "object") {
        // Antigravity's legacy retry parser expands details as message text.
        // A typed reset adds no public diagnostic fields from that private map.
        const fallbackMessage = DEFAULT_ERROR_MESSAGES[response.status] || `Upstream error: ${response.status}`;
        const msg = structuredReset ? (message || fallbackMessage) : (safeMessageDiagnostic(parsed.message) || message || fallbackMessage);
        // Executor parse wins; fill resetsAtMs from generic patterns when absent — PR #3612
        const hint = parsed.resetsAtMs == null && structuredHeaderReset == null ? structuredReset : null;
        const availability = classifyAvailabilityError(response.status, msg, {
          code: parsed.code ?? diagnostics.code, type: parsed.type ?? diagnostics.type,
        });
        const resetsAtMs = parsed.resetsAtMs ?? structuredHeaderReset ?? hint?.resetsAtMs ?? (RESET_BEARING_STATUSES.has(response.status) || availability.kind ? extractResetsAtMs(response, msg) : null);
        return {
          statusCode: parsed.status || response.status,
          message: withLocationGateHint(msg),
          type: safeDiagnostic(parsed.type) ?? diagnostics.type,
          param: safeDiagnostic(parsed.param) ?? diagnostics.param,
          code: safeDiagnosticCode(parsed.code) ?? diagnostics.code,
          request_id: safeRequestId(response, parsed.request_id) || diagnostics.request_id,
          resetsAtMs,
          ...(hint ? { resetsAtSource: hint.resetsAtSource } : {}),
          ...quotaEvidence,
        };
      }
    } catch { /* fall through to default parsing */ }
  }


  const messageStr = safeDiagnostic(message);
  const finalMessage = withLocationGateHint(messageStr || DEFAULT_ERROR_MESSAGES[response.status] || `Upstream error: ${response.status}`);
  if (structuredReset) return {
    statusCode: response.status, message: finalMessage, ...diagnostics,
    ...(structuredHeaderReset == null
      ? { resetsAtMs: structuredReset.resetsAtMs, resetsAtSource: structuredReset.resetsAtSource }
      : { resetsAtMs: structuredHeaderReset }), ...quotaEvidence,
  };

  // Provider-reported precise reset time (Retry-After header or "reset at/in"
  // wording). A 403/503 carrying `Retry-After: 3600` used to be discarded, so
  // the account fell back to exponential-backoff guessing (1s→2s→4s…) and
  // hammered an upstream that had explicitly asked for an hour of quiet.
  // Downstream, markAccountUnavailable() already accepts resetsAtMs and prefers
  // it over the guessed backoff.
  //
  // Restricted to statuses that actually mean "come back later". A 400/404/422
  // describes the request, not account health, and extractResetsAtMs() also
  // matches loose wording like "retry in 5 minutes" — applying that to a client
  // error would cool down a perfectly healthy account.
  if (RESET_BEARING_STATUSES.has(response.status) || classifyAvailabilityError(response.status, finalMessage, diagnostics).kind) {
    const resetsAtMs = extractResetsAtMs(response, finalMessage);
    if (resetsAtMs) return { statusCode: response.status, message: finalMessage, ...diagnostics, resetsAtMs };
  }

  return { statusCode: response.status, message: finalMessage, ...diagnostics };
}

function parsePositiveGoogleDuration(value) {
  if (typeof value !== "string") return 0;
  const match = /^(0|[1-9]\d{0,11})(?:\.(\d{1,9}))?s$/.exec(value);
  if (!match || match[0] !== value) return 0;
  const seconds = Number(match[1]);
  const nanos = Number((match[2] || "").padEnd(9, "0"));
  return seconds <= 315576000000 ? seconds * 1000 + Math.ceil(nanos / 1000000) : 0;
}

function parseIndividualQuotaMessage(message) {
  if (typeof message !== "string" || message.length > 256) return 0;
  const values = /^Individual quota reached\.\s+Resets? (?:in|after) (?:(\d{1,12}(?:\.\d{1,9})?)h)?(?:(\d{1,12}(?:\.\d{1,9})?)m)?(?:(\d{1,12}(?:\.\d{1,9})?)s)?\.?$/i.exec(message.trim());
  if (!values) return 0;
  return Math.ceil((Number(values[1] || 0) * 3600 + Number(values[2] || 0) * 60 + Number(values[3] || 0)) * 1000);
}

export function parseAntigravityIndividualQuotaDeadline(status, error, now = Date.now()) {
  if (status !== 429 || error?.code !== 429 || error.status !== "RESOURCE_EXHAUSTED") return null;
  let delay = parseIndividualQuotaMessage(error.message);
  let resetsAtSource = "google.rpc.Status.message";
  const policy = GOOGLE_QUOTA_RESET_HINTS;
  for (const detail of Array.isArray(error.details) ? error.details.slice(0, policy.maxDetails) : []) {
    if (detail?.["@type"] !== policy.localizedMessageType) continue;
    const localized = parseIndividualQuotaMessage(detail.message);
    if (localized <= delay) continue;
    delay = localized;
    resetsAtSource = "google.rpc.LocalizedMessage.message";
  }
  if (!delay) return null;
  // A structured quota reset can be later still. Honor both explicit windows.
  const structured = parseGoogleRetryDeadline(status, error, now);
  const resetsAtMs = now + Math.min(delay, MAX_RATE_LIMIT_COOLDOWN_MS);
  return {
    ...(structured?.resetsAtMs > resetsAtMs ? structured : { resetsAtMs, resetsAtSource, googleQuota: true }),
    individualQuota: true,
  };
}

// Only typed Google errors on known routes can affect the retry deadline.
// ProtoJSON readers accept both the JSON field name and the proto field name.
export function parseGoogleRetryDeadline(status, error, now = Date.now()) {
  const policy = GOOGLE_QUOTA_RESET_HINTS;
  if (!error || typeof error !== "object" || Array.isArray(error) ||
      (error.code != null && error.code !== status) || !Array.isArray(error.details)) return null;
  const unavailable = status === 503 && error.status === "UNAVAILABLE";
  const quotaStatus = policy.statuses.has(status) && ["RESOURCE_EXHAUSTED", "ABORTED"].includes(error.status);
  if (!unavailable && !quotaStatus) return null;
  let timestamp = 0;
  let retryDelay = 0;
  let metadataDelay = 0;
  let quotaError = false;
  for (const detail of error.details.slice(0, policy.maxDetails)) {
    if (!detail || typeof detail !== "object" || Array.isArray(detail)) continue;
    if (detail["@type"] === policy.errorInfoType && policy.domains.has(detail.domain) && policy.reasons.has(detail.reason)) {
      quotaError = true;
      const value = parseQuotaTimestamp(detail.metadata?.quotaResetTimeStamp);
      if (value > now) timestamp = Math.max(timestamp, value);
      metadataDelay = Math.max(metadataDelay, parsePositiveGoogleDuration(detail.metadata?.quotaResetDelay), parsePositiveGoogleDuration(detail.metadata?.quota_reset_delay));
    }
    if (detail["@type"] === policy.retryInfoType) {
      retryDelay = Math.max(retryDelay, parsePositiveGoogleDuration(detail.retryDelay), parsePositiveGoogleDuration(detail.retry_delay));
    }
  }
  // ABORTED is ordinarily a conflict, not quota. Require typed quota evidence.
  if (error.status === "ABORTED" && !quotaError) return null;
  const delay = Math.max(retryDelay, metadataDelay);
  if (!timestamp && !delay) return null;
  let resetsAtSource = "google.rpc.ErrorInfo.metadata.quotaResetDelay";
  if (timestamp) resetsAtSource = "google.rpc.ErrorInfo.metadata.quotaResetTimeStamp";
  else if (retryDelay >= metadataDelay) resetsAtSource = "google.rpc.RetryInfo.retryDelay";
  return {
    resetsAtMs: Math.min(timestamp || now + delay, now + MAX_RATE_LIMIT_COOLDOWN_MS),
    resetsAtSource,
    ...(quotaStatus ? { googleQuota: true } : {}),
  };
}

function parseQuotaTimestamp(value) {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, fraction, zone] = match;
  const y = Number(year), m = Number(month), d = Number(day);
  if (y < 1 || m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate() ||
      Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59 ||
      (zone !== "Z" && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59))) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  return parsed + (fraction?.length > 3 && /[1-9]/.test(fraction.slice(3)) ? 1 : 0);
}

const DETAIL_PATH_SEGMENT = /^[A-Za-z0-9_.-]{1,64}$/;

// FastAPI-style errors use `detail`: a string, or a list of { loc, msg, type }.
// Entries can also carry the rejected `input` and `ctx`; never read those.
function readErrorDetail(detail) {
  if (typeof detail === "string") return detail;
  if (!Array.isArray(detail)) return "";
  const { entries, pathSegments } = UPSTREAM_ERROR_DETAIL_LIMITS;
  return detail.slice(0, entries).map(entry => {
    const message = typeof entry?.msg === "string" ? entry.msg.trim() : "";
    if (!message || !Array.isArray(entry.loc)) return message;
    const path = entry.loc.slice(0, pathSegments).filter(segment => DETAIL_PATH_SEGMENT.test(segment)).join(".");
    return path ? `${path}: ${message}` : message;
  }).filter(Boolean).join("; ");
}

// Operator-only evidence, held by response so it can never join the client
// diagnostics: size, media type and top-level key names, without any value.
const unreadErrorBodies = new WeakMap();

function describeErrorBody(response, { body, bytes, complete, truncated }) {
  const mediaType = (response.headers.get("content-type") || "").split(";", 1)[0].trim();
  let keys = "none";
  try {
    const json = JSON.parse(body);
    if (json && typeof json === "object" && !Array.isArray(json)) {
      const names = Object.keys(json);
      const { keys: limit } = UPSTREAM_ERROR_DETAIL_LIMITS;
      keys = names.slice(0, limit)
        .map(name => DETAIL_PATH_SEGMENT.test(name) && safeDiagnostic(name) === name ? name : "[unprintable]")
        .concat(names.length > limit ? [`+${names.length - limit} more`] : []).join(", ") || "none";
    }
  } catch { /* Not JSON: the size and media type still identify the shape. */ }
  return `${bytes}${truncated || !complete ? "+" : ""} bytes, content-type ${/^[\w.+-]{1,64}\/[\w.+-]{1,64}$/.test(mediaType) ? mediaType : "unknown"}, JSON keys: ${keys}`;
}

/** Shape of an upstream error body that had no readable message, for the operator log only. */
export function unreadErrorBodyShape(response) {
  return unreadErrorBodies.get(response);
}

export function parseUpstreamErrorBody(response, bodyText) {
  try {
    const json = JSON.parse(bodyText);
    const source = json?.error && typeof json.error === "object" && !Array.isArray(json.error) ? json.error : json;
    return {
      message: safeMessageDiagnostic(source?.message || json?.message || (typeof json?.error === "string" ? json.error : typeof json === "string" ? json : "")
        || readErrorDetail(json?.detail)),
      type: safeDiagnostic(source?.type || source?.status),
      param: safeDiagnostic(source?.param),
      code: safeDiagnosticCode(source?.code),
      request_id: safeRequestId(response, source?.request_id || json?.request_id),
    };
  } catch {
    // Plain-text validation/quota messages are useful, but an HTML error page,
    // stack trace or arbitrary response body is not a public diagnostic.
    const message = bodyText.length <= 500 && !/<\/?[A-Za-z][^>]*>|[\r\n]|^\s*[\[{]|\b(?:stack|traceback|debug)\b/i.test(bodyText)
      && /\b(?:invalid|unsupported|must|minimum|maximum|quota|rate limit|usage limit|insufficient credits?|not found|unknown model|unavailable)\b/i.test(bodyText)
      ? safeMessageDiagnostic(bodyText) : undefined;
    return { message, request_id: safeRequestId(response) };
  }
}

// Upstream statuses that legitimately carry a retry/reset hint. 403 is included
// because several providers (Anthropic org limits, Antigravity quota) report
// quota exhaustion there instead of 429, and 402 for credit/billing resets.
const RESET_BEARING_STATUSES = new Set([402, 403, 429, 500, 502, 503, 504, 529]);

export function openCodeRetryAt(response, now = Date.now()) {
  const millis = response.headers.get("retry-after-ms")?.trim();
  const millisecondReset = /^\d+$/.test(millis || "") ? now + Number(millis) : null;
  if (millisecondReset > now && Number.isFinite(new Date(millisecondReset).getTime())) return millisecondReset;
  const standardReset = retryAfterDateMs(response.headers.get("retry-after"), now);
  return standardReset !== null && Number.isFinite(new Date(standardReset).getTime()) ? standardReset : null;
}

function parseOpenCodeQuota(response, bodyText) {
  const now = Date.now();
  const headerReset = openCodeRetryAt(response, now);
  let body;
  try { body = JSON.parse(bodyText); } catch { /* A proxy may return a non-JSON error. */ }
  const error = body?.error;
  const info = error?.status === "RESOURCE_EXHAUSTED" && error?.code === response.status && Array.isArray(error.details)
    ? error.details.slice(0, GOOGLE_QUOTA_RESET_HINTS.maxDetails).find(detail =>
      detail?.["@type"] === GOOGLE_QUOTA_RESET_HINTS.errorInfoType && detail.domain === "opencode.ai")
    : null;
  const subtype = info?.reason ?? error?.type ?? error?.code;
  const metadata = info?.metadata ?? body?.metadata;
  const metadataReset = parseQuotaTimestamp(metadata?.resetsAt);
  const resetsAtMs = headerReset ?? (metadataReset > now ? metadataReset : null);

  if (response.status === 429) {
    const quota = (code, message) => ({ type: "rate_limit_error", code, message, resetsAtMs });
    switch (subtype) {
      case "FreeUsageLimitError":
        return quota(OPENCODE_QUOTA_CODES.free, OPENCODE_FREE_LIMIT_MESSAGE);
      case "GoUsageLimitError": {
        const window = ["5 hour", "weekly", "monthly"].includes(metadata?.limitName) ? `${metadata.limitName.replace(" ", "-")} ` : "";
        return quota(OPENCODE_QUOTA_CODES.go, `The ${window}plan usage limit was reached. Check your plan usage for the reset time.`);
      }
      case "BudgetLimitError":
        return metadata?.coverage === "models"
          ? quota(OPENCODE_QUOTA_CODES.modelBudget, "The spend limit for this model was reached. Choose another model or wait for the limit to reset.")
          : quota(OPENCODE_QUOTA_CODES.workspaceBudget, "The workspace spend limit was reached. Model use can resume after the spend limit resets.");
    }
  }
  if (response.status === 402 && subtype === "CreditLimitExceeded") {
    return { type: "billing_error", code: "insufficient_credits", message: "The upstream account has insufficient credits.", resetsAtMs };
  }
  return headerReset ? { resetsAtMs: headerReset } : null;
}

function safeDiagnostic(value) {
  return redactClientDiagnostic(value) || undefined;
}

// Redaction or the public length limit can cut through a quoted rejected value.
// Replace that partial value only when the original diagnostic had a complete
// quotation. Otherwise its quota/context words could become unquoted routing
// evidence. Never reintroduce the redacted suffix.
function safeMessageDiagnostic(value) {
  const message = safeDiagnostic(value);
  if (!message || typeof value !== "string") return message;
  const original = value.slice(0, MAX_UPSTREAM_ERROR_BYTES);
  const quotations = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`/g;
  const unmatched = new Set(message.replace(quotations, "").match(/["'`]/g) || []);
  if (!unmatched.size) return message;
  for (const match of original.matchAll(quotations)) {
    const delimiter = match[0][0];
    if (!unmatched.has(delimiter)) continue;
    const prefix = safeDiagnostic(original.slice(0, match.index + 1));
    if (!prefix?.endsWith(delimiter) || !message.startsWith(prefix)) continue;
    const tail = message.slice(prefix.length);
    const hasClose = delimiter === "`" ? tail.includes("`")
      : (delimiter === '"' ? /^(?:\\.|[^"\\])*"/ : /^(?:\\.|[^'\\])*'/).test(tail);
    if (hasClose) continue;
    const repaired = `${message.slice(0, prefix.length - 1)}${delimiter}[REDACTED]${delimiter}`;
    // The core adds a status prefix before another 500-character public
    // sanitization pass. Reserve room and never clip a preceding quotation.
    let end = 480;
    for (const quoted of repaired.matchAll(quotations)) {
      if (quoted.index < end && quoted.index + quoted[0].length > end) {
        end = quoted.index;
        break;
      }
    }
    return repaired.slice(0, end).trimEnd() || undefined;
  }
  return message;
}

function safeDiagnosticCode(value) {
  const code = typeof value === "number" && Number.isFinite(value) ? value : safeDiagnostic(value);
  // This gateway code represents confirmed typed evidence, never provider text.
  return code === UPSTREAM_ACCOUNT_POLICY_DENIED ? undefined : code;
}

function safeRequestId(response, value) {
  const headerId = response?.headers?.get("x-request-id") || response?.headers?.get("request-id") || response?.headers?.get("x-correlation-id");
  const candidate = safeDiagnostic(value || headerId);
  return candidate && /^[A-Za-z0-9._:-]{1,128}$/.test(candidate) ? candidate : undefined;
}

/**
 * Create error result for chatCore handler
 * @param {number} statusCode - HTTP status code
 * @param {string} message - Error message
 * @param {number} [resetsAtMs] - Optional precise cooldown expiry (ms epoch) for provider-specific quota errors
 * @returns {{ success: false, status: number, error: string, response: Response, resetsAtMs?: number }}
 */
export function createErrorResult(statusCode, message, resetsAtMs, diagnostics = {}) {
  const availability = classifyAvailabilityError(statusCode, message, diagnostics);
  const status = availability.statusCode;
  const resetCandidate = resetsAtMs ?? (availability.kind ? extractResetsAtMs(null, message) : null);
  const reset = (status === 429 || status === 503) && Number.isFinite(resetCandidate) && resetCandidate > Date.now()
    ? resetCandidate : null;
  const responseDiagnostics = status !== Number(statusCode) ? {
    ...diagnostics, ...ERROR_TYPES[status], code: availability.code || ERROR_TYPES[status]?.code,
  } : diagnostics;
  return {
    success: false,
    status,
    error: message,
    resetsAtMs: reset,
    diagnostics: responseDiagnostics,
    response: errorResponse(status, message, responseDiagnostics, reset ? (reset - Date.now()) / 1000 : null),
  };
}

export function createClaudeAccessError(reason, requestId) {
  const { status, clientCode, clientMessage } = claudeAccessDetails(reason);
  const result = createErrorResult(status, clientMessage, null, { code: clientCode, request_id: requestId, claudeAccessFailure: reason });
  result.response.headers.set("x-should-retry", "false");
  return result;
}

/**
 * Create unavailable response when all accounts are rate limited
 * @param {number} statusCode - Original error status code
 * @param {string} message - Error message (without retry info)
 * @param {string} retryAfter - ISO timestamp when earliest account becomes available
 * @param {string} retryAfterHuman - Human-readable retry info e.g. "reset after 30s"
 * @returns {Response}
 */
export function unavailableResponse(statusCode, message, retryAfter, retryAfterHuman) {
  const retryAfterMs = typeof retryAfter === "string" && /^\d{4}-\d{2}-\d{2}T/.test(retryAfter) ? Date.parse(retryAfter) : NaN;
  const retryAfterSec = Number.isFinite(retryAfterMs) && retryAfterMs > Date.now()
    ? (retryAfterMs - Date.now()) / 1000 : null;
  const msg = retryAfterSec && retryAfterHuman ? `${message} (${retryAfterHuman})` : message;
  return errorResponse(statusCode, msg, {}, retryAfterSec);
}

/**
 * Format provider error with context
 * @param {Error} error - Original error
 * @param {string} provider - Provider name
 * @param {string} model - Model name
 * @param {number|string} statusCode - HTTP status code or error code
 * @returns {string} Formatted error message
 */
export function formatProviderError(error, provider, model, statusCode) {
  const code = statusCode || error.code || "FETCH_FAILED";
  const message = error.message || "Unknown error";
  // Expose low-level cause (e.g. UND_ERR_SOCKET, ECONNRESET, ETIMEDOUT) for diagnosing fetch failures
  const causeCode = error.cause?.code;
  const causeMsg = error.cause?.message;
  const causeStr = causeCode || causeMsg ? ` (cause: ${[causeCode, causeMsg].filter(Boolean).join(": ")})` : "";
  return `[${code}]: ${message}${causeStr}`;
}
