// Debug logging utility — only active in dev mode (NODE_ENV !== "production")
// Outputs are tagged with [DBG:tag] for easy grep/filter
import { formatLogValue, truncateLogText } from "./logSanitizer.js";
const isDev = process.env.NODE_ENV !== "production" && (!process.env.LOG_LEVEL || process.env.LOG_LEVEL.toUpperCase() === "DEBUG");
const clockFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function ts() {
  return clockFormat.format(Date.now());
}

export function dbg(tag, msg) {
  if (!isDev) return;
  console.debug(truncateLogText(`[${ts()}] 🐛 [DBG:${formatLogValue(tag)}] ${formatLogValue(msg)}`));
}

export const isDebugEnabled = isDev;
