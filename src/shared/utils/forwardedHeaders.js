import { isSensitiveLogKey } from "open-sse/utils/logSanitizer.js";

const HOP_HEADERS = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "te",
  "trailer", "transfer-encoding", "upgrade", "set-cookie", "set-cookie2"]);
const REWRITTEN_HEADERS = new Set(["content-length", "content-encoding", "content-range", "content-md5",
  "content-disposition", "etag", "digest", "content-digest", "repr-digest"]);

// A Connection field may nominate arbitrary, case-insensitive header names.
// Do not retain validators or framing for a representation we replaced.
export function filteredHeaders(source, { allow, rewritten = false } = {}) {
  const nominated = source.get("connection");
  const excluded = nominated ? new Set(nominated.toLowerCase().split(",").map(name => name.trim())) : null;
  const headers = new Headers();
  for (const [name, value] of source) {
    if ((allow && !allow.has(name)) || HOP_HEADERS.has(name) || excluded?.has(name) ||
      (rewritten && REWRITTEN_HEADERS.has(name)) || isSensitiveLogKey(name)) continue;
    headers.append(name, value);
  }
  return headers;
}
