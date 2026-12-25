import { readModelCatalogResponse } from "open-sse/utils/modelCatalog.js";
import { readOAuthGrantBody } from "open-sse/utils/oauthDiagnostics.js";
import { validToken } from "open-sse/services/tokenRefresh/grant.js";

const XAI_DISCOVERY_MAX_BYTES = 64 * 1024;

export function validateXaiOAuthEndpoint(rawUrl, field) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) throw new Error(`xai discovery ${field} is empty`);
  let url;
  try { url = new URL(rawUrl.trim()); } catch { throw new Error(`xai discovery ${field} is invalid`); }
  if (url.protocol !== "https:") throw new Error(`xai discovery ${field} must use https`);
  if (url.hostname !== "x.ai" && !url.hostname.endsWith(".x.ai")) {
    throw new Error(`xai discovery ${field} is not on x.ai`);
  }
  if (url.username || url.password || url.port || rawUrl.includes("#")) {
    throw new Error(`xai discovery ${field} must not contain URL credentials, a custom port or a fragment`);
  }
  return url.href;
}

export function buildXaiAuthorizeUrl(endpoint, params) {
  const url = new URL(validateXaiOAuthEndpoint(endpoint, "authorization_endpoint"));
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  url.search = url.searchParams.toString().replace(/\+/g, "%20");
  return url.href;
}

export async function requestXaiDiscovery(fetcher, config, signal, proxyOptions) {
  const response = await fetcher(config.discoveryUrl, {
    headers: { Accept: "application/json" }, signal, redirect: "error", cache: "no-store",
  }, proxyOptions);
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    return null;
  }
  const data = await readModelCatalogResponse(response, signal, { remaining: XAI_DISCOVERY_MAX_BYTES });
  if (data?.issuer !== config.issuer) throw new Error("xai discovery issuer mismatch");
  return Object.freeze({
    authorizeUrl: validateXaiOAuthEndpoint(data.authorization_endpoint, "authorization_endpoint"),
    tokenUrl: validateXaiOAuthEndpoint(data.token_endpoint, "token_endpoint"),
  });
}

export async function readXaiTokenResponse(response, signal) {
  try {
    const data = await readOAuthGrantBody(response, signal);
    if (data.error == null && data.error_code == null && validToken(data.access_token)
      && (data.refresh_token == null || validToken(data.refresh_token))
      && (data.token_type === undefined || (typeof data.token_type === "string" && data.token_type.toLowerCase() === "bearer"))) return data;
  } catch {
    signal.throwIfAborted();
  }
  throw new Error("Invalid xAI token endpoint response");
}
