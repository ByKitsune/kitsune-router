import { translateResponse, initState } from "../translator/index.js";
import { toResponsesUsage } from "../translator/concerns/responsesUsage.js";
import { FORMATS, isGoogleFormat } from "../translator/formats.js";
import { appendRequestLog } from "@/lib/usageDb.js";
import { mergeUsageSnapshot, hasValidUsage, estimateInputTokens, estimateOutputTokens, formatUsage, logUsage, COLORS } from "./usageTracking.js";
import { codexQuotaCode, codexQuotaResetAtMs } from "./codexQuota.js";
import { ACCESS_DECISION } from "../services/providerAccess.js";
import { compactionFailure, hasCompactionTrigger } from "../services/compact.js";
import { OPENCODE_QUOTA } from "./opencodeQuota.js";
import { PROVIDERS } from "../config/providers.js";
import { hasValuableContent, hasSemanticContent, hasChatDeltaText, normalizeResponseIdentity, formatSSE } from "./streamHelpers.js";
import { createResponsesStreamState, isOpenAIResponsesTerminalEvent } from "./responsesStreamHelpers.js";
import { grokCliCompletionFailure, grokCliContext, observeGrokCliOutput } from "../translator/response/grok-cli.js";
import { createSSEParser, parseSSEEvent, streamEventPayload, createEventTransform, SSE_COMPLETION_GRACE_MS, SSE_LIMITS } from "./sse.js";
import { isCodeBuddy } from "../config/codebuddy.js";
import { normalizeCodeBuddyFrame } from "./codebuddyStream.js";
import { acceptsChatEnvelope, unwrapChatEnvelope } from "./compatibleChat.js";
import { extractReasoningText, captureResponsesReasoning } from "../translator/concerns/reasoning.js";
import { captureResponsesText } from "../translator/concerns/responsesText.js";
import { normalizeTypedContent } from "../translator/concerns/typedContent.js";
import { openAIContentToGeminiParts } from "../translator/concerns/googleResponseParts.js";
import { normalizeGeminiFrame, observeGeminiFinish } from "../translator/concerns/googleResponse.js";
import { CLAUDE_BLOCK, OPENAI_FINISH } from "../translator/schema/index.js";
import { decloakStreamChunk } from "./claudeCloaking.js";
import { decloakOpenAIChunk, restoreOpenAIToolNameDeltas } from "./toolCompressor.js";
import { sanitizeClientError } from "./clientErrors.js";
import { googleErrorAccounting } from "./error.js";
import { chatChoiceFailure, extractResponseError, geminiResponseError, responseErrorToClient } from "../translator/concerns/responseError.js";
import { geminiFinishReason, geminiGenerationFailure, malformedFunctionCallFailure, responsesSchemaError } from "../translator/concerns/finishReason.js";
import { unsupportedResponseMedia } from "../translator/concerns/responseMedia.js";
import { getResponseServiceTier } from "../providers/serviceTiers.js";
import { normalizeChatDeltaFields, discardEmptyChatToolDeltas, createChatToolIdentityBuffer } from "./chatDelta.js";
import { blocksChatToolFinish, chatToolSnapshot, createChatToolCollector, isCompleteChatTool } from "./chatToolCalls.js";
import { geminiUsageMetadata, hasCompleteGeminiUsage, mergeGeminiUsageMetadata, reportedUsageCost, toClaudeUsage } from "../translator/concerns/usage.js";

import { SSE_DONE, SSE_HEADERS, SSE_HEADERS_NO_BUFFER } from "./sseConstants.js";

export { COLORS, formatSSE };
export { SSE_DONE, SSE_HEADERS, SSE_HEADERS_NO_BUFFER };

// sharedEncoder is stateless — safe to share across streams
const sharedEncoder = new TextEncoder();

const responsesFormat = format => format === FORMATS.OPENAI_RESPONSES || format === FORMATS.CODEX;

const googleUsageOf = chunk => geminiUsageMetadata(chunk.response) || geminiUsageMetadata(chunk);

function withGoogleUsage(chunk, usageMetadata) {
  if (!usageMetadata || googleUsageOf(chunk) === usageMetadata) return chunk;
  if (!chunk.response) return { ...chunk, usageMetadata };
  return { ...chunk, response: { ...chunk.response, usageMetadata } };
}

function isTerminalPayload(chunk, format, event = null) {
  if (format === FORMATS.OPENAI) return chunk?.choices?.some(choice => Boolean(choice?.finish_reason));
  if (responsesFormat(format)) return isOpenAIResponsesTerminalEvent(event, chunk);
  if (format === FORMATS.CLAUDE) return (chunk?.type || event) === "message_stop";
  if (isGoogleFormat(format)) return (chunk?.candidates || chunk?.response?.candidates)?.some(geminiFinishReason);
  return format === FORMATS.OLLAMA && chunk?.done === true;
}

// Terminal chunk for a stream whose upstream ended without one (#4079, #4080).
// "network_error" maps to a deliberate client-side error instead of presenting a truncated reply.
function buildAbortedOpenAITerminal(model) {
  return {
    id: `chatcmpl-${Date.now()}`,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    ...(model ? { model } : {}),
    choices: [{ index: 0, delta: {}, finish_reason: "network_error" }]
  };
}

export function buildAbortedOpenAITerminalBytes(model) {
  return sharedEncoder.encode(`data: ${JSON.stringify(buildAbortedOpenAITerminal(model))}\n\n${SSE_DONE}`);
}


function hasCompleteChatTools(evidence) {
  if (!evidence?.tools?.size || evidence.blocked) return false;
  if (evidence.complete !== undefined) return evidence.complete;
  for (const tool of evidence.tools.values()) {
    const call = chatToolSnapshot(tool);
    if (tool.invalid || !isCompleteChatTool(call)) {
      evidence.complete = false;
      return false;
    }
  }
  evidence.complete = true;
  return true;
}

function accumulateToolCalls(store, parsed) {
  if (Array.isArray(parsed?.choices)) {
    for (const choice of parsed.choices) for (const call of choice.delta?.tool_calls || []) {
      const key = `chat:${choice.index ?? 0}:${call.index ?? 0}`;
      const entry = store.get(key) || { id: null, names: [], arguments: [] };
      if (call.id) entry.id = call.id;
      if (call.function?.name) entry.names.push(call.function.name);
      if (call.function?.arguments) entry.arguments.push(call.function.arguments);
      store.set(key, entry);
    }
    return;
  }
  const key = `native:${parsed?.index ?? 0}`;
  const block = parsed?.content_block;
  if (block?.type === CLAUDE_BLOCK.TOOL_USE) {
    const entry = store.get(key) || { id: null, names: [], arguments: [] };
    entry.id = block.id || entry.id;
    if (block.name) entry.names.push(block.name);
    store.set(key, entry);
  } else if (typeof parsed?.delta?.partial_json === "string") {
    const entry = store.get(key) || { id: null, names: [], arguments: [] };
    entry.arguments.push(parsed.delta.partial_json);
    store.set(key, entry);
  }
}

/**
 * Stream modes
 */
const STREAM_MODE = {
  TRANSLATE: "translate",    // Full translation between formats
  PASSTHROUGH: "passthrough" // No translation, normalize output, extract usage
};

/**
 * Create unified SSE transform stream
 * @param {object} options
 * @param {string} options.mode - Stream mode: translate, passthrough
 * @param {string} options.targetFormat - Provider format (for translate mode)
 * @param {string} options.sourceFormat - Client format (for translate mode)
 * @param {string} options.provider - Provider name
 * @param {object} options.reqLogger - Request logger instance
 * @param {string} options.model - Model name
 * @param {string} options.connectionId - Connection ID for usage tracking
 * @param {object} options.body - Request body (for input token estimation)
 * @param {function} options.onStreamComplete - Callback when stream completes (content, usage)
 * @param {string} options.apiKey - API key for usage tracking
 */
export function createSSEStream(options = {}) {
  const {
    mode = STREAM_MODE.TRANSLATE,
    sourceFormat = FORMATS.OPENAI,
    targetFormat = sourceFormat,
    provider = null,
    reqLogger = null,
    toolNameMap = null,
    wireToolNames = null,
    customToolNames = null,
    model = null,
    connectionId = null,
    body = null,
    onStreamComplete = null,
    apiKey = null,
    privateUsageTrailer = false,
    responseModel = null
  } = options;

  const passthrough = mode === STREAM_MODE.PASSTHROUGH || sourceFormat === targetFormat;
  const liftReasoningAliases = passthrough && sourceFormat === FORMATS.OPENAI && PROVIDERS[provider]?.quirks?.reasoningAliasFields;
  const state = mode === STREAM_MODE.TRANSLATE ? {
    ...initState(sourceFormat), provider, toolNameMap,
    customToolNames: new Set(Array.from(customToolNames || [], name => toolNameMap?.get(name) || name)),
    model, targetFormat, sourceFormat, responseModel,
  } : null;
  if (state) state.declaredToolNames = new Set((body?.tools || []).flatMap(tool => tool.functionDeclarations?.map(fn => fn.name) || [tool.function?.name || tool.name]).filter(Boolean));
  if (state && targetFormat === FORMATS.OPENAI && isGoogleFormat(sourceFormat)) state.deferGeminiTools = true;
  const grok = provider === "grok-cli" && responsesFormat(targetFormat) ? grokCliContext(body, toolNameMap, sourceFormat) : null;
  const responses = responsesFormat(targetFormat) ? createResponsesStreamState({
    collectOutput: passthrough, publicCodex: provider === "codex" && sourceFormat !== FORMATS.CODEX, grokCli: !!grok,
  }) : null;
  const requireCompaction = passthrough && !!responses && hasCompactionTrigger(body);
  const googleInput = isGoogleFormat(targetFormat);
  const openGoogleCandidates = googleInput ? new Set() : null;
  const parseOptions = googleInput ? { allowGoogleBatch: true } : undefined;
  const codeBuddy = targetFormat === FORMATS.OPENAI && isCodeBuddy(provider);
  const wrappedChat = acceptsChatEnvelope(provider, targetFormat);
  const parser = createSSEParser({ mode: targetFormat === FORMATS.OLLAMA || (codeBuddy && options.ndjson) ? "ndjson" : "sse",
    allowIndentedData: googleInput, responses: Boolean(responses) });
  // A caller can remain connected for minutes. Retain the fallback scalar,
  // not an entire history or its attachments. Real provider usage still wins.
  const inputEstimate = body && !requireCompaction ? estimateInputTokens(body) : 0;
  const responseIdentity = {};
  const toolNameDeltas = { names: new Map(), frames: [] };
  const chatToolIdentities = createChatToolIdentityBuffer({ messages: sourceFormat === FORMATS.CLAUDE });
  const declaredWireNames = toolNameMap?.size > 0 ? new Set([...toolNameMap.keys(), ...(wireToolNames || [])]) : null;
  const contentChunks = [];
  const thinkingChunks = [];
  const toolCallStore = new Map();
  const terminalListeners = new Set();
  let usage = null;
  let lastGeminiUsageMetadata = null;
  let actualServiceTier = null;
  let totalContentLength = 0;
  let ttftAt = null;
  let firstTokenAt = null;
  let lastChunkAt = null;
  let responsesReasoningState;
  let responsesTextState;
  let inputTerminalSeen = false;
  let chatInputSeen = false;
  let clientTerminalSeen = false;
  let streamDoneSent = false;
  let finalized = false;
  let disposed = false;
  let finished = false;
  let streamFailed = false;
  let streamErrorMessage = null;
  let streamErrorStatus = 502;
  let streamErrorCode = null;
  let streamErrorResetsAtMs = null;
  let requestScopedFailure = false;
  let claudeAccessFailure = null;
  let providerAccessFailure;
  let completionTimer = null;
  let completionDeadline = null;
  let processing = false;
  let atEOFTail = false;
  let deferredNative = null;
  const deferredClientTerminals = new Map();
  const deferredClientTrailers = [];
  let deferredTrailerChars = 0;
  let trailerHasInput = false;
  let trailerHasOutput = false;

  const finishedChoices = new Set();
  const upstreamFinishedChoices = new Set();
  const generatedChatChoices = new Map();
  const collectChatTool = targetFormat === FORMATS.OPENAI ? createChatToolCollector() : null;
  const chatToolDetails = targetFormat === FORMATS.OPENAI && (sourceFormat === FORMATS.OPENAI || sourceFormat === FORMATS.CLAUDE);
  const n = options.forwardedChoices ?? body?.n;
  const requestedChoices = Number.isSafeInteger(n) && n > 0 ? n : 1;
  let openChoices;
  const recordChatFinish = index => {
    openChoices?.delete(index);
    // A sparse extra choice must not stand in for a missing requested index.
    if (index < requestedChoices || (requestedChoices === 1 && sourceFormat !== FORMATS.CLAUDE)) upstreamFinishedChoices.add(index);
  };
  const allChatChoicesFinished = () => !openChoices?.size && upstreamFinishedChoices.size >= requestedChoices;
  const hasHeldFinish = () => deferredClientTerminals.size > 0 || chatToolIdentities.hasPending();

  const discardPendingTools = () => { toolNameDeltas.names.clear(); toolNameDeltas.frames = []; };
  const clearCompletionTimer = () => { clearTimeout(completionTimer); completionTimer = null; };
  const captureUsage = chunk => {
    const geminiMeta = googleInput && googleUsageOf(chunk);
    // Preserve cumulative native counters separately from canonical usage.
    // A bare terminal still needs the actual wire report, not an estimate.
    if (geminiMeta) lastGeminiUsageMetadata = mergeGeminiUsageMetadata(lastGeminiUsageMetadata, geminiMeta);
    actualServiceTier = getResponseServiceTier(chunk, undefined, provider) ?? actualServiceTier;
    const next = mergeUsageSnapshot(usage, chunk);
    if (!next || next === usage) return false;
    usage = next;
    return true;
  };
  const accumulateContent = (parsed, eventName) => {
    const append = (text, thinking = false) => {
      if (typeof text !== "string" || !text) return;
      totalContentLength += text.length;
      (thinking ? thinkingChunks : contentChunks).push(text);
    };
    for (const choice of parsed.choices || []) {
      if (isGoogleFormat(sourceFormat) && Array.isArray(choice.delta?.content)) continue;
      append(choice.delta?.content);
      append(extractReasoningText(choice.delta), true);
    }
    append(parsed.delta?.text);
    append(parsed.delta?.thinking, true);
    const block = parsed.content_block;
    if (block?.type === CLAUDE_BLOCK.THINKING) append(block.thinking, true);
    else if (block?.type === CLAUDE_BLOCK.TEXT) append(block.text);
    for (const part of (parsed.candidates || parsed.response?.candidates)?.[0]?.content?.parts || []) append(part.text, part.thought === true);
    append(parsed.message?.content);
    append(parsed.message?.thinking, true);
    const type = parsed.type || eventName;
    if (type?.startsWith("response.")) {
      append(captureResponsesReasoning({ event: type, data: parsed }, responsesReasoningState ??= {}), true);
      for (const part of captureResponsesText({ event: type, data: parsed }, responsesTextState ??= {})) append(part.text);
    }
  };
  const markFailed = (message, failure = null) => {
    if (streamFailed) return;
    streamFailed = true;
    streamErrorStatus = failure?.status ?? 502;
    const error = failure?.error;
    streamErrorMessage = sanitizeClientError({ message: message || "Upstream stream failed" }, { providerIds: [provider] }).message;
    const quota = provider === "codex" && streamErrorStatus === 429 ? codexQuotaCode(error) : null;
    providerAccessFailure = error?.[ACCESS_DECISION];
    streamErrorCode = quota || error?.[OPENCODE_QUOTA] || (providerAccessFailure ? error.code : null);
    // A missing terminal, invalid framing or a failed translation is an
    // attempt failure, not an upstream decision about the credential.
    requestScopedFailure = !failure || failure.requestScoped === true || failure.noReplay === true ||
      (grok && failure.error?.requestScoped === true) || (requireCompaction && !quota);
    const trace = sseStream.diagnostics;
    if (trace) {
      trace.failed = true;
      trace.failureStatus = streamErrorStatus;
      trace.cause ||= failure ? "provider_error" : "missing_terminal";
    }
    if (quota) streamErrorResetsAtMs = codexQuotaResetAtMs(error);
    if (googleInput || error?.[OPENCODE_QUOTA]) {
      if (Number.isFinite(failure?.resetsAtMs)) streamErrorResetsAtMs = failure.resetsAtMs;
    }
    claudeAccessFailure = failure?.claudeAccessFailure ?? null;
  };
  const publicChunk = (chunk, eventName = null) => {
    const data = chunk?.data && typeof chunk.data === "object" ? chunk.data : chunk;
    const failure = extractResponseError(streamEventPayload({ event: eventName }, data), provider);
    if (!failure) {
      if (data?.response?.error) data.response.error = sanitizeClientError(data.response.error, { providerIds: [provider] });
      return chunk;
    }
    // An upstream failure can echo instructions, input, headers and even
    // debug data inside usage. Only project the terminal's public fields.
    if (responses && responsesFormat(sourceFormat) && (data.type === "error" || data.type === "response.failed")) {
      const error = sanitizeClientError(failure.error, { providerIds: [provider], status: failure.status });
      const measured = data.response?.usage ?? failure.usage;
      const report = toResponsesUsage(measured, true);
      const cost = reportedUsageCost(measured);
      const receipt = report || (cost !== undefined ? {} : null);
      if (cost !== undefined) receipt.cost = cost;
      let payload;
      if (data.type === "error") {
        payload = failure.flat ? { ...error, type: "error" } : { type: "error", error };
        if (receipt) payload.usage = receipt;
      } else {
        const id = responses.responseId || data.response?.id;
        payload = { type: "response.failed", response: {
          ...(id && { id }), status: "failed", error, ...(receipt && { usage: receipt }),
          ...(responseModel && { model: responseModel }),
        } };
      }
      if (Number.isSafeInteger(data.sequence_number) && data.sequence_number >= 0) payload.sequence_number = data.sequence_number;
      return data === chunk ? payload : { event: data.type, data: payload };
    }
    if (failure.error?.[ACCESS_DECISION] || failure.error?.[OPENCODE_QUOTA] || failure.requestScoped || failure.claudeAccessFailure) {
      const item = responseErrorToClient(sourceFormat, failure, responses ?? state ?? {});
      if (item?.event && item.data) return data === chunk ? item.data : item;
      return data === chunk ? item : { ...chunk, data: item };
    }
    // Untyped 400 responses are request errors, not generic server faults.
    const options = { providerIds: [provider], ...(failure.status === 400 && { status: 400 }) };
    let safe;
    if (sourceFormat === FORMATS.GEMINI) {
      const { message } = sanitizeClientError(failure.error, { status: failure.status, providerIds: [provider] });
      safe = geminiResponseError(failure.error, failure.status, message);
    } else if (failure.flat) {
      safe = { ...sanitizeClientError(failure.error, options), type: "error",
        ...(Number.isSafeInteger(data.sequence_number) ? { sequence_number: data.sequence_number } : {}) };
    } else {
      safe = data.type === "error" ? { type: data.type,
        ...(Number.isSafeInteger(data.sequence_number) ? { sequence_number: data.sequence_number } : {}) } : { ...data };
      if (data.error) safe.error = sanitizeClientError(data.error, options);
      if (data.response?.error) safe.response = { ...data.response, error: sanitizeClientError(data.response.error, options) };
    }
    return data === chunk ? safe : { ...chunk, data: safe };
  };
  const formatClientSSE = (chunk, eventName = null) => {
    normalizeResponseIdentity(chunk, responseModel, responseIdentity);
    const safe = publicChunk(chunk, eventName);
    return formatSSE(eventName ? { event: eventName, data: safe } : safe, sourceFormat);
  };
  const clientFailure = failure => {
    const item = responseErrorToClient(sourceFormat, failure, responses || state);
    if (responses && item?.data?.response) {
      if (responses.usage && !failure.requestScoped && !failure.error?.[ACCESS_DECISION] && !failure.error?.[OPENCODE_QUOTA]) {
        item.data.response.usage = responses.usage;
      }
      if (responses.nextSequence !== undefined) item.data.sequence_number = failure.replacedSequence ?? responses.nextSequence;
    } else if (!responses && item?.data?.response && Number.isSafeInteger(state?.seq)) {
      item.data.sequence_number = deferredClientTerminals.get("terminal")?.item?.data?.sequence_number ?? state.seq;
    }
    return item;
  };
  let eventIterator = null;
  let pendingEvent = null;
  let pendingGoogleBatch = null;
  const parseEvent = event => {
    const parsed = streamEventPayload(event, parseSSEEvent(event, parseOptions));
    sseStream.diagnostics?.event(parsed.type || event.event, parsed);
    if (codeBuddy) return normalizeCodeBuddyFrame(parsed);
    if (wrappedChat) return unwrapChatEnvelope(parsed, event);
    if (responses) return responses.observe(event.event, parsed, event.data.length, eventIterator);
    return googleInput ? normalizeGeminiFrame(parsed) : parsed;
  };
  const upstreamFailure = parsed => extractResponseError(parsed, provider) ||
    (googleInput && geminiGenerationFailure(parsed, provider));
  const googleBatch = parsed => googleInput && (Array.isArray(parsed) ? parsed : Array.isArray(parsed.data) ? parsed.data : null);
  const googleBatchFailure = (parsed, batch) => {
    const envelopeFailure = upstreamFailure(parsed);
    if (envelopeFailure) return envelopeFailure;
    for (const frame of batch) {
      const failure = upstreamFailure(frame);
      if (failure) return failure;
    }
    return null;
  };
  const captureBatchUsage = (batch, failure) => {
    const report = failure?.usage || googleErrorAccounting(batch)?.usage;
    if (report) captureUsage({ usage: report });
  };
  const captureEventUsage = event => {
    const data = event.data.trim();
    if (!data || data === "[DONE]") return !data;
    const parsed = parseEvent(event);
    if (!parsed) {
      if (responses.terminal) captureUsage(responses.terminal);
      else if (responses.usage) captureUsage({ usage: responses.usage });
      return !responses.hasFinalUsage;
    }
    const batch = googleBatch(parsed);
    if (batch) {
      const failure = googleBatchFailure(parsed, batch);
      captureBatchUsage(batch, failure);
      return !failure;
    }
    captureUsage(!parsed.type && event.event && targetFormat !== FORMATS.OPENAI ? { ...parsed, type: event.event } : parsed);
    if (upstreamFailure(parsed)) return false;
    if (responses) return !responses.hasFinalUsage;
    return targetFormat !== FORMATS.CLAUDE || !isTerminalPayload(parsed, targetFormat, event.event);
  };
  const getStreamSnapshot = ({ includeBufferedUsage = false } = {}) => {
    if (includeBufferedUsage && !streamFailed && !responses?.hasFinalUsage && !(inputTerminalSeen && targetFormat === FORMATS.CLAUDE)) {
      try {
        if (pendingGoogleBatch) captureBatchUsage(pendingGoogleBatch.batch, pendingGoogleBatch.failure);
        if (!pendingGoogleBatch?.failure && (!pendingEvent || captureEventUsage(pendingEvent)) && eventIterator) {
          for (const event of eventIterator) if (!captureEventUsage(event)) break;
        }
      } catch {}
      pendingEvent = null;
    }
    return {
      content: contentChunks.join(""), thinking: thinkingChunks.join(""),
      usage: usage || state?.usage || (!requireCompaction && totalContentLength > 0 ? formatUsage(inputEstimate,
        estimateOutputTokens(totalContentLength), passthrough ? FORMATS.OPENAI : sourceFormat) : null),
      ...(actualServiceTier ? { actualServiceTier } : {}), ttftAt,
    };
  };
  const completedToolCalls = () => {
    if (!chatToolDetails) return [...toolCallStore.values()].map(call => ({
      id: call.id, name: call.names.join(""), arguments: call.arguments.join(""),
    })).filter(call => call.name || call.arguments);
    const calls = [];
    for (const [index, evidence] of generatedChatChoices) {
      if (sourceFormat === FORMATS.CLAUDE && index !== 0) continue;
      for (const tool of evidence.tools?.values() || []) {
        const { id, function: fn, custom } = chatToolSnapshot(tool);
        const name = fn?.name ?? custom.name;
        const args = fn?.arguments ?? custom.input;
        if (name || args) calls.push({ id, name: toolNameMap?.get(name) || name, arguments: args });
      }
    }
    return calls;
  };
  let completionAcceptance = null;
  const finalizeStream = () => {
    clearCompletionTimer();
    if (finalized) return completionAcceptance;
    finalized = true;
    const snapshot = getStreamSnapshot();
    const finalUsage = snapshot.usage;
    if (streamFailed) appendRequestLog({ model, provider, connectionId, tokens: finalUsage, status: `FAILED ${streamErrorStatus}` }).catch(() => {});
    else if (hasValidUsage(finalUsage)) logUsage(passthrough ? provider : (state?.provider || targetFormat), finalUsage, model, connectionId, apiKey);
    else appendRequestLog({ model, provider, connectionId, tokens: null, status: "200 OK" }).catch(() => {});
    completionAcceptance = onStreamComplete?.({ content: snapshot.content, thinking: snapshot.thinking,
      toolCalls: completedToolCalls(),
    }, finalUsage, ttftAt, { failed: streamFailed, error: streamErrorMessage,
      ...(actualServiceTier ? { actualServiceTier } : {}), ...(streamFailed ? { status: streamErrorStatus } : {}),
      ...(streamErrorCode ? { errorCode: streamErrorCode } : {}), ...(streamErrorResetsAtMs ? { resetsAtMs: streamErrorResetsAtMs } : {}),
      ...(claudeAccessFailure ? { claudeAccessFailure } : {}),
      ...(providerAccessFailure ? { providerAccessFailure } : {}),
      ...(requestScopedFailure ? { requestScoped: true } : {}),
    }, firstTokenAt);
    return completionAcceptance;
  };
  const emit = (controller, text) => {
    reqLogger?.appendConvertedChunk?.(text);
    controller.enqueue(sharedEncoder.encode(text));
    const trace = sseStream.diagnostics;
    if (trace) {
      trace.emitted++;
      if (clientTerminalSeen && trace.terminalIndex == null) trace.terminalIndex = trace.emitted;
    }
  };
  const emitDone = controller => {
    if (streamDoneSent || !(sourceFormat === FORMATS.OPENAI || responsesFormat(sourceFormat))) return;
    streamDoneSent = true;
    emit(controller, SSE_DONE);
  };
  const finish = async controller => {
    if (finished || disposed) return;
    await finalizeStream();
    if (finished || disposed) return;
    emitDone(controller);
    finished = true;
    clearCompletionTimer();
    parser.reset();
    discardPendingTools();
    controller.terminate();
    for (const listener of terminalListeners) { try { listener(); } catch {} }
    terminalListeners.clear();
  };
  const emitClientChunk = async (item, controller, eventName = null, truncated = false, releaseTerminal = false) => {
    if (item == null || (item.done === true && Object.keys(item).length === 1)) return;
    let data = item.data || item;
    if (sourceFormat === FORMATS.OPENAI) {
      normalizeChatDeltaFields(data);
      discardEmptyChatToolDeltas(data);
      // captureUsage already observed this frame. Errors and normal choices
      // must still reach the caller, even if the provider also reports usage.
      if (privateUsageTrailer) {
        if (data.usage && data.choices?.length === 0 && !extractResponseError(data)) return;
        if (data.usage === null) delete data.usage;
      }
      if (data.usage && typeof data.usage === "object" && !Array.isArray(data.usage)) {
        const cost = usage?.cost ?? reportedUsageCost(data.usage);
        if (cost !== undefined) data.usage.cost = cost;
        else delete data.usage.cost;
      }
    }
    if (!hasValuableContent(data, sourceFormat)) return;
    if (chatInputSeen && sourceFormat === FORMATS.OPENAI && !releaseTerminal && hasHeldFinish() &&
      Array.isArray(data.choices) && data.choices.length === 0 && data.usage && !extractResponseError(data)) {
      // OpenAI order is finish_reason, then the usage-only chunk, then [DONE].
      // Clients that accept usage only after every choice finished would
      // otherwise drop a trailer that overtook a withheld finish.
      deferredClientTrailers.push({ item, eventName });
      armCompletion(controller);
      return;
    }
    if (chatInputSeen && sourceFormat === FORMATS.OPENAI && !releaseTerminal && !extractResponseError(data) && data.choices?.some(choice => choice.finish_reason)) {
      let usageMoved = false;
      for (const choice of data.choices) {
        if (!choice.finish_reason || finishedChoices.has(choice.index ?? 0)) continue;
        const key = `choice:${choice.index ?? 0}`;
        if (deferredClientTerminals.has(key)) continue;
        const terminalData = { ...data, choices: [{ ...choice, delta: {} }] };
        // Usage reported on the finish frame stays on it (once), as upstream sent it.
        if (usageMoved || !data.usage) delete terminalData.usage;
        else usageMoved = true;
        deferredClientTerminals.set(key, { item: item.data ? { ...item, data: terminalData } : terminalData, eventName });
      }
      data = { ...data, choices: data.choices.map(choice => choice.finish_reason ? { ...choice, finish_reason: null } : choice) };
      if (usageMoved) delete data.usage;
      item = item.data ? { ...item, data } : data;
      armCompletion(controller);
      if (!hasValuableContent(data, sourceFormat)) return;
    }
    const terminal = !openGoogleCandidates?.size && isTerminalPayload(data, sourceFormat, item.event || eventName);
    if (truncated && terminal && !extractResponseError(data)) return;
    // A Messages stop_reason is provisional until message_stop. A translated
    // finish must not commit success if the next native event is an error.
    if (terminal && targetFormat === FORMATS.CLAUDE && !inputTerminalSeen && !releaseTerminal && !extractResponseError(data)) {
      deferredClientTerminals.set("terminal", { item, eventName });
      return;
    }
    const deferredMessageDelta = chatInputSeen && sourceFormat === FORMATS.CLAUDE && data.type === "message_delta" && data.delta?.stop_reason;
    if ((terminal || deferredMessageDelta) && chatInputSeen && sourceFormat !== FORMATS.OPENAI && !releaseTerminal && !extractResponseError(data)) {
      deferredClientTerminals.set(deferredMessageDelta ? "message_delta" : "terminal", { item, eventName });
      armCompletion(controller);
      return;
    }
    if (Array.isArray(data.choices)) {
      for (const choice of data.choices) {
        if (choice.finish_reason === "") choice.finish_reason = null;
        if (choice.finish_reason) {
          const key = choice.index ?? 0;
          if (finishedChoices.has(key)) choice.finish_reason = null;
          else finishedChoices.add(key);
        }
        delete choice.content_filter_results;
        if (Array.isArray(choice.delta?.tool_calls) && choice.delta.tool_calls.length === 0) delete choice.delta.tool_calls;
        normalizeTypedContent(choice.delta);
        const delta = choice.delta;
        // Some hosted Chat models (e.g. MiMo) send only reasoning_details.
        // Preserve those records, exposing just their readable text to SDKs.
        if (liftReasoningAliases && delta && !delta.reasoning_content) {
          const text = extractReasoningText(delta);
          if (text) delta.reasoning_content = text;
        }
        if (!atEOFTail && typeof delta?.reasoning === "string" && delta.reasoning_content === undefined) delta.reasoning_content = delta.reasoning;
        else if (!atEOFTail && typeof delta?.reasoning_content === "string" && delta.reasoning === undefined) delta.reasoning = delta.reasoning_content;
      }
      data.object ||= "chat.completion.chunk";
      data.created ||= Math.floor(Date.now() / 1000);
    }
    delete data.prompt_filter_results;
    if (onStreamComplete && !chatToolDetails) accumulateToolCalls(toolCallStore, data);
    if (terminal) {
      // The shared observer has now reconciled output_item.done and any
      // deferred receipt. A normal answer cannot stand in for compact state.
      if (requireCompaction) {
        const invalid = compactionFailure(data.response);
        if (invalid) return fail(invalid.error.message, controller, {
          ...invalid, usage: responses.usage, replacedSequence: data.sequence_number,
        });
      }
      if (data.type === "response.failed" && responsesSchemaError(data.response?.error?.code)) {
        markFailed(data.response.error.message, extractResponseError(data));
      }
      await finalizeStream();
      clientTerminalSeen = true;
    }
    if (!disposed) emit(controller, formatClientSSE(item, eventName));
  };
  const translate = async (parsed, controller, eventName = null, truncated = false) => {
    if (grok && parsed && responses.terminal && isOpenAIResponsesTerminalEvent(eventName, parsed)) {
      const invalid = grokCliCompletionFailure(parsed.response, grok);
      if (invalid) return fail(invalid.error.message, controller, { ...invalid, usage: responses.usage });
    }
    if (passthrough) { await emitClientChunk(parsed, controller, eventName, truncated); return; }
    const translated = translateResponse(targetFormat, sourceFormat, parsed, state);
    if (translated?._openaiIntermediate) for (const item of translated._openaiIntermediate) reqLogger?.appendOpenAIChunk?.(formatSSE(item, FORMATS.OPENAI));
    for (const item of translated || []) {
      await controller.ready();
      if (disposed || finished) return;
      await emitClientChunk(item, controller, null, truncated);
    }
  };
  // Kiro's EventStream executor already emits validated, complete tool names.
  // Waiting for a possible longer alias would reorder them behind later text.
  const restoreTools = targetFormat === FORMATS.KIRO
    ? parsed => parsed ? [decloakOpenAIChunk(parsed, toolNameMap)] : []
    : parsed => restoreOpenAIToolNameDeltas(parsed, toolNameMap, toolNameDeltas, declaredWireNames)
      .map(item => decloakStreamChunk(item, toolNameMap));
  const flushTranslation = async (controller, truncated = false) => {
    for (const parsed of restoreTools(null)) {
      await controller.ready();
      if (disposed || finished) return;
      await translate(parsed, controller, null, truncated);
    }
    if (!passthrough) await translate(null, controller, null, truncated);
  };
  const fail = async (message, controller, failure = null) => {
    if (finished || disposed) return;
    clearCompletionTimer();
    deferredNative = null;
    // A late failure replaces the withheld success in its original slot.
    const withheld = deferredClientTerminals.get("terminal")?.item?.data?.sequence_number;
    if (!responses && state && Number.isSafeInteger(withheld)) state.seq = withheld;
    deferredClientTerminals.clear();
    deferredClientTrailers.length = 0;
    chatToolIdentities.clear();
    markFailed(message, failure);
    discardPendingTools();
    await finalizeStream();
    if (disposed) return;
    clientTerminalSeen = true;
    if (sourceFormat === FORMATS.OPENAI && !failure) {
      emit(controller, formatClientSSE(buildAbortedOpenAITerminal(model)));
    } else {
      const info = failure || { error: { type: "stream_error", code: "stream_disconnected", message }, status: 502 };
      const terminal = clientFailure(info);
      // Reclassifying a sanitized client envelope as upstream evidence
      // could discard the verified refusal code or its measured usage.
      if (info.googleRpc || info.requestScoped || info.error?.[ACCESS_DECISION] || info.error?.[OPENCODE_QUOTA]) {
        normalizeResponseIdentity(terminal, responseModel, responseIdentity);
        emit(controller, formatSSE(terminal, sourceFormat));
      } else {
        emit(controller, formatClientSSE(terminal));
      }
    }
    await finish(controller);
  };
  const invalidEvent = (error, controller) => {
    if (error?.code === "usage_acceptance_failed") throw error;
    if (sseStream.diagnostics) sseStream.diagnostics.cause = error instanceof RangeError ? "event_limit" : "invalid_event";
    if (error?.code === "malformed_function_call") {
      const failure = malformedFunctionCallFailure();
      return fail(failure.error.message, controller, failure);
    }
    return fail(error instanceof RangeError ? "Upstream stream event exceeds limit" : "Invalid upstream stream event", controller);
  };
  let completionWork = null;
  const flushDeferred = controller => {
    if (completionWork) return completionWork;
    clearCompletionTimer();
    completionWork = (async () => {
      let identityChunks;
      try { identityChunks = chatToolIdentities.flushCompleted(); }
      catch (error) {
        if (error.code === "malformed_function_call") return invalidEvent(error, controller);
        return fail("Upstream tool call closed without a complete identity", controller);
      }
      for (const parsed of identityChunks) {
        await controller.ready();
        if (disposed || finished) return;
        await handleEvent({ event: null, data: "" }, controller, parsed, true);
      }
      if (deferredNative) {
        const { parsed, eventName, trailer } = deferredNative;
        deferredNative = null;
        let terminalChunk = !passthrough && !parsed.type && eventName ? { ...parsed, type: eventName } : parsed;
        // Native clients can receive a separate usage trailer. Do not turn
        // a bare final candidate into a second copy of that trailer.
        if (googleInput && (!passthrough || !trailer || googleUsageOf(parsed))) {
          terminalChunk = withGoogleUsage(terminalChunk, lastGeminiUsageMetadata);
        }
        await controller.ready();
        if (disposed || finished) return;
        for (const restored of restoreTools(terminalChunk)) await translate(restored, controller, eventName);
        if (!clientTerminalSeen) await flushTranslation(controller);
        if (passthrough && trailer) {
          await controller.ready();
          if (disposed || finished) return;
          await translate(withGoogleUsage(trailer.parsed, lastGeminiUsageMetadata), controller, trailer.eventName);
        }
      } else await flushTranslation(controller);
      if (disposed || finished) return;
      // A late tool ID can unblock an earlier choice after its siblings
      // have already reached the client queue. Restore upstream finish order.
      const terminals = [];
      if (sourceFormat === FORMATS.OPENAI && upstreamFinishedChoices.size > 1) {
        for (const index of upstreamFinishedChoices) {
          const key = `choice:${index}`;
          const terminal = deferredClientTerminals.get(key);
          if (terminal) {
            terminals.push(terminal);
            deferredClientTerminals.delete(key);
          }
        }
      }
      for (const terminal of deferredClientTerminals.values()) terminals.push(terminal);
      deferredClientTerminals.clear();
      for (const { item, eventName } of terminals) {
        const data = item.data || item;
        const actualUsage = usage || state?.usage;
        if (chatInputSeen && responsesFormat(sourceFormat) && data.response) {
          const finalUsage = toResponsesUsage(actualUsage, true);
          if (finalUsage) data.response.usage = finalUsage;
          else delete data.response.usage;
        } else if (actualUsage && sourceFormat === FORMATS.CLAUDE && data.type === "message_delta") {
          // The translator retains explicit zero corrections to cache buckets
          // emitted in message_start. Do not rebuild them from a sparse tail.
          data.usage = state?.claudeUsage || toClaudeUsage(actualUsage, "openai") || data.usage;
        }
        await controller.ready();
        if (disposed || finished) return;
        await emitClientChunk(item, controller, eventName, false, true);
      }
      if (!clientTerminalSeen) return fail("Upstream stream closed without a finish reason", controller);
      for (const { item, eventName } of deferredClientTrailers) {
        await controller.ready();
        if (disposed || finished) return;
        await emitClientChunk(item, controller, eventName, false, true);
      }
      deferredClientTrailers.length = 0;
      await finish(controller);
    })().catch(error => invalidEvent(error, controller));
    return completionWork;
  };
  const armCompletion = controller => {
    if (chatInputSeen && !allChatChoicesFinished()) return;
    completionDeadline ??= Date.now() + SSE_COMPLETION_GRACE_MS;
    if (processing || completionTimer || completionWork || disposed || finished) return;
    completionTimer = setTimeout(() => {
      completionTimer = null;
      if (!processing && !finished && !disposed) void flushDeferred(controller).catch(error => controller.error(error));
    }, Math.max(0, completionDeadline - Date.now()));
  };
  const handleEvent = async (event, controller, resolvedChunk = null, identityResolved = false) => {
    if (finished || disposed) return;
    const data = event.data.trim();
    if (!data && !resolvedChunk) return;
    if (data === "[DONE]") {
      sseStream.diagnostics?.event("[DONE]");
      // Cancellation during a backpressured terminal flush must not inspect
      // bytes beyond this attempt's sentinel.
      eventIterator?.return();
      if (chatToolIdentities.hasPending() && !inputTerminalSeen) {
        await fail("Upstream tool call closed without a terminal event", controller);
        return;
      }
      // Some compatible Chat providers send only DONE after generated output.
      // A sentinel proves completion, but metadata/usage alone and bare EOF do not.
      if (!inputTerminalSeen && targetFormat === FORMATS.OPENAI && chatInputSeen) {
        let complete = true;
        for (let index = 0; index < requestedChoices; index++) {
          if (upstreamFinishedChoices.has(index)) continue;
          const evidence = generatedChatChoices.get(index);
          if (!evidence || evidence.legacyFunction ||
            (evidence.tools ? !hasCompleteChatTools(evidence) : !evidence.hasOutput)) {
            complete = false;
            break;
          }
        }
        if (complete) {
          for (const [index, evidence] of generatedChatChoices) {
            if (upstreamFinishedChoices.has(index) || index >= requestedChoices) continue;
            recordChatFinish(index);
            const terminal = { ...evidence.metadata, choices: [{
              index, delta: {}, finish_reason: evidence.tools ? OPENAI_FINISH.TOOL_CALLS : OPENAI_FINISH.STOP,
            }] };
            for (const restored of restoreTools(terminal)) await translate(restored, controller);
          }
          inputTerminalSeen = allChatChoicesFinished();
        }
      }
      if (!inputTerminalSeen) {
        await flushTranslation(controller, true);
        await fail("Upstream stream closed without a terminal event", controller);
      } else await flushDeferred(controller);
      return;
    }
    let parsed = resolvedChunk || parseEvent(event);
    if (!parsed) {
      // Private provider frames do not occupy a client sequence number.
      // Retain their accounting without exposing a bare usage object.
      if (responses.terminal) captureUsage(responses.terminal);
      else if (responses.usage) captureUsage({ usage: responses.usage });
      if (responses.hasFinalUsage) await flushDeferred(controller);
      return;
    }
    const batch = !resolvedChunk && googleBatch(parsed);
    if (batch) {
      // A later RPC failure in the same HTTP-200 record wins over any
      // apparent finish. Preserve earlier deltas, not an early success.
      const failure = googleBatchFailure(parsed, batch);
      pendingGoogleBatch = { batch, failure };
      try {
        const record = { event: null, data: "" };
        for (const part of batch) {
          if (failure && (upstreamFailure(part) || isTerminalPayload(part, targetFormat))) break;
          await controller.ready();
          if (disposed || finished) return;
          await handleEvent(record, controller, normalizeGeminiFrame(part));
          if (disposed || finished) return;
        }
        if (failure) {
          if (sseStream.diagnostics) sseStream.diagnostics.terminalReceived = true;
          captureBatchUsage(batch, failure);
          await fail(failure.error.message, controller, failure);
        }
      } finally { pendingGoogleBatch = null; }
      return;
    }
    normalizeChatDeltaFields(parsed);
    discardEmptyChatToolDeltas(parsed);
    if (Array.isArray(parsed.choices) && !parsed.error && parsed.type !== "error") {
      const choiceFailure = chatChoiceFailure(parsed, provider);
      if (choiceFailure) {
        captureUsage(parsed);
        if (choiceFailure.error.code === "upstream_generation_failed") await fail("Upstream stream failed", controller);
        else await fail(choiceFailure.error.message, controller, choiceFailure);
        return;
      }
    }
    if (!identityResolved && Array.isArray(parsed.choices) && (chatToolIdentities.hasPending() || parsed.choices.some(choice => choice.delta?.tool_calls?.length)) &&
      !extractResponseError(parsed)) {
      // Record the real upstream finish before holding its ID-less tools. This
      // keeps the existing usage/late-ID grace without releasing a client stop.
      for (const choice of parsed.choices) if (choice.finish_reason) recordChatFinish(choice.index ?? 0);
      if (firstTokenAt === null && hasSemanticContent(parsed, event.event)) firstTokenAt = lastChunkAt;
      for (const chunk of chatToolIdentities.process(parsed)) await handleEvent(event, controller, chunk, true);
      return;
    }
    const eventName = parsed.type || event.event || null;
    const accountingChunk = !parsed.type && event.event && targetFormat !== FORMATS.OPENAI ? { ...parsed, type: event.event } : parsed;
    // Translator state can mutate its usage. Keep that copy separate from accounting.
    if (captureUsage(accountingChunk) && state) {
      state.usage = { ...usage };
    }
    const failure = upstreamFailure(parsed) || unsupportedResponseMedia(targetFormat, sourceFormat, parsed);
    if (failure) {
      if (sseStream.diagnostics) sseStream.diagnostics.terminalReceived = true;
      if (responses && responsesFormat(sourceFormat) && (parsed.type === "response.failed" || parsed.type === "error")) {
        markFailed(failure.error.message, failure);
        await finalizeStream();
        if (disposed) return;
        clientTerminalSeen = true;
        emit(controller, formatClientSSE(parsed, eventName));
        await finish(controller);
      } else await fail(failure.error.message || "Upstream stream failed", controller, failure);
      return;
    }
    // Keep reading through a malformed item for the real terminal receipt,
    // but never forward a rejected call or close it as an executable tool.
    if (grok && !responses.terminal && !observeGrokCliOutput(grok, parsed)) return;
    if (responses && parsed.choices?.length) {
      await fail("Unexpected Chat payload in Responses stream", controller);
      return;
    }
    if (firstTokenAt === null && hasSemanticContent(accountingChunk, eventName)) firstTokenAt = lastChunkAt;
    accumulateContent(accountingChunk, eventName);
    const chatInput = !responses && Array.isArray(parsed.choices);
    chatInputSeen ||= chatInput;
    for (const choice of parsed.choices || []) {
      const index = choice.index ?? 0;
      const delta = choice.delta;
      let typedText = false;
      if (isGoogleFormat(sourceFormat) && Array.isArray(delta?.content)) {
        for (const part of openAIContentToGeminiParts(delta)) {
          if (!part.text) continue;
          typedText = true;
          totalContentLength += part.text.length;
          (part.thought ? thinkingChunks : contentChunks).push(part.text);
        }
        if (typedText && firstTokenAt === null) firstTokenAt = lastChunkAt;
      } else normalizeTypedContent(delta);
      if (targetFormat === FORMATS.OPENAI) {
        const calls = delta?.tool_calls;
        const hasOutput = typedText || hasChatDeltaText(delta) ||
          typeof delta?.refusal === "string" && delta.refusal.length > 0;
        const blocked = blocksChatToolFinish(choice);
        let evidence = generatedChatChoices.get(index);
        if (hasOutput || calls?.length || blocked) {
          if (!evidence) {
            evidence = { metadata: { id: parsed.id, created: parsed.created, model: parsed.model } };
            generatedChatChoices.set(index, evidence);
          }
          evidence.hasOutput ||= hasOutput;
          evidence.blocked ||= blocked;
          evidence.legacyFunction ||= Boolean(delta?.function_call);
          if (Array.isArray(calls) && calls.length) {
            evidence.complete = undefined;
            evidence.tools ??= new Map();
            for (const call of calls) collectChatTool(evidence.tools, call);
          }
        }
        // Only Chat and Messages need this repair. Responses uses the real
        // stop to distinguish a final answer after a tool from a preamble.
        if (chatToolDetails && choice.finish_reason === OPENAI_FINISH.STOP && hasCompleteChatTools(evidence)) {
          choice.finish_reason = OPENAI_FINISH.TOOL_CALLS;
        }
      }
      if (choice.finish_reason) recordChatFinish(index);
      else if (sourceFormat === FORMATS.OPENAI && !upstreamFinishedChoices.has(index)) (openChoices ??= new Set()).add(index);
    }
    const chatTrailer = chatInput && !parsed.choices.length && parsed.usage;
    if (chatTrailer && sourceFormat === FORMATS.OPENAI && hasHeldFinish()) {
      // A choice can finish long before its siblings. Bound the usage frames
      // waiting behind its finish without serializing them a second time.
      deferredTrailerChars += event.data.length;
      if (deferredTrailerChars > SSE_LIMITS.eventChars || deferredClientTrailers.length >= SSE_LIMITS.outputItems) {
        await fail("Upstream usage trailers exceed limit", controller);
        return;
      }
    }
    const nativeTerminal = chatInput ? allChatChoicesFinished()
      : googleInput ? observeGeminiFinish(openGoogleCandidates, (parsed.response || parsed).candidates)
        : isTerminalPayload(parsed, targetFormat, eventName);
    if (googleInput && state) state.googleStreamPending = openGoogleCandidates.size > 0;
    if (chatInput || nativeTerminal) inputTerminalSeen = Boolean(nativeTerminal);
    if (nativeTerminal && sseStream.diagnostics) sseStream.diagnostics.terminalReceived = true;
    if (chatInput && !nativeTerminal) completionDeadline = null;
    const googleUsage = googleInput && googleUsageOf(parsed);
    if (nativeTerminal && !chatInput && ((responses && !responses.hasFinalUsage) || (googleInput && !hasCompleteGeminiUsage(googleUsage)))) {
      deferredNative = { parsed, eventName: event.event ? eventName : null, googleUsage };
      armCompletion(controller);
      return;
    }
    if (deferredNative && googleInput && googleUsage && !(parsed.candidates || parsed.response?.candidates)?.length) {
      deferredNative.trailer = { parsed, eventName: event.event };
      deferredNative.googleUsage = mergeGeminiUsageMetadata(deferredNative.googleUsage, googleUsage);
      if (hasCompleteGeminiUsage(deferredNative.googleUsage)) await flushDeferred(controller);
      return;
    }
    if (googleUsage && nativeTerminal) parsed = withGoogleUsage(parsed, lastGeminiUsageMetadata);
    const translatorChunk = targetFormat === FORMATS.CLAUDE ? accountingChunk
      : !passthrough && !parsed.type && event.event ? { ...parsed, type: event.event } : parsed;
    for (const restored of restoreTools(translatorChunk)) {
      await controller.ready();
      if (disposed || finished) return;
      await translate(restored, controller, passthrough && event.event ? eventName : null);
    }
    if (streamFailed && clientTerminalSeen) return finish(controller);
    if (deferredNative && (parsed.usage || parsed.response?.usage)) { await flushDeferred(controller); return; }
    if (nativeTerminal && !chatInput) {
      if (deferredClientTerminals.size) return flushDeferred(controller);
      if (!clientTerminalSeen) await flushTranslation(controller);
      if (!clientTerminalSeen) return fail("Upstream stream closed without a finish reason", controller);
      await finish(controller);
    } else if (inputTerminalSeen) {
      // Partial reports (including a charge or just one counter) can precede
      // the final totals. Keep the original grace deadline until both arrive.
      if (chatTrailer) {
        trailerHasInput ||= chatTrailer.prompt_tokens !== undefined || chatTrailer.input_tokens !== undefined;
        trailerHasOutput ||= chatTrailer.completion_tokens !== undefined || chatTrailer.output_tokens !== undefined;
        // Replaying a withheld ID-less call also visits handleEvent. Only the
        // actual trailer can trigger a flush, never the flush's own replay.
        if (sourceFormat !== FORMATS.CLAUDE && trailerHasInput && trailerHasOutput && hasHeldFinish()) return flushDeferred(controller);
      }
      armCompletion(controller);
    }
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearCompletionTimer();
    deferredNative = null;
    deferredClientTerminals.clear();
    deferredClientTrailers.length = 0;
    chatToolIdentities.clear();
    discardPendingTools();
    parser.reset();
    terminalListeners.clear();
  };
  const sseStream = createEventTransform({
    async transform(chunk, controller) {
      if (finished || disposed) return;
      if (completionWork) return completionWork;
      lastChunkAt = Date.now();
      // Synchronously readable heartbeat traffic must not clear the timer
      // forever once the bounded usage-trailer window has already elapsed.
      if (inputTerminalSeen && completionDeadline !== null && lastChunkAt >= completionDeadline) return flushDeferred(controller);
      ttftAt ??= lastChunkAt;
      reqLogger?.appendProviderChunk?.(chunk);
      processing = true;
      clearCompletionTimer();
      eventIterator = parser.feed(chunk);
      try {
        for (const event of eventIterator) {
          pendingEvent = event;
          await controller.ready();
          if (finished || disposed) break;
          pendingEvent = null;
          await handleEvent(event, controller);
          if (finished || disposed) break;
        }
      } catch (error) {
        await invalidEvent(error, controller);
      } finally {
        eventIterator = null;
        pendingEvent = null;
        processing = false;
        if (inputTerminalSeen && !finished && !disposed) armCompletion(controller);
      }
    },
    async flush(controller) {
      if (finished || disposed) return;
      if (completionWork) return completionWork;
      processing = true;
      atEOFTail = true;
      clearCompletionTimer();
      try {
        for (const event of parser.end()) {
          await controller.ready();
          if (finished || disposed) return;
          await handleEvent(event, controller);
          if (finished || disposed) break;
        }
        if (finished || disposed) return;
        if (!inputTerminalSeen) { await flushTranslation(controller, true); await fail("Upstream stream closed without a terminal event", controller); }
        else await flushDeferred(controller);
      } catch (error) {
        await invalidEvent(error, controller);
      } finally { processing = false; }
    },
    cancel: dispose,
  });
  void sseStream.whenClosed.then(dispose);
  sseStream.getStreamSnapshot = getStreamSnapshot;
  sseStream.isTerminal = () => finished;
  sseStream.hasClientTerminal = () => clientTerminalSeen;
  sseStream.onTerminal = listener => { if (finished) listener(); else terminalListeners.add(listener); return () => terminalListeners.delete(listener); };
  sseStream.dispose = dispose;
  sseStream.abortTerminalBytes = message => {
    if (finished || streamDoneSent) return null;
    const deliver = bytes => completionAcceptance && typeof completionAcceptance.then === "function" ? completionAcceptance.then(() => bytes) : bytes;
    if (clientTerminalSeen && sourceFormat === FORMATS.OPENAI) { finalizeStream(); streamDoneSent = true; return deliver(sharedEncoder.encode(SSE_DONE)); }
    if (clientTerminalSeen) return null;
    markFailed(message || "Upstream connection lost");
    finalizeStream();
    clientTerminalSeen = true;
    const item = sourceFormat === FORMATS.OPENAI ? buildAbortedOpenAITerminal(model)
      : clientFailure({ error: { type: "stream_error", code: "stream_disconnected", message: message || "stream closed before response.completed" } });
    const needsDone = sourceFormat === FORMATS.OPENAI || responsesFormat(sourceFormat);
    streamDoneSent = needsDone;
    return deliver(sharedEncoder.encode(formatClientSSE(item) + (needsDone ? SSE_DONE : "")));
  };
  return sseStream;
}

export function createSSETransformStreamWithLogger(targetFormat, sourceFormat, provider = null, reqLogger = null, toolNameMap = null, model = null, connectionId = null, body = null, onStreamComplete = null, apiKey = null, customToolNames = null, responseModel = null, wireToolNames = null, ndjson = false) {
  return createSSEStream({
    mode: STREAM_MODE.TRANSLATE,
    ndjson,
    targetFormat,
    sourceFormat,
    provider,
    reqLogger,
    toolNameMap,
    wireToolNames,
    customToolNames,
    model,
    connectionId,
    body,
    onStreamComplete,
    apiKey,
    responseModel
  });
}

export function createPassthroughStreamWithLogger(provider = null, reqLogger = null, model = null, connectionId = null, body = null, onStreamComplete = null, apiKey = null, toolNameMap = null, format = FORMATS.OPENAI, wireToolNames = null, responseModel = null, privateUsageTrailer = false, forwardedChoices = null, ndjson = false) {
  return createSSEStream({
    mode: STREAM_MODE.PASSTHROUGH,
    ndjson,
    privateUsageTrailer,
    forwardedChoices,
    sourceFormat: format,
    targetFormat: format,
    toolNameMap,
    wireToolNames,
    provider,
    reqLogger,
    model,
    connectionId,
    body,
    onStreamComplete,
    apiKey,
    responseModel
  });
}
