import { ERROR_TYPES } from "../config/errorConfig.js";
import { isOpenAICompatible } from "../services/provider.js";
import { mergeOpenAIUsage, toOpenAIUsage } from "../translator/concerns/usage.js";
import { FORMATS } from "../translator/formats.js";
import { validateStreamEvent } from "./sse.js";

export function acceptsChatEnvelope(provider, format) {
  return format === FORMATS.OPENAI && (provider === "cline" || provider === "clinepass" || isOpenAICompatible(provider));
}

const record = value => !!value && typeof value === "object" && !Array.isArray(value);
const rejected = value => value.error != null || value.type === "error" || value.success === false ||
  value.status === "failed" || value.status === "cancelled" || Number.isInteger(value.status) && value.status >= 400;

// Cline can wrap both completions and individual deltas, including a final
// choices:[] receipt. Inspect only this envelope, never a tool result or an
// application object called `data`. A contradictory answer is not a retry hint.
export function unwrapChatEnvelope(frame, event) {
  if (frame?.success === undefined || (frame.success === true && frame.data == null && Array.isArray(frame.choices))) return frame;
  const value = record(frame.data) ? frame.data : null;
  if (frame.success === true && value && !rejected(frame) && !rejected(value) && frame.choices == null &&
      (Array.isArray(value.choices) || (event && value.choices == null && record(value.usage))) && event?.event !== "error") {
    // Nested indexes must pass the same size guards as a bare SSE frame.
    if (event) validateStreamEvent(value);
    if (frame.usage == null) return value;
    const usage = toOpenAIUsage(mergeOpenAIUsage(frame.usage, value.usage), "openai");
    return { ...value, usage };
  }
  const usage = mergeOpenAIUsage(frame.usage, value?.usage);
  return {
    error: { ...ERROR_TYPES[502], status: 502, code: "invalid_upstream_response", noReplay: true,
      message: "The upstream service returned an invalid completion envelope." },
    ...(usage && { usage: toOpenAIUsage(usage, "openai") }),
  };
}
