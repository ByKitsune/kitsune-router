// Web Fetch: a single guarded POST for the selected account and target.
import { fetchPublic } from "../../../src/shared/utils/ssrfGuard.js";
import { getAccountRoutingPolicy, hasAccountProxyPolicy } from "../../utils/accountTransport.js";
import { DEFAULT_WEB_FETCH_FORMAT, getWebFetchFormatError } from "../../config/webFetchFormats.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { classifyProviderAccess } from "../../services/providerAccess.js";
import { failedWebEnvelope, limitWebText, publicWebUrl, readWebBody, readWebError } from "./webContent.js";

const DEFAULT_TIMEOUT_MS = 15000;

function terminal(status, error) {
  return { success: false, status, error, localFailure: true, errorScope: "request" };
}

/** Guarded fetch cannot delegate DNS validation to an account proxy. */
export function getFetchAccountTransportFailure(credentials, proxyOptions = null) {
  if (!hasAccountProxyPolicy(getAccountRoutingPolicy(credentials)) &&
      !(proxyOptions && hasAccountProxyPolicy(getAccountRoutingPolicy(null, proxyOptions)))) return null;
  return terminal(502, "[ProxyFetch] Configured account proxy cannot preserve guarded WebFetch URL safety; this fetch transport is unavailable for that account.");
}

function parseJinaTitle(text) {
  const metadataTitle = text.match(/^[ \t]*Title:[ \t]*(.+)$/mi);
  if (metadataTitle) return metadataTitle[1].trim();
  return text.match(/^[ \t]*#[ \t]+(.+)$/m)?.[1].trim() || null;
}

function buildRequest(provider, config, url, format, apiKey, maxCharacters) {
  const endpoint = PROVIDER_MEDIA[provider]?.fetchConfig?.baseUrl;
  const headers = { "content-type": "application/json" };
  if (apiKey) {
    if (provider === "exa") headers["x-api-key"] = apiKey;
    else headers.authorization = `Bearer ${apiKey}`;
  }
  switch (provider) {
    case "jina-reader":
      headers["x-return-format"] = format;
      return { endpoint, headers, body: { url } };
    case "firecrawl":
      return { endpoint, headers, body: { url, formats: [format] } };
    case "tavily":
      return { endpoint, headers, body: { urls: [url], extract_depth: "basic", format } };
    case "exa": {
      // /contents defaults to the page text. Request Markdown links explicitly
      // for the Markdown representation; never treat lightweight tags as HTML.
      const text = {};
      if (format === "markdown") text.linkStyle = "full";
      if (maxCharacters > 0) text.maxCharacters = Math.min(maxCharacters, 5_000_000);
      return { endpoint, headers, body: { urls: [url], text: Object.keys(text).length ? text : true } };
    }
    case "ollama":
      return { endpoint: config?.baseUrl ?? endpoint, headers, body: { url } };
    default:
      return null;
  }
}

// Match echoed request identifiers, not a crawler's final redirect URL.
// Browsers never send a fragment to the origin.
function sameTarget(echo, target) {
  if (echo == null) return true;
  if (!publicWebUrl(echo)) return false;
  const original = new URL(target);
  const reported = new URL(echo);
  original.hash = reported.hash = "";
  return original.href === reported.href;
}

// Each extraction request contains exactly one URL. Neither a failed URL
// inside a 200 nor a malformed success document is a reason to bill a second
// account or to record success against the first one.
function extractDocument(provider, format, body, contentType, url) {
  if (provider === "jina-reader") {
    if (!body || (contentType && !["text/plain", `text/${format}`].includes(contentType))) return null;
    return { title: parseJinaTitle(body), text: body };
  }
  // Ollama may label the JSON envelope with the fetched page's MIME type.
  // Read the envelope once, independent of that header.
  const data = JSON.parse(body);
  const denial = classifyProviderAccess(provider, 200, data);
  if (denial) return { denial };
  if (failedWebEnvelope(data)) return null;
  switch (provider) {
    case "firecrawl":
      if (data?.success !== true || !sameTarget(data.data?.metadata?.sourceURL, url)) return null;
      if (data.data?.metadata?.statusCode >= 400) return { targetFailed: true };
      return { title: data.data?.metadata?.title, text: data.data?.[format], credits: data.data?.metadata?.creditsUsed };
    case "tavily":
      if (data?.failed_results != null && !Array.isArray(data.failed_results)) return null;
      if (data?.failed_results?.length) return { targetFailed: true };
      if (!Array.isArray(data?.results) || data.results.length !== 1) return null;
      if (!sameTarget(data.results[0]?.url, url)) return null;
      return { title: data.results[0]?.title, text: data.results[0]?.raw_content, credits: data.usage?.credits };
    case "exa":
      if (data?.statuses != null) {
        if (!Array.isArray(data.statuses) || data.statuses.length !== 1) return null;
        if (!sameTarget(data.statuses[0]?.id, url)) return null;
        if (data.statuses[0]?.status === "error") return { targetFailed: true };
        if (data.statuses[0]?.status !== "success") return null;
      }
      if (!Array.isArray(data?.results) || data.results.length !== 1) return null;
      if (data.statuses?.[0]?.id == null && !sameTarget(data.results[0]?.url, url)) return null;
      return { title: data.results[0]?.title, text: data.results[0]?.text, cost: data.costDollars?.total };
    case "ollama":
      if (typeof data?.content !== "string" || !/\S/.test(data.content)) return null;
      return { title: data.title, text: data.content, links: data.links };
  }
}

export async function handleFetchCore({ url, format, maxCharacters, provider, providerConfig, credentials, log, signal, proxyOptions = null }) {
  if (signal?.aborted) return terminal(499, "Client closed request");
  if (!publicWebUrl(url)) return terminal(400, "A public HTTP(S) URL without credentials is required");
  if (!provider) return terminal(400, "provider is required");
  if (maxCharacters !== undefined && (!Number.isSafeInteger(maxCharacters) || maxCharacters < 0)) {
    return terminal(400, "max_characters must be a nonnegative integer");
  }
  const formatError = getWebFetchFormatError(provider, format);
  if (formatError) return terminal(400, formatError);
  const routingFailure = getFetchAccountTransportFailure(credentials, proxyOptions);
  if (routingFailure) return routingFailure;

  const fmt = format ?? DEFAULT_WEB_FETCH_FORMAT;
  const timeoutMs = providerConfig?.timeoutMs || DEFAULT_TIMEOUT_MS;
  const apiKey = credentials?.apiKey || credentials?.key || credentials?.token;
  const wire = buildRequest(provider, providerConfig, url, fmt, apiKey, maxCharacters);
  if (!wire) return terminal(400, "Unsupported web fetch provider");
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try {
    const response = await fetchPublic(wire.endpoint, {
      method: "POST", headers: wire.headers, body: JSON.stringify(wire.body), signal: requestSignal,
    }, { maxRedirects: 0 });
    const upstreamMs = Date.now() - startedAt;
    if (!response.ok) {
      const failure = await readWebError(response, provider, requestSignal);
      return { ...failure, error: failure.localFailure ? "Web extraction request rejected" : failure.diagnostics.message };
    }
    const body = await readWebBody(response, requestSignal, timeoutMs);
    const contentType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    const document = extractDocument(provider, fmt, body, contentType, url);
    if (document?.denial) return { ...terminal(document.denial.status, document.denial.message), diagnostics: document.denial };
    if (document?.targetFailed) return terminal(422, "The target page could not be extracted");
    if (typeof document?.text !== "string") return terminal(502, "Invalid web extraction response");
    const text = limitWebText(document.text, maxCharacters);
    return {
      success: true,
      data: {
        provider, url, title: typeof document.title === "string" ? document.title : null,
        content: { format: fmt, text, length: text.length },
        metadata: { author: null, published_at: null, language: null },
        ...(Array.isArray(document.links) ? { links: document.links.filter(publicWebUrl) } : {}),
        usage: {
          fetch_cost_usd: Number.isFinite(document.cost) && document.cost >= 0 ? document.cost : providerConfig?.costPerQuery ?? null,
          ...(Number.isFinite(document.credits) && document.credits >= 0 && { provider_credits_used: document.credits }),
        },
        metrics: { response_time_ms: Date.now() - startedAt, upstream_latency_ms: upstreamMs },
      },
    };
  } catch (err) {
    if (signal?.aborted) return terminal(499, "Client closed request");
    if (controller.signal.aborted || err?.code === "media_body_timeout") return terminal(504, "Upstream timeout");
    const error = err?.message?.startsWith("Blocked URL:") ? err.message : "Web extraction unavailable or invalid upstream response";
    log?.error?.("FETCH", error);
    return terminal(502, error);
  } finally {
    clearTimeout(timer);
  }
}
