/**
 * Cursor to OpenAI Response Translator
 * CursorExecutor already emits OpenAI format - this is a passthrough
 */
import { register } from "../index.js";
import { FORMATS } from "../formats.js";

// The executor owns binary decoding. Only decoded Chat envelopes belong in
// the translation pivot; unknown protocol metadata is not assistant output.
export function cursorToOpenAIResponse(chunk) {
  return Array.isArray(chunk?.choices) || chunk?.error ? chunk : null;
}

register(FORMATS.CURSOR, FORMATS.OPENAI, null, cursorToOpenAIResponse);
