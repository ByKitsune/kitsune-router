import { hasExplicitVeto, retryVetoed } from "../config/accountTransport.js";
import { unmarkedManagedRelayDenials } from "../config/managedRelay.js";
import { SERVICE_TIER_WIRE_VALUES } from "../config/serviceTierConfig.js";
import { DEFAULT_ERROR_MESSAGES, HTTP_STATUS } from "../config/runtimeConfig.js";
import { IMAGE_RESPONSE_CHUNK_BATCH, MEDIA_ERROR_BODY_TIMEOUT_MS } from "../config/mediaConfig.js";
import { classifyAvailabilityError, isRequestValidationError } from "../services/accountFallback.js";
import { classifyProviderAccess, refreshAccessDecision } from "../services/providerAccess.js";
import { permitsRefresh, validToken } from "../services/tokenRefresh/grant.js";
import { reportedUsageCost } from "../translator/concerns/usage.js";
import { hasResponseWork } from "../utils/incurredUsage.js";
import {
  completeErrorFraming, createErrorResult, extractResetsAtMs, googleErrorRouting, hasChallengeHeader, isEdgeChallenge, isHtmlResponse, MAX_UPSTREAM_ACCOUNTING_BYTES,
  MAX_UPSTREAM_ERROR_BYTES, parseErrorJson, parseUpstreamErrorBody,
} from "../utils/error.js";

const record = value => !!value && typeof value === "object" && !Array.isArray(value);
const count = value => Number.isSafeInteger(value) && value >= 0;

// A proxy or renewal implementation can settle after its caller has stopped
// waiting. Observe the late promise and discard unowned response bodies.
export function awaitProvider(pending, signal, onLate) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    Promise.resolve(pending).then(value => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) onLate?.(value);
      else resolve(value);
    }, error => {
      signal.removeEventListener("abort", abort);
      reject(error);
    });
  });
}

// reader.cancel() also resolves pending reads with done:true. Only a naturally
// closed, correctly framed document can supply an account verdict or usage.
export async function readProviderDocument(response, signal, successLimit) {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const success = response.ok && !hasChallengeHeader(response) && !isHtmlResponse(response);
  const maxBytes = success ? successLimit : MAX_UPSTREAM_ACCOUNTING_BYTES;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const chunks = [];
  const blocks = [];
  let size = 0;
  let naturallyClosed = false;
  let cancelled = false;
  void reader.closed.then(() => {
    if (!signal.aborted && !cancelled) naturallyClosed = true;
  }, () => {});
  const cancel = () => {
    if (cancelled || naturallyClosed) return;
    cancelled = true;
    // Upstream cleanup may never acknowledge cancellation. Do not wait on it.
    void reader.cancel(signal.reason).catch(() => {});
  };
  const timer = success ? null : setTimeout(cancel, MEDIA_ERROR_BODY_TIMEOUT_MS);
  timer?.unref?.();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (signal.aborted || unmarkedManagedRelayDenials.has(response)) return null;
    while (true) {
      const { done, value } = await reader.read();
      if (cancelled || (signal.aborted && !naturallyClosed)) return null;
      if (done) break;
      if (!value.byteLength) continue;
      size += value.byteLength;
      if (size > maxBytes) return null;
      chunks.push(decoder.decode(value, { stream: true }));
      if (chunks.length >= IMAGE_RESPONSE_CHUNK_BATCH) {
        blocks.push(chunks.join(""));
        chunks.length = 0;
      }
    }
    if (!completeErrorFraming(response, size)) return null;
    chunks.push(decoder.decode());
    blocks.push(chunks.join(""));
    const text = blocks.join("");
    const json = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    const body = response.ok ? JSON.parse(json) : parseErrorJson(json);
    return record(body) ? { body, text, size } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

const detailCounters = ["cached_tokens", "reasoning_tokens", "image_tokens", "text_tokens", "audio_tokens", "video_tokens", "file_tokens",
  "cache_creation_tokens", "cache_creation_5m_tokens", "cache_creation_1h_tokens"];
const counters = ["prompt_tokens", "input_tokens", "completion_tokens", "output_tokens", "total_tokens",
  "cached_tokens", "reasoning_tokens", "cache_write_tokens", "cache_write_30m_tokens", "cache_write_12h_tokens",
  "prompt_cache_hit_tokens", "prompt_cache_miss_tokens"];

// Usage can accompany a failed request. Project only documented measurements,
// never the surrounding error, arbitrary usage extensions, or caller input.
export function providerMeasurements(body, provider) {
  if (!body) return null;
  let amount, measured;
  for (const source of [body, body.response, body.error, body.response?.error, body.result, body.data]) {
    if (!record(source)) continue;
    let raw = source.usage;
    if (!raw && (provider === "gemini" || provider === "google_ai_studio")) {
      // EmbedContent and BatchEmbedContents report only promptTokenCount.
      // https://aistudio.google.com/api-reference/embeddings#Resource:EmbeddingUsageMetadata
      const metadata = source.usageMetadata ?? source.usage_metadata;
      if (metadata) raw = {
        prompt_tokens: metadata.promptTokenCount ?? metadata.prompt_token_count,
        total_tokens: metadata.totalTokenCount ?? metadata.total_token_count,
        estimated: metadata.estimated,
      };
    }
    if (!raw && provider === "ollama-local" && source.prompt_eval_count != null) {
      raw = { prompt_tokens: source.prompt_eval_count, cached_tokens: source.prompt_eval_cached_count };
    }
    if (!record(raw)) continue;
    // A directly reported charge is independent of estimated or unavailable
    // token counts, and can be outside the envelope carrying those counts.
    // https://docs.x.ai/developers/rest-api-reference/inference/videos
    if (provider === "xai" && count(raw.cost_in_usd_ticks) && amount?.cost_in_usd_ticks === undefined) {
      amount = { cost_in_usd_ticks: raw.cost_in_usd_ticks, cost: raw.cost_in_usd_ticks / 10_000_000_000 };
    } else if (!amount && reportedUsageCost(raw) !== undefined) {
      amount = { cost: raw.cost };
    }
    if (measured || raw.estimated === true) continue;
    const usage = {};
    for (const key of counters) {
      if (count(raw[key])) usage[key] = raw[key];
      else if (raw[key] != null) usage.usage_invalid = true;
    }
    for (const name of ["prompt_tokens_details", "input_tokens_details", "completion_tokens_details", "output_tokens_details"]) {
      const detail = raw[name];
      if (!record(detail)) continue;
      for (const key of detailCounters) {
        if (count(detail[key])) (usage[name] ??= {})[key] = detail[key];
        else if (detail[key] != null) usage.usage_invalid = true;
      }
    }
    if (!Object.keys(usage).length) continue;
    if (raw.usage_invalid || raw.cache_write_invalid) usage.usage_invalid = true;
    if (raw.token_counts_partial === true) usage.token_counts_partial = true;
    const tier = source.service_tier ?? body.service_tier ?? raw.actualServiceTier;
    if (SERVICE_TIER_WIRE_VALUES.includes(tier)) usage.actualServiceTier = tier;
    measured = usage;
  }
  if (!measured) return amount ?? null;
  if (amount) Object.assign(measured, amount);
  return measured;
}

export function terminalFailure(status, message, usage = null, diagnostics = {}) {
  return { ...createErrorResult(status, message, null, { ...diagnostics, noReplay: true }), usage };
}

function acceptedWork(value, video) {
  if (!record(value)) return false;
  return value.usage != null || value.usageMetadata != null || value.usage_metadata != null ||
    value.accepted === true || value.success === true || value.created != null || value.id != null ||
    value.job_id != null || value.task_id != null || value.polling_url != null || value.status_url != null ||
    (video && (value.request_id != null || value.video != null)) || value.embedding != null || value.embeddings != null ||
    (Array.isArray(value.data) && value.data.length > 0) ||
    (typeof value.status === "string" && /^(pending|processing|in_progress|queued|running|done|completed|succeeded|failed|expired|cancelled|canceled|incomplete)$/i.test(value.status));
}

function expiredAccessToken(error) {
  if (error?.param != null || error?.details != null ||
      (error?.type != null && !["authentication_error", "unauthorized", "invalid_token"].includes(error.type))) return false;
  const code = error?.code ?? error?.error_code;
  if (code != null) return typeof code === "string" && /^(?:access_token_expired|token_expired|expired_token|expired_access_token)$/i.test(code);
  const message = typeof error.error === "string" ? error.error : error.message;
  return typeof message === "string" && /^(?:(?:access )?token (?:has |is )?)?expired\.?$/i.test(message.trim());
}

// Returns null only for a complete non-error document. A rejection can permit
// one same-grant renewal OR quota fallback, never both. Neither authorization
// nor an idempotency header proves that a failed POST created no work.
export function providerRejection(response, document, provider, usage, credentials, video = false) {
  const status = response.status;
  const body = document?.body;
  // An intermediary cannot supply an accepted job, grant renewal or account
  // restriction. The caller already projected measurements from the document.
  const intercepted = () => terminalFailure(response.ok ? HTTP_STATUS.BAD_GATEWAY : status,
    "The upstream service did not return a valid API response.", usage, { requestScoped: true });
  if (hasChallengeHeader(response) || isHtmlResponse(response)) return intercepted();
  if (!body) {
    const code = response.ok || status < 400 ? HTTP_STATUS.BAD_GATEWAY : status;
    return terminalFailure(code, response.ok ? "Invalid upstream JSON response" : DEFAULT_ERROR_MESSAGES[code] || "Upstream request failed");
  }
  const error = body.error ?? body.response?.error;
  const failed = value => typeof value === "string" && (/^(failed|error|expired|cancelled|canceled|incomplete)$/i.test(value.trim()) ||
    (!video && /^(pending|processing|queued|running|in_progress)$/i.test(value.trim())));
  if (response.ok && error == null && body.type !== "error" && body.success !== false && body.response?.success !== false &&
      !failed(body.status) && !failed(body.response?.status) && body.type !== "response.failed" && body.type !== "response.incomplete") return null;
  const denied = classifyProviderAccess(provider, response.ok ? 200 : status, body);
  if (denied) return terminalFailure(denied.status, denied.message, usage, denied);
  if (isEdgeChallenge(response, body, document.text)) return intercepted();

  const diagnostics = document.size <= MAX_UPSTREAM_ERROR_BYTES ? parseUpstreamErrorBody(response, document.text) : {};
  const validation = isRequestValidationError(response.ok ? 400 : status, diagnostics.message, diagnostics);
  const failureStatus = response.ok ? validation ? 400 : 502 : status;
  const rejection = error ?? body;
  const evidence = typeof rejection === "string" ? rejection.trim() : record(rejection) &&
    [rejection.message, rejection.code, rejection.detail, rejection.type].some(field => typeof field === "string" && field.trim());
  const google = (provider === "gemini" || provider === "google_ai_studio") && record(error)
    ? googleErrorRouting(provider, status, error, response.headers) : null;
  const veto = response.ok || !evidence || validation || usage != null || google?.noReplay || google?.requestScoped ||
    retryVetoed(response) || hasExplicitVeto(body) || hasResponseWork(body) ||
    [body, body.error, body.response, body.response?.error, body.result, body.data].some(item => acceptedWork(item, video) || hasExplicitVeto(item));
  // A conflicting policy/error code must not become an account quota merely
  // because an intermediary rewrote the outer HTTP status to 429.
  if (!veto && [400, 403, 429].includes(status)) {
    const typedQuota = classifyAvailabilityError(status === 429 ? 400 : status, "", diagnostics).kind === "quota";
    const plainQuota = status === 429 && !diagnostics.code && !diagnostics.type &&
      (/^quota$/i.test(diagnostics.message) || classifyAvailabilityError(400, diagnostics.message).kind === "quota");
    if (typedQuota || plainQuota || google?.googleQuota) {
      const reset = extractResetsAtMs(response, diagnostics.message) ?? google?.resetsAtMs;
      return { ...createErrorResult(429, "Rate limit exceeded", reset), allowAccountFallback: true, usage };
    }
  }

  // Do not echo upstream authorization text, traces or arbitrary diagnostic IDs.
  // Preserve actionable request-validation diagnostics through the public sanitizer.
  const project = value => typeof value === "string" &&
    ![credentials?.apiKey, credentials?.accessToken, credentials?.refreshToken, credentials?.copilotToken,
      credentials?.providerSpecificData?.copilotToken, credentials?.connectionName].some(secret => secret && value.includes(secret))
    ? value : undefined;
  const clientFault = validation && (failureStatus === 400 || failureStatus === 422);
  const publicDiagnostic = clientFault ? { code: project(diagnostics.code), type: project(diagnostics.type), param: project(diagnostics.param) } : {};
  const message = clientFault || status === 404 || (response.ok && provider === "ollama-local") ? project(diagnostics.message) : null;
  const failure = terminalFailure(failureStatus, message || DEFAULT_ERROR_MESSAGES[failureStatus] || "Upstream request failed", usage, publicDiagnostic);
  if (!veto && status === 401 && expiredAccessToken(record(error) ? error : body)) failure.allowRefresh = true;
  return failure;
}

// A grant can rotate even if the client leaves during its commit. Finish the
// conditional write, then check the same whole-attempt signal before resending.
export function renewForRetry(options, refresh) {
  return awaitProvider(renewGrant(options, refresh), options.signal);
}

async function renewGrant({ provider, credentials, signal, beforeRefresh, onCredentialsRefreshed }, refresh) {
  if (!permitsRefresh(credentials)) return null;
  try {
    if (beforeRefresh) await beforeRefresh();
    signal.throwIfAborted();
    const next = await refresh();
    const denied = refreshAccessDecision(provider, next);
    if (denied) return terminalFailure(denied.status, denied.message, null, denied);
    if (!validToken(next?.accessToken) && !validToken(next?.apiKey) && !validToken(next?.copilotToken)) return null;
    if (onCredentialsRefreshed) await onCredentialsRefreshed(next);
    signal.throwIfAborted();
    return { credentials: { ...credentials, ...next } };
  } catch (error) {
    signal.throwIfAborted();
    const denied = refreshAccessDecision(provider, error);
    if (denied) return terminalFailure(denied.status, denied.message, null, denied);
    if (error?.code === "STALE_CONNECTION_WRITE") {
      return { ...terminalFailure(503, "Credentials changed during refresh", null, { code: error.code }), localFailure: true };
    }
    return terminalFailure(502, "Upstream credential refresh failed");
  }
}
