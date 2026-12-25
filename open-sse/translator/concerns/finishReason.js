// Concern #6: finish_reason / stop_reason mapping.
// One entry per direction; switch by special format, default handles common providers.
import { OPENAI_FINISH, CLAUDE_STOP, GEMINI_FINISH } from "../schema/finishReasons.js";
import { leaksInternalDetail, redactClientDiagnostic, safeClientMessage } from "../../utils/clientErrors.js";
import { extractResponseError } from "./responseError.js";
import { UPSTREAM_REQUEST_BLOCKED } from "../../config/errorConfig.js";

// A private pivot field: neither untrusted Chat extensions nor caller-supplied
// response bodies can inject a diagnostic into a translated terminal.
export const CLAUDE_REFUSAL_ERROR = Symbol("claudeRefusalError");

export function refusalDiagnostic(category, explanation) {
  const code = typeof category === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(category) &&
    redactClientDiagnostic(category) === category && !leaksInternalDetail(category) ? category : null;
  if (!code && !(typeof explanation === "string" && explanation.trim())) return null;
  return {
    code: code || CLAUDE_STOP.REFUSAL,
    message: safeClientMessage(explanation, { fallback: "The request was refused." }),
  };
}

export function claudeRefusalError(message) {
  const details = message?.stop_details;
  if (message?.stop_reason !== CLAUDE_STOP.REFUSAL || !details ||
      (details.type != null && details.type !== CLAUDE_STOP.REFUSAL)) return null;
  return refusalDiagnostic(details.category, details.explanation);
}

export function responsesIncompleteReason(reason) {
  if (reason === OPENAI_FINISH.LENGTH || reason === CLAUDE_STOP.MAX_TOKENS) return "max_output_tokens";
  return reason === OPENAI_FINISH.CONTENT_FILTER ? reason : null;
}

export function responsesMessagePhase(phase, finishReason) {
  if (phase === "commentary" || phase === "final_answer") return phase;
  if (finishReason === OPENAI_FINISH.TOOL_CALLS) return "commentary";
  if (finishReason === OPENAI_FINISH.STOP) return "final_answer";
  return undefined;
}

function terminalGeminiReason(reason) {
  if (typeof reason !== "string") return null;
  const value = reason.trim().toUpperCase();
  return value && value !== "0" && value !== GEMINI_FINISH.UNSPECIFIED && value !== GEMINI_FINISH.CONTINUATION ? value : null;
}

export function geminiFinishReason(candidate) {
  return terminalGeminiReason(candidate?.finishReason) ?? terminalGeminiReason(candidate?.finish_reason);
}

export function malformedGeminiCallFailure() {
  return {
    status: 502,
    error: { type: "server_error", code: "malformed_function_call", message: "The provider returned a malformed function call." },
  };
}

// Call only on Google transports, after checking the outer error envelope.
// A failed function call can follow paid thought chunks and carry arbitrary
// tool input in finishMessage; never copy it into the public diagnostic.
export function geminiGenerationFailure(chunk, provider) {
  if (chunk?.response?.error) return extractResponseError(chunk.response, provider);
  const candidates = chunk?.response?.candidates ?? chunk?.candidates;
  if (candidates != null && (!Array.isArray(candidates) || candidates.some(candidate =>
    candidate?.content?.parts != null && !Array.isArray(candidate.content.parts)))) {
    return {
      status: 502,
      error: { type: "server_error", code: "malformed_response", message: "The provider returned a malformed response." },
    };
  }
  if (!Array.isArray(candidates) || !candidates.length) {
    const feedback = chunk?.response?.promptFeedback ?? chunk?.response?.prompt_feedback ?? chunk?.promptFeedback ?? chunk?.prompt_feedback;
    const reason = feedback?.blockReason ?? feedback?.block_reason;
    if (typeof reason !== "string" || !reason.trim() || reason === "BLOCK_REASON_UNSPECIFIED" || reason === "0") return null;
    return {
      status: 400, requestScoped: true,
      error: { type: "invalid_request_error", code: UPSTREAM_REQUEST_BLOCKED, message: "The provider blocked this prompt under its content policy." },
    };
  }
  for (const candidate of candidates) {
    switch (geminiFinishReason(candidate)) {
      case GEMINI_FINISH.MALFORMED_FUNCTION_CALL:
      case GEMINI_FINISH.UNEXPECTED_TOOL_CALL:
      case GEMINI_FINISH.TOO_MANY_TOOL_CALLS:
        return malformedGeminiCallFailure();
      case GEMINI_FINISH.MALFORMED_RESPONSE:
        return {
          status: 502,
          error: { type: "server_error", code: "malformed_response", message: "The provider returned a malformed response." },
        };
    }
  }
  return null;
}

// A schema failure is a terminal generation outcome. Keep usage and the
// response ID, but never present the invalid text as a completed answer.
export function responsesSchemaError(reason) {
  return reason === CLAUDE_STOP.SCHEMA_FAILED
    ? { code: reason, message: "The model could not produce output matching the requested schema." }
    : null;
}

// upstream finish/stop reason → OpenAI finish_reason
export function toOpenAIFinish(reason, format) {
  switch (format) {
    case "claude":
      switch (reason) {
        case CLAUDE_STOP.END_TURN: return OPENAI_FINISH.STOP;
        // Keep provider-specific failure distinct from successful structured output.
        case CLAUDE_STOP.SCHEMA_FAILED: return CLAUDE_STOP.SCHEMA_FAILED;
        case CLAUDE_STOP.CONTEXT_LIMIT:
        case CLAUDE_STOP.MAX_TOKENS: return OPENAI_FINISH.LENGTH;
        case CLAUDE_STOP.TOOL_USE: return OPENAI_FINISH.TOOL_CALLS;
        case CLAUDE_STOP.STOP_SEQUENCE: return OPENAI_FINISH.STOP;
        case CLAUDE_STOP.REFUSAL: return OPENAI_FINISH.CONTENT_FILTER;
        default: return OPENAI_FINISH.STOP;
      }
    case "commandcode":
      switch (reason) {
        case "stop": return OPENAI_FINISH.STOP;
        case "length": return OPENAI_FINISH.LENGTH;
        case "tool-calls":
        case "tool_use": return OPENAI_FINISH.TOOL_CALLS;
        case "content-filter": return OPENAI_FINISH.CONTENT_FILTER;
        case "error": return OPENAI_FINISH.STOP;
        default: return reason || OPENAI_FINISH.STOP;
      }
    case "gemini":
      switch (String(reason).toUpperCase()) {
        case GEMINI_FINISH.STOP: return OPENAI_FINISH.STOP;
        case GEMINI_FINISH.MAX_TOKENS: return OPENAI_FINISH.LENGTH;
        case GEMINI_FINISH.SAFETY:
        case GEMINI_FINISH.RECITATION:
        case GEMINI_FINISH.BLOCKLIST:
        case GEMINI_FINISH.SPII:
        case GEMINI_FINISH.LANGUAGE:
        case GEMINI_FINISH.IMAGE_SAFETY:
        case GEMINI_FINISH.IMAGE_PROHIBITED_CONTENT:
        case GEMINI_FINISH.IMAGE_RECITATION:
        case GEMINI_FINISH.MODEL_ARMOR:
        case GEMINI_FINISH.PROHIBITED_CONTENT: return OPENAI_FINISH.CONTENT_FILTER;
        default: return OPENAI_FINISH.STOP;
      }
    case "kiro":
    case "ollama":
      switch (reason) {
        case "tool_calls":
        case "tool_use": return OPENAI_FINISH.TOOL_CALLS;
        case "length":
        case "max_tokens": return OPENAI_FINISH.LENGTH;
        default: return OPENAI_FINISH.STOP;
      }
    default:
      return reason || OPENAI_FINISH.STOP;
  }
}

// OpenAI finish_reason → upstream stop reason
export function fromOpenAIFinish(reason, format) {
  switch (format) {
    case "claude":
      switch (reason) {
        case OPENAI_FINISH.STOP: return CLAUDE_STOP.END_TURN;
        case OPENAI_FINISH.LENGTH: return CLAUDE_STOP.MAX_TOKENS;
        case OPENAI_FINISH.TOOL_CALLS: return CLAUDE_STOP.TOOL_USE;
        case OPENAI_FINISH.CONTENT_FILTER: return CLAUDE_STOP.REFUSAL;
        default: return CLAUDE_STOP.END_TURN;
      }
    case "gemini":
      switch (reason) {
        case OPENAI_FINISH.LENGTH: return GEMINI_FINISH.MAX_TOKENS;
        case OPENAI_FINISH.CONTENT_FILTER: return GEMINI_FINISH.SAFETY;
        default: return GEMINI_FINISH.STOP;
      }
    default:
      return reason;
  }
}
