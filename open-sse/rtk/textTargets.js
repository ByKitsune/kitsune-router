import { FORMATS, isGoogleFormat } from "../translator/formats.js";
import { CLAUDE_BLOCK, GEMINI_ROLE, OPENAI_BLOCK, RESPONSES_ITEM, ROLE, TOOL_ERROR_PREFIX } from "../translator/schema/index.js";
import { COMMANDCODE_BLOCK, MAX_HEADROOM_BYTES, RAW_CAP, TOOL_OUTPUT_MAX_DEPTH } from "./constants.js";
import { READ_NUMBERED_LINE_RE } from "./filters/readNumbered.js";

const TOOL_FIELDS = ["result", "output", "content", "parts", "text"];
const TEXT_PARTS = new Set([OPENAI_BLOCK.TEXT, RESPONSES_ITEM.INPUT_TEXT, RESPONSES_ITEM.OUTPUT_TEXT]);
const RESPONSE_FORMATS = new Set([FORMATS.CODEX, FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI_RESPONSE]);
const READ_TOOL = /(?:^|__)(?:read(?:_?(?:many_?)?files?)?|view(?:_?file)?|open_?file)(?:_ide)?$/i;
const ERROR_MARKER = TOOL_ERROR_PREFIX.trimEnd();

function protectedResult(value) {
  return (value?.is_error != null && value.is_error !== false) || (value?.isError != null && value.isError !== false)
    || value?.error != null || value?.success === false
    || (value?.status != null && !["completed", "success", "ok"].includes(value.status));
}

export function protectedText(text) {
  if (typeof text !== "string") return false;
  const start = text.trimStart();
  return start.startsWith(ERROR_MARKER) || /^data:[^,\r\n]*;base64,/i.test(start);
}

export function opaque(part) {
  return protectedResult(part) || part?.thought || part?.thoughtSignature || part?.thought_signature
    || part?.extra_content?.google?.thought_signature || part?.signature || part?.citations?.length
    || part?.annotations?.length || part?.encrypted_content != null || part?.reasoning_encrypted_content != null;
}

// Keep source captures local. The name alone is often generic ("read"); use
// the matching call's path, never a later call reusing its ID. Arguments are
// not forwarded to the text proxy, nor are signatures attached to the call.
function sourceRead(name, input) {
  if (!READ_TOOL.test(name)) return false;
  if (typeof input === "string") {
    if (input.length > 65536) return true;
    try { input = JSON.parse(input); } catch { return true; }
  }
  const path = input?.file_path ?? input?.filePath ?? input?.path ?? input?.file ?? input?.filename ?? input?.target_file;
  if (typeof path === "string" && /\.(?:log|txt)$/i.test(path)) return false;
  return (typeof path === "string" && /\.[^./\\]+$/.test(path)) || !/^read$/i.test(name);
}

function recordCall(ctx, id, name, input) {
  if (typeof id !== "string" || !id) return;
  ctx.calls ??= new Map();
  ctx.calls.set(id, typeof name === "string" && name ? { id, name, source: sourceRead(name, input) } : null);
}

function tool(ctx, id, name) {
  if (id != null && (typeof id !== "string" || !id.trim())) return null;
  if (id == null && !ctx.toolsOnly && !name) return null;
  const declared = ctx.calls?.get(id);
  if (declared === null || declared?.source || (declared && name && declared.name !== name)) return null;
  if (declared) return declared;
  if (name != null && (typeof name !== "string" || !name || sourceRead(name))) return null;
  return { id, name };
}

function protectedPart(part) {
  return protectedResult(part) || protectedText(typeof part === "string" ? part : part?.text);
}

function unsafePart(part) {
  return !part || typeof part !== "object" || Array.isArray(part) || protectedPart(part)
    || (TEXT_PARTS.has(part.type) && typeof part.text !== "string");
}

function toolText(ctx, object, key, shape, call) {
  if (!call || !object || !Object.hasOwn(object, key) || opaque(object)) return;
  const text = object[key];
  if (typeof text !== "string" || text.length > (ctx.toolsOnly ? RAW_CAP : MAX_HEADROOM_BYTES)
    || !text.trim() || protectedText(text) || READ_NUMBERED_LINE_RE.test(text)) return;
  const first = text.trimStart()[0];
  let json = false;
  if (first === "{" || first === "[" || first === '"') {
    if (!ctx.toolsOnly && (first !== "[" || /^\s*\[\s*["[{]/.test(text))) return;
    if (Buffer.byteLength(text) > (ctx.toolsOnly ? RAW_CAP : MAX_HEADROOM_BYTES)) return;
    try {
      const parsed = JSON.parse(text);
      // Never submit structured values to a prose compressor. Only local
      // whitespace removal is allowed, and only for complete JSON containers.
      if (!ctx.toolsOnly || !parsed || typeof parsed !== "object" || opaque(parsed)) return;
      json = true;
    } catch {
      // Truncated objects, arrays and JSON Lines must not become log summaries.
      if (first === "{" || first === '"' || /^\s*\[\s*["[{]/.test(text)) return;
    }
  } else if (/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(text.trim())) return;
  ctx.visit(object, key, ROLE.TOOL, shape, call, ctx.owner, json);
}

function toolContent(ctx, object, key, shape, call) {
  if (!call) return;
  const content = object[key];
  if (typeof content === "string") {
    toolText(ctx, object, key, shape === "openai-tool" ? shape : `${shape}-string`, call);
  } else if (Array.isArray(content)) {
    if (content.some(unsafePart)) return;
    for (const part of content) {
      if (TEXT_PARTS.has(part?.type)) toolText(ctx, part, "text", `${shape}-array`, call);
    }
  } else if (TEXT_PARTS.has(content?.type)) {
    toolText(ctx, content, "text", `${shape}-block`, call);
  }
}

// A failure can be nested inside one branch of a Struct. Inspect all known
// wrappers before proposing any sibling text as a successful tool result.
function unsafeGeminiResult(value, depth = 0) {
  if (protectedPart(value)) return true;
  if (!value || typeof value !== "object") return false;
  if (depth >= TOOL_OUTPUT_MAX_DEPTH) return true;
  if (Array.isArray(value)) return value.some(unsafePart);
  for (const key of TOOL_FIELDS) {
    if (Object.hasOwn(value, key) && unsafeGeminiResult(value[key], depth + 1)) return true;
  }
  return false;
}

// Only descend through recognized result envelopes. Never treat an arbitrary
// record in a Struct array, a media part or a nested example as tool prose.
function geminiResult(ctx, value, call) {
  if (!value || typeof value !== "object" || opaque(value)) return;
  if (Array.isArray(value)) {
    for (const part of value) {
      if (TEXT_PARTS.has(part?.type)) toolText(ctx, part, "text", "gemini-tool-result", call);
    }
    return;
  }
  if (value.type != null && !TEXT_PARTS.has(value.type)) return;
  for (const key of TOOL_FIELDS) {
    if (!Object.hasOwn(value, key)) continue;
    if (typeof value[key] === "string") {
      if (key === "parts" || (key === "text" && !value.type && Object.keys(value).length !== 1)) continue;
      toolText(ctx, value, key, "gemini-tool-result", call);
    } else geminiResult(ctx, value[key], call);
  }
}

function messageText(ctx, object, key, role, name) {
  if (ctx.toolsOnly || (role !== ROLE.ASSISTANT && role !== ROLE.USER) || opaque(object)) return;
  const text = object?.[key];
  if (typeof text !== "string" || !text.trim() || protectedText(text)) return;
  ctx.visit(object, key, role, null, typeof name === "string" && name ? { name } : null, ctx.owner);
}

function visitKiro(ctx, state) {
  const turn = entry => {
    ctx.owner = entry;
    const user = entry?.userInputMessage;
    if (user && !opaque(user)) {
      // Translation mirrors the system and thinking prefix into a user turn.
      // Even user-message compression must not shorten these instructions.
      if (!ctx.toolsOnly && typeof user.content === "string" && !user.content.includes("<instructions>")
        && !user.content.includes("[Context: Current time is ")) messageText(ctx, user, "content", ROLE.USER);
      const results = user.userInputMessageContext?.toolResults;
      if (!Array.isArray(results)) return;
      for (const result of results) {
        if (!result?.toolUseId || opaque(result) || !Array.isArray(result.content) || result.content.some(unsafePart)) continue;
        const call = tool(ctx, result.toolUseId, result.name);
        for (const part of result.content) {
          if (part?.type == null || TEXT_PARTS.has(part.type)) toolText(ctx, part, "text", "kiro-tool-result", call);
        }
      }
    } else if (entry?.assistantResponseMessage) {
      const assistant = entry.assistantResponseMessage;
      if (Array.isArray(assistant.toolUses)) {
        for (const use of assistant.toolUses) recordCall(ctx, use?.toolUseId, use?.name, use?.input);
      }
      messageText(ctx, assistant, "content", ROLE.ASSISTANT);
    }
  };
  if (Array.isArray(state.history)) for (const entry of state.history) turn(entry);
  if (state.currentMessage) turn(state.currentMessage);
}

function visitGemini(ctx, contents) {
  if (!Array.isArray(contents)) return;
  let unnamed;
  for (const turn of contents) {
    if (!Array.isArray(turn?.parts) || opaque(turn)) continue;
    ctx.owner = turn;
    for (const part of turn.parts) {
      const result = part?.functionResponse ?? part?.function_response;
      if (!result) {
        if (!part?.functionCall && !part?.function_call) {
          messageText(ctx, part, "text", turn.role === GEMINI_ROLE.MODEL ? ROLE.ASSISTANT : ROLE.USER);
        }
        continue;
      }
      const { id, name } = result;
      // ID-less Google calls of the same name are paired by occurrence,
      // including a failed result that is never sent for compression.
      const queue = id == null && unnamed?.get(name);
      const call = queue && queue.next < queue.calls.length ? queue.calls[queue.next++] : tool(ctx, id, name);
      if (!call || call.source || opaque(part) || opaque(result) || unsafeGeminiResult(result.response)) continue;
      call.id ??= name;
      if (call.id) geminiResult(ctx, result.response, call);
    }
    // A hybrid turn may answer an earlier call and open a new one.
    for (const part of turn.parts) {
      const invocation = part?.functionCall ?? part?.function_call;
      if (!invocation) continue;
      const { id, name, args } = invocation;
      if (id != null) recordCall(ctx, id, name, args);
      else if (typeof name === "string" && name.trim()) {
        unnamed ??= new Map();
        if (!unnamed.has(name)) unnamed.set(name, { calls: [], next: 0 });
        unnamed.get(name).calls.push({ id: name, name, source: sourceRead(name, args) });
      }
    }
  }
}

function visitMessage(ctx, item, commandCode) {
  if (!item) return;
  ctx.owner = item;
  if (item.type === RESPONSES_ITEM.FUNCTION_CALL || item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL) {
    recordCall(ctx, item.call_id, item.name, item.arguments ?? item.input);
    return;
  }
  if (item.role === ROLE.ASSISTANT && Array.isArray(item.tool_calls)) {
    for (const call of item.tool_calls) recordCall(ctx, call?.id, call?.function?.name, call?.function?.arguments);
  }
  if (opaque(item)) return;
  if (item.type === RESPONSES_ITEM.FUNCTION_CALL_OUTPUT || item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT) {
    if (item.call_id) toolContent(ctx, item, "output", "openai-responses", tool(ctx, item.call_id, item.name));
    return;
  }
  if (item.type != null && item.type !== RESPONSES_ITEM.MESSAGE) return;
  if (item.role === ROLE.SYSTEM || item.role === ROLE.DEVELOPER) return;
  if (item.role === ROLE.TOOL && !commandCode) {
    toolContent(ctx, item, "content", "openai-tool", tool(ctx, item.tool_call_id, item.tool_name ?? item.name));
    return;
  }
  if (typeof item.content === "string") return messageText(ctx, item, "content", item.role, item.name);
  const parts = Array.isArray(item.content) ? item.content : item.content ? [item.content] : [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part || opaque(part)) continue;
    if (part.type === CLAUDE_BLOCK.TOOL_USE || part.type === CLAUDE_BLOCK.SERVER_TOOL_USE) {
      recordCall(ctx, part.id, part.name, part.input);
    } else if (commandCode && part.type === COMMANDCODE_BLOCK.TOOL_CALL) {
      recordCall(ctx, part.toolCallId, part.toolName, part.input);
    } else if ((part.type === CLAUDE_BLOCK.TOOL_RESULT || part.type === CLAUDE_BLOCK.WEB_SEARCH_TOOL_RESULT) && part.tool_use_id) {
      toolContent(ctx, part, "content", "claude", tool(ctx, part.tool_use_id, part.name));
    } else if (commandCode && part.type === COMMANDCODE_BLOCK.TOOL_RESULT && part.toolCallId) {
      const call = tool(ctx, part.toolCallId, part.toolName);
      if (part.output?.type === OPENAI_BLOCK.TEXT) toolText(ctx, part.output, "value", "commandcode-tool-result", call);
      else if (typeof part.output === "string") toolText(ctx, part, "output", "commandcode-tool-result", call);
    } else if (!ctx.toolsOnly && item.role !== ROLE.TOOL) {
      if (TEXT_PARTS.has(part.type)) messageText(ctx, part, "text", item.role, item.name);
      else if (typeof part === "string") messageText(ctx, parts, i, item.role, item.name);
    }
  }
}

// Both compressors operate on attempt-owned native leaves, never on rebuilt
// provider history. RTK visits tools only and does not allocate a chat projection.
export function visitProviderText(body, format, visit, toolsOnly = false) {
  const ctx = { visit, toolsOnly, owner: null, calls: null };
  if (format === FORMATS.KIRO || (!format && body.conversationState)) {
    if (body.conversationState) visitKiro(ctx, body.conversationState);
    return "Kiro";
  }
  if (isGoogleFormat(format) || (!format && (Array.isArray(body.request?.contents) || Array.isArray(body.contents)))) {
    visitGemini(ctx, body.request?.contents ?? body.contents);
    return "Gemini";
  }
  const commandCode = format === FORMATS.COMMANDCODE || (!format && Array.isArray(body.params?.messages));
  const source = commandCode ? body.params : body;
  const responses = RESPONSE_FORMATS.has(format) || (!Array.isArray(source?.messages) && source?.input != null);
  const items = responses ? source.input : source?.messages;
  if (responses && typeof items === "string") {
    messageText(ctx, source, "input", ROLE.USER);
    return "Responses";
  }
  if (!Array.isArray(items)) return null;
  for (const item of items) visitMessage(ctx, item, commandCode);
  return commandCode ? "CommandCode" : responses ? "Responses" : format === FORMATS.CLAUDE ? "Claude" : "OpenAI";
}

// Check all destinations before the first write, including read-only leaves
// and changes made by the owner while an asynchronous compressor was running.
export function commitTextChanges(changes, signal) {
  for (const { object, key, before } of changes) {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (!descriptor?.writable || descriptor.value !== before) return false;
  }
  let applied = 0;
  try {
    signal?.throwIfAborted();
    for (const { object, key, before, after } of changes) {
      // A shared target with conflicting proposed edits is not two independent leaves.
      if (object[key] !== before && object[key] !== after) throw new Error("Conflicting text targets");
      object[key] = after;
      applied++;
    }
    signal?.throwIfAborted();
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
