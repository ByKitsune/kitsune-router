import { HTTP_STATUS, VIDEO_FETCH_TIMEOUT_MS, VIDEO_MAX_RESPONSE_BYTES } from "../config/runtimeConfig.js";
import { hasExplicitVeto, retryVetoed } from "../config/accountTransport.js";
import { refreshTokenByProvider } from "../services/tokenRefresh.js";
import { validToken } from "../services/tokenRefresh/grant.js";
import { PROVIDER_MEDIA } from "../providers/index.js";
import { createAccountTransport, discardAccountResponse, getAccountRoutingPolicy, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { safeClientMessage } from "../utils/clientErrors.js";
import { awaitProvider, providerMeasurements, providerRejection, readProviderDocument, renewForRetry, terminalFailure } from "./embeddingVideoResponse.js";
import { hasVideoAsset } from "./videoProviders/xai.js";
import { geminiVideoResponse, geminiVideoUsage, isGeminiVideoKey } from "./videoProviders/gemini.js";

export const VIDEO_ACTIONS = new Set(["generations", "edits", "extensions"]);
const pendingStates = new Set(["pending", "processing", "queued", "in_progress", "running"]);
const completeStates = new Set(["done", "completed"]);
const failedStates = new Set(["failed", "expired", "cancelled", "canceled", "error"]);

export function getVideoConfig(provider) {
  return PROVIDER_MEDIA[provider]?.videoConfig || null;
}

export function validVideoId(id) {
  return typeof id === "string" && id.length <= 512 && !!id.trim() && id !== "." && id !== ".." && !/[\p{Cc}\p{Cs}]/u.test(id);
}

/** Strip bearer tokens and known secrets from the documented VideoError message. */
export function sanitizeSecrets(text, credentials = null) {
  if (!text) return text;
  let out = String(text).replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]");
  for (const key of ["accessToken", "refreshToken", "apiKey", "connectionName"]) {
    const secret = credentials?.[key];
    if (typeof secret === "string" && secret) out = out.replaceAll(secret, "[redacted]");
  }
  return out;
}

function buildHeaders(token, contentType, idempotencyKey) {
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (contentType) headers["Content-Type"] = contentType;
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  return headers;
}

// A successfully retrieved failed job is a native poll result, not a new
// submission, an account success, or an invitation to resubmit the prompt.
function failedJob(body, credentials, usage) {
  const code = body.error?.code;
  const message = typeof body.error?.message === "string" ? body.error.message : "";
  return JSON.stringify({
    status: body.status === "canceled" ? "cancelled" : body.status,
    ...(validVideoId(body.request_id) && { request_id: body.request_id }),
    error: {
      code: ["invalid_argument", "permission_denied", "failed_precondition", "service_unavailable", "internal_error"].includes(code)
        ? code : "internal_error",
      message: safeClientMessage(sanitizeSecrets(message, credentials), { fallback: "Video generation failed" }),
    },
    ...(usage && { usage }),
  });
}

/**
 * Gemini consumes only a prepared, synchronous Interactions request. Only
 * xAI has pollable jobs, byte-preserving uploads and a renewable grant.
 * A socket failure never proves a job was not created.
 */
export async function handleVideoProxyCore({
  provider, action = null, requestId = null, rawBody = null, contentType = null, idempotencyKey = null, geminiRequest = null,
  credentials, proxyOptions = null, signal, timeoutMs = VIDEO_FETCH_TIMEOUT_MS, deadline = AbortSignal.timeout(timeoutMs),
  log, beforeRefresh, onCredentialsRefreshed,
}) {
  let usage = null;
  let jobId = requestId;
  const cancelled = () => ({ ...terminalFailure(499, "Client closed request", usage), jobId });
  const timedOut = () => ({ ...terminalFailure(HTTP_STATUS.REQUEST_TIMEOUT, "Video request timed out", usage), jobId });
  if (signal?.aborted) return cancelled();
  const config = getVideoConfig(provider);
  if (!config) return terminalFailure(400, "This model does not support video generation");
  const poll = requestId !== null;
  if (poll && !validVideoId(requestId)) return terminalFailure(400, "Invalid video request id");
  if (!poll && !VIDEO_ACTIONS.has(action)) return terminalFailure(400, "Unknown video action");

  const gemini = provider === "gemini";
  const fetchSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const policy = proxyOptions && Object.isFrozen(proxyOptions) ? proxyOptions : getAccountRoutingPolicy(credentials, proxyOptions);
  const transport = createAccountTransport(credentials, { signal: fetchSignal, proxyOptions: policy });
  if (gemini) {
    if (poll || action !== "generations" || !geminiRequest || idempotencyKey !== null) {
      return terminalFailure(400, "Only synchronous text-to-video generation is supported");
    }
    if (!isGeminiVideoKey(credentials) || policy.vercelRelayUrl) {
      return terminalFailure(400, "This video model requires an API key connection without a relay");
    }
  }
  const url = gemini ? config.baseUrl : `${config.baseUrl.replace(/\/$/, "")}/${poll ? encodeURIComponent(requestId) : action}`;
  let active = credentials;
  let retried = false;
  while (true) {
    try {
      const upstream = await awaitProvider(transport.fetch(url, gemini ? {
        method: "POST", cache: "no-store",
        headers: { Accept: "application/json", "Content-Type": "application/json", [config.authHeader]: credentials.apiKey },
        body: geminiRequest.body,
      } : {
        method: poll ? "GET" : "POST",
        headers: buildHeaders(active?.accessToken || active?.apiKey, poll ? null : contentType, poll ? null : idempotencyKey),
        body: poll ? undefined : rawBody,
      }), fetchSignal, discardAccountResponse);
      const document = await readProviderDocument(upstream, fetchSignal, gemini ? config.maxResponseBytes : VIDEO_MAX_RESPONSE_BYTES);
      const body = document?.body;
      if (gemini) {
        usage = geminiVideoUsage(body);
        fetchSignal.throwIfAborted();
        return geminiVideoResponse(upstream, document, usage, credentials, geminiRequest.selector);
      }
      if (poll && body?.request_id != null && body.request_id !== requestId) {
        return terminalFailure(502, "Video provider returned a different job");
      }
      if (!poll && upstream.ok && validVideoId(body?.request_id)) jobId = body.request_id;
      usage = providerMeasurements(body, provider);
      fetchSignal.throwIfAborted();
      const failure = providerRejection(upstream, document, provider, usage, active, true);
      const jobFailed = poll && upstream.ok && failedStates.has(body?.status);
      if (failure && (!jobFailed || failure.diagnostics?.providerAccessFailure || failure.diagnostics?.requestScoped)) {
        if (!retried && failure.allowRefresh && validToken(credentials?.refreshToken)) {
          const renewed = await renewForRetry({ provider, credentials, signal: fetchSignal, beforeRefresh, onCredentialsRefreshed },
            () => refreshTokenByProvider(provider, credentials, log, policy, fetchSignal));
          fetchSignal.throwIfAborted();
          if (renewed?.credentials) {
            if (!validToken(renewed.credentials.accessToken) || renewed.credentials.accessToken === active.accessToken) return failure;
            active = renewed.credentials;
            retried = true;
            continue;
          }
          if (renewed) return renewed;
        }
        return { ...failure, jobId };
      }
      const pending = pendingStates.has(body.status) || (!poll && body.status === undefined);
      const complete = completeStates.has(body.status);
      if (!jobId || (!pending && !complete && !jobFailed)) {
        return { ...terminalFailure(502, "Incomplete video job metadata", usage), jobId };
      }
      if (body.video?.respect_moderation === false) {
        return { ...terminalFailure(403, "Video generation was blocked by moderation", usage), jobId };
      }
      if (complete && !hasVideoAsset(body.video)) {
        return { ...terminalFailure(502, "Completed video has no valid asset", usage), jobId };
      }
      return {
        success: true, jobId, jobFailed, usage, pending, hasOutput: complete,
        ...(complete && Number.isSafeInteger(body.video.duration) && body.video.duration > 0 && { durationSeconds: body.video.duration }),
        model: typeof body.model === "string" && /^[\w.-]{1,128}$/.test(body.model) ? body.model : null,
        response: new Response(jobFailed ? failedJob(body, active, usage) : document.text, {
          status: upstream.status,
          headers: {
            "Content-Type": "application/json", "Access-Control-Allow-Origin": "*",
            ...((jobFailed || retryVetoed(upstream) || hasExplicitVeto(body)) && { "x-should-retry": "false" }),
          },
        }),
      };
    } catch (error) {
      if (signal?.aborted) return cancelled();
      if (fetchSignal.aborted || error?.name === "AbortError" || error?.name === "TimeoutError") return timedOut();
      return {
        ...terminalFailure(502, "Video provider request failed", usage), jobId,
        ...(isAccountRoutingFailure(error) && { localFailure: true }),
      };
    }
  }
}
