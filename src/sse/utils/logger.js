import { formatLogArguments, formatLogValue, truncateLogText } from "open-sse/utils/logSanitizer.js";
import { requestLogContext, requestLogPrefix } from "open-sse/utils/requestLogContext.js";
import { SERVICE_TIER_WIRE_VALUES } from "open-sse/config/serviceTierConfig.js";
import { EFFORT_LEVELS } from "open-sse/translator/concerns/thinking.js";

const LOG_LEVELS = {
  DEBUG: 0,
  INFO: 1,
  WARN: 2,
  ERROR: 3
};

const LEVEL = LOG_LEVELS[process.env.LOG_LEVEL?.toUpperCase?.()] ?? LOG_LEVELS.INFO;

const clockFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
function linePrefix() {
  // Console capture normally supplies the prefix to both sinks. Direct engine
  // users and early requests can run before instrumentation has installed it.
  const context = !globalThis._consoleLogBufferState?.patched && requestLogContext.getStore();
  return `${context ? `${requestLogPrefix(context)} ` : ""}[${clockFormat.format(Date.now())}]`;
}

// Colored-dot tags to correlate request lines by session (same session → same color)
const REQ_TAGS = ["🟢", "🔵", "🟣", "🟡", "🟠", "🔴", "⚪", "🟤"];
let tagCursor = 0;

// Allocate next rotating tag (fallback when no session seed available)
export function nextTag() {
  const tag = REQ_TAGS[tagCursor % REQ_TAGS.length];
  tagCursor++;
  return tag;
}

// Stable tag derived from a session/connection seed: same seed always maps to the same color
export function tagForSession(seed) {
  if (!seed) return nextTag();
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  return REQ_TAGS[Math.abs(h) % REQ_TAGS.length];
}

// Print one correlated line: [time] tag symbol message
export function line(tag, symbol, message) {
  if (LEVEL > LOG_LEVELS.INFO) return;
  console.log(truncateLogText(`${linePrefix()} ${formatLogValue(tag)} ${formatLogValue(symbol)} ${formatLogValue(message)}`));
}

// Like line() but always printed regardless of LOG_LEVEL (errors must never be hidden)
export function errorLine(tag, symbol, message) {
  console.error(truncateLogText(`${linePrefix()} ${formatLogValue(tag)} ${formatLogValue(symbol)} ${formatLogValue(message)}`));
}

// Format thinking intent for the request line ("high(10k)" / "off" / "auto")
export function fmtThink(intent) {
  if (!intent || !intent.mode) return null;
  if (intent.mode === "none") return "off";
  if (intent.mode === "auto") return "auto";
  if (intent.mode === "budget" && Number.isSafeInteger(intent.budget) && intent.budget >= 0) {
    const k = intent.budget >= 1000 ? `${Math.round(intent.budget / 1000)}k` : `${intent.budget}`;
    return k;
  }
  if (intent.mode === "level" && (EFFORT_LEVELS.includes(intent.level) || intent.level === "ultra" || intent.level === "thinking")) return intent.level;
  return null;
}

// This is the final executor request, not a claim about delivery or billing.
// Codex can supply defaults and lower Fast to Priority after the POST summary.
export function codexDispatch(tier, effort, status) {
  if (LEVEL > LOG_LEVELS.INFO) return;
  const serviceTier = tier === undefined ? "omitted" : SERVICE_TIER_WIRE_VALUES.includes(tier) ? tier : "unknown";
  const reasoning = effort === undefined ? "omitted" : effort === "none" || EFFORT_LEVELS.includes(effort) ? effort : "unknown";
  const code = Number.isInteger(status) && status >= 100 && status <= 599 ? status : "unknown";
  info("WIRE", `Codex request service_tier=${serviceTier} reasoning.effort=${reasoning} | dispatch_status=${code}`);
}

function formatData(data) {
  return data === undefined ? "" : ` ${formatLogValue(data)}`;
}

function diagnostic(prefix, message, data) {
  // If label and value are separate strings, redact after joining them.
  const text = typeof message === "string" && typeof data === "string"
    ? formatLogArguments([message, data]) : `${formatLogValue(message)}${formatData(data)}`;
  return truncateLogText(`${prefix} ${text}`);
}

export function debug(tag, message, data) {
  if (LEVEL <= LOG_LEVELS.DEBUG) {
    console.debug(diagnostic(`${linePrefix()} 🔍 [${formatLogValue(tag)}]`, message, data));
  }
}

export function info(tag, message, data) {
  if (LEVEL <= LOG_LEVELS.INFO) {
    console.info(diagnostic(`${linePrefix()} ℹ️  [${formatLogValue(tag)}]`, message, data));
  }
}

export function warn(tag, message, data) {
  if (LEVEL <= LOG_LEVELS.WARN) {
    console.warn(diagnostic(`${linePrefix()} ⚠️  [${formatLogValue(tag)}]`, message, data));
  }
}

export function error(tag, message, data) {
  if (LEVEL <= LOG_LEVELS.ERROR) {
    console.error(diagnostic(`${linePrefix()} ❌ [${formatLogValue(tag)}]`, message, data));
  }
}

export function request(method, path, extra) {
  if (LEVEL > LOG_LEVELS.INFO) return;
  const endpoint = typeof path === "string" ? path.slice(0, 512).split(/[?#]/, 1)[0] : "[unknown]";
  console.info(truncateLogText(`${linePrefix()} 📥 ${formatLogValue(method)} ${formatLogValue(endpoint)}${formatData(extra)}`));
}

export function response(status, duration, extra) {
  const severity = status >= 500 ? "ERROR" : status >= 400 ? "WARN" : "INFO";
  if (LEVEL > LOG_LEVELS[severity]) return;
  const icon = status < 400 ? "📤" : "💥";
  console[severity.toLowerCase()](truncateLogText(`${linePrefix()} ${icon} ${formatLogValue(status)} (${formatLogValue(duration)}ms)${formatData(extra)}`));
}

export function stream(event, data) {
  if (LEVEL > LOG_LEVELS.DEBUG) return;
  console.debug(diagnostic(`${linePrefix()} 🌊 [STREAM]`, event, data));
}

// Mask sensitive data
export function maskKey(key) {
  return typeof key === "string" && key.length >= 16 ? `***${key.slice(-4)}` : "***";
}
