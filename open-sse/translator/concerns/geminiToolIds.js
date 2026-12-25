import { buildToolCallId } from "./thoughtSignature.js";

function idKey(value) {
  return typeof value === "string" ? value.trim() : "";
}

function functionCallObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) && typeof value.name === "string" && value.name ? value : null;
}

export function geminiFunctionCall(part) {
  return functionCallObject(part?.functionCall) ?? functionCallObject(part?.function_call);
}

export function reserveGeminiToolCallIds(parts) {
  let reserved;
  for (const part of parts || []) {
    const id = idKey(geminiFunctionCall(part)?.id);
    if (id) (reserved ??= new Set()).add(id);
  }
  return reserved;
}

export function claimGeminiToolCallId(name, index, signature, suppliedId, used, reserved) {
  const key = idKey(suppliedId);
  let rawId = suppliedId;
  if (!key || used.has(key)) {
    // Independent turns (including simultaneous requests) can share both the
    // clock tick and the tool index. Never reuse their synthetic replay key.
    const base = `call_${crypto.randomUUID()}`;
    rawId = base;
    let suffix = 2;
    while (used.has(idKey(rawId)) || reserved?.has(idKey(rawId))) rawId = `${base}_${suffix++}`;
  }
  // Treat whitespace variants as colliding without rewriting the first
  // explicit ID. The thought signature remains bound to its original part.
  used.add(idKey(rawId));
  return buildToolCallId(name, index, signature, rawId);
}
