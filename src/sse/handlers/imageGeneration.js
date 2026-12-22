import { nativeProfilesOnly } from "open-sse/services/nativeProfileGuard.js";
import { withAccountLoad } from "../services/accountLoad.js";
import { requiresOfficialAgent, officialAgentResponse } from "open-sse/services/antigravityAccess.js";
import {
  getProviderCredentials,
  markAccountUnavailable,
  clearAccountError,
  extractApiKey,
  isValidApiKey,
} from "../services/auth.js";
import { getSettings, isApiKeyRequired } from "@/lib/localDb";
import { getModelInfo, getComboModels } from "../services/model.js";
import { handleImageGenerationCore } from "open-sse/handlers/imageGenerationCore.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import { updateProviderCredentials, checkAndRefreshToken } from "../services/tokenRefresh.js";
import { handleComboChat } from "open-sse/services/combo.js";
import * as log from "../utils/logger.js";
import { randomUUID } from "node:crypto";
import { enqueueRequestUsage } from "@/lib/usageDb.js";
import { publicMessage } from "open-sse/utils/clientErrors.js";
import { withInferenceLimit } from "@/lib/rateLimit/inferenceLimit.js";
import { withInferenceJsonBody } from "../utils/inferenceJson.js";
import { getRetiredModelResponse } from "../utils/modelLifecycle.js";
import { getAccountRoutingPolicy } from "open-sse/utils/accountTransport.js";
import { withMediaKeepalive } from "./mediaKeepalive.js";

// Providers that don't require credentials (noAuth)
const NO_AUTH_PROVIDERS = new Set(["sdwebui", "comfyui"]);

// Each accepted image response contributes one request. Codex can deliver
// measured usage before its terminal event. Stream creation alone is not a
// completion, so only the terminal success callback may fill in a missing row.
function imageUsageRecorder({ provider, model, connectionId, apiKey, endpoint, clientSignal }) {
  const eventId = randomUUID();
  const timestamp = new Date().toISOString();
  let acceptance;
  function submit(tokens, status) {
    if (!acceptance) {
      acceptance = enqueueRequestUsage({
        eventId, timestamp, provider, model,
        connectionId: connectionId || undefined,
        apiKey: apiKey || undefined,
        endpoint: endpoint || null,
        tokens: structuredClone(tokens),
        status,
      }).catch(() => {
        log.error("IMAGE", "Durable usage acceptance failed");
        throw Object.assign(new Error("Usage accounting could not be accepted"), { code: "usage_acceptance_failed" });
      });
      acceptance.catch(() => {});
    }
    return acceptance;
  }
  return {
    get acceptance() { return acceptance; },
    onUsage(usage, terminal = {}) {
      if (acceptance) return acceptance;
      const input = usage?.prompt_tokens;
      const output = usage?.completion_tokens;
      if (usage?.estimated === true || !Number.isSafeInteger(input) || input < 0 ||
          !Number.isSafeInteger(output) || output < 0 || input + output === 0) return;
      return submit(usage, clientSignal?.aborted ? "aborted" : terminal.status || "success");
    },
    complete() {
      if (acceptance || clientSignal?.aborted) return acceptance;
      // No measured counts means no tariff estimate, including for free models.
      return submit({ token_counts_missing: true }, "success");
    },
  };
}

/**
 * Handle image generation request
 * @param {Request} request
 */
export async function handleImageGeneration(request) {
  const binaryOutput = new URL(request.url).searchParams.get("response_format") === "binary";
  const wantsStream = (request.headers.get("accept") || "").includes("text/event-stream");
  // Binary and SSE-streamed responses carry their own early bytes; only the
  // synchronous JSON path needs keepalive padding against proxy timeouts
  // (decolua/9router#6032).
  if (binaryOutput || wantsStream) return handleImageGenerationInner(request);
  return withMediaKeepalive(handleImageGenerationInner(request));
}

async function handleImageGenerationInner(request) {
  const cancelled = () => errorResponse(499, "Client closed request");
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
    const url = new URL(request.url);
    const preferredConnectionId = request.headers.get("x-connection-id") || null;
    const wantsStream = (request.headers.get("accept") || "").includes("text/event-stream");
    const binaryOutput = url.searchParams.get("response_format") === "binary";
    const modelStr = body.model;
    if (typeof modelStr !== "string" || !modelStr.trim()) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing or invalid model");
    if (body.prompt == null || body.prompt === "") return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: prompt");
    if (typeof body.prompt !== "string" || !body.prompt.trim()) return errorResponse(HTTP_STATUS.BAD_REQUEST, "prompt must be a nonempty string");

    // Combo expansion: model may be a combo name → run fallback/round-robin across models
    const comboModels = await getComboModels(modelStr);
    if (request.signal?.aborted) return cancelled();
    if (comboModels) {
      const comboStrategies = settings.comboStrategies || {};
      const comboStrategy = comboStrategies[modelStr]?.fallbackStrategy || settings.comboStrategy || "fallback";
      const comboStickyLimit = settings.comboStickyRoundRobinLimit;
      let usageFailureResponse;
      log.info("IMAGE", `Combo "${modelStr}" with ${comboModels.length} models (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
      return handleComboChat({
        body,
        models: comboModels,
        handleSingleModel: (b, m) => usageFailureResponse || handleSingleModelImage(b, m, {
          wantsStream, binaryOutput, preferredConnectionId, apiKey, endpoint: url.pathname, clientSignal: request.signal,
          googlePolicy: settings.providerStrategies?.antigravity,
          onUsageAcceptanceFailure: response => { usageFailureResponse = response; },
        }),
        log,
        signal: request.signal,
        comboName: modelStr,
        comboStrategy,
        comboStickyLimit,
      });
    }

    return handleSingleModelImage(body, modelStr, {
      wantsStream, binaryOutput, preferredConnectionId, apiKey, endpoint: url.pathname, clientSignal: request.signal,
      googlePolicy: settings.providerStrategies?.antigravity,
    });
  }));
}

const handleSingleModelImage = withAccountLoad(async (accountLoad, body, modelStr, { wantsStream, binaryOutput, preferredConnectionId, apiKey, endpoint, onUsageAcceptanceFailure, clientSignal, googlePolicy } = {}) => {
  const cancelled = () => errorResponse(499, "Client closed request");
  if (clientSignal?.aborted) return cancelled();
  const modelInfo = await getModelInfo(modelStr);
  if (clientSignal?.aborted) return cancelled();
  if (!modelInfo.provider) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");

  const { provider, model } = modelInfo;
  if (requiresOfficialAgent(provider)) return officialAgentResponse();
  const retirement = getRetiredModelResponse(provider, model, "image");
  if (retirement) return retirement;

  // noAuth providers — no credential needed
  if (NO_AUTH_PROVIDERS.has(provider)) {
    if (nativeProfilesOnly()) return errorResponse(HTTP_STATUS.BAD_REQUEST, "A configured profile is required");
    const recorder = imageUsageRecorder({ provider, model, apiKey, endpoint, clientSignal });
    const result = await handleImageGenerationCore({
      body, modelInfo: { provider, model }, credentials: null, binaryOutput, clientSignal,
      onUsage: recorder.onUsage, onRequestSuccess: recorder.complete,
    });
    if (!result.success && result.allowAccountFallback !== true) result.response.headers.set("x-should-retry", "false");
    // The combo can return 499 before a cancelled attempt's accounting settles.
    if (clientSignal?.aborted && result.diagnostics?.code === "usage_acceptance_failed") {
      log.error("IMAGE", "Durable usage acceptance failed after client cancellation");
    }
    if (result.localFailure) onUsageAcceptanceFailure?.(result.response);
    return result.response;
  }

  // Credentialed providers — fallback loop
  const excludeConnectionIds = new Set();
  let lastError = null;
  let lastStatus = null;

  while (true) {
    const credentials = await getProviderCredentials(provider, excludeConnectionIds, model, { accountLoad, preferredConnectionId, signal: clientSignal });
    if (clientSignal?.aborted) return cancelled();

    if (!credentials || credentials.allRateLimited) {
      if (credentials?.allRateLimited) {
        const errorMsg = lastError || credentials.lastError || "Unavailable";
        const status = lastStatus || Number(credentials.lastErrorCode) || HTTP_STATUS.SERVICE_UNAVAILABLE;
        return unavailableResponse(status, `[${provider}/${model}] ${errorMsg}`, credentials.retryAfter, credentials.retryAfterHuman);
      }
      if (excludeConnectionIds.size === 0) {
        return errorResponse(HTTP_STATUS.BAD_REQUEST, publicMessage("no_credentials"));
      }
      return errorResponse(lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE, lastError || "All accounts unavailable");
    }

    const proxyOptions = getAccountRoutingPolicy(credentials);
    let refreshedCredentials;
    try { refreshedCredentials = await checkAndRefreshToken(provider, credentials, { signal: clientSignal, proxyOptions }); }
    catch (error) {
      if (clientSignal?.aborted) return cancelled();
      if (error?.code === "STALE_CONNECTION_WRITE") {
        const response = errorResponse(503, "Credentials changed during refresh", { code: error.code });
        onUsageAcceptanceFailure?.(response);
        return response;
      }
      throw error;
    }
    if (clientSignal?.aborted) return cancelled();
    const recorder = imageUsageRecorder({
      provider, model, connectionId: credentials.connectionId, apiKey, endpoint, clientSignal,
    });

    const result = await handleImageGenerationCore({
      body,
      modelInfo: { provider, model },
      credentials: refreshedCredentials,
      streamToClient: wantsStream,
      binaryOutput,
      clientSignal,
      proxyOptions,
      googleAccess: provider === "antigravity" ? {
        connectionId: credentials.connectionId, projectId: credentials.projectId, policy: googlePolicy,
      } : undefined,
      onCredentialsRefreshed: async (newCreds) => {
        const committed = await updateProviderCredentials(credentials.connectionId, {
          accessToken: newCreds.accessToken,
          refreshToken: newCreds.refreshToken,
          providerSpecificData: newCreds.providerSpecificData,
          testStatus: "active"
        }, { expected: refreshedCredentials._writeFence });
        if (committed === false) throw Object.assign(new Error("Credentials changed during refresh"), { code: "STALE_CONNECTION_WRITE" });
      },
      onImageStream: accountLoad.until,
      onUsage: recorder.onUsage,
      onRequestSuccess: async () => {
        await recorder.complete();
        await clearAccountError(credentials.connectionId, credentials, model);
      }
    });
    if (!result.success && result.allowAccountFallback !== true) result.response.headers.set("x-should-retry", "false");

    if (recorder.acceptance) {
      try { await recorder.acceptance; }
      catch {
        void result.response?.body?.cancel().catch(() => {});
        const response = errorResponse(HTTP_STATUS.SERVICE_UNAVAILABLE, "Usage accounting could not be accepted", { code: "usage_acceptance_failed" });
        onUsageAcceptanceFailure?.(response);
        return response;
      }
    }
    if (result.localFailure) { onUsageAcceptanceFailure?.(result.response); return result.response; }
    if (clientSignal?.aborted || result.status === 499) return cancelled();
    if (result.success) return result.response;
    if (result.requestRejected) {
      result.response.headers.set("x-should-retry", "false");
      return result.response;
    }

    const { shouldFallback } = await markAccountUnavailable(credentials.connectionId, result.status, result.error, provider, model,
      ...(result.resetsAtMs == null ? [] : [result.resetsAtMs]));

    // A second account is safe only after an explicit pre-work rejection.
    // Transport/body/poll failures may follow an accepted, billable image job.
    if (result.allowAccountFallback === true && shouldFallback) {
      excludeConnectionIds.add(credentials.connectionId);
      lastError = result.error;
      lastStatus = result.status;
      continue;
    }

    result.response.headers.set("x-should-retry", "false");
    return result.response;
  }
});
