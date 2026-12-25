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

const TOOL_FIELDS = [
  ["functionCall", "function_call"], ["functionResponse", "function_response"],
  ["toolCall", "tool_call"], ["toolResponse", "tool_response"],
];
const EXTRA_FIELDS = ["extra_content", "extraContent"];
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

function invalidHistory(param, message) {
  throw Object.assign(new Error(message), {
    code: "unsupported_parameter", type: "invalid_request_error", status: 400, param,
  });
}

// Matching aliases are one value, not alternative sources of authority. Do
// not trim, re-encode, or select a preferred spelling of conflicting bytes.
function addSignature(current, value, param) {
  if (typeof value === "string" && !value.trim()) return current;
  if (current === undefined) return validateThoughtSignature(value, param);
  if (current !== value) throw thoughtSignatureError(param);
  return current;
}

function readSignatureFields(source, current, param) {
  if (source.thoughtSignature != null) current = addSignature(current, source.thoughtSignature, `${param}.thoughtSignature`);
  if (source.thought_signature != null) current = addSignature(current, source.thought_signature, `${param}.thought_signature`);
  return current;
}

function readExtensions(source, current, param) {
  if (source.extra_content == null && source.extraContent == null) return current;
  for (const key of EXTRA_FIELDS) {
    const extra = source[key];
    if (extra == null) continue;
    if (!record(extra)) invalidHistory(`${param}.${key}`, "Google extension metadata must be an object.");
    if (extra.google == null) continue;
    if (!record(extra.google)) invalidHistory(`${param}.${key}.google`, "Google signature metadata must be an object.");
    current = readSignatureFields(extra.google, current, `${param}.${key}.google`);
  }
  return current;
}

// Chat puts the Google metadata on the tool call or typed content block.
export function googleExtensionSignature(source, param) {
  return readExtensions(source, undefined, param);
}

function readCarrier(source, current, param) {
  current = readSignatureFields(source, current, param);
  return readExtensions(source, current, param);
}

// Remove only consumed carriers. Provider metadata beside a signature, as
// well as arbitrary keys inside arguments and result Structs, are not aliases.
function writeCarrier(source, signature, result = source) {
  if (source.thoughtSignature !== signature || source.thought_signature !== undefined) {
    if (result === source) result = { ...source };
    delete result.thought_signature;
    if (signature === undefined) delete result.thoughtSignature;
    else result.thoughtSignature = signature;
  }
  if (source.extra_content === undefined && source.extraContent === undefined) return result;
  for (const key of EXTRA_FIELDS) {
    const extra = source[key];
    if (extra === undefined) continue;
    const google = extra?.google;
    if (google && google.thoughtSignature === undefined && google.thought_signature === undefined && Object.keys(google).length) continue;
    if (extra && google === undefined && Object.keys(extra).length) continue;
    const remaining = { ...extra };
    if (google) {
      const fields = { ...google };
      delete fields.thoughtSignature;
      delete fields.thought_signature;
      if (Object.keys(fields).length) remaining.google = fields;
      else delete remaining.google;
    } else delete remaining.google;
    if (result === source) result = { ...source };
    if (Object.keys(remaining).length) result[key] = remaining;
    else delete result[key];
  }
  return result;
}

function normalizeResponseParts(response, param) {
  if (!Array.isArray(response.parts)) invalidHistory(param, "Google function response parts must be an array.");
  let parts = response.parts;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!record(part)) invalidHistory(`${param}[${i}]`, "Expected a Google function response part.");
    const normalized = writeCarrier(part, readCarrier(part, undefined, `${param}[${i}]`));
    if (normalized === part) continue;
    if (parts === response.parts) parts = parts.slice();
    parts[i] = normalized;
  }
  return parts === response.parts ? response : { ...response, parts };
}

// ProtoJSON null means unset, including on an inactive oneof arm. A real
// call and a result cannot share one Part; separate Parts keep their order.
export function normalizeThoughtSignaturePart(part, param = "part") {
  if (!record(part)) invalidHistory(param, "Expected a Google history part.");
  let signature = readCarrier(part, undefined, param);
  if (part.functionCall === undefined && part.function_call === undefined &&
      part.functionResponse === undefined && part.function_response === undefined &&
      part.toolCall === undefined && part.tool_call === undefined &&
      part.toolResponse === undefined && part.tool_response === undefined) {
    return writeCarrier(part, signature);
  }
  let result = part;
  let active;
  for (const [key, alias] of TOOL_FIELDS) {
    const canonical = part[key];
    const alternative = part[alias];
    if (canonical === undefined && alternative === undefined) continue;
    const value = canonical ?? alternative;
    let normalized = value;
    if (value != null) {
      const path = `${param}.${key}`;
      if (!record(value) || (canonical != null && alternative != null)) {
        invalidHistory(path, `Supply a single ${key} or ${alias} object on a Gemini part.`);
      }
      if (active) invalidHistory(path, "Use separate Google parts for each tool call or response.");
      active = key;
      if ((key === "functionCall" || key === "functionResponse") && value.id != null && typeof value.id !== "string") {
        invalidHistory(`${path}.id`, "Google function identifiers must be strings.");
      }
      if (key === "functionCall") {
        if (typeof value.name !== "string" || !value.name.trim()) invalidHistory(`${path}.name`, "Google function calls require a name.");
        if (value.args != null && !record(value.args)) invalidHistory(`${path}.args`, "Google function arguments must be an object.");
      }
      signature = readCarrier(value, signature, path);
      normalized = writeCarrier(value, undefined);
      if (key === "functionResponse" && value.parts != null) {
        normalized = normalizeResponseParts(normalized, `${path}.parts`);
      }
    }
    if (alternative === undefined && canonical === normalized && canonical !== null) continue;
    if (result === part) result = { ...part };
    delete result[alias];
    if (normalized == null) delete result[key];
    else result[key] = normalized;
  }
  return writeCarrier(part, signature, result);
}

export function googleHistoryRole(turn, hasCall, hasResponse, param) {
  if (turn.role != null && typeof turn.role !== "string") invalidHistory(param, "Expected a Google history role.");
  if (hasCall) return GEMINI_ROLE.MODEL;
  if (hasResponse) return GEMINI_ROLE.USER;
  if (turn.role === GEMINI_ROLE.MODEL || turn.role === GEMINI_ROLE.USER) return turn.role;
  const role = turn.role?.trim().toLowerCase();
  if (!role) return turn.parts?.some(part => part.thought === true) ? GEMINI_ROLE.MODEL : GEMINI_ROLE.USER;
  if (role !== GEMINI_ROLE.MODEL && role !== GEMINI_ROLE.USER) invalidHistory(param, "Use a model or user role for Google history.");
  return role;
}

function isUserInput(part) {
  if (part.thought === true) return false;
  if (typeof part.text === "string" && part.text.trim()) return true;
  const data = (part.inlineData ?? part.inline_data)?.data;
  const file = part.fileData ?? part.file_data;
  const uri = file?.fileUri ?? file?.file_uri;
  return (typeof data === "string" && data.length > 0) || (typeof uri === "string" && uri.trim() !== "");
}

// Gemini 3 requires the first parallel function call of each current-turn
// step. Defer missing-signature errors until a genuine new user prompt can
// retire the earlier turn. Corrupt supplied values are invalid in any turn.
export function validateGoogleThoughtSignatures(contents, model, param = "contents") {
  if (contents == null) return contents;
  if (!Array.isArray(contents)) invalidHistory(param, "Google contents must be an array.");
  const requireFirst = /(?:^|\/)gemini-3(?:$|[-.])/i.test(model) && !/image/i.test(model);
  let missing;
  let normalizedContents = contents;
  for (let i = 0; i < contents.length; i++) {
    const turn = contents[i];
    const path = `${param}[${i}]`;
    if (!record(turn)) invalidHistory(path, "Expected a Google history turn.");
    if (turn.parts != null && !Array.isArray(turn.parts)) invalidHistory(`${path}.parts`, "Google history parts must be an array.");
    let parts = turn.parts;
    let firstCall = -1;
    let hasResponse = false;
    let hasToolResponse = false;
    for (let j = 0; j < (parts?.length || 0); j++) {
      const part = normalizeThoughtSignaturePart(parts[j], `${path}.parts[${j}]`);
      if (part !== parts[j]) {
        if (parts === turn.parts) parts = parts.slice();
        parts[j] = part;
      }
      if (firstCall < 0 && part.functionCall) firstCall = j;
      if (part.functionResponse) hasResponse = true;
      if (part.toolResponse) hasToolResponse = true;
    }
    const role = googleHistoryRole(turn, firstCall >= 0, hasResponse, `${path}.role`);
    if (parts !== turn.parts || role !== turn.role) {
      if (normalizedContents === contents) normalizedContents = contents.slice();
      normalizedContents[i] = { ...turn, role, parts };
    }
    if (!requireFirst) continue;
    if (missing && role === GEMINI_ROLE.USER && !hasResponse && !hasToolResponse && parts?.some(isUserInput)) missing = undefined;
    if (!missing && firstCall >= 0 && !parts[firstCall].thoughtSignature) {
      missing = `${path}.parts[${firstCall}].thoughtSignature`;
    }
  }
  if (missing) throw thoughtSignatureError(missing, true);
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
