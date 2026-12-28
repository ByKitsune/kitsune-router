import { acceptUsageRecord } from "open-sse/handlers/chatCore/streamingHandler.js";
import { extractUsageFromResponse } from "open-sse/handlers/chatCore/requestDetail.js";
import { completeErrorFraming, parseUpstreamError } from "open-sse/utils/error.js";
import { chatChoiceFailure, extractResponseError } from "open-sse/translator/concerns/responseError.js";
import { acceptsChatEnvelope, unwrapChatEnvelope } from "open-sse/utils/compatibleChat.js";
import { FORMATS } from "open-sse/translator/formats.js";
import { getGeminiServiceTierSelection, getServiceTierAccounting } from "open-sse/providers/serviceTiers.js";
import { hasIncurredUsage } from "open-sse/utils/incurredUsage.js";
import { mergeUsageSnapshot } from "open-sse/utils/usageTracking.js";
import { retryVetoed } from "open-sse/config/accountTransport.js";
import { mediaBodyChunks } from "open-sse/utils/mediaBody.js";
import { createSSEParser, parseSSEEvent, SSE_LIMITS, streamEventPayload } from "open-sse/utils/sse.js";
import { createUtf8Text } from "open-sse/utils/utf8Text.js";
import { UPSTREAM_JSON_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { isCodeBuddy } from "open-sse/config/codebuddy.js";
import { normalizeCodeBuddyFrame } from "open-sse/utils/codebuddyStream.js";
import { GOOGLE_QUOTA_RESET_HINTS } from "open-sse/config/errorConfig.js";
import { DIAGNOSTIC_BYTES } from "../contract.js";

// The workbench displays a complete provider capture, not live inference.
// Inspect native replies before releasing anything: an HTTP 200 may carry a
// denial, including a private verification URL, after several ordinary deltas.
async function captureReply(response, provider, signal, receipt, selectedApi) {
  const wrappedChat = selectedApi !== "responses" && acceptsChatEnvelope(provider, FORMATS.OPENAI);
  const mime = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  const ndjson = mime === "application/x-ndjson" || mime === "application/ndjson";
  const framed = ndjson || mime === "text/event-stream";
  const parser = framed ? createSSEParser({ mode: ndjson ? "ndjson" : "sse", responses: provider === "codex" }) : null;
  const text = framed ? null : createUtf8Text(16 * 1024);
  const frames = [];
  const google = GOOGLE_QUOTA_RESET_HINTS.providers.has(provider);
  let bytes = 0;
  let seen = false;
  let terminal = false;
  let done = false;
  let failure;
  function observe(data, event) {
    const batch = google ? data?.data ?? data : wrappedChat ? unwrapChatEnvelope(data, event) : data;
    if (Array.isArray(batch)) {
      if (!google || !batch.length || batch.length > SSE_LIMITS.outputItems) throw new TypeError("Unexpected batch");
      for (const item of batch) inspect(item);
    } else inspect(batch);
  }
  function inspect(item) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new TypeError("Invalid envelope");
    const payload = isCodeBuddy(provider) ? normalizeCodeBuddyFrame(item) : item;
    seen = true;
    receipt.tokens = mergeUsageSnapshot(receipt.tokens, payload);
    if (payload.service_tier != null || payload.response?.service_tier != null || payload.usage?.service_tier != null) {
      receipt.serviceTier = getServiceTierAccounting(provider, receipt.serviceTier, payload);
    }
    failure ??= extractResponseError(payload, provider) || chatChoiceFailure(payload, provider);
    if (!failure && (payload.type === "response.failed" || payload.status === "failed")) throw new TypeError("Failed response");
    done ||= payload.done === true || payload.type === "message_stop" || payload.type === "response.completed" || payload.type === "response.incomplete";
    terminal ||= done || payload.choices?.some(choice => choice?.finish_reason)
      || (payload.response ?? payload).candidates?.some(candidate => candidate?.finishReason ?? candidate?.finish_reason);
  }
  function event(frame) {
    if (frames.length >= SSE_LIMITS.outputItems) throw new RangeError("Too many events");
    if (frame.data.trim() === "[DONE]") terminal = done = true;
    else observe(streamEventPayload(frame, parseSSEEvent(frame, { allowGoogleBatch: google })), frame);
    if (!failure) frames.push(ndjson ? `${frame.data}\n` : `${frame.event ? `event: ${frame.event}\n` : ""}data: ${frame.data.replaceAll("\n", "\ndata: ")}\n\n`);
  }
  for await (const chunk of mediaBodyChunks(response, { signal, maxBytes: DIAGNOSTIC_BYTES, timeoutMs: UPSTREAM_JSON_TIMEOUT_MS })) {
    bytes += chunk.byteLength;
    if (parser) {
      if (!failure && !done) for (const frame of parser.feed(chunk)) {
        event(frame);
        if (failure || done) break;
      }
      if ((failure || done) && !response.headers.has("content-length")) break;
    } else text.append(chunk);
  }
  if (!completeErrorFraming(response, bytes)) throw new TypeError("Incomplete diagnostic reply");
  if (parser) {
    if (!failure && !done) for (const frame of parser.end()) event(frame);
    if (failure) return { failure };
    if (!seen || !terminal) throw new TypeError("Unfinished stream");
    return { text: frames.join(""), type: ndjson ? "application/x-ndjson" : "text/event-stream" };
  }
  const raw = text.finish();
  observe(JSON.parse(raw));
  return failure ? { failure } : { text: raw, type: "application/json" };
}

// Each dispatch has its own event. A later credential exchange is permitted
// only after a complete uncharged rejection. Cancellation retains measured work.
export async function inspectDiagnostic(response, { provider, model, connectionId, selectedTier, timestamp, executor, signal, onFailure, selectedApi }) {
  const selection = provider === "gemini" ? getGeminiServiceTierSelection(selectedTier, response.headers) : { requestedServiceTier: selectedTier };
  const receipt = { provider, model, connectionId, timestamp, eventId: crypto.randomUUID(), endpoint: "/api/translator/send",
    silent: true, serviceTier: getServiceTierAccounting(provider, selection), tokens: null };
  try {
    if (response.ok) {
      const reply = await captureReply(response, provider, signal, receipt, selectedApi);
      if (!reply.failure) {
        receipt.status = "ok";
        return { reply: new Response(reply.text, { headers: {
          "Content-Type": reply.type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        } }) };
      }
      await onFailure(reply.failure.error, reply.failure.status, reply.failure.claudeAccessFailure);
      return { status: reply.failure.status };
    }
    let uncertain = false;
    const failure = await parseUpstreamError(response, executor.provider === provider ? executor : { provider }, (body, capture) => {
      uncertain = capture.uncertain;
      receipt.tokens = extractUsageFromResponse(body);
      receipt.serviceTier = getServiceTierAccounting(provider, selection, body);
    }, { signal });
    const refreshable = response.status === 401 && failure.statusCode === 401 && !uncertain && !hasIncurredUsage(receipt.tokens)
      && !retryVetoed(response) && !failure.noReplay && !failure.requestScoped && !failure.claudeAccessFailure;
    await onFailure(failure, failure.statusCode, failure.claudeAccessFailure);
    return { status: failure.statusCode, refreshable };
  } finally {
    if (receipt.tokens) await acceptUsageRecord({ ...receipt, status: signal.aborted ? "aborted" : receipt.status ?? "error" });
  }
}
