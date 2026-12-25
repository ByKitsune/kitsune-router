// Shared helpers for image provider adapters
import { setTimeout as delay } from "node:timers/promises";
import { canonicalizeUsage, extractUsage } from "../../utils/usageTracking.js";
import { MAX_UPSTREAM_ERROR_BYTES, parseUpstreamError, requestRefusalDetails } from "../../utils/error.js";
import { sanitizeClientError } from "../../utils/clientErrors.js";
import { mediaBodyChunks, readMediaBody } from "../../utils/mediaBody.js";
import { detectImageMime, fetchImageAsBase64, parseDataUri } from "../../translator/concerns/image.js";
import { discardAccountResponse, hasAccountProxyPolicy } from "../../utils/accountTransport.js";
import { codexQuotaCode, codexQuotaResetAtMs } from "../../utils/codexQuota.js";
import { isRequestValidationError } from "../../services/accountFallback.js";
import { classifyProviderAccess } from "../../services/providerAccess.js";
import { IMAGE_MODEL_REJECTION_CODES } from "../../config/codexImage.js";
import { hasResponseWork } from "../../utils/incurredUsage.js";
import { hasExplicitVeto, retryVetoed } from "../../config/accountTransport.js";
import { unmarkedManagedRelayDenials } from "../../config/managedRelay.js";
import { imageFailureStatus, waitForImage } from "./lifecycle.js";
import { IMAGE_POLLING_ORIGINS } from "../../config/imagePolling.js";
import {
  IMAGE_BASE64_PATTERN, MAX_IMAGE_RESPONSE_BYTES, IMAGE_RESPONSE_BODY_TIMEOUT_MS, IMAGE_RESPONSE_CHUNK_BATCH,
  MEDIA_ERROR_BODY_TIMEOUT_MS, IMAGE_REFERENCE_CONCURRENCY, MAX_IMAGE_BYTES, MAX_IMAGE_REFERENCE_BYTES,
} from "../../config/mediaConfig.js";

export function decodeImageBase64(value, maxBytes = MAX_IMAGE_RESPONSE_BYTES) {
  if (typeof value !== "string" || !value || value.length % 4 || value.length > 4 * Math.ceil(maxBytes / 3) || !IMAGE_BASE64_PATTERN.test(value)) return null;
  const bytes = Buffer.from(value, "base64");
  if (bytes.length < 12 || bytes.length > maxBytes || bytes.toString("base64") !== value) return null;
  const mimeType = detectImageMime(bytes);
  return mimeType ? { bytes, mimeType } : null;
}

export const POLL_INTERVAL_MS = 1500;
export const POLL_TIMEOUT_MS = 120000;

export const sleep = (ms, signal) => delay(ms, undefined, { signal });

function imageRoutingError(message) {
  return Object.assign(new Error(message), { code: "unsafe_image_provider_route" });
}

export function assertImagePollingUrl(value, provider) {
  let url;
  try { url = new URL(value); } catch { throw imageRoutingError("Invalid image provider polling URL"); }
  if (typeof value !== "string" || url.protocol !== "https:" || url.username || url.password
    || !IMAGE_POLLING_ORIGINS[provider]?.includes(url.origin)) {
    throw imageRoutingError("Image provider polling URL is outside its allowed API origins");
  }
  return url.href;
}

// Account credentials cannot follow a provider redirect to a different route.
// The shared transport rejects redirects; retain the policy for custom callers.
export async function fetchImageProvider(transport, url, init = {}) {
  try {
    const signal = init.signal ?? transport.signal;
    signal?.throwIfAborted();
    const response = await waitForImage(transport.fetch(url, { ...init, redirect: "error" }), signal, discardAccountResponse);
    if (response.status >= 300 && response.status < 400) {
      void response.body?.cancel().catch(() => {});
      throw imageRoutingError("Image provider redirect refused");
    }
    return response;
  } catch (error) {
    // Native fetch exposes its redirect policy rejection as a TypeError with
    // this fixed cause. A response/malformed URL is handled above separately.
    if (error?.cause?.message === "unexpected redirect") throw imageRoutingError("Image provider redirect refused");
    throw error;
  }
}

// Only inspect protocol error fields in a completed JSON body or SSE event.
export function imageProviderDenial(provider, value) {
  const error = value?.error ?? value?.response?.error ?? (value?.type === "error" ? value : null);
  const refusal = error && requestRefusalDetails(error, provider);
  if (refusal) return refusal;
  const denied = classifyProviderAccess(provider, 200, value);
  if (denied || provider !== "codex" || !IMAGE_MODEL_REJECTION_CODES.has(error?.code)) return denied;

  // In-band model denials have no HTTP status to carry the distinction between
  // an unsupported model, a missing model and an account's model entitlement.
  const explicit = Number(error.status ?? error.status_code ?? error.statusCode);
  const status = [400, 403, 404, 422].includes(explicit) ? explicit
    : error.code === "model_not_found" ? 404
    : ["model_not_supported", "unsupported_model"].includes(error.code) ? 400 : 403;
  return { ...sanitizeClientError(error, { status, providerIds: [provider] }), status, requestScoped: true, noReplay: true };
}

export function reportedImageUsage(value) {
  const raw = value?.response?.usage ?? value?.usage ?? value?.error?.usage ?? value?.response?.error?.usage ??
    value?.usageMetadata ?? value?.usage_metadata ?? value?.response?.usageMetadata ?? value?.response?.usage_metadata;
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.estimated === true) return null;
  // A provider can report an exact aggregate without giving a split. Retain
  // only that measurement; do not infer token prices from an image count.
  const aggregate = raw.total_tokens ?? raw.totalTokenCount ?? raw.total_token_count;
  if (Number.isSafeInteger(aggregate) && aggregate > 0 && raw.prompt_tokens === undefined && raw.input_tokens === undefined
      && raw.completion_tokens === undefined && raw.output_tokens === undefined && raw.promptTokenCount === undefined
      && raw.prompt_token_count === undefined && raw.candidatesTokenCount === undefined && raw.candidates_token_count === undefined) {
    const counts = canonicalizeUsage(extractUsage(value));
    if (counts?.total_tokens !== aggregate || counts.usage_invalid || counts.cache_write_invalid) return null;
    return counts;
  }
  const prompt = raw.prompt_tokens ?? raw.input_tokens ?? raw.promptTokenCount ?? raw.prompt_token_count;
  const thoughts = raw.thoughtsTokenCount ?? raw.thoughts_token_count ?? 0;
  const total = raw.totalTokenCount ?? raw.total_token_count;
  const output = raw.completion_tokens ?? raw.output_tokens ?? raw.candidatesTokenCount ?? raw.candidates_token_count ??
    (Number.isSafeInteger(total) ? total - prompt - thoughts : undefined);
  if (!Number.isSafeInteger(prompt) || prompt < 0 || !Number.isSafeInteger(output) || output < 0 ||
      !Number.isSafeInteger(thoughts) || thoughts < 0 || !Number.isSafeInteger(prompt + output + thoughts) || prompt + output + thoughts <= 0) return null;
  if ((raw.input_tokens !== undefined && raw.input_tokens !== prompt) ||
      (raw.output_tokens !== undefined && raw.output_tokens !== output) ||
      (raw.total_tokens !== undefined && raw.total_tokens !== prompt + output)) return null;
  if (total !== undefined && total !== prompt + output + thoughts) return null;
  const tokens = canonicalizeUsage(extractUsage(value));
  if (!tokens || tokens.usage_invalid === true || tokens.cache_write_invalid === true) return null;
  // Usage payloads can include diagnostic strings and private vendor fields.
  // Keep measured billing units, not an unrestricted copy of the document.
  if (raw.input_tokens !== undefined) tokens.input_tokens = prompt;
  if (raw.output_tokens !== undefined) tokens.output_tokens = output;
  for (const field of ["input_tokens_details", "output_tokens_details"]) {
    if (raw[field] == null) continue;
    for (const key of ["cached_tokens", "reasoning_tokens", "text_tokens", "image_tokens"]) {
      const count = raw[field][key];
      if (Number.isSafeInteger(count) && count >= 0) (tokens[field] ??= {})[key] = count;
    }
  }
  const tier = value?.response?.service_tier ?? value?.service_tier;
  if (typeof tier === "string" && /^[a-z_0-9-]{1,40}$/i.test(tier)) tokens.actualServiceTier = tier;
  return tokens;
}

function checkImageBodyLength(response, size) {
  const encoding = response.headers?.get("content-encoding");
  const declared = response.headers?.get("content-length");
  // Fetch returns decoded bytes, not the advertised compressed wire length.
  if ((!encoding || encoding === "identity") && declared != null && Number(declared) !== size) {
    throw new Error("Incomplete image provider response");
  }
}

export async function readImageProviderBytes(response, signal, maxBytes = MAX_IMAGE_RESPONSE_BYTES, timeoutMs = IMAGE_RESPONSE_BODY_TIMEOUT_MS) {
  let bytes;
  try {
    bytes = await readMediaBody(response, { signal, maxBytes, timeoutMs });
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code === "media_body_timeout") throw new DOMException("Image provider response timed out", "TimeoutError");
    throw error;
  }
  checkImageBodyLength(response, bytes.length);
  return bytes;
}

async function readImageErrorText(response, signal) {
  const bytes = Buffer.allocUnsafe(MAX_UPSTREAM_ERROR_BYTES);
  let used = 0;
  try {
    for await (const chunk of mediaBodyChunks(response, {
      signal, maxBytes: MAX_UPSTREAM_ERROR_BYTES, timeoutMs: MEDIA_ERROR_BODY_TIMEOUT_MS,
    })) {
      bytes.set(chunk, used);
      used += chunk.byteLength;
    }
  } catch (error) {
    // A client can leave after a full usage object arrived but before EOF.
    // Only that cancellation may retain bytes for accounting. Never accept
    // a prefix after overflow, transport failure or the provider deadline.
    if (imageFailureStatus(signal) !== "aborted" || error !== signal.reason) throw error;
  }
  checkImageBodyLength(response, used);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, used));
}

export async function parseMediaError(response, observeUsage, clientSignal, provider) {
  let text = "";
  let value;
  try {
    text = await readImageErrorText(response, clientSignal);
    value = JSON.parse(text);
  } catch {
    // Keep the status, headers and any complete plain-text diagnostic.
  }
  const bodyComplete = !!value && typeof value === "object" && !Array.isArray(value);
  if (bodyComplete) observeUsage?.(value);
  // Observed usage survives a disconnect, but it cannot authorize replay.
  clientSignal?.throwIfAborted();
  const captured = new Response(text, { status: response.status, headers: response.headers });
  if (unmarkedManagedRelayDenials.has(response)) unmarkedManagedRelayDenials.add(captured);
  const diagnostics = await parseUpstreamError(captured, provider ? { provider } : null, null, { signal: clientSignal });
  if (retryVetoed(response) || hasExplicitVeto(value) || hasResponseWork(value)) diagnostics.noReplay = true;
  clientSignal?.throwIfAborted();
  const error = value?.error ?? value?.response?.error ?? value;
  const rejected = bodyComplete && (typeof error === "string" ? !!error.trim() :
    [error?.message, error?.code, error?.detail, error !== value && error?.type].some(field =>
      typeof field === "string" ? !!field.trim() : Number.isInteger(field) && field >= 400));
  const quotaCode = provider === "codex" && [400, 403, 429].includes(response.status) &&
    !isRequestValidationError(response.status, diagnostics.message, diagnostics) && codexQuotaCode(error);
  if (quotaCode) {
    diagnostics.code = quotaCode;
    const header = response.headers.get("x-codex-primary-reset-at");
    const reset = codexQuotaResetAtMs(error) ?? (/^\d+$/.test(header) ? Number(header) * 1000 : null);
    if (Number.isSafeInteger(reset) && reset > Date.now() && Number.isFinite(new Date(reset).getTime())) {
      diagnostics.quotaResetAtMs = reset;
      diagnostics.resetsAtMs = Math.max(diagnostics.resetsAtMs || 0, reset);
    }
  }
  if (provider === "codex" && response.status === 400 && !diagnostics.code &&
      /^The '[a-z0-9.-]+' model is not supported when using Codex with a ChatGPT account\.?$/i.test(diagnostics.message)) {
    diagnostics.code = "model_not_supported";
  }
  return { ...diagnostics, bodyComplete, rejected };
}

// Bound successful provider JSON as carefully as error bodies. Cancellation
// never depends on an upstream source acknowledging its cleanup promise.
export async function readImageProviderJson(
  response, callerSignal, maxBytes = MAX_IMAGE_RESPONSE_BYTES, timeoutMs = IMAGE_RESPONSE_BODY_TIMEOUT_MS,
  { allowString = false } = {},
) {
  if (callerSignal?.aborted) {
    try { void response.body?.cancel(callerSignal.reason).catch(() => {}); } catch {}
  }
  callerSignal?.throwIfAborted();
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Image provider returned an empty response");
  const deadline = new AbortController();
  const signal = callerSignal ? AbortSignal.any([callerSignal, deadline.signal]) : deadline.signal;
  const timer = setTimeout(() => deadline.abort(new DOMException("Image provider response timed out", "TimeoutError")), timeoutMs);
  timer.unref?.();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const chunks = [];
  const blocks = [];
  let bytes = 0;
  let complete = false;
  let rejectRead;
  const discard = () => { try { void reader.cancel(signal?.reason).catch(() => {}); } catch {} };
  const onAbort = () => { discard(); rejectRead?.(signal.reason); };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (signal?.aborted) onAbort();
    signal?.throwIfAborted();
    const declaredBytes = Number(response.headers?.get?.("content-length"));
    if (declaredBytes > maxBytes) throw new RangeError("Image provider response exceeds size limit");
    while (true) {
      // Keep only the current read's rejection, rather than one promise reaction
      // per tiny chunk retained until an entire response finishes.
      const { done, value } = await new Promise((resolve, reject) => {
        rejectRead = reject;
        try { Promise.resolve(reader.read()).then(resolve, reject); } catch (error) { reject(error); }
      });
      rejectRead = null;
      signal?.throwIfAborted();
      if (done) { complete = true; break; }
      if (!value.byteLength) continue;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new RangeError("Image provider response exceeds size limit");
      chunks.push(decoder.decode(value, { stream: true }));
      if (chunks.length >= IMAGE_RESPONSE_CHUNK_BATCH) {
        blocks.push(chunks.join(""));
        chunks.length = 0;
      }
    }
    checkImageBodyLength(response, bytes);
    chunks.push(decoder.decode());
    let result;
    blocks.push(chunks.join(""));
    try { result = JSON.parse(blocks.join("")); }
    catch { throw new Error("Invalid image provider JSON response"); }
    if (allowString && typeof result === "string") return result;
    if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid image provider response");
    return result;
  } finally {
    clearTimeout(timer);
    rejectRead = null;
    signal?.removeEventListener("abort", onAbort);
    if (!complete) discard();
    try { reader.releaseLock(); } catch { /* A cancellation may have released it. */ }
  }
}

// Map OpenAI size to provider-specific aspect ratio
export function sizeToAspectRatio(size) {
  if (!size || typeof size !== "string") return "1:1";
  const map = {
    "1024x1024": "1:1",
    "1024x1792": "9:16",
    "1792x1024": "16:9",
    "1024x1536": "2:3",
    "1536x1024": "3:2",
  };
  return map[size] || "1:1";
}

// Keep arbitrary image URLs behind the same pinned public-IP, byte-budget and
// image-signature policy used by chat media. A proxy cannot replace that guard.
export async function readImageUrl(url, signal, transport, timeoutMs) {
  signal?.throwIfAborted();
  if (hasAccountProxyPolicy(transport?.proxyOptions)) {
    throw new Error("[ProxyFetch] Remote image downloads require inline data when an account proxy is configured");
  }
  const image = await waitForImage(fetchImageAsBase64(url, { signal, timeoutMs }), signal);
  signal?.throwIfAborted();
  const parsed = image && parseDataUri(image.url);
  if (!parsed) throw Object.assign(new Error("Remote image download rejected or unavailable"), { code: "unsafe_image_asset" });
  return { base64: parsed.base64, mimeType: image.mimeType || parsed.mimeType };
}

export function invalidImageReference(message = "Invalid reference image. Use a data URL, HTTP(S) URL, or raw base64 image.") {
  return Object.assign(new Error(message), { status: 400, retryable: false });
}

// Only mutate the adapters' private slots, never the incoming body. Validate
// inline references first; reserve a worker only for a pinned HTTP(S) download.
export async function resolveImageReferences(slots, clientSignal, transport, timeoutMs) {
  clientSignal?.throwIfAborted();
  let remaining = MAX_IMAGE_REFERENCE_BYTES;
  let remote;
  function account(image, occurrences = 1) {
    const bytes = Buffer.byteLength(image.base64, "base64");
    if (!bytes) throw invalidImageReference();
    const cost = bytes * occurrences;
    if (bytes > MAX_IMAGE_BYTES || cost > remaining) throw invalidImageReference("Reference images exceed size limit");
    remaining -= cost;
  }
  for (const [index, image] of slots.entries()) {
    if (typeof image !== "string") {
      if (image && !image.file_id) account(image);
      continue;
    }
    // Share only exact URLs in this attempt. The provider still receives
    // each occurrence, so a duplicate must not bypass its decoded byte cap.
    remote ??= new Map();
    const indices = remote.get(image);
    if (indices) indices.push(index);
    else remote.set(image, [index]);
  }
  if (!remote) return slots;

  const stop = remote.size > 1 ? new AbortController() : null;
  const signal = !stop ? clientSignal : clientSignal ? AbortSignal.any([clientSignal, stop.signal]) : stop.signal;
  const pending = remote.entries();
  async function download() {
    try {
      for (const [url, indices] of pending) {
        signal?.throwIfAborted();
        const image = await readImageUrl(url, signal, transport, timeoutMs);
        account(image, indices.length);
        for (const index of indices) slots[index] = image;
      }
    } catch (error) {
      const failure = error?.code === "unsafe_image_asset" ? invalidImageReference(error.message) : error;
      stop?.abort(failure);
      throw failure;
    }
  }
  if (!stop) {
    await download();
    return slots;
  }
  const count = Math.min(remote.size, IMAGE_REFERENCE_CONCURRENCY);
  // A source may not acknowledge cancellation promptly. Keep observing all
  // workers but release the caller and stop admitting queued references.
  const aborted = Promise.withResolvers();
  const onAbort = () => aborted.reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    await Promise.race([Promise.all(Array.from({ length: count }, download)), aborted.promise]);
    return slots;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export function nowSec() {
  return Math.floor(Date.now() / 1000);
}
