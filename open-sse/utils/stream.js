import { translateResponse, initState } from "../translator/index.js";
import { FORMATS, isGoogleFormat } from "../translator/formats.js";
import { appendRequestLog } from "@/lib/usageDb.js";
import { extractUsage, mergeUsage, mergeUsageSnapshot, hasValidUsage, estimateUsage, logUsage, COLORS } from "./usageTracking.js";
import { codexQuotaCode, codexQuotaResetAtMs } from "./codexQuota.js";
import { hasValuableContent, hasSemanticContent, hasChatDeltaText, normalizeResponseIdentity, formatSSE } from "./streamHelpers.js";
import { isOpenAIResponsesTerminalEvent } from "./responsesStreamHelpers.js";
import { createSSEParser, parseSSEEvent, streamEventPayload, createEventTransform, SSE_COMPLETION_GRACE_MS, SSE_LIMITS } from "./sse.js";
import { extractReasoningText, captureResponsesReasoning } from "../translator/concerns/reasoning.js";
import { captureResponsesText } from "../translator/concerns/responsesText.js";
import { normalizeTypedContent } from "../translator/concerns/typedContent.js";
import { openAIContentToGeminiParts } from "../translator/concerns/googleResponseParts.js";
import { CLAUDE_BLOCK, OPENAI_FINISH } from "../translator/schema/index.js";
import { decloakStreamChunk } from "./claudeCloaking.js";
import { restoreOpenAIToolNameDeltas } from "./toolCompressor.js";
import { sanitizeClientError } from "./clientErrors.js";
import { extractResponseError, geminiResponseError, responseErrorToClient } from "../translator/concerns/responseError.js";
import { geminiFinishReason, responsesSchemaError } from "../translator/concerns/finishReason.js";
import { unsupportedResponseMedia } from "../translator/concerns/responseMedia.js";
import { getResponseServiceTier } from "../providers/serviceTiers.js";
import { normalizeChatDeltaFields, discardEmptyChatToolDeltas, createChatToolIdentityBuffer } from "./chatDelta.js";
import { blocksChatToolFinish, chatToolSnapshot, createChatToolCollector, isCompleteChatTool } from "./chatToolCalls.js";
import { geminiUsageMetadata, reportedUsageCost, toClaudeUsage } from "../translator/concerns/usage.js";

import { SSE_DONE, SSE_HEADERS, SSE_HEADERS_NO_BUFFER } from "./sseConstants.js";

export { COLORS, formatSSE };
export { SSE_DONE, SSE_HEADERS, SSE_HEADERS_NO_BUFFER };

// sharedEncoder is stateless — safe to share across streams
const sharedEncoder = new TextEncoder();

const responsesFormat = format => format === FORMATS.OPENAI_RESPONSES || format === FORMATS.CODEX;
const failedReasons = new Set(["network_error", "error", "server_error", "timeout"]);

function isTerminalPayload(chunk, format, event = null) {
  if (format === FORMATS.OPENAI) return chunk?.choices?.some(choice => Boolean(choice?.finish_reason));
  if (responsesFormat(format)) return isOpenAIResponsesTerminalEvent(event, chunk);
  if (format === FORMATS.CLAUDE) return (event || chunk?.type) === "message_stop";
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


function hasCompleteChatTools(evidence, sourceFormat) {
  if (!evidence?.tools?.size || evidence.blocked) return false;
  if (evidence.complete !== undefined) return evidence.complete;
  for (const tool of evidence.tools.values()) {
    const call = chatToolSnapshot(tool);
    if (tool.invalid || (sourceFormat === FORMATS.CLAUDE && call.custom) || !isCompleteChatTool(call)) {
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
  const state = mode === STREAM_MODE.TRANSLATE ? {
    ...initState(sourceFormat), provider, toolNameMap,
    customToolNames: new Set(Array.from(customToolNames || [], name => toolNameMap?.get(name) || name)),
    model, targetFormat, sourceFormat, responseModel,
  } : null;
  if (state) state.declaredToolNames = new Set((body?.tools || []).flatMap(tool => tool.functionDeclarations?.map(fn => fn.name) || [tool.function?.name || tool.name]).filter(Boolean));
  const parser = createSSEParser({ mode: targetFormat === FORMATS.OLLAMA ? "ndjson" : "sse" });
  const responseIdentity = {};
  const toolNameDeltas = { names: new Map(), frames: [] };
  const chatToolIdentities = createChatToolIdentityBuffer();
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
  let claudeAccessFailure = null;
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
  let partialChatUsage = false;
  const finishedChoices = new Set();
  const upstreamFinishedChoices = new Set();
  const generatedChatChoices = new Map();
  const collectChatTool = targetFormat === FORMATS.OPENAI ? createChatToolCollector() : null;
  const chatToolDetails = targetFormat === FORMATS.OPENAI && (sourceFormat === FORMATS.OPENAI || sourceFormat === FORMATS.CLAUDE);
  const requestedChoices = Number.isSafeInteger(body?.n) && body.n > 0 ? body.n : 1;
  const recordChatFinish = index => {
    // A sparse extra choice must not stand in for a missing requested index.
    if (index < requestedChoices || (requestedChoices === 1 && sourceFormat !== FORMATS.CLAUDE)) upstreamFinishedChoices.add(index);
  };
  const allChatChoicesFinished = () => upstreamFinishedChoices.size >= requestedChoices;
  const hasHeldFinish = () => deferredClientTerminals.size > 0 || chatToolIdentities.hasPending();

  const discardPendingTools = () => { toolNameDeltas.names.clear(); toolNameDeltas.frames = []; };
  const clearCompletionTimer = () => { clearTimeout(completionTimer); completionTimer = null; };
  const captureUsage = chunk => {
    const geminiMeta = geminiUsageMetadata(chunk.response) || geminiUsageMetadata(chunk);
    if (geminiMeta) lastGeminiUsageMetadata = geminiMeta;
    actualServiceTier = getResponseServiceTier(chunk, undefined, provider) ?? actualServiceTier;
    const extracted = extractUsage(chunk);
    if (!extracted) return false;
    usage = mergeUsageSnapshot(usage, chunk, extracted);
    if (sourceFormat === FORMATS.CLAUDE && targetFormat === FORMATS.OPENAI && chunk.usage) {
      partialChatUsage = chunk.usage.prompt_tokens === undefined || chunk.usage.completion_tokens === undefined;
    }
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
    const type = eventName || parsed.type;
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
    streamErrorCode = quota || (failure?.antigravityPolicyDenied ? error.code : null);
    if (quota) streamErrorResetsAtMs = codexQuotaResetAtMs(error);
    claudeAccessFailure = failure?.claudeAccessFailure ?? null;
  };
  const publicChunk = (chunk, eventName = null) => {
    const data = chunk?.data && typeof chunk.data === "object" ? chunk.data : chunk;
    const failure = extractResponseError(streamEventPayload({ event: eventName }, data), provider);
    if (!failure) return chunk;
    // An untyped request error must not default to a server fault.
    const options = { providerIds: [provider], ...(failure.status === 400 ? { status: failure.status } : {}) };
    let safe;
    if (sourceFormat === FORMATS.GEMINI) {
      const { message } = sanitizeClientError(failure.error, { status: failure.status, providerIds: [provider] });
      safe = geminiResponseError(failure.error, failure.status, message);
    } else if (failure.flat) {
      safe = { ...sanitizeClientError(failure.error, options), type: "error",
        ...(Number.isSafeInteger(data.sequence_number) ? { sequence_number: data.sequence_number } : {}) };
    } else {
      safe = { ...data };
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
  let eventIterator = null;
  let pendingEvent = null;
  const captureEventUsage = event => {
    if (event.data.trim() === "[DONE]") return false;
    const parsed = streamEventPayload(event, parseSSEEvent(event));
    captureUsage(!parsed.type && event.event && targetFormat !== FORMATS.OPENAI ? { ...parsed, type: event.event } : parsed);
    return true;
  };
  const getStreamSnapshot = ({ includeBufferedUsage = false } = {}) => {
    if (includeBufferedUsage) {
      try {
        if ((!pendingEvent || captureEventUsage(pendingEvent)) && eventIterator) {
          for (const event of eventIterator) if (!captureEventUsage(event)) break;
        }
      } catch {}
      pendingEvent = null;
    }
    return {
      content: contentChunks.join(""), thinking: thinkingChunks.join(""),
      usage: usage || state?.usage || (totalContentLength > 0 ? estimateUsage(body, totalContentLength, passthrough ? FORMATS.OPENAI : sourceFormat) : null),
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
    }, firstTokenAt);
    return completionAcceptance;
  };
  const emit = (controller, text) => {
    reqLogger?.appendConvertedChunk?.(text);
    controller.enqueue(sharedEncoder.encode(text));
  };
  const emitDone = controller => {
    if (streamDoneSent || !(sourceFormat === FORMATS.OPENAI || responsesFormat(sourceFormat))) return;
    streamDoneSent = true;
    emit(controller, SSE_DONE);
  };
  const finish = async controller => {
    if (finished || disposed) return;
    await finalizeStream();
    if (disposed) return;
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
    const terminal = isTerminalPayload(data, sourceFormat, item.event || eventName);
    if (truncated && terminal && !extractResponseError(data)) return;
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
        if (!atEOFTail && typeof delta?.reasoning === "string" && delta.reasoning_content === undefined) delta.reasoning_content = delta.reasoning;
        else if (!atEOFTail && typeof delta?.reasoning_content === "string" && delta.reasoning === undefined) delta.reasoning = delta.reasoning_content;
      }
      data.object ||= "chat.completion.chunk";
      data.created ||= Math.floor(Date.now() / 1000);
    }
    delete data.prompt_filter_results;
    if (onStreamComplete && !chatToolDetails) accumulateToolCalls(toolCallStore, data);
    if (terminal) {
      if (data.type === "response.failed" && responsesSchemaError(data.response?.error?.code)) {
        markFailed(data.response.error.message, extractResponseError(data));
      }
      await finalizeStream();
      clientTerminalSeen = true;
    }
    if (!disposed) emit(controller, formatClientSSE(item, eventName));
  };
  const translate = async (parsed, controller, eventName = null, truncated = false) => {
    if (passthrough) { await emitClientChunk(parsed, controller, eventName, truncated); return; }
    const translated = translateResponse(targetFormat, sourceFormat, parsed, state);
    if (translated?._openaiIntermediate) for (const item of translated._openaiIntermediate) reqLogger?.appendOpenAIChunk?.(formatSSE(item, FORMATS.OPENAI));
    for (const item of translated || []) {
      await controller.ready();
      if (disposed || finished) return;
      await emitClientChunk(item, controller, null, truncated);
    }
  };
  const restoreTools = parsed => restoreOpenAIToolNameDeltas(parsed, toolNameMap, toolNameDeltas, declaredWireNames)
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
    deferredClientTerminals.clear();
    deferredClientTrailers.length = 0;
    chatToolIdentities.clear();
    markFailed(message, failure);
    discardPendingTools();
    await finalizeStream();
    if (disposed) return;
    if (sourceFormat === FORMATS.OPENAI && !failure) {
      clientTerminalSeen = true;
      emit(controller, formatClientSSE(buildAbortedOpenAITerminal(model)));
    } else {
      const info = failure || { error: { type: "stream_error", code: "stream_disconnected", message }, status: 502 };
      emit(controller, formatClientSSE(responseErrorToClient(sourceFormat, info, state)));
      clientTerminalSeen = true;
    }
    await finish(controller);
  };
  let completionWork = null;
  const flushDeferred = controller => {
    if (completionWork) return completionWork;
    clearCompletionTimer();
    completionWork = (async () => {
      let identityChunks;
      try { identityChunks = chatToolIdentities.flushCompleted(); }
      catch { return fail("Upstream tool call closed without a complete identity", controller); }
      for (const parsed of identityChunks) {
        await controller.ready();
        if (disposed || finished) return;
        await handleEvent({ event: null, data: "" }, controller, parsed, true);
      }
      if (deferredNative) {
        const { parsed, eventName, trailer } = deferredNative;
        deferredNative = null;
        let terminalChunk = !passthrough && !parsed.type && eventName ? { ...parsed, type: eventName } : parsed;
        if (isGoogleFormat(targetFormat)) {
          // Merge trailer usage, or — when no trailer ever arrived — the last
          // usageMetadata seen on an earlier chunk, so a bare terminal chunk
          // does not drop usage for Gemini clients either
          // (router-for-me/CLIProxyAPI#9094). Passthrough with a trailer is
          // excluded: the trailer is emitted separately below.
          const usageMetadata = trailer && !passthrough
            ? (geminiUsageMetadata(trailer.parsed.response) || geminiUsageMetadata(trailer.parsed))
            : !trailer ? lastGeminiUsageMetadata : null;
          if (usageMetadata) {
            terminalChunk = parsed.response ? { ...terminalChunk, response: { ...terminalChunk.response, usageMetadata } } : { ...terminalChunk, usageMetadata };
          }
        }
        await controller.ready();
        if (disposed || finished) return;
        await translate(terminalChunk, controller, eventName);
        if (!clientTerminalSeen) await flushTranslation(controller);
        if (passthrough && trailer) {
          await controller.ready();
          if (disposed || finished) return;
          await translate(trailer.parsed, controller, trailer.eventName);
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
        if (actualUsage && responsesFormat(sourceFormat) && data.response) {
          data.response.usage = { input_tokens: actualUsage.prompt_tokens ?? actualUsage.input_tokens ?? 0,
            output_tokens: actualUsage.completion_tokens ?? actualUsage.output_tokens ?? 0,
            total_tokens: (actualUsage.prompt_tokens ?? actualUsage.input_tokens ?? 0) + (actualUsage.completion_tokens ?? actualUsage.output_tokens ?? 0),
            ...(actualUsage.prompt_tokens_details ? { input_tokens_details: actualUsage.prompt_tokens_details } : {}),
            ...(actualUsage.completion_tokens_details ? { output_tokens_details: actualUsage.completion_tokens_details } : {}),
            ...(actualUsage.cache_write_invalid ? { cache_write_invalid: true } : {}),
            ...(actualUsage.usage_invalid ? { usage_invalid: true } : {}),
          };
        } else if (actualUsage && sourceFormat === FORMATS.CLAUDE && data.type === "message_delta") {
          // Messages exposes one trailer. A partial final Chat frame on its
          // own would erase counters from the preceding frame.
          data.usage = partialChatUsage ? toClaudeUsage(actualUsage, "openai") : state?.claudeUsage || state?.usage || data.usage;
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
    })();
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
    let parsed;
    try { parsed = resolvedChunk || streamEventPayload(event, parseSSEEvent(event)); }
    catch { await fail("Invalid upstream stream event", controller); return; }
    if (event.data.trim() === "[DONE]") {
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
            (evidence.tools ? !hasCompleteChatTools(evidence, sourceFormat) : !evidence.hasOutput)) {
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
          inputTerminalSeen = true;
        }
      }
      if (!inputTerminalSeen) {
        await flushTranslation(controller, true);
        await fail("Upstream stream closed without a terminal event", controller);
      } else await flushDeferred(controller);
      return;
    }
    normalizeChatDeltaFields(parsed);
    discardEmptyChatToolDeltas(parsed);
    if (!identityResolved && Array.isArray(parsed.choices) && (chatToolIdentities.hasPending() || parsed.choices.some(choice => choice.delta?.tool_calls?.length)) &&
      !extractResponseError(parsed) && !parsed.choices.some(choice => failedReasons.has(choice?.native_finish_reason || choice?.finish_reason))) {
      // Record the real upstream finish before holding its ID-less tools. This
      // keeps the existing usage/late-ID grace without releasing a client stop.
      for (const choice of parsed.choices) if (choice.finish_reason) recordChatFinish(choice.index ?? 0);
      if (firstTokenAt === null && hasSemanticContent(parsed, event.event || parsed.type)) firstTokenAt = lastChunkAt;
      for (const chunk of chatToolIdentities.process(parsed)) await handleEvent(event, controller, chunk, true);
      return;
    }
    const eventName = event.event || parsed.type || null;
    const accountingChunk = !parsed.type && event.event && targetFormat !== FORMATS.OPENAI ? { ...parsed, type: event.event } : parsed;
    // Translator state can mutate its usage. Keep that copy separate from accounting.
    if (captureUsage(accountingChunk) && state) {
      state.usage = mergeUsage(state.usage, extractUsage(accountingChunk));
    }
    const failure = extractResponseError(parsed, provider) || unsupportedResponseMedia(targetFormat, sourceFormat, parsed);
    if (failure) {
      if (responsesFormat(sourceFormat) && responsesFormat(targetFormat)) {
        markFailed(failure.error.message, failure);
        await finalizeStream();
        if (disposed) return;
        emit(controller, formatClientSSE(parsed, event.event));
        clientTerminalSeen = true;
        await finish(controller);
      } else await fail(failure.error.message || "Upstream stream failed", controller, failure);
      return;
    }
    if (parsed.choices?.some(choice => failedReasons.has(choice?.native_finish_reason || choice?.finish_reason))) { await fail("Upstream stream failed", controller); return; }
    if (firstTokenAt === null && hasSemanticContent(accountingChunk, eventName)) firstTokenAt = lastChunkAt;
    accumulateContent(accountingChunk, eventName);
    const chatInput = Array.isArray(parsed.choices);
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
        // A mislabeled stop is repairable only if *every* call in this
        // choice is executable. Preserve the upstream deltas verbatim.
        if (choice.finish_reason === OPENAI_FINISH.STOP && hasCompleteChatTools(evidence, sourceFormat)) {
          choice.finish_reason = OPENAI_FINISH.TOOL_CALLS;
        }
      }
      if (choice.finish_reason) recordChatFinish(index);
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
    const nativeTerminal = chatInput ? allChatChoicesFinished() : isTerminalPayload(parsed, targetFormat, eventName);
    if (chatInput || nativeTerminal) inputTerminalSeen = Boolean(nativeTerminal);
    if (chatInput && !nativeTerminal) completionDeadline = null;
    const googleUsage = isGoogleFormat(targetFormat) && (geminiUsageMetadata(parsed.response) || geminiUsageMetadata(parsed));
    if (nativeTerminal && !chatInput && ((responsesFormat(targetFormat) && !parsed.response?.usage) || (isGoogleFormat(targetFormat) && !googleUsage))) {
      deferredNative = { parsed, eventName: event.event }; armCompletion(controller); return;
    }
    if (deferredNative && isGoogleFormat(targetFormat) && googleUsage && !(parsed.candidates || parsed.response?.candidates)?.length) {
      deferredNative.trailer = { parsed, eventName: event.event };
      await flushDeferred(controller);
      return;
    }
    const translatorChunk = !passthrough && !parsed.type && event.event ? { ...parsed, type: event.event } : parsed;
    for (const restored of restoreTools(translatorChunk)) {
      await controller.ready();
      if (disposed || finished) return;
      await translate(restored, controller, passthrough ? event.event : null);
    }
    if (deferredNative && (parsed.usage || parsed.response?.usage)) { await flushDeferred(controller); return; }
    if (nativeTerminal && !chatInput) {
      if (!clientTerminalSeen) await flushTranslation(controller);
      await finish(controller);
    } else if (inputTerminalSeen) {
      // Partial reports (including a charge or just one counter) can precede
      // the final totals. Keep the original grace deadline until both arrive.
      if (chatTrailer) {
        trailerHasInput ||= chatTrailer.prompt_tokens !== undefined || chatTrailer.input_tokens !== undefined;
        trailerHasOutput ||= chatTrailer.completion_tokens !== undefined || chatTrailer.output_tokens !== undefined;
        // Replaying a withheld ID-less call also visits handleEvent. Only the
        // actual trailer can trigger a flush, never the flush's own replay.
        if (trailerHasInput && trailerHasOutput && hasHeldFinish()) return flushDeferred(controller);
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
      lastChunkAt = Date.now();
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
        if (error?.code === "usage_acceptance_failed") throw error;
        await fail(error instanceof RangeError ? "Upstream stream event exceeds limit" : "Invalid upstream stream event", controller);
      } finally {
        eventIterator = null;
        pendingEvent = null;
        processing = false;
        if (inputTerminalSeen && !finished && !disposed) armCompletion(controller);
      }
    },
    async flush(controller) {
      if (finished || disposed) return;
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
      } finally { processing = false; }
    },
    cancel: dispose,
  });
  void sseStream.whenClosed.then(dispose);
  sseStream.getStreamSnapshot = getStreamSnapshot;
  sseStream.isTerminal = () => finished;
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
      : responseErrorToClient(sourceFormat, { error: { type: "stream_error", code: "stream_disconnected", message: message || "stream closed before response.completed" } }, state);
    const needsDone = sourceFormat === FORMATS.OPENAI || responsesFormat(sourceFormat);
    streamDoneSent = needsDone;
    return deliver(sharedEncoder.encode(formatClientSSE(item) + (needsDone ? SSE_DONE : "")));
  };
  return sseStream;
}

export function createSSETransformStreamWithLogger(targetFormat, sourceFormat, provider = null, reqLogger = null, toolNameMap = null, model = null, connectionId = null, body = null, onStreamComplete = null, apiKey = null, customToolNames = null, responseModel = null, wireToolNames = null) {
  return createSSEStream({
    mode: STREAM_MODE.TRANSLATE,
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

export function createPassthroughStreamWithLogger(provider = null, reqLogger = null, model = null, connectionId = null, body = null, onStreamComplete = null, apiKey = null, toolNameMap = null, format = FORMATS.OPENAI, wireToolNames = null, responseModel = null, privateUsageTrailer = false) {
  return createSSEStream({
    mode: STREAM_MODE.PASSTHROUGH,
    privateUsageTrailer,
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
