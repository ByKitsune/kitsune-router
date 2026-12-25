import { FORMATS } from "../formats.js";
import { readAntigravityPolicyDenial } from "../../utils/antigravityPolicy.js";
import { classifyClaudeRequestDenial, claudeAccessDetails } from "../../services/claudeAccountPolicy.js";
import { toOpenAIUsage } from "./usage.js";
import { ERROR_TYPES } from "../../config/errorConfig.js";
import { codexQuotaCode } from "../../utils/codexQuota.js";
import { isRequestRefusal } from "../../services/accountFallback.js";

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

// Gemini uses the HTTP code and a google.rpc.Code name in its JSON errors.
const GEMINI_ERROR_BY_STATUS = new Map([
  [400, "INVALID_ARGUMENT"], [401, "UNAUTHENTICATED"], [403, "PERMISSION_DENIED"],
  [404, "NOT_FOUND"], [409, "ABORTED"], [413, "INVALID_ARGUMENT"],
  [429, "RESOURCE_EXHAUSTED"], [499, "CANCELLED"], [500, "INTERNAL"],
  [501, "UNIMPLEMENTED"], [502, "UNAVAILABLE"], [503, "UNAVAILABLE"],
  [504, "DEADLINE_EXCEEDED"], [529, "UNAVAILABLE"],
]);
const GEMINI_ERROR_STATUSES = new Set([
  ...GEMINI_ERROR_BY_STATUS.values(), "UNKNOWN", "ALREADY_EXISTS",
  "FAILED_PRECONDITION", "OUT_OF_RANGE", "DATA_LOSS",
]);

function errorStatus(error) {
  const codexQuota = codexQuotaCode(error);
  if (!codexQuota && isRequestRefusal(error)) return 400;
  // Some SSE providers serialize the HTTP status as a string. Accept only
  // three decimal digits; malformed values still use the existing safe fallback.
  for (const raw of [error.status, error.status_code, error.statusCode, error.code]) {
    const explicit = typeof raw === "string" && /^\d{3}$/.test(raw.trim()) ? Number(raw.trim()) : raw;
    if (Number.isInteger(explicit) && explicit >= 400 && explicit <= 599) return explicit === 400 && codexQuota ? 429 : explicit;
  }
  if (codexQuota) return 429;
  if (REQUEST_ERROR_CODES.has(error.code)) return 400;
  return STATUS_BY_CODE.get(error.code) || STATUS_BY_TYPE.get(error.type) || 502;
}

export function extractResponseError(chunk, provider = null) {
  const data = chunk?.data && typeof chunk.data === "object" ? chunk.data : chunk;
  if (!data || typeof data !== "object") return null;
  const antigravityPolicy = provider === "antigravity" && readAntigravityPolicyDenial(data);
  if (antigravityPolicy) return { error: antigravityPolicy, status: 403, antigravityPolicyDenied: true };
  let error = data.error;
  const flat = data.type === "error" && !error;
  if (flat) {
    const { type: _type, sequence_number: _sequence, ...details } = data;
    error = details;
  }
  if (!error && (data.type === "response.failed" || data.response?.status === "failed")) {
    error = data.response?.error || { message: "Upstream response failed without error details", type: "server_error", code: "upstream_error" };
  }
  if (!error) return null;
  error = typeof error === "object" ? error : { message: String(error) };
  const status = errorStatus(error);
  const claudeAccessFailure = provider === "claude" ? classifyClaudeRequestDenial(status, error) : null;
  if (claudeAccessFailure) {
    const { status: failureStatus, clientCode, clientMessage } = claudeAccessDetails(claudeAccessFailure);
    return { error: { type: ERROR_TYPES[failureStatus].type, code: clientCode, message: clientMessage }, status: failureStatus,
      usage: data.usage, claudeAccessFailure };
  }
  return { error, status, response: data.response, usage: data.usage, flat };
}

export function geminiResponseError(error, code, message) {
  const status = GEMINI_ERROR_STATUSES.has(error.status) ? error.status
    : GEMINI_ERROR_BY_STATUS.get(code) || "UNKNOWN";
  return { error: { code, message, status } };
}

export function responseErrorToClient(format, failure, state) {
  const { error, response } = failure;
  if (format === FORMATS.GEMINI) {
    return geminiResponseError(error, failure.status ?? errorStatus(error), error.message);
  }
  const usage = response?.usage ? toOpenAIUsage(response.usage, "responses") : failure.usage;
  if (format === FORMATS.CLAUDE) {
    const status = Number(failure.status ?? errorStatus(error));
    const type = CLAUDE_ERROR_TYPES.has(error.type) ? error.type
      : CLAUDE_ERROR_BY_STATUS.get(status) || (status >= 400 && status < 500 ? ERROR_TYPES[400].type : "api_error");
    return { type: "error", error: { ...error, type } };
  }
  if (format === FORMATS.OPENAI_RESPONSES || format === FORMATS.CODEX) {
    const nativeUsage = response?.usage || (usage ? {
      input_tokens: usage.prompt_tokens ?? usage.input_tokens ?? 0,
      output_tokens: usage.completion_tokens ?? usage.output_tokens ?? 0,
      total_tokens: usage.total_tokens ?? (usage.prompt_tokens || 0) + (usage.completion_tokens || 0),
      ...(usage.prompt_tokens_details ? { input_tokens_details: usage.prompt_tokens_details } : {}),
      ...(usage.completion_tokens_details ? { output_tokens_details: usage.completion_tokens_details } : {}),
    } : null);
    return { event: "response.failed", data: { type: "response.failed", response: {
      ...response, id: response?.id || state?.responseId || state?.id || `resp_${Date.now()}`,
      status: "failed", error, ...(nativeUsage ? { usage: nativeUsage } : {}),
    } } };
  }
  return { error, ...(usage ? { usage } : {}) };
}
