import { CLAUDE_BLOCK, RESPONSES_ITEM, ROLE } from "../schema/index.js";
import { safeParseJSON } from "./json.js";

function invalid(param, message) {
  throw Object.assign(new Error(message), { code: "unsupported_parameter", param });
}

// Continuations can omit declarations and the opening tool calls because
// those belong to the previous upstream message. A new thread cannot.
export function continuesClaudeThread(body) {
  return body.thread?.type === "continue" && typeof body.thread.previous_message_id === "string" &&
    !!body.thread.previous_message_id.trim();
}

// Two different spellings can point to the very same destination block.
// Neither widening scope nor silently picking the more expensive TTL is safe.
export function mergeClaudeCacheMarkers(marker, fallback, param) {
  if (marker == null) return fallback;
  if (fallback != null && (marker.type !== fallback.type || (marker.ttl ?? "5m") !== (fallback.ttl ?? "5m") ||
      marker.scope !== fallback.scope)) {
    invalid(`${param}.cache_control`, "Supply one cache duration and scope for the same Claude block.");
  }
  return marker;
}

export function claudeToolInput(value, param) {
  // Some clients omit arguments for a parameterless call. A nonempty,
  // malformed argument string must never become a successful empty call.
  if (value == null || value === "") return {};
  const input = safeParseJSON(value, null);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    invalid(param, "Claude tool arguments must be a JSON object.");
  }
  return input;
}

// The destination accepts empty result *values*, not empty text blocks. Limit
// inspection to actual content parts, never literal JSON inside a tool result.
export function claudeToolOutput(content, param) {
  if (content == null || typeof content === "string") return content ?? "";
  if (!Array.isArray(content)) {
    if (content.type !== CLAUDE_BLOCK.TEXT && content.type !== RESPONSES_ITEM.INPUT_TEXT && content.type !== CLAUDE_BLOCK.IMAGE &&
        content.type !== CLAUDE_BLOCK.DOCUMENT && content.type !== CLAUDE_BLOCK.TOOL_REFERENCE &&
        content.type !== CLAUDE_BLOCK.SEARCH_RESULT) return JSON.stringify(content);
    content = [content];
  }
  const blocks = cleanClaudeBlocks(content, param, ROLE.TOOL);
  return blocks.length ? blocks : "";
}

export function cleanClaudeBlocks(blocks, param, role = null) {
  let result;
  let seenOther = false;
  let mixedResults = false;
  for (let i = 0; i < blocks.length; i++) {
    let block = blocks[i];
    if (typeof block === "string") block = { type: CLAUDE_BLOCK.TEXT, text: block };
    else if (role === ROLE.TOOL && !block?.type) block = { type: CLAUDE_BLOCK.TEXT, text: JSON.stringify(block) };
    else if (block?.type === RESPONSES_ITEM.INPUT_TEXT || (role === ROLE.ASSISTANT && block?.type === RESPONSES_ITEM.OUTPUT_TEXT)) {
      block = { ...block, type: CLAUDE_BLOCK.TEXT };
    }
    if (block == null || (block.type === CLAUDE_BLOCK.TEXT && (block.text == null || block.text === ""))) {
      result ??= blocks.slice(0, i);
      continue;
    }
    if (block.type === CLAUDE_BLOCK.TEXT && typeof block.text !== "string") {
      invalid(`${param}.${i}.text`, "Claude text content must be a string.");
    }
    if (block.type === CLAUDE_BLOCK.IMAGE && block.source?.type === "base64" &&
        (typeof block.source.media_type !== "string" || !block.source.media_type.trim())) {
      invalid(`${param}.${i}.source.media_type`, "Base64 image content requires an explicit media type.");
    }
    if (role === ROLE.TOOL && (block.cache_control !== undefined || block.prompt_cache_breakpoint !== undefined)) {
      // A nested tool output cannot choose a billable prompt breakpoint.
      const { cache_control, prompt_cache_breakpoint, ...part } = block;
      block = part;
    }
    if (role === ROLE.USER && block.type === CLAUDE_BLOCK.TOOL_RESULT) {
      if (block.is_error != null && typeof block.is_error !== "boolean") {
        invalid(`${param}.${i}.is_error`, "A tool result's is_error field must be a boolean.");
      }
      const content = claudeToolOutput(block.content, `${param}.${i}.content`);
      if (content !== block.content) block = { ...block, content };
      if (seenOther) mixedResults = true;
    } else seenOther = true;
    if (block !== blocks[i]) result ??= blocks.slice(0, i);
    if (result) result.push(block);
  }
  const cleaned = result ?? blocks;
  if (!mixedResults) return cleaned;
  // Tool results lead a user turn even when its sender supplied the prose first.
  return cleaned.filter(block => block.type === CLAUDE_BLOCK.TOOL_RESULT)
    .concat(cleaned.filter(block => block.type !== CLAUDE_BLOCK.TOOL_RESULT));
}
