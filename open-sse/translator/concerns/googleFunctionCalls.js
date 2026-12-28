import { SSE_LIMITS } from "../../utils/sse.js";
import { FORMATS } from "../formats.js";
import { OPENAI_FINISH } from "../schema/index.js";
import { geminiFinishReason, malformedFunctionCallFailure, toOpenAIFinish } from "./finishReason.js";

const MAX_PATH_DEPTH = 64;
const selector = /\.([\p{L}_$][\p{L}\p{N}_$-]*)|\[(?:(0|[1-9]\d*)|("(?:[^"\\]|\\.)*")|('(?:[^'\\]|\\.)*'))\]/uy;
const object = value => value && typeof value === "object" && !Array.isArray(value);

export function malformedGeminiCall() {
  const { error } = malformedFunctionCallFailure();
  return Object.assign(new Error(error.message), { code: error.code });
}

// Only concrete argument paths are meaningful here; no evaluation, wildcards,
// sparse array allocation or inherited keys (including __proto__ and constructor).
function argumentPath(path) {
  if (typeof path !== "string" || !path.startsWith("$")) throw malformedGeminiCall();
  const keys = [];
  for (let offset = 1; offset < path.length;) {
    selector.lastIndex = offset;
    const token = selector.exec(path);
    if (!token || keys.length >= MAX_PATH_DEPTH) throw malformedGeminiCall();
    offset = selector.lastIndex;
    if (token[3] || token[4]) {
      const quoted = token[3] || `"${token[4].slice(1, -1).replace(/\\.|"/g, escape =>
        escape === "\\'" ? "'" : escape === '"' ? '\\"' : escape)}"`;
      try { keys.push(JSON.parse(quoted)); } catch { throw malformedGeminiCall(); }
    } else keys.push(token[1] ?? Number(token[2]));
  }
  if (!keys.length || typeof keys[0] !== "string") throw malformedGeminiCall();
  return keys;
}

// Each container has one forward-only cursor. A later sibling cannot close an
// open string or object: its own fragments wait behind that unfinished value.
// No rescanning/serializing the accumulated arguments on every token.
function container(call, array = false) {
  const value = array ? [] : Object.create(null);
  const node = { value, keys: call.stack ? [] : null, pos: 0 };
  call.containers.set(value, node);
  return value;
}

function insert(call, parent, key, value) {
  const node = call.containers.get(parent);
  if (!node || node.closed || Object.hasOwn(parent, key) || ++call.budget.members > SSE_LIMITS.outputItems) {
    throw malformedGeminiCall();
  }
  parent[key] = value;
  node.keys?.push(key);
}

class StringPieces {
  constructor(value) {
    this.parts = value ? [value] : [];
    this.done = false;
  }
}

function argumentDelta(call, final) {
  const out = [];
  if (!call.stack.length) {
    out.push("{");
    call.stack.push(call.containers.get(call.args));
  }
  while (call.stack.length) {
    const node = call.stack.at(-1);
    const key = node.keys[node.pos];
    const array = Array.isArray(node.value);
    if (key === undefined) {
      if (!final && !node.closed) break;
      out.push(array ? "]" : "}");
      call.stack.pop();
      continue;
    }
    const value = node.value[key];
    if (!node.inString) {
      if (node.pos) out.push(",");
      if (!array) out.push(JSON.stringify(key), ":");
      if (!(value instanceof StringPieces)) {
        node.pos++;
        const child = call.containers.get(value);
        if (child) {
          out.push(Array.isArray(value) ? "[" : "{");
          call.stack.push(child);
        } else out.push(JSON.stringify(value));
        continue;
      }
      out.push('"');
      node.inString = true;
    }
    for (const piece of value.parts) out.push(JSON.stringify(piece).slice(1, -1));
    value.parts.length = 0;
    if (!value.done) break;
    out.push('"');
    node.inString = false;
    node.pos++;
  }
  return out.join("");
}

function addArgument(call, fragment, budget) {
  const path = fragment?.jsonPath ?? fragment?.json_path;
  if (typeof path !== "string" || ++budget.fragments > SSE_LIMITS.outputItems) throw malformedGeminiCall();
  const string = fragment.stringValue ?? fragment.string_value;
  const number = fragment.numberValue ?? fragment.number_value;
  const bool = fragment.boolValue ?? fragment.bool_value;
  const nil = fragment.nullValue !== undefined || fragment.null_value !== undefined;
  const more = fragment.willContinue ?? fragment.will_continue;
  const count = Number(string != null) + Number(number != null) + Number(bool != null) + Number(nil);
  if (count > 1 || (string != null && typeof string !== "string") || (number != null && !Number.isFinite(number)) ||
      (bool != null && typeof bool !== "boolean") || (more != null && typeof more !== "boolean")) throw malformedGeminiCall();
  budget.chars += path.length + (string?.length || 0);
  if (budget.chars > SSE_LIMITS.eventChars) throw malformedGeminiCall();
  const open = call.strings.get(path);
  if (open) {
    if (number != null || bool != null || nil) throw malformedGeminiCall();
    if (string) open.parts.push(string);
    if (!more) {
      if (call.stack) open.done = true;
      else open.parent[open.key] = open.parts.join("");
      call.strings.delete(path);
    }
    return;
  }
  // Vertex denotes the end of a streamed array with a valueless $.name[].
  const arrayEnd = !count && !more && path.endsWith("[]");
  const keys = argumentPath(arrayEnd ? path.slice(0, -2) : path);
  let parent = call.args;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (Array.isArray(parent) !== (typeof key === "number") || (Array.isArray(parent) && key > parent.length)) throw malformedGeminiCall();
    const exists = Object.hasOwn(parent, key);
    if (i + 1 < keys.length) {
      const array = typeof keys[i + 1] === "number";
      if (!exists) insert(call, parent, key, container(call, array));
      parent = parent[key];
      const node = call.containers.get(parent);
      if (!node || node.closed || Array.isArray(parent) !== array) throw malformedGeminiCall();
    } else if (arrayEnd) {
      if (!exists) insert(call, parent, key, container(call, true));
      const node = call.containers.get(parent[key]);
      if (!node || !Array.isArray(parent[key]) || node.closed) throw malformedGeminiCall();
      node.closed = true;
    } else if (number != null || bool != null || nil) insert(call, parent, key, number ?? bool ?? null);
    else if (more) {
      const pieces = new StringPieces(string);
      insert(call, parent, key, pieces);
      if (!call.stack) { pieces.parent = parent; pieces.key = key; }
      call.strings.set(path, pieces);
    } else if (string != null) insert(call, parent, key, string);
    else throw malformedGeminiCall();
  }
}

function checkCall(fc) {
  if (!object(fc) || (fc.id != null && typeof fc.id !== "string") || (fc.name != null && typeof fc.name !== "string") ||
      (fc.args != null && !object(fc.args)) || (fc.partialArgs != null && !Array.isArray(fc.partialArgs)) ||
      (fc.willContinue != null && typeof fc.willContinue !== "boolean")) throw malformedGeminiCall();
}

function extendCall(call, part) {
  const { budget } = call;
  const fc = part.functionCall;
  budget.chars += (fc.id?.length || 0) + (fc.name?.length || 0) + (part.thoughtSignature?.length || 0);
  if (++budget.fragments > SSE_LIMITS.outputItems || budget.chars > SSE_LIMITS.eventChars ||
      (fc.name?.trim() && fc.name !== call.part.functionCall.name)) throw malformedGeminiCall();
  if (part.thoughtSignature && part.thoughtSignature !== call.part.thoughtSignature) {
    // Published Chat IDs are immutable, including their signature suffix.
    if (call.part.thoughtSignature || call.index != null) throw malformedGeminiCall();
    call.part = { ...call.part, thoughtSignature: part.thoughtSignature };
  }
  for (const fragment of fc.partialArgs || []) addArgument(call, fragment, budget);
  // A final Struct can supply additional keys after a partialArgs stream.
  // Never paste whole JSON objects together or overwrite an earlier value.
  if (fc.args) {
    budget.chars += JSON.stringify(fc.args).length;
    if (budget.chars > SSE_LIMITS.eventChars) throw malformedGeminiCall();
    for (const key of Object.keys(fc.args)) insert(call, call.args, key, fc.args[key]);
  }
}

function openCall(state, part, streaming) {
  const budget = state.geminiArgBudget ??= { fragments: 0, members: 0, chars: 0 };
  const call = { part, budget, strings: new Map(), containers: new Map(), stack: streaming ? [] : null };
  call.args = container(call);
  return call;
}

function completedPart(call) {
  const { partialArgs, willContinue, ...fields } = call.part.functionCall;
  return { ...call.part, functionCall: { ...fields, args: call.args } };
}

// A plain Struct has no continuation bit on some Cloud Code transports.
// Hold only the adjacent call until its boundary, not the entire response.
// Unnamed continuations may extend it, never a new named parallel call.
function adjacentCall(held, part) {
  const fc = part.functionCall;
  return fc && !fc.name?.trim() && !fc.partialArgs?.length && !fc.willContinue &&
    (!fc.id || fc.id === held.functionCall.id);
}

// Buffered clients reserve the opener's original part position; live clients
// receive only irrevocable JSON prefixes on the same indexed Chat call.
export function assembleGeminiCalls(candidate, state, emit = null) {
  const parts = candidate.content?.parts || [];
  const finish = geminiFinishReason(candidate);
  let assembled, count = 0;
  const publish = part => {
    if (emit) return emit(part);
    if (!assembled && part !== parts[count]) assembled = parts.slice(0, count);
    if (assembled) assembled.push(part);
    count++;
  };
  const deliver = part => {
    if (!state.deferredParts) return publish(part);
    const budget = state.geminiArgBudget;
    budget.chars += (part.thoughtSignature?.length || 0) + (part.text?.length || part.inlineData?.data?.length || 0);
    if (state.deferredParts.length >= SSE_LIMITS.outputItems || budget.chars > SSE_LIMITS.eventChars) throw malformedGeminiCall();
    state.deferredParts.push({ part });
  };
  const flushHeld = () => {
    const held = state.heldCall;
    if (!held) return;
    state.heldCall = null;
    deliver(held.call ? completedPart(held.call) : held.part);
  };
  for (const [position, part] of parts.entries()) {
    const fc = part.functionCall;
    if (fc != null) checkCall(fc);
    if (state.heldCall) {
      const held = state.heldCall;
      if (adjacentCall(held.part, part)) {
        if (!held.call) {
          held.call = openCall(state, held.part, false);
          extendCall(held.call, held.part);
        }
        extendCall(held.call, part);
        if (fc.willContinue === false) flushHeld();
        continue;
      }
      flushHeld();
    }
    if (fc == null) {
      deliver(part);
      continue;
    }
    const named = !!fc.name?.trim();
    const pending = state.pendingGeminiCalls;
    let call = fc.id ? pending?.get(fc.id) : !named ? pending?.values().next().value : undefined;
    // Some providers repeat the name instead of the ID on a structured
    // continuation. Only the single unambiguous open call can own it.
    if (!call && !fc.id && named && (fc.partialArgs?.length || fc.willContinue === false) && pending?.size === 1) {
      const only = pending.values().next().value;
      if (only.part.functionCall.name === fc.name) call = only;
    }
    if (!call && named && !fc.willContinue && !fc.partialArgs?.length) {
      const next = parts[position + 1];
      if (!pending?.size && fc.willContinue == null &&
          (next ? next.functionCall && !next.functionCall.name : state.deferWholeCalls && !finish)) {
        state.heldCall = { part };
      } else deliver(part);
      continue;
    }
    if (!call) {
      if (!named) throw malformedGeminiCall();
      call = openCall(state, part, !!emit);
      call.key = fc.id || Symbol();
      (state.pendingGeminiCalls ??= new Map()).set(call.key, call);
      if (!emit) {
        if (state.deferredParts?.length >= SSE_LIMITS.outputItems) throw malformedGeminiCall();
        (state.deferredParts ??= []).push(call);
      }
    }
    extendCall(call, part);
    const done = !fc.willContinue;
    if (done && call.strings.size) throw malformedGeminiCall();
    if (emit) {
      const delta = argumentDelta(call, done);
      if (delta) emit(call.part, call, delta);
    }
    if (!done) continue;
    state.pendingGeminiCalls.delete(call.key);
    if (!emit) {
      call.part = completedPart(call);
      call.complete = true;
    }
  }
  if (finish) flushHeld();
  if (state.pendingGeminiCalls?.size && finish) {
    if (toOpenAIFinish(finish, FORMATS.GEMINI) === OPENAI_FINISH.STOP) throw malformedGeminiCall();
    state.pendingGeminiCalls.clear();
  }
  if (state.deferredParts && !state.pendingGeminiCalls.size) {
    for (const entry of state.deferredParts) if (!entry.key || entry.complete) publish(entry.part);
    state.deferredParts = null;
  }
  if (emit || (!assembled && count === parts.length)) return candidate;
  return { ...candidate, content: { ...candidate.content, parts: assembled || parts.slice(0, count) } };
}
