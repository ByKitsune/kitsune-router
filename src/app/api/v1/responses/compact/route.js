import { handleChat } from "@/sse/handlers/chat.js";
import { initTranslators } from "open-sse/translator/index.js";
import { API_CORS_HEADERS } from "@/shared/utils/cors.js";
import { RequestBodyError } from "@/shared/utils/requestJson.js";
import { logRequestFailure } from "@/sse/utils/requestFailure.js";
import { validateCompactEnvelope } from "open-sse/services/compact.js";
import { createErrorResult } from "open-sse/utils/error.js";

let initialized = false;

async function ensureInitialized() {
  if (!initialized) {
    await initTranslators();
    initialized = true;
  }
}

export async function OPTIONS() {
  return new Response(null, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": API_CORS_HEADERS["Access-Control-Allow-Headers"]
    }
  });
}

// Model validation remains shared. Reject malformed compact envelopes before
// selecting or refreshing a credential, even if no account is available.
function prepareBody(body) {
  if (typeof body.model !== "string" || !body.model.trim()) return body;
  try {
    validateCompactEnvelope(body);
  } catch (error) {
    if (error.code !== "unsupported_parameter") throw error;
    throw new RequestBodyError(400, error.message, error.code, error.param);
  }
  return body;
}

export async function POST(request) {
  const requestId = crypto.randomUUID();
  try {
    await ensureInitialized();
    // The shared pipeline authenticates and consumes one rate-limit slot
    // before its bounded decoder reads the original request, including gzip.
    return await handleChat(request, null, requestId, { compact: true, prepareBody });
  } catch (error) {
    logRequestFailure("COMPACT", requestId, error);
    return createErrorResult(500, "Compaction request failed", null, { request_id: requestId, noReplay: true }).response;
  }
}
