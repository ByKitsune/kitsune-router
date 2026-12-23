import { PROVIDERS } from "open-sse/config/providers.js";
import { MODEL_CATALOG_TIMEOUT_MS } from "open-sse/config/modelCatalog.js";
import { discardAccountResponse, hasAccountProxyPolicy } from "open-sse/utils/accountTransport.js";
import { getEnvProxyUrl, proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { fetchPublic } from "@/shared/utils/ssrfGuard.js";

// The list response can contain private transcript metadata. The HTTP status
// is sufficient: never decode, retain or log the body, even on a failed probe.
export async function validateAssemblyAiKey(apiKey, proxy, callerSignal) {
  if (typeof apiKey !== "string" || !apiKey.trim() || /[\r\n]/.test(apiKey)) {
    return { valid: false, error: "Invalid API key" };
  }
  const deadline = AbortSignal.timeout(MODEL_CATALOG_TIMEOUT_MS);
  const signal = callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline;
  const url = PROVIDERS.assemblyai.validateUrl;
  const init = {
    method: "GET", redirect: "error", cache: "no-store", signal,
    headers: { Authorization: apiKey, Accept: "application/json" },
  };
  try {
    signal.throwIfAborted();
    const response = hasAccountProxyPolicy(proxy) || getEnvProxyUrl(url)
      ? await proxyAwareFetch(url, init, proxy)
      : await fetchPublic(url, init, { maxRedirects: 0 });
    discardAccountResponse(response);
    signal.throwIfAborted();
    if (response.status === 200) return { valid: true, error: null };
    if (response.status === 401 || response.status === 403) return { valid: false, error: "Invalid API key" };
    const error = response.status === 429 ? "AssemblyAI rate limited the connection test."
      : `AssemblyAI connection test returned HTTP ${response.status}.`;
    return { valid: false, inconclusive: true, error };
  } catch {
    return { valid: false, inconclusive: true, error: signal.aborted
      ? "AssemblyAI connection test timed out or was cancelled."
      : "Could not reach AssemblyAI to check the API key." };
  }
}
