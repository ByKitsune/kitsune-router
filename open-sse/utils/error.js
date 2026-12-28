import { googleRpcError } from "../services/googleEligibility.js";
import {
  CLAUDE_EXTRA_USAGE_DENIAL, ERROR_TYPES, DEFAULT_ERROR_MESSAGES, EXHAUSTED_QUOTA, GOOGLE_QUOTA_RESET_HINTS,
  GOOGLE_RPC_HTTP, GOOGLE_RPC_STATUSES, GROQ_REQUEST_TOKEN_BUDGET_CODE, MAX_RATE_LIMIT_COOLDOWN_MS,
  NON_RETRYABLE_ROUTER_CODES, OPENCODE_LIMIT_CODES, OPENCODE_OVERLOAD_CODE, OPENCODE_QUOTA_PROVIDERS, REQUEST_REFUSAL_PATTERN,
  UPSTREAM_ACCOUNT_POLICY_DENIED, UPSTREAM_REQUEST_BLOCKED, UPSTREAM_ERROR_BODY_TIMEOUT_MS, UPSTREAM_ERROR_DETAIL_LIMITS,
} from "../config/errorConfig.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { classifyAvailabilityError, classifySpecificBadRequest, extractResetsAtMs, isRequestRefusal, isRequestValidationError, retryAfterDateMs } from "../services/accountFallback.js";
import { classifyClaudeRequestDenial, claudeAccessDetails } from "../services/claudeAccountPolicy.js";
import { hasInvalidUsageCounters, reportedUsageCost, toOpenAIUsage } from "../translator/concerns/usage.js";
import { ollamaUsage } from "../translator/concerns/ollamaUsage.js";
import { hasIncurredUsage, hasResponseWork } from "./incurredUsage.js";
import { RETRY_INSPECTION, hasExplicitVeto, retryVetoed, retryVetoResponses } from "../config/accountTransport.js";
import { unmarkedManagedRelayDenials } from "../config/managedRelay.js";
import { ACCESS_DECISION, classifyProviderAccess } from "../services/providerAccess.js";
import { mergeUsageSnapshot } from "./usageTracking.js";
import { redactClientDiagnostic, safeClientMessage, sanitizeClientError } from "./clientErrors.js";
import { readAntigravityPolicyDenial } from "./antigravityPolicy.js";
import { classifyOpenCodeQuota, isOpenCodeOverload, openCodeDeadline, openCodeRetryAt } from "./opencodeQuota.js";
import { parseQuotaTimestamp } from "./quotaTimestamp.js";
import { createUtf8Text } from "./utf8Text.js";
import { createSSEParser, parseSSEEvent } from "./sse.js";

export { extractResetsAtMs } from "../services/accountFallback.js";
export { openCodeRetryAt, parseQuotaTimestamp };

export const MAX_UPSTREAM_ERROR_BYTES = 8192;
export const MAX_UPSTREAM_ACCOUNTING_BYTES = 128 * 1024;

// Fetch has already decompressed encoded bodies. A partial representation
// is never a complete account policy, even when the prefix is valid JSON.
export function completeErrorFraming(response, bytes) {
  if (response.status === 206 || response.headers?.has?.("content-range")) return false;
  const declared = response.headers?.get?.("content-length");
  if (declared == null) return true;
  if (!/^\d+$/.test(declared) || !Number.isSafeInteger(Number(declared))) return false;
  const encoding = response.headers?.get?.("content-encoding");
  return !!(encoding && encoding.toLowerCase() !== "identity") || Number(declared) === bytes;
}

// Both the retry clone and final parser must count empty reads. Otherwise
// a synchronously producing stream can starve the deadline indefinitely.
export async function readBoundedErrorBody(response, maxBytes, signal, inspectionTimeout) {
  const reader = response.body?.getReader?.();
  if (!reader) return { body: "", complete: completeErrorFraming(response, 0), bytes: 0 };
  const text = createUtf8Text(MAX_UPSTREAM_ERROR_BYTES, Number(response.headers?.get?.("content-length")));
  let body = "";
  let complete = false;
  let cancelled = false;
  let timedOut = false;
  const cancel = reason => {
    if (cancelled) return;
    cancelled = true;
    // Cancel closes local reads immediately even when transport cleanup is pending.
    void reader.cancel(reason).catch(() => {});
  };
  const onAbort = () => cancel(signal.reason);
  const timer = setTimeout(() => { timedOut = true; cancel(); }, inspectionTimeout ?? UPSTREAM_ERROR_BODY_TIMEOUT_MS);
  timer.unref?.();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (signal?.aborted) onAbort();
    for (let reads = 0, empty = 0; !cancelled; reads++) {
      const { done, value } = await reader.read();
      if (done) { complete = !cancelled && completeErrorFraming(response, text.bytes); break; }
      if (inspectionTimeout && reads >= RETRY_INSPECTION.maxChunks) break;
      if (reads && reads % RETRY_INSPECTION.maxChunks === 0) {
        await new Promise(resolve => setImmediate(resolve));
        if (cancelled) break;
      }
      if (!value.byteLength) {
        if (++empty >= RETRY_INSPECTION.maxChunks) break;
        continue;
      }
      empty = 0;
      // At the inclusive limit, require actual EOF under the same deadline.
      if (text.bytes === maxBytes) break;
      const remaining = maxBytes - text.bytes;
      text.append(value.byteLength > remaining ? value.subarray(0, remaining) : value);
      if (value.byteLength > remaining) break;
    }
    body = text.finish();
  } catch {
    // A corrupt encoding or failed read must not promote the last decodable
    // prefix to trusted access or billing evidence.
    complete = false;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    if (!complete) cancel();
    reader.releaseLock();
  }
  // An aborted read is a deliberate stop, not truncated input: the caller left,
  // so the body is treated as complete-but-uncertain rather than as a stall.
  const truncated = !complete && text.bytes === maxBytes;
  if (signal?.aborted) complete = true;
  return { body, complete, truncated, bytes: text.bytes, timedOut };
}

const usageFields = new Set([
    "input_tokens", "output_tokens", "prompt_tokens", "completion_tokens", "total_tokens", "cached_tokens", "reasoning_tokens",
    "cache_read_input_tokens", "cache_creation_input_tokens", "cache_creation_tokens", "cache_creation_5m_tokens", "cache_creation_1h_tokens",
    "prompt_cache_hit_tokens", "prompt_cache_miss_tokens", "cache_write_tokens", "cache_write_30m_tokens", "cache_write_12h_tokens",
    "promptTokenCount", "toolUsePromptTokenCount", "candidatesTokenCount", "thoughtsTokenCount", "totalTokenCount", "cachedContentTokenCount",
    "prompt_token_count", "tool_use_prompt_token_count", "candidates_token_count", "thoughts_token_count", "total_token_count", "cached_content_token_count",
    "estimated", "usage_invalid", "cache_write_invalid", "ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens", "ttl_30m_tokens", "ttl_12h_tokens",
    "thinking_tokens", "token_counts_partial", "token_counts_missing",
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

function accountingEvidence(value, provider) {
  const project = source => {
    if (!source || typeof source !== "object" || Array.isArray(source)) return undefined;
    const result = {};
    for (const key of ["usage", "usageMetadata", "usage_metadata", "cpaUsageMetadata", "cpa_usage_metadata"]) {
      const usage = boundedUsageFields(source[key]);
      if (usage) result[key] = usage;
    }
    const groq = boundedUsageFields(source.x_groq?.usage);
    if (groq) result.x_groq = { usage: groq };
    if (typeof source.service_tier === "string" && source.service_tier.length <= 128) result.service_tier = source.service_tier;
    return result;
  };
  const result = project(value);
  if (!result) return null;
  if (value.type === "message_start" && value.message?.usage) {
    const usage = boundedUsageFields(value.message.usage);
    if (usage) { result.type = value.type; result.message = { usage }; }
  } else if (value.type === "message_delta" && result.usage) result.type = value.type;
  // Native response and envelope receipts outrank either error-local
  // fallback. Never search rejected input, tool examples or diagnostics.
  if (value.usage == null) {
    // extractUsage checks response.usage first and falls through on an
    // empty native report, but not on a measured zero.
    const nested = boundedUsageFields(value.error?.usage ?? value.response?.error?.usage);
    if (nested) result.usage = nested;
  }
  // Inference errors can carry a native usage report outside the common
  // usage object. Project only that provider's counters, never its content.
  if (provider === "commandcode") {
    for (const usage of [value.totalUsage, value.error?.totalUsage, value.usage, value.error?.usage]) {
      if (!usage || typeof usage !== "object" || Array.isArray(usage)) continue;
      if (usage.inputTokens === undefined && usage.outputTokens === undefined && usage.totalTokens === undefined &&
          !usage.inputTokenDetails && !usage.outputTokenDetails && usage.cachedInputTokens === undefined && usage.reasoningTokens === undefined) continue;
      const projected = toOpenAIUsage(usage, "commandcode");
      if (hasInvalidUsageCounters(projected)) {
        result.usage = { ...result.usage, usage_invalid: true };
        continue;
      }
      result.usage = projected;
      break;
    }
  } else if (provider === "ollama" || provider === "ollama-local") {
    const native = ollamaUsage(value);
    if (native) result.usage = { ...result.usage, ...native };
  } else if (provider === "qoder" && value.statusCodeValue != null) {
    const body = typeof value.body === "string" ? parseErrorJson(value.body) : value.body;
    const usage = boundedUsageFields(body?.usage ?? body?.error?.usage);
    if (usage) result.usage = { ...usage, ...result.usage };
  } else if (provider === "zed" && value.event && typeof value.event === "object") {
    const event = value.event;
    const usage = boundedUsageFields(event.response?.usage ?? event.message?.usage ?? event.usage);
    if (usage) result.usage = { ...usage, ...result.usage };
    const metadata = boundedUsageFields(event.usageMetadata ?? event.usage_metadata);
    if (metadata) result.usageMetadata = metadata;
  }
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

// A Google JSON array is a sequence of snapshots of one attempt, not a
// collection of unrelated billable requests. Preserve measured usage even if
// the error comes after the last usage frame. Don't certify arbitrary batches.
export function googleErrorAccounting(body) {
  const frames = body?.data && typeof body.data === "object" ? body.data : body;
  if (!frames || typeof frames !== "object") return null;
  if (!Array.isArray(frames)) {
    const projection = accountingEvidence(frames);
    const usage = mergeUsageSnapshot(null, projection);
    return { projection, usage, generated: hasResponseWork(frames) || hasIncurredUsage(usage), uncertain: false };
  }
  let usage = null;
  let serviceTier;
  let errors = 0;
  let uncertain = false;
  let generated = false;
  let responseId;
  for (const frame of frames) {
    if (!frame || typeof frame !== "object" || Array.isArray(frame)) { uncertain = true; continue; }
    const source = frame.data && typeof frame.data === "object" ? frame.data : frame;
    const id = source.response?.responseId ?? source.response?.response_id ?? source.responseId ?? source.response_id;
    if (id != null) {
      if (typeof id !== "string" || !id.trim() || (responseId && id !== responseId)) {
        uncertain = true;
        break;
      }
      responseId = id;
    }
    const candidates = source.response?.candidates ?? source.candidates;
    const error = googleRpcError(frame);
    if (error) errors++;
    if (hasResponseWork(source)) generated = true;
    const tier = source.response?.service_tier ?? source.service_tier;
    if (typeof tier === "string" && tier.length <= 128) serviceTier = tier;
    if (source.usage || source.usageMetadata || source.usage_metadata || source.cpaUsageMetadata || source.cpa_usage_metadata || source.error?.usage ||
        source.response?.usage || source.response?.usageMetadata || source.response?.usage_metadata || source.response?.error?.usage ||
        source.response?.cpaUsageMetadata || source.response?.cpa_usage_metadata) {
      const next = mergeUsageSnapshot(usage, accountingEvidence(source));
      if (next === null) uncertain = true;
      usage = next;
    } else if (!error && !Array.isArray(candidates)) uncertain = true;
  }
  return {
    projection: { ...(usage && { usage }), ...(serviceTier && { service_tier: serviceTier }) },
    usage, uncertain: uncertain || errors !== 1, generated: generated || hasIncurredUsage(usage),
  };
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
  else if (Number.isFinite(retryAfterSec) && retryAfterSec > 0 && Date.now() + retryAfterSec * 1000 <= 8.64e15
      && (statusCode === 429 || statusCode === 503)) {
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
function isCopilotContextOverflow(response, executor, body) {
  if (response.status !== 400 || executor?.provider !== "github") return false;
  const error = body?.error;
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

const REFUSED_PROMPT = "The upstream service refused this prompt.";

function publicPolicyReason(message) {
  return REQUEST_REFUSAL_PATTERN.test(message) ||
    /^(?:your|this|the) (?:prompt|request|content) (?:was flagged under|violates) (?:our|the|upstream) (?:usage|safety|content) polic(?:y|ies)\.?$/i.test(message) ||
    /^(?:(?:(?:the |this )?(?:prompt|request|content|image generation)) (?:was )?)?(?:refused|declined|blocked|rejected)\.?$/i.test(message);
}

// Only pass the provider's actual error object, not an assistant reply or
// rejected request. Keep the public reason, never the surrounding document.
export function requestRefusalDetails(error, provider) {
  // A string error can be a provider code alongside a separate message.
  // That code is authoritative even when the prose resembles a refusal.
  const text = typeof error?.error === "string" ? error.error.trim() : "";
  const stringCode = /^[a-z][\w.-]{0,127}$/i.test(text) ? text : undefined;
  const code = error?.code ?? error?.error_code ?? stringCode;
  const message = typeof error === "string" ? error : error?.message ?? error?.detail ?? (stringCode ? undefined : text);
  const type = error?.type ?? error?.status;
  if (!isRequestRefusal({ code, type, message })) return null;
  const status = HTTP_STATUS.BAD_REQUEST;
  // Exempt only the initial stock prefix. A later request_body: or input:
  // label still starts private data even if its value repeats that wording.
  const reason = safeClientMessage(message, { providerIds: provider ? [provider] : [], fallback: REFUSED_PROMPT })
    .replace(/^(invalid prompt:\s*your prompt was flagged\b)|["']?\b(?:(?:original|rejected|invalid)[ _-]+)?(?:prompt|input|user[ _-]*message|request[ _-]*body|payload)["']?\s*[:=].*$/gis, "$1")
    .trimEnd();
  const publicCode = code?.trim().toLowerCase() || ERROR_TYPES[status].code;
  // A content-policy diagnostic may contain private account data even
  // without a label. Apply the same rule before and after stream handoff.
  const showReason = reason && (publicCode !== "content_policy_violation" || publicPolicyReason(reason));
  return {
    status, statusCode: status, type: ERROR_TYPES[status].type, code: publicCode,
    message: showReason ? reason : REFUSED_PROMPT, noReplay: true, requestScoped: true,
  };
}

function challengeFailure(response) {
  return { statusCode: response.status, type: ERROR_TYPES[response.status].type, code: UPSTREAM_REQUEST_BLOCKED,
    requestScoped: true, noReplay: true, request_id: safeRequestId(response),
    message: "Request blocked: the upstream service did not accept this client." };
}

function requestRejection(status, body) {
  const error = body?.error;
  const message = typeof error?.message === "string" ? error.message.trim() : "";
  // Kimi's Messages surface reports this specific route miss as an auth
  // error. Never infer it from a partial phrase or an echoed request value.
  if (status === 401 && body?.type === "error" && error?.type === "authentication_error"
      && /^Your model id does not exist, recognized as [\w./:-]{1,128}\. Please set model id as `[\w./:-]{1,128}`\.?$/i.test(message)) {
    return { ...ERROR_TYPES[404], message: "The requested model ID does not exist. Select an available model.", requestScoped: true };
  }
  if (status === 400 && error?.code === "model_not_found" && error.type === "invalid_request_error"
      && /^unknown provider for model [\w./:-]{1,256}$/i.test(message)) {
    return { ...ERROR_TYPES[404], message: "The requested model is not available on this route.", requestScoped: true };
  }
  return null;
}

// Inspect only the actual response or exact scalar diagnostic. An ordinary
// origin error page with a CDN footer is not a browser challenge.
const HTML_DOCUMENT = /^\s*(?:(?:upstream error|\[\d{3}\]):\s*)?(?:<!doctype\s+html\b|<(?:html|head|title|body|script|h1)\b|<!--)/i;
const EDGE_CODE = /^(?:(?:upstream error|\[\d{3}\]):\s*)?(?:browser_signature_banned|error\s+(?:code\s*:\s*)?1010)$/i;
const CHALLENGE_PAGE = /\/cdn-cgi\/challenge-platform\/|\b_cf_chl_opt\b|(?:^|>)\s*(?:just a moment(?:\.{3}|…)?|error\s+(?:code\s*:\s*)?1010|browser_signature_banned)\s*(?:<|$)/i;

export function hasChallengeHeader(response) {
  return /(?:^|,)\s*challenge\s*(?:,|$)/i.test(response.headers?.get?.("cf-mitigated") || "");
}

export function isHtmlResponse(response, text = "") {
  return /^(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/i.test(response.headers?.get?.("content-type") || "") ||
    HTML_DOCUMENT.test(text);
}

export function isEdgeChallenge(response, parsed, text) {
  if (response.status !== HTTP_STATUS.FORBIDDEN && response.status !== HTTP_STATUS.SERVICE_UNAVAILABLE) return false;
  if (hasChallengeHeader(response)) return true;
  if (parsed === undefined && isHtmlResponse(response, text) && CHALLENGE_PAGE.test(text)) return true;
  const error = parsed?.error ?? parsed;
  if (error?.param != null || parsed?.param != null) return false;
  const message = typeof error === "string" ? error : error?.message ?? parsed?.message ?? (parsed === undefined ? text : null);
  return (typeof message === "string" && (EDGE_CODE.test(message.trim()) || (HTML_DOCUMENT.test(message) && CHALLENGE_PAGE.test(message)))) ||
    error?.code === "browser_signature_banned" || error?.type === "browser_signature_banned";
}

// A complete 429 may carry a reset in the error envelope rather than a
// header. Do not mine request fields, arbitrary metadata or quoted text.
// A body-provided millisecond interval is not an absolute epoch.
export function errorRetryAt(body, now = Date.now()) {
  if (!body || typeof body !== "object" || Array.isArray(body) || body.param != null) return null;
  let deadline = null;
  for (const source of [body, body.error]) {
    if (!source || typeof source !== "object" || Array.isArray(source)) continue;
    if (source.param != null || source.type === "invalid_request_error" || source.type === "invalid_argument") return null;
    const timestamp = parseQuotaTimestamp(source.retryAfter);
    if (timestamp > now) deadline = Math.max(deadline || 0, timestamp);
    for (const value of [source.retryAfterMs, source.retry_after_ms]) {
      if (Number.isSafeInteger(value) && value > 0 && value <= MAX_RATE_LIMIT_COOLDOWN_MS) {
        deadline = Math.max(deadline || 0, now + value);
      }
    }
  }
  return deadline;
}

export function isBinaryError(response, text) {
  return text.includes("\0") || /^(?:(?:audio|image|video)\/|application\/(?:octet-stream|pdf|zip)\b)/i.test(response.headers?.get?.("content-type") || "");
}

// A chained router can preserve an explicit terminal result in JSON even
// when its intermediary stripped x-should-retry. This can only stop replay;
// it never certifies a provider-specific account verdict.
export function hasErrorVeto(body) {
  if (hasExplicitVeto(body)) return true;
  const code = body?.error?.code ?? body?.response?.error?.code ?? body?.code;
  return typeof code === "string" && (NON_RETRYABLE_ROUTER_CODES.has(code) ||
    code === "upstream_delivery_unconfirmed" || code === "upstream_outcome_unknown");
}

export function errorStreamMode(response, text) {
  const type = response.headers?.get?.("content-type") || "";
  if (/^\s*(?:data:|event:|id:|retry:|:)/i.test(text) || /^text\/event-stream\b/i.test(type)) return "sse";
  if (/^application\/(?:x-)?ndjson\b/i.test(type) || /^\s*\{[^\r\n]*\}\s*[\r\n]\s*\{/.test(text)) return "ndjson";
  return null;
}

// An HTTP error may contain actual SSE or NDJSON events. They never grant
// permission to repeat the POST, refresh a grant or persist an account hold.
// Recover only native, same-generation accounting, not assistant/error text.
function errorStreamReceipt(text, mode, provider) {
  const parser = createSSEParser({ mode, allowIndentedData: true, responses: true });
  let usage = null, generation, tier;
  frames: for (const events of [parser.feed(text), parser.end()]) {
    for (const event of events) {
      const data = event.data.trim();
      if (!data) continue;
      if (data === "[DONE]") break frames;
      let frame;
      try { frame = parseSSEEvent(event); } catch { break frames; }
      const id = frame.response?.id ?? frame.response_id ?? frame.message?.id ?? frame.response?.responseId ??
        frame.response?.response_id ?? frame.responseId ?? frame.id;
      if (id != null) {
        if (typeof id !== "string" || !id.trim() || (generation && id !== generation)) break frames;
        generation = id;
      }
      const evidence = accountingEvidence(frame, provider);
      usage = mergeUsageSnapshot(usage, evidence);
      tier = evidence.response?.service_tier ?? evidence.service_tier ?? tier;
    }
  }
  return { usage, service_tier: tier };
}

/**
 * Parse upstream provider error response
 * @param {Response} response - Fetch response from provider
 * @param {object} [executor] - Optional executor with parseError() override for provider-specific parsing
 * @returns {Promise<{statusCode: number, message: string, type?: string, param?: string, code?: string|number, request_id?: string, resetsAtMs?: number}>}
 */
export async function parseUpstreamError(response, executor = null, onResponseBody = null, { signal, hasAdditionalWork } = {}) {
  const capture = await readBoundedErrorBody(response, onResponseBody ? MAX_UPSTREAM_ACCOUNTING_BYTES : MAX_UPSTREAM_ERROR_BYTES, signal);
  const framed = capture.complete && !capture.truncated && !signal?.aborted;
  // Never give a provider parser a prefix it could mistake for a complete
  // diagnostic. The larger accounting buffer is not a public-message budget.
  const bodyText = framed && capture.bytes <= MAX_UPSTREAM_ERROR_BYTES ? capture.body : "";
  const parsed = parseErrorJson(capture.body);
  const unmarked = unmarkedManagedRelayDenials.has(response);
  const challenge = isEdgeChallenge(response, parsed, capture.body);
  const html = isHtmlResponse(response, capture.body);
  const intercepted = html || hasChallengeHeader(response) || (parsed === undefined && isBinaryError(response, capture.body));
  const mode = parsed === undefined && !intercepted && errorStreamMode(response, capture.body);
  const complete = framed && !unmarked && !intercepted && !mode;
  const diagnosticComplete = complete && capture.bytes <= MAX_UPSTREAM_ERROR_BYTES;
  const inspectPolicyDenial = ["antigravity", "gemini-cli"].includes(executor?.provider) && response.status === 403 && complete;
  const inspectClaudeDenial = executor?.provider === "claude" && [400, 401, 403].includes(response.status) && complete;
  const inspectExtraUsage = executor?.provider === "claude" && response.status === HTTP_STATUS.BAD_REQUEST && diagnosticComplete;
  const google = GOOGLE_QUOTA_RESET_HINTS.providers.has(executor?.provider);
  const accounting = google && googleErrorAccounting(parsed);
  // The transport may not have needed to evaluate a retry (e.g. 401).
  // Preserve accepted work even when no billable split can be recovered.
  // Adapters may recognize additional billable work in a complete native
  // envelope. The predicate can only veto replay, never authorize it.
  const uncertain = capture.truncated === true || !capture.complete || signal?.aborted === true || (accounting ? accounting.uncertain
    : Array.isArray(parsed) || (parsed === undefined && !mode && !html && /^\s*(?:upstream error:\s*)?[\[{]/i.test(capture.body)));
  const explicitVeto = hasErrorVeto(parsed);
  if (!complete || challenge || uncertain || accounting?.generated || explicitVeto || hasResponseWork(parsed) ||
      (complete && parsed !== undefined && hasAdditionalWork?.(parsed))) retryVetoResponses.add(response);
  if (onResponseBody) {
    const projection = mode ? errorStreamReceipt(capture.body, mode, executor?.provider)
      : accounting?.projection ?? accountingEvidence(parsed, complete ? executor?.provider : null);
    onResponseBody(projection, { complete: capture.complete, uncertain });
  }
  if (intercepted || mode) {
    if (challenge) return challengeFailure(response);
    unreadErrorBodies.set(response, describeErrorBody(response, capture, undefined));
    return { statusCode: response.status, message: executor?.parseError ? `HTTP ${response.status}` : DEFAULT_ERROR_MESSAGES[response.status] || `HTTP ${response.status}`,
      request_id: safeRequestId(response), noReplay: true, requestScoped: true };
  }
  if (unmarked) {
    // An intermediary may be the source of this rejection. Accept an
    // actionable, redacted message only, never a credential verdict, retry
    // hint, grant renewal or provider-specific routing code.
    const candidate = framed && capture.body === bodyText ? googleRpcError(parsed)?.message ?? parsed?.message ?? bodyText : "";
    const diagnostic = readDiagnostics(response, undefined, typeof candidate === "string" ? candidate : "");
    if (!diagnostic.message) unreadErrorBodies.set(response, describeErrorBody(response, capture, parsed));
    return { statusCode: response.status, message: diagnostic.message || DEFAULT_ERROR_MESSAGES[response.status],
      request_id: diagnostic.request_id, noReplay: true, requestScoped: true };
  }
  // A complete accounting document may exceed the diagnostic limit. Never
  // promote an independently parseable prefix into routing evidence.
  const generic = httpDiagnostics(response, diagnosticComplete ? parsed : undefined, bodyText, executor?.provider);
  if (!complete || uncertain || accounting?.generated || explicitVeto) generic.noReplay = true;
  if (!generic.message) unreadErrorBodies.set(response, describeErrorBody(response, capture, parsed));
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
  const policyDenial = inspectPolicyDenial && readAntigravityPolicyDenial(parsed, executor.provider, response.status);
  if (policyDenial) return { ...policyDenial, statusCode: response.status, request_id: generic.request_id };
  if (complete) {
    const denial = !inspectPolicyDenial && classifyProviderAccess(executor?.provider, response.status, parsed);
    const source = !denial?.[ACCESS_DECISION] && (googleRpcError(parsed) ?? parsed ?? (diagnosticComplete ? bodyText : null));
    const refusal = source && requestRefusalDetails(source, executor?.provider);
    const failure = refusal || denial;
    if (failure) {
      retryVetoResponses.add(response);
      // An accounting-only capture can establish a refusal, not public text.
      if (refusal && !diagnosticComplete) refusal.message = REFUSED_PROMPT;
      return { ...failure, type: ERROR_TYPES[failure.status].type, statusCode: failure.status, request_id: generic.request_id };
    }
  }
  if (challenge) return challengeFailure(response);
  const rejection = diagnosticComplete && requestRejection(response.status, parsed);
  if (rejection) return { statusCode: response.status, ...rejection, request_id: generic.request_id };
  if (diagnosticComplete && response.status === 400 && !retryVetoed(response)) {
    const specific = classifySpecificBadRequest(parsed ?? bodyText);
    if (specific) {
      const missingModel = specific.code === ERROR_TYPES[404].code;
      return { statusCode: 400, ...specific, request_id: generic.request_id,
        message: missingModel ? "The requested model ID is not available on this route." : "Usage credits too low.",
        ...(missingModel ? { requestScoped: true } : { resetsAtMs: extractResetsAtMs(response, null) }) };
    }
  }
  if (diagnosticComplete && isCopilotContextOverflow(response, executor, parsed)) {
    generic.code = "context_length_exceeded";
  }
  if (executor?.provider === "groq" && response.status === 413 && capture.complete && !capture.truncated &&
      !signal?.aborted && isGroqRequestOverTokenBudget(generic)) {
    generic.code = GROQ_REQUEST_TOKEN_BUDGET_CODE;
  }
  const rpc = google && diagnosticComplete && googleRpcError(parsed);
  const routing = rpc && googleErrorRouting(executor.provider, response.status, rpc, response.headers);
  if (routing?.requestScoped) return { statusCode: response.status, ...generic, ...routing };
  if (routing?.noReplay) generic.noReplay = true;
  const { message, ...diagnostics } = generic;
  // Validation diagnostics are authoritative even when rejected input contains
  // quoted quota/reset phrases or a provider-specific parser would expand them.
  if (isRequestValidationError(response.status, message, diagnostics)) {
    return { statusCode: response.status, message: message || DEFAULT_ERROR_MESSAGES[response.status] || `HTTP ${response.status}`, ...diagnostics,
      ...([401, 403].includes(response.status) ? { requestScoped: true } : {}) };
  }
  if (OPENCODE_QUOTA_PROVIDERS.has(executor?.provider) && RESET_BEARING_STATUSES.has(response.status)) {
    const now = Date.now();
    const headerReset = openCodeRetryAt(response, now) ?? openCodeDeadline(generic.resetsAtMs, now);
    const openCode = diagnosticComplete && classifyOpenCodeQuota(response.status, parsed ?? bodyText, headerReset, now);
    if (openCode) return { ...diagnostics, ...openCode };
    if (executor.provider === "opencode" && response.status === 429 && diagnosticComplete && isOpenCodeOverload(bodyText)) {
      return { ...diagnostics, statusCode: 429, code: OPENCODE_OVERLOAD_CODE, type: "server_error",
        message: "The inference service is overloaded. Please try again later.", resetsAtMs: headerReset };
    }
    const hint = diagnosticComplete ? extractResetsAtMs(null, message, now) : null;
    if (response.status === 429 || hint || response.headers.has("retry-after") || response.headers.has("retry-after-ms")) {
      // An invalid/contradictory envelope cannot label itself as one of the
      // confirmed conditions shown by the dashboard.
      if (OPENCODE_LIMIT_CODES.has(diagnostics.code)) delete diagnostics.code;
      if (response.status === 429 && (diagnostics.param || diagnostics.type === ERROR_TYPES[400].type)) {
        return { statusCode: 429, ...diagnostics, message: message || DEFAULT_ERROR_MESSAGES[429],
          resetsAtMs: headerReset, requestScoped: true, noReplay: true };
      }
      const messageReset = openCodeDeadline(hint, now);
      const resetsAtMs = headerReset ?? messageReset;
      // Later routing layers also parse retry wording. Never let a rejected
      // interval reappear in an account lock or the client's Retry-After.
      const safe = hint && !messageReset ? null : message;
      const throttle = response.status === 429 || classifyAvailabilityError(response.status, message, diagnostics).kind === "quota";
      const reason = throttle && (!safe || /^rate limit exceeded\.?$/i.test(safe))
        ? `The upstream service rate limited this request. ${resetsAtMs ? "Wait until the reported reset." : "No reset time was provided."}`
        : safe || DEFAULT_ERROR_MESSAGES[response.status];
      return { statusCode: response.status, ...diagnostics, message: reason, resetsAtMs };
    }
  }
  const structuredReset = routing?.resetsAtMs ? routing : null;
  let structuredHeaderReset = structuredReset ? extractResetsAtMs(response, null) : null;
  if (structuredReset?.individualQuota && structuredHeaderReset <= structuredReset.resetsAtMs) structuredHeaderReset = null;
  const quotaEvidence = routing?.googleQuota ? { type: "quota_error", googleQuota: true } : null;
  if (quotaEvidence && rpc.status === "RESOURCE_EXHAUSTED" && Array.isArray(rpc.details) &&
      rpc.details.slice(0, GOOGLE_QUOTA_RESET_HINTS.maxDetails).some(detail => quotaDetail(detail) &&
        detail.reason === "QUOTA_EXHAUSTED") && (structuredReset || extractResetsAtMs(response, null))) {
    quotaEvidence[EXHAUSTED_QUOTA] = true;
  }
  if (google && [401, 403].includes(response.status) && !quotaEvidence) diagnostics.noReplay = true;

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
        // A Codex refusal can carry contradictory timing in HTTP headers,
        // embedded hints and prose. Do not repopulate a vetoed schedule.
        const veto = executor.provider === "codex" && parsed.noReplay === true;
        const resetsAtMs = veto ? null : parsed.resetsAtMs ?? structuredHeaderReset ?? hint?.resetsAtMs
          ?? (RESET_BEARING_STATUSES.has(response.status) || availability.kind ? extractResetsAtMs(response, msg) : null);
        return {
          statusCode: Number.isInteger(parsed.status) && parsed.status >= 400 && parsed.status <= 599 ? parsed.status : response.status,
          message: withLocationGateHint(msg),
          ...(veto || diagnostics.noReplay ? { noReplay: true } : {}),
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
    const resetsAtMs = diagnostics.resetsAtMs ?? extractResetsAtMs(response, finalMessage);
    if (resetsAtMs) return { statusCode: response.status, message: finalMessage, ...diagnostics, resetsAtMs, ...quotaEvidence };
  }

  return { statusCode: response.status, message: finalMessage, ...diagnostics, ...quotaEvidence };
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

function rpcCodeMatches(status, code) {
  return code == null || code === status ||
    (Number.isInteger(code) && GOOGLE_RPC_HTTP.get(GOOGLE_RPC_STATUSES[code]) === status);
}

export function parseAntigravityIndividualQuotaDeadline(status, error, now = Date.now()) {
  if (status !== 429 || !rpcCodeMatches(status, error?.code) || error?.status !== "RESOURCE_EXHAUSTED") return null;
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

function quotaDetail(detail) {
  const policy = GOOGLE_QUOTA_RESET_HINTS;
  return detail?.["@type"] === policy.errorInfoType && policy.domains.has(detail.domain) && policy.reasons.has(detail.reason);
}

function quotaIdentifier(value) {
  return typeof value === "string" && value.length <= 512 && /^[a-z0-9._:/-]+$/i.test(value);
}

function hardQuotaDetail(detail) {
  // A typed, domain-less exhaustion on an actual 429 can veto an early replay;
  // its metadata is not trusted to set a deadline or change another status.
  const policy = GOOGLE_QUOTA_RESET_HINTS;
  if (detail?.["@type"] !== policy.errorInfoType || (detail.domain != null && !policy.domains.has(detail.domain))) return false;
  if (detail.reason !== "RATE_LIMIT_EXCEEDED") return policy.reasons.has(detail.reason);
  const metadata = detail.metadata;
  return policy.domains.has(detail.domain) && (quotaIdentifier(metadata?.quotaMetric ?? metadata?.quota_metric)
    || quotaIdentifier(metadata?.quotaLimit ?? metadata?.quota_limit));
}

function diagnosticOnly(details) {
  if (details == null) return true;
  const policy = GOOGLE_QUOTA_RESET_HINTS;
  return Array.isArray(details) && details.length <= policy.maxDetails && details.every(detail =>
    detail?.["@type"] === "type.googleapis.com/google.rpc.RequestInfo" || detail?.["@type"] === policy.localizedMessageType);
}

function hardQuotaMessage(error) {
  return typeof error.message === "string" && /^QUOTA_(?:(?:ENDPOINT|PRODUCT|RECIPE)_)?EXHAUSTED\b/.test(error.message.trimStart());
}

// Header presence alone is not a reset signal. The retry hook and the
// request-scoped 429 classifier must agree on malformed or expired hints.
export function antigravityRetryAt(headers, now = Date.now()) {
  if (!headers?.get) return null;
  const standard = extractResetsAtMs({ headers }, null, now);
  if (standard != null) return standard;
  const millis = value => /^\d+(?:\.\d+)?$/.test(value || "") ? Math.ceil(Number(value) * 1000) : 0;
  const delay = millis(headers.get("x-ratelimit-reset-after"));
  if (delay && now + delay <= 8.64e15) return now + delay;
  const reset = millis(headers.get("x-ratelimit-reset"));
  return reset > now && reset <= 8.64e15 ? reset : null;
}

// Apply the same typed evidence before a transport retry, during HTTP error
// parsing and on an in-band Google failure. No arbitrary details become text.
export function googleErrorRouting(provider, status, error, headers, now = Date.now()) {
  if (!error) return null;
  // Numeric RPC 7/16 unequivocally denote authorization failures, even if a
  // proxy attached conflicting quota wording. HTTP 403 alone can also carry
  // genuine RESOURCE_EXHAUSTED metadata on Code Assist.
  if (error.status === "PERMISSION_DENIED" || error.status === "UNAUTHENTICATED" ||
      error.code === 7 || error.code === 16 ||
      ((error.code === 401 || error.code === 403) && status !== error.code)) return { noReplay: true };
  if (!rpcCodeMatches(status, error.code)) return null;
  if (status === 400 && (!error.status || error.status === "INVALID_ARGUMENT") && typeof error.message === "string") {
    const overflow = /^The input token count \((\d{1,12})\) exceeds the maximum number of tokens allowed \((\d{1,12})\)\.?$/i.exec(error.message.trim());
    if (overflow && Number(overflow[1]) > Number(overflow[2]) && Number(overflow[2]) > 0) {
      return { requestScoped: true, type: ERROR_TYPES[400].type, code: "context_length_exceeded",
        message: `Prompt is too long: ${overflow[1]} input tokens exceed the maximum of ${overflow[2]}.` };
    }
  }
  if (provider === "antigravity" && status === 429) {
    const policy = GOOGLE_QUOTA_RESET_HINTS;
    if (error.status === "RESOURCE_EXHAUSTED" && Array.isArray(error.details) &&
        error.details.slice(0, policy.maxDetails).some(detail => detail?.["@type"] === policy.errorInfoType &&
          policy.domains.has(detail.domain) && policy.billingReasons.has(detail.reason))) {
      // A depleted paid balance is neither a short transient nor proof of an
      // account ban. Never probe or replay the request against another seat.
      return { statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE, status: "UNAVAILABLE", requestScoped: true, noReplay: true,
        type: ERROR_TYPES[402].type, code: "insufficient_credits", message: "The upstream provider reported insufficient credits." };
    }
    const individual = parseAntigravityIndividualQuotaDeadline(status, error, now);
    if (individual) return individual;
    // This generic rejection is also returned for specific request content.
    // It cannot establish exhausted credential quota or justify a replay.
    if (error.status === "RESOURCE_EXHAUSTED" && error.message === "Resource has been exhausted (e.g. check quota)."
        && diagnosticOnly(error.details) && !antigravityRetryAt(headers, now)) {
      return { requestScoped: true, noReplay: true, code: "request_rate_limited", type: ERROR_TYPES[429].type };
    }
  }
  const deadline = parseGoogleRetryDeadline(status, error, now);
  if (deadline) return deadline;
  if (status === 429 && (hardQuotaMessage(error) ||
      (Array.isArray(error.details) && error.details.slice(0, GOOGLE_QUOTA_RESET_HINTS.maxDetails).some(hardQuotaDetail)))) {
    return { googleQuota: true };
  }
  return null;
}

// Only typed Google errors on known routes can affect the retry deadline.
// ProtoJSON readers accept both the JSON field name and the proto field name.
export function parseGoogleRetryDeadline(status, error, now = Date.now()) {
  const policy = GOOGLE_QUOTA_RESET_HINTS;
  if (!error || typeof error !== "object" || Array.isArray(error) || !Array.isArray(error.details)) return null;
  const timeout = (status === 408 || status === 504) && error.status === "DEADLINE_EXCEEDED";
  if (!rpcCodeMatches(status, error.code) && !(timeout && error.code === 4)) return null;
  const unavailable = timeout || (status === 503 && error.status === "UNAVAILABLE");
  const quotaStatus = policy.statuses.has(status) && ["RESOURCE_EXHAUSTED", "ABORTED"].includes(error.status);
  const alternateQuota = status === 429 && (error.status == null || error.status === "UNAVAILABLE");
  if (!unavailable && !quotaStatus && !alternateQuota) return null;
  let timestamp = 0;
  let retryDelay = 0;
  let metadataDelay = 0;
  let quotaError = false;
  for (const detail of error.details.slice(0, policy.maxDetails)) {
    if (!detail || typeof detail !== "object" || Array.isArray(detail)) continue;
    if (quotaDetail(detail)) {
      quotaError = true;
      for (const raw of [detail.metadata?.quotaResetTimeStamp, detail.metadata?.quota_reset_time_stamp]) {
        const value = parseQuotaTimestamp(raw);
        if (value > now) timestamp = Math.max(timestamp, value);
      }
      metadataDelay = Math.max(metadataDelay, parsePositiveGoogleDuration(detail.metadata?.quotaResetDelay), parsePositiveGoogleDuration(detail.metadata?.quota_reset_delay));
    }
    if (detail["@type"] === policy.retryInfoType) {
      retryDelay = Math.max(retryDelay, parsePositiveGoogleDuration(detail.retryDelay), parsePositiveGoogleDuration(detail.retry_delay));
    }
  }
  // ABORTED is ordinarily a conflict, not quota. Require typed quota evidence.
  if (error.status === "ABORTED" && !quotaError) return null;
  if (alternateQuota && !quotaError && !hardQuotaMessage(error)) return null;
  const delay = Math.max(retryDelay, metadataDelay);
  if (!timestamp && !delay) return null;
  let resetsAtSource = "google.rpc.ErrorInfo.metadata.quotaResetDelay";
  if (timestamp >= now + delay) resetsAtSource = "google.rpc.ErrorInfo.metadata.quotaResetTimeStamp";
  else if (retryDelay >= metadataDelay) resetsAtSource = "google.rpc.RetryInfo.retryDelay";
  return {
    resetsAtMs: Math.min(Math.max(timestamp, now + delay), now + MAX_RATE_LIMIT_COOLDOWN_MS),
    resetsAtSource,
    ...(quotaStatus || alternateQuota ? { googleQuota: true } : {}),
  };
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
    const path = entry.loc.slice(0, pathSegments).filter(segment =>
      (typeof segment === "string" && DETAIL_PATH_SEGMENT.test(segment)) || (Number.isSafeInteger(segment) && segment >= 0)).join(".");
    return path ? `${path}: ${message}` : message;
  }).filter(Boolean).join("; ");
}

// Operator-only evidence, held by response so it can never join the client
// diagnostics: size, media type and top-level key names, without any value.
const unreadErrorBodies = new WeakMap();

function describeErrorBody(response, { bytes, complete, truncated }, json) {
  const mediaType = (response.headers.get("content-type") || "").split(";", 1)[0].trim();
  let keys = "none";
  if (bytes <= MAX_UPSTREAM_ERROR_BYTES && json && typeof json === "object" && !Array.isArray(json)) {
    const names = Object.keys(json);
    const { keys: limit } = UPSTREAM_ERROR_DETAIL_LIMITS;
    keys = names.slice(0, limit)
      .map(name => DETAIL_PATH_SEGMENT.test(name) && safeDiagnostic(name) === name ? name : "[unprintable]")
      .concat(names.length > limit ? [`+${names.length - limit} more`] : []).join(", ") || "none";
  }
  return `${bytes}${truncated || !complete ? "+" : ""} bytes, content-type ${/^[\w.+-]{1,64}\/[\w.+-]{1,64}$/.test(mediaType) ? mediaType : "unknown"}, JSON keys: ${keys}`;
}

/** Shape of an upstream error body that had no readable message, for the operator log only. */
export function unreadErrorBodyShape(response) {
  return unreadErrorBodies.get(response);
}

export function parseErrorJson(bodyText) {
  // A chained gateway can prefix a complete JSON envelope. Never search for
  // JSON inside diagnostics, quotes, or an arbitrary body fragment.
  try { return JSON.parse(bodyText.replace(/^\s*(?:upstream error|\[\d{3}\]):\s*(?=[{[])/i, "")); }
  catch { return undefined; }
}

function httpDiagnostics(response, body, bodyText, provider) {
  const diagnostics = readDiagnostics(response, body, bodyText);
  // Typed Google RPC metadata has its own deadline contract. A lookalike
  // compatible-node field must not override it or an ambiguous rejection.
  if (response.status === HTTP_STATUS.RATE_LIMITED && !GOOGLE_QUOTA_RESET_HINTS.providers.has(provider)) {
    const reset = errorRetryAt(body);
    if (reset) diagnostics.resetsAtMs = extractResetsAtMs(response, null) ?? reset;
  }
  return diagnostics;
}

export function parseUpstreamErrorBody(response, bodyText, provider) {
  return httpDiagnostics(response, parseErrorJson(bodyText), bodyText, provider);
}

export function googleInBandFailure(data, provider, status, rpc) {
  const accounting = googleErrorAccounting(data);
  const policy = readAntigravityPolicyDenial(data, provider);
  const refusal = !policy && requestRefusalDetails(rpc, provider);
  if (refusal) return { status: refusal.status, error: refusal, googleRpc: true, usage: accounting.usage, requestScoped: true };
  const routing = policy || googleErrorRouting(provider, status, rpc);
  if (policy) status = 403;
  else if (routing?.statusCode) status = routing.statusCode;
  else if (routing?.googleQuota) status = 429;
  const auth = status === 401 || status === 403;
  const error = policy || {
    ...readDiagnostics({ status }, { error: rpc }),
    ...(GOOGLE_RPC_HTTP.has(rpc.status) && { status: rpc.status }),
    ...routing,
  };
  error.message ||= DEFAULT_ERROR_MESSAGES[status] || "Upstream response failed";
  if (routing?.googleQuota) {
    error.type = ERROR_TYPES[429].type;
    error.status = "RESOURCE_EXHAUSTED";
    error.code = 429;
  }
  if (auth || accounting.generated || accounting.uncertain) error.noReplay = true;
  return {
    status, error, googleRpc: true, usage: accounting.usage,
    ...(policy?.code !== UPSTREAM_ACCOUNT_POLICY_DENIED && (error.requestScoped || auth || routing?.noReplay)
      ? { requestScoped: true } : {}),
    ...(error.googleQuota && { googleQuota: true }),
    ...(error.resetsAtMs && { resetsAtMs: error.resetsAtMs }),
    ...(policy?.code === UPSTREAM_ACCOUNT_POLICY_DENIED && { antigravityPolicyDenied: true }),
  };
}

function readDiagnostics(response, json, bodyText) {
  if (json === undefined) {
    // Plain-text validation/quota messages are useful, but an HTML error page,
    // stack trace or arbitrary response body is not a public diagnostic.
    const message = bodyText.length <= 500 && !/<\/?[A-Za-z][^>]*>|[\r\n]|^\s*(?:upstream error:\s*)?[\[{]|\b(?:stack|traceback|debug)\b/i.test(bodyText)
      && /\b(?:invalid|unsupported|must|minimum|maximum|quota|rate limit|usage limit|insufficient credits?|not found|unknown model|unavailable)\b/i.test(bodyText)
      ? safeMessageDiagnostic(bodyText) : undefined;
    return { message, request_id: safeRequestId(response) };
  }
  const source = googleRpcError(json) ?? json;
  const detail = source?.detail ?? json?.detail;
  const validationList = (response.status === 400 || response.status === 422) && Array.isArray(detail)
    && detail.slice(0, UPSTREAM_ERROR_DETAIL_LIMITS.entries).some(entry => Array.isArray(entry?.loc) && typeof entry.msg === "string");
  return {
    message: safeMessageDiagnostic(source?.message || json?.message || (typeof json?.error === "string" ? json.error : typeof json === "string" ? json : "")
      || readErrorDetail(detail)),
    type: safeDiagnostic(source?.type || source?.status),
    param: safeDiagnostic(source?.param),
    code: safeDiagnosticCode(source?.code) ?? (validationList ? "validation_error" : undefined),
    request_id: safeRequestId(response, source?.request_id || json?.request_id),
  };
}

// Upstream statuses that legitimately carry a retry/reset hint. 403 is included
// because several providers (Anthropic org limits, Antigravity quota) report
// quota exhaustion there instead of 429, and 402 for credit/billing resets.
const RESET_BEARING_STATUSES = new Set([402, 403, 429, 500, 502, 503, 504, 529]);

function safeDiagnostic(value) {
  return redactClientDiagnostic(value) || undefined;
}

// Redaction or the public length limit can cut through a quoted rejected value.
// Replace that partial value only when the original diagnostic had a complete
// quotation. Otherwise its quota/context words could become unquoted routing
// evidence. Never reintroduce the redacted suffix.
function safeMessageDiagnostic(value) {
  if (typeof value === "string" && /^\s*(?:upstream error|\[\d{3}\]):\s*[\[{]/i.test(value)) {
    value = value.length <= MAX_UPSTREAM_ERROR_BYTES ? googleRpcError(parseErrorJson(value))?.message : undefined;
  }
  if (typeof value === "string") {
    // A proxy may put the entire login/error page or the original request
    // inside its JSON message. Never log or return that document as prose.
    if (/<!doctype\s+html\b|<(?:html|body|head|script)\b/i.test(value)) return undefined;
    value = value.replace(/\b(?:(?:set-)?cookie\s*[:=]|(?:request[_ -]?body|payload|rejected[_ -]?input)\s*[:=]\s*[\[{])[\s\S]*$/i, "");
  }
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
  return code === UPSTREAM_ACCOUNT_POLICY_DENIED || code === UPSTREAM_REQUEST_BLOCKED ? undefined : code;
}

function safeRequestId(response, value) {
  const valid = id => typeof id === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(id) && safeDiagnostic(id) === id;
  if (valid(value)) return value;
  for (const name of ["x-request-id", "request-id", "x-correlation-id"]) {
    const id = response?.headers?.get(name);
    if (valid(id)) return id;
  }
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
  const resetCandidate = resetsAtMs ?? (availability.kind && !diagnostics.noReplay ? extractResetsAtMs(null, message) : null);
  const reset = (status === 429 || status === 503) && Number.isFinite(resetCandidate) && resetCandidate <= 8.64e15 && resetCandidate > Date.now()
    ? resetCandidate : null;
  const responseDiagnostics = status !== Number(statusCode) ? {
    ...diagnostics, ...ERROR_TYPES[status], code: availability.code || ERROR_TYPES[status]?.code,
  } : diagnostics;
  const response = errorResponse(status, message, responseDiagnostics, reset ? (reset - Date.now()) / 1000 : null);
  if (diagnostics.noReplay === true) response.headers.set("x-should-retry", "false");
  return {
    success: false,
    status,
    error: message,
    resetsAtMs: reset,
    diagnostics: responseDiagnostics,
    response,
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
  // A gateway cooldown can be guessed backoff, not a measured quota reset.
  const msg = retryAfterSec && retryAfterHuman ? `${message} (retry after ${Math.ceil(retryAfterSec)}s)` : message;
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
  // A transport's raw cause can contain addresses, proxy credentials or
  // request fragments. Only a recognizable network code is diagnostic.
  const networkCode = value => typeof value === "string" &&
    /^(?:UND_ERR_[A-Z_]{1,48}|E(?:CONNRESET|CONNREFUSED|TIMEDOUT|HOSTUNREACH|NETUNREACH|PIPE|AI_AGAIN|NOTFOUND))$/.test(value);
  const code = /^\d{3}$/.test(statusCode) ? statusCode : networkCode(error.code) ? error.code : "FETCH_FAILED";
  const message = safeMessageDiagnostic(error.message) || "Upstream request failed";
  const cause = error.cause?.code;
  return `[${code}]: ${message}${networkCode(cause) ? ` (cause: ${cause})` : ""}`;
}
