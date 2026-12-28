import { getSettings, isApiKeyRequired } from "@/lib/db/index.js";
import { withInferenceLimit } from "@/lib/rateLimit/inferenceLimit.js";
import { API_CORS_HEADERS } from "@/shared/utils/cors.js";
import { extractApiKey, isValidApiKey } from "@/sse/services/auth.js";
import { awaitProvider } from "open-sse/handlers/embeddingVideoResponse.js";
import { createErrorResult, errorResponse } from "open-sse/utils/error.js";
import { withInferenceJsonBody } from "./inferenceJson.js";

const COUNT_HEADERS = {
  ...API_CORS_HEADERS,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": `${API_CORS_HEADERS["Access-Control-Allow-Headers"]}, Content-Encoding`,
  "Access-Control-Expose-Headers": `${API_CORS_HEADERS["Access-Control-Expose-Headers"]}, x-kitsune-router-token-count`,
};

export function countPreflight() {
  return new Response(null, { headers: COUNT_HEADERS });
}

export function countResponse(body, source) {
  return Response.json(body, { headers: { ...COUNT_HEADERS, "Cache-Control": "no-store", "x-kitsune-router-token-count": source } });
}

// Tokenization is not generation, but it shares client authentication, one
// admission slot and the bounded (possibly compressed) inference body reader.
export async function withTokenCount(request, handleBody) {
  const apiKey = extractApiKey(request);
  const { signal } = request;
  let settings;
  try {
    signal.throwIfAborted();
    settings = await awaitProvider(getSettings(), signal);
    if (isApiKeyRequired(settings)) {
      if (!apiKey) return errorResponse(401, "Missing API key");
      if (!await awaitProvider(isValidApiKey(apiKey), signal)) return errorResponse(401, "Invalid API key");
    }
  } catch {
    if (signal.aborted) return createErrorResult(499, "Client Closed Request", null, { noReplay: true }).response;
    return errorResponse(503, "Unable to verify token count access");
  }
  return withInferenceLimit(request, apiKey, () => withInferenceJsonBody(request, body => handleBody(body, settings)));
}
