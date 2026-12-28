import { checkAttemptWindow } from "../services/attemptBudget.js";
import {
  HTTP_STATUS, DEFAULT_RETRY_CONFIG, resolveRetryEntry,
  FETCH_CONNECT_TIMEOUT_MS, STREAM_HEADERS_TIMEOUT_MS, MINIMAX_CODE_HEADERS_TIMEOUT_MS,
} from "../config/runtimeConfig.js";
import {
  MINIMAX_CODE_PROVIDERS, UPSTREAM_DELIVERY_UNCONFIRMED, retryVetoed, retryVetoResponses, unconfirmedDelivery, UpstreamHeadersTimeout,
} from "../config/accountTransport.js";
import { inspectRetryResponse } from "../utils/retryResponse.js";
import { OPENCODE_QUOTA_PROVIDERS } from "../config/errorConfig.js";
import { shouldRefreshCredentials } from "../services/oauthCredentialManager.js";
import { discardAccountResponse, fetchWithAccountPolicy, getAccountRoutingPolicy, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { dbg } from "../utils/debugLog.js";
import { ANTHROPIC_API_VERSION } from "../providers/shared.js";
import { resolveOpenAICompatibleApiType } from "../services/provider.js";
import { stripUnsupportedParams } from "../translator/concerns/paramSupport.js";
import { hasChallengeHeader, isHtmlResponse, parseErrorJson, parseUpstreamErrorBody } from "../utils/error.js";
import { classifyOpenCodeQuota, openCodeRetryAt } from "../utils/opencodeQuota.js";
import { classifyAvailabilityError, extractResetsAtMs } from "../services/accountFallback.js";
import { providerNodeEndpoint } from "../utils/providerNodeUrl.js";
import { setTimeout as delay } from "node:timers/promises";

export const DEFER_RETRY_TO_ROUTER = Symbol("defer retry to router");

function responseHeadersTimeout(provider, config, url, body) {
  if (config.timeoutMs) return config.timeoutMs;
  if (MINIMAX_CODE_HEADERS_TIMEOUT_MS && MINIMAX_CODE_PROVIDERS.has(provider)) return MINIMAX_CODE_HEADERS_TIMEOUT_MS;
  if (STREAM_HEADERS_TIMEOUT_MS === FETCH_CONNECT_TIMEOUT_MS) return FETCH_CONNECT_TIMEOUT_MS;
  // Cloud Code and Gemini choose the RPC in the URL. Other providers
  // can force SSE or remove a client-requested stream during translation.
  const method = /^[^?#]*:(streamGenerateContent|generateContent)(?:[?#]|$)/.exec(url);
  const streaming = method ? method[1] === "streamGenerateContent" : body?.stream === true;
  return streaming ? STREAM_HEADERS_TIMEOUT_MS : FETCH_CONNECT_TIMEOUT_MS;
}

/**
 * BaseExecutor - Base class for provider executors
 */
export class BaseExecutor {
  constructor(provider, config) {
    this.provider = provider;
    this.config = config;
    this.noAuth = config?.noAuth || false;
  }

  getProvider() {
    return this.provider;
  }

  getBaseUrls() {
    return this.config.baseUrls || (this.config.baseUrl ? [this.config.baseUrl] : []);
  }

  getFallbackCount() {
    return this.getBaseUrls().length || 1;
  }

  buildUrl(model, stream, urlIndex = 0, credentials = null) {
    if (this.provider?.startsWith?.("openai-compatible-")) {
      const path = resolveOpenAICompatibleApiType(this.provider, credentials) === "responses" ? "/responses" : "/chat/completions";
      return providerNodeEndpoint(credentials?.providerSpecificData?.baseUrl, path);
    }
    if (this.provider?.startsWith?.("anthropic-compatible-")) {
      return providerNodeEndpoint(credentials?.providerSpecificData?.baseUrl, "/messages");
    }
    const baseUrls = this.getBaseUrls();
    return baseUrls[urlIndex] || baseUrls[0] || this.config.baseUrl;
  }

  buildHeaders(credentials, stream = true) {
    const headers = {
      "Content-Type": "application/json",
      ...this.config.headers
    };

    if (this.provider?.startsWith?.("anthropic-compatible-")) {
      // Anthropic-compatible providers use x-api-key header
      if (credentials.apiKey) {
        headers["x-api-key"] = credentials.apiKey;
      } else if (credentials.accessToken) {
        headers["Authorization"] = `Bearer ${credentials.accessToken}`;
      }
      if (!headers["anthropic-version"]) {
        headers["anthropic-version"] = ANTHROPIC_API_VERSION;
      }
    } else {
      // Standard Bearer token auth for other providers
      if (credentials.accessToken) {
        headers["Authorization"] = `Bearer ${credentials.accessToken}`;
      } else if (credentials.apiKey) {
        headers["Authorization"] = `Bearer ${credentials.apiKey}`;
      }
    }

    if (stream) {
      headers["Accept"] = "text/event-stream";
    }

    return headers;
  }

  // Override in subclass for provider-specific transformations
  transformRequest(model, body, stream, credentials) {
    return body;
  }

  shouldRetry(status, urlIndex) {
    return status === HTTP_STATUS.RATE_LIMITED && urlIndex + 1 < this.getFallbackCount();
  }

  // Whether a 401/403 refresh attempt can possibly succeed for these
  // credentials. Handlers gate on this so API-key connections (no refresh
  // material) skip the pointless multi-attempt refresh sleep entirely and
  // fall back immediately (decolua/9router#6120).
  canRefreshCredentials(credentials) {
    return Boolean(credentials?.refreshToken);
  }

  // Override in subclass for provider-specific refresh
  async refreshCredentials(credentials, log, proxyOptions = null, signal = null) {
    signal?.throwIfAborted();
    return null;
  }

  needsRefresh(credentials) {
    return shouldRefreshCredentials(this.provider, credentials);
  }

  parseError(response, bodyText, generic = null) {
    const parsed = generic || parseUpstreamErrorBody(response, bodyText, this.provider);
    return { status: response.status, ...parsed, message: parsed.message || `HTTP ${response.status}` };
  }

  async execute({ attemptBudget, checkAdmission, model, body, stream, credentials, signal, log, proxyOptions = null, requestContext = null, transport = null }) {
    // Image/media callers supply an account transport for one potentially
    // billable submission. Its routing/cancellation policy is authoritative;
    // replaying a failed POST or trying another URL could create a second job.
    const fallbackCount = transport ? 1 : this.getFallbackCount(credentials);
    // A direct executor caller may not have supplied Core's resolved policy.
    // Snapshot account intent before any request or retry can mutate it.
    const policy = !transport && proxyOptions == null && credentials?.providerSpecificData
      ? getAccountRoutingPolicy(credentials) : proxyOptions;
    let lastError = null;
    let lastStatus = 0;
    const retryAttemptsByUrl = {};

    // Merge default retry config with provider-specific config
    const retryConfig = { ...DEFAULT_RETRY_CONFIG, ...this.config.retry };

    // Schedule a retry or let a provider deadline return the current response
    // to the router without a second origin on the same account.
    const tryRetry = async (urlIndex, statusKey, reason, response = null) => {
      if (transport || response?.ok) return false;
      if (retryVetoed(response)) return DEFER_RETRY_TO_ROUTER;
      if (attemptBudget && (!attemptBudget.canRetry(statusKey) || attemptBudget.expired())) {
        return response ? DEFER_RETRY_TO_ROUTER : false;
      }
      signal?.throwIfAborted();
      const { attempts, delayMs } = resolveRetryEntry(retryConfig[statusKey]);
      const withinBudget = retryAttemptsByUrl[urlIndex] < attempts;
      const alternate = response && urlIndex + 1 < fallbackCount && this.shouldRetry(response.status, urlIndex);
      if (!withinBudget && !alternate) return false;
      // Inspect only a response that might be discarded for a second POST,
      // including URL fallback when status retries are disabled.
      let inspectedText, retryAt;
      if (response) {
        const openCode = OPENCODE_QUOTA_PROVIDERS.has(this.provider);
        // A configured status retry or alternate origin is not permission
        // to post ahead of a real provider deadline on the same credential.
        retryAt = openCode ? openCodeRetryAt(response, Date.now(), Infinity) : extractResetsAtMs(response, null);
        if (retryAt && (openCode || !withinBudget || !this.computeRetryDelay)) return DEFER_RETRY_TO_ROUTER;
        inspectedText = await inspectRetryResponse(response, this.provider, signal);
        if (inspectedText === null) return DEFER_RETRY_TO_ROUTER;
        signal?.throwIfAborted();
        if (attemptBudget?.expired()) return DEFER_RETRY_TO_ROUTER;
        // Relays can wrap a real quota denial in a transient HTTP status.
        // Let the normal handler read the original response before another POST.
        if (openCode && response.status >= 500) {
          const failure = parseErrorJson(inspectedText) ?? inspectedText;
          if (classifyOpenCodeQuota(response.status, failure) ||
              classifyAvailabilityError(response.status, failure).kind === "quota") return DEFER_RETRY_TO_ROUTER;
        }
      }
      if (attempts <= 0 || (!withinBudget && !this.computeRetryDelay)) return false;
      // Hook: subclass may derive delay from the response (headers/body). null → skip retry, use fallback.
      let waitMs = delayMs;
      if (response && this.computeRetryDelay) {
        const dynamic = await this.computeRetryDelay(response, retryAttemptsByUrl[urlIndex] + 1, delayMs, { signal, withinBudget, inspectedText });
        if (retryAt && (!Number.isFinite(dynamic) || Date.now() + dynamic < retryAt)) return DEFER_RETRY_TO_ROUTER;
        if (dynamic === false || dynamic === DEFER_RETRY_TO_ROUTER) return dynamic;
        if (dynamic != null) waitMs = dynamic;
      }
      if (!withinBudget) return false;
      if (attemptBudget?.expired(waitMs)) {
        attemptBudget.deferRetry();
        return response ? DEFER_RETRY_TO_ROUTER : false;
      }
      // For a bounded request retain the real error until admission is
      // rechecked after sleep, so a delayed timer can still return it.
      if (!attemptBudget) discardAccountResponse(response);
      signal?.throwIfAborted();
      retryAttemptsByUrl[urlIndex]++;
      log?.debug?.("RETRY", `${reason} retry ${retryAttemptsByUrl[urlIndex]}/${attempts} after ${waitMs / 1000}s`);
      try {
        await delay(waitMs, undefined, { signal });
        if (attemptBudget?.expired()) return response ? DEFER_RETRY_TO_ROUTER : false;
        if (attemptBudget) discardAccountResponse(response);
      } catch (error) {
        signal?.throwIfAborted();
        throw error;
      }
      return true;
    };

    for (let urlIndex = 0; urlIndex < fallbackCount; urlIndex++) {
      checkAttemptWindow(attemptBudget, signal);
      const url = this.buildUrl(model, stream, urlIndex, credentials, requestContext);
      const transformedBody = this.transformRequest(model, body, stream, credentials);
      // Config-driven strip of params this provider/model rejects upstream.
      // Applied centrally in the base so EVERY executor honors STRIP_RULES
      // (e.g. opencode muse max_tokens), not just Default/GitHub which used
      // to call it from their own transformRequest overrides. Idempotent.
      stripUnsupportedParams(this.provider, model, transformedBody);
      const headers = this.buildHeaders(credentials, stream, url, model, transformedBody, requestContext);

      if (!retryAttemptsByUrl[urlIndex]) retryAttemptsByUrl[urlIndex] = 0;

      // Preparing a large request can consume the rest of the admission
      // window. Local expiry is not a network failure and must not retry.
      const bodyStr = JSON.stringify(transformedBody);
      // A cooldown, pause or access stop may land during provider-specific
      // preparation, retry delay, or URL failover. Never re-send a stale grant.
      if (checkAdmission) {
        checkAttemptWindow(attemptBudget, signal);
        const admitted = await checkAdmission();
        signal?.throwIfAborted();
        if (!admitted) throw Object.assign(new Error("The selected connection changed before dispatch"), { code: "STALE_CONNECTION_WRITE" });
      }
      checkAttemptWindow(attemptBudget, signal);

      // This budget includes pool wait, dial and upload, and ends at final
      // response headers. First body bytes and inter-chunk stalls are separate.
      const headersCtrl = new AbortController();
      const timeoutMs = responseHeadersTimeout(this.provider, this.config, url, transformedBody);
      const headersTimer = setTimeout(() => headersCtrl.abort(new UpstreamHeadersTimeout(timeoutMs)), timeoutMs);
      const mergedSignal = signal ? AbortSignal.any([signal, headersCtrl.signal]) : headersCtrl.signal;
      let response;

      try {
        const fetchT0 = Date.now();
        dbg("FETCH", `${this.provider.toUpperCase()} → origin ${urlIndex + 1} | body=${bodyStr.length} chars | headersTimeout=${timeoutMs}ms`);
        const request = {
          method: "POST",
          headers,
          body: bodyStr,
          signal: mergedSignal,
          upstreamHeadersTimeoutMs: timeoutMs
        };
        response = transport ? await transport.fetch(url, request) : await fetchWithAccountPolicy(url, request, policy);
        clearTimeout(headersTimer);
        mergedSignal.throwIfAborted();
        const ct = (response.headers?.get?.("content-type") || "").split(";", 1)[0].trim();
        const cl = response.headers?.get?.("content-length");
        dbg("FETCH", `${this.provider.toUpperCase()} ← ${response.status} | headers=${Date.now() - fetchT0}ms | ct=${/^[\w.+-]{1,64}\/[\w.+-]{1,64}$/.test(ct) ? ct : "?"} | cl=${/^\d{1,16}$/.test(cl) ? cl : "?"}`);

        if (response.ok) {
          const incomplete = response.status === 204 || response.status === 205 || response.status === 206 ||
            response.headers?.has?.("content-range") || /^0+$/.test(cl);
          // Native adapters must reject fragments before a generic 502 erases
          // their HTTP status and makes them look like ordinary error bodies.
          if (this.incompleteSuccessResponse && (incomplete || !response.body)) {
            discardAccountResponse(response);
            response = this.incompleteSuccessResponse();
          } else if (!transport && (incomplete || isHtmlResponse(response) || hasChallengeHeader(response))) {
            // Preserve the original bytes for Core's bounded accounting pass.
            response = new Response(response.body, { status: HTTP_STATUS.BAD_GATEWAY, headers: response.headers });
          }
          if (!response.ok) retryVetoResponses.add(response);
        }

        const retry = await tryRetry(urlIndex, response.status, `status ${response.status}`, response);
        signal?.throwIfAborted();
        if (retry === true) { urlIndex--; continue; }

        if (urlIndex + 1 < fallbackCount && retry !== DEFER_RETRY_TO_ROUTER && this.shouldRetry(response.status, urlIndex)) {
          discardAccountResponse(response);
          signal?.throwIfAborted();
          log?.debug?.("RETRY", `${response.status} on origin ${urlIndex + 1}, trying fallback ${urlIndex + 1}`);
          lastStatus = response.status;
          continue;
        }

        return { response, url, headers, transformedBody,
          ...(retry === DEFER_RETRY_TO_ROUTER ? { skipAccountRetry: true } : {}) };
      } catch (error) {
        clearTimeout(headersTimer);
        discardAccountResponse(response);
        // AbortSignal.reason may be an ordinary Error, not an AbortError.
        // Caller cancellation must never enter network retry or URL fallback.
        signal?.throwIfAborted();
        if (transport || isAccountRoutingFailure(error)) throw error;
        // A post-header inspection failure is not a new network failure.
        if (response) throw error;
        if (headersCtrl.signal.aborted) error = headersCtrl.signal.reason;
        lastError = error;
        dbg("FETCH", `${this.provider.toUpperCase()} ✖ ${error.name}${headersCtrl.signal.aborted ? " (headers timeout)" : ""}`);
        if (error.name === "AbortError") throw error;
        const cause = error.cause?.code;
        // Header expiry can follow a completed upload. Core knows this
        // timeout is terminal; do not turn it into a generic 502 retry.
        if (error instanceof UpstreamHeadersTimeout || error.code === "UND_ERR_HEADERS_TIMEOUT" || cause === "UND_ERR_HEADERS_TIMEOUT") throw error;
        if (error.code === "UND_ERR_BODY_TIMEOUT" || cause === "UND_ERR_BODY_TIMEOUT" || cause === UPSTREAM_DELIVERY_UNCONFIRMED) throw unconfirmedDelivery();

        // A failed dial may use an eligible alternate URL, but repeating
        // the same expired connect window multiplies latency by the 502 cap.
        const dialExpired = error.code === "UND_ERR_CONNECT_TIMEOUT" || cause === "UND_ERR_CONNECT_TIMEOUT";
        if (!dialExpired && await tryRetry(urlIndex, HTTP_STATUS.BAD_GATEWAY, "network failure")) { urlIndex--; continue; }

        if (urlIndex + 1 < fallbackCount && (!attemptBudget || (attemptBudget.canRetry(HTTP_STATUS.BAD_GATEWAY) && !attemptBudget.expired()))) {
          log?.debug?.("RETRY", `Error on origin ${urlIndex + 1}, trying fallback ${urlIndex + 1}`);
          continue;
        }
        throw error;
      }
    }

    throw lastError || new Error(`All ${fallbackCount} URLs failed with status ${lastStatus}`);
  }
}

export default BaseExecutor;
