import { MODEL_CATALOG_MAX_BYTES } from "open-sse/config/modelCatalog.js";
import { unmarkedManagedRelayDenials } from "open-sse/config/managedRelay.js";
import { hasAccountProxyPolicy, isAccountRoutingFailure } from "open-sse/utils/accountTransport.js";
import { getEnvProxyUrl, proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { normalizeProviderNodeBaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import { ANTHROPIC_API_VERSION } from "open-sse/providers/shared.js";
import { resolveOpenAICompatibleApiType } from "open-sse/services/provider.js";
import { isAnthropicCompatibleProvider, isCustomEmbeddingProvider } from "@/shared/constants/providerNodeTypes.js";
import { fetchPublic, fetchTrustedLocal } from "@/shared/utils/ssrfGuard.js";
import { isLocalRequest } from "@/dashboardGuard";
import { discardProbe, readProbeJson, timedOut, waitForProbe } from "@/lib/network/probeResponse.js";

const METADATA_BYTES = 512 * 1024;
const DENIAL_BYTES = 64 * 1024;
const DENIAL_TIMEOUT_MS = 2_000;
const NO_REDIRECTS = { maxRedirects: 0 };
const NETWORK_ERRORS = new Map([
  ["ECONNREFUSED", ["probe_unreachable", "Connection refused. Check the provider host and port."]],
  ["ENOTFOUND", ["probe_dns", "DNS lookup failed. Check the provider hostname."]],
  ["EAI_AGAIN", ["probe_dns", "DNS lookup failed. Check the provider hostname."]],
  ["CERT_HAS_EXPIRED", ["probe_tls", "The provider's TLS certificate has expired."]],
  ["ERR_TLS_CERT_ALTNAME_INVALID", ["probe_tls", "The TLS certificate does not match the provider hostname."]],
  ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", ["probe_tls", "The provider's TLS certificate could not be verified."]],
  ["SELF_SIGNED_CERT_IN_CHAIN", ["probe_tls", "The provider's TLS certificate could not be verified."]],
  ["ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION", ["probe_tls", "The provider rejected the TLS protocol version. Check the HTTPS endpoint."]],
  ["ERR_SSL_WRONG_VERSION_NUMBER", ["probe_tls", "TLS negotiation failed. Check the provider URL scheme and port."]],
]);

export function inconclusive(error, statusCode = 502) {
  return { valid: false, inconclusive: true, statusCode, error };
}

export function probeFailure(error, signal) {
  if (error?.code === "STALE_CONNECTION_WRITE") return inconclusive("Connection changed during verification. Test it again.", 409);
  if (signal?.aborted || timedOut(error)) return inconclusive("Connection test timed out", 504);
  if (isAccountRoutingFailure(error)) return { ...inconclusive("The configured proxy could not safely complete the connection test.", 503), code: "probe_proxy" };
  if (error?.message?.startsWith("Blocked URL:")) return { ...inconclusive("Connection test URL or redirect not allowed.", 400), code: "probe_destination" };
  const detail = NETWORK_ERRORS.get(error?.cause?.code ?? error?.code);
  if (detail) return { ...inconclusive(detail[1]), code: detail[0] };
  return inconclusive("Could not complete the connection test.");
}

export function httpFailure(status, oauth = false) {
  if (status === 401) return { valid: false, statusCode: status, error: oauth ? "Token invalid or revoked" : "Invalid API key" };
  if (status === 403) return oauth ? { valid: false, statusCode: status, error: "Access denied (HTTP 403)" }
    : inconclusive("Access to the check was denied (HTTP 403). Inference access is unknown.", 403);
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

export function catalogModelId(row) {
  return typeof row === "string" ? row : row?.id ?? row?.name;
}

// An upstream can narrow a local selection, never authorize a new route.
export function catalogModelAvailable(row) {
  return row?.disabled !== true && row?.enabled !== false && row?.enable !== false
    && row?.active !== false && row?.available !== false && row?.deprecated !== true;
}

export function catalogRows(body) {
  if (body?.error || body?.type === "error" || body?.success === false || Number(body?.code) >= 400 || Number(body?.status) >= 400
    || ["error", "failed", "cancelled", "incomplete"].includes(body?.status)
    || (body?.base_resp?.status_code != null && body.base_resp.status_code !== 0)) return null;
  const rows = Array.isArray(body) ? body : body?.data ?? body?.models ?? body?.results;
  if (!Array.isArray(rows)) return null;
  for (const row of rows) {
    const id = catalogModelId(row);
    if (typeof id !== "string" || !id || id !== id.trim() || /\p{Cc}/u.test(id) || row?.error) return null;
  }
  return rows;
}

export async function compatibleCatalog(connection, context) {
  const anthropic = isAnthropicCompatibleProvider(connection.provider);
  const endpoint = anthropic ? "/messages" : isCustomEmbeddingProvider(connection.provider) ? "/embeddings"
    : resolveOpenAICompatibleApiType(connection.provider, connection) === "responses" ? "/responses" : "/chat/completions";
  const base = normalizeProviderNodeBaseUrl(connection.providerSpecificData?.baseUrl, endpoint);
  if (!base) return inconclusive(PROVIDER_NODE_URL_ERROR, 400);
  if (!validProbeKey(connection.apiKey)) {
    return { valid: false, error: "Missing or invalid API key", statusCode: 401 };
  }
  const headers = { Authorization: `Bearer ${connection.apiKey}`, Accept: "application/json" };
  if (anthropic) {
    headers["x-api-key"] = connection.apiKey;
    headers["anthropic-version"] = ANTHROPIC_API_VERSION;
  }
  const response = await fetchProbe(`${base}/models`, { headers }, context, true);
  if (response.status !== 200) {
    discardProbe(response);
    return httpFailure(response.status);
  }
  const rows = catalogRows(await readMetadata(response, context.signal, true));
  return rows ? { valid: true, error: null, rows } : inconclusive("Invalid provider catalog response.");
}

export function validProbeKey(value) {
  return typeof value === "string" && !!value && value === value.trim() && !/[^\x20-\x7e]/.test(value);
}
