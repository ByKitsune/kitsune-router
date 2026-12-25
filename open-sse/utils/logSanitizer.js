import { formatWithOptions, stripVTControlCharacters } from "node:util";
import { LOG_FORMAT_LIMITS } from "../config/logging.js";
import { redactCredentialSecrets } from "./credentialRedaction.js";

const REDACTED = "[REDACTED]";
const TRUNCATED = "[truncated]";
const SENSITIVE_KEY = /authorization|authentication|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|relay[-_]?(?:grant|token)|provider[-_]?seed|cookie|password|passwd|credential|signature|(?:^|[-_])(?:token|secret|session|auth|plt|jwt|private[-_]?key|access[-_]?key)(?:$|[-_])/i;
const PAYLOAD_KEY = /^(?:prompt|messages|contents|(?:request|response|raw)[-_]?body|body)$/i;
const CREDENTIAL_ASSIGNMENT = /((?<![a-zA-Z0-9_-])(?:["']?)(?:authorization|proxy-authorization|token|secret|(?:x-kitsune-router-)?relay[-_]?(?:token|grant)|provider[-_]?seed|x-goog-api-key|api[-_ ]?key|x-api-key|access[-_]?token|refresh[-_]?token|client[-_]?secret|password|passwd|credential|cookie|set-cookie|signature)(?:["']?)\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?(?:\[REDACTED\]|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|[^\s,;&)\]}]+)/gi;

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
  text = text.replace(/(?:https?|wss?):\/\/[^\s<>"']+/gi, candidate => {
    try {
      const url = new URL(candidate);
      url.username = "";
      url.password = "";
      url.hash = "";
      for (const key of [...url.searchParams.keys()]) {
        if (isSensitiveLogKey(key) || /^(?:code|state|key)$/i.test(key)) url.searchParams.set(key, REDACTED);
      }
      return url.toString();
    } catch { return "[invalid URL]"; }
  });
  text = text.replace(/(#kitsune-relay-v[12]=)[A-Za-z0-9._~%+/=-]+/gi, `$1${REDACTED}`);
  text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${REDACTED}`);
  // Cookie headers can carry multiple independent secrets on one line.
  text = text.replace(/(\b(?:set-cookie|cookie)\s*:\s*)[^\r\n]*/gi, `$1${REDACTED}`);
  text = redactCredentialSecrets(text.replace(CREDENTIAL_ASSIGNMENT, `$1${REDACTED}`));
  text = text.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, character => {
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
  if (typeof value === "symbol") return String(value);
  if (typeof value === "function") return "[Function]";
  if (seen.has(value)) return "[Circular]";
  if (depth >= LOG_FORMAT_LIMITS.maxDepth) return Array.isArray(value) ? "[Array]" : "[Object]";
  seen.add(value);
  if (value instanceof Error) {
    const stack = dataProperty(value, "stack");
    const message = dataProperty(value, "message");
    return redactText(typeof stack === "string" ? stack : typeof message === "string" ? message : "Error");
  }
  if (value instanceof Date) {
    try { return Date.prototype.toISOString.call(value); } catch { return "[Invalid Date]"; }
  }
  const array = Array.isArray(value);
  const result = array ? [] : Object.create(null);
  // Fetch also accepts headers as [name, value] tuples.
  const tupleName = array && value.length === 2 ? dataProperty(value, "0") : null;
  const sensitiveTuple = typeof tupleName === "string" && isSensitiveLogKey(tupleName);

  // Read descriptors rather than invoking getters or application toJSON hooks.
  for (const key in value) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable) continue;
    if (budget.entries-- <= 0 || budget.chars <= 0) {
      if (array) result.push(TRUNCATED);
      else result[TRUNCATED] = true;
      break;
    }
    const policyFlag = "value" in descriptor && typeof descriptor.value === "boolean"
      && /^(?:require|has|is|enable|disable)/i.test(key);
    const projected = (sensitiveTuple && key === "1") || (isSensitiveLogKey(key) && !policyFlag) || PAYLOAD_KEY.test(key) ? REDACTED
      : "value" in descriptor ? projectValue(descriptor.value, depth + 1, seen, budget) : "[Accessor]";
    if (array) result.push(projected);
    else result[redactText(key).slice(0, 100)] = projected;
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
