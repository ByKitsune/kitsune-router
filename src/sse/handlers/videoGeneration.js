import { createHash } from "node:crypto";
import { withAccountLoad } from "../services/accountLoad.js";
import { getProviderCredentials, clearAccountError, extractApiKey, isValidApiKey } from "../services/auth.js";
import { getSettings, isApiKeyRequired } from "@/lib/localDb";
import { getProviderConnections } from "@/lib/db/index.js";
import { getModelInfo } from "../services/model.js";
import { handleVideoProxyCore, getVideoConfig, validVideoId } from "open-sse/handlers/videoCore.js";
import { prepareVideoInput } from "open-sse/handlers/videoProviders/xai.js";
import { isGeminiVideoKey, prepareGeminiVideoRequest } from "open-sse/handlers/videoProviders/gemini.js";
import { VIDEO_FETCH_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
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
import { acceptMeasurements, cancelledResponse, providerWindow, quotaFallback, runAccountAttempt, terminalResponse } from "./embeddingVideoAttempt.js";

const DEFAULT_VIDEO_PROVIDER = "xai";
const VIDEO_LOCK = "__video__";

// Fast clients can echo the connection header across workers. A slow response
// has already committed its headers before the job ID exists, so also pin it
// locally across Next route bundles. Never retain the API key or actual job ID.
const jobs = globalThis[Symbol.for("kitsunerouter.videoJobs.v1")] ??= new Map();
const digest = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const bindingKey = id => digest(DEFAULT_VIDEO_PROVIDER, id);
const videoWindow = signal => providerWindow(signal, VIDEO_FETCH_TIMEOUT_MS, 408, "Video request timed out");
const clientKey = apiKey => apiKey ? digest(apiKey) : null;
const mismatch = () => terminalResponse(409, "The creating video connection is unavailable");

function sameOwner(binding, selected, apiKey) {
  const fence = selected._healthWriteFence;
  return binding.connectionId === selected.connectionId && binding.client === clientKey(apiKey) &&
    binding.importRevision === fence?.importRevision && binding.epoch === fence?.connection?.credentialEpoch;
}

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
  const multipart = /^multipart\/form-data(?:\s*;|$)/i.test(contentType);
  if (!multipart && !/^application\/json(?:\s*;|$)/i.test(contentType)) {
    return { error: terminalResponse(415, "Expected a JSON or multipart video request") };
  }
  if ((request.headers.get("content-encoding") || "identity").toLowerCase() !== "identity") {
    return { error: terminalResponse(415, "Unsupported video request encoding") };
  }
  const bytes = await readMediaBody(request, {
    signal: request.signal, maxBytes: REQUEST_BODY_LIMITS.maxWireBytes, timeoutMs: REQUEST_BODY_LIMITS.timeoutMs,
  });
  const length = request.headers.get("content-length");
  if (length != null && Number(length) !== bytes.length) return { error: errorResponse(400, "Incomplete video request") };
  if (multipart) {
    // Inspect the selector, not the file contents. A JSON-only model inside
    // a form must not accidentally spend quota on the default xAI account.
    try {
      const form = await new Response(bytes, { headers: { "Content-Type": contentType } }).formData();
      const models = form.getAll("model");
      if (models.length > 1) return { error: terminalResponse(400, "Duplicate video model") };
      return { raw: bytes, model: models[0], contentType };
    } catch {
      return { error: terminalResponse(400, "Invalid multipart video request") };
    }
  }
  try {
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { error: errorResponse(400, "Expected a JSON object") };
    return { raw, parsed, model: parsed.model, contentType };
  } catch {
    return { error: errorResponse(400, "Invalid JSON body") };
  }
}

async function resolveVideoProvider(selector) {
  if (selector == null) return { provider: DEFAULT_VIDEO_PROVIDER, model: null };
  if (typeof selector !== "string" || !selector.trim()) return { error: errorResponse(400, "Invalid model") };
  const info = await getModelInfo(selector);
  if (!info.provider) return { error: errorResponse(400, "Combos are not supported for video generation") };
  if (getVideoConfig(info.provider)) return { provider: info.provider, model: info.model };
  if (!selector.includes("/") && info.model === selector) {
    // The generic model resolver does not recognize bare Veo IDs. Never
    // dispatch one to the default provider or rewrite it to a paid successor.
    return { provider: /^veo-/i.test(selector) ? "gemini" : DEFAULT_VIDEO_PROVIDER, model: selector };
  }
  return { error: errorResponse(400, publicMessage("provider_unsupported_modality")) };
}

function videoReceipt(provider, response) {
  if (provider === "gemini") {
    // Include preflight failures and early keepalive headers as well as
    // completed clips. No Interaction in this route is resumable.
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("x-should-retry", "false");
  }
  return response;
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

async function videoAttempt(selected, { provider, model, window, apiKey, endpoint, binding, ...options }) {
  const { signal, deadline, clientSignal, stopped } = window;
  // Check before the shared proactive renewal path as well as at dispatch.
  if (provider === "gemini" && !isGeminiVideoKey(selected)) {
    return { response: terminalResponse(400, "This video model requires an API key connection") };
  }
  const proxyOptions = await videoRoutingPolicy(selected);
  if (signal.aborted) return { response: stopped() };
  const timestamp = binding?.timestamp ?? new Date().toISOString();
  const result = await runAccountAttempt(selected, { provider, model, signal, proxyOptions },
    account => handleVideoProxyCore({ ...account, ...options, provider, signal: clientSignal, deadline, log }));
  const { connectionId, _healthWriteFence: fence } = selected;
  const jobModel = binding?.model ?? (options.requestId ? null : model) ?? result.model ?? null;
  if (provider === DEFAULT_VIDEO_PROVIDER && result.success && result.jobId) {
    const key = bindingKey(result.jobId);
    const existing = jobs.get(key);
    // An idempotent repeat may return the original job. Never attribute that
    // result to a different request on the same grant or to another client.
    // Hash the wire bytes directly; retain neither prompts nor media.
    const submission = options.requestId ? null : createHash("sha256")
      .update(options.action).update("\0").update(options.rawBody).digest("hex");
    if (existing && (!sameOwner(existing, selected, apiKey) ||
        (submission && existing.submission && existing.submission !== submission))) {
      result.success = false;
      result.response = mismatch();
    }
    if (!existing) setBounded(jobs, key, {
      connectionId, model: jobModel, endpoint: binding?.endpoint ?? endpoint, timestamp, client: clientKey(apiKey), submission,
      importRevision: fence?.importRevision, epoch: fence?.connection?.credentialEpoch,
    }, CACHE_LIMITS.usageCache);
  }
  // A poll is an observation of the same job, not another inference. The
  // outbox's unique event ID deduplicates concurrent, late or repeated polls.
  const accountingError = await acceptMeasurements(result, {
    provider, model: jobModel, connectionId, apiKey,
    endpoint: binding?.endpoint ?? endpoint, timestamp, signal: clientSignal,
    eventId: result.jobId ? `video:${digest(provider, connectionId, result.jobId)}` : undefined,
  });
  if (accountingError) return { response: accountingError };
  if (signal.aborted) return { response: stopped() };
  if (result.status === 499) return { response: cancelledResponse() };
  if (result.success) {
    if (!result.jobFailed) await clearAccountError(connectionId, selected, model);
    if (signal.aborted) return { response: stopped() };
    if (provider === DEFAULT_VIDEO_PROVIDER) result.response = withConnectionHeader(result.response, connectionId);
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
    const resolved = await resolveVideoProvider(body.model);
    if (request.signal.aborted) return cancelledResponse();
    if (resolved.error) return resolved.error;
    const { provider, model } = resolved;
    const retirement = getRetiredModelResponse(provider, model, "video");
    if (retirement) return videoReceipt(provider, retirement);
    const idempotencyKey = request.headers.get("idempotency-key");
    let rawBody = body.raw;
    let geminiRequest;
    if (provider === "gemini") {
      const prepared = prepareGeminiVideoRequest(body.parsed, model, action, idempotencyKey);
      if (prepared.error) return videoReceipt(provider, prepared.error);
      geminiRequest = prepared.request;
      rawBody = null;
    } else if (body.parsed) {
      const { changed, error } = prepareVideoInput(body.parsed, action);
      if (error) return terminalResponse(400, error, { code: "invalid_parameter" });
      if (changed || (model && body.parsed.model !== model)) {
        if (model) body.parsed.model = model;
        rawBody = JSON.stringify(body.parsed);
      }
    }
    const delivery = new AbortController();
    const signal = AbortSignal.any([request.signal, delivery.signal]);
    const response = await withMediaKeepalive(createJob({
      provider, model, action, rawBody, geminiRequest, contentType: body.contentType || null, window: videoWindow(signal), apiKey,
      endpoint: new URL(request.url).pathname, idempotencyKey,
    }, request.headers.get("x-connection-id")), { onCancel: reason => delivery.abort(reason) });
    return videoReceipt(provider, response);
  });
}

const createJob = withAccountLoad(async (accountLoad, options, preferredConnectionId) => {
  const { provider, model, window: { signal, stopped } } = options;
  const excluded = new Set();
  let lastRejection;
  while (true) {
    if (signal.aborted) return stopped();
    const selected = await getProviderCredentials(provider, excluded, model, {
      accountLoad, preferredConnectionId, signal, service: "video", lockModel: model ?? VIDEO_LOCK,
      ...(provider === "gemini" && preferredConnectionId && { requiredConnectionId: preferredConnectionId }),
    });
    if (signal.aborted) return stopped();
    if (!selected || selected.allRateLimited) return lastRejection ?? unavailable(selected);
    const result = await videoAttempt(selected, options);
    if (result.success || provider === "gemini" || !await quotaFallback(result, selected, provider, model ?? VIDEO_LOCK)) {
      return signal.aborted ? stopped() : result.response;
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
  const window = videoWindow(request.signal);
  const { signal, stopped } = window;
  if (signal.aborted) return stopped();
  if (!validVideoId(requestId)) return errorResponse(400, "Invalid video request id");
  const provider = DEFAULT_VIDEO_PROVIDER;
  const binding = jobs.get(bindingKey(requestId));
  const requestedProvider = new URL(request.url).searchParams.get("provider");
  if ((requestedProvider && requestedProvider !== provider) || (!binding && requestId.startsWith("gemini/"))) {
    return terminalResponse(400, "This video provider does not support polling");
  }
  const requested = request.headers.get("x-connection-id");
  let preferredConnectionId = binding?.connectionId ?? requested;
  let snapshot;
  if (binding && ((requested && requested !== binding.connectionId) || binding.client !== clientKey(apiKey))) return mismatch();
  if (!preferredConnectionId) {
    // A lost binding, restart or different worker is not permission to try
    // an arbitrary eligible account. Count even paused and locked owners.
    let accounts;
    snapshot = {};
    try { accounts = await getProviderConnections({ provider }, snapshot); }
    catch { return terminalResponse(503, "Unable to verify the creating video connection"); }
    if (signal.aborted) return stopped();
    if (!accounts.length) return unavailable();
    if (accounts.length !== 1) return terminalResponse(409, "Supply the creating connection in x-connection-id to poll this video");
    preferredConnectionId = accounts[0].id;
  }
  const selected = await getProviderCredentials(provider, null, binding?.model ?? null, {
    accountLoad, preferredConnectionId, requiredConnectionId: preferredConnectionId, signal, lockModel: VIDEO_LOCK, service: "video",
  });
  if (signal.aborted) return stopped();
  if (!selected || selected.allRateLimited) return unavailable(selected);
  if (preferredConnectionId !== selected.connectionId || (binding && !sameOwner(binding, selected, apiKey)) ||
      (snapshot && !snapshot.isCurrent())) return mismatch();
  const result = await videoAttempt(selected, { provider, requestId, model: VIDEO_LOCK, window, apiKey, endpoint: "/v1/videos/[id]", binding });
  // A quota lock belongs to polling only, not every model of the account.
  if (!result.success) await quotaFallback(result, selected, provider, VIDEO_LOCK);
  return signal.aborted ? stopped() : result.response;
});
