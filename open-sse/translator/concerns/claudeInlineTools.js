import { CLAUDE_FEATURE_BETAS } from "../../config/claudeBetaCapabilities.js";
import { parseAnthropicBetaFlags } from "../../providers/shared.js";
import { CLAUDE_BLOCK, CLAUDE_TOOL_DEFINITION, RESPONSES_ITEM, RESPONSES_TOOL, ROLE } from "../schema/index.js";

export function requestedClaudeBetas(headers) {
  if (!headers) return [];
  const value = typeof headers.get === "function" ? headers.get("anthropic-beta")
    : Object.entries(headers).find(([key]) => key.toLowerCase() === "anthropic-beta")?.[1];
  return parseAnthropicBetaFlags(value);
}

// A JSON content block cannot forge this bridge-only tag. Only a developer's
// actual additional_tools item, after selection and aliasing, can create one.
export const CLAUDE_INLINE_FUNCTION = Symbol("Claude inline function");

function followsUserTurn(item) {
  if (item?.type === RESPONSES_ITEM.FUNCTION_CALL_OUTPUT || item?.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT) {
    return typeof item.call_id === "string" && !!item.call_id;
  }
  if (item?.role !== ROLE.USER || (item.type && item.type !== RESPONSES_ITEM.MESSAGE)) return false;
  return typeof item.content === "string" ? !!item.content.trim() : Array.isArray(item.content) && item.content.some(part =>
    ((part?.type === RESPONSES_ITEM.INPUT_TEXT || part?.type === CLAUDE_BLOCK.TEXT) && typeof part.text === "string" && part.text.trim()) ||
    (part?.type === RESPONSES_ITEM.INPUT_IMAGE && part.image_url) ||
    (part?.type === RESPONSES_ITEM.INPUT_FILE && part.file_data));
}

// Only the official API-key adapter has no second, OAuth-specific name mapping.
// Other transports and unsupported declaration shapes retain the Chat pivot's
// existing merge. No feature header or account capability is inferred here.
export function stageClaudeInlineTools(body, provider, rawHeaders) {
  if (provider !== "anthropic" || !Array.isArray(body.input) ||
      !requestedClaudeBetas(rawHeaders).includes(CLAUDE_FEATURE_BETAS.inlineTools)) return;
  const names = new Set((Array.isArray(body.tools) ? body.tools : []).map(tool => tool?.name ?? tool?.function?.name));
  let staged;
  for (const [index, item] of body.input.entries()) {
    if (item?.type !== RESPONSES_ITEM.ADDITIONAL_TOOLS || !Array.isArray(item.tools) || !item.tools.length) continue;
    if (item.role !== ROLE.DEVELOPER || (!followsUserTurn(body.input[index - 1]) && staged?.at(-1) !== index - 1)) return;
    for (const tool of item.tools) {
      if (tool?.type !== RESPONSES_TOOL.FUNCTION || tool.function || tool.namespace != null ||
          typeof tool.name !== "string" || !tool.name.trim() || names.has(tool.name)) return;
      names.add(tool.name);
    }
    (staged ??= []).push(index);
  }
  if (!staged) return;
  for (const index of staged) {
    const content = body.input[index].tools.map((tool, position) => ({
      [CLAUDE_INLINE_FUNCTION]: { tool, param: `input.${index}.tools.${position}.parameters` },
      ...(tool.cache_control != null ? { cache_control: tool.cache_control } : {}),
    }));
    body.input[index] = { type: RESPONSES_ITEM.MESSAGE, role: ROLE.DEVELOPER, content };
  }
}

export function countClaudeInlineTools(body) {
  let count = 0;
  for (const message of body.messages ?? []) {
    if (message.role !== ROLE.SYSTEM || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block.type === CLAUDE_BLOCK.TOOL_ADDITION && block.tool?.type === CLAUDE_TOOL_DEFINITION) count++;
    }
  }
  return count;
}
