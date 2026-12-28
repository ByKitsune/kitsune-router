import { withAccountLoad } from "../services/accountLoad.js";
import { getProviderCredentials, clearAccountError, extractApiKey, isValidApiKey } from "../services/auth.js";
import { getSettings, isApiKeyRequired } from "@/lib/localDb";
import { getModelInfo } from "../services/model.js";
import { getEmbeddingAdapter } from "open-sse/handlers/embeddingProviders/index.js";
import { prepareEmbeddingRequest } from "open-sse/handlers/embeddingProviders/request.js";
import { FETCH_CONNECT_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { handleEmbeddingsCore } from "open-sse/handlers/embeddingsCore.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { getAccountRoutingPolicy } from "open-sse/utils/accountTransport.js";
import * as log from "../utils/logger.js";
import { publicMessage } from "open-sse/utils/clientErrors.js";
import { withInferenceLimit } from "@/lib/rateLimit/inferenceLimit.js";
import { withInferenceJsonBody } from "../utils/inferenceJson.js";
import { getRetiredModelResponse } from "../utils/modelLifecycle.js";
import { redactAccount } from "@/shared/utils/accountRedaction.js";
import { acceptMeasurements, cancelledResponse, providerWindow, quotaFallback, runAccountAttempt, terminalResponse } from "./embeddingVideoAttempt.js";

export async function handleEmbeddings(request, { requiredConnectionId } = {}) {
  const { signal } = request;
  if (signal?.aborted) return cancelledResponse();
  const apiKey = extractApiKey(request);
  const settings = await getSettings();
  if (signal?.aborted) return cancelledResponse();
  if (isApiKeyRequired(settings)) {
    if (!apiKey) {
      log.warn("AUTH", "Missing API key (requireApiKey=true)");
      return errorResponse(401, "Missing API key");
    }
    const valid = await isValidApiKey(apiKey);
    if (signal?.aborted) return cancelledResponse();
    if (!valid) {
      log.warn("AUTH", "Invalid API key (requireApiKey=true)");
      return errorResponse(401, "Invalid API key");
    }
  }
  return withInferenceLimit(request, apiKey, () => withInferenceJsonBody(request,
    body => handleAdmittedEmbeddings(request, body, apiKey, requiredConnectionId)));
}

const handleAdmittedEmbeddings = withAccountLoad(async (accountLoad, request, body, apiKey, requiredConnectionId) => {
  const { signal, deadline, clientSignal, stopped } = providerWindow(request.signal, FETCH_CONNECT_TIMEOUT_MS, 502, "Upstream response timed out");
  const endpoint = new URL(request.url).pathname;
  if (typeof body.model !== "string" || !body.model.trim()) return errorResponse(400, "Missing model");
  if (!body.input) return errorResponse(400, "Missing required field: input");
  const { provider, model } = await getModelInfo(body.model);
  if (signal.aborted) return stopped();
  if (!provider) return errorResponse(400, "Invalid model format");
  const retirement = getRetiredModelResponse(provider, model, "embedding");
  if (retirement) return retirement;
  // No selection, quota probe or proactive OAuth refresh for unsupported routes.
  if (!getEmbeddingAdapter(provider)) return errorResponse(400, publicMessage("provider_unsupported_modality"));
  const prepared = prepareEmbeddingRequest(body, provider, model);
  if (prepared.error) return terminalResponse(400, prepared.error, { code: "invalid_parameter", param: prepared.param });

  const excludeConnectionIds = new Set();
  let lastRejection;
  while (true) {
    if (signal.aborted) return stopped();
    const selected = await getProviderCredentials(provider, excludeConnectionIds, model, {
      service: "embedding", accountLoad, signal,
      ...(requiredConnectionId && { requiredConnectionId, probeOnly: true }),
    });
    if (signal.aborted) return stopped();
    if (!selected || selected.allRateLimited) {
      if (lastRejection) return lastRejection;
      if (selected?.allRateLimited) {
        return unavailableResponse(Number(selected.lastErrorCode) || 503, publicMessage("all_accounts_unavailable"), selected.retryAfter, selected.retryAfterHuman);
      }
      return errorResponse(400, publicMessage("no_credentials"));
    }
    if (requiredConnectionId && selected.connectionId !== requiredConnectionId) {
      return errorResponse(409, "The selected connection is unavailable");
    }

    const timestamp = new Date().toISOString();
    const result = await runAccountAttempt(selected, { provider, model, signal, proxyOptions: getAccountRoutingPolicy(selected) },
      options => handleEmbeddingsCore({ ...options, body, prepared, modelInfo: { provider, model }, clientSignal, deadline, log }));
    const accountingError = await acceptMeasurements(result, {
      provider, model, connectionId: selected.connectionId, apiKey, endpoint, timestamp, signal: clientSignal, embedding: true,
    });
    if (accountingError) return accountingError;
    if (signal.aborted) return stopped();
    if (result.status === 499) return cancelledResponse();
    if (result.success) {
      await clearAccountError(selected.connectionId, selected, model);
      return signal.aborted ? stopped() : result.response;
    }
    if (requiredConnectionId || !await quotaFallback(result, selected, provider, model)) {
      return signal.aborted ? stopped() : result.response;
    }
    if (signal.aborted) return stopped();
    log.warn("AUTH", `Account acc_${redactAccount(selected.connectionId)} unavailable (${result.status}), trying fallback`);
    excludeConnectionIds.add(selected.connectionId);
    lastRejection = result.response;
  }
});
