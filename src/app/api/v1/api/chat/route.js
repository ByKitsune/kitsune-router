import { handleChat } from "@/sse/handlers/chat.js";
import { initTranslators } from "open-sse/translator/index.js";
import { transformToOllama } from "open-sse/utils/ollamaTransform.js";
import { API_CORS_HEADERS } from "@/shared/utils/cors.js";
import { logRequestFailure } from "@/sse/utils/requestFailure.js";
import { prepareOllamaChat } from "./ollamaRequest.js";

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

export async function POST(request) {
  const requestId = crypto.randomUUID();
  try {
    await ensureInitialized();
    // Only the shared, authenticated decoder sees the request stream. Retain
    // two scalars for response framing, not the request or its tool history.
    let model, stream;
    const response = await handleChat(request, null, requestId, {
      prepareBody(body) {
        prepareOllamaChat(body);
        model = body.model;
        stream = body.stream;
        return body;
      },
    });
    return await transformToOllama(response, model, { stream, signal: request.signal });
  } catch (error) {
    logRequestFailure("OLLAMA", requestId, error);
    return Response.json({ error: "Chat request failed", code: "internal_server_error", type: "server_error", request_id: requestId }, {
      status: 500,
      headers: { "x-request-id": requestId, "x-should-retry": "false", "access-control-allow-origin": "*" },
    });
  }
}
