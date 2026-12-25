import crypto from "node:crypto";
import { FORMATS } from "../translator/formats.js";
import { CLAUDE_BLOCK, OPENAI_BLOCK, RESPONSES_ITEM, RESPONSES_TOOL } from "../translator/schema/index.js";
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

/**
 * Compress tool names > 64 characters across tools, message history, and tool_choice.
 * Returns { body, toolNameMap } where toolNameMap maps shortName -> originalName.
 */
export function compressToolNames(sourceFormat, body) {
  if (!body || typeof body !== "object") return { body, toolNameMap: null };

  const isClaude = sourceFormat === FORMATS.CLAUDE;
  const isResponses = sourceFormat === FORMATS.OPENAI_RESPONSES || sourceFormat === FORMATS.CODEX
    || (sourceFormat === FORMATS.OPENAI && Object.hasOwn(body, "input"));
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const input = isResponses && Array.isArray(body.input) ? body.input : [];
  let declarations = tools;
  for (const item of input) {
    if (item?.type !== RESPONSES_ITEM.ADDITIONAL_TOOLS || !Array.isArray(item.tools)) continue;
    if (declarations === tools) declarations = tools.slice();
    for (const tool of item.tools) declarations.push(tool);
  }
  if (!declarations.length) return { body, toolNameMap: null };

  const shortToOriginal = new Map();
  const originalToShort = new Map();

  const getToolName = (t) => {
    if (!t || typeof t !== "object") return undefined;
    // Namespace wrappers and their local identities belong to a different
    // scope; a global alias must never capture or rename them.
    if (isResponses && (t.namespace != null || ![RESPONSES_TOOL.FUNCTION, RESPONSES_TOOL.CUSTOM].includes(t.type))) return undefined;
    return isClaude ? t.name : t[chatToolKind(t)]?.name || t.name;
  };
  const setToolName = (t, name) => {
    const kind = chatToolKind(t);
    if (isClaude || !t[kind]) return { ...t, name };
    return { ...t, [kind]: { ...t[kind], name } };
  };
  // The common case needs no history scan when every declaration already fits.
  if (!declarations.some(tool => {
    const name = getToolName(tool);
    return typeof name === "string" && name.length > MAX_TOOL_NAME_LENGTH;
  })) return { body, toolNameMap: null };

  // A generated short name must not capture a declared tool or an unchanged
  // historical identity, including references returned by deferred tool search.
  const usedNames = new Set(declarations.map(getToolName));
  // A namespace-local tool may legitimately have the same spelling as a global
  // tool. Reserve those names without flattening or rewriting their scope.
  const nested = declarations.filter(tool => tool?.type === RESPONSES_TOOL.NAMESPACE);
  // A historical search result can mention a declaration by its real name,
  // but cannot introduce a new alias or capture a generated one.
  for (const item of input) {
    if (item?.type !== RESPONSES_ITEM.TOOL_SEARCH_OUTPUT || !Array.isArray(item.tools)) continue;
    for (const tool of item.tools) {
      if (tool?.type === RESPONSES_TOOL.NAMESPACE) nested.push(tool);
      else usedNames.add(getToolName(tool));
    }
  }
  while (nested.length) {
    const namespace = nested.pop();
    for (const tool of Array.isArray(namespace.tools) ? namespace.tools : []) {
      if (typeof tool?.name === "string") usedNames.add(tool.name);
      if (tool?.type === RESPONSES_TOOL.NAMESPACE) nested.push(tool);
    }
  }
  for (const message of body.messages || []) {
    if (Array.isArray(message.content)) for (const block of message.content) {
      if (block?.type === CLAUDE_BLOCK.TOOL_USE) usedNames.add(block.name);
      for (const name of getClaudeToolReferenceNames(block)) usedNames.add(name);
    }
    if (Array.isArray(message.tool_calls)) for (const call of message.tool_calls) usedNames.add(call?.[chatToolKind(call)]?.name);
    if (message.role === "tool") usedNames.add(message.name);
  }

  for (const item of input) {
    if (RESPONSE_NAMED_ITEMS.has(item?.type)) usedNames.add(item.name);
  }
  // Responses uses a flat subset, Chat nests the same selectors one level
  // deeper. Reserve unmodified selector names before choosing any aliases.
  const allowed = body.tool_choice?.type === RESPONSES_TOOL.ALLOWED_TOOLS
    ? body.tool_choice.allowed_tools ?? body.tool_choice : null;
  const choices = Array.isArray(allowed?.tools) ? allowed.tools : [body.tool_choice];
  for (const choice of choices) {
    const forcedName = getToolName(choice);
    if (typeof forcedName === "string") usedNames.add(forcedName);
  }
  const scopedCalls = namespacedCallIds(input);

  // Allocate across both initial and incremental declarations before rewriting
  // any history, even when a declaration follows the call it describes.
  for (const tool of declarations) {
    const originalName = getToolName(tool);
    if (!originalName || typeof originalName !== "string" || originalName.length <= MAX_TOOL_NAME_LENGTH) {
      continue;
    }
    let shortName = originalToShort.get(originalName);
    if (!shortName) {
      let attempt = 0;
      do {
        shortName = compressSingleToolName(`${originalName}${attempt ? `_${attempt}` : ""}`);
        attempt++;
      } while (usedNames.has(shortName));
      usedNames.add(shortName);
    }
    shortToOriginal.set(shortName, originalName);
    originalToShort.set(originalName, shortName);
  }
  const renameTool = tool => {
    const alias = originalToShort.get(getToolName(tool));
    return alias ? setToolName(tool, alias) : tool;
  };
  const newTools = tools.map(renameTool);

  if (shortToOriginal.size === 0) {
    return { body, toolNameMap: null };
  }

  // Update historical turns in messages
  let newMessages = body.messages;
  if (Array.isArray(body.messages)) {
    newMessages = body.messages.map((msg) => {
      let updated = msg;
      // Claude content blocks
      if (Array.isArray(msg.content)) {
        let contentChanged = false;
        const newContent = msg.content.map((block) => {
          if (block && typeof block === "object") {
            // tool_use
            if (block.type === CLAUDE_BLOCK.TOOL_USE && originalToShort.has(block.name)) {
              contentChanged = true;
              return { ...block, name: originalToShort.get(block.name) };
            }
            const renamed = renameClaudeToolReferences(block, originalToShort);
            if (renamed !== block) { contentChanged = true; return renamed; }
          }
          return block;
        });
        if (contentChanged) updated = { ...updated, content: newContent };
      }

      // OpenAI tool_calls
      if (Array.isArray(msg.tool_calls)) {
        let callsChanged = false;
        const newCalls = msg.tool_calls.map((tc) => {
          const kind = chatToolKind(tc);
          const name = originalToShort.get(tc?.[kind]?.name);
          if (name) {
            callsChanged = true;
            return { ...tc, [kind]: { ...tc[kind], name } };
          }
          return tc;
        });
        if (callsChanged) updated = { ...updated, tool_calls: newCalls };
      }

      // OpenAI tool response message name
      if (msg.role === "tool" && msg.name && originalToShort.has(msg.name)) {
        updated = { ...updated, name: originalToShort.get(msg.name) };
      }

      return updated;
    });
  }

  let newInput = body.input;
  if (isResponses && Array.isArray(body.input)) {
    newInput = body.input.map(item => {
      if ((item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS || item?.type === RESPONSES_ITEM.TOOL_SEARCH_OUTPUT)
          && Array.isArray(item.tools)) {
        const renamed = item.tools.map(renameTool);
        return renamed.some((tool, index) => tool !== item.tools[index]) ? { ...item, tools: renamed } : item;
      }
      if (RESPONSE_NAMED_ITEMS.has(item?.type) && !belongsToNamespace(item, scopedCalls) && originalToShort.has(item.name)) {
        return { ...item, name: originalToShort.get(item.name) };
      }
      return item;
    });
  }

  // Update tool_choice
  let newToolChoice = body.tool_choice;
  if (body.tool_choice && typeof body.tool_choice === "object") {
    if (isClaude && body.tool_choice.type === "tool" && originalToShort.has(body.tool_choice.name)) {
      newToolChoice = { ...body.tool_choice, name: originalToShort.get(body.tool_choice.name) };
    } else if (Array.isArray(allowed?.tools)) {
      const renamed = allowed.tools.map(tool =>
        isResponses || (tool?.type === chatToolKind(tool) && tool.namespace == null) ? renameTool(tool) : tool);
      if (renamed.some((tool, index) => tool !== allowed.tools[index])) {
        const group = { ...allowed, tools: renamed };
        newToolChoice = allowed === body.tool_choice ? group : { ...body.tool_choice, allowed_tools: group };
      }
    } else if (isResponses && body.tool_choice.namespace == null
      && [RESPONSES_TOOL.FUNCTION, RESPONSES_TOOL.CUSTOM].includes(body.tool_choice.type)
      && originalToShort.has(body.tool_choice.name)) {
      newToolChoice = { ...body.tool_choice, name: originalToShort.get(body.tool_choice.name) };
    } else if (body.tool_choice.type === chatToolKind(body.tool_choice) && body.tool_choice.namespace == null) {
      newToolChoice = renameTool(body.tool_choice);
    }
  }

  const newBody = {
    ...body,
    ...(Array.isArray(body.tools) ? { tools: newTools } : {}),
    ...(newMessages ? { messages: newMessages } : {}),
    ...(isResponses && Array.isArray(body.input) ? { input: newInput } : {}),
    ...(newToolChoice ? { tool_choice: newToolChoice } : {}),
  };

  return { body: newBody, toolNameMap: shortToOriginal };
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

/**
 * Decloak / restore compressed tool names on an OpenAI SSE chunk or JSON response.
 */
export function decloakOpenAIChunk(chunk, toolNameMap) {
  if (!toolNameMap?.size || !chunk || typeof chunk !== "object") {
    return chunk;
  }

  if (!Array.isArray(chunk.choices)) {
    if (chunk.data && chunk.event) {
      const data = decloakOpenAIChunk(chunk.data, toolNameMap);
      return data === chunk.data ? chunk : { ...chunk, data };
    }
    const scopedCalls = namespacedCallIds(chunk.output);
    const restoreItem = (item) => {
      if (!RESPONSE_NAMED_ITEMS.has(item?.type) || belongsToNamespace(item, scopedCalls) || !toolNameMap.has(item.name)) return item;
      return { ...item, name: toolNameMap.get(item.name) };
    };
    const message = restoreMessageTools(chunk.message, toolNameMap);
    let result = message === chunk.message ? chunk : { ...chunk, message };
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
