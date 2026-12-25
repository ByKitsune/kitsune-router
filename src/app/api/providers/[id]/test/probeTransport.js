import { MODEL_CATALOG_MAX_BYTES } from "open-sse/config/modelCatalog.js";
import { unmarkedManagedRelayDenials } from "open-sse/config/managedRelay.js";
import { hasAccountProxyPolicy, isAccountRoutingFailure } from "open-sse/utils/accountTransport.js";
import { getEnvProxyUrl, proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { normalizeProviderNodeBaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import { isAnthropicCompatibleProvider } from "@/shared/constants/providers";
import { fetchPublic, fetchTrustedLocal } from "@/shared/utils/ssrfGuard.js";
import { isLocalRequest } from "@/dashboardGuard";
import { discardProbe, readProbeJson, timedOut, waitForProbe } from "@/lib/network/probeResponse.js";

const METADATA_BYTES = 512 * 1024;
const DENIAL_BYTES = 64 * 1024;
const DENIAL_TIMEOUT_MS = 2_000;
const NO_REDIRECTS = { maxRedirects: 0 };

export function inconclusive(error, statusCode = 502) {
  return { valid: false, inconclusive: true, statusCode, error };
}

export function probeFailure(error, signal) {
  if (error?.code === "STALE_CONNECTION_WRITE") return inconclusive("Connection changed during verification. Test it again.", 409);
  if (signal?.aborted || timedOut(error)) return inconclusive("Connection test timed out", 504);
  if (isAccountRoutingFailure(error)) return inconclusive("The configured proxy could not safely complete the connection test.", 503);
  if (error?.message?.startsWith("Blocked URL:")) return inconclusive("Connection test URL or redirect not allowed.", 400);
  return inconclusive("Could not complete the connection test.");
}

export function httpFailure(status, oauth = false) {
  if (status === 401) return { valid: false, statusCode: status, error: oauth ? "Token invalid or revoked" : "Invalid API key" };
  if (status === 403) return { valid: false, statusCode: status, error: "Access denied (HTTP 403)" };
  return inconclusive(`Could not verify credentials (HTTP ${status})`, status >= 400 ? status : 502);
}

// Only fixed publisher endpoints can use a proxy. User-configurable hosts must
// use a pinned DNS snapshot; a URL-rewriting relay or remote DNS loses that pin.
export async function fetchProbe(url, init, { signal, proxy, request }, custom = false) {
  signal.throwIfAborted();
  if (proxy?.source === "error" || (proxy?.connectionProxyEnabled && !proxy.connectionProxyUrl)) {
    throw new Error("[ProxyFetch] Missing configured proxy");
  }
  const options = { method: "GET", ...init, redirect: "error", cache: "no-store", signal };
  const routed = hasAccountProxyPolicy(proxy) || getEnvProxyUrl(url);
  if (custom && routed) throw new Error("[ProxyFetch] Cannot pin a custom destination through a proxy");
  const response = await waitForProbe(() => {
    if (routed) return proxyAwareFetch(url, options, proxy);
    const fetcher = custom && request && isLocalRequest(request) ? fetchTrustedLocal : fetchPublic;
    return fetcher(url, options, NO_REDIRECTS);
  }, signal);
  if (response.redirected || unmarkedManagedRelayDenials.has(response)) {
    discardProbe(response);
    throw new Error("[ProxyFetch] Unverified provider response");
  }
  return response;
}

export async function readMetadata(response, signal, catalog = false) {
  if (response.status !== 200 && response.status !== 403 && response.status !== 401 && response.status !== 402) {
    discardProbe(response);
    return null;
  }
  const limit = response.ok ? (catalog ? MODEL_CATALOG_MAX_BYTES : METADATA_BYTES) : DENIAL_BYTES;
  const readSignal = response.ok ? signal : AbortSignal.any([signal, AbortSignal.timeout(DENIAL_TIMEOUT_MS)]);
  try {
    return await readProbeJson(response, readSignal, limit);
  } catch (error) {
    signal.throwIfAborted();
    if (response.ok && timedOut(error)) throw error;
    // An unreadable diagnostic cannot turn an HTTP rejection into a success,
    // nor can it establish a typed restriction or revoke other credentials.
    return null;
  }
}

export function catalogRows(body) {
  if (body?.error || body?.success === false || Number(body?.code) >= 400 || Number(body?.status) >= 400
    || (body?.base_resp?.status_code != null && body.base_resp.status_code !== 0)) return null;
  const rows = Array.isArray(body) ? body : body?.data ?? body?.models ?? body?.results;
  if (!Array.isArray(rows)) return null;
  for (const row of rows) {
    const id = typeof row === "string" ? row : row?.id || row?.name;
    if (typeof id !== "string" || !id.trim() || row?.error) return null;
  }
  return rows;
}

export async function compatibleCatalog(connection, context) {
  const anthropic = isAnthropicCompatibleProvider(connection.provider);
  const base = normalizeProviderNodeBaseUrl(connection.providerSpecificData?.baseUrl, anthropic ? "/messages" : "");
  if (!base) return inconclusive(PROVIDER_NODE_URL_ERROR, 400);
  if (typeof connection.apiKey !== "string" || !connection.apiKey.trim() || /[\r\n]/.test(connection.apiKey)) {
    return { valid: false, error: "Missing or invalid API key", statusCode: 401 };
  }
  const headers = { Authorization: `Bearer ${connection.apiKey}`, Accept: "application/json" };
  if (anthropic) {
    headers["x-api-key"] = connection.apiKey;
    headers["anthropic-version"] = "2023-06-01";
  }
  const response = await fetchProbe(`${base}/models`, { headers }, context, true);
  if (response.status !== 200) {
    discardProbe(response);
    return httpFailure(response.status);
  }
  const rows = catalogRows(await readMetadata(response, context.signal, true));
  return rows ? { valid: true, error: null, rows } : inconclusive("Invalid provider catalog response.");
}
