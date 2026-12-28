// Tool call helper functions for translator

import { FORMATS, isGoogleFormat } from "../formats.js";
import { ROLE, CLAUDE_BLOCK, OPENAI_BLOCK, RESPONSES_ITEM, RESPONSES_TOOL } from "../schema/index.js";
import { splitToolCallId } from "./thoughtSignature.js";
import { isExplicitToolMediaPart } from "./multimodal.js";
import { claudeToolInput, claudeToolOutput } from "./claudeContent.js";
import { safeParseJSON } from "./json.js";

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
  if (block.status === "running" || block.status === "in_progress" || block.status === "queued") {
    invalidToolHistory(`${param}.status`, "This route cannot represent an unfinished tool result. Supply a terminal result or use native Messages.");
  }
  if (block.is_error != null && typeof block.is_error !== "boolean") {
    invalidToolHistory(`${param}.is_error`, "A tool result's is_error field must be a boolean.");
  }
  const path = `${param}.content`;
  const content = claudeToolOutput(bridgeToolResultContent(block.content, path), path);
  return { content, is_error: block.is_error === true || block.status === "error" ||
    block.status === "incomplete" || block.status === "failed" };
}

// Hybrid Chat clients also send Claude tool_result blocks. Keep their content
// on tool messages until the destination performs its own media lowering.
export function* expandToolResultMessages(messages, preserveErrorStatus = false) {
  for (const [index, msg] of messages.entries()) {
    if (!record(msg)) invalidToolHistory(`messages.${index}`, "Supply a message object.");
    if (msg.role === ROLE.TOOL && (msg.status != null || msg.is_error != null)) {
      // Status is envelope metadata. Do not normalize the application payload
      // here: the destination still owns its JSON, media and visibility rules.
      const { is_error } = bridgeToolResult({ status: msg.status, is_error: msg.is_error }, `messages.${index}`);
      yield is_error && !msg.is_error ? { ...msg, is_error } : msg;
      continue;
    }
    if (msg.role !== ROLE.USER || (!Array.isArray(msg.content) && msg.content?.type !== CLAUDE_BLOCK.TOOL_RESULT)) {
      yield msg;
      continue;
    }
    const parts = Array.isArray(msg.content) ? msg.content : [msg.content];
    let content;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part?.type === CLAUDE_BLOCK.TOOL_RESULT) {
        content ??= parts.slice(0, i);
        const result = bridgeToolResult(part, `messages.${index}.content.${i}`);
        yield { role: ROLE.TOOL, tool_call_id: part.tool_use_id, content: result.content,
          ...(result.is_error || preserveErrorStatus ? { is_error: result.is_error } : {}) };
      } else if (content) content.push(part);
    }
    if (!content) yield msg;
    else if (content.length) yield { ...msg, content };
  }
}

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const hasId = id => typeof id === "string" && !!id.trim();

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

function inReplyRun(message) {
  if (message?.role === ROLE.TOOL) return true;
  // Match the Responses bridge's transparent instruction notices. A normal
  // user turn or a structured tool update always starts a fresh boundary.
  return (message?.role === ROLE.DEVELOPER || message?.role === ROLE.SYSTEM) &&
    (typeof message.content === "string" || (Array.isArray(message.content) &&
      message.content.every(part => part?.type === OPENAI_BLOCK.TEXT)));
}

// Responses retains the function/custom distinction until this repair is over.
// Reserve explicit replies, even after a notice. Complete unkeyed batches have
// an ordering convention; a partial one cannot identify the missing slots.
export function pairMissingToolReplies(messages, missing, customKinds) {
  let end = 0;
  for (const index of missing) {
    if (index < end) continue;
    let start = index;
    while (inReplyRun(messages[start - 1])) start--;
    end = index + 1;
    while (inReplyRun(messages[end])) end++;
    const assistant = messages[start - 1];
    const calls = assistant?.tool_calls;
    if (assistant?.role !== ROLE.ASSISTANT || !Array.isArray(calls)) continue;

    const supplied = new Map();
    for (let i = start; i < end; i++) {
      const id = messages[i].tool_call_id;
      if (messages[i].role === ROLE.TOOL && hasId(id)) supplied.set(id, (supplied.get(id) || 0) + 1);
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
    let untyped = false;
    for (let i = index; i < end && remaining; i++) {
      const reply = messages[i];
      if (reply.role !== ROLE.TOOL || hasId(reply.tool_call_id)) continue;
      const kind = customKinds?.get(reply);
      if (kind === true) {
        if (neededCustom === custom.length) continue;
        neededCustom++;
      } else if (kind === false) {
        if (neededFunctions === functions.length) continue;
        neededFunctions++;
      } else untyped = true;
      remaining--;
    }
    if (remaining && (untyped || (neededFunctions && neededFunctions < functions.length) ||
        (neededCustom && neededCustom < custom.length))) {
      invalidToolHistory("input", "Supply call_id for each output in a partial parallel tool batch.");
    }
    let fn = 0;
    let raw = 0;
    for (let i = index; i < end; i++) {
      const reply = messages[i];
      if (reply.role !== ROLE.TOOL || hasId(reply.tool_call_id)) continue;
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

function conversationParts(message) {
  if (Array.isArray(message?.content)) return message.content;
  if (record(message?.content)) return [message.content];
  return [];
}

// Only malformed or nonportable identities need this extra pass. A generated
// call must not claim an existing result or force a valid later ID to change.
function reservedIds(messages) {
  const ids = new Set();
  for (const msg of messages) {
    if (msg?.role === ROLE.TOOL) ids.add(msg.tool_call_id);
    else if (msg?.role === ROLE.ASSISTANT) {
      if (Array.isArray(msg.tool_calls)) for (const call of msg.tool_calls) ids.add(call?.id);
      for (const block of conversationParts(msg)) {
        if (block?.type === CLAUDE_BLOCK.TOOL_USE || block?.type === CLAUDE_BLOCK.SERVER_TOOL_USE) ids.add(block.id);
      }
    } else if (msg?.role === ROLE.USER) {
      for (const block of conversationParts(msg)) if (block?.type === CLAUDE_BLOCK.TOOL_RESULT) ids.add(block.tool_use_id);
    }
  }
  return ids;
}

// A Chat result has no ordering guarantee. Reserve *all* explicit IDs in this
// assistant turn, including late and mixed-format replies, then resolve unique
// names before a single unnamed remainder. Never guess between parallel calls.
function repairChatReplies(messages, opener) {
  const pending = new Map();
  const assistant = messages[opener];
  const add = (id, name) => {
    if (!hasId(id)) return;
    if (pending.has(id)) invalidToolHistory(`messages.${opener}`, "Parallel tool calls must have distinct identifiers.");
    pending.set(id, name);
  };
  for (const call of assistant?.tool_calls ?? []) add(call?.id, call?.function?.name ?? call?.custom?.name);
  for (const block of conversationParts(assistant)) if (block?.type === CLAUDE_BLOCK.TOOL_USE) add(block.id, block.name);
  const missing = [];
  const reject = param => invalidToolHistory(param, "Supply the identifier of one unanswered tool call from the preceding assistant turn.");
  let interrupted = false;
  const reserve = (result, key, param) => {
    if (hasId(result[key])) {
      if (!pending.delete(result[key])) reject(param);
    } else {
      if (interrupted) reject(param);
      missing.push({ result, key, param });
    }
  };
  for (let i = opener + 1; i < messages.length; i++) {
    const message = messages[i];
    if (message?.role === ROLE.ASSISTANT) break;
    if (message?.role === ROLE.TOOL) reserve(message, "tool_call_id", `messages.${i}.tool_call_id`);
    if (message?.role === ROLE.USER) {
      let hasResult = false;
      for (const [index, block] of conversationParts(message).entries()) {
        if (block?.type !== CLAUDE_BLOCK.TOOL_RESULT) continue;
        hasResult = true;
        reserve(block, "tool_use_id", `messages.${i}.content.${index}.tool_use_id`);
      }
      if (!hasResult) interrupted = true;
    }
  }
  const byName = new Map();
  for (const [id, name] of pending) byName.set(name, byName.has(name) ? null : id);
  let unnamed;
  for (const reply of missing) {
    const { result, key, param } = reply;
    const name = result.name ?? result.tool_name;
    if (name == null) {
      if (unnamed) reject(param);
      unnamed = reply;
      continue;
    }
    const id = byName.get(name);
    if (!id || !pending.delete(id) || (result.tool_name != null && result.tool_name !== name)) reject(param);
    result[key] = id;
  }
  if (unnamed) {
    if (pending.size !== 1) reject(unnamed.param);
    unnamed.result[unnamed.key] = pending.keys().next().value;
  }
}

function checkCallStatus(call, path) {
  if (call.status === "in_progress" || call.status === "queued" || call.status === "running" ||
      call.status === "failed" || call.status === "incomplete" || call.status === "cancelled") {
    invalidToolHistory(`${path}.status`, "This route cannot replay an unfinished tool call as a completed call.");
  }
}

// Fill missing IDs/arguments; Anthropic's character restriction is target-specific.
export function ensureToolCallIds(body, { sanitizeIds = true, sourceFormat, targetFormat } = {}) {
  const chat = sourceFormat === FORMATS.OPENAI && (body.messages != null || !Object.hasOwn(body, "input"));
  if (chat && body.messages != null && !Array.isArray(body.messages)) invalidToolHistory("messages", "Supply an array of messages.");
  if (!Array.isArray(body.messages)) return body;
  const chatWire = targetFormat === FORMATS.OPENAI || targetFormat === FORMATS.OPENAI_RESPONSES || targetFormat === FORMATS.CODEX;
  const google = isGoogleFormat(targetFormat);
  if (chat && body.tools != null) {
    if (!Array.isArray(body.tools)) invalidToolHistory("tools", "Supply an array of tools.");
    for (let i = 0; i < body.tools.length; i++) {
      const tool = body.tools[i];
      if (!record(tool)) invalidToolHistory(`tools.${i}`, "Supply a tool declaration object.");
      if (!chatWire || tool.type !== OPENAI_BLOCK.FUNCTION) continue;
      const fn = tool.function ?? tool;
      if (!hasId(fn.name) || (tool.name != null && tool.name !== fn.name) || tool.custom != null) {
        invalidToolHistory(`tools.${i}.${tool.function ? "function." : ""}name`, "Supply one nonempty function name.");
      }
      if (fn.description != null && typeof fn.description !== "string") {
        invalidToolHistory(`tools.${i}.${tool.function ? "function." : ""}description`, "A function description must be text.");
      }
    }
  }

  let missing;
  let opener = -1;
  let mappedIds, usedIds, nextSuffix;
  const normalizeId = (id, messageIndex, callIndex, name) => {
    const supplied = hasId(id);
    if (supplied && (!sanitizeIds || TOOL_ID_PATTERN.test(id))) return id;
    if (supplied && mappedIds?.has(id)) return mappedIds.get(id);
    usedIds ??= reservedIds(body.messages);
    const candidate = (supplied && sanitizeToolId(id)) || generateToolCallId(messageIndex, callIndex, name);
    let normalized = candidate;
    if (usedIds.has(candidate)) {
      nextSuffix ??= new Map();
      let suffix = nextSuffix.get(candidate) ?? 2;
      do { normalized = `${candidate}_${suffix++}`; } while (usedIds.has(normalized));
      nextSuffix.set(candidate, suffix);
    }
    usedIds.add(normalized);
    if (supplied) (mappedIds ??= new Map()).set(id, normalized);
    return normalized;
  };

  for (let i = 0; i < body.messages.length; i++) {
    const msg = body.messages[i];
    if (!record(msg)) {
      if (chat) invalidToolHistory(`messages.${i}`, "Supply a message object.");
      continue;
    }
    if (msg.role === ROLE.ASSISTANT) opener = i;
    if (chat && msg.tool_calls != null && (!Array.isArray(msg.tool_calls) || msg.role !== ROLE.ASSISTANT)) {
      invalidToolHistory(`messages.${i}.tool_calls`, "Tool calls must be an array on an assistant message.");
    }
    if (msg.role === ROLE.ASSISTANT && Array.isArray(msg.tool_calls)) {
      for (let j = 0; j < msg.tool_calls.length; j++) {
        const tc = msg.tool_calls[j];
        if (!record(tc)) {
          if (chat) invalidToolHistory(google ? "messages.tool_calls" : `messages.${i}.tool_calls.${j}`, "Supply a tool call object.");
          continue;
        }
        const kind = tc.type ?? (tc.custom != null && tc.function == null ? RESPONSES_TOOL.CUSTOM : OPENAI_BLOCK.FUNCTION);
        const name = (kind === RESPONSES_TOOL.CUSTOM ? tc.custom : tc.function)?.name;
        if (chat) {
          const path = `messages.${i}.tool_calls.${j}`;
          checkCallStatus(tc, path);
          if (tc.id != null && typeof tc.id !== "string") invalidToolHistory(`${path}.id`, "A tool call identifier must be a string.");
          if (kind !== OPENAI_BLOCK.FUNCTION && kind !== RESPONSES_TOOL.CUSTOM ||
              (tc.function != null && tc.custom != null)) invalidToolHistory(path, "Supply one identified function or custom tool call.");
          if (!hasId(name) || (tc.name != null && tc.name !== name)) {
            invalidToolHistory(`${path}.${kind}.name`, "Supply one nonempty tool call name.");
          }
          if (chatWire && kind === OPENAI_BLOCK.FUNCTION) {
            const args = tc.function.arguments;
            if (args == null || (typeof args === "string" && !args.trim())) tc.function.arguments = "{}";
            else if (!record(safeParseJSON(args, null))) {
              invalidToolHistory(`${path}.function.arguments`, "Function arguments must be a JSON object.");
            }
          }
        }
        const id = normalizeId(tc.id, i, j, name);
        if (tc.id !== id) tc.id = id;
        if (tc.type == null) tc.type = kind;
        if (tc.function?.arguments != null && typeof tc.function.arguments !== "string") {
          tc.function.arguments = JSON.stringify(tc.function.arguments);
        }
      }
    }
    if (msg.role === ROLE.TOOL) {
      if (chat && msg.tool_call_id != null && typeof msg.tool_call_id !== "string") {
        invalidToolHistory(`messages.${i}.tool_call_id`, "A tool result identifier must be a string.");
      }
      if (hasId(msg.tool_call_id)) {
        const id = normalizeId(msg.tool_call_id, i, 0);
        if (msg.tool_call_id !== id) msg.tool_call_id = id;
      } else if (chat || sourceFormat == null) (missing ??= new Set()).add(opener);
      continue;
    }

    if (chat && (targetFormat === FORMATS.OPENAI_RESPONSES || targetFormat === FORMATS.CODEX) && msg.role === ROLE.ASSISTANT) {
      const ids = getToolCallIds(msg);
      if (ids.length > 1 && new Set(ids).size !== ids.length) {
        invalidToolHistory(`messages.${i}`, "Parallel tool calls must have distinct identifiers.");
      }
    }
    if (!msg.content || typeof msg.content !== "object") continue;
    const parts = conversationParts(msg);
    let kept;
    for (let k = 0; k < parts.length; k++) {
      const block = parts[k];
      if (chat && !record(block) && typeof block !== "string") {
        invalidToolHistory(google ? "messages.content" : `messages.${i}.content.${k}`, "Supply a content block or text.");
      }
      if (chat && chatWire && ((msg.role === ROLE.ASSISTANT && block?.type === CLAUDE_BLOCK.TOOL_RESULT) ||
          (msg.role === ROLE.USER && block?.type === CLAUDE_BLOCK.TOOL_USE))) {
        invalidToolHistory(`messages.${i}.content.${k}`, "Tool calls and results must come from their respective conversation roles.");
      }
      if (msg.role === ROLE.ASSISTANT && block?.type === CLAUDE_BLOCK.TOOL_USE) {
        if (chat && chatWire) {
          const path = `messages.${i}.content.${k}`;
          checkCallStatus(block, path);
          if (!hasId(block.id) || !hasId(block.name)) invalidToolHistory(path, "A tool call requires an identifier and name.");
          const input = claudeToolInput(block.input, `${path}.input`);
          (msg.tool_calls ??= []).push({ type: OPENAI_BLOCK.FUNCTION, id: block.id,
            function: { name: block.name, arguments: JSON.stringify(input) } });
          kept ??= parts.slice(0, k);
          continue;
        }
        if (sanitizeIds && block.id) {
          const id = normalizeId(block.id, i, k, block.name);
          if (block.id !== id) block.id = id;
        }
      }
      if (msg.role === ROLE.USER && block?.type === CLAUDE_BLOCK.TOOL_RESULT) {
        if (chat && block.tool_use_id != null && typeof block.tool_use_id !== "string") {
          invalidToolHistory(`messages.${i}.content.${k}.tool_use_id`, "A tool result identifier must be a string.");
        }
        if (chat && !hasId(block.tool_use_id)) (missing ??= new Set()).add(opener);
        else if (sanitizeIds && block.tool_use_id) {
          const id = normalizeId(block.tool_use_id, i, k);
          if (block.tool_use_id !== id) block.tool_use_id = id;
        }
      }
      if (kept) kept.push(block);
    }
    if (kept) msg.content = kept.length ? kept : null;
  }
  if (missing) for (const index of missing) repairChatReplies(body.messages, index);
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
  if (msg.content && typeof msg.content === "object") for (const block of conversationParts(msg)) {
    if (block?.type === CLAUDE_BLOCK.TOOL_USE && block.id) ids.push(block.id);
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

function* replyIds(message) {
  if (message?.role === ROLE.TOOL) yield message.tool_call_id;
  else if (message?.role === ROLE.USER && typeof message.content === "object") {
    for (const block of conversationParts(message)) if (block?.type === CLAUDE_BLOCK.TOOL_RESULT) yield block.tool_use_id;
  }
}

// Codex also accepts explicitly keyed, asynchronous replies across turns.
// Reusing an unanswered ID makes such a later reply ambiguous.
function findMatchingChatToolReplies(messages) {
  const waiting = new Map();
  const replies = new Map();
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (message?.role === ROLE.ASSISTANT) {
      for (const id of getToolCallIds(message)) waiting.set(id, waiting.has(id) ? null : index);
    } else for (const id of replyIds(message)) {
      const opener = waiting.get(id);
      if (Number.isInteger(opener)) {
        if (!replies.has(opener)) replies.set(opener, new Set());
        replies.get(opener).add(id);
      }
      waiting.delete(id);
    }
  }
  return replies;
}

// Match exact identities first, including signed calls that share a raw ID.
// Only a real signature can establish the alternate spelling of an ID.
function pendingCalls(ids, answered, laterReplies) {
  const remaining = [];
  for (const id of ids) {
    const count = answered.get(id);
    if (count) answered.set(id, count - 1);
    else if (!laterReplies?.has(id)) remaining.push(id);
  }
  if (!remaining.length || !answered.size) return remaining;
  const signedReplies = new Map();
  for (const [id, count] of answered) {
    if (!count) continue;
    const { rawId, thoughtSignature } = splitToolCallId(id);
    if (thoughtSignature) signedReplies.set(rawId, (signedReplies.get(rawId) ?? 0) + count);
  }
  return remaining.filter(id => {
    const { rawId, thoughtSignature } = splitToolCallId(id);
    const candidates = thoughtSignature ? answered : signedReplies;
    const count = candidates.get(thoughtSignature ? rawId : id);
    if (!count) return true;
    candidates.set(thoughtSignature ? rawId : id, count - 1);
    return false;
  });
}

// Reconcile each assistant turn before closing a genuinely interrupted batch.
// A late receipt must never be preempted by an earlier empty success.
export function fixMissingToolResponses(body, { preserveInterleavedReplies = false } = {}) {
  if (!Array.isArray(body?.messages)) return body;
  const messages = body.messages;
  const suppliedReplies = preserveInterleavedReplies ? findMatchingChatToolReplies(messages) : null;
  let repaired;
  let copiedUntil = 0;
  for (let i = 0; i < messages.length; i++) {
    const ids = getToolCallIds(messages[i]);
    if (!ids.length || i + 1 === messages.length) continue;
    const answered = new Map();
    let end = i + 1;
    for (let j = end; j < messages.length && messages[j]?.role !== ROLE.ASSISTANT; j++) {
      let hasResult = false;
      for (const id of replyIds(messages[j])) {
        hasResult = true;
        answered.set(id, (answered.get(id) ?? 0) + 1);
      }
      if (hasResult && j === end) end++;
    }
    const pending = pendingCalls(ids, answered, suppliedReplies?.get(i));
    if (pending.length) {
      repaired ??= [];
      for (let index = copiedUntil; index < end; index++) repaired.push(messages[index]);
      copiedUntil = end;
      const missing = "No result was supplied for this tool call.";
      if (typeof messages[i]?.content === "object" && !messages[i].tool_calls?.length) {
        const content = pending.map(id => ({ type: CLAUDE_BLOCK.TOOL_RESULT, tool_use_id: id, is_error: true, content: missing }));
        const last = repaired.at(-1);
        if (end > i + 1 && last?.role === ROLE.USER && Array.isArray(last.content)) {
          const results = last.content.filter(block => block?.type === CLAUDE_BLOCK.TOOL_RESULT);
          const other = last.content.filter(block => block?.type !== CLAUDE_BLOCK.TOOL_RESULT);
          repaired[repaired.length - 1] = { ...last, content: [...results, ...content, ...other] };
        } else repaired.push({ role: ROLE.USER, content });
      } else {
        for (const id of pending) repaired.push({ role: ROLE.TOOL, tool_call_id: id, is_error: true, content: missing });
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
  let normalized;
  for (let i = 0; i < tools.length; i++) {
    const tool = tools[i];
    if (!record(tool) || tool.type) continue;
    normalized ??= tools.slice();
    normalized[i] = { ...tool, type: RESPONSES_TOOL.CUSTOM };
  }
  return normalized ?? tools;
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
