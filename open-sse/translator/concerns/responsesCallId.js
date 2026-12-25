import { createHash } from "node:crypto";
import { CLAUDE_BLOCK } from "../schema/index.js";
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
    if (splitToolCallId(id).thoughtSignature) {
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
