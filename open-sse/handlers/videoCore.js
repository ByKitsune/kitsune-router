import { HTTP_STATUS, VIDEO_FETCH_TIMEOUT_MS, VIDEO_MAX_RESPONSE_BYTES } from "../config/runtimeConfig.js";
import { hasExplicitVeto, retryVetoed } from "../config/accountTransport.js";
import { refreshTokenByProvider } from "../services/tokenRefresh.js";
import { validToken } from "../services/tokenRefresh/grant.js";
import { PROVIDER_MEDIA } from "../providers/index.js";
import { createAccountTransport, getAccountRoutingPolicy, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { safeClientMessage } from "../utils/clientErrors.js";
import { providerMeasurements, providerRejection, readProviderDocument, renewForRetry, terminalFailure } from "./embeddingVideoResponse.js";

export const VIDEO_ACTIONS = new Set(["generations", "edits", "extensions"]);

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
    status: "failed",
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
 * Proxy one account-bound xAI video creation (POST) or poll (GET). Preserve
 * JSON/multipart request bytes, idempotency and URL across a single proven
 * token-expiry retry. A socket failure never proves a job was not created.
 */
export async function handleVideoProxyCore({
  provider, action = null, requestId = null, rawBody = null, contentType = null, idempotencyKey = null,
  credentials, proxyOptions = null, signal, timeoutMs = VIDEO_FETCH_TIMEOUT_MS, log, beforeRefresh, onCredentialsRefreshed,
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

  const url = `${config.baseUrl.replace(/\/$/, "")}/${poll ? encodeURIComponent(requestId) : action}`;
  const deadline = AbortSignal.timeout(timeoutMs);
  const fetchSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const policy = proxyOptions && Object.isFrozen(proxyOptions) ? proxyOptions : getAccountRoutingPolicy(credentials, proxyOptions);
  const transport = createAccountTransport(credentials, { signal: fetchSignal, proxyOptions: policy });
  let active = credentials;
  let retried = false;
  while (true) {
    try {
      const upstream = await transport.fetch(url, {
        method: poll ? "GET" : "POST",
        headers: buildHeaders(active?.accessToken || active?.apiKey, poll ? null : contentType, poll ? null : idempotencyKey),
        body: poll ? undefined : rawBody,
      });
      const document = await readProviderDocument(upstream, fetchSignal, VIDEO_MAX_RESPONSE_BYTES);
      const body = document?.body;
      if (poll && upstream.ok && body?.request_id != null && body.request_id !== requestId) {
        return terminalFailure(502, "Video provider returned a different job");
      }
      if (!poll && validVideoId(body?.request_id)) jobId = body.request_id;
      usage = providerMeasurements(body, provider);
      fetchSignal.throwIfAborted();
      const failure = providerRejection(upstream, document, provider, usage, active, true);
      const jobFailed = poll && upstream.ok && body?.status === "failed";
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
      if (poll ? typeof body.status !== "string" || !body.status.trim() : !jobId) {
        return { ...terminalFailure(502, "Incomplete video job metadata", usage), jobId };
      }
      return {
        success: true, jobId, jobFailed, usage,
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
