import { withAccountLoad } from "../services/accountLoad.js";
import {
  getProviderCredentials,
  markAccountUnavailable,
  clearAccountError,
  extractApiKey,
  isValidApiKey,
} from "../services/auth.js";
import { getSettings, isApiKeyRequired } from "@/lib/localDb";
import { getModelInfo } from "../services/model.js";
import { handleVideoProxyCore, getVideoConfig, sanitizeSecrets } from "open-sse/handlers/videoCore.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import { updateProviderCredentials, checkAndRefreshToken } from "../services/tokenRefresh.js";
import * as log from "../utils/logger.js";
import { publicMessage } from "open-sse/utils/clientErrors.js";
import { withInferenceLimit } from "@/lib/rateLimit/inferenceLimit.js";
import { getRetiredModelResponse } from "../utils/modelLifecycle.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy.js";
import { REQUEST_BODY_LIMITS } from "@/shared/constants/requestBodyConfig.js";
import { MediaBodyError, readMediaBody } from "open-sse/utils/mediaBody.js";
import { withMediaKeepalive } from "./mediaKeepalive.js";

// Video generation is xAI-only today; requests without a provider prefix
// (bare model id, or multipart bodies we deliberately don't parse) land here.
const DEFAULT_VIDEO_PROVIDER = "xai";

// Creation POSTs are billable jobs — only rotate to another account for
// errors that upstream rejects BEFORE creating a job (auth/quota). A 5xx may
// have created the job, so it is returned to the caller instead of re-sent.
const CREATE_ROTATION_STATUSES = new Set([
  HTTP_STATUS.UNAUTHORIZED,
  HTTP_STATUS.FORBIDDEN,
  HTTP_STATUS.RATE_LIMITED,
]);

const cancelledResponse = () => errorResponse(499, "Client closed request");

async function videoRoutingPolicy(credentials) {
  const resolved = await resolveConnectionProxyConfig(credentials.providerSpecificData || {});
  // Snapshot only the transport fields; neither refresh metadata nor later
  // dashboard changes may change the egress route halfway through one attempt.
  return Object.freeze({
    connectionProxyEnabled: resolved.connectionProxyEnabled === true,
    connectionProxyUrl: resolved.connectionProxyUrl,
    connectionNoProxy: resolved.connectionNoProxy,
    proxyPoolId: resolved.proxyPoolId,
    strictProxy: resolved.strictProxy === true,
    vercelRelayUrl: resolved.vercelRelayUrl,
  });
}

async function requireValidApiKey(request) {
  const apiKey = extractApiKey(request);
  const settings = await getSettings();
  if (isApiKeyRequired(settings)) {
    if (!apiKey) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
    const valid = await isValidApiKey(apiKey);
    if (!valid) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
  }
  return null;
}

/**
 * Read the request body once, byte-preserving.
 * JSON bodies are additionally parsed so the `model` provider prefix can be
 * resolved (and stripped) — everything else is forwarded exactly as received.
 */
async function readForwardableBody(request) {
  const contentType = request.headers.get("content-type") || "";
  const bytes = "body" in request ? await readMediaBody(request, {
    signal: request.signal, maxBytes: REQUEST_BODY_LIMITS.maxWireBytes, timeoutMs: REQUEST_BODY_LIMITS.timeoutMs,
  }) : null;
  if (contentType.includes("application/json")) {
    const raw = bytes ? new TextDecoder().decode(bytes) : await request.text();
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { error: errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid JSON body") };
    }
    return { raw, parsed, contentType };
  }
  // Multipart (or any other content type): forward the exact bytes — parsing
  // and re-encoding FormData would change the multipart boundary.
  const buf = bytes ?? Buffer.from(await request.arrayBuffer());
  return { raw: buf, parsed: null, contentType };
}

async function resolveVideoProvider(parsedBody) {
  if (!parsedBody?.model) return { provider: DEFAULT_VIDEO_PROVIDER, model: null };

  const modelStr = String(parsedBody.model);
  const modelInfo = await getModelInfo(modelStr);
  if (!modelInfo.provider) {
    return { error: errorResponse(HTTP_STATUS.BAD_REQUEST, "Combos are not supported for video generation") };
  }
  if (!getVideoConfig(modelInfo.provider)) {
    // Bare model ids (no explicit "provider/" prefix) fall back to the default
    // video provider — the prefix-less inference targets chat providers only.
    if (!modelStr.includes("/")) {
      return { provider: DEFAULT_VIDEO_PROVIDER, model: modelStr };
    }
    log.warn("VIDEO", `Provider ${modelInfo.provider} does not support video generation`);
    return { error: errorResponse(HTTP_STATUS.BAD_REQUEST, publicMessage("provider_unsupported_modality")) };
  }
  return { provider: modelInfo.provider, model: modelInfo.model };
}

function withConnectionHeader(response, connectionId) {
  if (!connectionId) return response;
  const headers = new Headers(response.headers);
  // Video jobs are account-bound upstream — clients echo this back as
  // `x-connection-id` on GET polls so the same account is used.
  headers.set("x-kitsune-router-connection-id", String(connectionId));
  return new Response(response.body, { status: response.status, headers });
}

/**
 * POST /v1/videos/{generations|edits|extensions} — async job creation proxy.
 */
export async function handleVideoCreate(request, action) {
  // Job creation is normally fast, but slow upstreams must not hit proxy
  // idle timeouts with zero bytes sent (decolua/9router#6032).
  return withMediaKeepalive(handleVideoCreateInner(request, action));
}

async function handleVideoCreateInner(request, action) {
  if (request.signal.aborted) return cancelledResponse();
  const authError = await requireValidApiKey(request);
  if (request.signal.aborted) return cancelledResponse();
  if (authError) return authError;

  return withInferenceLimit(request, extractApiKey(request), () => handleVideoCreateAuthorized(request, action));
}

const handleVideoCreateAuthorized = withAccountLoad(async (accountLoad, request, action) => {
  if (request.signal.aborted) return cancelledResponse();
  let bodyInfo;
  try { bodyInfo = await readForwardableBody(request); }
  catch (error) {
    if (request.signal.aborted) return cancelledResponse();
    if (error instanceof MediaBodyError) {
      const status = error.code === "media_body_timeout" ? 408 : error.code === "media_body_too_large" ? 413 : 400;
      return errorResponse(status, error.message);
    }
    throw error;
  }
  if (request.signal.aborted) return cancelledResponse();
  if (bodyInfo.error) return bodyInfo.error;

  const resolved = await resolveVideoProvider(bodyInfo.parsed);
  if (request.signal.aborted) return cancelledResponse();
  if (resolved.error) return resolved.error;
  const { provider, model } = resolved;
  const retirement = getRetiredModelResponse(provider, model, "video");
  if (retirement) return retirement;

  // Strip the provider prefix (e.g. "xai/grok-imagine-video") before forwarding;
  // otherwise forward the original bytes untouched.
  let forwardBody = bodyInfo.raw;
  if (bodyInfo.parsed && model && bodyInfo.parsed.model !== model) {
    forwardBody = JSON.stringify({ ...bodyInfo.parsed, model });
  }

  const preferredConnectionId = request.headers.get("x-connection-id") || null;
  const idempotencyKey = request.headers.get("idempotency-key") || null;

  const excludeConnectionIds = new Set();
  let lastError = null;
  let lastStatus = null;

  while (true) {
    if (request.signal.aborted) return cancelledResponse();
    const credentials = await getProviderCredentials(provider, excludeConnectionIds, model, { accountLoad, preferredConnectionId, signal: request.signal });
    if (request.signal.aborted) return cancelledResponse();

    if (!credentials || credentials.allRateLimited) {
      if (credentials?.allRateLimited) {
        const errorMsg = lastError || credentials.lastError || "Unavailable";
        const status = lastStatus || Number(credentials.lastErrorCode) || HTTP_STATUS.SERVICE_UNAVAILABLE;
        return unavailableResponse(status, `[${provider}/${model || "video"}] ${errorMsg}`, credentials.retryAfter, credentials.retryAfterHuman);
      }
      if (excludeConnectionIds.size === 0) {
        return errorResponse(HTTP_STATUS.BAD_REQUEST, publicMessage("no_credentials"));
      }
      return errorResponse(lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE, lastError || "All accounts unavailable");
    }

    const proxyOptions = await videoRoutingPolicy(credentials);
    if (request.signal.aborted) return cancelledResponse();
    let refreshedCredentials;
    try { refreshedCredentials = await checkAndRefreshToken(provider, credentials, { signal: request.signal, proxyOptions }); }
    catch (error) {
      if (request.signal.aborted) return cancelledResponse();
      throw error;
    }
    if (request.signal.aborted) return cancelledResponse();

    const result = await handleVideoProxyCore({
      provider,
      action,
      rawBody: forwardBody,
      contentType: bodyInfo.contentType || null,
      idempotencyKey,
      credentials: refreshedCredentials,
      proxyOptions,
      signal: request.signal,
      log,
      onCredentialsRefreshed: async (newCreds) => {
        await updateProviderCredentials(credentials.connectionId, {
          accessToken: newCreds.accessToken,
          refreshToken: newCreds.refreshToken,
          providerSpecificData: newCreds.providerSpecificData,
          testStatus: "active",
        });
      },
    });

    if (request.signal.aborted || result.status === 499) return cancelledResponse();
    if (result.localFailure) return result.response;

    if (result.success) {
      await clearAccountError(credentials.connectionId, credentials, model);
      if (request.signal.aborted) return cancelledResponse();
      log.info("VIDEO", `${provider.toUpperCase()} | ${action} accepted (connection ${credentials.connectionId})`);
      return withConnectionHeader(result.response, credentials.connectionId);
    }

    // Record the failure (dashboard shows lastError/errorCode → user sees re-auth is needed)
    const { shouldFallback } = await markAccountUnavailable(
      credentials.connectionId, result.status, sanitizeSecrets(result.error, refreshedCredentials), provider, model
    );
    if (request.signal.aborted) return cancelledResponse();

    if (shouldFallback && CREATE_ROTATION_STATUSES.has(result.status)) {
      excludeConnectionIds.add(credentials.connectionId);
      lastError = result.error;
      lastStatus = result.status;
      continue;
    }

    return result.response;
  }
});

/**
 * GET /v1/videos/{request_id} — poll job status.
 * Jobs are account-bound upstream, so no cross-account rotation here: the
 * caller pins the creating account via `x-connection-id` (returned on create).
 */
export async function handleVideoGet(request, requestId) {
  if (request.signal.aborted) return cancelledResponse();
  const authError = await requireValidApiKey(request);
  if (request.signal.aborted) return cancelledResponse();
  if (authError) return authError;

  // Polling dispatches upstream with account credentials too; it shares the same
  // inbound budget, while passive model/voice catalogs remain outside it.
  return withInferenceLimit(request, extractApiKey(request), () => handleVideoGetAuthorized(request, requestId));
}

const handleVideoGetAuthorized = withAccountLoad(async (accountLoad, request, requestId) => {
  if (request.signal.aborted) return cancelledResponse();
  if (!requestId) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing video request id");

  const provider = DEFAULT_VIDEO_PROVIDER;
  const preferredConnectionId = request.headers.get("x-connection-id") || null;

  const credentials = await getProviderCredentials(provider, null, null, { accountLoad, preferredConnectionId, signal: request.signal });
  if (request.signal.aborted) return cancelledResponse();
  if (!credentials || credentials.allRateLimited) {
    return errorResponse(HTTP_STATUS.BAD_REQUEST, publicMessage("no_credentials"));
  }

  const proxyOptions = await videoRoutingPolicy(credentials);
  if (request.signal.aborted) return cancelledResponse();
  let refreshedCredentials;
  try { refreshedCredentials = await checkAndRefreshToken(provider, credentials, { signal: request.signal, proxyOptions }); }
  catch (error) {
    if (request.signal.aborted) return cancelledResponse();
    throw error;
  }
  if (request.signal.aborted) return cancelledResponse();

  const result = await handleVideoProxyCore({
    provider,
    requestId,
    credentials: refreshedCredentials,
    proxyOptions,
    signal: request.signal,
    log,
    onCredentialsRefreshed: async (newCreds) => {
      await updateProviderCredentials(credentials.connectionId, {
        accessToken: newCreds.accessToken,
        refreshToken: newCreds.refreshToken,
        providerSpecificData: newCreds.providerSpecificData,
        testStatus: "active",
      });
    },
  });

  if (request.signal.aborted || result.status === 499) return cancelledResponse();
  if (result.localFailure) return result.response;

  if (result.success) {
    await clearAccountError(credentials.connectionId, credentials, "__video__");
    if (request.signal.aborted) return cancelledResponse();
    return withConnectionHeader(result.response, credentials.connectionId);
  }

  // Issue #4009: Do not lock the whole account on client polling errors (e.g. 404 for an
  // unknown/expired video id, or 400 bad request). Scope any real lock to video ("__video__")
  // so failed video polling does not take down chat, embeddings, or image models.
  const LOCKABLE_POLL_STATUSES = new Set([401, 403, 429]);
  if (LOCKABLE_POLL_STATUSES.has(result.status) || result.status >= 500) {
    await markAccountUnavailable(
      credentials.connectionId,
      result.status,
      sanitizeSecrets(result.error, refreshedCredentials),
      provider,
      "__video__"
    );
  }
  return result.response;
});
