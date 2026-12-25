import { SSE_LIMITS } from "../../utils/sse.js";
import { GEMINI_FINISH } from "../schema/index.js";
import { geminiFinishReason, malformedGeminiCallFailure } from "./finishReason.js";

const MAX_PATH_DEPTH = 64;
const selector = /\.([\p{L}_$][\p{L}\p{N}_$-]*)|\[(?:(0|[1-9]\d*)|("(?:[^"\\]|\\.)*"))\]/uy;
const object = value => value && typeof value === "object" && !Array.isArray(value);

export function malformedGeminiCall() {
  const { error } = malformedGeminiCallFailure();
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
    if (token[3]) {
      try { keys.push(JSON.parse(token[3])); } catch { throw malformedGeminiCall(); }
    } else keys.push(token[1] ?? Number(token[2]));
  }
  if (!keys.length || typeof keys[0] !== "string") throw malformedGeminiCall();
  return keys;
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
      open.parent[open.key] = open.parts.join("");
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
      if (!exists) parent[key] = array ? [] : Object.create(null);
      parent = parent[key];
      if (!(array ? Array.isArray(parent) : object(parent))) throw malformedGeminiCall();
    } else if (arrayEnd) {
      if (!exists) parent[key] = [];
      else if (!Array.isArray(parent[key])) throw malformedGeminiCall();
    } else if (exists) throw malformedGeminiCall();
    else if (number != null || bool != null || nil) parent[key] = number ?? bool ?? null;
    else if (more) {
      parent[key] = null;
      call.strings.set(path, { parent, key, parts: string ? [string] : [] });
    } else if (string != null) parent[key] = string;
    else throw malformedGeminiCall();
  }
}

// Streamed Vertex calls contain structured fragments, not JSON string deltas.
// Publish only a complete argument object and retain the opener's own identity.
function completeCall(state, part) {
  const fc = part.functionCall;
  if (!object(fc) || (fc.args != null && !object(fc.args)) || (fc.partialArgs != null && !Array.isArray(fc.partialArgs)) ||
      (fc.willContinue != null && typeof fc.willContinue !== "boolean")) throw malformedGeminiCall();
  const named = typeof fc.name === "string" && fc.name.trim();
  const pending = state.pendingGeminiCalls;
  let call = fc.id ? pending?.get(fc.id) : !named ? pending?.values().next().value : undefined;
  if (!call && named && !fc.willContinue && !fc.partialArgs?.length) return part;
  if (!call) {
    if (!named) throw malformedGeminiCall();
    const key = fc.id || Symbol();
    call = { key, part, args: Object.create(null), strings: new Map() };
    (state.pendingGeminiCalls ??= new Map()).set(key, call);
  }
  if ((named && call.part.functionCall.name !== fc.name) || (fc.args && Object.keys(fc.args).length)) throw malformedGeminiCall();
  const budget = state.geminiArgBudget ??= { fragments: 0, chars: 0 };
  if (++budget.fragments > SSE_LIMITS.outputItems) throw malformedGeminiCall();
  for (const fragment of fc.partialArgs || []) addArgument(call, fragment, budget);
  if (fc.willContinue) return null;
  if (call.strings.size) throw malformedGeminiCall();
  state.pendingGeminiCalls.delete(call.key);
  const { partialArgs, willContinue, ...functionCall } = call.part.functionCall;
  return { ...call.part, functionCall: { ...functionCall, args: call.args } };
}

export function assembleGeminiCalls(candidate, state) {
  const parts = candidate.content?.parts;
  let assembled;
  if (Array.isArray(parts)) {
    for (const [index, part] of parts.entries()) {
      const output = part.functionCall != null ? completeCall(state, part) : part;
      if (!assembled && output !== part) assembled = parts.slice(0, index);
      if (assembled && output) assembled.push(output);
    }
  }
  if (state.pendingGeminiCalls?.size && geminiFinishReason(candidate)) {
    if (geminiFinishReason(candidate) === GEMINI_FINISH.STOP) throw malformedGeminiCall();
    state.pendingGeminiCalls.clear();
  }
  return assembled ? { ...candidate, content: { ...candidate.content, parts: assembled } } : candidate;
}
