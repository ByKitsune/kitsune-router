// Read identity from each request so concurrent sessions stay independent.
export function readNativeOpenCodeHeaders(rawHeaders) {
  const native = {};
  const entries = typeof rawHeaders?.entries === "function" ? rawHeaders.entries() : Object.entries(rawHeaders || {});
  for (const [key, value] of entries) {
    if (typeof value !== "string" || value.length > 512 || /[^\x20-\x7e]/.test(value) || !value.trim()) continue;
    const name = key.toLowerCase();
    if (NATIVE_HEADERS.has(name)) native[name] = value.trim();
  }
  return /^opencode\/[^\s]+(?:\s|$)/i.test(native["user-agent"] || "") ? native : null;
}

const NATIVE_HEADERS = new Set([
  "user-agent", "x-opencode-client", "x-opencode-request", "x-opencode-project", "x-opencode-session",
  "x-opencode-session-id", "x-opencode-parent-session-id", "x-parent-session-id",
]);
