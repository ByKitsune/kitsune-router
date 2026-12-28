import { FORMATS } from "../formats.js";
import { googleRpcError } from "../../services/googleEligibility.js";
import { googleInBandFailure, requestRefusalDetails } from "../../utils/error.js";
import { sanitizeClientError } from "../../utils/clientErrors.js";
import { classifyClaudeRequestDenial, claudeAccessDetails } from "../../services/claudeAccountPolicy.js";
import { toOpenAIUsage } from "./usage.js";
import { toResponsesUsage } from "./responsesUsage.js";
import {
  ERROR_EVENT_METADATA, ERROR_TYPES, GOOGLE_QUOTA_RESET_HINTS, GOOGLE_RPC_HTTP, GOOGLE_RPC_STATUSES,
  OPENCODE_FREE_LIMIT_MESSAGE, OPENCODE_QUOTA_CODES, OPENCODE_QUOTA_PROVIDERS,
} from "../../config/errorConfig.js";
import { classifyOpenCodeQuota, OPENCODE_QUOTA } from "../../utils/opencodeQuota.js";
import { codexQuotaCode } from "../../utils/codexQuota.js";
import { classifyProviderAccess, ACCESS_DECISION } from "../../services/providerAccess.js";

const STATUS_BY_TYPE = new Map();
const STATUS_BY_CODE = new Map();
for (const [status, diagnostic] of Object.entries(ERROR_TYPES)) {
  if (!STATUS_BY_TYPE.has(diagnostic.type)) STATUS_BY_TYPE.set(diagnostic.type, Number(status));
  STATUS_BY_CODE.set(diagnostic.code, Number(status));
}
const REQUEST_ERROR_CODES = new Set(["invalid_request_error", "unsupported_parameter", "invalid_thinking_budget", "invalid_output_budget", "context_length_exceeded"]);

// Anthropic's documented error types differ from the OpenAI-compatible types
// in ERROR_TYPES (notably server_error). Keep this mapping at the client
// serialization boundary so the original failure still drives classification.
// https://platform.claude.com/docs/en/api/errors#http-errors
const CLAUDE_ERROR_BY_STATUS = new Map([
  [400, ERROR_TYPES[400].type],
  [401, ERROR_TYPES[401].type],
  [402, ERROR_TYPES[402].type],
  [403, ERROR_TYPES[403].type],
  [404, "not_found_error"],
  [409, "conflict_error"],
  [413, "request_too_large"],
  [429, ERROR_TYPES[429].type],
  [500, "api_error"],
  [504, "timeout_error"],
  [529, "overloaded_error"],
]);
const CLAUDE_ERROR_TYPES = new Set(CLAUDE_ERROR_BY_STATUS.values());
for (const [status, type] of CLAUDE_ERROR_BY_STATUS) STATUS_BY_TYPE.set(type, status);

// Gemini uses the HTTP code and a google.rpc.Code name in its JSON errors.
const GEMINI_ERROR_BY_STATUS = new Map([
  [400, "INVALID_ARGUMENT"], [401, "UNAUTHENTICATED"], [403, "PERMISSION_DENIED"],
  [404, "NOT_FOUND"], [409, "ABORTED"], [413, "INVALID_ARGUMENT"],
  [429, "RESOURCE_EXHAUSTED"], [499, "CANCELLED"], [500, "INTERNAL"],
  [501, "UNIMPLEMENTED"], [502, "UNAVAILABLE"], [503, "UNAVAILABLE"],
  [504, "DEADLINE_EXCEEDED"], [529, "UNAVAILABLE"],
]);
function errorStatus(error, google = false) {
  const codexQuota = codexQuotaCode(error);
  // Some SSE providers serialize the HTTP status as a string. Accept only
  // three decimal digits; malformed values still use the existing safe fallback.
  for (const raw of [error.status, error.status_code, error.statusCode, error.code]) {
    const explicit = typeof raw === "string" && /^\d{3}$/.test(raw.trim()) ? Number(raw.trim()) : raw;
    if (Number.isInteger(explicit) && explicit >= 400 && explicit <= 599) return explicit === 400 && codexQuota ? 429 : explicit;
  }
  if (google) {
    const rpc = GOOGLE_RPC_HTTP.get(error.status) || (Number.isInteger(error.code) && GOOGLE_RPC_HTTP.get(GOOGLE_RPC_STATUSES[error.code]));
    if (rpc) return rpc;
  }
  if (codexQuota) return 429;
  if (REQUEST_ERROR_CODES.has(error.code)) return 400;
  return STATUS_BY_CODE.get(error.code) || STATUS_BY_TYPE.get(error.type) || 502;
}

export function extractResponseError(chunk, provider = null) {
  const data = chunk?.data && typeof chunk.data === "object" ? chunk.data : chunk;
  if (!data || typeof data !== "object") return null;
  if (GOOGLE_QUOTA_RESET_HINTS.providers.has(provider)) {
    const rpc = googleRpcError(data);
    if (rpc) return googleInBandFailure(data, provider, errorStatus(rpc, true), rpc);
  }
  let error = data.error;
  if (!error && data.type === "error") error = data.response?.error;
  const flat = data.type === "error" && !error;
  if (flat) {
    const { type: _type, sequence_number: _sequence, ...details } = data;
    error = details;
  }
  if (!error && (data.type === "response.failed" || data.response?.status === "failed")) {
    error = data.response?.error || { message: "Upstream response failed without error details", type: "server_error", code: "upstream_error" };
  }
  if (!error && OPENCODE_QUOTA_PROVIDERS.has(provider) && Array.isArray(data.choices)) {
    for (const choice of data.choices) {
      error = choice?.error || choice?.delta?.error;
      if (error) break;
    }
  }
  if (!error) return null;
  error = typeof error === "object" ? error : { message: String(error) };
  const status = errorStatus(error);
  // A native error event may only carry a provider code. Never use the
  // generic 502 fallback as if it were a confirmed status from Anthropic.
  const reported = status === 502 && error.status == null && error.status_code == null && error.statusCode == null ? 200 : status;
  const claudeAccessFailure = provider === "claude" ? classifyClaudeRequestDenial(reported, data) : null;
  if (claudeAccessFailure) {
    const { status: failureStatus, clientCode, clientMessage } = claudeAccessDetails(claudeAccessFailure);
    return { error: { type: ERROR_TYPES[failureStatus].type, code: clientCode, message: clientMessage }, status: failureStatus,
      usage: data.usage, claudeAccessFailure };
  }
  const denial = classifyProviderAccess(provider, 200, data);
  const usage = data.response?.usage ?? data.usage ?? error.usage;
  const refusal = !denial?.[ACCESS_DECISION] && requestRefusalDetails(error, provider);
  if (refusal) return { error: refusal, status: refusal.status, requestScoped: true, flat, usage };
  if (denial) {
    const blocked = { ...denial, type: ERROR_TYPES[denial.status].type };
    return { error: blocked, status: denial.status, usage, flat,
      ...(denial.requestScoped && { requestScoped: true }) };
  }
  if (OPENCODE_QUOTA_PROVIDERS.has(provider)) {
    // Only the error or failure event owns quota metadata. A Responses
    // snapshot can echo arbitrary caller metadata, including "resetsAt".
    const metadata = data[ERROR_EVENT_METADATA] ?? (data.object == null && !data.choices ? data.metadata : null);
    const quota = error[OPENCODE_QUOTA] ? error
      : classifyOpenCodeQuota(reported, { error, metadata });
    if (quota) {
      // An error inside a successful HTTP body can follow partial generation.
      // Keep the typed evidence for cooldowns without authorizing a replay.
      // A frame alone cannot determine whether an HTTP reset was supplied.
      const message = quota.code === OPENCODE_QUOTA_CODES.free ? OPENCODE_FREE_LIMIT_MESSAGE : quota.message;
      return { error: { ...quota, message, noReplay: true }, status: quota.statusCode, flat, usage,
        resetsAtMs: quota.resetsAtMs, ...(quota.requestScoped && { requestScoped: true }) };
    }
  }
  return { error, status, response: data.response, usage: data.usage, flat };
}

export const FAILED_CHAT_REASONS = new Set(["network_error", "error", "server_error", "timeout"]);

// Some Chat gateways put a terminal error on an individual choice, even
// after text. The enclosing reply can contain metered work or sibling output.
// Do not forward the rejected message, or use metadata from a different choice.
export function chatChoiceFailure(data, provider) {
  if (!Array.isArray(data?.choices)) return null;
  for (const choice of data.choices) {
    const error = choice?.error || choice?.delta?.error || choice?.message?.error;
    if (error) {
      const failure = extractResponseError({ error, usage: data.usage, choices: data.choices }, provider);
      return { ...failure, ...(failure.status !== 429 && { requestScoped: true }), error: { ...failure.error, noReplay: true } };
    }
    if (!choice || typeof choice !== "object" || Array.isArray(choice) ||
        FAILED_CHAT_REASONS.has(choice.finish_reason) || FAILED_CHAT_REASONS.has(choice.native_finish_reason) ||
        (choice.finish_reason != null && choice.finish_reason !== "" &&
          (typeof choice.finish_reason !== "string" || !choice.finish_reason.trim()))) {
      return { status: 502, error: { ...ERROR_TYPES[502], code: "upstream_generation_failed",
        message: "The upstream service failed to complete the answer.", noReplay: true } };
    }
  }
  return null;
}

export function geminiResponseError(error, code, message) {
  const status = GOOGLE_RPC_HTTP.has(error.status) ? error.status
    : GEMINI_ERROR_BY_STATUS.get(code) || "UNKNOWN";
  return { error: { code, message, status } };
}

export function responseErrorToClient(format, failure, state) {
  const { response } = failure;
  // Google routing fields (quota/eligibility evidence, reset instants) are
  // internal. Never forward them with a translated terminal error.
  const error = failure.googleRpc || failure.error?.[ACCESS_DECISION] || failure.error?.[OPENCODE_QUOTA] || failure.requestScoped
    ? sanitizeClientError(failure.error, { status: failure.status }) : failure.error;
  if (format === FORMATS.GEMINI) {
    return geminiResponseError(failure.error, failure.status ?? errorStatus(error), error.message);
  }
  // Do not forward private fields found beside counters in a refused reply.
  const raw = failure.usage;
  const usage = response?.usage ? toOpenAIUsage(response.usage, "responses")
    : raw && (failure.requestScoped || failure.error?.[ACCESS_DECISION] || failure.error?.[OPENCODE_QUOTA] || failure.claudeAccessFailure)
      ? toOpenAIUsage(raw, raw.input_tokens != null || raw.output_tokens != null ? "responses" : "openai") : raw;
  if (format === FORMATS.CLAUDE) {
    const status = Number(failure.status ?? errorStatus(error));
    const type = CLAUDE_ERROR_TYPES.has(error.type) ? error.type
      : CLAUDE_ERROR_BY_STATUS.get(status) || (status >= 400 && status < 500 ? ERROR_TYPES[400].type : "api_error");
    return { type: "error", error: { ...error, type } };
  }
  if (format === FORMATS.OPENAI_RESPONSES || format === FORMATS.CODEX) {
    const nativeUsage = response?.usage || toResponsesUsage(usage, true);
    return { event: "response.failed", data: { type: "response.failed", response: {
      ...response, id: response?.id || state?.responseId || state?.id || `resp_${Date.now()}`,
      status: "failed", error, ...(nativeUsage ? { usage: nativeUsage } : {}),
    } } };
  }
  return { error, ...(usage ? { usage } : {}) };
}
