import { CLAUDE_BLOCK, ROLE } from "../schema/index.js";
import { safeParseJSON } from "./json.js";

function invalid(param, message) {
  throw Object.assign(new Error(message), { code: "unsupported_parameter", param });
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
  if (!Array.isArray(content)) return content ?? "";
  const blocks = cleanClaudeBlocks(content, param, ROLE.TOOL);
  return blocks.length ? blocks : "";
}

export function cleanClaudeBlocks(blocks, param, role = null) {
  let result;
  let seenOther = false;
  let mixedResults = false;
  for (let i = 0; i < blocks.length; i++) {
    let block = blocks[i];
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
    if (role === ROLE.TOOL && block.cache_control !== undefined) {
      // A nested tool output cannot choose a billable prompt breakpoint.
      const { cache_control, ...part } = block;
      block = part;
    }
    if (role === ROLE.USER && block.type === CLAUDE_BLOCK.TOOL_RESULT) {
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
