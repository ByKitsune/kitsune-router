// Admin-route error responses: keep useful diagnostics while removing secrets.
//
// These routes are authenticated, but their `error.message` can still originate
// from upstream providers or local credential files. Returning it verbatim can
// disclose tokens, keys, passwords or private paths to the browser (and to any
// proxy/log in front of it). The original error is still available to operators
// through the route's own console logging.
const REDACTED = "[REDACTED]";
const MAX_LENGTH = 500;

// Self-contained so the helper can be imported both through the Next `@/`
// alias and by plain Node test runners without a package-level `open-sse` link.
function redactDiagnostic(text) {
  return String(text)
    .slice(0, 4096)
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, `Bearer ${REDACTED}`)
    .replace(/(https?:\/\/)([^\s/@]+):([^\s/@]+)@/gi, `$1${REDACTED}:${REDACTED}@`)
    .replace(/((?:"?[\w-]*(?:key|token|secret|password|passwd|credential|authorization|cookie)[\w-]*"?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}\]]+))/gi,
      (_match, prefix) => `${prefix.replace(/[:=]\s*[^\s,;}\]]+$/, `: ${REDACTED}`)}`)
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|AIza[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g, REDACTED)
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, REDACTED)
    .replace(/https?:\/\/[^\s<>"']+/gi, "[REDACTED URL]")
    .replace(/[A-Z]:\\[^\s<>"';,]+/g, "[REDACTED PATH]")
    .replace(/(?:file:\/\/)?\/(?:root|home|tmp|var|etc|opt|usr|app|workspace|private|Users|mnt|srv|proc|run|data|dev)(?:\/[^\s<>"';,]*)?/g, "[REDACTED PATH]")
    .replace(/[\r\n\0-\x1f\x7f]/g, " ")
    .trim();
}

/**
 * Produce a bounded, credential-redacted message for an authenticated admin
 * response. Non-Error throws and empty messages get a stable neutral fallback.
 */
export function adminErrorMessage(error, fallback = "The operation failed") {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (!raw) return fallback;
  return redactDiagnostic(raw).slice(0, MAX_LENGTH) || fallback;
}
