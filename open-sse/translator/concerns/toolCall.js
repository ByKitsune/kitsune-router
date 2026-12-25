// Tool call helper functions for translator

import { FORMATS } from "../formats.js";
import { ROLE, CLAUDE_BLOCK, OPENAI_BLOCK, RESPONSES_ITEM } from "../schema/index.js";
import { splitToolCallId } from "./thoughtSignature.js";
import { isExplicitToolMediaPart } from "./multimodal.js";
import { claudeToolOutput } from "./claudeContent.js";

function invalidToolHistory(param, message) {
  throw Object.assign(new Error(message), { code: "unsupported_parameter", param });
}

// The Messages bridge needs the original IDs, not the provider's sanitized
// spellings. Resolve only the current assistant's calls, once each, and emit
// interleaved follow-ups only after every real result in the batch.
export function claudeToolBatch() {
  let pending;
  let opener;
  let followups;
  function finish() {
    if (pending?.size) {
      invalidToolHistory(opener, "Supply a result for each tool call before the next assistant turn.");
    }
  }
  return {
    start(message, param) {
      finish();
      opener = param;
      const ids = getToolCallIds(message);
      pending = ids.length ? new Set(ids) : null;
      if (pending && pending.size !== ids.length) {
        invalidToolHistory(param, "Parallel tool calls must have distinct identifiers.");
      }
    },
    reply(id, param) {
      if (typeof id !== "string" || !id.trim() || !pending?.delete(id)) {
        invalidToolHistory(param, "Each tool result must identify an unanswered call from the preceding assistant turn.");
      }
      if (!pending.size && followups) {
        const ready = followups;
        followups = null;
        return ready;
      }
    },
    defer(item) {
      if (!pending?.size) return false;
      (followups ??= []).push(item);
      return true;
    },
    finish,
  };
}

function isResultBlock(part) {
  return part?.type === CLAUDE_BLOCK.TEXT || part?.type === CLAUDE_BLOCK.TOOL_REFERENCE ||
    part?.type === CLAUDE_BLOCK.SEARCH_RESULT || part?.type === RESPONSES_ITEM.INPUT_TEXT ||
    ((part?.type || part?.inlineData || part?.inline_data || part?.fileData || part?.file_data) && isExplicitToolMediaPart(part));
}

// A JSON value is not a content block merely because it has a `text` field.
// Inspect only the protocol's content list; never walk arguments or examples.
function bridgeToolResultContent(content, param) {
  if (content == null || typeof content === "string") return content ?? "";
  const parts = Array.isArray(content) ? content : [content];
  if (!parts.length) return "";
  let normalized;
  let hasBlocks = false;
  let mixed = false;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part?.type === CLAUDE_BLOCK.THINKING || part?.type === CLAUDE_BLOCK.REDACTED_THINKING ||
        part?.type === RESPONSES_ITEM.ENCRYPTED_CONTENT || part?.type === RESPONSES_ITEM.REASONING ||
        part?.type === RESPONSES_ITEM.REASONING_TEXT) {
      invalidToolHistory(`${param}.${i}`, "Reasoning blocks cannot be used as tool output.");
    }
    if (part?.type === CLAUDE_BLOCK.SEARCH_RESULT &&
        (typeof part.source !== "string" || !part.source || typeof part.title !== "string" ||
         !Array.isArray(part.content) || !part.content.length || part.content.some(block =>
           block?.type !== CLAUDE_BLOCK.TEXT || typeof block.text !== "string" || !block.text) ||
         (part.citations != null && typeof part.citations.enabled !== "boolean"))) {
      invalidToolHistory(`${param}.${i}`, "A search result requires a source, title and non-empty text blocks.");
    }
    if (!isResultBlock(part)) {
      mixed = true;
      continue;
    }
    hasBlocks = true;
    if (part.type === RESPONSES_ITEM.INPUT_TEXT) {
      normalized ??= parts.slice();
      normalized[i] = { type: OPENAI_BLOCK.TEXT, text: part.text };
    }
  }
  if (!hasBlocks) return JSON.stringify(content);
  if (mixed) for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (isResultBlock(part)) continue;
    normalized ??= parts.slice();
    normalized[i] = { type: OPENAI_BLOCK.TEXT, text: typeof part === "string" ? part : JSON.stringify(part) };
  }
  return normalized ?? parts;
}

export function bridgeToolResult(block, param) {
  if (block.status === "running") {
    invalidToolHistory(`${param}.status`, "This route cannot represent a running Claude tool result. Use native Messages.");
  }
  if (block.is_error != null && typeof block.is_error !== "boolean") {
    invalidToolHistory(`${param}.is_error`, "A tool result's is_error field must be a boolean.");
  }
  const path = `${param}.content`;
  const content = claudeToolOutput(bridgeToolResultContent(block.content, path), path);
  return { content, is_error: block.is_error === true || block.status === "error" };
}

// Hybrid Chat clients also send Claude tool_result blocks. Keep their content
// on tool messages until the destination performs its own media lowering.
export function* expandToolResultMessages(messages, preserveErrorStatus = false) {
  for (const msg of messages) {
    if (msg.role !== ROLE.USER || !Array.isArray(msg.content)) {
      yield msg;
      continue;
    }
    const content = [];
    let hasResults = false;
    for (const part of msg.content) {
      if (part?.type === CLAUDE_BLOCK.TOOL_RESULT) {
        hasResults = true;
        yield { role: ROLE.TOOL, tool_call_id: part.tool_use_id, content: part.content,
          is_error: part.is_error === true || (preserveErrorStatus && part.status === "error") };
      } else {
        content.push(part);
      }
    }
    if (!hasResults) yield msg;
    else if (content.length) yield { ...msg, content };
  }
}

// Anthropic tool_use.id must match: ^[a-zA-Z0-9_-]+$
const TOOL_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

// Fallback streaming tool_call id when provider omits one (index optional)
export function fallbackToolCallId(index) {
  return index === undefined ? `call_${Date.now()}` : `call_${index}_${Date.now()}`;
}

// Generate deterministic tool call ID from position + tool name (cache-friendly)
export function generateToolCallId(msgIndex = 0, tcIndex = 0, toolName = "") {
  const name =
    typeof toolName === "string" && toolName
      ? `_${toolName.replace(/[^a-zA-Z0-9_-]/g, "")}`
      : "";
  return `call_msg${msgIndex}_tc${tcIndex}${name}`;
}

// Sanitize ID to match Anthropic pattern: keep only alphanumeric, underscore, hyphen
function sanitizeToolId(id) {
  if (!id || typeof id !== "string") return null;
  const sanitized = id.replace(/[^a-zA-Z0-9_-]/g, "");
  return sanitized.length > 0 ? sanitized : null;
}

// Only malformed histories need pairing. Reserve explicit replies across the
// whole run first, then consume each unclaimed call once in declaration order.
// Responses retains the function/custom distinction until this repair is over.
export function pairMissingToolReplies(messages, missing, customKinds) {
  let end = 0;
  for (const index of missing) {
    if (index < end) continue;
    let start = index;
    while (messages[start - 1]?.role === ROLE.TOOL) start--;
    end = index + 1;
    while (messages[end]?.role === ROLE.TOOL) end++;
    const assistant = messages[start - 1];
    const calls = assistant?.tool_calls;
    if (assistant?.role !== ROLE.ASSISTANT || !Array.isArray(calls)) continue;

    const supplied = new Map();
    for (let i = start; i < end; i++) {
      const id = messages[i].tool_call_id;
      if (typeof id === "string" && id) supplied.set(id, (supplied.get(id) || 0) + 1);
    }
    const functions = [];
    const custom = [];
    for (let i = 0; i < calls.length; i++) {
      const call = calls[i];
      if (!call?.id) continue;
      const answered = supplied.get(call.id);
      if (answered) supplied.set(call.id, answered - 1);
      else (customKinds?.get(call) ? custom : functions).push(i);
    }
    // Count typed reservations only among replies that can still fit.
    // A trailing orphan must not displace a valid earlier answer.
    let remaining = functions.length + custom.length;
    let neededFunctions = 0;
    let neededCustom = 0;
    if (customKinds) for (let i = index; i < end && remaining; i++) {
      const reply = messages[i];
      if (reply.tool_call_id) continue;
      const kind = customKinds.get(reply);
      if (kind === true) {
        if (neededCustom === custom.length) continue;
        neededCustom++;
      } else if (kind === false) {
        if (neededFunctions === functions.length) continue;
        neededFunctions++;
      }
      remaining--;
    }
    let fn = 0;
    let raw = 0;
    for (let i = index; i < end; i++) {
      const reply = messages[i];
      if (typeof reply.tool_call_id === "string" && reply.tool_call_id) continue;
      let isCustom = customKinds?.get(reply);
      if (isCustom === undefined) {
        const spareCustom = raw + neededCustom < custom.length;
        const spareFunction = fn + neededFunctions < functions.length;
        if (!spareCustom && !spareFunction) continue;
        isCustom = spareCustom && (!spareFunction || custom[raw] < functions[fn]);
      } else if (isCustom) {
        if (!neededCustom) continue;
        neededCustom--;
      } else {
        if (!neededFunctions) continue;
        neededFunctions--;
      }
      const position = isCustom ? custom[raw++] : functions[fn++];
      if (position !== undefined) reply.tool_call_id = calls[position].id;
    }
  }
}

// Fill missing IDs/arguments; Anthropic's character restriction is target-specific.
export function ensureToolCallIds(body, { sanitizeIds = true } = {}) {
  if (!body.messages || !Array.isArray(body.messages)) return body;

  let missing;
  let mappedIds;
  let usedIds;
  const normalizeId = (id, messageIndex, callIndex, name) => {
    const hasId = typeof id === "string" && id.length > 0;
    if (!sanitizeIds) return hasId ? id : generateToolCallId(messageIndex, callIndex, name);
    if (!mappedIds) { mappedIds = new Map(); usedIds = new Set(); }
    if (hasId && mappedIds.has(id)) return mappedIds.get(id);
    const candidate = (hasId && (TOOL_ID_PATTERN.test(id) ? id : sanitizeToolId(id)))
      || generateToolCallId(messageIndex, callIndex, name);
    let normalized = candidate;
    let suffix = 2;
    while (usedIds.has(normalized)) normalized = `${candidate}_${suffix++}`;
    usedIds.add(normalized);
    if (hasId) mappedIds.set(id, normalized);
    return normalized;
  };

  for (let i = 0; i < body.messages.length; i++) {
    const msg = body.messages[i];
    if (msg === null || typeof msg !== "object") continue;
    if (msg.role === "assistant" && msg.tool_calls && Array.isArray(msg.tool_calls)) {
      for (let j = 0; j < msg.tool_calls.length; j++) {
        const tc = msg.tool_calls[j];
        if (tc === null || typeof tc !== "object") continue;
        const id = normalizeId(tc.id, i, j, tc.function?.name);
        if (tc.id !== id) tc.id = id;
        if (!tc.type) {
          tc.type = "function";
        }
        // Ensure arguments is JSON string, not object
        if (tc.function?.arguments && typeof tc.function.arguments !== "string") {
          tc.function.arguments = JSON.stringify(tc.function.arguments);
        }
      }
    }

    // Validate tool_call_id in tool messages (role: "tool")
    if (msg.role === "tool") {
      if (typeof msg.tool_call_id === "string" && msg.tool_call_id) {
        const id = normalizeId(msg.tool_call_id, i, 0);
        if (msg.tool_call_id !== id) msg.tool_call_id = id;
      } else {
        (missing ??= []).push(i);
      }
    }

    // Also validate tool_use blocks in content (Claude format)
    if (Array.isArray(msg.content)) {
      for (let k = 0; k < msg.content.length; k++) {
        const block = msg.content[k];
        if (block === null || typeof block !== "object") continue;
        if (sanitizeIds && block.type === CLAUDE_BLOCK.TOOL_USE && block.id) {
          const id = normalizeId(block.id, i, k, block.name);
          if (block.id !== id) block.id = id;
        }
        if (sanitizeIds && block.type === CLAUDE_BLOCK.TOOL_RESULT && block.tool_use_id) {
          const id = normalizeId(block.tool_use_id, i, k);
          if (block.tool_use_id !== id) block.tool_use_id = id;
        }
      }
    }
  }

  if (missing) {
    pairMissingToolReplies(body.messages, missing);
    for (const i of missing) {
      const msg = body.messages[i];
      if (typeof msg.tool_call_id !== "string" || !msg.tool_call_id) msg.tool_call_id = normalizeId(null, i, 0);
    }
  }
  return body;
}

// Get tool_call ids from assistant message (OpenAI format: tool_calls, Claude format: tool_use in content)
export function getToolCallIds(msg) {
  if (msg?.role !== ROLE.ASSISTANT) return [];

  const ids = [];

  // OpenAI format: tool_calls array
  if (msg.tool_calls && Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      if (tc?.id) ids.push(tc.id);
    }
  }

  // Claude format: tool_use blocks in content
  if (Array.isArray(msg.content)) {
    for (const block of msg.content) {
      if (block?.type === CLAUDE_BLOCK.TOOL_USE && block.id) {
        ids.push(block.id);
      }
    }
  }

  return ids;
}

// Check if user message has tool_result for given ids (OpenAI format: role=tool, Claude format: tool_result in content)
export function hasToolResults(msg, toolCallIds) {
  if (!msg || !toolCallIds.length) return false;

  // OpenAI format: role = "tool" with tool_call_id
  if (msg.role === "tool" && msg.tool_call_id) {
    if (toolCallIds.includes(msg.tool_call_id)) return true;
    const rawId = splitToolCallId(msg.tool_call_id).rawId;
    return toolCallIds.some(id => splitToolCallId(id).rawId === rawId);
  }

  // Claude format: tool_result blocks in user message content
  if (msg.role === "user" && Array.isArray(msg.content)) {
    for (const block of msg.content) {
      if (block?.type === CLAUDE_BLOCK.TOOL_RESULT && toolCallIds.includes(block.tool_use_id)) {
        return true;
      }
    }
  }

  return false;
}

function findMatchingChatToolReplies(messages) {
  const waiting = new Map();
  const replies = new Map();
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (message?.role === ROLE.ASSISTANT) {
      for (const id of getToolCallIds(message)) {
        const rawId = splitToolCallId(id).rawId;
        // Reusing an unresolved ID makes the next reply ambiguous.
        waiting.set(rawId, waiting.has(rawId) ? null : index);
      }
    } else if (message?.role === ROLE.TOOL && message.tool_call_id) {
      const rawId = splitToolCallId(message.tool_call_id).rawId;
      const opener = waiting.get(rawId);
      if (Number.isInteger(opener)) {
        if (!replies.has(opener)) replies.set(opener, new Set());
        replies.get(opener).add(rawId);
      }
      waiting.delete(rawId);
    }
  }
  return replies;
}

// Reconcile every call against the contiguous result run, preserving supplied replies.
export function fixMissingToolResponses(body, { preserveInterleavedReplies = false } = {}) {
  if (!Array.isArray(body?.messages)) return body;
  const messages = body.messages;
  const suppliedReplies = preserveInterleavedReplies ? findMatchingChatToolReplies(messages) : null;
  let repaired;
  let copiedUntil = 0;
  for (let i = 0; i < messages.length; i++) {
    const ids = getToolCallIds(messages[i]);
    if (!ids.length || i + 1 === messages.length) continue;
    // Match each raw ID once. A parallel result run can arrive in any order;
    // repeatedly scanning/splicing all remaining calls made large tool batches
    // quadratic and decoded signed IDs again for every unsuccessful comparison.
    const waiting = new Map();
    const matched = new Set();
    for (let index = 0; index < ids.length; index++) {
      const rawId = splitToolCallId(ids[index]).rawId;
      let queue = waiting.get(rawId);
      if (!queue) waiting.set(rawId, queue = { indices: [], next: 0 });
      queue.indices.push(index);
    }
    let end = i + 1;
    for (; end < messages.length; end++) {
      const message = messages[end];
      const results = message?.role === ROLE.TOOL ? [message.tool_call_id]
        : message?.role === ROLE.USER && Array.isArray(message.content)
          ? message.content.filter(block => block?.type === CLAUDE_BLOCK.TOOL_RESULT).map(block => block.tool_use_id) : [];
      if (!results.length) break;
      for (const id of results) {
        const rawId = splitToolCallId(id).rawId;
        const queue = waiting.get(rawId);
        if (queue && queue.next < queue.indices.length) matched.add(queue.indices[queue.next++]);
      }
    }
    const laterReplies = suppliedReplies?.get(i);
    const pending = ids.filter((id, index) => !matched.has(index) && !laterReplies?.has(splitToolCallId(id).rawId));
    if (pending.length) {
      repaired ??= [];
      for (let index = copiedUntil; index < end; index++) repaired.push(messages[index]);
      copiedUntil = end;
      if (Array.isArray(messages[i]?.content) && !messages[i].tool_calls) {
        const content = pending.map(id => ({ type: CLAUDE_BLOCK.TOOL_RESULT, tool_use_id: id, content: "" }));
        const last = repaired.at(-1);
        if (end > i + 1 && last?.role === ROLE.USER && Array.isArray(last.content)) {
          const results = last.content.filter(block => block?.type === CLAUDE_BLOCK.TOOL_RESULT);
          const other = last.content.filter(block => block?.type !== CLAUDE_BLOCK.TOOL_RESULT);
          repaired[repaired.length - 1] = { ...last, content: [...results, ...content, ...other] };
        } else repaired.push({ role: ROLE.USER, content });
      } else {
        for (const id of pending) repaired.push({ role: ROLE.TOOL, tool_call_id: id, content: "" });
      }
    }
    i = end - 1;
  }
  if (repaired) {
    for (let index = copiedUntil; index < messages.length; index++) repaired.push(messages[index]);
    body.messages = repaired;
  }
  return body;
}

/**
 * Claude tool schema requires `type` to be explicitly set.
 * Strict gateways (e.g. MiniMax) reject payloads omitting it with HTTP 400.
 * Defaults missing `type` to "custom".
 */
export function defaultClaudeToolType(tools) {
  if (!Array.isArray(tools)) return tools;
  return tools.map((tool) => {
    if (tool && typeof tool === "object" && !tool.type) {
      return { type: "custom", ...tool };
    }
    return tool;
  });
}

// Whether Claude-format tools need explicit `type` defaulting before dispatch.
// Only gateways that declare the `requireClaudeToolType` quirk (MiniMax) reject typeless
// tools. Applying the default globally breaks Claude-format endpoints that only accept the
// legacy typeless tool shape — DeepSeek's Anthropic-compatible endpoint answers HTTP 400
// "unknown variant `custom`" and every Claude Code request routed there fails (#3905).
export function shouldDefaultClaudeToolType(provider, finalFormat, tools, PROVIDERS) {
  return (
    finalFormat === FORMATS.CLAUDE
    && Array.isArray(tools)
    && PROVIDERS?.[provider]?.quirks?.requireClaudeToolType === true
  );
}
