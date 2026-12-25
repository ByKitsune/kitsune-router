import { nativeProfilesOnly } from "open-sse/services/nativeProfileGuard.js";
import { withAccountLoad } from "../services/accountLoad.js";
import {
  getProviderCredentials,
  revalidateAccountAdmission,
  markAccountUnavailable,
  clearAccountError,
  extractApiKey,
  isValidApiKey,
} from "../services/auth.js";
import { getSettings, getCombos, isApiKeyRequired } from "@/lib/localDb";
import { AI_PROVIDERS, resolveProviderId } from "@/shared/constants/providers.js";
import { handleFetchCore, getFetchAccountTransportFailure } from "open-sse/handlers/fetch/index.js";
import { getWebFetchFormatError } from "open-sse/config/webFetchFormats.js";
import { FETCH_TIMEOUT_MS } from "open-sse/config/mediaConfig.js";
import { ACCESS_DECISION, providerAccessDetails } from "open-sse/services/providerAccess.js";
import { recordProviderAccessFailure } from "../services/providerAccessState.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import * as log from "../utils/logger.js";
import { updateProviderCredentials, checkAndRefreshToken } from "../services/tokenRefresh.js";
import { handleComboChat, getComboModelsFromData } from "open-sse/services/combo.js";
import { assertPublicUrlAsync } from "@/shared/utils/ssrfGuard.js";
import { redactAccountName } from "@/shared/utils/accountRedaction.js";
import { publicMessage } from "open-sse/utils/clientErrors.js";
import { withInferenceLimit } from "@/lib/rateLimit/inferenceLimit.js";
import { withInferenceJsonBody } from "../utils/inferenceJson.js";

function localFailureResponse(status, message, diagnostics) {
  const response = errorResponse(status, message, diagnostics);
  response.headers.set("x-should-retry", "false");
  return response;
}

function cancelledResponse() {
  return localFailureResponse(499, "Client closed request");
}

/**
 * Handle web fetch (URL extraction) request for the SSE/Next.js server.
 * Provider IS the model. Mirrors handleEmbeddings auth + fallback flow.
 *
 * @param {Request} request
 */
export async function handleFetch(request) {
  if (request.signal.aborted) return cancelledResponse();

  // Log API key (masked)
  const apiKey = extractApiKey(request);
  if (apiKey) {
    log.debug("AUTH", `API Key: ${log.maskKey(apiKey)}`);
  } else {
    log.debug("AUTH", "No API key provided (local mode)");
  }

  // Enforce API key if enabled in settings
  const settings = await getSettings();
  if (request.signal.aborted) return cancelledResponse();
  if (isApiKeyRequired(settings)) {
    if (!apiKey) {
      log.warn("AUTH", "Missing API key (requireApiKey=true)");
      return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
    }
    const valid = await isValidApiKey(apiKey);
    if (request.signal.aborted) return cancelledResponse();
    if (!valid) {
      log.warn("AUTH", "Invalid API key (requireApiKey=true)");
      return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
    }
  }

  return withInferenceLimit(request, apiKey, () => withInferenceJsonBody(request, async body => {
    if (request.signal.aborted) return cancelledResponse();
    const reqUrl = new URL(request.url);
    // The UI sends `model` because the provider is the fetch model selector.
    const providerInput = body.provider || body.model;
    const targetUrl = body.url;
    log.request("POST", reqUrl.pathname);
    if (typeof providerInput !== "string" || !providerInput.trim()) {
      log.warn("FETCH", "Missing provider/model");
      return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: provider (or model)");
    }

    if (!targetUrl || typeof targetUrl !== "string") {
      log.warn("FETCH", "Missing url");
      return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: url");
    }

    const target = URL.parse(targetUrl);
    if (!target || target.username || target.password || !["https:", "http:"].includes(target.protocol)) {
      return localFailureResponse(HTTP_STATUS.BAD_REQUEST, "A public HTTP(S) URL without credentials is required");
    }
    if (body.max_characters !== undefined && !Number.isSafeInteger(body.max_characters)) {
      return localFailureResponse(HTTP_STATUS.BAD_REQUEST, "max_characters must be an integer");
    }

    // The DNS-only target check precedes account selection. Bound its wait
    // independently from the subsequent pinned provider request.
    let onAbort;
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), FETCH_TIMEOUT_MS);
    const signal = AbortSignal.any([request.signal, deadline.signal]);
    try {
      await Promise.race([
        assertPublicUrlAsync(targetUrl),
        new Promise((_, reject) => {
          onAbort = () => reject(signal.reason);
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) onAbort();
        }),
      ]);
    } catch {
      if (request.signal.aborted) return cancelledResponse();
      if (deadline.signal.aborted) return localFailureResponse(504, "Target validation timed out");
      log.warn("FETCH", "Blocked URL");
      return localFailureResponse(HTTP_STATUS.BAD_REQUEST, "Target URL is not publicly accessible");
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
    if (request.signal.aborted) return cancelledResponse();

    // Combo expansion: providerInput may be a combo name → run fallback/round-robin across providers
    const combos = await getCombos();
    if (request.signal.aborted) return cancelledResponse();
    const comboModels = getComboModelsFromData(providerInput, combos);
    if (comboModels) {
      const comboStrategies = settings.comboStrategies || {};
      const comboStrategy = comboStrategies[providerInput]?.fallbackStrategy || settings.comboStrategy || "fallback";
      const comboStickyLimit = settings.comboStickyRoundRobinLimit;
      log.info("FETCH", `Combo "${providerInput}" with ${comboModels.length} providers (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
      return handleComboChat({
        body,
        models: comboModels,
        handleSingleModel: (b, m) => handleSingleProviderFetch(b, m, request),
        log,
        comboName: providerInput,
        comboStrategy,
        comboStickyLimit,
        signal: request.signal
      });
    }

    return handleSingleProviderFetch(body, providerInput, request);
  }));
}

const handleSingleProviderFetch = withAccountLoad(async (accountLoad, body, providerInput, request) => {
  const targetUrl = body.url;
  const format = body.format;
  const maxCharacters = body.max_characters;
  if (typeof providerInput !== "string" || !providerInput.trim()) {
    return localFailureResponse(HTTP_STATUS.BAD_REQUEST, "Invalid web fetch provider selector");
  }
  const discoveredAlias = /^([^/]+)\/fetch$/.exec(providerInput)?.[1];
  const providerId = resolveProviderId(discoveredAlias ?? providerInput);
  const resolvedProvider = Object.hasOwn(AI_PROVIDERS, providerId) ? AI_PROVIDERS[providerId] : null;

  if (!resolvedProvider) {
    log.warn("FETCH", "Unknown provider", { provider: providerInput });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, `Unknown provider: ${providerInput}`);
  }

  const providerConfig = resolvedProvider.fetchConfig;
  if (!providerConfig) {
    log.warn("FETCH", "Provider does not support web fetch", { provider: providerId });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, `Provider ${providerId} does not support web fetch`);
  }

  // Request format errors belong to the caller, before account selection or
  // token refresh; they must not enter the account-unavailability fallback.
  const formatError = getWebFetchFormatError(providerId, format);
  if (formatError) {
    const response = errorResponse(HTTP_STATUS.BAD_REQUEST, formatError, { param: "format" });
    response.headers.set("x-should-retry", "false");
    return response;
  }

  if (providerInput !== providerId) {
    log.info("ROUTING", `${providerInput} → ${providerId}`);
  } else {
    log.info("ROUTING", `Provider: ${providerId}`);
  }

  // No-auth fetch path (kept for parity though no current fetch provider sets noAuth)
  if (resolvedProvider.noAuth) {
    if (nativeProfilesOnly()) return errorResponse(HTTP_STATUS.BAD_REQUEST, "A configured profile is required");
    log.info("AUTH", `\x1b[32m${providerId} no-auth mode\x1b[0m`);
    const result = await handleFetchCore({
      url: targetUrl,
      format,
      maxCharacters,
      provider: resolvedProvider.id,
      providerConfig,
      credentials: null,
      signal: request.signal,
      log
    });
    if (request.signal.aborted) return cancelledResponse();
    if (result.localFailure) return localFailureResponse(result.status || 502, result.error || "Fetch failed");

    if (result.success) {
      return new Response(JSON.stringify(result.data), {
        headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
      });
    }
    return errorResponse(result.status || HTTP_STATUS.BAD_GATEWAY, result.error || "Fetch failed");
  }

  // Credential + fallback loop
  const excludeConnectionIds = new Set();
  let lastError = null;
  let lastStatus = null;

  // Keep web-fetch failures scoped to this capability. Providers such as
  // Ollama use the same connection for chat and fetch, so an upstream fetch
  // failure must not take the account offline for LLM requests.
  const fetchLockKey = `webfetch:${providerId}`;

  while (true) {
    if (request.signal.aborted) return cancelledResponse();
    const credentials = await getProviderCredentials(providerId, excludeConnectionIds, fetchLockKey, { accountLoad, signal: request.signal });

    if (request.signal.aborted) return cancelledResponse();
    if (!credentials || credentials.allRateLimited) {
      if (credentials?.allRateLimited) {
        const errorMsg = lastError || credentials.lastError || "Unavailable";
        const status = lastStatus || Number(credentials.lastErrorCode) || HTTP_STATUS.SERVICE_UNAVAILABLE;
        log.warn("FETCH", `[${providerId}] ${errorMsg} (${credentials.retryAfterHuman})`);
        return unavailableResponse(status, `[${providerId}] ${errorMsg}`, credentials.retryAfter, credentials.retryAfterHuman);
      }
      if (excludeConnectionIds.size === 0) {
        log.error("AUTH", `No credentials for provider: ${providerId}`);
        return errorResponse(HTTP_STATUS.BAD_REQUEST, publicMessage("no_credentials"));
      }
      log.warn("FETCH", "No more accounts available", { provider: providerId });
      return errorResponse(lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE, lastError || "All accounts unavailable");
    }

    log.info("AUTH", `\x1b[32mUsing ${providerId} account: ${redactAccountName(credentials.connectionName, credentials.connectionId)}\x1b[0m`);

    const routingFailure = getFetchAccountTransportFailure(credentials);
    if (routingFailure) {
      log.error("FETCH", routingFailure.error);
      return localFailureResponse(routingFailure.status, routingFailure.error);
    }

    let refreshedCredentials;
    try {
      refreshedCredentials = await checkAndRefreshToken(providerId, credentials, { signal: request.signal });
    } catch (error) {
      if (request.signal.aborted) return cancelledResponse();
      const denied = providerAccessDetails(error?.[ACCESS_DECISION], providerId);
      if (denied) return localFailureResponse(denied.status, denied.message, { code: denied.code });
      throw error;
    }
    if (request.signal.aborted) return cancelledResponse();

    if (credentials._healthWriteFence && !await revalidateAccountAdmission(credentials, refreshedCredentials, fetchLockKey)) {
      if (request.signal.aborted) return cancelledResponse();
      excludeConnectionIds.add(credentials.connectionId);
      continue;
    }
    const result = await handleFetchCore({
      url: targetUrl,
      format,
      maxCharacters,
      provider: resolvedProvider.id,
      providerConfig,
      credentials: refreshedCredentials,
      signal: request.signal,
      log,
      onCredentialsRefreshed: async (newCreds) => {
        await updateProviderCredentials(credentials.connectionId, {
          accessToken: newCreds.accessToken,
          refreshToken: newCreds.refreshToken,
          providerSpecificData: newCreds.providerSpecificData,
          existingProviderSpecificData: refreshedCredentials._writeFence?.connection?.providerSpecificData ?? credentials.providerSpecificData,
        }, { expected: refreshedCredentials._writeFence });
      }
    });

    if (request.signal.aborted) return cancelledResponse();
    const restriction = result.diagnostics?.[ACCESS_DECISION];
    if (restriction) {
      await recordProviderAccessFailure(credentials.connectionId, restriction, { ...refreshedCredentials._writeFence, signal: request.signal });
      return localFailureResponse(result.status, result.diagnostics.message, { code: result.diagnostics.code });
    }
    if (result.localFailure) return localFailureResponse(result.status || 502, result.error || "Fetch failed");

    if (result.success) {
      await clearAccountError(credentials.connectionId, credentials, fetchLockKey);
      return new Response(JSON.stringify(result.data), {
        headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
      });
    }

    const { shouldFallback } = await markAccountUnavailable(
      credentials.connectionId,
      result.status,
      result.error,
      providerId,
      fetchLockKey,
      ...(credentials._healthWriteFence ? [null, null, credentials._healthWriteFence] : []),
    );

    if (shouldFallback) {
      log.warn("AUTH", `Account ${redactAccountName(credentials.connectionName, credentials.connectionId)} unavailable (${result.status}), trying fallback`);
      excludeConnectionIds.add(credentials.connectionId);
      lastError = result.error;
      lastStatus = result.status;
      continue;
    }

    return errorResponse(result.status || HTTP_STATUS.BAD_GATEWAY, result.error || "Fetch failed");
  }
});
