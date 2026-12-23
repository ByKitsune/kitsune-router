import { checkAttemptWindow } from "../services/attemptBudget.js";
import { HTTP_STATUS, RETRY_CONFIG, DEFAULT_RETRY_CONFIG, resolveRetryEntry, FETCH_CONNECT_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { UpstreamHeadersTimeout } from "../config/accountTransport.js";
import { OPENCODE_QUOTA_PROVIDERS } from "../config/errorConfig.js";
import { shouldRefreshCredentials } from "../services/oauthCredentialManager.js";
import { discardAccountResponse, fetchWithAccountPolicy, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { dbg } from "../utils/debugLog.js";
import { ANTHROPIC_API_VERSION, OPENAI_COMPAT_BASE, ANTHROPIC_COMPAT_BASE } from "../providers/shared.js";
import { resolveOpenAICompatibleApiType } from "../services/provider.js";
import { stripUnsupportedParams } from "../translator/concerns/paramSupport.js";
import { openCodeRetryAt, parseUpstreamErrorBody } from "../utils/error.js";
import { providerNodeEndpoint } from "../utils/providerNodeUrl.js";
import { setTimeout as delay } from "node:timers/promises";

export const DEFER_RETRY_TO_ROUTER = Symbol("defer retry to router");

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
      const baseUrl = credentials?.providerSpecificData?.baseUrl || OPENAI_COMPAT_BASE;
      const path = resolveOpenAICompatibleApiType(this.provider, credentials) === "responses" ? "/responses" : "/chat/completions";
      return providerNodeEndpoint(baseUrl, path);
    }
    if (this.provider?.startsWith?.("anthropic-compatible-")) {
      const baseUrl = credentials?.providerSpecificData?.baseUrl || ANTHROPIC_COMPAT_BASE;
      return providerNodeEndpoint(baseUrl, "/messages", "/messages");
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
    const parsed = generic || parseUpstreamErrorBody(response, bodyText);
    return { status: response.status, ...parsed, message: parsed.message || `HTTP ${response.status}` };
  }

  async execute({ attemptBudget, model, body, stream, credentials, signal, log, proxyOptions = null, requestContext = null, transport = null }) {
    // Image/media callers supply an account transport for one potentially
    // billable submission. Its routing/cancellation policy is authoritative;
    // replaying a failed POST or trying another URL could create a second job.
    const fallbackCount = transport ? 1 : this.getFallbackCount();
    let lastError = null;
    let lastStatus = 0;
    const retryAttemptsByUrl = {};

    // Merge default retry config with provider-specific config
    const retryConfig = { ...DEFAULT_RETRY_CONFIG, ...this.config.retry };

    // Schedule a retry or let a provider deadline return the current response
    // to the router without a second origin on the same account.
    const tryRetry = async (urlIndex, statusKey, reason, response = null) => {
      if (transport) return false;
      if (response?.headers?.get?.("x-should-retry") === "false") return DEFER_RETRY_TO_ROUTER;
      if (attemptBudget && (!attemptBudget.canRetry(statusKey) || attemptBudget.expired())) {
        return response ? DEFER_RETRY_TO_ROUTER : false;
      }
      signal?.throwIfAborted();
      const { attempts, delayMs } = resolveRetryEntry(retryConfig[statusKey]);
      if (attempts <= 0) return false;
      const withinBudget = retryAttemptsByUrl[urlIndex] < attempts;
      if (!withinBudget && !(response && this.computeRetryDelay && this.shouldRetry(response.status, urlIndex))) return false;
      // Let the router publish an upstream deadline instead of retrying before it.
      if (response && OPENCODE_QUOTA_PROVIDERS.has(this.provider) && openCodeRetryAt(response)) return false;
      // Hook: subclass may derive delay from the response (headers/body). null → skip retry, use fallback.
      let waitMs = delayMs;
      if (response && this.computeRetryDelay) {
        const dynamic = await this.computeRetryDelay(response, retryAttemptsByUrl[urlIndex] + 1, delayMs, { signal, withinBudget });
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
      checkAttemptWindow(attemptBudget, signal);

      // Abort if upstream doesn't return response headers within connection timeout
      const connectCtrl = new AbortController();
      const timeoutMs = this.config?.timeoutMs || FETCH_CONNECT_TIMEOUT_MS;
      const connectTimer = setTimeout(() => connectCtrl.abort(new UpstreamHeadersTimeout()), timeoutMs);
      const mergedSignal = signal ? AbortSignal.any([signal, connectCtrl.signal]) : connectCtrl.signal;
      let response;

      try {
        const fetchT0 = Date.now();
        dbg("FETCH", `${this.provider.toUpperCase()} → ${url} | body=${bodyStr.length}B | connectTimeout=${timeoutMs}ms`);
        const request = {
          method: "POST",
          headers,
          body: bodyStr,
          signal: mergedSignal,
          upstreamHeadersTimeoutMs: timeoutMs
        };
        response = transport ? await transport.fetch(url, request) : await fetchWithAccountPolicy(url, request, proxyOptions);
        clearTimeout(connectTimer);
        mergedSignal.throwIfAborted();
        const ct = response.headers?.get?.("content-type") || "";
        const cl = response.headers?.get?.("content-length") || "?";
        dbg("FETCH", `${this.provider.toUpperCase()} ← ${response.status} | ttft=${Date.now() - fetchT0}ms | ct=${ct} | cl=${cl}`);

        const retry = await tryRetry(urlIndex, response.status, `status ${response.status}`, response);
        if (retry === true) { urlIndex--; continue; }

        if (!transport && retry !== DEFER_RETRY_TO_ROUTER && this.shouldRetry(response.status, urlIndex)) {
          discardAccountResponse(response);
          signal?.throwIfAborted();
          log?.debug?.("RETRY", `${response.status} on ${url}, trying fallback ${urlIndex + 1}`);
          lastStatus = response.status;
          continue;
        }

        return { response, url, headers, transformedBody,
          ...(retry === DEFER_RETRY_TO_ROUTER ? { skipAccountRetry: true } : {}) };
      } catch (error) {
        clearTimeout(connectTimer);
        discardAccountResponse(response);
        // AbortSignal.reason may be an ordinary Error, not an AbortError.
        // Caller cancellation must never enter network retry or URL fallback.
        signal?.throwIfAborted();
        if (transport) throw error;
        if (isAccountRoutingFailure(error) || error?.code === "ACCOUNT_REDIRECT_REFUSED") throw error;
        lastError = error;
        const isConnectTimeout = connectCtrl.signal.aborted;
        dbg("FETCH", `${this.provider.toUpperCase()} ✖ ${error.name}: ${error.message}${isConnectTimeout ? " (connect timeout)" : ""}`);
        // Connect timeout is internal — convert to retryable network error, don't propagate AbortError
        if (error.name === "AbortError" && !isConnectTimeout) throw error;

        // Map network/fetch exceptions to 502 retry config
        if (await tryRetry(urlIndex, HTTP_STATUS.BAD_GATEWAY, `network "${error.message}"`)) { urlIndex--; continue; }

        if (urlIndex + 1 < fallbackCount && (!attemptBudget || (attemptBudget.canRetry(HTTP_STATUS.BAD_GATEWAY) && !attemptBudget.expired()))) {
          log?.debug?.("RETRY", `Error on ${url}, trying fallback ${urlIndex + 1}`);
          continue;
        }
        throw error;
      }
    }

    throw lastError || new Error(`All ${fallbackCount} URLs failed with status ${lastStatus}`);
  }
}

export default BaseExecutor;
