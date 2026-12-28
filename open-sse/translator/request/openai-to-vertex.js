import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { openaiToGeminiBase, translateGoogleBridge } from "./openai-to-gemini.js";
import { convertToolResultToGemini, normalizeGeminiToolResultMedia } from "../formats/gemini.js";
import { responsesWebSearchTools } from "../formats/responsesApi.js";
import { validateGoogleThoughtSignatures } from "../concerns/thoughtSignature.js";
import { isExplicitToolMediaPart } from "../concerns/multimodal.js";
import { expandToolResultMessages } from "../concerns/toolCall.js";
import { stripThinkingSuffix } from "../concerns/thinkingUnified.js";
import { CLAUDE_BLOCK, ROLE } from "../schema/index.js";
import { VERTEX_CONFIG, vertexRejectsPenalties, vertexSupportsResultMedia } from "../../config/vertexConfig.js";

function invalid(param, message) {
  throw Object.assign(new Error(message), { code: "unsupported_parameter", param });
}

const embeddedResult = Symbol("vertexToolMedia");
const penaltyFields = [["presence_penalty", "presencePenalty"], ["frequency_penalty", "frequencyPenalty"]];

function hasMedia(content) {
  return Array.isArray(content) ? content.some(isExplicitToolMediaPart) : isExplicitToolMediaPart(content);
}

function resultWithMedia(block) {
  return block?.type === CLAUDE_BLOCK.TOOL_RESULT && hasMedia(block.content);
}

function hasToolMedia(message) {
  if (message?.role === ROLE.TOOL) return hasMedia(message.content);
  if (message?.role !== ROLE.USER) return false;
  return Array.isArray(message.content) ? message.content.some(resultWithMedia) : resultWithMedia(message.content);
}

// Pairing and stable ordering in the shared codec can move multiple same-name
// calls. Keep the parsed Struct and its attachments together through that
// pairing. A user JSON object resembling an image or our envelope is data.
function prepareToolMedia(messages) {
  const prepared = [];
  for (const message of expandToolResultMessages(messages)) {
    if (message.role === ROLE.TOOL && hasMedia(message.content)) {
      const converted = convertToolResultToGemini(message.content, message.is_error === true);
      if (converted.parts.length) {
        for (const part of converted.parts) {
          const data = part.inlineData;
          if (data?.mime_type) {
            data.mimeType = data.mime_type;
            delete data.mime_type;
          }
        }
        converted[embeddedResult] = true;
        prepared.push({ ...message, content: converted });
        continue;
      }
    }
    prepared.push(message);
  }
  return prepared;
}

function oneControl(camel, snake, param) {
  if (camel != null && snake != null) invalid(param, "Supply only one spelling of this Vertex control.");
  return camel ?? snake;
}

// https://docs.cloud.google.com/gemini/platform/models/migrate/openai#extra_body_features
// Read the named options only. extra_body isn't itself a GenerateContent
// field and must never choose the project, authority or credential.
function applyVertexControls(result, model, body, stream) {
  const google = body.extra_body?.google;
  if (google != null && (typeof google !== "object" || Array.isArray(google))) {
    invalid("extra_body.google", "Expected an object containing Google options.");
  }
  const safety = oneControl(
    oneControl(body.safetySettings, body.safety_settings, "safetySettings"),
    oneControl(google?.safetySettings, google?.safety_settings, "extra_body.google.safety_settings"), "safetySettings",
  );
  if (safety != null) {
    if (!Array.isArray(safety) || safety.some(entry => !entry || typeof entry !== "object" || Array.isArray(entry))) {
      invalid("safetySettings", "Supply a list of Vertex safety settings.");
    }
    result.safetySettings = safety;
  }
  const param = "extra_body.google.stream_function_call_arguments";
  const fragments = oneControl(google?.streamFunctionCallArguments, google?.stream_function_call_arguments, param);
  if (fragments != null) {
    if (typeof fragments !== "boolean" || (fragments && !stream)) {
      invalid(param, "Use a boolean and enable streaming for incremental Vertex function arguments.");
    }
    if (result.tools?.some(group => group.functionDeclarations?.length)) {
      const config = (result.toolConfig ??= {}).functionCallingConfig ??= {};
      config.streamFunctionCallArguments = fragments;
    } else if (fragments) invalid(param, "Declare functions to stream Vertex function arguments.");
  }
  if (body.n != null) {
    if (!Number.isSafeInteger(body.n) || body.n < 1 || (stream && body.n > 1)) {
      invalid("n", "Use a positive candidate count. Vertex streaming accepts a single candidate.");
    }
    result.generationConfig.candidateCount = body.n;
  }
  for (const [name, key] of penaltyFields) {
    const value = body[name];
    if (value == null) continue;
    if (!Number.isFinite(value) || value < -2 || value >= 2) invalid(name, "Vertex penalties must be numbers in [-2, 2).");
    if (vertexRejectsPenalties(model)) {
      if (value !== 0) invalid(name, "This Vertex model does not support token penalties.");
    } else result.generationConfig[key] = value;
  }
  if (body.seed != null && !Number.isSafeInteger(body.seed)) invalid("seed", "Vertex seed must be an integer.");
  if (body.stop != null && typeof body.stop !== "string" && (!Array.isArray(body.stop) ||
      body.stop.length > VERTEX_CONFIG.maxStopSequences || body.stop.some(item => typeof item !== "string"))) {
    invalid("stop", "Supply a string or at most five Vertex stop sequences.");
  }
}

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
      if (part.functionResponse) {
        const converted = part.functionResponse.response;
        if (converted[embeddedResult]) {
          part.functionResponse.response = converted.response;
          part.functionResponse.parts = converted.parts;
        }
        delete part.functionResponse.id;
      }
    }
  }

  return body;
}

export function openaiToVertexRequest(model, body, stream) {
  const id = stripThinkingSuffix(model);
  let pivot = body;
  const original = body.messages;
  if (vertexSupportsResultMedia(id) && Array.isArray(original) && original.some(hasToolMedia)) {
    const messages = prepareToolMedia(original);
    // Hosted-search restrictions belong to the private Responses pivot by
    // identity. Don't replace that pivot or silently drop its tool policy.
    if (responsesWebSearchTools(body)) pivot.messages = messages;
    else pivot = { ...body, messages };
  }
  let gemini;
  try {
    gemini = openaiToGeminiBase(model, pivot, stream, FORMATS.VERTEX);
  } finally {
    if (body.messages !== original) body.messages = original;
  }
  applyVertexControls(gemini, id, body, stream);
  return postProcessForVertex(gemini);
}

// Both public endpoints speak GenerateContent. The Chat pivot drops signed
// thought Parts, response schemas, typed result media and tool-config flags.
// The registry has already isolated and normalized the request for this attempt.
// The current v1 schema includes explicit includeServerSideToolInvocations;
// do not inject one for mixed tools or discard a native caller's choice.
// https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest/v1/projects.locations.cachedContents#ToolConfig
function geminiToVertexRequest(model, body) {
  const request = body.request ?? body;
  normalizeGeminiToolResultMedia(request);
  const contents = validateGoogleThoughtSignatures(request.contents, model, body.request ? "request.contents" : "contents", FORMATS.VERTEX);
  if (contents !== request.contents) request.contents = contents;
  return request;
}

register(FORMATS.GEMINI, FORMATS.VERTEX, geminiToVertexRequest, null);
register(FORMATS.OPENAI, FORMATS.VERTEX, openaiToVertexRequest, null);
for (const source of [FORMATS.GEMINI_CLI, FORMATS.ANTIGRAVITY]) {
  register(source, FORMATS.VERTEX, (model, body, stream, credentials) =>
    translateGoogleBridge(source, FORMATS.VERTEX, openaiToVertexRequest, model, body, stream, credentials), null);
}
