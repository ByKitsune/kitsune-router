export const PROVIDER_NODE_URL_ERROR =
  "Base URL must be an absolute HTTP(S) URL without credentials, a query, or a fragment";

export function normalizeProviderNodeBaseUrl(value, endpointSuffix = "") {
  if (typeof value !== "string") return null;
  const base = value.trim();
  if (!/^https?:\/\//i.test(base) || /[?#]/.test(base)) return null;
  let url;
  try { url = new URL(base); } catch { return null; }
  if (url.username || url.password) return null;
  let path = url.pathname.replace(/\/+$/, "");
  if (endpointSuffix && path.endsWith(endpointSuffix)) path = path.slice(0, -endpointSuffix.length);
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

export function providerNodeEndpoint(baseUrl, endpoint, endpointSuffix = "") {
  const base = normalizeProviderNodeBaseUrl(baseUrl, endpointSuffix);
  if (!base) throw new Error(`[ProxyFetch] ${PROVIDER_NODE_URL_ERROR}`);
  return base + endpoint;
}
