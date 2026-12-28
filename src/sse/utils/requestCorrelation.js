import { publicRequestId, redactClientDiagnostic, sanitizeClientError } from "open-sse/utils/clientErrors.js";
import { FORMATS } from "open-sse/translator/formats.js";
import { responseErrorToClient } from "open-sse/translator/concerns/responseError.js";
import { UPSTREAM_ERROR_BODY_TIMEOUT_MS } from "open-sse/config/errorConfig.js";
import { retryVetoed } from "open-sse/config/accountTransport.js";
import { CODEX_USAGE_LIMIT_CODE } from "open-sse/utils/codexQuota.js";
import { mediaBodyChunks } from "open-sse/utils/mediaBody.js";
import { filteredHeaders } from "@/shared/utils/forwardedHeaders.js";

const SAFE_UPSTREAM_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const ROUTER_TERMINAL_CODES = new Set(["model_retired", "usage_acceptance_failed", "usage_accounting_uncertain"]);

// Only the account selector can attest a pool deadline. A provider's raw
// fields, an inbound limiter or another combo member cannot set this marker.
const poolDeadlines = new WeakMap();
const TERMINAL_USAGE_AFTER_SECONDS = 5 * 60;

export function withPoolDeadline(response, until, usageLimit) {
  const seconds = Math.ceil((until - Date.now()) / 1000);
  if (response.status === 429 && Number.isSafeInteger(until) && until <= 8.64e15 && seconds > 0 && !retryVetoed(response)) {
    response.headers.set("retry-after", String(seconds));
    poolDeadlines.set(response, { until, seconds, usageLimit });
  }
  return response;
}

function clientHeaders(response, requestId, rewritten) {
  const headers = filteredHeaders(response.headers, { rewritten });
  headers.set("x-request-id", requestId);
  return headers;
}

// This is the final owner. Don't clone/tee a potentially unbounded error
// stream and leave its unread branch alive. Keep complete JSON only.
async function readErrorEnvelope(response) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  try {
    for await (const bytes of mediaBodyChunks(response, { maxBytes: 64 * 1024, timeoutMs: UPSTREAM_ERROR_BODY_TIMEOUT_MS })) {
      text += decoder.decode(bytes, { stream: true });
    }
    const envelope = JSON.parse(text + decoder.decode());
    return Array.isArray(envelope) ? envelope.find(entry => entry?.error != null) : envelope;
  } catch { return null; }
}

function safeUpstreamId(value) {
  return typeof value === "string" && SAFE_UPSTREAM_ID.test(value) && redactClientDiagnostic(value) === value ? value : "";
}

function responseOptions(response, headers) {
  return {
    status: response.status,
    statusText: response.statusText,
    headers,
  };
}

export async function sanitizeErrorResponse(response, serverRequestId = crypto.randomUUID(), sourceFormat = null) {
  serverRequestId = publicRequestId(serverRequestId);
  const headers = clientHeaders(response, serverRequestId, true);
  const source = await readErrorEnvelope(response);
  const sourceError = source?.error ?? source ?? {};
  const error = sanitizeClientError(sourceError, { status: response.status, requestId: serverRequestId });
  const upstreamRequestId = safeUpstreamId(sourceError?.upstream_request_id || sourceError?.request_id);
  if (upstreamRequestId && upstreamRequestId !== serverRequestId) error.upstream_request_id = upstreamRequestId;
  // This is the final client boundary, after account and combo classification.
  // Rewriting the type earlier would change the evidence those routers inspect.
  // Native GenerateContent clients expect a numeric HTTP code and RPC status.
  // Keep the gateway's own terminal billing and retirement codes actionable.
  const gemini = sourceFormat === FORMATS.GEMINI && !ROUTER_TERMINAL_CODES.has(error.code);
  let clientError = error;
  if (gemini || sourceFormat === FORMATS.CLAUDE) {
    clientError = responseErrorToClient(sourceFormat, { error, status: response.status }).error;
    if (gemini) clientError.request_id = serverRequestId;
  }
  headers.set("content-type", "application/json");
  const deadline = poolDeadlines.get(response);
  if (deadline && !retryVetoed(response) && headers.get("retry-after") === String(deadline.seconds) && deadline.until > Date.now()) {
    const openAI = sourceFormat === FORMATS.OPENAI || sourceFormat === FORMATS.OPENAI_RESPONSES;
    const remaining = Math.ceil((deadline.until - Date.now()) / 1000);
    const terminal = deadline.usageLimit && remaining > TERMINAL_USAGE_AFTER_SECONDS;
    if (deadline.usageLimit && (openAI || (terminal && sourceFormat === FORMATS.CLAUDE))) {
      if (openAI) clientError.type = CODEX_USAGE_LIMIT_CODE;
      clientError.resets_at = Math.ceil(deadline.until / 1000);
      clientError.resets_in_seconds = remaining;
      if (terminal) {
        // Stop SDK reconnect loops only at the final client boundary. A
        // combo may still have an eligible, independent destination.
        headers.delete("retry-after");
        headers.delete("retry-after-ms");
        headers.set("x-should-retry", "false");
        clientError.retryable = false;
        clientError.message = "The usage limit has been reached.";
      }
    } else if (sourceFormat === FORMATS.CLAUDE && !/\b(?:retry|reset) after \d/i.test(clientError.message)) {
      clientError.message += ` (retry after ${deadline.seconds}s)`;
    }
  }
  const envelope = source?.type === "error" && !gemini ? { type: "error", error: clientError } : { error: clientError };
  return new Response(JSON.stringify(envelope), responseOptions(response, headers));
}

export async function correlateResponse(response, serverRequestId = crypto.randomUUID(), sourceFormat = null) {
  if (!(response instanceof Response)) return response;
  if (response.status >= 400) return sanitizeErrorResponse(response, serverRequestId, sourceFormat);
  const headers = clientHeaders(response, publicRequestId(serverRequestId), false);
  return new Response(response.body, responseOptions(response, headers));
}
