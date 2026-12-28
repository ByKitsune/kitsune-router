import { createHash } from "node:crypto";
import { LEGACY_THOUGHT_SIGNATURE_SHA256, GOOGLE_MIGRATED_HISTORY_MARKER } from "../../config/thoughtSignatures.js";
import { GEMINI_ROLE } from "../schema/index.js";
import { FORMATS } from "../formats.js";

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
const PARTIAL_FIELDS = ["partialArgs", "partial_args"];
const CONTINUATION_FIELDS = ["willContinue", "will_continue"];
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

function readCarrier(source, current, param) {
  current = readSignatureFields(source, current, param);
  return readExtensions(source, current, param);
}

// The bridge must not expose Google metadata to a non-Google destination.
// The exact new call object owns the reference, never an ID, name or position.
const originalCall = Symbol("originalGoogleCall");
export function retainGoogleCallMetadata(call, source) {
  if (source?.thoughtSignature != null || source?.thought_signature != null ||
      source?.extra_content?.google != null || source?.extraContent?.google != null) {
    Object.defineProperty(call, originalCall, { value: source });
  }
  return call;
}

export function googleExtensionSignature(source, param) {
  return readCarrier(source, undefined, param);
}

export function googleCallSignature(call, encoded, param) {
  let signature = readCarrier(call, encoded || undefined, param);
  if (call.function) signature = readCarrier(call.function, signature, `${param}.function`);
  if (call[originalCall]) signature = readCarrier(call[originalCall], signature, param);
  return signature;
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
    const signature = readCarrier(part, undefined, `${param}[${i}]`);
    if (signature === GOOGLE_MIGRATED_HISTORY_MARKER) throw thoughtSignatureError(`${param}[${i}].thoughtSignature`);
    const normalized = writeCarrier(part, signature);
    if (normalized === part) continue;
    if (parts === response.parts) parts = parts.slice();
    parts[i] = normalized;
  }
  return parts === response.parts ? response : { ...response, parts };
}

// ProtoJSON null means unset, including on an inactive oneof arm. A real
// call and a result cannot share one Part; separate Parts keep their order.
export function normalizeThoughtSignaturePart(part, param = "part", firstFunction = true) {
  if (!record(part)) invalidHistory(param, "Expected a Google history part.");
  let signature = readCarrier(part, undefined, param);
  if (part.functionCall === undefined && part.function_call === undefined &&
      part.functionResponse === undefined && part.function_response === undefined &&
      part.toolCall === undefined && part.tool_call === undefined &&
      part.toolResponse === undefined && part.tool_response === undefined) {
    if (signature === GOOGLE_MIGRATED_HISTORY_MARKER) throw thoughtSignatureError(`${param}.thoughtSignature`);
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
      if (active || (part.text != null && part.text !== "") || part.inlineData != null || part.inline_data != null ||
          part.fileData != null || part.file_data != null || part.executableCode != null || part.executable_code != null ||
          part.codeExecutionResult != null || part.code_execution_result != null) {
        invalidHistory(path, "Use separate Google parts for each tool call, response or other payload.");
      }
      active = key;
      if (value.id != null && typeof value.id !== "string") invalidHistory(`${path}.id`, "Google tool identifiers must be strings.");
      if (key === "toolCall" || key === "toolResponse") {
        const type = value.toolType ?? value.tool_type;
        if ((value.toolType != null && value.tool_type != null) ||
            (type != null && !(typeof type === "string" && type.trim()) && !Number.isSafeInteger(type))) {
          invalidHistory(`${path}.toolType`, "Supply one Google server tool type.");
        }
        if (!value.id?.trim() && type == null) invalidHistory(path, "A Google server tool needs its original identifier or type.");
      }
      if (key === "toolCall" && value.args != null && !record(value.args)) {
        invalidHistory(`${path}.args`, "Google server tool arguments must be an object.");
      }
      if (key === "toolResponse" && value.response != null && !record(value.response)) {
        invalidHistory(`${path}.response`, "Google server tool results must be an object.");
      }
      if (key === "functionCall") {
        if (typeof value.name !== "string" || !value.name.trim()) invalidHistory(`${path}.name`, "Google function calls require a name.");
        if (value.args != null && !record(value.args)) invalidHistory(`${path}.args`, "Google function arguments must be an object.");
        // Stream fragments are not a replayable invocation. Do not turn an
        // incomplete call into a successful one with empty arguments.
        for (const field of PARTIAL_FIELDS) {
          if (value[field] != null && (!Array.isArray(value[field]) || value[field].length)) {
            invalidHistory(`${path}.${field}`, "Replay a complete Google function call, not streamed argument fragments.");
          }
        }
        for (const field of CONTINUATION_FIELDS) {
          if (value[field] != null && value[field] !== false) {
            invalidHistory(`${path}.${field}`, "Replay a complete Google function call, not a continuation.");
          }
        }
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
  if (active && part.text === "") {
    if (result === part) result = { ...part };
    delete result.text;
  }
  // A client result is not a provider-issued Part. Its typed attachments
  // have their own signatures, and server toolResponse is a separate arm.
  if ((active === "functionResponse" && signature !== undefined) ||
      (signature === GOOGLE_MIGRATED_HISTORY_MARKER && (active !== "functionCall" || !firstFunction))) {
    throw thoughtSignatureError(`${param}.thoughtSignature`);
  }
  return writeCarrier(part, signature, result);
}

export function googleHistoryRole(turn, hasCall, hasResponse, param, serverTool = false) {
  if (turn.role != null && typeof turn.role !== "string") invalidHistory(param, "Expected a Google history role.");
  if (serverTool && hasResponse) invalidHistory(param, "Keep Google server tools separate from user function results.");
  if (hasCall || serverTool) return GEMINI_ROLE.MODEL;
  if (hasResponse) return GEMINI_ROLE.USER;
  if (turn.role === GEMINI_ROLE.MODEL || turn.role === GEMINI_ROLE.USER) return turn.role;
  const role = turn.role?.trim().toLowerCase();
  if (!role) return turn.parts?.some(part => part.thought === true ||
    record(part.executableCode ?? part.executable_code) || record(part.codeExecutionResult ?? part.code_execution_result))
    ? GEMINI_ROLE.MODEL : GEMINI_ROLE.USER;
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

// Only recognize complete nested length-delimited fields. An arbitrary
// prefix, a truncated field or extra opaque bytes are not issuer evidence.
function soleBytesField(bytes, offset, tag) {
  if (bytes[offset++] !== tag) return -1;
  let length = 0;
  for (let shift = 0; shift <= 28 && offset < bytes.length; shift += 7) {
    const byte = bytes[offset++];
    length += (byte & 127) * 2 ** shift;
    if (byte < 128) return byte && length === bytes.length - offset ? offset : -1;
  }
  return -1;
}

// The Developer API's field 2 → field 1 wrapper is not a Vertex history
// value (CLIProxyAPI #9376). Check framing only, never unwrap or rewrite it.
function rejectVertexIncompatibleSignature(signature, param) {
  if (!signature?.startsWith("E")) return; // Base64 of an initial 0x12 tag.
  const bytes = Buffer.from(signature, "base64");
  const outer = soleBytesField(bytes, 0, 0x12);
  if (outer >= 0 && soleBytesField(bytes, outer, 0x0a) >= 0) throw thoughtSignatureError(param);
}

// Gemini 3 requires the first parallel function call of each current-turn
// step. Defer missing-signature errors until a genuine new user prompt can
// retire the earlier turn. Corrupt supplied values are invalid in any turn.
export function validateGoogleThoughtSignatures(contents, model, param = "contents", target = null) {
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
    let serverTool = false;
    for (let j = 0; j < (parts?.length || 0); j++) {
      const partPath = `${path}.parts[${j}]`;
      const part = normalizeThoughtSignaturePart(parts[j], partPath, firstCall < 0);
      if (part.thoughtSignature === GOOGLE_MIGRATED_HISTORY_MARKER && /(?:^|\/)claude(?:-|$)/i.test(model)) {
        throw thoughtSignatureError(`${partPath}.thoughtSignature`);
      }
      if (target === FORMATS.VERTEX) {
        if (part.thoughtSignature) rejectVertexIncompatibleSignature(part.thoughtSignature, `${partPath}.thoughtSignature`);
        const attachments = part.functionResponse?.parts;
        for (let k = 0; k < (attachments?.length || 0); k++) {
          rejectVertexIncompatibleSignature(attachments[k].thoughtSignature, `${partPath}.functionResponse.parts[${k}].thoughtSignature`);
        }
      }
      if (part !== parts[j]) {
        if (parts === turn.parts) parts = parts.slice();
        parts[j] = part;
      }
      if (firstCall < 0 && part.functionCall) firstCall = j;
      if (part.functionResponse) hasResponse = true;
      if (part.toolCall || part.toolResponse) serverTool = true;
    }
    const role = googleHistoryRole(turn, firstCall >= 0, hasResponse, `${path}.role`, serverTool);
    if (parts !== turn.parts || role !== turn.role) {
      if (normalizedContents === contents) normalizedContents = contents.slice();
      normalizedContents[i] = { ...turn, role, parts };
    }
    if (!requireFirst) continue;
    if (missing && role === GEMINI_ROLE.USER && !hasResponse && parts?.some(isUserInput)) missing = undefined;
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

export function splitToolCallId(id, signatures = null, { strict = false, param = "messages.tool_calls.id" } = {}) {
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
  if (!rawId && strict) throw thoughtSignatureError(param);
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

  // Only the prefix match above establishes truncation. Unrelated or
  // corrupt bytes cannot authorize a cached signature for the same raw ID.
  if (strict) throw thoughtSignatureError(param);
  return { rawId, thoughtSignature: "" };
}
