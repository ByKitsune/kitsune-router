import { createHash } from "node:crypto";
import { LEGACY_THOUGHT_SIGNATURE_SHA256, GOOGLE_MIGRATED_HISTORY_MARKER } from "../../config/thoughtSignatures.js";
import { GEMINI_ROLE } from "../schema/index.js";

const TOOL_SIGNATURE_SEPARATOR = "_TSIG_";
const MAX_SIGNATURE_CACHE = 4000;

export function cacheSignature(rawId, signature, signatures = null) {
  if (!(signatures instanceof Map) || !rawId || !signature) return;
  if (!signatures.has(rawId) && signatures.size >= MAX_SIGNATURE_CACHE) signatures.delete(signatures.keys().next().value);
  signatures.set(rawId, signature);
}

export function getCachedSignature(rawId, signatures = null) {
  return rawId && signatures instanceof Map ? signatures.get(rawId) || null : null;
}

export function clearSignatureCache(signatures = null) {
  signatures?.clear();
}

/**
 * Validate that a string is valid Base64 for Google Protobuf TYPE_BYTES.
 * Prevents truncated or corrupted thought signatures from causing HTTP 400.
 */
export function isValidBase64(str) {
  if (typeof str !== "string" || !str) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(str)) return false;
  const unpadded = str.replace(/=+$/, "");
  // In Base64, 1 character cannot encode any 8-bit byte. Unpadded length % 4 is never 1.
  if (unpadded.length % 4 === 1) return false;
  if (str.includes("=") && str.length % 4 !== 0) return false;
  const padIndex = str.indexOf("=");
  if (padIndex !== -1 && padIndex < str.length - 2) return false;
  return Buffer.from(str, "base64").toString("base64").replace(/=+$/, "") === unpadded;
}

export function isLegacyThoughtSignature(signature) {
  return typeof signature === "string" && LEGACY_THOUGHT_SIGNATURE_SHA256.has(createHash("sha256").update(Buffer.from(signature, "base64")).digest("hex"));
}

export function thoughtSignatureError(param, missing = false) {
  const error = new Error(missing
    ? "The first function call in this Gemini turn is missing its original thought signature. Preserve the provider's original signed history or start a new conversation; the gateway cannot manufacture a signature."
    : "The supplied thought signature is malformed or is a retired gateway fallback. Restore the provider's original signed history or start a new conversation.");
  error.code = missing ? "missing_thought_signature" : "invalid_thought_signature";
  error.param = param;
  return error;
}

export function validateThoughtSignature(signature, param = "thoughtSignature") {
  if (signature === GOOGLE_MIGRATED_HISTORY_MARKER) return signature;
  if (!isValidBase64(signature) || isLegacyThoughtSignature(signature)) throw thoughtSignatureError(param);
  return signature;
}

// ProtoJSON uses null to represent an unset field and accepts the original
// protobuf spelling. A null alias must not shadow a real tool call or result.
function normalizeToolPartField(part, key, alias, param) {
  const canonical = part[key];
  const alternative = part[alias];
  const value = canonical ?? alternative;
  const invalid = value != null && (typeof value !== "object" || Array.isArray(value));
  if (invalid || (canonical != null && alternative != null)) {
    throw Object.assign(new Error(`Supply a single ${key} or ${alias} object on a Gemini part.`), {
      code: "unsupported_parameter", param: `${param}.${key}`,
    });
  }
  if (alternative === undefined && canonical !== null) return part;
  const result = { ...part };
  delete result[alias];
  if (value == null) delete result[key];
  else result[key] = value;
  return result;
}

// Keep the original signature on its own Part. Unset aliases are absent;
// supplied nonempty fields must be valid and agree byte-for-byte.
export function normalizeThoughtSignaturePart(part, param = "part") {
  if (!part || typeof part !== "object") return part;
  if (part.functionCall === undefined && part.function_call === undefined &&
      part.functionResponse === undefined && part.function_response === undefined &&
      part.thoughtSignature === undefined && part.thought_signature === undefined) return part;
  let result = normalizeToolPartField(part, "functionCall", "function_call", param);
  result = normalizeToolPartField(result, "functionResponse", "function_response", param);
  const { thoughtSignature, thought_signature, functionCall } = result;
  const nestedCamel = functionCall?.thoughtSignature;
  const nestedSnake = functionCall?.thought_signature;
  if (thoughtSignature === undefined && thought_signature === undefined && nestedCamel === undefined && nestedSnake === undefined) return result;
  const signatures = [thoughtSignature, thought_signature, nestedCamel, nestedSnake]
    .filter(value => value != null && !(typeof value === "string" && value.trim() === ""));
  const signatureParam = `${param}.thoughtSignature`;
  for (const signature of signatures) validateThoughtSignature(signature, signatureParam);
  if (signatures.some(signature => signature !== signatures[0])) throw thoughtSignatureError(signatureParam);
  if (thoughtSignature === signatures[0] && thought_signature === undefined && nestedCamel === undefined && nestedSnake === undefined) return result;
  result = { ...result };
  if (signatures.length) result.thoughtSignature = signatures[0];
  else delete result.thoughtSignature;
  delete result.thought_signature;
  if (nestedCamel !== undefined || nestedSnake !== undefined) {
    result.functionCall = { ...functionCall };
    delete result.functionCall.thoughtSignature;
    delete result.functionCall.thought_signature;
  }
  return result;
}

// Google's documented Gemini 3 rule validates the first parallel call in every
// step of the current turn. Other parallel calls can legitimately be unsigned.
// Older model histories and image models may omit signatures; supplied opaque
// signatures always remain attached to the exact part that carried them.
export function validateGoogleThoughtSignatures(contents, model, param = "contents") {
  let currentTurn = 0;
  let normalizedContents = contents;
  for (let i = 0; i < (contents || []).length; i++) {
    const turn = contents[i];
    let normalizedParts = turn.parts;
    for (let j = 0; j < (turn.parts || []).length; j++) {
      const part = turn.parts[j];
      const normalized = normalizeThoughtSignaturePart(part, `${param}[${i}].parts[${j}]`);
      if (normalized !== part) {
        if (normalizedParts === turn.parts) normalizedParts = [...turn.parts];
        normalizedParts[j] = normalized;
      }
    }
    if (normalizedParts !== turn.parts) {
      if (normalizedContents === contents) normalizedContents = [...contents];
      normalizedContents[i] = { ...turn, parts: normalizedParts };
    }
    if (turn.role === GEMINI_ROLE.USER && !(normalizedParts || []).some(part => part?.functionResponse)) currentTurn = i;
  }
  if (!/(?:^|\/)gemini-3(?:$|[-.])/i.test(String(model || "")) || /image/i.test(model)) return normalizedContents;
  for (let i = currentTurn; i < (normalizedContents || []).length; i++) {
    const turn = normalizedContents[i];
    if (turn.role !== GEMINI_ROLE.MODEL) continue;
    const j = (turn.parts || []).findIndex(part => part?.functionCall);
    if (j < 0) continue;
    if (!turn.parts[j].thoughtSignature) throw thoughtSignatureError(`${param}[${i}].parts[${j}].thoughtSignature`, true);
  }
  return normalizedContents;
}

export function buildToolCallId(name, index, thoughtSignature = "", rawId = null, signatures = null) {
  const base = rawId || `${name}-${Date.now()}-${index}`;
  if (!thoughtSignature) return base;
  cacheSignature(base, thoughtSignature, signatures);
  const encoded = Buffer.from(thoughtSignature, "utf8").toString("base64url");
  return `${base}${TOOL_SIGNATURE_SEPARATOR}${encoded}`;
}

function isAcceptedSignature(signature) {
  return signature === GOOGLE_MIGRATED_HISTORY_MARKER || (isValidBase64(signature) && !isLegacyThoughtSignature(signature));
}

export function splitToolCallId(id, signatures = null, { strict = false } = {}) {
  if (typeof id !== "string") return { rawId: id, thoughtSignature: "" };
  const separator = id.indexOf(TOOL_SIGNATURE_SEPARATOR);
  if (separator === -1) {
    // Check if id was partially truncated right at the delimiter (e.g. "_TS", "_TSI")
    const partialDelims = ["_TSIG", "_TSI", "_TS", "_T"];
    for (const partial of partialDelims) {
      const pIdx = id.lastIndexOf(partial);
      if (pIdx > 0 && pIdx + partial.length === id.length) {
        const candidateRawId = id.slice(0, pIdx);
        const cached = getCachedSignature(candidateRawId, signatures);
        if (cached && isAcceptedSignature(cached)) return { rawId: candidateRawId, thoughtSignature: cached };
      }
    }
    const cached = getCachedSignature(id, signatures);
    return { rawId: id, thoughtSignature: (cached && isAcceptedSignature(cached)) ? cached : "" };
  }

  const rawId = id.slice(0, separator);
  const encoded = id.slice(separator + TOOL_SIGNATURE_SEPARATOR.length);
  const cached = getCachedSignature(rawId, signatures);
  if (cached && isAcceptedSignature(cached) && Buffer.from(cached, "utf8").toString("base64url").startsWith(encoded)) {
    return { rawId, thoughtSignature: cached };
  }
  try {
    const decoded = Buffer.from(encoded, "base64url");
    const thoughtSignature = decoded.toString("utf8");
    if (decoded.toString("base64url") === encoded && isAcceptedSignature(thoughtSignature)) {
      return { rawId, thoughtSignature };
    }
  } catch {
    // decode failure
  }

  // Truncation recovery requires an explicitly owned request-local map.
  if (cached && isAcceptedSignature(cached)) {
    return { rawId, thoughtSignature: cached };
  }

  if (strict) throw thoughtSignatureError("messages.tool_calls.id");
  return { rawId, thoughtSignature: "" };
}
