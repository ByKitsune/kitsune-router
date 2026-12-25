// Dedicated to the non-Chat agent protocols: SOLO sessions, gRPC-web and ACP.
// A successful submission starts work, even before a reply stream is opened.
import { UpstreamHeadersTimeout, unconfirmedDelivery } from "../config/accountTransport.js";
import { STREAM_HEADERS_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { UPSTREAM_ERROR_BODY_TIMEOUT_MS } from "../config/errorConfig.js";
import { checkAttemptWindow } from "../services/attemptBudget.js";
import { ACCESS_DECISION } from "../services/providerAccess.js";
import { extractResponseError } from "../translator/concerns/responseError.js";
import { discardAccountResponse, fetchWithAccountPolicy, getAccountRoutingPolicy, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { sanitizeClientError } from "../utils/clientErrors.js";
import { completeErrorFraming, MAX_UPSTREAM_ACCOUNTING_BYTES } from "../utils/error.js";
import { readMediaBody } from "../utils/mediaBody.js";
import { canonicalizeUsage, mergeUsageSnapshot, normalizeUsage } from "../utils/usageTracking.js";
import { hasIncurredUsage } from "../utils/incurredUsage.js";

export function agentPolicy({ credentials, proxyOptions }) {
  return proxyOptions && Object.isFrozen(proxyOptions) ? proxyOptions : getAccountRoutingPolicy(credentials, proxyOptions);
}

export async function checkAgentDispatch({ attemptBudget, signal, checkAdmission }) {
  checkAttemptWindow(attemptBudget, signal);
  if (!checkAdmission) return;
  const admitted = await checkAdmission();
  checkAttemptWindow(attemptBudget, signal);
  if (!admitted) throw Object.assign(new Error("The selected connection changed before dispatch"), { code: "STALE_CONNECTION_WRITE" });
}

export async function fetchAgentRequest(url, init, policy, signal, timeoutMs = STREAM_HEADERS_TIMEOUT_MS) {
  signal?.throwIfAborted();
  const deadline = new AbortController();
  const combined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  const timer = setTimeout(() => deadline.abort(new UpstreamHeadersTimeout(timeoutMs)), timeoutMs);
  let abort;
  try {
    // fetchWithAccountPolicy also discards a late response when an adapter
    // ignores the signal. Do not make caller cancellation wait for headers.
    const cancelled = new Promise((_, reject) => {
      abort = () => reject(combined.reason);
      combined.addEventListener("abort", abort, { once: true });
    });
    const request = fetchWithAccountPolicy(url, { ...init, signal: combined, upstreamHeadersTimeoutMs: timeoutMs }, policy);
    const response = await Promise.race([request, cancelled]);
    if (combined.aborted || (response.ok && (response.status === 206 || response.headers.has("content-range")))) {
      discardAccountResponse(response);
      throw unconfirmedDelivery();
    }
    return response;
  } catch (error) {
    signal?.throwIfAborted();
    if (isAccountRoutingFailure(error)) throw error;
    // A dropped POST or a failed follow-up GET cannot authorize another turn.
    throw unconfirmedDelivery();
  } finally {
    clearTimeout(timer);
    combined.removeEventListener("abort", abort);
  }
}

// Only a complete, bounded document may supply a session ID or a policy code.
export async function readAgentDocument(response, signal) {
  try {
    const bytes = await readMediaBody(response, { signal, maxBytes: MAX_UPSTREAM_ACCOUNTING_BYTES, timeoutMs: UPSTREAM_ERROR_BODY_TIMEOUT_MS });
    signal?.throwIfAborted();
    if (!completeErrorFraming(response, bytes.byteLength)) return null;
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

export function agentUsage(previous, raw, onUsageObserved) {
  const next = normalizeUsage(raw);
  if (!next) return previous;
  // The normalizer retains raw detail objects. Keep measured counters, not
  // arbitrary provider diagnostics, on the intermediate Chat wire.
  for (const key of ["prompt_tokens_details", "completion_tokens_details"]) {
    const source = next[key];
    if (!source) continue;
    const details = {};
    for (const field of ["cached_tokens", "cache_creation_tokens", "cache_creation_5m_tokens", "cache_creation_1h_tokens",
      "reasoning_tokens", "audio_tokens", "image_tokens", "text_tokens", "accepted_prediction_tokens", "rejected_prediction_tokens"]) {
      if (Number.isSafeInteger(source[field]) && source[field] >= 0) details[field] = source[field];
    }
    if (Object.keys(details).length) next[key] = details;
    else delete next[key];
  }
  const usage = mergeUsageSnapshot(previous, { usage: raw }, next);
  if (usage.prompt_tokens == null || usage.completion_tokens == null) usage.token_counts_partial = true;
  else {
    delete usage.token_counts_partial;
    const total = usage.prompt_tokens + usage.completion_tokens;
    if (next.total_tokens === undefined && Number.isSafeInteger(total)) usage.total_tokens = total;
  }
  // Core owns the one accounting event. This is only an observation for a
  // caller abort or exception before the response can transfer its snapshot.
  if (onUsageObserved && !usage.estimated && (hasIncurredUsage(usage) || usage.prompt_tokens === 0 ||
      usage.completion_tokens === 0 || usage.total_tokens === 0 || usage.cost === 0)) {
    onUsageObserved(canonicalizeUsage(usage));
  }
  return usage;
}

// A JSON response in place of the negotiated agent stream must contain an
// explicit error. A bare code on an unrelated object cannot authorize a hold.
export function agentDocumentFailure(provider, document, previousUsage, onUsageObserved) {
  if (document?.error || document?.response?.error || document?.type === "error") return agentFailure(provider, document, previousUsage, onUsageObserved);
  return agentFailure(provider, null, agentUsage(previousUsage, document?.usage, onUsageObserved));
}

// Call only for a native error envelope, never a tool, prompt or text delta.
// Retain a verified provider code (not a private decision object) across the
// internal JSON/SSE hop so Core can independently bind it to this attempt.
export function agentFailure(provider, body, previousUsage, onUsageObserved) {
  const native = body?.response?.error ?? (body?.error && typeof body.error === "object" ? body.error : body);
  const failure = extractResponseError({ error: native || {} }, provider);
  const { status } = failure;
  const decision = failure.error[ACCESS_DECISION] || failure.requestScoped;
  const code = native?.code ?? native?.error_code ?? (typeof native?.error === "string" ? native.error : native?.type);
  const error = sanitizeClientError({ code: decision ? code : failure.error.code,
    type: failure.error.type, message: decision ? failure.error.message : undefined }, { status });
  const usage = agentUsage(previousUsage, body?.usage ?? body?.response?.usage ?? native?.usage, onUsageObserved);
  return { status, noRetry: true, payload: usage ? { error, usage } : { error } };
}
