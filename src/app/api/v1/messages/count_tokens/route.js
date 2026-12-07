import { API_CORS_HEADERS } from "@/shared/utils/cors.js";
import { getSettings, isApiKeyRequired } from "@/lib/localDb";
import { withInferenceLimit } from "@/lib/rateLimit/inferenceLimit.js";
import { extractApiKey, isValidApiKey } from "@/sse/services/auth.js";
import { withInferenceJsonBody } from "@/sse/utils/inferenceJson.js";
import { errorResponse } from "open-sse/utils/error.js";
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": API_CORS_HEADERS["Access-Control-Allow-Headers"]
};

/**
 * Handle CORS preflight
 */
export async function OPTIONS() {
  return new Response(null, { headers: CORS_HEADERS });
}

function countValueChars(value) {
  let chars = 0;
  const pending = [value];
  while (pending.length) {
    const current = pending.pop();
    if (typeof current === "string") chars += current.length;
    else if (typeof current === "number" || typeof current === "boolean") chars += String(current).length;
    else if (Array.isArray(current)) {
      for (const item of current) pending.push(item);
    } else if (current && typeof current === "object") {
      for (const [key, item] of Object.entries(current)) {
        chars += key.length;
        pending.push(item);
      }
    }
  }
  return chars;
}

function countContentBlockChars(block) {
  if (block == null) return 0;
  if (typeof block === "string") return block.length;
  if (typeof block !== "object") return countValueChars(block);

  switch (block.type) {
    case "text":
      return countValueChars(block.text);
    case "tool_use":
      return countValueChars(block.name) + countValueChars(block.input);
    case "tool_result":
      return countValueChars(block.content);
    case "thinking":
      return countValueChars(block.thinking);
    default:
      return countValueChars(block);
  }
}

function countMessageChars(message) {
  if (!message || typeof message !== "object") return 0;
  const content = message.content;

  if (typeof content === "string") return content.length;
  if (Array.isArray(content)) {
    return content.reduce((total, block) => total + countContentBlockChars(block), 0);
  }
  return countValueChars(content);
}

export function estimateAnthropicInputTokens(body = {}) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  let totalChars = countValueChars(body.system) + countValueChars(body.tools);

  for (const msg of messages) {
    totalChars += countMessageChars(msg);
  }

  return Math.ceil(totalChars / 4);
}

/**
 * POST /v1/messages/count_tokens - Mock token count response
 */
export async function POST(request) {
  const apiKey = extractApiKey(request);
  const settings = await getSettings();
  if (isApiKeyRequired(settings)) {
    if (!apiKey) return errorResponse(401, "Missing API key");
    if (!await isValidApiKey(apiKey)) return errorResponse(401, "Invalid API key");
  }
  return withInferenceLimit(request, apiKey, () => withInferenceJsonBody(request, body =>
    Response.json({ input_tokens: estimateAnthropicInputTokens(body) }, { headers: CORS_HEADERS })));
}

