import {
  ERROR_TYPES, GOOGLE_QUOTA_RESET_HINTS, OPENCODE_FREE_LIMIT_ERROR, OPENCODE_FREE_LIMIT_MESSAGE,
  OPENCODE_FREE_LIMIT_NO_RESET_MESSAGE, OPENCODE_FREE_LIMIT_PREFIX, OPENCODE_MAX_RESET_MS, OPENCODE_QUOTA_CODES,
} from "../config/errorConfig.js";
import { extractResetsAtMs, retryAfterDateMs } from "../services/accountFallback.js";
import { parseQuotaTimestamp } from "./quotaTimestamp.js";

// Public error codes can also come from relays. Only a complete matching
// envelope should create persistent shared state. Symbols do not cross JSON.
export const OPENCODE_QUOTA = Symbol.for("kitsunerouter.openCodeQuota");

export function openCodeDeadline(value, now, maxDelay = OPENCODE_MAX_RESET_MS) {
  return Number.isSafeInteger(value) && value > now && value <= 8.64e15 && value - now <= maxDelay ? value : null;
}

export function openCodeRetryAt(response, now = Date.now(), maxDelay = OPENCODE_MAX_RESET_MS) {
  const millis = response.headers.get("retry-after-ms")?.trim();
  const ms = /^\d+$/.test(millis || "") ? openCodeDeadline(now + Number(millis), now, maxDelay) : null;
  return ms ?? openCodeDeadline(retryAfterDateMs(response.headers.get("retry-after"), now), now, maxDelay);
}

const isRecord = value => !!value && typeof value === "object" && !Array.isArray(value);
const overloadText = /^The inference service is overloaded\.?(?: Please try again later\.?)?$/i;
const overloadTypes = new Set(["server_error", "overloaded_error", "rate_limit_error"]);
const overloadCodes = new Set(["model_overloaded", "server_is_overloaded", "overloaded_error"]);

// Replay additionally requires the shared bounded inspection to rule out
// generated output, metered work, incomplete framing, and explicit vetoes.
export function isOpenCodeOverload(text) {
  if (!text || text.length > 8192) return false;
  if (overloadText.test(text.trim())) return true;
  let body;
  try { body = JSON.parse(text); } catch { return false; }
  const error = body?.error;
  if (!isRecord(error)) return false;
  for (const item of [body, error]) {
    if (item.param != null || item.metadata?.resetsAt != null) return false;
    if (item.type != null && item.type !== "error" && !overloadTypes.has(item.type)) return false;
    if (item.code != null && !overloadCodes.has(item.code)) return false;
    const status = item.status ?? item.status_code ?? item.statusCode;
    if (status != null && status !== 429 && status !== "429") return false;
  }
  return typeof error.message === "string" && overloadText.test(error.message.trim());
}

// HTTP, buffered JSON, and complete SSE error frames share these rules.
// Never search an echoed request, a quoted example, or arbitrary details.
export function classifyOpenCodeQuota(status, body, headerReset = null, now = Date.now()) {
  const error = isRecord(body?.error) ? body.error : body;
  if (error?.param != null || Array.isArray(error)) return null;
  const info = error?.status === "RESOURCE_EXHAUSTED" && error.code === 429 && Array.isArray(error.details)
    ? error.details.slice(0, GOOGLE_QUOTA_RESET_HINTS.maxDetails).find(detail =>
      detail?.["@type"] === GOOGLE_QUOTA_RESET_HINTS.errorInfoType && detail.domain === "opencode.ai")
    : null;
  const genericType = error?.type == null || error.type === "error" || error.type === ERROR_TYPES[429].type;
  const subtype = info?.reason ?? (genericType ? error?.code : error.type);
  const rawMessage = typeof body === "string" ? body : typeof body?.error === "string" ? body.error : error?.message;
  const message = typeof rawMessage === "string" ? rawMessage.trim().replace(/^\[429\]:\s*/, "") : "";
  const metadata = info?.metadata ?? (error !== body ? error?.metadata : null) ?? (body?.object == null && !body?.choices ? body?.metadata : null);
  const resetsAtMs = headerReset ?? openCodeDeadline(parseQuotaTimestamp(metadata?.resetsAt), now)
    ?? openCodeDeadline(extractResetsAtMs(null, message, now), now);
  if (subtype === "CreditLimitExceeded" && (status === 402 || status === 200)) {
    return { statusCode: 402, type: "billing_error", code: "insufficient_credits", message: "The upstream account has insufficient credits.", resetsAtMs };
  }
  if (status !== 200 && status !== 429 && status < 500) return null;
  const quota = (code, message) => ({ statusCode: 429, type: ERROR_TYPES[429].type, code, message, resetsAtMs, [OPENCODE_QUOTA]: code });
  // An intermediary can wrap a typed quota in a server error. Require a
  // throttle status for the untyped text fallback.
  const generic = subtype == null || subtype === ERROR_TYPES[429].code;
  if (subtype === OPENCODE_FREE_LIMIT_ERROR || subtype === OPENCODE_QUOTA_CODES.free ||
      (status === 429 && generic && (message === OPENCODE_FREE_LIMIT_ERROR ||
        message.toLowerCase().startsWith(OPENCODE_FREE_LIMIT_PREFIX.toLowerCase())))) {
    return quota(OPENCODE_QUOTA_CODES.free, resetsAtMs ? OPENCODE_FREE_LIMIT_MESSAGE : OPENCODE_FREE_LIMIT_NO_RESET_MESSAGE);
  }
  switch (subtype) {
    case "FreeLimitGoActiveError":
    case OPENCODE_QUOTA_CODES.freeGoActive:
      return { ...quota(OPENCODE_QUOTA_CODES.freeGoActive, "Free usage limit reached. A subscription is active. Select a covered model to continue."),
        requestScoped: true, noReplay: true };
    case "GoUsageLimitError":
    case OPENCODE_QUOTA_CODES.go: {
      const window = ["5 hour", "weekly", "monthly"].includes(metadata?.limitName) ? `${metadata.limitName.replace(" ", "-")} ` : "";
      return quota(OPENCODE_QUOTA_CODES.go, `The ${window}plan usage limit was reached. Check your plan usage for the reset time.`);
    }
    case "BudgetLimitError":
    case OPENCODE_QUOTA_CODES.modelBudget:
    case OPENCODE_QUOTA_CODES.workspaceBudget:
      return subtype === OPENCODE_QUOTA_CODES.modelBudget || (subtype === "BudgetLimitError" && metadata?.coverage === "models")
        ? quota(OPENCODE_QUOTA_CODES.modelBudget, "The spend limit for this model was reached. Choose another model or wait for the limit to reset.")
        : quota(OPENCODE_QUOTA_CODES.workspaceBudget, "The workspace spend limit was reached. Model use can resume after the spend limit resets.");
    default: return null;
  }
}
