/**
 * Search Dispatcher — routes /v1/search requests to dedicated search APIs
 * or chat-based LLM search wrappers, with retry-friendly error envelope.
 *
 * Dependency map:
 *   provider.searchConfig    → dedicated search API (callers + normalizers)
 *   provider.searchViaChat   → wrap chat-completions (chatSearch.js)
 */

import { buildSearchRequest } from "./callers.js";
import { normalizeSearchResponse } from "./normalizers.js";
import { handleChatSearch } from "./chatSearch.js";
import { fetchPublic, fetchTrustedLocal } from "../../../src/shared/utils/ssrfGuard.js";
import { getAccountRoutingPolicy, hasAccountProxyPolicy } from "../../utils/accountTransport.js";
import { resolveConnectionProxyUrl } from "../../utils/proxyFetch.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { classifyProviderAccess } from "../../services/providerAccess.js";
import { classifyAvailabilityError } from "../../services/accountFallback.js";
import { readWebBody, readWebError, webErrorResponse } from "../fetch/webContent.js";
import { searchOptionError } from "./options.js";

const GLOBAL_TIMEOUT_MS = 15000;

const CONTROL_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

/** Normalize and validate query string. */
function sanitizeQuery(query) {
  if (typeof query !== "string" || CONTROL_CHAR_RE.test(query)) return { error: "Invalid search query" };
  const clean = query.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!clean) return { error: "Query is empty after normalization" };
  return { clean };
}

// Strip non-ASCII chars from header values (HTTP headers must be ByteString).
function sanitizeHeaders(headers) {
  if (!headers) return headers;
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = typeof v === "string" ? v.replace(/[^\x00-\xFF]/g, "").trim() : v;
  }
  return out;
}

/** Build a JSON Response wrapper used by the auth layer. */
function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
  });
}

/** Wrap an error result with a Response object so the auth wrapper can return it directly. */
function errorResult(status, error, errorScope, localFailure = false, diagnostics) {
  const result = {
    success: false,
    status,
    error,
    ...(errorScope ? { errorScope } : {}),
    ...(localFailure ? { localFailure: true } : {}),
    ...(diagnostics ? { diagnostics } : {}),
  };
  result.response = webErrorResponse(result);
  return result;
}

// Only an explicit, non-strict account exclusion for the fixed public API
// host authorizes direct pinned transport. Never infer an exclusion from a
// missing pool URL, a relay or an endpoint supplied by the client/account.
function excludedStaticEndpoint(credentials, policy, config, providerId) {
  const endpoint = PROVIDER_MEDIA[providerId]?.searchConfig?.baseUrl;
  if (!endpoint || endpoint !== config.baseUrl || config.authType !== "apikey" ||
      credentials?.providerSpecificData?.baseUrl || !(credentials?.apiKey || credentials?.accessToken) ||
      policy.strictProxy || policy.vercelRelayUrl || typeof policy.connectionNoProxy !== "string" ||
      !policy.connectionNoProxy.trim() || resolveConnectionProxyUrl(endpoint, policy)) return false;
  // An unresolved/invalid pool must not be mistaken for a host exclusion.
  const proxy = URL.parse(resolveConnectionProxyUrl(endpoint, { ...policy, connectionNoProxy: "" }));
  return !!proxy?.hostname && ["http:", "https:", "socks5:", "socks5h:"].includes(proxy.protocol);
}

export function getSearchAccountTransportFailure(credentials, providerConfig, proxyOptions = null, providerId) {
  if (!providerConfig) return null;
  const policy = getAccountRoutingPolicy(credentials);
  if (!(proxyOptions && hasAccountProxyPolicy(getAccountRoutingPolicy(null, proxyOptions))) &&
      (!hasAccountProxyPolicy(policy) || excludedStaticEndpoint(credentials, policy, providerConfig, providerId))) return null;
  return errorResult(502, "[ProxyFetch] Guarded search requires pinned DNS. The configured proxy or relay cannot provide it; no request was sent.", "request", true);
}

/** Wrap a success payload. */
function successResult(data) {
  return { success: true, data, response: jsonResponse(data, 200) };
}

/**
 * Run a single dedicated search provider attempt.
 * @returns {Promise<{success:boolean, status?:number, error?:string, data?:object}>}
 */
async function tryDedicatedProvider({ provider, providerConfig, body, credentials, log, signal, trustedLocal }) {
  const startTime = Date.now();
  const token = credentials?.apiKey || credentials?.accessToken || undefined;

  if (providerConfig.authType !== "none" && !token) {
    return { success: false, status: 401, error: `No credentials for provider: ${provider.id}` };
  }

  const params = {
    query: body.query,
    searchType: body.search_type || (providerConfig.searchTypes?.[0] || "web"),
    maxResults: Math.min(body.max_results || providerConfig.defaultMaxResults || 5, providerConfig.maxMaxResults || 100),
    token,
    country: body.country,
    language: body.language,
    timeRange: body.time_range,
    offset: body.offset,
    domainFilter: body.domain_filter,
    contentOptions: body.content_options,
    providerOptions: body.provider_options,
    providerSpecificData: credentials?.providerSpecificData
  };

  let url, init;
  try {
    const request = buildSearchRequest({ ...providerConfig, id: provider.id }, params);
    ({ url, init } = request);
    if (request.rpcId) params.rpcId = request.rpcId;
  } catch (err) {
    return { success: false, status: 400, localFailure: true, error: err?.message || "Invalid search request" };
  }

  const timeout = Math.min(providerConfig.timeoutMs || 10000, GLOBAL_TIMEOUT_MS);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;

  log?.info?.("SEARCH", `${provider.id} | queryLength=${params.query.length} | type=${params.searchType}`);

  // Only the operator's fixed, keyless endpoint may use local-network policy,
  // and only if the app established socket peer trust. A client or account
  // override always takes the public DNS-pinned path, even for a local peer.
  const operatorLocal = trustedLocal === true && provider.id === "searxng" && !token &&
    !params.providerOptions?.baseUrl && !params.providerSpecificData?.baseUrl;
  const guardedFetch = operatorLocal ? fetchTrustedLocal : fetchPublic;
  try {
    requestSignal.throwIfAborted();
    const resp = await guardedFetch(url, { ...init, headers: sanitizeHeaders(init.headers), signal: requestSignal },
      { maxRedirects: 0, sameOriginRedirects: true });
    if (!resp.ok) {
      const failure = await readWebError(resp, provider.id, requestSignal);
      log?.error?.("SEARCH", `${provider.id} returned ${resp.status}`);
      // A balance denial reported as 429 is not a transient rate limit.
      if (!failure.localFailure && failure.status === 429 && classifyAvailabilityError(429, failure.diagnostics).kind === "billing") {
        return { ...failure, status: 503, error: "Insufficient balance", diagnostics: { code: "insufficient_credits", type: "billing_error" } };
      }
      return { ...failure, error: `Search returned HTTP ${failure.status}` };
    }
    const data = JSON.parse(await readWebBody(resp, requestSignal, timeout));
    // A stale MCP response is not evidence about this account, even if it
    // carries a typed error. Correlate before any policy classification.
    if (params.rpcId && (data?.jsonrpc !== "2.0" || data.id !== params.rpcId)) throw new Error("Unmatched search tool result");
    const denial = classifyProviderAccess(provider.id, resp.status, data);
    if (denial) return { success: false, status: denial.status, error: denial.message, diagnostics: denial, localFailure: true };
    const normalized = normalizeSearchResponse(provider.id, data, params.query, params.searchType, params);
    const results = normalized.results;
    const duration = Date.now() - startTime;
    const usage = {
      queries_used: 1,
      search_cost_usd: providerConfig.costPerQuery ?? null,
    };
    if (Number.isFinite(providerConfig.creditsPerResult)) {
      // The provider charged for the returned rows, not our safe projection.
      const count = provider.id === "xquik" ? data.tweets.length : results.length;
      usage.provider_credits_used = count * providerConfig.creditsPerResult;
    }
    if (provider.id === "tavily") {
      const options = params.providerOptions?.tavily;
      if (options?.search_depth === "advanced" || options?.auto_parameters) usage.search_cost_usd = null;
      if (Number.isFinite(data.usage?.credits) && data.usage.credits >= 0) usage.provider_credits_used = data.usage.credits;
    } else if (provider.id === "exa") {
      const options = params.providerOptions?.exa;
      if (options?.type || options?.contents) usage.search_cost_usd = null;
      if (Number.isFinite(data.costDollars?.total) && data.costDollars.total >= 0) usage.search_cost_usd = data.costDollars.total;
    }

    return {
      success: true,
      data: {
        provider: provider.id,
        query: params.query,
        results,
        answer: normalized.answer ?? null,
        ...(normalized.images ? { images: normalized.images } : {}),
        usage,
        ...(normalized.pagination ? { pagination: normalized.pagination } : {}),
        metrics: { response_time_ms: duration, upstream_latency_ms: duration, total_results_available: normalized.totalResults },
        errors: []
      }
    };
  } catch (err) {
    if (signal?.aborted) return { success: false, status: 499, error: "Client closed request", localFailure: true, errorScope: "request" };
    const isTimeout = controller.signal.aborted || err?.name === "AbortError" || err?.code === "media_body_timeout";
    const status = isTimeout ? 504 : 502;
    const error = isTimeout ? "Upstream timeout" : "Search unavailable or invalid upstream response";
    if (provider.id === "searxng" && !isTimeout) {
      log?.warn?.("SEARCH", "Check SEARXNG_URL and JSON search availability. Private endpoints require a verified unforwarded local caller and no proxy or endpoint override.");
    }
    log?.error?.("SEARCH", `${provider.id} | ${error}`);
    return { success: false, status, error, localFailure: true };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Core search handler. Dispatches to dedicated API or chat-based LLM.
 * Same calling convention as handleEmbeddingsCore: returns `{success, response, status?, error?}`.
 *
 * @param {object}   options
 * @param {object}   options.body            Sanitized body from auth wrapper
 * @param {object}   options.provider        Provider entry from AI_PROVIDERS
 * @param {object}   [options.providerConfig] Provider's searchConfig (if dedicated)
 * @param {object|null} options.credentials  Provider credentials
 * @param {object}   [options.log]           Logger
 */
export async function handleSearchCore({ body, provider, providerConfig, credentials, log, signal, proxyOptions = null, trustedLocal = false, observeUsage }) {
  if (signal?.aborted) return errorResult(499, "Client closed request", "request", true);
  const routingFailure = getSearchAccountTransportFailure(credentials, providerConfig, proxyOptions,
    body.provider_options?.baseUrl ? undefined : provider.id);
  if (routingFailure) return routingFailure;

  // 1. Sanitize query
  const { clean, error: sanitizeError } = sanitizeQuery(body.query || "");
  const invalid = sanitizeError || searchOptionError(provider.id, providerConfig, body);
  if (invalid) return errorResult(400, invalid, "request", true);

  // 2. Route: dedicated search API takes priority over chat-based
  let result;
  if (providerConfig) {
    result = await tryDedicatedProvider({
      provider,
      providerConfig,
      body: { ...body, query: clean },
      credentials,
      log,
      trustedLocal,
      signal
    });
  } else if (provider.searchViaChat) {
    result = await handleChatSearch({
      provider: provider.id,
      query: clean,
      maxResults: body.max_results,
      contentOptions: body.content_options,
      model: body.model || provider.searchViaChat.defaultModel,
      observeUsage,
      credentials,
      log,
      signal,
      proxyOptions
    });
  } else {
    return errorResult(400, `Provider ${provider.id} does not support web search`);
  }

  if (signal?.aborted) return errorResult(499, "Client closed request", "request", true);
  if (result.success) return successResult(result.data);
  // Do not convert a possibly completed provider request into a second paid
  // search through a chat model that cannot enforce the same filters.
  return errorResult(result.status || 502, result.error || "Search failed",
    result.localFailure ? "request" : result.errorScope, result.localFailure, result.diagnostics);
}
