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
import { getSettings, isApiKeyRequired } from "@/lib/localDb";
import { getModelInfo, getComboModels } from "../services/model.js";
import { handleImageGenerationCore } from "open-sse/handlers/imageGenerationCore.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import { updateProviderCredentials, checkAndRefreshToken } from "../services/tokenRefresh.js";
import { ACCESS_DECISION, providerAccessDetails } from "open-sse/services/providerAccess.js";
import { recordProviderAccessFailure } from "../services/providerAccessState.js";
import { handleComboChat } from "open-sse/services/combo.js";
import * as log from "../utils/logger.js";
import { randomUUID } from "node:crypto";
import { enqueueRequestUsage } from "@/lib/usageDb.js";
import { publicMessage } from "open-sse/utils/clientErrors.js";
import { withInferenceLimit } from "@/lib/rateLimit/inferenceLimit.js";
import { withInferenceJsonBody } from "../utils/inferenceJson.js";
import { getRetiredModelResponse } from "../utils/modelLifecycle.js";
import { discardAccountResponse, getAccountRoutingPolicy } from "open-sse/utils/accountTransport.js";
import { withMediaKeepalive } from "./mediaKeepalive.js";
import { REQUEST_BODY_LIMITS } from "@/shared/constants/requestBodyConfig.js";
import { MAX_IMAGE_BYTES, MAX_IMAGE_REFERENCES } from "open-sse/config/mediaConfig.js";
import { MediaBodyError, readMediaBody } from "open-sse/utils/mediaBody.js";
import { detectImageMime } from "open-sse/translator/concerns/image.js";
import { imageFailureStatus, imageInterruption, runImageRequest, waitForImage } from "open-sse/handlers/imageProviders/lifecycle.js";

// Providers that don't require credentials (noAuth)
const NO_AUTH_PROVIDERS = new Set(["sdwebui", "comfyui"]);

// Never convert a failed local state operation into a provider error, expose
// storage diagnostics, or let it authorize a second paid submission.
async function imageAccountState(write) {
  try {
    return await write();
  } catch {
    log.error("IMAGE", "Could not update or verify image account state");
    throw Object.assign(new Error(publicMessage("internal")), { code: "image_account_state_failed" });
  }
}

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
      }).then(receipt => {
        if (receipt?.accepted === false) throw new Error("Usage was not accepted");
        return receipt;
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
      if (usage?.estimated === true || usage?.usage_invalid || usage?.cache_write_invalid) return;
      if (usage?.token_counts_missing === true) {
        if (!Number.isFinite(usage.cost) || usage.cost < 0) return;
      } else if (usage?.token_counts_partial === true) {
        if (!Number.isSafeInteger(usage.total_tokens) || usage.total_tokens <= 0 ||
            [input, output].some(n => n !== undefined && (!Number.isSafeInteger(n) || n < 0 || n > usage.total_tokens))) return;
      } else if (!Number.isSafeInteger(input) || input < 0 || !Number.isSafeInteger(output) || output < 0 ||
          !Number.isSafeInteger(input + output) || (input + output === 0 && usage.total_tokens !== 0)) return;
      return submit(usage, clientSignal?.aborted ? imageFailureStatus(clientSignal) : terminal.status || "success");
    },
    complete() {
      if (acceptance || clientSignal?.aborted) return acceptance;
      // No measured counts means no tariff estimate, including for free models.
      return submit({ token_counts_missing: true }, "success");
    },
  };
}

const numericFields = new Set(["n", "output_compression", "partial_images", "frame_count", "frame_duration_ms"]);
const textFields = new Set(["model", "prompt", "size", "quality", "style", "response_format", "output_format", "background",
  "moderation", "input_fidelity", "aspect_ratio", "resolution", "complexity", "user"]);

async function withImageBody(request, signal, run) {
  const contentType = request.headers.get("content-type") || "";
  if (!/^multipart\/form-data(?:\s*;|$)/i.test(contentType)) {
    const input = "body" in request ? { body: request.body, headers: request.headers, signal } : request;
    return withInferenceJsonBody(input, run);
  }
  const encoding = request.headers.get("content-encoding");
  if (encoding && encoding.trim().toLowerCase() !== "identity") return errorResponse(415, "Unsupported multipart Content-Encoding");
  const body = Object.create(null);
  try {
    const bytes = await readMediaBody(request, {
      signal, maxBytes: REQUEST_BODY_LIMITS.maxWireBytes, timeoutMs: REQUEST_BODY_LIMITS.timeoutMs,
    });
    const length = request.headers.get("content-length");
    if (length != null && Number(length) !== bytes.length) return errorResponse(400, "Incomplete multipart request");
    const form = await new Response(bytes, { headers: { "content-type": contentType } }).formData();
    for (const [field, value] of form) {
      signal.throwIfAborted();
      const reference = field === "image" || field === "image[]" || field === "images";
      if (!reference && Object.hasOwn(body, field)) return errorResponse(400, "Duplicate image request field");
      if (reference || field === "mask") {
        if (reference && body.images?.length >= MAX_IMAGE_REFERENCES) return errorResponse(400, "Too many reference images");
        let image = value;
        if (typeof value !== "string") {
          if (value.size > MAX_IMAGE_BYTES) return errorResponse(413, "Reference image exceeds size limit");
          const data = Buffer.from(await value.arrayBuffer());
          const mime = detectImageMime(data);
          if (!mime) return errorResponse(400, "Invalid image upload");
          image = `data:${mime};base64,${data.toString("base64")}`;
        }
        if (reference) (body.images ??= []).push(image);
        else body.mask = image;
      } else if (typeof value !== "string") return errorResponse(400, "Unexpected file in image request");
      else if (textFields.has(field)) body[field] = value;
      else if (numericFields.has(field) && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))) body[field] = Number(value);
      else if (field === "stream" && (value === "true" || value === "false")) body.stream = value === "true";
      else return errorResponse(400, "Unsupported or invalid multipart image field");
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof MediaBodyError) {
      const status = error.code === "media_body_timeout" ? 408 : error.code === "media_body_too_large" ? 413 : 400;
      return errorResponse(status, error.message);
    }
    return errorResponse(400, "Invalid multipart image request");
  }
  signal.throwIfAborted();
  return run(body);
}

export function handleImageGeneration(request, { edit = false, requiredConnectionId } = {}) {
  return runImageRequest(request.signal, deadline => handleImageGenerationInner(request, deadline, edit, requiredConnectionId));
}

async function handleImageGenerationInner(request, imageDeadline, edit, requiredConnectionId) {
  const { signal: clientSignal } = imageDeadline;
  const apiKey = extractApiKey(request);
  const settings = await getSettings();
  clientSignal.throwIfAborted();
  if (isApiKeyRequired(settings)) {
    if (!apiKey) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
    const valid = await isValidApiKey(apiKey);
    clientSignal.throwIfAborted();
    if (!valid) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
  }

  return withInferenceLimit(request, apiKey, () => withImageBody(request, clientSignal, body => {
    clientSignal.throwIfAborted();
    const url = new URL(request.url);
    const modelStr = body.model;
    if (typeof modelStr !== "string" || !modelStr.trim()) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing or invalid model");
    if (body.prompt == null || body.prompt === "") return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: prompt");
    if (typeof body.prompt !== "string" || !body.prompt.trim()) return errorResponse(HTTP_STATUS.BAD_REQUEST, "prompt must be a nonempty string");
    if (edit && body.image == null && body.images == null && body.image_url == null && body["image[]"] == null) {
      return errorResponse(HTTP_STATUS.BAD_REQUEST, "Image edits require a reference image");
    }
    if (body.stream != null && typeof body.stream !== "boolean") return errorResponse(400, "stream must be a boolean");
    const wantsStream = body.stream === true || (request.headers.get("accept") || "").includes("text/event-stream");
    const binaryOutput = url.searchParams.get("response_format") === "binary";
    const options = {
      wantsStream, binaryOutput, apiKey, endpoint: url.pathname, clientSignal, imageDeadline,
      requiredConnectionId, preferredConnectionId: requiredConnectionId || request.headers.get("x-connection-id") || null,
      googlePolicy: settings.providerStrategies?.antigravity,
    };
    const result = dispatchImage(body, settings, options);
    // Never add JSON whitespace to a binary payload or a requested SSE stream.
    return wantsStream || binaryOutput ? result : withMediaKeepalive(waitForImage(result, clientSignal, discardAccountResponse));
  }));
}

async function dispatchImage(body, settings, options) {
  const { clientSignal } = options;
  const modelStr = body.model;
  const comboModels = options.requiredConnectionId ? null : await getComboModels(modelStr);
  clientSignal.throwIfAborted();
  const attempt = async (input, route) => {
    try {
      return await handleSingleModelImage(input, route, options);
    } catch {
      if (clientSignal.aborted) return imageInterruption(clientSignal).response;
      // A storage or account-state exception after dispatch is not proof that
      // the upstream rejected a job. The shared combo retries thrown errors.
      log.error("IMAGE", "Image request failed during account processing");
      const response = errorResponse(503, publicMessage("internal"), { code: "image_request_failed" });
      response.headers.set("x-should-retry", "false");
      return response;
    }
  };
  if (!comboModels) return attempt(body, modelStr);
  const comboStrategy = settings.comboStrategies?.[modelStr]?.fallbackStrategy || settings.comboStrategy || "fallback";
  const comboStickyLimit = settings.comboStickyRoundRobinLimit;
  log.info("IMAGE", `Combo "${modelStr}" with ${comboModels.length} models (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
  return handleComboChat({
    body, models: comboModels, log, signal: clientSignal, comboName: modelStr, comboStrategy, comboStickyLimit,
    handleSingleModel: attempt,
  });
}

const handleSingleModelImage = withAccountLoad(async (accountLoad, body, modelStr, {
  wantsStream, binaryOutput, preferredConnectionId, requiredConnectionId, apiKey, endpoint, clientSignal, imageDeadline, googlePolicy,
}) => {
  const cancelled = () => imageInterruption(clientSignal).response;
  if (clientSignal.aborted) return cancelled();
  const modelInfo = await getModelInfo(modelStr);
  if (clientSignal?.aborted) return cancelled();
  if (!modelInfo.provider) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");

  const { provider, model } = modelInfo;
  if (requiresOfficialAgent(provider)) return officialAgentResponse();
  const retirement = getRetiredModelResponse(provider, model, "image");
  if (retirement) {
    retirement.headers.set("x-should-retry", "false");
    return retirement;
  }

  // noAuth providers — no credential needed
  if (NO_AUTH_PROVIDERS.has(provider)) {
    if (requiredConnectionId) return errorResponse(409, "The selected connection is unavailable");
    if (nativeProfilesOnly()) return errorResponse(HTTP_STATUS.BAD_REQUEST, "A configured profile is required");
    const recorder = imageUsageRecorder({ provider, model, apiKey, endpoint, clientSignal });
    const result = await handleImageGenerationCore({
      body, modelInfo: { provider, model }, credentials: null, binaryOutput, clientSignal, imageDeadline,
      onUsage: recorder.onUsage, onRequestSuccess: recorder.complete,
    });
    if (!result.success && result.allowAccountFallback !== true) result.response.headers.set("x-should-retry", "false");
    // The combo can return 499 before a cancelled attempt's accounting settles.
    if (clientSignal?.aborted && result.diagnostics?.code === "usage_acceptance_failed") {
      log.error("IMAGE", "Durable usage acceptance failed after client cancellation");
    }
    return result.response;
  }

  // Credentialed providers — fallback loop
  const excludeConnectionIds = new Set();
  let lastRejection;

  while (true) {
    if (clientSignal.aborted) return cancelled();
    const credentials = await waitForImage(getProviderCredentials(provider, excludeConnectionIds, model, {
      accountLoad, preferredConnectionId, signal: clientSignal,
      ...(requiredConnectionId && { requiredConnectionId, probeOnly: true }),
    }), clientSignal);
    if (clientSignal?.aborted) return cancelled();

    if (!credentials || credentials.allRateLimited) {
      if (lastRejection) {
        // Keep the typed upstream diagnostic and quota reset distinct from
        // when the router can try another account in the pool.
        const retryAt = Date.parse(credentials?.retryAfter);
        if (Number.isFinite(retryAt) && retryAt > Date.now()) {
          lastRejection.headers.set("Retry-After", String(Math.ceil((retryAt - Date.now()) / 1000)));
        }
        return lastRejection;
      }
      if (credentials?.allRateLimited) {
        const status = Number(credentials.lastErrorCode) || HTTP_STATUS.SERVICE_UNAVAILABLE;
        return unavailableResponse(status, publicMessage("all_accounts_unavailable"), credentials.retryAfter, credentials.retryAfterHuman);
      }
      return errorResponse(HTTP_STATUS.BAD_REQUEST, publicMessage("no_credentials"));
    }

    if (requiredConnectionId && credentials.connectionId !== requiredConnectionId) {
      return errorResponse(409, "The selected connection is unavailable");
    }
    const proxyOptions = getAccountRoutingPolicy(credentials);
    let refreshedCredentials;
    try {
      refreshedCredentials = await waitForImage(checkAndRefreshToken(provider, credentials, { signal: clientSignal, proxyOptions }), clientSignal);
      if (credentials._healthWriteFence && !await revalidateAccountAdmission(credentials, refreshedCredentials, model)) {
        throw Object.assign(new Error("Credentials changed during refresh"), { code: "STALE_CONNECTION_WRITE" });
      }
    } catch (error) {
      if (clientSignal?.aborted) return cancelled();
      const denied = providerAccessDetails(error?.providerAccessFailure, provider);
      if (denied) {
        const response = errorResponse(denied.status, denied.message, denied);
        response.headers.set("x-should-retry", "false");
        return response;
      }
      if (error?.code === "STALE_CONNECTION_WRITE") {
        const response = errorResponse(503, "Credentials changed during refresh", { code: error.code });
        response.headers.set("x-should-retry", "false");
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
      imageDeadline,
      proxyOptions,
      checkAdmission: credentials._healthWriteFence ? () => imageAccountState(() => revalidateAccountAdmission(credentials, refreshedCredentials, model)) : null,
      googleAccess: provider === "antigravity" ? {
        connectionId: credentials.connectionId, projectId: credentials.projectId, policy: googlePolicy,
      } : undefined,
      onCredentialsRefreshed: async (newCreds) => {
        const committed = await imageAccountState(() => updateProviderCredentials(credentials.connectionId, {
          ...newCreds,
          existingProviderSpecificData: credentials.providerSpecificData,
        }, { expected: refreshedCredentials._writeFence }));
        clientSignal.throwIfAborted();
        if (committed === false) throw Object.assign(new Error("Credentials changed during refresh"), { code: "STALE_CONNECTION_WRITE" });
        refreshedCredentials = { ...refreshedCredentials, ...newCreds };
      },
      onImageStream: accountLoad.until,
      onAccessDenied: reason => imageAccountState(() => recordProviderAccessFailure(credentials.connectionId, reason,
        { ...(credentials._healthWriteFence ?? refreshedCredentials._writeFence), signal: clientSignal })),
      onUsage: recorder.onUsage,
      onRequestSuccess: async () => {
        await recorder.complete();
        clientSignal.throwIfAborted();
        await imageAccountState(() => clearAccountError(credentials.connectionId, credentials, model));
      }
    });
    if (!result.success && result.allowAccountFallback !== true) result.response.headers.set("x-should-retry", "false");

    if (recorder.acceptance) {
      try { await recorder.acceptance; }
      catch {
        void result.response?.body?.cancel().catch(() => {});
        const response = errorResponse(HTTP_STATUS.SERVICE_UNAVAILABLE, "Usage accounting could not be accepted", { code: "usage_acceptance_failed" });
        response.headers.set("x-should-retry", "false");
        return response;
      }
    }
    const reason = result.diagnostics?.[ACCESS_DECISION];
    if (reason && !clientSignal?.aborted) {
      await recordProviderAccessFailure(credentials.connectionId, reason, { ...(credentials._healthWriteFence ?? refreshedCredentials._writeFence), signal: clientSignal });
      return result.response;
    }
    if (result.localFailure) return result.response;
    if (clientSignal?.aborted || result.status === 499) return cancelled();
    if (result.success) return result.response;
    if (requiredConnectionId || result.requestRejected) {
      result.response.headers.set("x-should-retry", "false");
      return result.response;
    }

    const { shouldFallback } = await markAccountUnavailable(credentials.connectionId, result.status, result.error, provider, model,
      ...(credentials._healthWriteFence ? [result.resetsAtMs ?? null, null, credentials._healthWriteFence]
        : result.resetsAtMs == null ? [] : [result.resetsAtMs]));
    if (clientSignal.aborted) return cancelled();

    // A second account is safe only after an explicit pre-work rejection.
    // Transport/body/poll failures may follow an accepted, billable image job.
    if (result.allowAccountFallback === true && shouldFallback) {
      excludeConnectionIds.add(credentials.connectionId);
      lastRejection = result.response;
      continue;
    }

    result.response.headers.set("x-should-retry", "false");
    return result.response;
  }
});
