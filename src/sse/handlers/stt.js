import { nativeProfilesOnly } from "open-sse/services/nativeProfileGuard.js";
import { withAccountLoad } from "../services/accountLoad.js";
import {
  extractApiKey, isValidApiKey,
  getProviderCredentials, markAccountUnavailable, clearAccountError, revalidateAccountAdmission,
} from "../services/auth.js";
import { getSettings, isApiKeyRequired } from "@/lib/localDb";
import { getModelInfo } from "../services/model.js";
import { handleSttCore } from "open-sse/handlers/sttCore.js";
import { transcriptionParameters } from "open-sse/handlers/sttCore/parameters.js";
import { Response as MultipartResponse } from "undici/index.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import * as log from "../utils/logger.js";
import { runAudioAttempt } from "./audioAttempt.js";
import { audioTerminal } from "open-sse/handlers/audioTransport.js";
import { publicMessage } from "open-sse/utils/clientErrors.js";
import { withInferenceLimit } from "@/lib/rateLimit/inferenceLimit.js";
import { getRetiredModelResponse } from "../utils/modelLifecycle.js";
import { MAX_AUDIO_UPLOAD_BYTES } from "open-sse/config/mediaConfig.js";
import { MediaBodyError, readMediaBody } from "open-sse/utils/mediaBody.js";
import { REQUEST_BODY_LIMITS } from "@/shared/constants/requestBodyConfig.js";

async function readAudioForm(request) {
  if (!("body" in request)) return request.formData();
  const contentType = request.headers.get("content-type");
  const bytes = await readMediaBody(request, {
    signal: request.signal, maxBytes: MAX_AUDIO_UPLOAD_BYTES, timeoutMs: REQUEST_BODY_LIMITS.timeoutMs,
  });
  return new MultipartResponse(bytes, { headers: contentType ? { "Content-Type": contentType } : undefined }).formData();
}

// Providers requiring credentials for STT
const CREDENTIALED_PROVIDERS = new Set(
  Object.entries(AI_PROVIDERS)
    .filter(([, p]) => p.serviceKinds?.includes("stt") && !p.noAuth && p.sttConfig?.authType !== "none")
    .map(([id]) => id)
);

export async function handleStt(request, { requiredConnectionId = null } = {}) {
  const cancelledResponse = () => audioTerminal(499, "Client closed request").response;
  if (request.signal?.aborted) return cancelledResponse();
  const apiKey = extractApiKey(request);
  const settings = await getSettings();
  if (request.signal?.aborted) return cancelledResponse();
  if (isApiKeyRequired(settings)) {
    if (!apiKey) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
    const valid = await isValidApiKey(apiKey);
    if (request.signal?.aborted) return cancelledResponse();
    if (!valid) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
  }

  return withInferenceLimit(request, apiKey, withAccountLoad(async (accountLoad) => {
    if (request.signal?.aborted) return cancelledResponse();
    let formData;
    try { formData = await readAudioForm(request); }
    catch (error) {
      if (request.signal?.aborted) return cancelledResponse();
      if (error instanceof MediaBodyError) {
        const status = error.code === "media_body_timeout" ? 408 : error.code === "media_body_too_large" ? 413 : 400;
        return errorResponse(status, error.message);
      }
      return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid multipart form data");
    }
    if (request.signal?.aborted) return cancelledResponse();
    const modelStr = formData.get("model");
    if (typeof modelStr !== "string" || !modelStr.trim()) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing model");
    if (typeof formData.get("file")?.arrayBuffer !== "function") return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: file");
    log.request("POST", "/v1/audio/transcriptions");

    const modelInfo = await getModelInfo(modelStr);
    if (request.signal?.aborted) return cancelledResponse();
    if (!modelInfo.provider) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");

    const { provider, model } = modelInfo;
    const retirement = getRetiredModelResponse(provider, model, "stt");
    if (retirement) return retirement;
    if (requiredConnectionId !== null && (typeof requiredConnectionId !== "string" || !requiredConnectionId.trim()
      || !CREDENTIALED_PROVIDERS.has(provider))) {
      return errorResponse(HTTP_STATUS.BAD_REQUEST, publicMessage("no_credentials"));
    }
    const sttConfig = AI_PROVIDERS[provider]?.sttConfig;
    const parameters = transcriptionParameters(provider, model, formData, sttConfig);
    if (parameters.success === false) return parameters.response;
    log.info("ROUTING", `Transcription provider: ${provider}`);
    const transcribe = credentials => runAudioAttempt("STT", {
      provider, model, credentials, apiKey, signal: request.signal,
    }, audio => handleSttCore({ provider, model, formData, parameters, credentials, sttConfig, signal: request.signal, audio }));

    // noAuth providers
    if (!CREDENTIALED_PROVIDERS.has(provider)) {
      if (nativeProfilesOnly()) return errorResponse(HTTP_STATUS.BAD_REQUEST, "A configured profile is required");
      const result = await transcribe();
      if (request.signal?.aborted || result.status === 499) return cancelledResponse();
      return result.response || errorResponse(result.status || HTTP_STATUS.BAD_GATEWAY, result.error || "STT failed");
    }

    // Credentialed — fallback loop
    const excludeConnectionIds = new Set();
    let lastRejection;

    while (true) {
      if (request.signal?.aborted) return cancelledResponse();
      const credentials = await getProviderCredentials(provider, excludeConnectionIds, model, {
        accountLoad, signal: request.signal,
        ...(requiredConnectionId ? { requiredConnectionId, probeOnly: true } : {}),
      });
      if (request.signal?.aborted) return cancelledResponse();

      if (!credentials || credentials.allRateLimited) {
        if (lastRejection) return lastRejection;
        if (credentials?.allRateLimited) {
          const status = Number(credentials.lastErrorCode) || HTTP_STATUS.SERVICE_UNAVAILABLE;
          return unavailableResponse(status, publicMessage("all_accounts_unavailable"), credentials.retryAfter, credentials.retryAfterHuman);
        }
        if (excludeConnectionIds.size === 0) return errorResponse(HTTP_STATUS.BAD_REQUEST, publicMessage("no_credentials"));
        return errorResponse(HTTP_STATUS.SERVICE_UNAVAILABLE, publicMessage("all_accounts_unavailable"));
      }

      if (requiredConnectionId && credentials.connectionId !== requiredConnectionId) {
        return errorResponse(HTTP_STATUS.BAD_REQUEST, publicMessage("no_credentials"));
      }
      if (credentials._healthWriteFence && !await revalidateAccountAdmission(credentials, credentials, model)) {
        if (request.signal?.aborted) return cancelledResponse();
        if (requiredConnectionId) return errorResponse(HTTP_STATUS.SERVICE_UNAVAILABLE, publicMessage("no_credentials"));
        excludeConnectionIds.add(credentials.connectionId);
        continue;
      }
      const result = await transcribe(credentials);

      if (request.signal?.aborted || result.status === 499) return cancelledResponse();
      if (result.localFailure) return result.response;

      if (result.success) {
        const clearHealth = async () => {
          if (!credentials._healthWriteFence || request.signal?.aborted) return;
          try {
            await clearAccountError(credentials.connectionId, credentials, model, null, { preserveNewerHealth: true });
          } catch {
            log.warn("STT", "Failed to update account health after successful transcription");
          }
        };
        if (result.transcriptCompleted) {
          accountLoad.until(result.transcriptCompleted);
          void result.transcriptCompleted.then(complete => complete && clearHealth());
        } else await clearHealth();
        return request.signal?.aborted ? cancelledResponse() : result.response;
      }

      const { shouldFallback } = await markAccountUnavailable(credentials.connectionId, result.status, result.error, provider, model,
        ...(credentials._healthWriteFence || result.resetsAtMs ? [result.resetsAtMs ?? null, null, credentials._healthWriteFence] : []));
      if (request.signal?.aborted) return cancelledResponse();
      if (shouldFallback && !requiredConnectionId) {
        excludeConnectionIds.add(credentials.connectionId);
        lastRejection = result.response;
        continue;
      }
      return result.response || errorResponse(result.status, result.error);
    }
  }));
}
