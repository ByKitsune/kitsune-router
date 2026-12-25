import { handleChat } from "@/sse/handlers/chat.js";
import { correlateResponse, sanitizeErrorResponse } from "@/sse/utils/requestCorrelation.js";
import { initTranslators } from "open-sse/translator/index.js";
import { logRequestFailure } from "@/sse/utils/requestFailure.js";
import { CHAT_CORS_HEADERS } from "@/shared/utils/cors.js";

export { sanitizeErrorResponse };

let initialized = false;

async function ensureInitialized() {
  if (!initialized) {
    await initTranslators();
    initialized = true;
  }
}

export async function OPTIONS() {
  return new Response(null, { headers: CHAT_CORS_HEADERS });
}

/**
 * POST /v1/responses - OpenAI Responses API format
 * Now handled by translator pattern (openai-responses format auto-detected)
 */
export async function POST(request) {
  const serverRequestId = crypto.randomUUID();
  try {
    await ensureInitialized();
    return await handleChat(request, null, serverRequestId);
  } catch (error) {
    logRequestFailure("RESPONSES", serverRequestId, error);
    return correlateResponse(new Response(JSON.stringify({ error: { message: "Responses request failed", type: "server_error", code: "internal_server_error" } }), {
      status: 500,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
    }), serverRequestId);
  }
}
