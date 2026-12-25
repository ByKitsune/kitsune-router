import { CLAUDE_SYSTEM_PROMPT } from "../config/appConstants.js";
import { FORMATS, isGoogleFormat } from "../translator/formats.js";
import { CLAUDE_BLOCK, GEMINI_ROLE, OPENAI_BLOCK, RESPONSES_ITEM, ROLE, TOOL_ERROR_PREFIX } from "../translator/schema/index.js";
import { COMMANDCODE_BLOCK, MAX_HEADROOM_BYTES, TOOL_OUTPUT_MAX_DEPTH } from "./constants.js";

const TOOL_FIELDS = ["result", "output", "content", "text"];
const TEXT_PARTS = new Set([OPENAI_BLOCK.TEXT, RESPONSES_ITEM.INPUT_TEXT, RESPONSES_ITEM.OUTPUT_TEXT]);
const RESPONSE_FORMATS = new Set([FORMATS.CODEX, FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI_RESPONSE]);
const MESSAGE_ROLES = new Set(Object.values(ROLE));

function protectedResult(value) {
  return value?.is_error === true || value?.isError === true || value?.error != null
    || value?.status === "error" || value?.status === "failed" || value?.status === "incomplete";
}

function opaque(part) {
  return protectedResult(part) || part?.thought || part?.thoughtSignature || part?.thought_signature
    || part?.extra_content?.google?.thought_signature || part?.signature || part?.citations?.length;
}

function isStructured(text) {
  const trimmed = text.trim();
  const first = trimmed[0];
  if (first !== "{" && first !== "[" && first !== '"') {
    return trimmed === "true" || trimmed === "false" || trimmed === "null"
      || /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(trimmed);
  }
  try { JSON.parse(trimmed); return true; } catch { return false; }
}

function protectedPart(part) {
  return protectedResult(part) || (typeof part?.text === "string" && part.text.trimStart().startsWith(TOOL_ERROR_PREFIX));
}

function toolText(visit, object, key, shape, id) {
  if (!object || !Object.hasOwn(object, key) || opaque(object)) return;
  const text = object[key];
  if (typeof text !== "string" || text.length > MAX_HEADROOM_BYTES || !text.trim()
    || text.trimStart().startsWith(TOOL_ERROR_PREFIX) || isStructured(text)) return;
  visit(object, key, ROLE.TOOL, shape, id);
}

function toolContent(visit, object, key, shape, id) {
  const content = object[key];
  if (typeof content === "string") {
    toolText(visit, object, key, shape === "openai-tool" ? shape : `${shape}-string`, id);
  } else if (Array.isArray(content)) {
    if (content.some(protectedPart)) return;
    for (const part of content) {
      if (TEXT_PARTS.has(part?.type)) toolText(visit, part, "text", `${shape}-array`, id);
    }
  }
}

// Only descend through recognized result envelopes. A Struct may also contain
// arbitrary application records, examples, media and signed model thoughts.
function geminiResult(visit, value, id, depth = 0) {
  if (!value || typeof value !== "object" || opaque(value) || depth >= TOOL_OUTPUT_MAX_DEPTH) return;
  if (Array.isArray(value)) {
    if (value.some(protectedPart)) return;
    for (const part of value) {
      if (TEXT_PARTS.has(part?.type)) toolText(visit, part, "text", "gemini-tool-result", id);
    }
    return;
  }
  if (value.type != null && !TEXT_PARTS.has(value.type)) return;
  for (const key of TOOL_FIELDS) {
    if (!Object.hasOwn(value, key)) continue;
    if (typeof value[key] === "string") toolText(visit, value, key, "gemini-tool-result", id);
    else geminiResult(visit, value[key], id, depth + 1);
  }
}

function messageText(visit, object, key, role, extra) {
  const text = object?.[key];
  if (typeof text !== "string" || !text.trim() || opaque(object) || !MESSAGE_ROLES.has(role)) return;
  if (role === ROLE.SYSTEM && (text.startsWith(CLAUDE_SYSTEM_PROMPT) || /^x-anthropic-billing-header:/i.test(text))) return;
  visit(object, key, role, null, null, extra);
}

function visitKiro(visit, state, toolsOnly) {
  const turn = entry => {
    const user = entry?.userInputMessage;
    if (user) {
      if (!toolsOnly) {
        messageText(visit, user, "systemInstruction", ROLE.SYSTEM);
        messageText(visit, user, "content", ROLE.USER);
      }
      const results = user.userInputMessageContext?.toolResults;
      if (!Array.isArray(results)) return;
      for (const result of results) {
        if (protectedResult(result) || !Array.isArray(result?.content) || result.content.some(protectedPart)) continue;
        for (const part of result.content) toolText(visit, part, "text", "kiro-tool-result", result.toolUseId);
      }
    } else if (!toolsOnly && entry?.assistantResponseMessage) {
      const assistant = entry.assistantResponseMessage;
      const calls = Array.isArray(assistant.toolUses) && assistant.toolUses.map(use => ({
        id: use?.toolUseId, type: OPENAI_BLOCK.FUNCTION,
        function: { name: use?.name || "", arguments: JSON.stringify(use?.input ?? {}) },
      }));
      messageText(visit, assistant, "content", ROLE.ASSISTANT, calls?.length ? { tool_calls: calls } : undefined);
    }
  };
  if (Array.isArray(state.history)) for (const entry of state.history) turn(entry);
  if (state.currentMessage) turn(state.currentMessage);
}

function visitGemini(visit, contents, toolsOnly) {
  if (!Array.isArray(contents)) return;
  for (const turn of contents) {
    if (!Array.isArray(turn?.parts) || protectedResult(turn)) continue;
    for (const part of turn.parts) {
      if (!part || opaque(part)) continue;
      const result = part.functionResponse ?? part.function_response;
      if (result && !protectedResult(result)) {
        geminiResult(visit, result.response, result.id || result.name);
      } else if (!toolsOnly && !result) {
        messageText(visit, part, "text", turn.role === GEMINI_ROLE.MODEL ? ROLE.ASSISTANT : ROLE.USER);
      }
    }
  }
}

function visitMessage(visit, item, toolsOnly, commandCode) {
  if (!item || opaque(item)) return;
  if (item.type === RESPONSES_ITEM.FUNCTION_CALL_OUTPUT || item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT) {
    toolContent(visit, item, "output", "openai-responses", item.call_id);
    return;
  }
  if (item.type != null && item.type !== RESPONSES_ITEM.MESSAGE) return;
  if (item.role === ROLE.TOOL && !commandCode) {
    toolContent(visit, item, "content", "openai-tool", item.tool_call_id);
    return;
  }
  const extra = !toolsOnly && (item.name || item.tool_calls) ? {
    ...(item.name ? { name: item.name } : {}), ...(item.tool_calls ? { tool_calls: item.tool_calls } : {}),
  } : undefined;
  if (typeof item.content === "string") {
    if (!toolsOnly) messageText(visit, item, "content", item.role, extra);
    return;
  }
  const parts = Array.isArray(item.content) ? item.content : item.content ? [item.content] : [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part || opaque(part)) continue;
    if (part.type === CLAUDE_BLOCK.TOOL_RESULT || part.type === CLAUDE_BLOCK.WEB_SEARCH_TOOL_RESULT) {
      toolContent(visit, part, "content", "claude", part.tool_use_id);
    } else if (commandCode && part.type === COMMANDCODE_BLOCK.TOOL_RESULT) {
      if (part.output?.type === OPENAI_BLOCK.TEXT) toolText(visit, part.output, "value", "commandcode-tool-result", part.toolCallId);
      else if (typeof part.output === "string") toolText(visit, part, "output", "commandcode-tool-result", part.toolCallId);
    } else if (!toolsOnly && item.role !== ROLE.TOOL) {
      if (TEXT_PARTS.has(part.type)) messageText(visit, part, "text", item.role, extra);
      else if (typeof part === "string") messageText(visit, parts, i, item.role, extra);
    }
  }
}

// Both compressors operate on attempt-owned native leaves, never on rebuilt
// provider history. The visitor cannot see media, opaque Responses items or
// failure traces. RTK visits tools only and does not allocate a chat projection.
export function visitProviderText(body, format, visit, toolsOnly = false) {
  if (format === FORMATS.KIRO || (!format && body.conversationState)) {
    if (body.conversationState) visitKiro(visit, body.conversationState, toolsOnly);
    return "Kiro";
  }
  if (isGoogleFormat(format) || (!format && (Array.isArray(body.request?.contents) || Array.isArray(body.contents)))) {
    visitGemini(visit, body.request?.contents ?? body.contents, toolsOnly);
    return "Gemini";
  }
  const commandCode = format === FORMATS.COMMANDCODE || (!format && Array.isArray(body.params?.messages));
  const source = commandCode ? body.params : body;
  const responses = RESPONSE_FORMATS.has(format) || (!Array.isArray(source?.messages) && Array.isArray(source?.input));
  const items = responses ? source.input : source?.messages;
  if (!Array.isArray(items)) return null;
  if (!toolsOnly && (format === FORMATS.CLAUDE || commandCode)) {
    if (Array.isArray(source.system)) {
      for (const part of source.system) {
        if (part?.type === CLAUDE_BLOCK.TEXT) messageText(visit, part, "text", ROLE.SYSTEM);
      }
    } else messageText(visit, source, "system", ROLE.SYSTEM);
  }
  for (const item of items) visitMessage(visit, item, toolsOnly, commandCode);
  return commandCode ? "CommandCode" : responses ? "Responses" : format === FORMATS.CLAUDE ? "Claude" : "OpenAI";
}

// Check all destinations before the first write, including read-only leaves
// and changes made by the owner while an asynchronous compressor was running.
export function commitTextChanges(changes) {
  for (const { object, key, before } of changes) {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (!descriptor?.writable || descriptor.value !== before) return false;
  }
  let applied = 0;
  try {
    for (const { object, key, after } of changes) {
      object[key] = after;
      applied++;
    }
    return true;
  } catch {
    // A proxy can reject a write even after reporting a writable descriptor.
    while (applied > 0) {
      const { object, key, before } = changes[--applied];
      object[key] = before;
    }
    return false;
  }
}
