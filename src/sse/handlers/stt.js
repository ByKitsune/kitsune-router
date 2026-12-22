import { nativeProfilesOnly } from "open-sse/services/nativeProfileGuard.js";
import { withAccountLoad } from "../services/accountLoad.js";
import {
  extractApiKey, isValidApiKey,
  getProviderCredentials, markAccountUnavailable,
} from "../services/auth.js";
import { getSettings, isApiKeyRequired } from "@/lib/localDb";
import { getModelInfo } from "../services/model.js";
import { handleSttCore } from "open-sse/handlers/sttCore.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import * as log from "../utils/logger.js";
import { redactAccountName } from "@/shared/utils/accountRedaction.js";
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
  return new Response(bytes, { headers: contentType ? { "Content-Type": contentType } : undefined }).formData();
}

// Providers requiring credentials for STT
const CREDENTIALED_PROVIDERS = new Set(
  Object.entries(AI_PROVIDERS)
    .filter(([, p]) => p.serviceKinds?.includes("stt") && !p.noAuth && p.sttConfig?.authType !== "none")
    .map(([id]) => id)
);

export async function handleStt(request) {
  const cancelledResponse = () => errorResponse(499, "Client closed request");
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
    log.request("POST", `/v1/audio/transcriptions | ${modelStr}`);

    const modelInfo = await getModelInfo(modelStr);
    if (request.signal?.aborted) return cancelledResponse();
    if (!modelInfo.provider) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");

    const { provider, model } = modelInfo;
    const retirement = getRetiredModelResponse(provider, model, "stt");
    if (retirement) return retirement;
    log.info("ROUTING", `Provider: ${provider}, Model: ${model}`);

    // noAuth providers
    if (!CREDENTIALED_PROVIDERS.has(provider)) {
      if (nativeProfilesOnly()) return errorResponse(HTTP_STATUS.BAD_REQUEST, "A configured profile is required");
      const result = await handleSttCore({ provider, model, formData, sttConfig: AI_PROVIDERS[provider]?.sttConfig, signal: request.signal });
      if (request.signal?.aborted || result.status === 499) return cancelledResponse();
      if (result.success) return result.response;
      return errorResponse(result.status || HTTP_STATUS.BAD_GATEWAY, result.error || "STT failed");
    }

    // Credentialed — fallback loop
    const excludeConnectionIds = new Set();
    let lastError = null;
    let lastStatus = null;

    while (true) {
      if (request.signal?.aborted) return cancelledResponse();
      const credentials = await getProviderCredentials(provider, excludeConnectionIds, model, { accountLoad, signal: request.signal });
      if (request.signal?.aborted) return cancelledResponse();

      if (!credentials || credentials.allRateLimited) {
        if (credentials?.allRateLimited) {
          const msg = lastError || credentials.lastError || "Unavailable";
          const status = lastStatus || Number(credentials.lastErrorCode) || HTTP_STATUS.SERVICE_UNAVAILABLE;
          return unavailableResponse(status, `[${provider}/${model}] ${msg}`, credentials.retryAfter, credentials.retryAfterHuman);
        }
        if (excludeConnectionIds.size === 0) return errorResponse(HTTP_STATUS.BAD_REQUEST, publicMessage("no_credentials"));
        return errorResponse(lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE, lastError || "All accounts unavailable");
      }

      log.info("AUTH", `\x1b[32mUsing ${provider} account: ${redactAccountName(credentials.connectionName, credentials.connectionId)}\x1b[0m`);

      const result = await handleSttCore({ provider, model, formData, credentials, sttConfig: AI_PROVIDERS[provider]?.sttConfig, signal: request.signal });

      if (request.signal?.aborted || result.status === 499) return cancelledResponse();
      if (result.localFailure) return result.response;

      if (result.success) return result.response;

      const { shouldFallback } = await markAccountUnavailable(credentials.connectionId, result.status, result.error, provider, model);
      if (shouldFallback) {
        excludeConnectionIds.add(credentials.connectionId);
        lastError = result.error;
        lastStatus = result.status;
        continue;
      }
      return result.response || errorResponse(result.status, result.error);
    }
  }));
}
