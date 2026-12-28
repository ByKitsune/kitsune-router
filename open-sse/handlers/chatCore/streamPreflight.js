import { RETRY_INSPECTION, hasExplicitVeto, retryVetoed } from "../../config/accountTransport.js";
import { ERROR_TYPES } from "../../config/errorConfig.js";
import { STREAM_FIRST_CHUNK_TIMEOUT_MS, UPSTREAM_JSON_MAX_BYTES, UPSTREAM_JSON_TIMEOUT_MS } from "../../config/runtimeConfig.js";
import { isCodeBuddy } from "../../config/codebuddy.js";
import { normalizeCodeBuddyFrame } from "../../utils/codebuddyStream.js";
import { acceptsChatEnvelope, unwrapChatEnvelope } from "../../utils/compatibleChat.js";
import { createUtf8Text } from "../../utils/utf8Text.js";
import { FORMATS, isGoogleFormat } from "../../translator/formats.js";
import { extractResponseError, chatChoiceFailure } from "../../translator/concerns/responseError.js";
import { geminiGenerationFailure } from "../../translator/concerns/finishReason.js";
import { hasInvalidUsageCounters } from "../../translator/concerns/usage.js";
import { getResponseServiceTier } from "../../providers/serviceTiers.js";
import { completeErrorFraming, MAX_UPSTREAM_ACCOUNTING_BYTES } from "../../utils/error.js";
import { hasIncurredUsage, hasResponseWork } from "../../utils/incurredUsage.js";
import { createSSEParser, parseSSEEvent, streamEventPayload } from "../../utils/sse.js";
import { canonicalizeUsage, mergeUsageSnapshot } from "../../utils/usageTracking.js";

const CHAT_SHELL_FIELDS = new Set(["id", "object", "created", "model", "system_fingerprint", "choices", "usage", "service_tier"]);
const CHOICE_SHELL_FIELDS = new Set(["index", "delta", "finish_reason", "logprobs"]);

// Unknown extensions, refusal/tool fragments, whitespace and explicit stops
// already belong to the application. Only admit known non-generating shells.
function isPreamble(chunk, google) {
  if (google) {
    const data = chunk.response ?? chunk;
    return (data.usageMetadata != null || data.usage_metadata != null) &&
      Object.keys(data).every(key => key === "usageMetadata" || key === "usage_metadata" || key === "modelVersion");
  }
  if (chunk.type === "ping" && Object.keys(chunk).length === 1) return true;
  if (!Object.keys(chunk).every(key => CHAT_SHELL_FIELDS.has(key))) return false;
  if (!Array.isArray(chunk.choices)) return chunk.choices == null && chunk.usage != null;
  return chunk.choices.every(choice => {
    if (!choice || typeof choice !== "object" || Array.isArray(choice) || choice.finish_reason || choice.logprobs != null ||
        !Object.keys(choice).every(key => CHOICE_SHELL_FIELDS.has(key))) return false;
    const delta = choice.delta;
    return delta && typeof delta === "object" && !Array.isArray(delta) &&
      Object.keys(delta).every(key => key === "role" ? delta.role === "assistant"
        : key === "content" && (delta.content == null || delta.content === ""));
  });
}

// Keep ownership of a pending read across the deadline. Never clone an
// unbounded upstream, await cancellation acknowledgement or submit again.
function handoff(reader, prefix, outstanding, eof) {
  let position = 0;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    reader.releaseLock();
  };
  return new ReadableStream({
    async pull(controller) {
      if (position < prefix.length) {
        const bytes = prefix[position];
        prefix[position++] = null;
        controller.enqueue(bytes);
        return;
      }
      try {
        const next = eof ? { done: true } : await (outstanding || reader.read());
        outstanding = null;
        if (released) return;
        if (next.done) { release(); controller.close(); }
        else controller.enqueue(next.value);
      } catch (error) {
        if (!released) { release(); controller.error(error); }
      }
    },
    cancel(reason) {
      if (released) return;
      void reader.cancel(reason).catch(() => {});
      release();
    },
  }, { highWaterMark: 0 });
}

// Some gateways send SSE with a JSON content type. Keep only enough
// undecided prefix bytes to distinguish those streams. A real JSON answer
// may put a billable receipt after many kilobytes of output, so read the
// complete bounded document without buffering its raw chunks as well.
export async function inspectJsonStream(response, signal, provider, targetFormat) {
  const reader = response.body.getReader();
  const google = isGoogleFormat(targetFormat);
  const sniff = new TextDecoder("utf-8", { fatal: true });
  const prefix = [];
  let prefixText = "", prefixBytes = 0, json;
  let cancelled = false;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    void reader.cancel(signal?.reason).catch(() => {});
    reader.releaseLock();
  };
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, Math.min(STREAM_FIRST_CHUNK_TIMEOUT_MS, UPSTREAM_JSON_TIMEOUT_MS));
  try {
    for (let reads = 0; !cancelled; reads++) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (cancelled) return null;
      if (done) break;
      if ((reads + 1) % RETRY_INSPECTION.maxChunks === 0) await new Promise(resolve => setImmediate(resolve));
      if (!value.byteLength) continue;
      if (json) {
        if (value.byteLength > UPSTREAM_JSON_MAX_BYTES - json.bytes) { cancel(); return null; }
        json.append(value);
        continue;
      }
      // Decode only the prefix for sniffing; the full decoder receives the
      // original views, including a BOM or a partial multibyte sequence.
      const bytes = value.subarray(0, MAX_UPSTREAM_ACCOUNTING_BYTES - prefixBytes);
      prefixText = (prefixText + sniff.decode(bytes, { stream: true })).trimStart();
      prefix.push(value);
      prefixBytes += value.byteLength;
      if (/^(?:data:|event:|:)/.test(prefixText)) return { body: handoff(reader, prefix, null, false) };
      if (prefixText.startsWith("{") || (google && prefixText.startsWith("["))) {
        if (prefixBytes > UPSTREAM_JSON_MAX_BYTES) { cancel(); return null; }
        json = createUtf8Text(16 * 1024, Number(response.headers.get("content-length")));
        for (const part of prefix) json.append(part);
        prefix.length = 0;
        prefixText = "";
      } else if (prefixBytes >= MAX_UPSTREAM_ACCOUNTING_BYTES || prefix.length >= RETRY_INSPECTION.maxChunks ||
          (prefixText && !"data:".startsWith(prefixText) && !"event:".startsWith(prefixText))) {
        cancel();
        return null;
      }
    }
    if (cancelled) return null;
    signal?.throwIfAborted();
    if (!json || !completeErrorFraming(response, json.bytes)) { cancel(); return null; }
    let payload = JSON.parse(json.finish());
    if (targetFormat === FORMATS.OPENAI && isCodeBuddy(provider)) payload = normalizeCodeBuddyFrame(payload);
    else if (acceptsChatEnvelope(provider, targetFormat)) payload = unwrapChatEnvelope(payload);
    // Reading a large answer for its receipt is not permission to derive an
    // account policy decision from it. Keep the smaller evidence bound.
    const failure = json.bytes <= MAX_UPSTREAM_ACCOUNTING_BYTES && (extractResponseError(payload, provider) ||
      chatChoiceFailure(payload, provider) || (google && geminiGenerationFailure(payload, provider)));
    reader.releaseLock();
    return { failure: failure || { status: 502, error: { code: "unexpected_json_response",
      message: "Upstream returned JSON instead of a streaming response", noReplay: true } }, payload,
      tier: getResponseServiceTier(payload, undefined, provider) };
  } catch (error) {
    cancel();
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

// This optional check is for Chat/Google SSE only. A confirmed error can
// still have a usage trailer, so do not discard the prefix on first error.
export async function inspectStreamStart(response, target, provider, signal, timeoutMs) {
  const google = isGoogleFormat(target);
  if (!timeoutMs || (target !== FORMATS.OPENAI && !google)) return null;
  const wrappedChat = acceptsChatEnvelope(provider, target);
  const reader = response.body.getReader();
  const prefix = [];
  let bytes = 0, eof = false, terminal = false, veto = retryVetoed(response);
  // Ignoring a non-SSE body as an empty generation could repeat paid work.
  const parser = createSSEParser({ allowIndentedData: google, maxEventChars: MAX_UPSTREAM_ACCOUNTING_BYTES,
    onUnknownField() { veto = true; } });
  let failure, usage, tier, pending, timer;
  const timeout = Symbol("preflight deadline");
  const deadline = performance.now() + timeoutMs;
  const expired = new Promise(resolve => { timer = setTimeout(resolve, timeoutMs, timeout); });
  const cancel = () => { void reader.cancel(signal?.reason).catch(() => {}); };
  const forward = () => ({ body: handoff(reader, prefix, pending, eof) });
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    signal?.throwIfAborted();
    for (let reads = 0; reads < RETRY_INSPECTION.maxChunks && performance.now() < deadline; reads++) {
      pending = reader.read();
      const next = await Promise.race([pending, expired]);
      signal?.throwIfAborted();
      if (next === timeout) return forward();
      pending = null;
      eof = next.done;
      if (!eof) {
        if (!next.value.byteLength) continue;
        prefix.push(next.value);
        bytes += next.value.byteLength;
        if (bytes > MAX_UPSTREAM_ACCOUNTING_BYTES) return forward();
      }
      for (const event of eof ? parser.end() : parser.feed(next.value)) {
        const raw = event.data.trim();
        if (!raw) continue;
        if (raw === "[DONE]") { terminal = true; break; }
        const frame = streamEventPayload(event, parseSSEEvent(event));
        const data = wrappedChat ? unwrapChatEnvelope(frame, event) : frame;
        if (frame !== data) veto ||= !!frame.id || hasExplicitVeto(frame);
        const problem = extractResponseError(data, provider) || (google ? geminiGenerationFailure(data, provider) : chatChoiceFailure(data, provider));
        if (!problem && !isPreamble(data, google)) return forward();
        const envelope = google ? data.response ?? data : data;
        const report = google ? envelope.usageMetadata ?? envelope.usage_metadata : envelope.usage;
        usage = mergeUsageSnapshot(usage, data);
        tier = getResponseServiceTier(data, undefined, provider) ?? tier;
        veto ||= hasExplicitVeto(data) || !!data.id || !!envelope.id || !!envelope.responseId || !!envelope.response_id ||
          (report != null && (typeof report !== "object" || Array.isArray(report) ||
            hasInvalidUsageCounters(report, google ? "gemini" : undefined))) ||
          (problem && (failure || hasResponseWork(data)));
        if (problem) failure ??= problem;
      }
      if (terminal || eof) break;
    }
    if ((!terminal && !eof) || !completeErrorFraming(response, bytes)) return forward();
    const measured = canonicalizeUsage(usage) ?? failure?.usage;
    failure ??= { status: 502, error: { ...ERROR_TYPES[502], code: "empty_stream", message: "The upstream stream ended before providing an answer." } };
    // Empty EOF alone gives no proof the model didn't run. A well-framed
    // empty DONE or typed capacity rejection is positive evidence.
    if (veto || hasIncurredUsage(measured) || failure.requestScoped ||
        (failure.error.code === "empty_stream" ? !terminal : ![429, 503].includes(failure.status))) {
      failure.error = { ...failure.error, noReplay: true };
    }
    if (!eof) cancel();
    reader.releaseLock();
    return { failure, measured, tier };
  } catch (error) {
    if (signal?.aborted) {
      cancel(); reader.releaseLock();
      return { aborted: true, measured: canonicalizeUsage(usage), tier };
    }
    // An unrecognized or malformed event is not an empty stream. Give the
    // ordinary bounded decoder the exact same bytes and any failed read.
    if (error instanceof SyntaxError || error instanceof RangeError || error instanceof TypeError || pending) return forward();
    cancel(); reader.releaseLock(); throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    parser.reset();
  }
}
