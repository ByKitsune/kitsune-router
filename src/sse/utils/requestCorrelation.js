import { publicRequestId, redactClientDiagnostic, sanitizeClientError } from "open-sse/utils/clientErrors.js";
import { FORMATS } from "open-sse/translator/formats.js";
import { responseErrorToClient } from "open-sse/translator/concerns/responseError.js";
import { UPSTREAM_ERROR_BODY_TIMEOUT_MS } from "open-sse/config/errorConfig.js";
import { mediaBodyChunks } from "open-sse/utils/mediaBody.js";
import { filteredHeaders } from "@/shared/utils/forwardedHeaders.js";

const SAFE_UPSTREAM_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const ROUTER_TERMINAL_CODES = new Set(["model_retired", "usage_acceptance_failed", "usage_accounting_uncertain"]);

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
  const envelope = source?.type === "error" && !gemini ? { type: "error", error: clientError } : { error: clientError };
  return new Response(JSON.stringify(envelope), responseOptions(response, headers));
}

export async function correlateResponse(response, serverRequestId = crypto.randomUUID(), sourceFormat = null) {
  if (!(response instanceof Response)) return response;
  if (response.status >= 400) return sanitizeErrorResponse(response, serverRequestId, sourceFormat);
  const headers = clientHeaders(response, publicRequestId(serverRequestId), false);
  return new Response(response.body, responseOptions(response, headers));
}
