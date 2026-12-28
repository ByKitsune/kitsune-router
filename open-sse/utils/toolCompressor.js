import crypto from "node:crypto";
import { FORMATS } from "../translator/formats.js";
import { CLAUDE_BLOCK, CLAUDE_TOOL_DEFINITION, OPENAI_BLOCK, RESPONSES_ITEM, RESPONSES_TOOL, ROLE } from "../translator/schema/index.js";
import { getClaudeToolReferenceNames, renameClaudeToolReferences } from "./claudeToolReferences.js";
import { SSE_LIMITS } from "./sse.js";

/**
 * Maximum function/tool name length supported across providers (Gemini, Vertex, OpenAI).
 * Names longer than 64 characters are rejected with INVALID_ARGUMENT (#3622).
 */
export const MAX_TOOL_NAME_LENGTH = 64;

const RESPONSE_NAMED_ITEMS = new Set([
  RESPONSES_ITEM.FUNCTION_CALL, RESPONSES_ITEM.CUSTOM_TOOL_CALL,
  RESPONSES_ITEM.FUNCTION_CALL_OUTPUT, RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT,
]);
const RESPONSE_CALL_ITEMS = new Set([RESPONSES_ITEM.FUNCTION_CALL, RESPONSES_ITEM.CUSTOM_TOOL_CALL]);
const RESPONSE_OUTPUT_ITEMS = new Set([RESPONSES_ITEM.FUNCTION_CALL_OUTPUT, RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT]);

const chatToolKind = tool => tool?.custom && !tool.function ? RESPONSES_TOOL.CUSTOM : OPENAI_BLOCK.FUNCTION;

function namespacedCallIds(items) {
  const ids = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    if (RESPONSE_CALL_ITEMS.has(item?.type) && item.namespace != null && typeof item.call_id === "string" && item.call_id) ids.add(item.call_id);
  }
  return ids;
}

function belongsToNamespace(item, callIds) {
  return item?.namespace != null || (RESPONSE_OUTPUT_ITEMS.has(item?.type) && callIds.has(item.call_id));
}

/**
 * Compress tool name to <= 64 characters using first 55 characters + "_" + 8-char MD5 hash.
 * Deterministic candidate; request-level allocation avoids existing wire names.
 */
export function compressSingleToolName(name) {
  if (!name || typeof name !== "string" || name.length <= MAX_TOOL_NAME_LENGTH) {
    return name;
  }
  const hash = crypto.createHash("md5").update(name).digest("hex").slice(0, 8);
  return `${name.slice(0, 55).replace(/[^A-Za-z0-9_-]/g, "_")}_${hash}`;
}

function mapChanged(items, rename) {
  let copy;
  for (let i = 0; i < items.length; i++) {
    const next = rename(items[i]);
    if (next === items[i]) continue;
    copy ??= items.slice();
    copy[i] = next;
  }
  return copy ?? items;
}

function toolChange(block) {
  return block?.type === CLAUDE_BLOCK.TOOL_ADDITION || block?.type === CLAUDE_BLOCK.TOOL_REMOVAL;
}

// Only a declaration can introduce an alias. Reserve historical spellings and
// selectors first, including those not present in the current declaration set.
export function compressToolNames(sourceFormat, body, targetFormat = sourceFormat) {
  if (!body || typeof body !== "object") return { body, toolNameMap: null };
  const isClaude = sourceFormat === FORMATS.CLAUDE;
  const isResponses = sourceFormat === FORMATS.OPENAI_RESPONSES || sourceFormat === FORMATS.CODEX
    || (sourceFormat === FORMATS.OPENAI && Object.hasOwn(body, "input"));
  const portable = targetFormat === FORMATS.OPENAI || targetFormat === FORMATS.CLAUDE ||
    targetFormat === FORMATS.OPENAI_RESPONSES || targetFormat === FORMATS.CODEX;
  const legacy = sourceFormat === FORMATS.OPENAI && targetFormat === FORMATS.CLAUDE && Array.isArray(body.functions);
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const input = isResponses && Array.isArray(body.input) ? body.input : [];
  const messages = Array.isArray(body.messages) ? body.messages : [];
  let declarations = tools;
  const declare = tool => {
    if (declarations === tools) declarations = tools.slice();
    declarations.push(tool);
  };
  if (legacy) for (const fn of body.functions) declare(fn);
  if (isClaude) for (const message of messages) {
    if (message?.role !== ROLE.SYSTEM || !message.content || typeof message.content !== "object") continue;
    for (const block of Array.isArray(message.content) ? message.content : [message.content]) {
      if (block?.type === CLAUDE_BLOCK.TOOL_ADDITION && block.tool?.type === CLAUDE_TOOL_DEFINITION) {
        declare(block.tool.definition);
      }
    }
  }
  const chatGroups = sourceFormat === FORMATS.OPENAI && targetFormat === FORMATS.OPENAI && !isResponses;
  if (chatGroups) for (const group of tools) {
    if (Array.isArray(group?.functionDeclarations)) for (const fn of group.functionDeclarations) declare(fn);
  }
  for (const item of input) {
    if (item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS && Array.isArray(item.tools)) {
      for (const tool of item.tools) declare(tool);
    }
  }

  const getToolName = tool => {
    if (!tool || tool.namespace != null || (tool.function != null && tool.custom != null)) return;
    if (tool.type !== RESPONSES_TOOL.FUNCTION && tool.type !== RESPONSES_TOOL.CUSTOM &&
        (isResponses || tool.type != null)) return;
    const descriptor = tool[chatToolKind(tool)] ?? tool;
    const name = descriptor.name;
    if (descriptor.namespace != null || (tool.name != null && tool.name !== name) || typeof name !== "string") return;
    return name;
  };
  const needsAlias = name => name && (name.length > MAX_TOOL_NAME_LENGTH ||
    (portable && /[^A-Za-z0-9_-]/.test(name))) && name.trim();
  if (!declarations.some(tool => needsAlias(getToolName(tool)))) return { body, toolNameMap: null };

  const usedNames = new Set();
  const reserve = tool => {
    if (typeof tool?.name === "string") usedNames.add(tool.name);
    if (typeof tool?.function?.name === "string") usedNames.add(tool.function.name);
    if (typeof tool?.custom?.name === "string") usedNames.add(tool.custom.name);
  };
  // A namespace or hosted selector may share a spelling, not an identity.
  // Also reserve both sides of a conflicting wrapper so it stays invalid.
  const nested = [];
  const reserveDeclaration = tool => {
    reserve(tool);
    if (tool?.type === RESPONSES_TOOL.NAMESPACE && Array.isArray(tool.tools)) nested.push(tool.tools);
  };
  for (const tool of declarations) reserveDeclaration(tool);
  for (const item of input) {
    if (item?.type === RESPONSES_ITEM.TOOL_SEARCH_OUTPUT && Array.isArray(item.tools)) {
      for (const tool of item.tools) reserveDeclaration(tool);
    } else if (RESPONSE_NAMED_ITEMS.has(item?.type)) usedNames.add(item.name);
  }
  while (nested.length) for (const tool of nested.pop()) reserveDeclaration(tool);

  for (const message of messages) {
    if (message?.role === ROLE.TOOL) {
      usedNames.add(message.name);
      usedNames.add(message.tool_name);
      continue;
    }
    if (message?.role === ROLE.ASSISTANT && Array.isArray(message.tool_calls)) {
      for (const call of message.tool_calls) reserve(call);
    }
    if (!message?.content || typeof message.content !== "object") continue;
    for (const block of Array.isArray(message.content) ? message.content : [message.content]) {
      if (block?.type === CLAUDE_BLOCK.TOOL_USE || block?.type === CLAUDE_BLOCK.SERVER_TOOL_USE) usedNames.add(block.name);
      if (message.role === ROLE.SYSTEM && toolChange(block)) reserve(block.tool);
      for (const name of getClaudeToolReferenceNames(block)) usedNames.add(name);
    }
  }
  const allowed = body.tool_choice?.type === RESPONSES_TOOL.ALLOWED_TOOLS
    ? body.tool_choice.allowed_tools ?? body.tool_choice : null;
  reserve(body.tool_choice);
  reserve(body.function_call);
  if (Array.isArray(allowed?.tools)) for (const choice of allowed.tools) reserve(choice);

  const shortToOriginal = new Map();
  const originalToShort = new Map();
  const nextSuffix = new Map();
  for (const tool of declarations) {
    const original = getToolName(tool);
    if (!needsAlias(original) || originalToShort.has(original)) continue;
    let wire = original.length > MAX_TOOL_NAME_LENGTH
      ? compressSingleToolName(original) : original.replace(/[^A-Za-z0-9_-]/g, "_");
    if (usedNames.has(wire)) {
      // Keep enough space for a counter even when the candidate is already
      // exactly 64 bytes. Many punctuation variants can share the same base.
      const base = wire.slice(0, MAX_TOOL_NAME_LENGTH - 11);
      let suffix = nextSuffix.get(base) ?? 2;
      do { wire = `${base}_${suffix++}`; } while (usedNames.has(wire));
      nextSuffix.set(base, suffix);
    }
    usedNames.add(wire);
    shortToOriginal.set(wire, original);
    originalToShort.set(original, wire);
  }

  const renameTool = tool => {
    const name = originalToShort.get(getToolName(tool));
    if (!name) return tool;
    const kind = chatToolKind(tool);
    if (!tool[kind]) return { ...tool, name };
    return { ...tool, ...(tool.name != null && { name }), [kind]: { ...tool[kind], name } };
  };
  const renameSelector = choice => {
    if (!choice || choice.namespace != null) return choice;
    if (!isResponses && choice.type === ROLE.TOOL && choice.function == null) {
      const name = originalToShort.get(choice.name);
      return name ? { ...choice, name } : choice;
    }
    if (choice.type === RESPONSES_TOOL.FUNCTION || choice.type === RESPONSES_TOOL.CUSTOM ||
        (!isResponses && choice.type == null && choice.function != null)) return renameTool(choice);
    return choice;
  };
  const renameBlock = (block, role) => {
    if (role === ROLE.ASSISTANT && block?.type === CLAUDE_BLOCK.TOOL_USE && originalToShort.has(block.name)) {
      return { ...block, name: originalToShort.get(block.name) };
    }
    if (role === ROLE.SYSTEM && toolChange(block)) {
      const tool = block.tool;
      if (tool?.type === CLAUDE_BLOCK.TOOL_REFERENCE && originalToShort.has(tool.name)) {
        return { ...block, tool: { ...tool, name: originalToShort.get(tool.name) } };
      }
      if (block.type === CLAUDE_BLOCK.TOOL_ADDITION && tool?.type === CLAUDE_TOOL_DEFINITION) {
        const definition = renameTool(tool.definition);
        if (definition !== tool.definition) return { ...block, tool: { ...tool, definition } };
      }
    }
    return renameClaudeToolReferences(block, originalToShort);
  };

  const result = { ...body };
  if (tools.length) result.tools = mapChanged(tools, tool => {
    if (!chatGroups || !Array.isArray(tool?.functionDeclarations)) return renameTool(tool);
    const group = mapChanged(tool.functionDeclarations, renameTool);
    return group === tool.functionDeclarations ? tool : { ...tool, functionDeclarations: group };
  });
  if (legacy) {
    result.functions = mapChanged(body.functions, renameTool);
    if (originalToShort.has(body.function_call?.name)) {
      result.function_call = { ...body.function_call, name: originalToShort.get(body.function_call.name) };
    }
  }
  if (messages.length) result.messages = mapChanged(messages, message => {
    if (message?.role === ROLE.TOOL) {
      const name = originalToShort.get(message.name);
      const tool_name = originalToShort.get(message.tool_name);
      return name || tool_name ? { ...message, ...(name && { name }), ...(tool_name && { tool_name }) } : message;
    }
    if (!message) return message;
    let updated = message;
    if (message.content && typeof message.content === "object") {
      const content = Array.isArray(message.content)
        ? mapChanged(message.content, part => renameBlock(part, message.role)) : renameBlock(message.content, message.role);
      if (content !== message.content) updated = { ...updated, content };
    }
    if (message.role === ROLE.ASSISTANT && Array.isArray(message.tool_calls)) {
      const calls = mapChanged(message.tool_calls, renameTool);
      if (calls !== message.tool_calls) updated = { ...updated, tool_calls: calls };
    }
    return updated;
  });
  if (input.length) {
    // A later global call may reuse an earlier namespace's ID. An output
    // inherits scope only from its own preceding opener, not a future call.
    const scopedCalls = new Set();
    result.input = mapChanged(input, item => {
      if (RESPONSE_CALL_ITEMS.has(item?.type) && typeof item.call_id === "string" && item.call_id) {
        if (item.namespace != null) scopedCalls.add(item.call_id);
        else scopedCalls.delete(item.call_id);
      }
      if ((item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS || item?.type === RESPONSES_ITEM.TOOL_SEARCH_OUTPUT)
          && Array.isArray(item.tools)) {
        const renamed = mapChanged(item.tools, renameTool);
        return renamed !== item.tools ? { ...item, tools: renamed } : item;
      }
      if (RESPONSE_NAMED_ITEMS.has(item?.type) && !belongsToNamespace(item, scopedCalls) && originalToShort.has(item.name)) {
        return { ...item, name: originalToShort.get(item.name) };
      }
      return item;
    });
  }
  if (Array.isArray(allowed?.tools)) {
    const renamed = mapChanged(allowed.tools, renameSelector);
    if (renamed !== allowed.tools) {
      const group = { ...allowed, tools: renamed };
      result.tool_choice = allowed === body.tool_choice ? group : { ...body.tool_choice, allowed_tools: group };
    }
  } else if (body.tool_choice != null) result.tool_choice = renameSelector(body.tool_choice);

  return { body: result, toolNameMap: shortToOriginal };
}

// Chat choices and native Ollama messages share this tool-call envelope.
// Copy only changed records and leave any argument payload untouched.
function restoreMessageTools(message, names) {
  if (!Array.isArray(message?.tool_calls)) return message;
  let calls;
  for (const [index, call] of message.tool_calls.entries()) {
    const kind = chatToolKind(call);
    const fn = call?.[kind];
    if (!fn?.name || !names.has(fn.name)) continue;
    const name = names.get(fn.name);
    if (name === fn.name) continue;
    calls ??= message.tool_calls.slice();
    calls[index] = { ...call, [kind]: { ...fn, name } };
  }
  return calls ? { ...message, tool_calls: calls } : message;
}

// Native Responses has a separate namespace field. Keep it out of ordinary
// string aliases: only a function call from this dispatch can use the map.
const nativeFunctionNamespaces = Symbol("nativeFunctionNamespaces");
export function withNativeFunctionNamespaces(toolNameMap, identities) {
  const names = toolNameMap instanceof Map ? toolNameMap : new Map();
  names[nativeFunctionNamespaces] = identities;
  return names;
}

/**
 * Decloak / restore compressed tool names on an OpenAI SSE chunk or JSON response.
 */
export function decloakOpenAIChunk(chunk, toolNameMap) {
  const identities = toolNameMap?.[nativeFunctionNamespaces];
  if ((!toolNameMap?.size && !identities) || !chunk || typeof chunk !== "object") {
    return chunk;
  }

  if (!Array.isArray(chunk.choices)) {
    if (chunk.data && chunk.event) {
      const data = decloakOpenAIChunk(chunk.data, toolNameMap);
      return data === chunk.data ? chunk : { ...chunk, data };
    }
    const scopedCalls = namespacedCallIds(chunk.output);
    const restoreItem = (item) => {
      if (!RESPONSE_NAMED_ITEMS.has(item?.type) || belongsToNamespace(item, scopedCalls)) return item;
      const identity = item.type === RESPONSES_ITEM.FUNCTION_CALL && identities?.get(item.name);
      if (identity) return { ...item, ...identity };
      return toolNameMap.has(item.name) ? { ...item, name: toolNameMap.get(item.name) } : item;
    };
    const message = restoreMessageTools(chunk.message, toolNameMap);
    let result = message === chunk.message ? chunk : { ...chunk, message };
    if (chunk.type === "response.function_call_arguments.done" && chunk.namespace == null && identities?.has(chunk.name)) {
      result = { ...result, ...identities.get(chunk.name) };
    }
    if (chunk.item) {
      const item = restoreItem(chunk.item);
      if (item !== chunk.item) result = { ...result, item };
    }
    if (Array.isArray(chunk.output)) {
      const output = chunk.output.map(restoreItem);
      if (output.some((item, index) => item !== chunk.output[index])) result = { ...result, output };
    }
    if (Array.isArray(chunk.candidates)) {
      const candidates = chunk.candidates.map((candidate) => {
        if (!Array.isArray(candidate.content?.parts)) return candidate;
        let changed = false;
        const parts = candidate.content.parts.map((part) => {
          const call = part.functionCall;
          if (!call || !toolNameMap.has(call.name)) return part;
          changed = true;
          return { ...part, functionCall: { ...call, name: toolNameMap.get(call.name) } };
        });
        return changed ? { ...candidate, content: { ...candidate.content, parts } } : candidate;
      });
      if (candidates.some((candidate, index) => candidate !== chunk.candidates[index])) result = { ...result, candidates };
    }
    if (chunk.response) {
      const response = decloakOpenAIChunk(chunk.response, toolNameMap);
      if (response !== chunk.response) result = { ...result, response };
    }
    return result;
  }

  let changed = false;
  const newChoices = chunk.choices.map((choice) => {
    if (!choice || typeof choice !== "object") return choice;

    const delta = restoreMessageTools(choice.delta, toolNameMap);
    const message = restoreMessageTools(choice.message, toolNameMap);
    if (delta !== choice.delta || message !== choice.message) {
      changed = true;
      return { ...choice, ...(delta !== choice.delta && { delta }), ...(message !== choice.message && { message }) };
    }
    return choice;
  });

  if (!changed) return chunk;
  return { ...chunk, choices: newChoices };
}

// The first key strictly after a fragment is the only one we need to check.
// Index immutable declarations once per stream, not once per call or delta.
function hasLongerToolName(state, name, ...collections) {
  if (!state.sortedToolNames) {
    const names = [];
    for (const collection of collections) {
      if (collection) for (const key of collection.keys()) if (typeof key === "string") names.push(key);
    }
    state.sortedToolNames = names.sort();
  }
  const names = state.sortedToolNames;
  let low = 0;
  let high = names.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (names[mid] <= name) low = mid + 1;
    else high = mid;
  }
  return low < names.length && names[low].startsWith(name);
}

export function isCompleteToolName(state, name, hasArguments) {
  if (!name) return false;
  if (state.targetFormat && state.targetFormat !== FORMATS.OPENAI) return true;
  const { customToolNames, declaredToolNames, toolNameMap } = state;
  if (!hasArguments && !customToolNames?.has(name) && !declaredToolNames?.has(name) && !toolNameMap?.has(name)) return false;
  return !hasLongerToolName(state, name, customToolNames, declaredToolNames, toolNameMap);
}

// Copy a changed choice and its call list only once, even if many aliases
// share an opener. Arguments and opaque provider fields are never rewritten.
function restoreToolNameFrame(frame) {
  let choices = frame.chunk.choices;
  for (const { choiceIndex, callIndex, entry, opener, fragment } of frame.calls) {
    const choice = choices[choiceIndex];
    const call = choice.delta.tool_calls[callIndex];
    const { kind, name } = entry;
    if (opener ? !name || call[kind]?.name === name : !fragment) continue;
    if (choices === frame.chunk.choices) choices = choices.slice();
    if (choice === frame.chunk.choices[choiceIndex]) {
      choices[choiceIndex] = { ...choice, delta: { ...choice.delta, tool_calls: choice.delta.tool_calls.slice() } };
    }
    const fn = { ...call[kind] };
    if (opener) fn.name = name;
    else delete fn.name;
    choices[choiceIndex].delta.tool_calls[callIndex] = { ...call, [kind]: fn };
  }
  return choices === frame.chunk.choices ? frame.chunk : { ...frame.chunk, choices };
}

function waitForFrame(frame, previous) {
  (previous.next ??= []).push(frame);
  frame.waiting++;
}

// Each tool owns a chain of its pending frames. A multi-call frame waits
// for every owner; unrelated text and other choices can pass immediately.
function queueToolNameFrame(state, frame) {
  for (const entry of frame.owners) {
    if (entry.last === frame) continue;
    if (entry.last) {
      waitForFrame(frame, entry.last);
    } else if (!entry.resolved) {
      entry.first = frame;
      frame.waiting++;
    }
    entry.last = frame;
  }
  if (!frame.waiting) {
    state.frames.push(frame);
    return;
  }
  frame.chars = JSON.stringify(frame.chunk).length;
  state.bufferedChars = (state.bufferedChars || 0) + frame.chars;
  state.bufferedFrames = (state.bufferedFrames || 0) + 1;
  if (state.bufferedChars > SSE_LIMITS.eventChars || state.bufferedFrames > SSE_LIMITS.outputItems) {
    throw new RangeError("Pending upstream tool names exceed limit");
  }
}

function drainToolNameFrames(state) {
  const ready = state.frames;
  for (const frame of ready) {
    if (frame.chars) {
      state.bufferedChars -= frame.chars;
      state.bufferedFrames--;
    }
    for (const entry of frame.owners) if (entry.last === frame) entry.last = null;
    if (frame.openers) for (const group of frame.openers) if (group.lastOpener === frame) group.lastOpener = null;
    if (frame.next) for (const next of frame.next) if (--next.waiting === 0) ready.push(next);
  }
  if (ready.length > 1) ready.sort((a, b) => a.order - b.order);
  if (!ready.length) return [];
  state.frames = [];
  return ready.map(restoreToolNameFrame);
}

function resolveToolName(entry, toolNameMap, state) {
  entry.name = toolNameMap.get(entry.name) || entry.name;
  entry.resolved = true;
  if (entry.first && --entry.first.waiting === 0) state.frames.push(entry.first);
  entry.first = null;
}

// State belongs to one stream. An absent tool index never acquires ownership of
// another call; the malformed upstream frame remains the client's to reject.
// A null chunk finishes pending names at [DONE]/EOF, not on errors or cancellation.
export function restoreOpenAIToolNameDeltas(chunk, toolNameMap, state, wireToolNames) {
  if (!toolNameMap?.size) return chunk ? [decloakOpenAIChunk(chunk, toolNameMap)] : [];
  if (!chunk) {
    for (const group of state.names.values()) {
      for (const entry of group.tools.values()) if (!entry.resolved) resolveToolName(entry, toolNameMap, state);
    }
    return drainToolNameFrames(state);
  }
  if (!Array.isArray(chunk.choices)) return [decloakOpenAIChunk(chunk, toolNameMap)];

  const frame = { chunk, calls: [], owners: [], waiting: 0, order: state.order ?? 0 };
  state.order = frame.order + 1;
  for (let choiceIndex = 0; choiceIndex < chunk.choices.length; choiceIndex++) {
    const choice = chunk.choices[choiceIndex];
    if (!choice || typeof choice !== "object") continue;
    const choiceId = choice.index ?? 0;
    let group = state.names.get(choiceId);
    const calls = choice.delta?.tool_calls;
    if (Array.isArray(calls)) for (let callIndex = 0; callIndex < calls.length; callIndex++) {
      const call = calls[callIndex];
      if (!Number.isInteger(call?.index) || call.index < 0) continue;
      let entry = group?.tools.get(call.index);
      if (entry) frame.owners.push(entry);
      if (entry?.resolved) continue;
      const kind = chatToolKind(call);
      const fragment = call[kind]?.name;
      if (!entry) {
        if (typeof fragment !== "string" && !call.id) continue;
        state.toolCount = (state.toolCount || 0) + 1;
        if (state.toolCount > SSE_LIMITS.outputItems) throw new RangeError("Upstream tool name count exceeds limit");
        if (!group) state.names.set(choiceId, group = { tools: new Map() });
        if (group.lastOpener !== frame) {
          if (group.lastOpener) waitForFrame(frame, group.lastOpener);
          group.lastOpener = frame;
          (frame.openers ??= []).push(group);
        }
        entry = { kind, resolved: false, name: "" };
        group.tools.set(call.index, entry);
        frame.owners.push(entry);
        frame.calls.push({ choiceIndex, callIndex, entry, opener: true, fragment });
      } else if (fragment) {
        frame.calls.push({ choiceIndex, callIndex, entry, opener: false, fragment });
      }
      if (typeof fragment !== "string" || !fragment) continue;
      entry.kind = kind;
      entry.name += fragment;
      if (!hasLongerToolName(state, entry.name, wireToolNames || toolNameMap)) resolveToolName(entry, toolNameMap, state);
    }
    if (choice.finish_reason && group) {
      for (const entry of group.tools.values()) {
        frame.owners.push(entry);
        if (!entry.resolved) resolveToolName(entry, toolNameMap, state);
      }
    }
  }
  if (!frame.owners.length) return [chunk];
  queueToolNameFrame(state, frame);
  return drainToolNameFrames(state);
}
