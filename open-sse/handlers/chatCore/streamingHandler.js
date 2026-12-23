import { FORMATS } from "../../translator/formats.js";
import { needsTranslation } from "../../translator/index.js";
import { createSSETransformStreamWithLogger, createPassthroughStreamWithLogger } from "../../utils/stream.js";
import { pipeWithDisconnect } from "../../utils/streamHandler.js";
import { PROVIDERS } from "../../config/providers.js";
import { STREAM_STALL_TIMEOUT_MS, STREAM_FIRST_CHUNK_TIMEOUT_MS } from "../../config/runtimeConfig.js";
import { buildRequestDetail, extractRequestConfig, extractUsageFromResponse, saveUsageRecord, formatDoneLine } from "./requestDetail.js";
import { saveRequestDetail } from "@/lib/usageDb.js";
import { SSE_HEADERS_CORS as SSE_HEADERS } from "../../utils/sseConstants.js";
import { getServiceTierAccounting } from "../../providers/serviceTiers.js";
import { createClaudeAccessError, createErrorResult } from "../../utils/error.js";
import { UPSTREAM_ACCOUNT_POLICY_DENIED } from "../../config/errorConfig.js";
import { extractResponseError } from "../../translator/concerns/responseError.js";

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
function buildTransformStream({ provider, sourceFormat, targetFormat, reqLogger, toolNameMap, wireToolNames, customToolNames, model, connectionId, body, wireBody, onStreamComplete, apiKey, responseModel }) {
  // The requested endpoint, not the caller's user-agent, owns response framing.
  const isResponsesProvider = PROVIDERS[provider]?.format === FORMATS.OPENAI_RESPONSES;
  const needsCodexTranslation = isResponsesProvider && targetFormat === FORMATS.OPENAI_RESPONSES;

  if (needsCodexTranslation) {
    const codexTarget = CODEX_SOURCE_TO_TARGET[sourceFormat] || FORMATS.OPENAI;
    return createSSETransformStreamWithLogger(FORMATS.OPENAI_RESPONSES, codexTarget, provider, reqLogger, toolNameMap, model, connectionId, body, onStreamComplete, apiKey, customToolNames, responseModel, wireToolNames);
  }

  if (needsTranslation(targetFormat, sourceFormat)) {
    return createSSETransformStreamWithLogger(targetFormat, sourceFormat, provider, reqLogger, toolNameMap, model, connectionId, body, onStreamComplete, apiKey, customToolNames, responseModel, wireToolNames);
  }

  // An accounting-only request for OpenAI's usage trailer must not add an
  // empty choices array to a client's stream unless the client asked for it.
  const privateUsageTrailer = provider === "openai" && targetFormat === FORMATS.OPENAI
    && wireBody?.stream_options?.include_usage === true && body?.stream_options?.include_usage !== true;
  return createPassthroughStreamWithLogger(provider, reqLogger, model, connectionId, body, onStreamComplete, apiKey, toolNameMap, targetFormat, wireToolNames, responseModel, privateUsageTrailer);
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

function withAbortRecording(streamController, record) {
  let recorded = false;
  let acceptance;
  const settleAbort = reason => {
    if (recorded) return acceptance;
    recorded = true;
    acceptance = Promise.resolve().then(() => record(reason || "client_closed"));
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
  if (contentType.includes("text/event-stream") || contentType.includes("application/json")) return true;
  return (UPSTREAM_STREAM_CONTENT_TYPES[targetFormat] || []).some(type => contentType.includes(type));
}

async function inspectJsonStream(response, signal, provider) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks = [];
  let prefix = "";
  let prefixBytes = 0;
  let complete = false;
  let policyJson = false;
  let deadlineError;
  let cancelled = false;
  const policyParts = provider === "antigravity" || provider === "claude" ? [] : null;
  const cancelReader = reason => {
    if (cancelled) return;
    cancelled = true;
    // A cancelled read settles independently of the upstream's asynchronous
    // cleanup acknowledgment. Neither the deadline nor client abort awaits it.
    void reader.cancel(reason).catch(() => {});
    reader.releaseLock();
  };
  const onAbort = () => cancelReader(signal.reason);
  signal?.addEventListener("abort", onAbort, { once: true });
  // Cancel the pending read directly. Racing each tiny fragment against one
  // unresolved promise would retain a reaction per read until the deadline.
  const timer = setTimeout(() => {
    deadlineError = new Error("Upstream stream prefix timeout");
    cancelReader(deadlineError);
  }, STREAM_FIRST_CHUNK_TIMEOUT_MS);
  try {
    const maxPrefixBytes = 65536;
    while (prefixBytes < maxPrefixBytes && !cancelled) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (cancelled) break;
      if (done) { complete = true; break; }
      if (value.byteLength === 0) {
        await new Promise(resolve => setImmediate(resolve));
        continue;
      }
      const part = value.subarray(0, maxPrefixBytes - prefixBytes);
      prefixBytes += part.byteLength;
      const text = decoder.decode(part, { stream: true });
      policyParts?.push(text);
      if (policyJson) continue;
      chunks.push(value);
      prefix = (prefix + text).trimStart();
      if (/^(?:data:|event:|:)/.test(prefix)) {
        let index = 0;
        return { body: new ReadableStream({
          async pull(controller) {
            try {
              if (index < chunks.length) { const chunk = chunks[index]; chunks[index++] = null; controller.enqueue(chunk); return; }
              const result = await reader.read();
              if (result.done) { reader.releaseLock(); controller.close(); }
              else controller.enqueue(result.value);
            } catch (error) { try { reader.releaseLock(); } catch {} controller.error(error); }
          },
          cancel: cancelReader,
        }) };
      }
      if (policyParts && prefix.startsWith("{")) {
        policyJson = true;
        chunks.length = 0;
      } else if (prefix && !"data:".startsWith(prefix) && !"event:".startsWith(prefix)) break;
    }
    signal?.throwIfAborted();
    if (deadlineError) throw deadlineError;
    if (complete && policyJson) {
      policyParts.push(decoder.decode());
      let payload;
      try { payload = JSON.parse(policyParts.join("")); } catch { /* Invalid JSON is not policy evidence. */ }
      const failure = extractResponseError(payload, provider);
      if (failure?.claudeAccessFailure || failure?.error.code === UPSTREAM_ACCOUNT_POLICY_DENIED) {
        reader.releaseLock();
        return { failure, payload };
      }
    }
    cancelReader();
    return null;
  } catch (error) {
    cancelReader(error);
    throw error;
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); }
}

/**
 * Handle streaming response — pipe provider SSE through transform stream to client.
 */
export async function handleStreamingResponse({ providerResponse, provider, model, sourceFormat, targetFormat, userAgent, body, stream, translatedBody, finalBody, requestStartTime, connectionId, apiKey, clientRawRequest, reqLogger, toolNameMap, customToolNames, streamController, onStreamComplete, onStreamAborted, streamDetailId, pxpipe, reqTag, log }) {
  const signal = streamController?.signal;
  if (signal?.aborted) {
    void providerResponse.body?.cancel(signal.reason).catch(() => {});
    return createErrorResult(499, "Client closed request");
  }
  const upstreamContentType = (providerResponse.headers.get("content-type") || "").toLowerCase();
  if (upstreamContentType && !isStreamableUpstreamContentType(upstreamContentType, targetFormat)) {
    void providerResponse.body?.cancel().catch(() => {});
    const status = providerResponse.status >= 400 ? providerResponse.status : 502;
    streamController?.handleError?.(new Error("Upstream returned a non-streaming response"));
    return createErrorResult(status, "Upstream returned an unsupported streaming content type");
  }
  if (upstreamContentType.includes("application/json")) {
    let inspection;
    try { inspection = await inspectJsonStream(providerResponse, signal, provider); }
    catch {
      if (signal?.aborted) return createErrorResult(499, "Client closed request");
      streamController?.handleError?.(new Error("Invalid upstream streaming response"));
      return createErrorResult(502, "Invalid upstream streaming response");
    }
    if (signal?.aborted) {
      void inspection?.body?.cancel(signal.reason).catch(() => {});
      return createErrorResult(499, "Client closed request");
    }
    if (inspection?.failure) {
      const { failure, payload } = inspection;
      try {
        await onStreamComplete?.(null, extractUsageFromResponse(payload), Date.now(), {
          failed: true, preStream: true, status: failure.status, error: failure.error.message, errorCode: failure.error.code,
        });
      } catch (error) {
        streamController?.handleError?.(error);
        if (error?.code === "usage_acceptance_failed") return createErrorResult(503, error.message, null, { code: error.code });
        throw error;
      }
      streamController?.handleError?.(new Error(failure.error.message));
      if (failure.claudeAccessFailure) return createClaudeAccessError(failure.claudeAccessFailure);
      return createErrorResult(failure.status, failure.error.message, null, failure.error);
    }
    if (!inspection?.body) {
      streamController?.handleError?.(new Error("Upstream returned JSON for a streaming request"));
      return createErrorResult(502, "Upstream returned JSON instead of a streaming response");
    }
    providerResponse = new Response(inspection.body, { status: providerResponse.status, headers: providerResponse.headers });
  }
  const wireBody = finalBody || translatedBody || body;
  const wireToolNames = toolNameMap?.size > 0
    ? new Set((wireBody?.tools || []).flatMap(tool => tool.functionDeclarations?.map(fn => fn.name) || [tool.function?.name || tool.name]).filter(Boolean))
    : null;
  const transformStream = buildTransformStream({ provider, sourceFormat, targetFormat, reqLogger, toolNameMap, wireToolNames, customToolNames, model, connectionId, body, wireBody, onStreamComplete, apiKey, responseModel: clientRawRequest?.body?.model });

  const onAbortTerminal = transformStream.abortTerminalBytes;
  const stallTimeoutMs = PROVIDERS[provider]?.stallTimeoutMs || STREAM_STALL_TIMEOUT_MS;
  const recordingController = onStreamAborted
    ? withAbortRecording(streamController, (reason) => onStreamAborted(transformStream.getStreamSnapshot?.({ includeBufferedUsage: true }) || null, reason))
    : streamController;

  saveRequestDetail(buildRequestDetail({
    provider, model, connectionId,
    latency: { ttft: 0, total: Date.now() - requestStartTime },
    tokens: { prompt_tokens: 0, completion_tokens: 0 },
    request: extractRequestConfig(body, stream),
    providerRequest: finalBody || translatedBody || null,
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
export function buildOnStreamComplete({ provider, model, connectionId, apiKey, requestStartTime, body, stream, finalBody, translatedBody, clientRawRequest, pxpipe, reqTag, log, onStreamFailed, onRequestSuccess, serviceTier, usageEventId = crypto.randomUUID(), usageTimestamp = new Date().toISOString() }) {
  const streamDetailId = `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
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

  const onStreamComplete = (contentObj, usage, ttftAt, streamMeta, firstTokenAt) => claim(async () => {
    const latency = {
      ttft: ttftAt ? ttftAt - requestStartTime : Date.now() - requestStartTime,
      total: Date.now() - requestStartTime
    };
    const safeContent = contentObj?.content || "[Empty streaming response]";
    const safeThinking = contentObj?.thinking || null;
    const tierAccounting = getServiceTierAccounting(provider, serviceTier || { requestedServiceTier: body?.service_tier }, { service_tier: streamMeta?.actualServiceTier });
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
    if (failed && !streamMeta.preStream && streamMeta?.status !== 400 && streamMeta?.errorCode !== UPSTREAM_ACCOUNT_POLICY_DENIED && typeof onStreamFailed === "function") {
      const logFailure = err => console.error("[ChatCore] onStreamFailed failed:", err?.message || err);
      try {
        Promise.resolve(onStreamFailed({ error: streamError, status: streamMeta?.status || 502,
          ...(streamMeta.errorCode ? { errorCode: streamMeta.errorCode } : {}),
          ...(streamMeta.resetsAtMs ? { resetsAtMs: streamMeta.resetsAtMs } : {}),
          ...(streamMeta.claudeAccessFailure ? { claudeAccessFailure: streamMeta.claudeAccessFailure } : {}),
        })).catch(logFailure);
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
      await acceptUsageRecord({ provider, model, tokens: usage, connectionId, apiKey, eventId: usageEventId, timestamp: usageTimestamp, endpoint: clientRawRequest?.endpoint, status: failed ? "error" : "ok", latency: usageLatency, label: "STREAM USAGE", silent: true, serviceTier: tierAccounting });
    } catch (error) {
      accountingError = error;
    }
    const detailError = streamError || accountingError?.message;
    saveRequestDetail(buildRequestDetail({
      provider, model, connectionId, serviceTier: tierAccounting,
      latency,
      tokens: usage || { prompt_tokens: 0, completion_tokens: 0 },
      request: extractRequestConfig(body, stream),
      providerRequest: finalBody || translatedBody || null,
      providerResponse: safeContent,
      response: {
        content: safeContent,
        thinking: safeThinking,
        type: "streaming",
        ...(detailError ? { error: detailError } : {}),
      },
      pxpipe,
      status: detailError ? "failed" : "success"
    }, { id: streamDetailId })).catch(err => {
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
    const usage = snapshot?.usage || null;
    const safeContent = snapshot?.content || "[No content before disconnect]";
    const tierAccounting = getServiceTierAccounting(provider, serviceTier || { requestedServiceTier: body?.service_tier }, { service_tier: snapshot?.actualServiceTier });

    saveRequestDetail(buildRequestDetail({
      provider, model, connectionId, serviceTier: tierAccounting,
      latency,
      tokens: usage || { prompt_tokens: 0, completion_tokens: 0 },
      request: extractRequestConfig(body, stream),
      providerRequest: finalBody || translatedBody || null,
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

    await acceptUsageRecord({ provider, model, tokens: usage, connectionId, apiKey, eventId: usageEventId, timestamp: usageTimestamp, endpoint: clientRawRequest?.endpoint, status: "aborted", label: "STREAM USAGE (aborted)", silent: true, serviceTier: tierAccounting });
    if (log?.line) log.line(reqTag, "📊", formatDoneLine({ usage, latency }));
  });

  return { onStreamComplete, onStreamAborted, streamDetailId };
}
