import { nativeProfilesOnly } from "open-sse/services/nativeProfileGuard.js";
import { withAccountLoad } from "../services/accountLoad.js";
import { requiresOfficialAgent, officialAgentResponse } from "open-sse/services/antigravityAccess.js";
import {
  getProviderCredentials,
  revalidateAccountAdmission,
  markAccountUnavailable,
  clearAccountError,
  extractApiKey,
  isValidApiKey,
} from "../services/auth.js";
import { getSettings, getCombos, isApiKeyRequired } from "@/lib/localDb";
import { enqueueRequestUsage } from "@/lib/usageDb.js";
import { hasIncurredUsage } from "open-sse/utils/incurredUsage.js";
import { isLocalRequest } from "@/dashboardGuard";
import { AI_PROVIDERS, resolveProviderId } from "@/shared/constants/providers.js";
import { handleSearchCore, getSearchAccountTransportFailure } from "open-sse/handlers/search/index.js";
import { searchOptionError } from "open-sse/handlers/search/options.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import * as log from "../utils/logger.js";
import { checkAndRefreshToken } from "../services/tokenRefresh.js";
import { handleComboChat, getComboModelsFromData } from "open-sse/services/combo.js";
import { redactAccountName } from "@/shared/utils/accountRedaction.js";
import { publicMessage } from "open-sse/utils/clientErrors.js";
import { withInferenceLimit } from "@/lib/rateLimit/inferenceLimit.js";
import { withInferenceJsonBody } from "../utils/inferenceJson.js";
import { getRetiredModelResponse } from "../utils/modelLifecycle.js";
import { getAccountRoutingPolicy } from "open-sse/utils/accountTransport.js";
import { verifyGoogleAccess, blockGoogleAccess, clearGoogleModelBackoff } from "open-sse/services/projectId.js";
import { UPSTREAM_ACCOUNT_POLICY_DENIED } from "open-sse/config/errorConfig.js";
import { ACCESS_DECISION, providerAccessDetails } from "open-sse/services/providerAccess.js";
import { recordProviderAccessFailure } from "../services/providerAccessState.js";
import { getModelUpstreamId } from "open-sse/config/providerModels.js";
import { stripThinkingSuffix } from "open-sse/translator/concerns/thinkingUnified.js";

function localFailureResponse(status, message, diagnostics) {
  const response = errorResponse(status, message, diagnostics);
  response.headers.set("x-should-retry", "false");
  return response;
}

function cancelledResponse() {
  return localFailureResponse(499, "Client closed request");
}

function logModelHold(credentials, hold) {
  if (hold?.state !== "model_backoff") return;
  log.warn("SEARCH", "Skipping a temporarily unavailable Google search model", {
    account: redactAccountName(credentials.connectionName, credentials.connectionId),
    reason: hold.reason, resetsAtMs: hold.resetsAtMs,
  });
}

/**
 * Handle web search request for the SSE/Next.js server.
 * The provider selector can include a model for grounded search.
 *
 * @param {Request} request
 */
export async function handleSearch(request) {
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
    const url = new URL(request.url);
    // The UI sends `model` because the provider is the search model selector.
    const providerInput = body.provider || body.model;
    const query = body.query;
    log.request("POST", url.pathname);
    if (typeof providerInput !== "string" || !providerInput.trim()) {
      log.warn("SEARCH", "Missing provider/model");
      return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: provider (or model)");
    }

    if (!query || typeof query !== "string" || !query.trim()) {
      log.warn("SEARCH", "Missing query");
      return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: query");
    }

    // Combo expansion: providerInput may be a combo name → run fallback/round-robin across providers
    const combos = await getCombos();
    if (request.signal.aborted) return cancelledResponse();
    const comboModels = getComboModelsFromData(providerInput, combos);
    if (comboModels) {
      const comboStrategies = settings.comboStrategies || {};
      const comboStrategy = comboStrategies[providerInput]?.fallbackStrategy || settings.comboStrategy || "fallback";
      const comboStickyLimit = settings.comboStickyRoundRobinLimit;
      log.info("SEARCH", `Combo "${providerInput}" with ${comboModels.length} providers (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
      return handleComboChat({
        body,
        models: comboModels,
        handleSingleModel: (b, m) => handleSingleProviderSearch(b, m, request, settings, apiKey),
        log,
        comboName: providerInput,
        comboStrategy,
        comboStickyLimit,
        signal: request.signal
      });
    }

    return handleSingleProviderSearch(body, providerInput, request, settings, apiKey);
  }));
}

const handleSingleProviderSearch = withAccountLoad(async (accountLoad, body, providerInput, request, settings, apiKey) => {
  const query = body.query;
  if (typeof providerInput !== "string" || !providerInput.trim()) {
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid search provider/model selector");
  }

  // Support "provider/model" format (e.g. "ag/gemini-3.8-flash" or "gemini/gemini-2.5-flash")
  let requestedProvider = providerInput;
  // A bare model is the provider selector. Only a separate provider field or
  // the provider/model syntax makes it an explicit upstream grounding model.
  // Combo members own their provider/model; the original combo body must not
  // override the member selected by the fallback strategy.
  let requestedModel = body.provider === providerInput ? body.model : undefined;
  if (providerInput && providerInput.includes("/")) {
    const slashIdx = providerInput.indexOf("/");
    requestedProvider = providerInput.slice(0, slashIdx);
    requestedModel = providerInput.slice(slashIdx + 1);
    // `/v1/models/web` advertises provider/search as a service ID, not an
    // upstream model literally named "search".
    if (requestedModel === "search") requestedModel = undefined;
  }

  if (requestedModel != null && (typeof requestedModel !== "string" || !requestedModel.trim())) {
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid upstream search model");
  }

  const providerId = resolveProviderId(requestedProvider);
  if (requiresOfficialAgent(providerId)) return officialAgentResponse();
  // Some clients send both fields with the same provider selector. That does
  // not select an upstream model named after the provider.
  if (requestedModel && resolveProviderId(requestedModel) === providerId) requestedModel = undefined;
  const resolvedProvider = Object.hasOwn(AI_PROVIDERS, providerId) ? AI_PROVIDERS[providerId] : null;

  if (!resolvedProvider) {
    log.warn("SEARCH", "Unknown provider", { provider: requestedProvider });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, `Unknown provider: ${providerInput}`);
  }

  const providerConfig = resolvedProvider.searchConfig;
  const supportsSearch = !!providerConfig || !!resolvedProvider.searchViaChat?.endpoint;

  if (!supportsSearch) {
    log.warn("SEARCH", "Provider does not support web search", { provider: providerId });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, `Provider ${providerId} does not support web search`);
  }

  if (request.signal.aborted) return cancelledResponse();
  // Reject unsupported controls before selecting credentials, refreshing
  // tokens or making the separate Google project/model eligibility probes.
  const optionError = searchOptionError(providerId, providerConfig, body);
  if (optionError) return localFailureResponse(400, optionError);
  if (!providerConfig && resolvedProvider.searchViaChat) {
    const retirement = getRetiredModelResponse(providerId, requestedModel || resolvedProvider.searchViaChat.defaultModel, "llm");
    if (retirement) return retirement;
  }

  if (providerInput !== providerId) {
    log.info("ROUTING", `${providerInput} → ${providerId}${requestedModel ? ` (${requestedModel})` : ""}`);
  } else {
    log.info("ROUTING", `Provider: ${providerId}${requestedModel ? ` (${requestedModel})` : ""}`);
  }

  // Sanitized body forwarded to core
  const coreBody = {
    query: query.trim(),
    provider: providerId,
    model: requestedModel,
    max_results: body.max_results,
    search_type: body.search_type,
    country: body.country,
    language: body.language,
    time_range: body.time_range,
    offset: body.offset,
    domain_filter: body.domain_filter,
    content_options: body.content_options,
    provider_options: body.provider_options
  };

  // No-auth providers (e.g. searxng) bypass credential lookup
  if (resolvedProvider.noAuth) {
    if (nativeProfilesOnly()) return errorResponse(HTTP_STATUS.BAD_REQUEST, "A configured profile is required");
    log.info("AUTH", `\x1b[32m${providerId} no-auth mode\x1b[0m`);
    // Virtual no-auth routing has no credential row. A configured pool or
    // rotation plan still prohibits direct egress, including combo members.
    const policy = settings.providerStrategies?.[providerId];
    const rotating = policy?.rotateStrategy && policy.rotateStrategy !== "none";
    const result = await handleSearchCore({
      body: coreBody,
      provider: resolvedProvider,
      providerConfig,
      credentials: null,
      proxyOptions: rotating ? { strictProxy: true } : policy,
      trustedLocal: providerId === "searxng" && isLocalRequest(request),
      signal: request.signal,
      log
    });
    if (request.signal.aborted) return cancelledResponse();
    return result.response;
  }

  // Credential + fallback loop
  const excludeConnectionIds = new Set();
  let lastFailure;

  // Credential fallback: some search providers reuse the API key of a related
  // chat provider (e.g. ollama-search reuses the `ollama` chat key, zai-search
  // reuses the `glm` chat key). When the search provider has no own connection,
  // fall back to the linked provider's credentials.
  const fallbackProviderId = nativeProfilesOnly() ? null : resolvedProvider.credentialFallback;

  // Lock scope for this handler. Without it markAccountUnavailable would write
  // an account-wide `__all` lock, which on the credentialFallback path takes
  // the shared chat key (e.g. glm) offline for chat as well. Must be passed to
  // getProviderCredentials too, so the lock is read back under the same key.
  const searchLockKey = `websearch:${providerId}`;
  const groundingModel = providerId === "antigravity" ? requestedModel || resolvedProvider.searchViaChat.defaultModel : null;

  while (true) {
    if (request.signal.aborted) return cancelledResponse();
    // Provider that actually owns the connection in use — differs from
    // providerId once we fall back, and error locks must be attributed to it.
    let credentialProviderId = providerId;
    let credentials = await getProviderCredentials(providerId, excludeConnectionIds, groundingModel || searchLockKey, {
      accountLoad, signal: request.signal, ...(groundingModel ? { lockModel: searchLockKey } : {}),
    });

    // Fall back to the related chat provider's credentials when this search
    // provider has none of its own (one key, chat + search).
    if (request.signal.aborted) return cancelledResponse();
    if (!credentials && fallbackProviderId) {
      credentials = await getProviderCredentials(fallbackProviderId, excludeConnectionIds, searchLockKey, { accountLoad, signal: request.signal });
      if (credentials) {
        credentialProviderId = fallbackProviderId;
        log.info("AUTH", `\x1b[32m${providerId} reusing ${fallbackProviderId} credentials\x1b[0m`);
      }
    }

    if (request.signal.aborted) return cancelledResponse();
    if (!credentials || credentials.allRateLimited) {
      if (credentials?.allRateLimited) {
        const errorMsg = lastFailure?.error || credentials.lastError || "Unavailable";
        const status = lastFailure?.status || Number(credentials.lastErrorCode) || HTTP_STATUS.SERVICE_UNAVAILABLE;
        log.warn("SEARCH", `[${providerId}] ${errorMsg} (${credentials.retryAfterHuman})`);
        return unavailableResponse(status, `[${providerId}] ${errorMsg}`, credentials.retryAfter, credentials.retryAfterHuman);
      }
      if (excludeConnectionIds.size === 0) {
        log.error("AUTH", `No credentials for provider: ${providerId}`);
        return errorResponse(HTTP_STATUS.BAD_REQUEST, publicMessage("no_credentials"));
      }
      log.warn("SEARCH", "No more accounts available", { provider: providerId });
      return lastFailure?.response ?? errorResponse(HTTP_STATUS.SERVICE_UNAVAILABLE, "All accounts unavailable");
    }

    log.info("AUTH", `\x1b[32mUsing ${providerId} account: ${redactAccountName(credentials.connectionName, credentials.connectionId)}\x1b[0m`);

    const routingFailure = getSearchAccountTransportFailure(credentials, providerConfig, null,
      coreBody.provider_options?.baseUrl ? undefined : providerId);
    if (routingFailure) {
      log.error("SEARCH", routingFailure.error);
      return routingFailure.response;
    }

    let refreshedCredentials;
    try {
      refreshedCredentials = await checkAndRefreshToken(credentialProviderId, credentials, { signal: request.signal });
    } catch (error) {
      if (request.signal.aborted) return cancelledResponse();
      const denied = providerAccessDetails(error?.[ACCESS_DECISION], credentialProviderId);
      if (denied) return localFailureResponse(denied.status, denied.message, { code: denied.code });
      throw error;
    }
    if (request.signal.aborted) return cancelledResponse();
    const writeFence = refreshedCredentials._writeFence && { ...refreshedCredentials._writeFence, signal: request.signal };

    let proxyOptions = null;
    let access;
    if (providerId === "antigravity") {
      const model = groundingModel;
      proxyOptions = getAccountRoutingPolicy(refreshedCredentials);
      try {
        access = await verifyGoogleAccess({
          googleAccount: refreshedCredentials._writeFence?.connection ?? refreshedCredentials,
          connectionId: credentials.connectionId, accessToken: refreshedCredentials.accessToken,
          projectId: refreshedCredentials.projectId, provider: providerId, model,
          wireModel: stripThinkingSuffix(getModelUpstreamId("ag", model)),
          proxyOptions, signal: request.signal, policy: settings.providerStrategies?.[providerId],
        });
      } catch {
        if (request.signal.aborted) return cancelledResponse();
      }
      if (request.signal.aborted) return cancelledResponse();
      if (!access?.eligible || !access.projectId) {
        logModelHold(credentials, access);
        if (access?.accountPolicyDenied) await recordProviderAccessFailure(credentials.connectionId, access.policyReason, writeFence);
        return localFailureResponse(access?.httpStatus || 503, "Google access for this search model could not be verified",
          access?.accountPolicyDenied ? { code: UPSTREAM_ACCOUNT_POLICY_DENIED } : undefined);
      }
    }
    if (credentials._healthWriteFence && !await revalidateAccountAdmission(credentials, refreshedCredentials, searchLockKey)) {
      if (request.signal.aborted) return cancelledResponse();
      excludeConnectionIds.add(credentials.connectionId);
      continue;
    }
    // Grounding must use the verified OAuth token, not an unrelated imported
    // API key. Only alter the transport copy, never the credential snapshot.
    if (access) refreshedCredentials = { ...refreshedCredentials, apiKey: null, projectId: access.projectId };
    // Dedicated search charges and credits are not text tokens. Only save
    // observed LLM usage when grounding went through a generation endpoint.
    let measured;
    const started = Date.now();
    const result = await handleSearchCore({
      body: coreBody,
      observeUsage: providerConfig ? undefined : tokens => { measured = tokens; },
      provider: resolvedProvider,
      providerConfig,
      proxyOptions,
      credentials: refreshedCredentials,
      signal: request.signal,
      log
    });

    if (measured && (hasIncurredUsage(measured) || measured.cost !== undefined || result.success)) {
      try {
        const receipt = await enqueueRequestUsage({
          eventId: crypto.randomUUID(), timestamp: new Date(started).toISOString(),
          endpoint: new URL(request.url).pathname, connectionId: credentials.connectionId, apiKey,
          provider: providerId, model: requestedModel || resolvedProvider.searchViaChat.defaultModel, tokens: measured,
          status: request.signal.aborted ? "aborted" : result.success ? "ok" : "error",
        });
        if (receipt?.accepted === false) throw new Error("Usage was not accepted");
      } catch {
        return localFailureResponse(503, "Usage accounting could not be accepted", { code: "usage_acceptance_failed" });
      }
    }
    if (request.signal.aborted) return cancelledResponse();
    const { diagnostics } = result;
    const policyReason = diagnostics?.[ACCESS_DECISION];
    if (["antigravity", "gemini"].includes(providerId) && [401, 403].includes(result.status)) {
      const policyDenied = diagnostics?.code === UPSTREAM_ACCOUNT_POLICY_DENIED && !!policyReason;
      if (access && result.status === 403 && (policyDenied || !diagnostics?.requestScoped)) {
        const hold = blockGoogleAccess(credentials.connectionId, refreshedCredentials.accessToken, providerId, proxyOptions, {
          access, wireModel: access.wireModel, projectId: access.projectId, code: diagnostics?.code, policyReason,
        });
        logModelHold(credentials, hold);
        if (policyDenied) await recordProviderAccessFailure(credentials.connectionId, policyReason, writeFence);
      }
      return localFailureResponse(result.status, "Google denied search access",
        policyDenied ? { code: UPSTREAM_ACCOUNT_POLICY_DENIED } : undefined);
    }
    if (policyReason) {
      await recordProviderAccessFailure(credentials.connectionId, policyReason, writeFence);
      return localFailureResponse(result.status, diagnostics.message, { code: diagnostics.code });
    }
    if (providerId === "antigravity" && result.status === 404) {
      return localFailureResponse(404, "Google search model or project unavailable");
    }
    if (result.localFailure) return result.response;

    if (result.success) {
      if (access) clearGoogleModelBackoff(access);
      // A failed health write must never turn a paid result into a retry.
      try { await clearAccountError(credentials.connectionId, credentials, searchLockKey); }
      catch { log.warn("SEARCH", "Could not clear account state after successful search"); }
      return request.signal.aborted ? cancelledResponse() : result.response;
    }

    if (result.errorScope === "request") return result.response;

    const reset = diagnostics?.resetsAtMs;
    const { shouldFallback } = await markAccountUnavailable(credentials.connectionId, result.status, result.error, credentialProviderId, searchLockKey,
      ...(reset || credentials._healthWriteFence ? [reset ?? null, null, credentials._healthWriteFence] : []));

    if (request.signal.aborted) return cancelledResponse();
    if (shouldFallback) {
      log.warn("AUTH", `Account ${redactAccountName(credentials.connectionName, credentials.connectionId)} unavailable (${result.status}), trying fallback`);
      excludeConnectionIds.add(credentials.connectionId);
      lastFailure = result;
      continue;
    }

    return result.response;
  }
});
