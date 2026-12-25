import { nativeProfilesOnly } from "open-sse/services/nativeProfileGuard.js";
import { withAccountLoad } from "../services/accountLoad.js";
import {
  extractApiKey, isValidApiKey,
  getProviderCredentials, markAccountUnavailable, clearAccountError, revalidateAccountAdmission,
} from "../services/auth.js";
import { getSettings, isApiKeyRequired } from "@/lib/localDb";
import { getModelInfo, getComboModels } from "../services/model.js";
import { handleTtsCore } from "open-sse/handlers/ttsCore.js";
import { getTtsAdapter } from "open-sse/handlers/ttsProviders/index.js";
import { discardTtsBody } from "open-sse/handlers/ttsProviders/_base.js";
import { speechParameters } from "open-sse/handlers/ttsProviders/parameters.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { handleComboChat } from "open-sse/services/combo.js";
import * as log from "../utils/logger.js";
import { runAudioAttempt } from "./audioAttempt.js";
import { audioTerminal } from "open-sse/handlers/audioTransport.js";
import { publicMessage } from "open-sse/utils/clientErrors.js";
import { withInferenceLimit } from "@/lib/rateLimit/inferenceLimit.js";
import { withInferenceJsonBody } from "../utils/inferenceJson.js";
import { getRetiredModelResponse } from "../utils/modelLifecycle.js";

// Derived from providers.js: any TTS provider not noAuth requires stored credentials
const CREDENTIALED_PROVIDERS = new Set(
  Object.entries(AI_PROVIDERS)
    .filter(([, p]) => p.serviceKinds?.includes("tts") && !p.noAuth && p.ttsConfig?.authType !== "none")
    .map(([id]) => id)
);

export async function handleTts(request) {
  const cancelled = () => audioTerminal(499, "Client closed request").response;
  if (request.signal?.aborted) return cancelled();
  const apiKey = extractApiKey(request);
  const settings = await getSettings();
  if (request.signal?.aborted) return cancelled();
  if (isApiKeyRequired(settings)) {
    if (!apiKey) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
    const valid = await isValidApiKey(apiKey);
    if (request.signal?.aborted) return cancelled();
    if (!valid) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
  }

  return withInferenceLimit(request, apiKey, () => withInferenceJsonBody(request, async body => {
    if (request.signal?.aborted) return cancelled();
    const url = new URL(request.url);
    const modelStr = body.model;
    const responseFormat = url.searchParams.get("response_format") ?? body.response_format;
    const language = body.language || "";
    const style = body.style || "";
    if (typeof modelStr !== "string" || !modelStr.trim()) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing model");
    if (typeof body.input !== "string" || !body.input.trim()) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: input");
    if (responseFormat != null && typeof responseFormat !== "string") return errorResponse(400, "Expected a speech response format", { param: "response_format" });
    if (typeof language !== "string" || typeof style !== "string") return errorResponse(400, "Speech language and style must be strings");
    log.request("POST", url.pathname);

    // Combo expansion: model may be a combo name → run fallback/round-robin across models
    const comboModels = await getComboModels(modelStr);
    if (request.signal?.aborted) return cancelled();
    if (comboModels) {
      const comboStrategies = settings.comboStrategies || {};
      const comboStrategy = comboStrategies[modelStr]?.fallbackStrategy || settings.comboStrategy || "fallback";
      const comboStickyLimit = settings.comboStickyRoundRobinLimit;
      log.info("TTS", `Combo "${modelStr}" with ${comboModels.length} models (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
      const combo = handleComboChat({
        body,
        models: comboModels,
        handleSingleModel: (b, m) => handleSingleModelTts(b, m, responseFormat, language, style, request.signal, apiKey),
        log,
        signal: request.signal,
        comboName: modelStr,
        comboStrategy,
        comboStickyLimit,
      });
      // Retain the existing public abort response while the combo stops its
      // own backoff/peek. Attempts check the same signal; only adapters with
      // a signal contract can stop their underlying provider operation.
      let onAbort;
      const abort = new Promise((resolve) => {
        onAbort = () => resolve(cancelled());
        request.signal?.addEventListener("abort", onAbort, { once: true });
        if (request.signal?.aborted) onAbort();
      });
      try { return await Promise.race([combo, abort]); }
      finally { request.signal?.removeEventListener("abort", onAbort); }
    }

    return handleSingleModelTts(body, modelStr, responseFormat, language, style, request.signal, apiKey);
  }));
}

const handleSingleModelTts = withAccountLoad(async (accountLoad, body, modelStr, responseFormat, language, style, signal, apiKey) => {
  const cancelled = () => audioTerminal(499, "Client closed request").response;
  if (signal?.aborted) return cancelled();
  const modelInfo = await getModelInfo(modelStr);
  if (signal?.aborted) return cancelled();
  if (!modelInfo.provider) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");

  const { provider, model } = modelInfo;
  if (typeof model !== "string" || !model.trim()) return errorResponse(400, "Missing speech model", { param: "model" });
  const voice = body.voice;
  const modelId = ["openai", "elevenlabs", "gemini", "fish-audio"].includes(provider) ? model.split("/", 1)[0] : model;
  const retirement = getRetiredModelResponse(provider, modelId, "tts");
  if (retirement) return retirement;
  const parameters = speechParameters(provider, model, responseFormat, body);
  if (parameters.success === false) return parameters.response;
  const format = parameters.responseFormat;
  log.info("ROUTING", `Speech provider: ${provider}`);
  const synthesize = credentials => runAudioAttempt("TTS", {
    provider, model, credentials, apiKey, signal,
  }, audio => provider === "ollama-local"
    ? getTtsAdapter(provider).synthesize(body.input, model, credentials, format, {
        signal, voice, speed: body.speed, instructions: body.instructions, audio,
      })
    : handleTtsCore({ provider, model, input: body.input, credentials, responseFormat: format, language, style, signal, voice, parameters, audio }));

  // noAuth providers — no credential needed
  if (!CREDENTIALED_PROVIDERS.has(provider)) {
    if (nativeProfilesOnly()) return errorResponse(HTTP_STATUS.BAD_REQUEST, "A configured profile is required");
    const result = await synthesize();
    if (signal?.aborted) { discardTtsBody(result.response); return cancelled(); }
    return result.response || errorResponse(result.status || HTTP_STATUS.BAD_GATEWAY, result.error || "TTS failed");
  }

  // Credentialed providers — fallback loop (same pattern as embeddings)
  const excludeConnectionIds = new Set();
  let lastRejection;

  while (true) {
    if (signal?.aborted) return cancelled();
    const credentials = await getProviderCredentials(provider, excludeConnectionIds, model, { accountLoad, signal, healthFence: true });
    if (signal?.aborted) return cancelled();

    if (!credentials || credentials.allRateLimited) {
      if (lastRejection) return lastRejection;
      if (credentials?.allRateLimited) {
        const status = Number(credentials.lastErrorCode) || HTTP_STATUS.SERVICE_UNAVAILABLE;
        return unavailableResponse(status, publicMessage("all_accounts_unavailable"), credentials.retryAfter, credentials.retryAfterHuman);
      }
      if (excludeConnectionIds.size === 0) return errorResponse(HTTP_STATUS.BAD_REQUEST, publicMessage("no_credentials"));
      return errorResponse(HTTP_STATUS.SERVICE_UNAVAILABLE, publicMessage("all_accounts_unavailable"));
    }

    if (credentials._healthWriteFence && !await revalidateAccountAdmission(credentials, credentials, model)) {
      if (signal?.aborted) return cancelled();
      excludeConnectionIds.add(credentials.connectionId);
      continue;
    }
    const result = await synthesize(credentials);

    if (signal?.aborted || result.status === 499) { discardTtsBody(result.response); return cancelled(); }
    if (result.localFailure) return result.response;
    if (result.success) {
      const clearHealth = async () => {
        if (signal?.aborted) return;
        try {
          await clearAccountError(credentials.connectionId, credentials, model, null, { preserveNewerHealth: true });
        } catch {
          log.warn("TTS", "Failed to update account health after successful synthesis");
        }
      };
      if (result.audioCompleted) {
        accountLoad.until(result.audioCompleted);
        void result.audioCompleted.then(complete => complete && clearHealth());
      } else await clearHealth();
      if (signal?.aborted) { discardTtsBody(result.response); return cancelled(); }
      return result.response;
    }

    const { shouldFallback } = await markAccountUnavailable(credentials.connectionId, result.status, result.error, provider, model,
      ...(credentials._healthWriteFence || result.resetsAtMs ? [result.resetsAtMs ?? null, null, credentials._healthWriteFence] : []));
    if (signal?.aborted) return cancelled();
    if (shouldFallback) {
      excludeConnectionIds.add(credentials.connectionId);
      lastRejection = result.response;
      continue;
    }
    return result.response || errorResponse(result.status, result.error);
  }
});
