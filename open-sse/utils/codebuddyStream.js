import { isCodeBuddy, isCodeBuddyChannelDenial, isCodeBuddyRateLimit } from "../config/codebuddy.js";
import { ERROR_TYPES } from "../config/errorConfig.js";
import { FORMATS } from "../translator/formats.js";
import { OPENAI_FINISH } from "../translator/schema/index.js";
import { chatToolSnapshot, isCompleteChatTool } from "./chatToolCalls.js";

const nativeFinishes = new Set(Object.values(OPENAI_FINISH));

export function isCodeBuddyNDJSON(provider, format, contentType) {
  if (format !== FORMATS.OPENAI || !isCodeBuddy(provider)) return false;
  const mime = contentType.split(";", 1)[0].trim().toLowerCase();
  return mime === "application/x-ndjson" || mime === "application/ndjson";
}

// Called only on freshly decoded CodeBuddy payloads. A flat application error
// can arrive after visible deltas, without an SSE event name or `error` wrapper.
export function normalizeCodeBuddyFrame(frame) {
  if (!frame || frame.error) return frame;
  if (Array.isArray(frame.choices) && frame.choices.length) {
    for (const choice of frame.choices) {
      if (choice && (choice.finish_reason == null || choice.finish_reason === "") && nativeFinishes.has(choice.native_finish_reason)) {
        choice.finish_reason = choice.native_finish_reason;
      }
    }
    return frame;
  }
  const code = frame.code;
  let error;
  if (isCodeBuddyChannelDenial(code)) error = { code };
  else if (isCodeBuddyRateLimit(code)) error = { ...ERROR_TYPES[429], status: 429, message: "The upstream model rate limit was reached." };
  else if ((Number.isSafeInteger(code) && code > 0 || typeof code === "string" && /^[1-9]\d*$/.test(code)) && typeof frame.msg === "string") {
    error = { ...ERROR_TYPES[502], message: "The upstream service returned an error." };
  } else return frame;
  return { error, usage: frame.usage, service_tier: frame.service_tier };
}

// Match the live Chat transform's DONE-only compatibility on buffered turns.
// A bare EOF, usage, role, or a partial function call is never a completion.
export function finishCodeBuddyChoices(choices, requested, clientFormat) {
  const count = requested || 1;
  if (choices.size !== count) return false;
  for (const [index, entry] of choices) {
    if (index >= count) return false;
    if (entry.finishReason) continue;
    if (entry.legacyFunction || entry.nativeFinishReason) return false;
    if (entry.tools.size) {
      if (entry.refusal.length) return false;
      for (const tool of entry.tools.values()) {
        const call = chatToolSnapshot(tool);
        if (tool.invalid || clientFormat === FORMATS.CLAUDE && call.custom || !isCompleteChatTool(call)) return false;
      }
      entry.finishReason = OPENAI_FINISH.TOOL_CALLS;
    } else if (entry.content.length || entry.reasoning.length || entry.refusal.length) {
      entry.finishReason = OPENAI_FINISH.STOP;
    } else return false;
  }
  return true;
}
