import { buildToolCallId, googleHistoryRole, isLegacyThoughtSignature, normalizeThoughtSignaturePart } from "./thoughtSignature.js";
import { GEMINI_ROLE } from "../schema/index.js";

function invalidHistory(param) {
  throw Object.assign(new Error("Supply unambiguous Google function calls and results with matching identifiers."), {
    code: "unsupported_parameter", type: "invalid_request_error", status: 400, param,
  });
}

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

// Reserve every explicit reply first. An ID-less result for a repeated name
// must never consume an occurrence answered by ID later in the same batch.
function reconcileBatch(calls, replies, replace, path) {
  if (!calls || !replies) return;
  const byId = new Map();
  const pending = new Set(calls);
  for (const entry of calls) {
    const { id } = entry.part.functionCall;
    if (!id) continue;
    if (byId.has(id)) invalidHistory(path);
    byId.set(id, entry);
  }
  const match = (entry, opener) => {
    if (!pending.delete(opener)) invalidHistory(path);
    const call = opener.part.functionCall;
    const response = entry.part.functionResponse;
    if (response.id && !call.id) {
      if (byId.has(response.id)) invalidHistory(path);
      byId.set(response.id, opener);
      replace(opener.index, opener.position, { ...opener.part, functionCall: { ...call, id: response.id } });
    } else if (response.id && response.id !== call.id) invalidHistory(path);
    if (response.name !== call.name || (call.id && !response.id)) {
      replace(entry.index, entry.position, { ...entry.part, functionResponse: {
        ...response, name: call.name, ...(call.id && { id: call.id }),
      } });
    }
  };
  let unresolved;
  for (const entry of replies) {
    const { id } = entry.part.functionResponse;
    const opener = id && byId.get(id);
    if (opener) match(entry, opener);
    else (unresolved ??= []).push(entry);
  }
  if (!unresolved) return;

  const byName = new Map();
  for (const entry of pending) {
    const { id, name } = entry.part.functionCall;
    let queue = byName.get(name);
    if (!queue) byName.set(name, queue = { calls: [], next: 0, hasIds: false });
    queue.calls.push(entry);
    queue.hasIds ||= Boolean(id);
  }
  for (const entry of unresolved) {
    const { id, name } = entry.part.functionResponse;
    if (!name) continue;
    const queue = byName.get(name);
    // Fully ID-free Google calls of one name use protocol order. Partial
    // identity loss among multiple explicitly identified calls is ambiguous.
    if (!queue || ((id || queue.hasIds) && queue.calls.length > 1)) invalidHistory(path);
    match(entry, queue.calls[queue.next++]);
  }
  for (const entry of unresolved) {
    if (entry.part.functionResponse.name) continue;
    if (pending.size !== 1) invalidHistory(path);
    match(entry, pending.values().next().value);
  }
}

// Canonicalize only native Part fields. Never descend into a Struct, input
// arguments or tool metadata; a snake_case example there is application data.
export function normalizeGeminiToolHistory(contents, path) {
  if (!Array.isArray(contents)) invalidHistory(path);
  let result = contents;
  const own = index => {
    if (result === contents) result = contents.slice();
    if (result[index] === contents[index]) result[index] = { ...contents[index] };
    return result[index];
  };
  const replace = (index, position, part) => {
    const turn = own(index);
    if (turn.parts === contents[index].parts) turn.parts = turn.parts.slice();
    turn.parts[position] = part;
  };
  let calls;
  let replies;
  let previousRole;
  for (let index = 0; index < contents.length; index++) {
    const turn = contents[index];
    if (!record(turn) || (turn.parts != null && !Array.isArray(turn.parts))) invalidHistory(path);
    let next;
    let hasResponse = false;
    let serverTool = false;
    for (let position = 0; position < (turn.parts?.length || 0); position++) {
      const source = turn.parts[position];
      // Normalize carriers before the Chat pivot can discard Part metadata.
      let part = normalizeThoughtSignaturePart(source, `${path}[${index}].parts[${position}]`, !next);
      if (part.toolCall || part.toolResponse) serverTool = true;
      const { functionCall: call, functionResponse: response } = part;
      if (call !== undefined) (next ??= []).push({ part, index, position });
      if (response !== undefined) {
        // FunctionResponse.response is a protobuf Struct, including for a
        // primitive or array result. Keep raw JSON strings literal.
        if (response.response !== undefined && !record(response.response)) {
          part = { ...part, functionResponse: { ...response, response: { result: response.response } } };
        }
        hasResponse = true;
        (replies ??= []).push({ part, index, position });
      }
      if (source !== part) replace(index, position, part);
    }
    const canonicalRole = googleHistoryRole(turn, !!next, hasResponse, `${path}[${index}].role`, serverTool);
    if (turn.role !== canonicalRole) own(index).role = canonicalRole;
    if (next && calls && !replies && previousRole === GEMINI_ROLE.MODEL) {
      // Some clients send one model content per parallel call.
      for (const entry of next) calls.push(entry);
    } else if (next || (canonicalRole === GEMINI_ROLE.MODEL && turn.parts?.length && replies)) {
      reconcileBatch(calls, replies, replace, path);
      calls = next;
      replies = undefined;
    }
    if (turn.parts?.length) previousRole = canonicalRole;
  }
  reconcileBatch(calls, replies, replace, path);
  return result;
}

function appendPending(index, key, call) {
  // findIndex used strict equality: NaN must never become a matching key.
  if (key !== key) return;
  const queue = index.get(key);
  if (queue) queue.calls.push(call);
  else index.set(key, { calls: [call], next: 0 });
}

function takePending(index, key) {
  const queue = index.get(key);
  if (!queue) return null;
  while (queue.next < queue.calls.length) {
    const call = queue.calls[queue.next++];
    // ID and name lookups share occurrences; either can consume a call first.
    if (call.matched) continue;
    call.matched = true;
    return call;
  }
  return null;
}

export function geminiToolHistory(contents) {
  const ids = new WeakMap();
  const used = new Set();
  const reserved = new Set();
  const pendingById = new Map();
  const pendingByName = new Map();
  const nextSuffixByBase = new Map();
  for (const content of contents || []) {
    for (const part of content.parts || []) if (part.functionCall?.id) reserved.add(part.functionCall.id);
  }
  let index = 0;
  let newBatch = false;
  for (const content of contents || []) {
    if (!content.parts?.length) continue;
    // A hybrid Content may include replies to the previous step and calls
    // for the next. Match the former before registering any new occurrences.
    for (const part of content.parts) {
      const response = part.functionResponse;
      if (!response) continue;
      const responseId = response.id;
      const match = responseId ? takePending(pendingById, responseId) : takePending(pendingByName, response.name);
      ids.set(part, match ? match.id : responseId || `call_${response.name}`);
      newBatch = true;
    }
    if (content.role === GEMINI_ROLE.USER) newBatch = true;
    for (const part of content.parts) {
      const call = part.functionCall;
      if (call) {
        // Never pair a reused ID with an unanswered, signed call from a
        // previous step. Adjacent model turns can still form one batch.
        if (newBatch) {
          pendingById.clear();
          pendingByName.clear();
          newBatch = false;
        }
        const base = call.id || `call_${call.name}`;
        let rawId = base;
        let suffix = nextSuffixByBase.get(base) || 2;
        while (!call.id && (used.has(rawId) || reserved.has(rawId))) rawId = `${base}_d${suffix++}`;
        if (!call.id) nextSuffixByBase.set(base, suffix);
        used.add(rawId);
        const signature = part.thoughtSignature ?? part.thought_signature ?? call.thoughtSignature ?? "";
        const id = buildToolCallId(call.name, index++, isLegacyThoughtSignature(signature) ? "" : signature, rawId);
        ids.set(part, id);
        const pending = { id, matched: false };
        appendPending(pendingById, call.id, pending);
        appendPending(pendingByName, call.name, pending);
      }
    }
  }
  return ids;
}
