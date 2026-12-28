import { formatWithOptions, stripVTControlCharacters } from "node:util";
import { LOG_FORMAT_LIMITS } from "../config/logging.js";
import { redactCredentialSecrets } from "./credentialRedaction.js";

const REDACTED = "[REDACTED]";
const TRUNCATED = "[truncated]";
const SENSITIVE_KEY = /authorization|authentication|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|relay[-_]?(?:grant|token)|provider[-_]?seed|cookie|password|passwd|credential|signature|(?:^|[-_])(?:token|secret|session|auth|plt|jwt|private[-_]?key|access[-_]?key)(?:$|[-_])/i;
const PAYLOAD_FIELD = /prompt|messages|contents?|parts|input|output|instructions|system(?:_?instruction)?|(?:(?:input|output)[-_]?)?text|reasoning[-_]?content|tool[-_]?(?:calls?|results?)|function[-_]?(?:call|response)|arguments|payload|query|(?:inline|file)[-_]?data|image[-_]?url|(?:request|response|raw)?[-_ ]?body/;
const PAYLOAD_KEY = new RegExp(`^(?:${PAYLOAD_FIELD.source}|thinking|(?:request|response|raw|provider)?[-_]?headers|provider[-_]?body|(?:provider[-_]?)?(?:request|response))$`, "i");
const PRIVATE_KEY = /^(?:idToken|authToken|bearerToken|sessionId|clientToken|accessKeyId|secretAccessKey|privateKey|promptCacheKey|prompt_cache_key|(?:chatgpt[-_])?(?:account|workspace|project|user|tenant|organization)[-_]?id)$/i;
// A diagnostic can already contain serialized (even truncated) request data.
// Don't try to find the end of an untrusted, possibly malformed JSON value.
const PAYLOAD_TEXT = new RegExp(String.raw`(?<![\w-])["']?(?:${PAYLOAD_FIELD.source})["']?\s*[:=](?!\s*(?:["']?\[REDACTED\]|\d+(?:\s*(?:bytes?|chars?|tokens?)\b|(?=\s*[,|}\]]|$))))`, "i");
const CREDENTIAL_ASSIGNMENT = /((?<![a-zA-Z0-9_-])(?:["']?)(?:authorization|proxy-authorization|token|secret|(?:x-kitsune-router-)?relay[-_]?(?:token|grant)|provider[-_]?seed|x-goog-api-key|api[-_ ]?key|x-api[-_]key|(?:x-)?(?:access|auth|bearer|client|id|refresh|session)[-_]?token|(?:x-)?session[-_]?id|prompt[-_]?cache[-_]?key|client[-_]?secret|password|passwd|credential|cookie|set-cookie|signature)(?:["']?)\s*[:=]\s*)(?:(?:Bearer|Basic|Token|Key|API[-_]?Key)\s+)?(?:\[REDACTED\]|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|[^\s,;&)\]}]+)/gi;

export function isSensitiveLogKey(key) {
  return SENSITIVE_KEY.test(key);
}

export function truncateLogText(text, maxBytes = LOG_FORMAT_LIMITS.maxBytes) {
  if (text.length <= Math.floor(maxBytes / 3) || (text.length <= maxBytes && Buffer.byteLength(text) <= maxBytes)) return text;
  if (maxBytes <= TRUNCATED.length) return TRUNCATED.slice(0, Math.max(0, maxBytes));
  // A pasted payload must not allocate a second full-size byte buffer.
  const bytes = Buffer.from(text.slice(0, maxBytes));
  let end = maxBytes - TRUNCATED.length;
  // Do not split a UTF-8 code point or grow the budget via a replacement char.
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8") + TRUNCATED;
}

function redactText(input) {
  let text = stripVTControlCharacters(input.slice(0, LOG_FORMAT_LIMITS.maxInputChars));
  const payload = PAYLOAD_TEXT.exec(text);
  if (payload) text = text.slice(0, payload.index + payload[0].length) + REDACTED;
  text = text.replace(/(?:https?|wss?):\/\/[^\s<>"']+/gi, candidate => {
    try {
      const url = new URL(candidate);
      url.username = "";
      url.password = "";
      url.hash = "";
      // Query names and values are caller-controlled, including signed URLs,
      // redirect targets and search prompts. Retain only an HTTP status hint.
      const status = url.searchParams.get("status");
      url.search = "";
      if (status && /^[1-5]\d\d$/.test(status)) url.searchParams.set("status", status);
      return url.toString();
    } catch { return "[invalid URL]"; }
  });
  text = text.replace(/(#kitsune-relay-v[12]=)[A-Za-z0-9._~%+/=-]+/gi, `$1${REDACTED}`);
  text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${REDACTED}`);
  // Cookie headers can carry multiple independent secrets on one line.
  text = text.replace(/(\b(?:set-cookie|cookie)\s*:\s*)[^\r\n]*/gi, `$1${REDACTED}`);
  text = redactCredentialSecrets(text.replace(CREDENTIAL_ASSIGNMENT, `$1${REDACTED}`));
  text = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, character => {
    if (character === "\n") return "\\n";
    if (character === "\r") return "\\r";
    if (character === "\t") return "\\t";
    return `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;
  });
  return text + (input.length > LOG_FORMAT_LIMITS.maxInputChars ? TRUNCATED : "");
}

function dataProperty(value, key) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && "value" in descriptor ? descriptor.value : undefined;
}

function projectValue(value, depth, seen, budget) {
  if (typeof value === "string") {
    const size = Math.min(value.length, budget.chars);
    budget.chars -= size;
    return redactText(value.slice(0, size)) + (size < value.length ? TRUNCATED : "");
  }
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "undefined") return "undefined";
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value === "symbol") return "[Symbol]";
  if (typeof value === "function") return "[Function]";
  // Never enumerate an image or request buffer as millions of numeric keys.
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return "[Binary]";
  if (seen.has(value)) return "[Circular]";
  if (depth >= LOG_FORMAT_LIMITS.maxDepth) return Array.isArray(value) ? "[Array]" : "[Object]";
  seen.add(value);
  if (value instanceof Error) {
    const stack = dataProperty(value, "stack");
    const message = dataProperty(value, "message");
    return projectValue(typeof stack === "string" ? stack : typeof message === "string" ? message : "Error", depth, seen, budget);
  }
  if (value instanceof Date) {
    try { return Date.prototype.toISOString.call(value); } catch { return "[Invalid Date]"; }
  }
  if (Array.isArray(value)) {
    const result = [];
    // Use bounded indexed reads even for sparse arrays. A for-in enumeration
    // can allocate the keys for the entire array before we check the budget.
    const length = dataProperty(value, "length");
    let privateValue = false;
    for (let i = 0; i < length; i++) {
      if (budget.entries-- <= 0 || budget.chars <= 0) { result.push(TRUNCATED); break; }
      const item = dataProperty(value, i);
      result.push(privateValue ? REDACTED : projectValue(item, depth + 1, seen, budget));
      // Both Fetch tuples and flat HTTP rawHeaders use alternating pairs.
      privateValue = i % 2 === 0 && typeof item === "string" && item.length <= 128 &&
        (isSensitiveLogKey(item) || PRIVATE_KEY.test(item) || PAYLOAD_KEY.test(item));
    }
    return result;
  }
  const result = Object.create(null);

  // Read descriptors rather than invoking getters or application toJSON hooks.
  for (const key in value) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable) continue;
    if (budget.entries-- <= 0 || budget.chars <= 0 || key.length > 128) {
      result[TRUNCATED] = true;
      break;
    }
    const policyFlag = "value" in descriptor && typeof descriptor.value === "boolean"
      && /^(?:require|has|is|enable|disable)/i.test(key);
    const projected = (isSensitiveLogKey(key) && !policyFlag) || PRIVATE_KEY.test(key) || PAYLOAD_KEY.test(key) ? REDACTED
      : "value" in descriptor ? projectValue(descriptor.value, depth + 1, seen, budget) : "[Accessor]";
    result[redactText(key).slice(0, 100)] = projected;
  }
  return result;
}

export function formatLogValue(value, maxBytes = LOG_FORMAT_LIMITS.maxBytes) {
  try {
    const projected = projectValue(value, 0, new WeakSet(), { entries: LOG_FORMAT_LIMITS.maxEntries, chars: LOG_FORMAT_LIMITS.maxInputChars });
    return truncateLogText(typeof projected === "string" ? projected : JSON.stringify(projected), maxBytes);
  } catch {
    return "[Unformattable diagnostic]";
  }
}

export function formatLogArguments(args) {
  if (!args.length) return "";
  if (args.length === 1) return formatLogValue(args[0]);
  // Resolve console substitutions before redacting so a split header and
  // value cannot become a credential again when the arguments are joined.
  const budget = { entries: LOG_FORMAT_LIMITS.maxEntries, chars: LOG_FORMAT_LIMITS.maxInputChars };
  const values = args.slice(1, LOG_FORMAT_LIMITS.maxEntries).map(value => projectValue(value, 0, new WeakSet(), budget));
  const first = typeof args[0] === "string" ? args[0].slice(0, LOG_FORMAT_LIMITS.maxInputChars) : projectValue(args[0], 0, new WeakSet(), budget);
  const text = formatWithOptions({ colors: false, customInspect: false, breakLength: Infinity, compact: true }, first, ...values);
  return truncateLogText(redactText(text));
}
