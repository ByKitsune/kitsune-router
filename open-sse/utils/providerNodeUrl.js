export const PROVIDER_NODE_URL_ERROR =
  "Base URL must be an absolute HTTP(S) API base or a matching endpoint, without credentials, a query, or a fragment";

const NODE_ENDPOINT = /\/(?:chat\/+completions|responses|messages|embeddings|models)$/;

export function normalizeProviderNodeBaseUrl(value, endpointSuffix = "") {
  if (typeof value !== "string" || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)) return null;
  const base = value.trim();
  // Check the original spelling before URL can consume an empty authority,
  // backslashes, empty userinfo or dot segments and silently change the route.
  const parts = /^https?:\/\/([^/]+)(\/.*)?$/i.exec(base);
  if (!parts || /[\\?#\s]/.test(base) || /[@%]|:$/.test(parts[1])) return null;
  const rawPath = parts[2] || "";
  let url;
  try {
    const decoded = rawPath.includes("%") ? decodeURIComponent(rawPath) : rawPath;
    if (/%2f/i.test(rawPath) || /[\\?#\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|%[\da-f]{2}|(?:^|\/)\.{1,2}(?:\/|$)/iu.test(decoded)) return null;
    url = new URL(base);
  } catch { return null; }
  if (url.username || url.password || url.port === "0") return null;
  let path = url.pathname.replace(/\/+$/, "");
  if (endpointSuffix && NODE_ENDPOINT.exec(endpointSuffix)?.[0] === endpointSuffix) {
    const terminal = NODE_ENDPOINT.exec(path)?.[0];
    if (terminal) {
      // Tolerate redundant separators in a pasted Chat endpoint only.
      // The spelling of the reverse proxy's own path is not ours to change.
      if (terminal !== "/models" && terminal.replace(/\/{2,}/g, "/") !== endpointSuffix) return null;
      path = path.slice(0, -terminal.length).replace(/\/+$/, "");
      if (NODE_ENDPOINT.test(path)) return null;
    }
  } else if (endpointSuffix && path.endsWith(endpointSuffix)) {
    path = path.slice(0, -endpointSuffix.length).replace(/\/+$/, "");
  }
  return url.origin + path;
}

export function normalizeV1BaseUrl(value) {
  const base = normalizeProviderNodeBaseUrl(value, "/v1");
  return base ? base + "/v1" : null;
}

// Claude Code appends /v1/messages to its configured gateway base.
export function normalizeClaudeCodeBaseUrl(value) {
  const base = normalizeProviderNodeBaseUrl(value);
  if (!base) return null;
  const url = new URL(base);
  const prefix = url.pathname.replace(/\/v1(?:\/messages)?$/, "").replace(/\/$/, "");
  return url.origin + prefix;
}

export function providerNodeEndpoint(baseUrl, endpoint) {
  const base = normalizeProviderNodeBaseUrl(baseUrl, endpoint);
  if (!base) throw Object.assign(new Error(`[ProxyFetch] ${PROVIDER_NODE_URL_ERROR}`), { isConfigError: true });
  return base + endpoint;
}
