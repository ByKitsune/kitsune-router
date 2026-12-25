import { createHash } from "node:crypto";
import { withAccountLoad } from "../services/accountLoad.js";
import { getProviderCredentials, clearAccountError, extractApiKey, isValidApiKey } from "../services/auth.js";
import { getSettings, isApiKeyRequired } from "@/lib/localDb";
import { getModelInfo } from "../services/model.js";
import { handleVideoProxyCore, getVideoConfig, validVideoId } from "open-sse/handlers/videoCore.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { getAccountRoutingPolicy } from "open-sse/utils/accountTransport.js";
import { CACHE_LIMITS, setBounded } from "open-sse/utils/boundedCache.js";
import * as log from "../utils/logger.js";
import { publicMessage } from "open-sse/utils/clientErrors.js";
import { withInferenceLimit } from "@/lib/rateLimit/inferenceLimit.js";
import { getRetiredModelResponse } from "../utils/modelLifecycle.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy.js";
import { REQUEST_BODY_LIMITS } from "@/shared/constants/requestBodyConfig.js";
import { MediaBodyError, readMediaBody } from "open-sse/utils/mediaBody.js";
import { withMediaKeepalive } from "./mediaKeepalive.js";
import { acceptMeasurements, cancelledResponse, quotaFallback, runAccountAttempt, terminalResponse } from "./embeddingVideoAttempt.js";

const DEFAULT_VIDEO_PROVIDER = "xai";
const VIDEO_LOCK = "__video__";

// Fast clients can echo the connection header across workers. A slow response
// has already committed its headers before the job ID exists, so also pin it
// locally across Next route bundles. Never retain the API key or actual job ID.
const jobs = globalThis[Symbol.for("kitsunerouter.videoJobs.v1")] ??= new Map();
const digest = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const bindingKey = id => digest(DEFAULT_VIDEO_PROVIDER, id);

async function videoRoutingPolicy(credentials) {
  const data = credentials.providerSpecificData;
  // Normal selection already resolved the pool. Standalone selections can
  // still carry an unresolved pool; never drop its strict policy.
  if (data?.proxyPoolId && !Object.hasOwn(data, "connectionProxyPoolId")) {
    return getAccountRoutingPolicy(credentials, await resolveConnectionProxyConfig(data));
  }
  return getAccountRoutingPolicy(credentials);
}

async function authorize(request, run) {
  if (request.signal.aborted) return cancelledResponse();
  const apiKey = extractApiKey(request);
  const settings = await getSettings();
  if (request.signal.aborted) return cancelledResponse();
  if (isApiKeyRequired(settings)) {
    if (!apiKey) return errorResponse(401, "Missing API key");
    const valid = await isValidApiKey(apiKey);
    if (request.signal.aborted) return cancelledResponse();
    if (!valid) return errorResponse(401, "Invalid API key");
  }
  return withInferenceLimit(request, apiKey, () => run(apiKey));
}

// Keep multipart boundaries and JSON whitespace intact unless the model
// prefix has to be stripped. A damaged upload must not start a paid job.
async function readForwardableBody(request) {
  const contentType = request.headers.get("content-type") || "";
  const bytes = await readMediaBody(request, {
    signal: request.signal, maxBytes: REQUEST_BODY_LIMITS.maxWireBytes, timeoutMs: REQUEST_BODY_LIMITS.timeoutMs,
  });
  const length = request.headers.get("content-length");
  if (length != null && Number(length) !== bytes.length) return { error: errorResponse(400, "Incomplete video request") };
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) return { raw: bytes, parsed: null, contentType };
  try {
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { error: errorResponse(400, "Expected a JSON object") };
    return { raw, parsed, contentType };
  } catch {
    return { error: errorResponse(400, "Invalid JSON body") };
  }
}

async function resolveVideoProvider(parsed) {
  if (parsed?.model == null) return { provider: DEFAULT_VIDEO_PROVIDER, model: null };
  if (typeof parsed.model !== "string" || !parsed.model.trim()) return { error: errorResponse(400, "Invalid model") };
  const info = await getModelInfo(parsed.model);
  if (!info.provider) return { error: errorResponse(400, "Combos are not supported for video generation") };
  if (getVideoConfig(info.provider)) return { provider: info.provider, model: info.model };
  if (!parsed.model.includes("/")) return { provider: DEFAULT_VIDEO_PROVIDER, model: parsed.model };
  return { error: errorResponse(400, publicMessage("provider_unsupported_modality")) };
}

function withConnectionHeader(response, connectionId) {
  if (!connectionId) return response;
  response.headers.set("x-kitsune-router-connection-id", String(connectionId));
  response.headers.append("Access-Control-Expose-Headers", "x-kitsune-router-connection-id, x-should-retry");
  return response;
}

function unavailable(selected) {
  return selected?.allRateLimited
    ? unavailableResponse(Number(selected.lastErrorCode) || 503, publicMessage("all_accounts_unavailable"), selected.retryAfter, selected.retryAfterHuman)
    : errorResponse(400, publicMessage("no_credentials"));
}

async function videoAttempt(selected, { provider, model, signal, apiKey, endpoint, binding, ...options }) {
  const proxyOptions = await videoRoutingPolicy(selected);
  if (signal.aborted) return { response: cancelledResponse() };
  const timestamp = binding?.timestamp ?? new Date().toISOString();
  const result = await runAccountAttempt(selected, { provider, model, signal, proxyOptions },
    account => handleVideoProxyCore({ ...account, ...options, provider, signal, log }));
  const { connectionId, _healthWriteFence: fence } = selected;
  if (!options.requestId && result.success && result.jobId) {
    setBounded(jobs, bindingKey(result.jobId), {
      connectionId, model, endpoint, timestamp, client: apiKey ? digest(apiKey) : null,
      importRevision: fence?.importRevision, epoch: fence?.connection?.credentialEpoch,
    }, CACHE_LIMITS.usageCache);
  }
  // A poll is an observation of the same job, not another inference. The
  // outbox's unique event ID deduplicates concurrent, late or repeated polls.
  const accountingError = await acceptMeasurements(result, {
    provider, model: binding?.model ?? result.model ?? (options.requestId ? null : model), connectionId, apiKey,
    endpoint: binding?.endpoint ?? endpoint, timestamp, signal,
    eventId: result.usage && result.jobId ? `video:${digest(provider, connectionId, result.jobId)}` : undefined,
  });
  if (accountingError) return { response: accountingError };
  if (signal.aborted || result.status === 499) return { response: cancelledResponse() };
  if (result.success) {
    if (!result.jobFailed) await clearAccountError(connectionId, selected, model);
    if (signal.aborted) return { response: cancelledResponse() };
    result.response = withConnectionHeader(result.response, connectionId);
  }
  return result;
}

/** POST /v1/videos/{generations|edits|extensions} */
export async function handleVideoCreate(request, action) {
  return authorize(request, async apiKey => {
    if (request.signal.aborted) return cancelledResponse();
    let body;
    try { body = await readForwardableBody(request); }
    catch (error) {
      if (request.signal.aborted) return cancelledResponse();
      if (!(error instanceof MediaBodyError)) throw error;
      const status = error.code === "media_body_timeout" ? 408 : error.code === "media_body_too_large" ? 413 : 400;
      return errorResponse(status, error.message);
    }
    if (request.signal.aborted) return cancelledResponse();
    if (body.error) return body.error;
    const resolved = await resolveVideoProvider(body.parsed);
    if (request.signal.aborted) return cancelledResponse();
    if (resolved.error) return resolved.error;
    const { provider, model } = resolved;
    const retirement = getRetiredModelResponse(provider, model, "video");
    if (retirement) return retirement;
    const rawBody = body.parsed && model && body.parsed.model !== model ? JSON.stringify({ ...body.parsed, model }) : body.raw;
    const delivery = new AbortController();
    const signal = AbortSignal.any([request.signal, delivery.signal]);
    return withMediaKeepalive(createJob({
      provider, model, action, rawBody, contentType: body.contentType || null, signal, apiKey,
      endpoint: new URL(request.url).pathname, idempotencyKey: request.headers.get("idempotency-key"),
    }, request.headers.get("x-connection-id")), { onCancel: reason => delivery.abort(reason) });
  });
}

const createJob = withAccountLoad(async (accountLoad, options, preferredConnectionId) => {
  const { provider, model, signal } = options;
  const excluded = new Set();
  let lastRejection;
  while (true) {
    if (signal.aborted) return cancelledResponse();
    const selected = await getProviderCredentials(provider, excluded, model, { accountLoad, preferredConnectionId, signal });
    if (signal.aborted) return cancelledResponse();
    if (!selected || selected.allRateLimited) return lastRejection ?? unavailable(selected);
    const result = await videoAttempt(selected, options);
    if (result.success || !await quotaFallback(result, selected, provider, model)) {
      return signal.aborted ? cancelledResponse() : result.response;
    }
    excluded.add(selected.connectionId);
    lastRejection = result.response;
  }
});

/** GET /v1/videos/{request_id} — never rotate a poll to another account. */
export async function handleVideoGet(request, requestId) {
  return authorize(request, apiKey => pollJob(request, requestId, apiKey));
}

const pollJob = withAccountLoad(async (accountLoad, request, requestId, apiKey) => {
  const { signal } = request;
  if (signal.aborted) return cancelledResponse();
  if (!validVideoId(requestId)) return errorResponse(400, "Invalid video request id");
  const provider = DEFAULT_VIDEO_PROVIDER;
  const binding = jobs.get(bindingKey(requestId));
  const requested = request.headers.get("x-connection-id");
  const preferredConnectionId = binding?.connectionId ?? requested;
  const mismatch = () => terminalResponse(409, "The creating video connection is unavailable");
  if (binding && ((requested && requested !== binding.connectionId) || binding.client !== (apiKey ? digest(apiKey) : null))) return mismatch();
  const selected = await getProviderCredentials(provider, null, binding?.model ?? null, {
    accountLoad, preferredConnectionId, requiredConnectionId: preferredConnectionId, signal, lockModel: VIDEO_LOCK,
  });
  if (signal.aborted) return cancelledResponse();
  if (!selected || selected.allRateLimited) return unavailable(selected);
  if ((preferredConnectionId && preferredConnectionId !== selected.connectionId) || (binding &&
      (binding.importRevision !== selected._healthWriteFence?.importRevision || binding.epoch !== selected._healthWriteFence?.connection?.credentialEpoch))) {
    return mismatch();
  }
  const result = await videoAttempt(selected, { provider, requestId, model: VIDEO_LOCK, signal, apiKey, endpoint: "/v1/videos/[id]", binding });
  // A quota lock belongs to polling only, not every model of the account.
  if (!result.success) await quotaFallback(result, selected, provider, VIDEO_LOCK);
  return signal.aborted ? cancelledResponse() : result.response;
});
