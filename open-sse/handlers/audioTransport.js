import { createAccountTransport, discardAccountResponse } from "../utils/accountTransport.js";
import {
  completeErrorFraming, createErrorResult, extractResetsAtMs, hasChallengeHeader, isEdgeChallenge, isHtmlResponse,
  MAX_UPSTREAM_ACCOUNTING_BYTES, MAX_UPSTREAM_ERROR_BYTES, parseErrorJson, parseUpstreamErrorBody,
} from "../utils/error.js";
import { hasExplicitVeto, retryVetoed } from "../config/accountTransport.js";
import { unmarkedManagedRelayDenials } from "../config/managedRelay.js";
import { MEDIA_ERROR_BODY_TIMEOUT_MS } from "../config/mediaConfig.js";
import { FETCH_CONNECT_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { classifyAvailabilityError, isRequestValidationError } from "../services/accountFallback.js";
import { classifyProviderAccess } from "../services/providerAccess.js";
import { hasResponseWork } from "../utils/incurredUsage.js";
import { mediaBodyChunks } from "../utils/mediaBody.js";

// The connection deadline must not kill an active response. The caller signal
// still owns the body, including late headers from transports that ignore abort.
export function createAudioTransport(credentials, options, kind) {
  const account = createAccountTransport(credentials, options);
  const audio = options.audio;
  let sent = false;
  return Object.freeze({
    ...account, audio,
    async fetch(url, init = {}) {
      const deadline = new AbortController();
      const signal = AbortSignal.any([deadline.signal, ...[account.signal, init.signal].filter(Boolean)]);
      const timer = setTimeout(() => deadline.abort(new DOMException(`${kind} response headers timed out`, "TimeoutError")), FETCH_CONNECT_TIMEOUT_MS);
      timer.unref?.();
      let onAbort;
      try {
        signal.throwIfAborted();
        const aborted = new Promise((_, reject) => {
          onAbort = () => reject(signal.reason);
          signal.addEventListener("abort", onAbort, { once: true });
        });
        // Selection was checked just before dispatch. Async file conversion,
        // upload and poll waits can outlive that admission; never adopt a new
        // account, or a new proxy policy, for an existing job.
        const pending = (async () => {
          if (audio?.revalidate && (sent || (kind === "STT" && ["gemini", "huggingface"].includes(audio.provider)))) {
            if (!await audio.revalidate()) throw new AudioProviderError(audioTerminal(503, "Audio account is no longer available"));
            signal.throwIfAborted();
          }
          sent = true;
          const response = await account.fetch(url, { ...init, signal });
          if (signal.aborted) { discardAccountResponse(response); signal.throwIfAborted(); }
          if (!unmarkedManagedRelayDenials.has(response)) audio?.headers(response.headers);
          // Route a mislabeled success through the bounded rejection reader.
          // A page can never be an audio clip, transcript or accepted job.
          if (response.ok && (hasChallengeHeader(response) || isHtmlResponse(response))) {
            return new Response(response.body, { status: 502, headers: response.headers });
          }
          // The caller never requested a range. Partial audio or SSE cannot
          // prove completion or supply an authoritative account decision.
          if (audio && response.ok && (response.status === 206 || response.headers?.has?.("content-range"))) {
            discardAccountResponse(response);
            throw new AudioProviderError(audioTerminal(502, "Partial audio provider response"));
          }
          return response;
        })();
        return await Promise.race([pending, aborted]);
      } catch (error) {
        if (deadline.signal.aborted && !account.signal?.aborted) {
          throw Object.assign(new Error(`${kind} response headers timed out`), { code: `${kind}_HEADER_TIMEOUT` });
        }
        throw error;
      } finally {
        clearTimeout(timer);
        if (onAbort) signal.removeEventListener("abort", onAbort);
      }
    },
  });
}

export function audioTerminal(status, message, diagnostics = {}) {
  return { ...createErrorResult(status, message, null, { ...diagnostics, noReplay: true }), localFailure: true };
}

// Buffer.from(..., "base64") accepts truncated, mispadded and non-canonical
// input. Check the unused bits directly instead of round-tripping large clips.
export function isAudioBase64(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  if (padding && value.length % 4) return false;
  const length = value.length - padding;
  switch (length % 4) {
    case 1: return false;
    case 2: return "AQgw".includes(value[length - 1]);
    case 3: return "AEIMQUYcgkosw048".includes(value[length - 1]);
    default: return true;
  }
}

// Only an error constructed here can carry a trusted provider decision. A
// transport exception with an arbitrary `upstream` field is not evidence.
export class AudioProviderError extends Error {
  constructor(result) {
    super(result.error);
    this.result = result;
  }
}

function denialResult(provider, status, body) {
  const decision = classifyProviderAccess(provider, status, body);
  if (decision) return audioTerminal(decision.status, decision.message, decision);
}

// Called only on a complete decoded JSON object or a framed native event.
// Observe the measurements before checking result shape or terminal status.
export function observeAudioDocument(body, audio) {
  audio?.observe(body);
  if (body?.error || body?.response?.error || body?.type === "error" || body?.status === "failed" || body?.status === "error"
    || (audio?.provider === "deepgram" && (body?.err_code || body?.err_msg))) {
    const result = denialResult(audio?.provider, 200, body);
    throw new AudioProviderError(result ?? audioTerminal(502, "Audio provider returned an error"));
  }
  if ([body?.status, body?.response?.status].some(status => ["failed", "error", "cancelled", "canceled", "incomplete"].includes(status))) {
    throw new AudioProviderError(audioTerminal(502, "Audio provider did not finish the request"));
  }
  const google = body?.response ?? body;
  const candidate = google?.candidates?.[0];
  if (audio?.provider === "gemini" && ["SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT", "IMAGE_SAFETY", "SPII"]
    .includes(google?.promptFeedback?.blockReason ?? google?.prompt_feedback?.block_reason ?? candidate?.finishReason ?? candidate?.finish_reason)) {
    throw new AudioProviderError(audioTerminal(403, "The upstream service does not permit this request.", {
      code: "upstream_request_blocked", requestScoped: true,
    }));
  }
  return body;
}

async function readRejection(response, signal, maxBytes) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const chunks = [];
  let size = 0;
  let complete = false;
  try {
    for await (const bytes of mediaBodyChunks(response, { signal, maxBytes, timeoutMs: MEDIA_ERROR_BODY_TIMEOUT_MS })) {
      size += bytes.byteLength;
      chunks.push(decoder.decode(bytes, { stream: true }));
    }
    chunks.push(decoder.decode());
    complete = completeErrorFraming(response, size) && !unmarkedManagedRelayDenials.has(response);
  } catch {
    signal?.throwIfAborted();
  }
  const text = chunks.join("");
  const body = parseErrorJson(text);
  return { body, complete: complete && (!text.trim() || (!!body && typeof body === "object" && !Array.isArray(body))) };
}

function hasAudioOutput(body, submission) {
  if (!body) return false;
  if (hasResponseWork(body)) return true;
  for (const value of [body, body.response, body.error, body.response?.error, body.data]) {
    if (value?.audio || value?.audioContent || value?.results?.channels || typeof value?.transcript === "string" ||
        value?.words?.length || value?.segments?.length || value?.chunks?.length || value?.transcripts?.length ||
        typeof value?.text === "string" || (submission && (value?.id || ["queued", "processing", "completed"].includes(value?.status)))) return true;
  }
  return false;
}

const CREDENTIAL_REJECTIONS = new Set(["invalid_api_key", "invalid_api_key_error", "invalid_token", "expired_token", "token_expired"]);

// Speech errors frequently quote rejected text, references or API keys. Never
// feed that prose to clients, cooldown rules or account policy classification.
export async function audioRejection(response, kind, { signal, audio, submission, poll, localDiagnostic } = {}) {
  const status = response.status;
  const { body, complete } = await readRejection(response, signal, localDiagnostic ? MAX_UPSTREAM_ERROR_BYTES : MAX_UPSTREAM_ACCOUNTING_BYTES);
  const intercepted = hasChallengeHeader(response) || isHtmlResponse(response);
  if (complete && body) {
    audio?.observe(body);
    const denial = !intercepted && denialResult(audio?.provider, status, body);
    if (denial) return denial;
  }
  if (intercepted || isEdgeChallenge(response, body, "")) {
    return audioTerminal(response.ok ? 502 : status, "The upstream service did not return a valid API response.", { requestScoped: true });
  }
  const diagnostics = localDiagnostic ? { request_id: parseUpstreamErrorBody(response, "").request_id } : {};
  // An incomplete local diagnostic may only preserve a fixed validation
  // message. It cannot supply policy, usage or permission to retry.
  const local = localDiagnostic?.(body, status);
  if (local) return audioTerminal(local.status, local.message, { ...diagnostics, ...local });
  const error = complete && (body?.error ?? body?.response?.error ?? body);
  const code = error?.code ?? error?.error_code;
  const evidence = { code, type: error?.type ?? error?.status };
  const veto = !complete || retryVetoed(response) || hasExplicitVeto(body) || audio?.incurred || hasAudioOutput(body, submission);
  const reset = extractResetsAtMs(response);
  if (poll) {
    if (!veto && (status >= 500 || status === 429)) return { retryPoll: true, resetsAtMs: reset };
    return audioTerminal(502, "Unable to read submitted transcription");
  }
  const availability = classifyAvailabilityError(status, "", evidence);
  if (!availability.kind && ([400, 404, 413, 415, 422].includes(status) || isRequestValidationError(status, "", evidence))) {
    return audioTerminal(!localDiagnostic && [404, 422].includes(status) ? 400 : status,
      `${kind} provider rejected the requested parameters (HTTP ${status})`, { ...diagnostics, code: "invalid_request_error" });
  }
  // HTTP 5xx, ambiguous auth and untyped 403 are not proof that a paid
  // operation was refused before work. Only explicit pre-work classes may
  // enter the ordinary account fallback policy.
  const retry = !veto && !response.ok && !["edge-tts", "google-tts"].includes(audio?.provider)
    && (availability.kind === "quota" || availability.kind === "billing" ||
    (status === 401 && CREDENTIAL_REJECTIONS.has(code)));
  if (!retry && submission && status >= 500) return audioTerminal(502, "Could not confirm transcription submission");
  const message = availability.kind === "billing" ? "Insufficient credits for this audio request"
    : response.ok ? "Unexpected audio provider response" : `${kind} provider returned HTTP ${status}`;
  const result = createErrorResult(status < 400 ? 502 : availability.statusCode, message, reset, {
    ...diagnostics, ...(availability.code && { code: availability.code }), noReplay: !retry,
  });
  if (!retry) result.localFailure = true;
  return result;
}
