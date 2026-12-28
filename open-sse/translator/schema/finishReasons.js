// Finish/stop reason enums. Pure data — mapping LOGIC lives in concerns/finishReason.js.

// OpenAI finish_reason values (the hub format; shared across all response translators).
export const OPENAI_FINISH = {
  STOP: "stop",
  LENGTH: "length",
  TOOL_CALLS: "tool_calls",
  CONTENT_FILTER: "content_filter",
};

// Claude stop_reason values.
export const CLAUDE_STOP = {
  END_TURN: "end_turn",
  PAUSE_TURN: "pause_turn",
  MAX_TOKENS: "max_tokens",
  TOOL_USE: "tool_use",
  STOP_SEQUENCE: "stop_sequence",
  REFUSAL: "refusal",
  SCHEMA_FAILED: "schema_enforcement_failed",
  CONTEXT_LIMIT: "model_context_window_exceeded",
};

// Gemini finishReason values.
export const GEMINI_FINISH = {
  UNSPECIFIED: "FINISH_REASON_UNSPECIFIED",
  CONTINUATION: "CONTINUATION",
  STOP: "STOP",
  MAX_TOKENS: "MAX_TOKENS",
  SAFETY: "SAFETY",
  RECITATION: "RECITATION",
  BLOCKLIST: "BLOCKLIST",
  PROHIBITED_CONTENT: "PROHIBITED_CONTENT",
  MALFORMED_FUNCTION_CALL: "MALFORMED_FUNCTION_CALL",
  MALFORMED_RESPONSE: "MALFORMED_RESPONSE",
  UNEXPECTED_TOOL_CALL: "UNEXPECTED_TOOL_CALL",
  TOO_MANY_TOOL_CALLS: "TOO_MANY_TOOL_CALLS",
  SPII: "SPII",
  LANGUAGE: "LANGUAGE",
  IMAGE_SAFETY: "IMAGE_SAFETY",
  IMAGE_PROHIBITED_CONTENT: "IMAGE_PROHIBITED_CONTENT",
  IMAGE_RECITATION: "IMAGE_RECITATION",
  MODEL_ARMOR: "MODEL_ARMOR",
};
