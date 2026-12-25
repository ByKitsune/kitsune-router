import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { openaiToGeminiRequest } from "./openai-to-gemini.js";
import { normalizeGeminiToolResultMedia } from "../formats/gemini.js";
import { validateGoogleThoughtSignatures } from "../concerns/thoughtSignature.js";

/**
 * Post-process a Gemini-format body for Vertex AI compatibility:
 *
 * Omit Chat-generated IDs after result pairing. Do not apply this conversion
 * to provider-originated Google history, which owns its native part IDs.
 */
function postProcessForVertex(body) {
  if (!body?.contents) return body;

  for (const turn of body.contents) {
    if (!Array.isArray(turn.parts)) continue;

    for (const part of turn.parts) {
      // Strip id from functionCall
      if (part.functionCall && "id" in part.functionCall) {
        delete part.functionCall.id;
      }
      // Strip id from functionResponse
      if (part.functionResponse && "id" in part.functionResponse) {
        delete part.functionResponse.id;
      }
    }
  }

  return body;
}

export function openaiToVertexRequest(model, body, stream, credentials) {
  const gemini = openaiToGeminiRequest(model, body, stream, credentials);
  return postProcessForVertex(gemini);
}

// Both public endpoints speak GenerateContent. The Chat pivot drops signed
// thought Parts, response schemas, typed result media and tool-config flags.
// The registry has already isolated and normalized the request for this attempt.
function geminiToVertexRequest(model, body) {
  const request = body.request ?? body;
  normalizeGeminiToolResultMedia(request);
  const contents = validateGoogleThoughtSignatures(request.contents, model, body.request ? "request.contents" : "contents");
  if (contents !== request.contents) request.contents = contents;
  return request;
}

register(FORMATS.GEMINI, FORMATS.VERTEX, geminiToVertexRequest, null);
register(FORMATS.OPENAI, FORMATS.VERTEX, openaiToVertexRequest, null);
