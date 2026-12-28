import { FORMATS, isGoogleFormat } from "../../translator/formats.js";
import { needsTranslation } from "../../translator/index.js";
import { createSSETransformStreamWithLogger, createPassthroughStreamWithLogger } from "../../utils/stream.js";
import { isCodeBuddyNDJSON } from "../../utils/codebuddyStream.js";
import { pipeWithDisconnect } from "../../utils/streamHandler.js";
import { PROVIDERS } from "../../config/providers.js";
import { STREAM_STALL_TIMEOUT_MS, STREAM_PREFLIGHT_MS, STREAM_DIAGNOSTICS } from "../../config/runtimeConfig.js";
import { createStreamDiagnostics } from "../../utils/streamDiagnostics.js";
import { inspectJsonStream, inspectStreamStart } from "./streamPreflight.js";
import { OPENCODE_QUOTA_PROVIDERS } from "../../config/errorConfig.js";
import { buildRequestDetail, extractUsageFromResponse, saveUsageRecord, formatDoneLine } from "./requestDetail.js";
import { saveRequestDetail } from "@/lib/usageDb.js";
import { SSE_HEADERS_CORS as SSE_HEADERS } from "../../utils/sseConstants.js";
import { getServiceTierAccounting } from "../../providers/serviceTiers.js";
import { createClaudeAccessError, createErrorResult } from "../../utils/error.js";
import { hasIncurredUsage, hasResponseWork } from "../../utils/incurredUsage.js";
import { hasExplicitVeto, retryVetoed } from "../../config/accountTransport.js";
import { canonicalizeUsage } from "../../utils/usageTracking.js";
import { sanitizeClientError } from "../../utils/clientErrors.js";

// Codex returns Responses API SSE → which client format to translate INTO, by request sourceFormat.
// Preserve each client's native envelope; unknown sources fall back to OpenAI.
const CODEX_SOURCE_TO_TARGET = {
  [FORMATS.OPENAI_RESPONSES]: FORMATS.OPENAI_RESPONSES,
  [FORMATS.CLAUDE]: FORMATS.CLAUDE,
  [FORMATS.ANTIGRAVITY]: FORMATS.ANTIGRAVITY,
  [FORMATS.GEMINI]: FORMATS.GEMINI,
  [FORMATS.GEMINI_CLI]: FORMATS.GEMINI_CLI,
  [FORMATS.VERTEX]: FORMATS.VERTEX,
};

/**
 * Determine which SSE transform stream to use based on provider/format.
 */
function buildTransformStream({ provider, sourceFormat, targetFormat, reqLogger, toolNameMap, wireToolNames, customToolNames, model, connectionId, body, wireBody, onStreamComplete, apiKey, responseModel, ndjson }) {
  // The requested endpoint, not the caller's user-agent, owns response framing.
  const isResponsesProvider = PROVIDERS[provider]?.format === FORMATS.OPENAI_RESPONSES;
  const needsCodexTranslation = isResponsesProvider && targetFormat === FORMATS.OPENAI_RESPONSES;

  if (needsCodexTranslation) {
    const codexTarget = CODEX_SOURCE_TO_TARGET[sourceFormat] || FORMATS.OPENAI;
    return createSSETransformStreamWithLogger(FORMATS.OPENAI_RESPONSES, codexTarget, provider, reqLogger, toolNameMap, model, connectionId, body, onStreamComplete, apiKey, customToolNames, responseModel, wireToolNames);
  }

  if (needsTranslation(targetFormat, sourceFormat)) {
    return createSSETransformStreamWithLogger(targetFormat, sourceFormat, provider, reqLogger, toolNameMap, model, connectionId, body, onStreamComplete, apiKey, customToolNames, responseModel, wireToolNames, ndjson);
  }

  // An accounting-only request for OpenAI's usage trailer must not add an
  // empty choices array to a client's stream unless the client asked for it.
  const privateUsageTrailer = provider === "openai" && targetFormat === FORMATS.OPENAI
    && wireBody?.stream_options?.include_usage === true && body?.stream_options?.include_usage !== true;
  // Count only choices actually requested upstream. Some adapters strip n.
  const forwardedChoices = targetFormat === FORMATS.OPENAI ? wireBody?.n ?? 1 : null;
  return createPassthroughStreamWithLogger(provider, reqLogger, model, connectionId, body, onStreamComplete, apiKey, toolNameMap, targetFormat, wireToolNames, responseModel, privateUsageTrailer, forwardedChoices, ndjson);
}

export async function acceptUsageRecord(options) {
  try {
    const receipt = await saveUsageRecord(options);
    if (receipt?.accepted === false) throw new Error("Usage was not accepted");
    return receipt;
  } catch {
    throw Object.assign(new Error("Usage accounting could not be accepted"), { code: "usage_acceptance_failed", status: 503 });
  }
}

// The abort waiter must capture the transform, not the async setup frame
// (which holds both the caller's request and the provider's upload).
function withAbortRecording(streamController, transformStream, onStreamAborted) {
  let recorded = false;
  let acceptance;
  const settleAbort = reason => {
    if (recorded) return acceptance;
    recorded = true;
    acceptance = Promise.resolve().then(() =>
      onStreamAborted(transformStream.getStreamSnapshot?.({ includeBufferedUsage: true }) || null, reason || "client_closed"));
    return acceptance;
  };
  return { ...streamController, settleAbort,
    handleComplete() { recorded = true; streamController.handleComplete(); },
    handleDisconnect(reason) { streamController.handleDisconnect(reason); },
    handleError(error) { streamController.handleError(error); },
  };
}

// Content types an upstream may legitimately stream, beyond SSE and JSON, keyed by the format the
// provider declares. Ollama-format providers dial the native /api/chat (see
// providers/registry/ollama-local.js) which answers application/x-ndjson on success, and
// translator/response/ollama-to-openai.js exists to convert exactly that stream, so the
// error-page guard below must not treat it as a non-SSE body (issue #3985).
const UPSTREAM_STREAM_CONTENT_TYPES = {
  [FORMATS.OLLAMA]: ["application/x-ndjson"],
};

function isStreamableUpstreamContentType(contentType, targetFormat) {
  if (contentType === "text/event-stream" || contentType === "application/json" || contentType === "application/problem+json") return true;
  return (UPSTREAM_STREAM_CONTENT_TYPES[targetFormat] || []).some(type => contentType.includes(type));
}

// The detail repository stores only whether each request body was present.
// Tier accounting needs one field, not a long-lived reference to either body.
function streamRequestDetail(body, providerRequest) {
  return {
    request: { service_tier: body?.service_tier },
    providerRequest: providerRequest ? { redacted: true } : null,
  };
}

/**
 * Handle streaming response — pipe provider SSE through transform stream to client.
 */
export async function handleStreamingResponse({ providerResponse, provider, model, sourceFormat, targetFormat, body, translatedBody, finalBody, requestStartTime, connectionId, apiKey, clientRawRequest, reqLogger, toolNameMap, customToolNames, streamController, onStreamComplete, onStreamAborted, streamDetailId, pxpipe, log }) {
  const signal = streamController?.signal;
  if (signal?.aborted) {
    void providerResponse.body?.cancel(signal.reason).catch(() => {});
    return createErrorResult(499, "Client closed request");
  }
  if (!providerResponse.body) {
    streamController?.handleError?.(new Error("Missing upstream stream"));
    return createErrorResult(502, "Missing upstream stream", null, { code: "empty_stream", noReplay: true });
  }
  const upstreamContentType = (providerResponse.headers.get("content-type") || "").split(";", 1)[0].trim().toLowerCase();
  const ndjson = isCodeBuddyNDJSON(provider, targetFormat, upstreamContentType);
  if (upstreamContentType && !ndjson && !isStreamableUpstreamContentType(upstreamContentType, targetFormat)) {
    void providerResponse.body?.cancel().catch(() => {});
    const status = providerResponse.status >= 400 ? providerResponse.status : 502;
    streamController?.handleError?.(new Error("Upstream returned a non-streaming response"));
    return createErrorResult(status, "Upstream returned an unsupported streaming content type", null, { noReplay: true });
  }
  const jsonWire = upstreamContentType === "application/json" || upstreamContentType === "application/problem+json";
  const preflight = STREAM_PREFLIGHT_MS && upstreamContentType === "text/event-stream" &&
    (targetFormat === FORMATS.OPENAI || isGoogleFormat(targetFormat));
  if (!ndjson && (jsonWire || preflight)) {
    let inspection;
    try {
      inspection = jsonWire ? await inspectJsonStream(providerResponse, signal, provider, targetFormat)
        : await inspectStreamStart(providerResponse, targetFormat, provider, signal, STREAM_PREFLIGHT_MS);
    }
    catch {
      if (signal?.aborted) return createErrorResult(499, "Client closed request");
      streamController?.handleError?.(new Error("Invalid upstream streaming response"));
      return createErrorResult(502, "Invalid upstream streaming response", null, { noReplay: true });
    }
    const measured = inspection?.measured || extractUsageFromResponse(inspection?.payload) || inspection?.failure?.usage;
    if (signal?.aborted || inspection?.aborted) {
      void inspection?.body?.cancel(signal?.reason).catch(() => {});
      if (measured) {
        try { await onStreamAborted?.({ usage: measured, actualServiceTier: inspection.tier }, "client_closed"); }
        catch (error) {
          if (error?.code === "usage_acceptance_failed") return createErrorResult(503, error.message, null, { code: error.code });
          throw error;
        }
      }
      return createErrorResult(499, "Client closed request");
    }
    if (inspection?.failure) {
      const { failure } = inspection;
      const { message } = sanitizeClientError(failure.error, { status: failure.status, providerIds: [provider] });
      try {
        await onStreamComplete?.(null, measured, Date.now(), {
          failed: true, preStream: true, status: failure.status, error: message, errorCode: failure.error.code,
          ...(inspection.tier && { actualServiceTier: inspection.tier }),
        });
      } catch (error) {
        streamController?.handleError?.(error);
        if (error?.code === "usage_acceptance_failed") return createErrorResult(503, error.message, null, { code: error.code });
        throw error;
      }
      streamController?.handleError?.(new Error(message));
      if (failure.claudeAccessFailure) return createClaudeAccessError(failure.claudeAccessFailure);
      const noReplay = hasIncurredUsage(measured) || retryVetoed(providerResponse) ||
        hasExplicitVeto(inspection.payload) || hasResponseWork(inspection.payload);
      const result = createErrorResult(failure.status, message, failure.resetsAtMs,
        noReplay ? { ...failure.error, noReplay: true } : failure.error);
      if (preflight) result.skipAccountRetry = true;
      return result;
    }
    if (!inspection?.body) {
      streamController?.handleError?.(new Error("Upstream returned JSON for a streaming request"));
      return createErrorResult(502, "Invalid or incomplete upstream streaming response", null, { noReplay: true });
    }
    providerResponse = new Response(inspection.body, { status: providerResponse.status, headers: providerResponse.headers });
  }
  const wireBody = finalBody || translatedBody || body;
  const wireToolNames = toolNameMap?.size > 0
    ? new Set((wireBody?.tools || []).flatMap(tool => tool.functionDeclarations?.map(fn => fn.name) || [tool.function?.name || tool.name]).filter(Boolean))
    : null;
  const transformStream = buildTransformStream({ provider, sourceFormat, targetFormat, ndjson, reqLogger, toolNameMap, wireToolNames, customToolNames, model, connectionId, body, wireBody, onStreamComplete, apiKey, responseModel: clientRawRequest?.body?.model });

  if (STREAM_DIAGNOSTICS && log?.info) {
    transformStream.diagnostics = createStreamDiagnostics(log, targetFormat, providerResponse.status, requestStartTime,
      ndjson || targetFormat === FORMATS.OLLAMA);
  }
  const onAbortTerminal = transformStream.abortTerminalBytes;
  const stallTimeoutMs = PROVIDERS[provider]?.stallTimeoutMs || STREAM_STALL_TIMEOUT_MS;
  const recordingController = onStreamAborted
    ? withAbortRecording(streamController, transformStream, onStreamAborted)
    : streamController;

  saveRequestDetail(buildRequestDetail({
    provider, model, connectionId,
    latency: { ttft: 0, total: Date.now() - requestStartTime },

    ...streamRequestDetail(body, finalBody || translatedBody),
    providerResponse: "[Streaming - raw response not captured]",
    response: { content: "[Streaming in progress...]", thinking: null, type: "streaming" },
    pxpipe,
    status: "streaming"
  }, { id: streamDetailId })).catch(err => {
    console.error("[RequestDetail] Failed to save streaming request:", err.message);
  });

  const transformedBody = pipeWithDisconnect(
    providerResponse,
    transformStream,
    recordingController,
    onAbortTerminal,
    stallTimeoutMs,
    undefined,
    undefined,
    sourceFormat
  );

  return {
    success: true,
    response: new Response(transformedBody, { headers: SSE_HEADERS })
  };
}

/**
 * Build onStreamComplete callback for streaming usage tracking.
 */
export function buildOnStreamComplete({ provider, model, connectionId, apiKey, requestStartTime, body, finalBody, translatedBody, clientRawRequest, pxpipe, reqTag, log, onStreamFailed, onRequestSuccess, serviceTier, usageEventId = crypto.randomUUID(), usageTimestamp = new Date().toISOString() }) {
  const streamDetailId = `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
  const endpoint = clientRawRequest?.endpoint;
  const detail = streamRequestDetail(body, finalBody || translatedBody);
  const selection = serviceTier || { requestedServiceTier: detail.request.service_tier };
  let persistenceClaimed = false;
  let persistencePromise;
  const claim = record => {
    if (persistenceClaimed) return persistencePromise;
    persistenceClaimed = true;
    let resolve;
    let reject;
    persistencePromise = new Promise((accepted, failed) => { resolve = accepted; reject = failed; });
    try { Promise.resolve(record()).then(resolve, reject); } catch (error) { reject(error); }
    return persistencePromise;
  };

  const onStreamComplete = (contentObj, measured, ttftAt, streamMeta, firstTokenAt) => claim(async () => {
    // Messages reports uncached input. Final details, totals and the durable
    // receipt must all describe the same cache-inclusive prompt.
    const usage = canonicalizeUsage(measured);
    const latency = {
      ttft: ttftAt ? ttftAt - requestStartTime : Date.now() - requestStartTime,
      total: Date.now() - requestStartTime
    };
    const safeContent = contentObj?.content || "[Empty streaming response]";
    const safeThinking = contentObj?.thinking || null;
    const tierAccounting = getServiceTierAccounting(provider, selection, { service_tier: streamMeta?.actualServiceTier });
    // In-stream upstream failure (e.g. Responses response.failed on an
    // HTTP-200 stream) must not be logged as success (#4104).
    const failed = streamMeta?.failed === true;
    const streamError = failed
      ? (typeof streamMeta?.error === "string" && streamMeta.error.trim() ? streamMeta.error.trim() : "upstream stream failed")
      : null;

    // Mark the account unhealthy for a mid-stream failure.
    //
    // markAccountUnavailable() was only ever called on the pre-stream error
    // path, so an account that consistently failed AFTER the 200 header (Codex
    // response.failed, quota exhausted mid-generation) kept being selected:
    // every request returned 200 with truncated content and no failover ever
    // happened. Operators could not see it either, because every monitor
    // observed 200.
    //
    // A client disconnect cannot reach this branch: onStreamAborted() claims
    // persistenceClaimed first and this callback returns early, so an abort is
    // never recorded as an account fault.
    // Request-scoped failures are recorded without altering account health.
    let restrictionWrite;
    if (failed && !streamMeta.preStream && streamMeta.status !== 400
        && (streamMeta.providerAccessFailure || !streamMeta.requestScoped) && typeof onStreamFailed === "function") {
      const logFailure = err => console.error("[ChatCore] onStreamFailed failed:", err?.message || err);
      try {
        const recorded = Promise.resolve(onStreamFailed({ error: streamError, status: streamMeta?.status || 502,
          ...(streamMeta.errorCode ? { errorCode: streamMeta.errorCode } : {}),
          ...(streamMeta.resetsAtMs ? { resetsAtMs: streamMeta.resetsAtMs } : {}),
          ...(streamMeta.claudeAccessFailure ? { claudeAccessFailure: streamMeta.claudeAccessFailure } : {}),
          ...(streamMeta.providerAccessFailure ? { providerAccessFailure: streamMeta.providerAccessFailure } : {}),
        })).catch(logFailure);
        if (streamMeta.providerAccessFailure || streamMeta.claudeAccessFailure ||
            (streamMeta.status === 429 && OPENCODE_QUOTA_PROVIDERS.has(provider))) restrictionWrite = recorded;
      } catch (err) {
        logFailure(err);
      }
    }

    // Keep first-byte detail/log timings separate from measured semantic TTFT.
    const usageLatency = {
      ...latency,
      ttft: Number.isFinite(firstTokenAt) ? firstTokenAt - requestStartTime : null,
    };
    let accountingError;
    try {
      await acceptUsageRecord({ provider, model, tokens: usage, connectionId, apiKey, eventId: usageEventId, timestamp: usageTimestamp, endpoint, status: failed ? "error" : "ok", latency: usageLatency, label: "STREAM USAGE", silent: true, serviceTier: tierAccounting });
    } catch (error) {
      accountingError = error;
    }
    // Settle a verified access stop alongside usage, before the terminal
    // event makes a new caller request possible. Ordinary health is async.
    if (restrictionWrite) await restrictionWrite;
    const detailError = streamError || accountingError?.message;
    saveRequestDetail(buildRequestDetail({
      provider, model, connectionId, serviceTier: tierAccounting,
      latency,
      tokens: usage,
      ...detail,
      providerResponse: safeContent,
      response: {
        content: safeContent,
        thinking: safeThinking,
        type: "streaming",
        ...(detailError ? { error: detailError } : {}),
      },
      pxpipe,
      status: detailError ? "failed" : "success"
    }, { id: streamDetailId, ...(streamMeta?.status && { httpStatus: streamMeta.status }) })).catch(err => {
      console.error("[RequestDetail] Failed to update streaming content:", err.message);
    });

    if (accountingError) throw accountingError;
    if (!failed && onRequestSuccess) {
      Promise.resolve().then(() => onRequestSuccess({ completedStream: true })).catch(() => console.error("[ChatCore] onRequestSuccess failed"));
    }
    if (log?.line) {
      const summary = formatDoneLine({ usage, latency });
      log.line(reqTag, failed ? "!" : "📊", failed ? summary.replace(/^DONE/, `FAILED ${streamMeta?.status || 502}`) : summary);
    }
  });

  const onStreamAborted = (snapshot, reason) => claim(async () => {
    const latency = {
      ttft: snapshot?.ttftAt ? snapshot.ttftAt - requestStartTime : Date.now() - requestStartTime,
      total: Date.now() - requestStartTime
    };
    const usage = canonicalizeUsage(snapshot?.usage);
    const safeContent = snapshot?.content || "[No content before disconnect]";
    const tierAccounting = getServiceTierAccounting(provider, selection, { service_tier: snapshot?.actualServiceTier });

    saveRequestDetail(buildRequestDetail({
      provider, model, connectionId, serviceTier: tierAccounting,
      latency,
      tokens: usage,
      ...detail,
      providerResponse: safeContent,
      response: {
        content: safeContent,
        thinking: snapshot?.thinking || null,
        type: "streaming",
        finish_reason: `aborted: ${reason}`
      },
      pxpipe,
      status: "aborted"
    }, { id: streamDetailId })).catch(err => {
      console.error("[RequestDetail] Failed to update aborted stream:", err.message);
    });

    await acceptUsageRecord({ provider, model, tokens: usage, connectionId, apiKey, eventId: usageEventId, timestamp: usageTimestamp, endpoint, status: "aborted", label: "STREAM USAGE (aborted)", silent: true, serviceTier: tierAccounting });
    if (log?.line) log.line(reqTag, "📊", formatDoneLine({ usage, latency }));
  });

  return { onStreamComplete, onStreamAborted, streamDetailId };
}
