import { createHash } from "node:crypto";
import { CLAUDE_BLOCK, RESPONSES_ITEM } from "../schema/index.js";
import { splitToolCallId } from "./thoughtSignature.js";

const MAX_CALL_ID_LEN = 64;

// Reserve all existing short IDs before shortening a call and its matching
// output. Simple truncation can collide for parallel tools with a common prefix.
export function responsesCallIdMapper({ messages = [], input = [] }) {
  const reserved = new Set();
  const reserve = id => { if (typeof id === "string" && id.length <= MAX_CALL_ID_LEN) reserved.add(id); };
  for (const item of input) reserve(item?.call_id);
  for (const message of messages) {
    for (const call of message.tool_calls || []) reserve(call?.id);
    reserve(message.tool_call_id);
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block?.type === CLAUDE_BLOCK.TOOL_RESULT) reserve(block.tool_use_id);
    }
  }
  const aliases = new Map();
  return (id, param = "tool_calls.id") => {
    if (typeof id !== "string" || id.length <= MAX_CALL_ID_LEN) return id;
    if (splitToolCallId(id).rawId !== id) {
      const error = new Error("unsupported_parameter: A signed Gemini tool ID cannot fit this destination's call_id limit without losing its opaque signature. Use a native Google route or resend history with a supported continuity representation.");
      error.code = "unsupported_parameter";
      error.param = param;
      throw error;
    }
    if (aliases.has(id)) return aliases.get(id);
    const hash = createHash("sha256").update(id).digest("hex").slice(0, 16);
    let candidate = `${id.slice(0, MAX_CALL_ID_LEN - hash.length - 1)}_${hash}`;
    let suffix = 2;
    while (reserved.has(candidate)) {
      const tail = `_${hash}_${suffix++}`;
      candidate = `${id.slice(0, MAX_CALL_ID_LEN - tail.length)}${tail}`;
    }
    aliases.set(id, candidate);
    reserved.add(candidate);
    return candidate;
  };
}

// A blank function argument string represents a parameterless replay. Keep
// nonempty strings byte-for-byte (including invalid JSON), and never parse
// freeform custom input as a function invocation.
export function normalizeFunctionArguments(value, status) {
  return (status == null || status === "completed") && typeof value === "string" && !value.trim() ? "{}" : value;
}

// Native Responses bypasses the Chat codec. Only rewrite the paired call_id,
// not a stored item's own id or anything nested inside an argument or result.
export function normalizeResponsesCallHistory(input) {
  if (!Array.isArray(input)) return input;
  let mapId;
  let normalized = input;
  for (let index = 0; index < input.length; index++) {
    const item = input[index];
    const fn = item?.type === RESPONSES_ITEM.FUNCTION_CALL;
    if (!fn && item?.type !== RESPONSES_ITEM.FUNCTION_CALL_OUTPUT &&
        item?.type !== RESPONSES_ITEM.CUSTOM_TOOL_CALL && item?.type !== RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT) continue;
    let id = item.call_id;
    if (typeof id === "string" && id.length > MAX_CALL_ID_LEN) {
      mapId ??= responsesCallIdMapper({ input });
      id = mapId(id, `input.${index}.call_id`);
    }
    const args = fn ? normalizeFunctionArguments(item.arguments, item.status) : item.arguments;
    if (id === item.call_id && args === item.arguments) continue;
    if (normalized === input) normalized = input.slice();
    normalized[index] = { ...item };
    if (id !== item.call_id) normalized[index].call_id = id;
    if (args !== item.arguments) normalized[index].arguments = args;
  }
  return normalized;
}
