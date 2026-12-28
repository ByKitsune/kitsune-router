import { CLAUDE_BLOCK, ROLE } from "../schema/index.js";
import { continuesClaudeThread } from "./claudeContent.js";

const ASSISTANT_CONTINUATION_PROMPT = "Continue from the assistant response above without repeating it.";
const INCOMPLETE_TOOL_RESULT = "Tool execution was not completed before this request continued.";
const PRESERVE_HEADER = "x-kitsune-router-assistant-prefill";

function getHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);

  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name);
  const value = entry?.[1];
  return Array.isArray(value) ? value[0] : value;
}

function reject(param, message) {
  throw Object.assign(new Error(message), { code: "unsupported_parameter", param });
}

// Only a client tool_use can receive a client tool_result. Server tools,
// including interrupted searches, retain their original assistant-side
// history; inventing a web_search_tool_result in a user turn is invalid.
function interruptedResult(call) {
  return {
    type: CLAUDE_BLOCK.TOOL_RESULT, tool_use_id: call.id,
    ...(call.toolset_name != null ? { toolset_name: call.toolset_name } : {}),
    is_error: true, content: INCOMPLETE_TOOL_RESULT,
  };
}

function partialContextResult(body, block) {
  return continuesClaudeThread(body) || (Array.isArray(block.content) && block.content.length > 0 &&
    block.content.every(part => part?.type === CLAUDE_BLOCK.TOOL_REFERENCE));
}

function appendRepairedTurn(output, messages, first, end, pending) {
  const replies = [];
  const anchor = messages[first];
  const carrier = anchor?.role === ROLE.USER ? { ...anchor, content: replies } : { role: ROLE.USER, content: replies };
  output.push(carrier);
  let headText;
  for (let i = first; i < end; i++) {
    const current = messages[i];
    if (current.role !== ROLE.USER || !Array.isArray(current.content)) {
      if (i === first && current.role === ROLE.USER) headText = [{ type: CLAUDE_BLOCK.TEXT, text: current.content }];
      else output.push(current);
      continue;
    }
    let other;
    for (const part of current.content) {
      if (part.type === CLAUDE_BLOCK.TOOL_RESULT) replies.push(part);
      else (other ??= []).push(part);
    }
    if (i === first) headText = other;
    else if (other) output.push({ ...current, content: other });
  }
  for (const call of pending.values()) replies.push(interruptedResult(call));
  if (headText) for (const part of headText) replies.push(part);
}

// Native Messages may split parallel replies across user turns and effort
// updates. Wait until the next assistant before deciding a call was interrupted.
// Keep replies in supplied order, never move ordinary text across a system
// update, and leave an already complete turn intact.
function reconcileToolTurns(body, preservePrefill) {
  const messages = body.messages;
  let pending;
  let first;
  let moved;
  let output;
  let copied = 0;
  let sawAssistant = false;
  for (let i = 0; i <= messages.length; i++) {
    const msg = messages[i];
    if (!msg || msg.role === ROLE.ASSISTANT) {
      if (pending && (!msg || first < i)) {
        if (!msg && first === i && preservePrefill) break;
        if (pending.size || moved) {
          output ??= [];
          while (copied < first) output.push(messages[copied++]);
          appendRepairedTurn(output, messages, first, i, pending);
          copied = i;
        }
        pending = null;
      }
      if (!msg) break;
      sawAssistant = true;
      first = i + 1;
      moved = false;
    }
    if (!Array.isArray(msg.content)) continue;
    for (const [index, block] of msg.content.entries()) {
      if (block.type === CLAUDE_BLOCK.TOOL_USE) {
        if (msg.role !== ROLE.ASSISTANT || typeof block.id !== "string" || !block.id.trim() || pending?.has(block.id)) {
          reject(`messages.${i}.content.${index}`, "Each client tool call requires a distinct assistant tool_use ID.");
        }
        (pending ??= new Map()).set(block.id, block);
      } else if (block.type === CLAUDE_BLOCK.TOOL_RESULT) {
        const id = block.tool_use_id;
        const call = pending?.get(id);
        if (msg.role !== ROLE.USER || typeof id !== "string" || !id.trim() ||
            (!call && (sawAssistant || !partialContextResult(body, block)))) {
          reject(`messages.${i}.content.${index}.tool_use_id`, "Each client tool result must identify one outstanding call from the preceding assistant turn.");
        }
        if (!call) continue;
        if (call.toolset_name != null) {
          if (block.toolset_name != null && block.toolset_name !== call.toolset_name) {
            reject(`messages.${i}.content.${index}.toolset_name`, "The tool result must belong to the same toolset as its call.");
          }
          if (block.toolset_name == null) msg.content[index] = { ...block, toolset_name: call.toolset_name };
        }
        pending.delete(id);
        if (i !== first) moved = true;
      }
    }
  }
  if (output) {
    while (copied < messages.length) output.push(messages[copied++]);
    body.messages = output;
  }
}

export function wantsAssistantPrefill(rawHeaders) {
  return String(getHeader(rawHeaders, PRESERVE_HEADER) || "").toLowerCase() === "preserve";
}

export function applyAssistantPrefillPolicy(body, rawHeaders = null) {
  if (!Array.isArray(body?.messages)) return body;
  const preserve = wantsAssistantPrefill(rawHeaders);
  reconcileToolTurns(body, preserve);
  if (preserve || body.messages.at(-1)?.role !== ROLE.ASSISTANT) return body;

  // Empty and invalid-signature-only turns have already been removed. A
  // remaining signed block, server result or attachment is not disposable.
  body.messages.push({
    role: ROLE.USER,
    content: [{ type: CLAUDE_BLOCK.TEXT, text: ASSISTANT_CONTINUATION_PROMPT }],
  });
  return body;
}
