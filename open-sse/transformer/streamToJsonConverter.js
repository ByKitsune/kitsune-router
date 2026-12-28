import { getResponseServiceTier } from "../providers/serviceTiers.js";
import { consumeSSEStream, parseSSEEvent, streamEventPayload, SSE_COMPLETION_GRACE_MS } from "../utils/sse.js";
import { createResponsesStreamState } from "../utils/responsesStreamHelpers.js";
import { grokCliStreamFailure } from "../translator/response/grok-cli.js";
import { extractResponseError } from "../translator/concerns/responseError.js";
import { STREAM_STALL_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { OPENCODE_QUOTA_PROVIDERS } from "../config/errorConfig.js";

export async function convertResponsesStreamToJson(stream, { signal, onAbort, onActivity, provider, stallTimeoutMs = STREAM_STALL_TIMEOUT_MS } = {}) {
  let response = { id: `resp_${Date.now()}`, object: "response", created_at: Math.floor(Date.now() / 1000), status: "in_progress" };
  const grokCli = provider === "grok-cli";
  const state = createResponsesStreamState({ collectOutput: true, publicCodex: provider === "codex", grokCli });
  let sawEvent = false;
  let serviceTier;
  let completionDeadline = null;
  let failure = null;
  const fail = (message, error = null) => {
    failure ||= error || { type: "stream_error", code: "stream_disconnected", message };
  };
  const processEvent = (event, bufferedEvents) => {
    const data = event.data.trim();
    if (!data) return;
    if (data === "[DONE]") return false;
    if (grokCli) sawEvent = true;
    const parsed = state.observe(event.event, streamEventPayload(event, parseSSEEvent(event)), event.data.length, bufferedEvents);
    if (!parsed) {
      serviceTier = getResponseServiceTier(state.terminal) ?? serviceTier;
      return !state.hasFinalUsage;
    }
    serviceTier = getResponseServiceTier(parsed) ?? serviceTier;
    // Preserve OpenCode quota metadata attached to an error frame before
    // reducing the stream to a single Responses object.
    const error = extractResponseError(parsed, OPENCODE_QUOTA_PROVIDERS.has(provider) ? provider : null);
    if (parsed.response && typeof parsed.response === "object") {
      // Queue/creation metadata does not establish the delivered pricing tier.
      const { service_tier: _provisionalTier, usage: _usage, ...snapshot } = parsed.response;
      response = { ...response, ...snapshot };
    }
    if (error) { fail("Upstream Responses stream failed", error.error); return false; }
    if (state.terminal) {
      if (state.hasFinalUsage) return false;
      completionDeadline = Date.now() + SSE_COMPLETION_GRACE_MS;
    }
  };
  if (!stream?.getReader) fail("Missing upstream Responses stream");
  else {
    try {
      await consumeSSEStream(stream, processEvent, { responses: true, signal, onActivity, deadline: () => completionDeadline, idleTimeoutMs: stallTimeoutMs });
      if (!state.terminal && !failure) fail("Responses stream closed before a terminal event", grokCli ? grokCliStreamFailure(!sawEvent) : null);
    } catch (error) {
      if (signal?.aborted) {
        await onAbort?.({ ...(state.usage ? { usage: state.usage } : {}), ...(serviceTier ? { service_tier: serviceTier } : {}) });
        throw signal.reason || error;
      }
      fail(
        error instanceof RangeError ? error.message : "Invalid upstream Responses stream",
        error?.code === "stream_stall_timeout" ? { type: "stream_error", code: "stream_stall_timeout", message: error.message } : null,
      );
    }
  }
  if (failure) { response.status = "failed"; response.error = failure; }
  if (serviceTier) response.service_tier = serviceTier;
  if (!response.output?.length) response.output = state.completedItems();
  if (state.usage) response.usage = state.usage;
  return response;
}
