import { PROVIDERS } from "open-sse/config/providers.js";
import { MODEL_CATALOG_TIMEOUT_MS } from "open-sse/config/modelCatalog.js";
import { discardAccountResponse, hasAccountProxyPolicy } from "open-sse/utils/accountTransport.js";
import { getEnvProxyUrl, proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { fetchPublic } from "@/shared/utils/ssrfGuard.js";

const PROBES = {
  assemblyai: { name: "AssemblyAI", url: PROVIDERS.assemblyai.validateUrl, header: "Authorization", prefix: "" },
  // The ElevenLabs model list is public. Only a protected read verifies access.
  // https://elevenlabs.io/docs/api-reference/user/get
  elevenlabs: { name: "ElevenLabs", url: "https://api.elevenlabs.io/v1/user", header: "xi-api-key", prefix: "" },
  // https://developers.deepgram.com/reference/manage/projects/list
  deepgram: { name: "Deepgram", url: "https://api.deepgram.com/v1/projects", header: "Authorization", prefix: "Token " },
};

// Read-only access is distinct from permission to run inference. These bodies
// can contain private user, project and transcript data. Never read or log them.
export async function validateAudioKey(provider, apiKey, proxy, callerSignal) {
  const { name, url, header, prefix } = PROBES[provider];
  if (typeof apiKey !== "string" || !apiKey.trim() || /[\r\n]/.test(apiKey)) {
    return { valid: false, error: "Invalid API key" };
  }
  const deadline = AbortSignal.timeout(MODEL_CATALOG_TIMEOUT_MS);
  const signal = callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline;
  const init = {
    method: "GET", redirect: "error", cache: "no-store", signal,
    headers: { [header]: `${prefix}${apiKey}`, Accept: "application/json" },
  };
  try {
    signal.throwIfAborted();
    const response = hasAccountProxyPolicy(proxy) || getEnvProxyUrl(url)
      ? await proxyAwareFetch(url, init, proxy)
      : await fetchPublic(url, init, { maxRedirects: 0 });
    discardAccountResponse(response);
    signal.throwIfAborted();
    if (response.status === 200) return { valid: true, error: null };
    if (response.status === 401) return { valid: false, error: "Invalid API key" };
    const error = response.status === 403 ? `${name} denied read access to the connection test. Inference access is unknown.`
      : response.status === 429 ? `${name} rate limited the connection test.`
        : `${name} connection test returned HTTP ${response.status}.`;
    return { valid: false, inconclusive: true, error };
  } catch {
    return { valid: false, inconclusive: true, error: signal.aborted
      ? `${name} connection test timed out or was cancelled.`
      : `Could not reach ${name} to check the API key.` };
  }
}
