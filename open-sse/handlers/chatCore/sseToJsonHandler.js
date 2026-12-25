import { restoredCustomNames } from "../../translator/concerns/responsesNamespaces.js";
import { bufferedFailureDiagnostics, outputBudgetError, emptyNonfinalCompletionError, openAICompletionToClient, nativeGeminiResponseToClient, normalizeResponsesRefusal, OUTPUT_ORDER, recordOutputRun } from "./jsonCompletionOutcome.js";
import { convertResponsesStreamToJson } from "../../transformer/streamToJsonConverter.js";
import { createClaudeAccessError, createErrorResult } from "../../utils/error.js";
import { HTTP_STATUS, STREAM_STALL_TIMEOUT_MS } from "../../config/runtimeConfig.js";
import { FORMATS, isGoogleFormat } from "../../translator/formats.js";
import { PROVIDERS } from "../../config/providers.js";
import { buildRequestDetail, extractRequestConfig, extractUsageFromResponse, formatDoneLine, recordBufferedFailure } from "./requestDetail.js";
import { acceptUsageRecord } from "./streamingHandler.js";
import { CLAUDE_BLOCK, RESPONSES_ITEM } from "../../translator/schema/index.js";
import { chatTextFields } from "../../translator/concerns/responsesText.js";
import { extractReasoningText, extractResponsesReasoningText } from "../../translator/concerns/reasoning.js";
import { normalizeTypedContent } from "../../translator/concerns/typedContent.js";
import { normalizeChatDeltaFields, discardEmptyChatToolDeltas, createChatToolIdentityBuffer } from "../../utils/chatDelta.js";
import { chatToolSnapshot, createChatToolCollector } from "../../utils/chatToolCalls.js";
import { isCodeBuddy } from "../../config/codebuddy.js";
import { finishCodeBuddyChoices, isCodeBuddyNDJSON, normalizeCodeBuddyFrame } from "../../utils/codebuddyStream.js";
import { translateResponse, initState } from "../../translator/index.js";
import { openaiResponsesObjectToCompletion } from "../../translator/response/openai-responses.js";
import { openAIContentToGeminiParts } from "../../translator/concerns/googleResponseParts.js";
import { normalizeGeminiFrame } from "../../translator/concerns/googleResponse.js";
import { geminiToOpenAIResponse } from "../../translator/response/gemini-to-openai.js";
import { extractResponseError } from "../../translator/concerns/responseError.js";
import { CLAUDE_REFUSAL_ERROR, geminiFinishReason, geminiGenerationFailure, malformedGeminiCallFailure, responsesIncompleteReason, responsesMessagePhase, responsesSchemaError } from "../../translator/concerns/finishReason.js";
import { geminiUsageMetadata, hasCompleteGeminiUsage, mergeGeminiUsageMetadata } from "../../translator/concerns/usage.js";
import { decloakOpenAIChunk } from "../../utils/toolCompressor.js";
import { decloakToolNames } from "../../utils/claudeCloaking.js";
import { getResponseServiceTier, getServiceTierAccounting } from "../../providers/serviceTiers.js";

import { normalizeResponseIdentity } from "../../utils/streamHelpers.js";
import { canonicalizeUsage, filterUsageForFormat, mergeUsageSnapshot } from "../../utils/usageTracking.js";
import { toClaudeUsage } from "../../translator/concerns/usage.js";
import { createSSEParser, parseSSEEvent, streamEventPayload, consumeSSEStream, isValidStreamIndex, SSE_COMPLETION_GRACE_MS } from "../../utils/sse.js";
import { unsupportedResponseMedia } from "../../translator/concerns/responseMedia.js";
// Responses-API providers (e.g. codex) may emit SSE without content-type + use Responses output shape
const isResponsesProvider = (p) => PROVIDERS[p]?.format === FORMATS.OPENAI_RESPONSES;
import { saveRequestDetail } from "@/lib/usageDb.js";

function responseTextForLog(output) {
  const text = [];
  for (const item of output || []) {
    if (item?.type !== RESPONSES_ITEM.MESSAGE || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (part?.type === RESPONSES_ITEM.OUTPUT_TEXT && typeof part.text === "string") text.push(part.text);
    }
  }
  return text.join("") || null;
}

export function responsesJsonToClaudeMessage(response) {
  const output = Array.isArray(response?.output) ? response.output : [];
  const content = [];
  for (const item of output) {
    if (item?.type === RESPONSES_ITEM.REASONING) {
      const text = extractResponsesReasoningText(item);
      if (text) content.push({ type: CLAUDE_BLOCK.THINKING, thinking: text });
    } else if (item?.type === RESPONSES_ITEM.MESSAGE && Array.isArray(item.content)) {
      for (const part of item.content) {
        const text = part?.type === RESPONSES_ITEM.OUTPUT_TEXT ? part.text
          : part?.type === RESPONSES_ITEM.REFUSAL ? part.refusal : null;
        if (typeof text === "string" && text) content.push({ type: CLAUDE_BLOCK.TEXT, text });
      }
    } else if (item?.type === "function_call" || item?.type === "custom_tool_call") {
      let input = {};
      try { input = item.type === "custom_tool_call" ? { input: item.input ?? "" } : item.arguments ? JSON.parse(item.arguments) : {}; } catch { /* preserve an empty valid input */ }
      content.push({ type: "tool_use", id: item.call_id || item.id || `toolu_${Date.now()}_${content.length}`, name: item.name || "", input });
    }
  }
  if (content.length === 0) content.push({ type: "text", text: "" });
  return {
    id: String(response.id || `msg_${Date.now()}`).replace(/^resp_/, ""),
    type: "message",
    role: "assistant",
    model: response.model || "unknown",
    content,
    stop_reason: response.status === "incomplete" && response.incomplete_details?.reason === "max_output_tokens"
      ? "max_tokens" : response.status === "incomplete" && response.incomplete_details?.reason === "content_filter"
        ? "refusal" : content.some((item) => item.type === "tool_use") ? "tool_use" : "end_turn",
    stop_sequence: null,
    usage: filterUsageForFormat(toClaudeUsage(response.usage, "responses"), FORMATS.CLAUDE),
  };
}

export function forwardedChatChoices(sourceFormat, targetFormat, body, wireBody) {
  const n = body?.n;
  return sourceFormat === FORMATS.OPENAI && targetFormat === FORMATS.OPENAI &&
    Number.isSafeInteger(n) && n > 1 && wireBody?.n === n ? n : 0;
}

export function createSSEAggregationState(targetFormat, sourceFormat, model, requestedChoices = 0) {
  return {
    ...initState(FORMATS.OPENAI), model, targetFormat, sourceFormat: FORMATS.OPENAI, clientFormat: sourceFormat, requestedChoices,
    collectNativeResponse: (targetFormat === FORMATS.CLAUDE && sourceFormat === FORMATS.CLAUDE) ||
      (isGoogleFormat(targetFormat) && isGoogleFormat(sourceFormat)),
  };
}

function mergeToolExtraContent(previous, next) {
  if (!next || typeof next !== "object" || Array.isArray(next)) return previous;
  const merged = { ...previous };
  for (const [namespace, value] of Object.entries(next)) {
    const retained = Object.hasOwn(merged, namespace) ? merged[namespace] : undefined;
    // Provider extension fields can arrive in separate deltas. Merge only their
    // dictionaries; signatures and other opaque values remain exact values.
    const fields = retained && value && typeof retained === "object" && typeof value === "object" &&
      !Array.isArray(retained) && !Array.isArray(value) ? { ...retained, ...value } : value;
    Object.defineProperty(merged, namespace, { value: fields, enumerable: true, configurable: true, writable: true });
  }
  return merged;
}

function appendOrderedGoogleParts(entry, delta) {
  const parts = openAIContentToGeminiParts(delta);
  if (!parts.length) return;
  const retained = entry.googleParts ??= [];
  const scalar = !Array.isArray(delta.content) && parts.length === 1 && typeof parts[0].text === "string";
  const previous = retained.at(-1);
  if (scalar && entry.previousGoogleScalar && previous.thought === parts[0].thought) {
    previous.text += parts[0].text;
  } else {
    for (const part of parts) retained.push(part);
  }
  entry.previousGoogleScalar = scalar;
}

function createSSEAggregator(fallbackModel, targetFormat, translationState, provider = null) {
  const state = translationState || createSSEAggregationState(targetFormat, FORMATS.OPENAI, fallbackModel);
  const choices = new Map();
  const chatFinished = new Set();
  const requestedChoices = state.requestedChoices || 0;
  let missingChoices = requestedChoices;
  const chatToolIdentities = createChatToolIdentityBuffer();
  const collectChatTool = createChatToolCollector();
  let first = null;
  let usage = null;
  let incurredUsage = null;
  let actualServiceTier = null;
  let streamError = null;
  let terminal = false;
  let completionDeadline = null;
  let terminalGoogleUsage = null;
  let stopped = false;
  const googleClient = isGoogleFormat(state.clientFormat);
  const googleTarget = isGoogleFormat(targetFormat);
  const codeBuddy = targetFormat === FORMATS.OPENAI && isCodeBuddy(provider);
  const parserOptions = googleTarget ? { allowGoogleBatch: true } : undefined;
  const orderedClient = state.clientFormat === FORMATS.OPENAI_RESPONSES ||
    (state.clientFormat === FORMATS.CLAUDE && !state.collectNativeResponse);
  let sawChat = false;
  const fail = message => { streamError ||= { type: "stream_error", code: "stream_disconnected", message }; };
  const failIncomplete = () => {
    if (sawChat && missingChoices) {
      streamError ||= { code: "upstream_incomplete_choices",
        message: `Upstream returned ${requestedChoices - missingChoices} of ${requestedChoices} requested choices.` };
    } else fail("Upstream stream closed without a terminal event");
  };
  const append = (chunk, collectOrderedParts = false) => {
    if (chunk == null) return;
    normalizeChatDeltaFields(chunk);
    discardEmptyChatToolDeltas(chunk);
    const failure = extractResponseError(chunk);
    if (failure) { streamError ||= failure.error; return; }
    first ||= { id: chunk.id, created: chunk.created, model: chunk.model };
    actualServiceTier = getResponseServiceTier(chunk) ?? actualServiceTier;
    if (chunk.usage && (!usage || Object.keys(chunk.usage).some(field => field !== "cost"))) usage = chunk.usage;
    for (const choice of chunk.choices || []) {
      const index = choice.index ?? 0;
      if (!isValidStreamIndex(index)) throw new RangeError("Invalid upstream choice index");
      let entry = choices.get(index);
      if (!entry) {
        entry = { content: [], reasoning: [], refusal: [], details: [], images: [], tools: new Map(), finishReason: null,
          order: orderedClient ? [] : null };
        choices.set(index, entry);
      }
      const delta = choice.delta || {};
      if (codeBuddy && delta.function_call) entry.legacyFunction = true;
      // Preserve the native part order before normalizing Chat's text and reasoning fields.
      if (collectOrderedParts) appendOrderedGoogleParts(entry, delta);
      normalizeTypedContent(delta);
      const reasoning = extractReasoningText(delta);
      if (reasoning) {
        entry.reasoning.push(reasoning);
        recordOutputRun(entry.order, "reasoning_content", reasoning.length);
      }
      const { content, refusal } = chatTextFields(delta);
      if (entry.order && delta.phase) entry.pendingPhase = responsesMessagePhase(delta.phase);
      if (typeof content === "string" && content) {
        entry.content.push(content);
        recordOutputRun(entry.order, "content", content.length, entry.pendingPhase);
        entry.pendingPhase = undefined;
      }
      if (typeof refusal === "string" && refusal) {
        entry.refusal.push(refusal);
        recordOutputRun(entry.order, "refusal", refusal.length);
      }
      const details = delta.reasoning_details ?? delta.provider_specific_fields?.reasoning_details;
      if (Array.isArray(details)) entry.details.push(...details);
      if (Array.isArray(delta.images)) entry.images.push(...delta.images);
      if (googleTarget && delta.annotations?.length) entry.annotations = delta.annotations;
      if (choice.finish_reason && !responsesIncompleteReason(entry.finishReason) && !responsesSchemaError(entry.finishReason)) {
        entry.finishReason = choice.finish_reason;
      }
      if (choice.native_finish_reason) entry.nativeFinishReason = choice.native_finish_reason;
      if (choice.error || delta.error || ["network_error", "error", "server_error", "timeout"].includes(choice.native_finish_reason || choice.finish_reason)) fail("Upstream generation failed");
      for (const call of delta.tool_calls || []) {
        if (!isValidStreamIndex(call.index ?? 0)) throw new RangeError("Invalid upstream tool index");
        if (entry.order && !entry.tools.has(call.index ?? 0)) recordOutputRun(entry.order, "tool_calls", 1);
        const tool = collectChatTool(entry.tools, call);
        if (tool.invalid) throw new TypeError("Invalid upstream tool call");
        tool.extraContent = mergeToolExtraContent(tool.extraContent, call.extra_content);
      }
    }
  };
  return {
    event(event) {
      if (stopped) return false;
      const payload = event.data.trim();
      if (!payload) return true;
      if (payload === "[DONE]") {
        stopped = true;
        if (!terminal && codeBuddy && !chatToolIdentities.hasPending()) {
          terminal = finishCodeBuddyChoices(choices, requestedChoices, state.clientFormat);
        }
        if (!terminal) failIncomplete();
        return false;
      }
      const value = parseSSEEvent(event, parserOptions);
      if (codeBuddy) return this.frame(normalizeCodeBuddyFrame(streamEventPayload(event, value)), event.event);
      const batch = googleTarget && googleResponseBatch(value);
      return batch ? this.batch(batch) : this.frame(streamEventPayload(event, value), event.event);
    },
    batch(frames) {
      for (const [index, frame] of frames.entries()) {
        if (!frame || typeof frame !== "object" || Array.isArray(frame)) {
          fail("Invalid upstream generation batch");
          return false;
        }
        if (!this.frame(frame, null, index + 1 < frames.length)) return false;
      }
      return true;
    },
    frame(chunk, eventName, moreInBatch = false) {
      if (googleTarget) chunk = normalizeGeminiFrame(chunk);
      const type = chunk.type || eventName;
      const parsed = !chunk.type && type && targetFormat !== FORMATS.OPENAI ? { ...chunk, type } : chunk;
      const usageFrame = googleTarget && parsed.data && typeof parsed.data === "object" ? parsed.data : parsed;
      incurredUsage = mergeUsageSnapshot(incurredUsage, usageFrame);
      actualServiceTier = getResponseServiceTier(parsed, type, provider) ?? actualServiceTier;
      const failure = extractResponseError(parsed, provider) || (googleTarget && geminiGenerationFailure(parsed, provider))
        || unsupportedResponseMedia(targetFormat, state.clientFormat || FORMATS.OPENAI, parsed);
      if (failure) {
        // A wrapped terminal can repeat placeholder zeros after a measured
        // Google snapshot. The merged attempt takes precedence over that frame.
        usage = googleTarget ? canonicalizeUsage(incurredUsage) || failure.usage || usage
          : failure.usage || canonicalizeUsage(incurredUsage) || usage;
        // The error body alone cannot reconstruct a typed transport status,
        // reset hint or access decision after crossing the Chat pivot.
        state.aggregationFailure = failure;
        streamError = failure.error;
        stopped = true;
        return false;
      }
      const isChat = Array.isArray(parsed.choices);
      const nativeTerminal = !isChat && (targetFormat === FORMATS.CLAUDE ? type === "message_stop"
        : targetFormat === FORMATS.OLLAMA ? parsed.done === true
          : (parsed.candidates || parsed.response?.candidates)?.some(geminiFinishReason));
      if (isChat) {
        sawChat = true;
        normalizeChatDeltaFields(parsed);
        discardEmptyChatToolDeltas(parsed);
        for (const choice of parsed.choices) {
          const index = choice.index ?? 0;
          if (!choice.finish_reason || chatFinished.has(index)) continue;
          chatFinished.add(index);
          if (index < requestedChoices) missingChoices--;
        }
        if (parsed.choices.some(choice => ["network_error", "error", "server_error", "timeout"].includes(choice.native_finish_reason || choice.finish_reason))) append(parsed);
        else for (const converted of chatToolIdentities.process(parsed)) append(converted, googleClient);
      } else if (googleTarget) {
        // Native Google clients must not hit Chat's unsupported-media guard.
        // Their actual output is retained in state.nativeResponse.
        try {
          const converted = geminiToOpenAIResponse(parsed, state);
          if (Array.isArray(converted)) for (const item of converted) append(item);
          else append(converted);
        } catch (error) {
          if (error.code !== "malformed_function_call") throw error;
          state.aggregationFailure = malformedGeminiCallFailure();
          streamError = state.aggregationFailure.error;
          stopped = true;
          return false;
        }
      } else for (const converted of translateResponse(targetFormat, FORMATS.OPENAI, parsed, state) || []) append(converted);
      // Every observed choice gets a map entry, including a withheld tool finish.
      // Do not start trailer grace before a slower, not-yet-seen choice arrives.
      if (isChat) terminal = !missingChoices && choices.size > 0 && choices.size === chatFinished.size;
      else if (nativeTerminal && !state.geminiOpenCandidates?.size) terminal = true;
      if (streamError) { stopped = true; return false; }
      // Google can follow the final candidate with a separate usage frame.
      // A terminal candidate is enough to complete, but allow that accounting
      // trailer to arrive within the same bounded grace used for Chat usage.
      if (terminal && googleTarget) {
        terminalGoogleUsage = mergeGeminiUsageMetadata(terminalGoogleUsage, geminiUsageMetadata(parsed.response || parsed));
      }
      if (!moreInBatch && ((nativeTerminal && !googleTarget) || hasCompleteGeminiUsage(terminalGoogleUsage))) {
        stopped = true;
        return false;
      }
      if (terminal) completionDeadline ??= Date.now() + SSE_COMPLETION_GRACE_MS;
      else completionDeadline = null;
      return true;
    },
    deadline: () => completionDeadline,
    snapshot() {
      const observedUsage = canonicalizeUsage(incurredUsage) || usage;
      return { ...(observedUsage ? { usage: observedUsage } : {}), ...(actualServiceTier ? { service_tier: actualServiceTier } : {}) };
    },
    result() {
      if (terminal && !streamError) for (const chunk of chatToolIdentities.flushCompleted()) append(chunk, googleClient);
      if (!streamError && targetFormat !== FORMATS.OPENAI) for (const chunk of translateResponse(targetFormat, FORMATS.OPENAI, null, state) || []) append(chunk);
      if (!terminal && !streamError) failIncomplete();
      if (streamError) return {
        error: streamError,
        ...((usage || incurredUsage) ? { usage: usage || incurredUsage } : {}),
        ...(actualServiceTier ? { service_tier: actualServiceTier } : {}),
      };
      if (!first) return null;
      if (usage && sawChat) {
        usage = { ...usage };
        // A Chat trailer can carry output counts separately from input counts.
        if (usage.prompt_tokens === undefined && usage.input_tokens === undefined &&
          incurredUsage?.prompt_tokens !== undefined && incurredUsage.estimated !== true) {
          usage.prompt_tokens = incurredUsage.prompt_tokens;
          if (incurredUsage.prompt_tokens_details) usage.prompt_tokens_details ??= incurredUsage.prompt_tokens_details;
          if (usage.total_tokens === undefined && Number.isSafeInteger(usage.prompt_tokens) && Number.isSafeInteger(usage.completion_tokens)) {
            const total = usage.prompt_tokens + usage.completion_tokens;
            if (Number.isSafeInteger(total) && usage.prompt_tokens >= 0 && usage.completion_tokens >= 0) usage.total_tokens = total;
          }
        }
        if (incurredUsage?.cost !== undefined) usage.cost = incurredUsage.cost;
        else delete usage.cost;
      }
      const orderedChoices = [...choices.entries()].sort((a, b) => a[0] - b[0]);
      if (googleClient && sawChat) state.googleChatParts = orderedChoices[0]?.[1].googleParts || [];
      const completion = {
        id: first.id || `chatcmpl-${Date.now()}`, object: "chat.completion",
        created: googleClient ? first.created : first.created ?? Math.floor(Date.now() / 1000), model: first.model || fallbackModel || "unknown",
        choices: orderedChoices.map(([index, entry]) => ({ index, finish_reason: entry.finishReason,
          ...(entry.nativeFinishReason ? { native_finish_reason: entry.nativeFinishReason } : {}),
          message: { role: "assistant", content: entry.content.join("") || (entry.tools.size ? null : ""),
            ...(entry.refusal.length ? { refusal: entry.refusal.join("") } : {}), ...(entry.reasoning.length ? { reasoning_content: entry.reasoning.join("") } : {}),
            ...(entry.details.length ? { reasoning_details: entry.details } : {}), ...(entry.images.length ? { images: entry.images } : {}),
            ...(entry.annotations ? { annotations: entry.annotations } : {}),
            ...(entry.order ? { [OUTPUT_ORDER]: entry.order } : {}),
            ...(entry.tools.size ? { tool_calls: entry.order ? Array.from(entry.tools.values(), chatToolSnapshot)
              : [...entry.tools.entries()].sort((a, b) => a[0] - b[0]).map(([, tool]) => chatToolSnapshot(tool)) } : {}),
          },
        })), ...(usage ? { usage } : {}), ...(actualServiceTier ? { service_tier: actualServiceTier } : {}),
      };
      if (state[CLAUDE_REFUSAL_ERROR]) completion[CLAUDE_REFUSAL_ERROR] = state[CLAUDE_REFUSAL_ERROR];
      // The handlers convert their intermediate once, after restoring names.
      // Standalone callers receive the finished Chat response here.
      return translationState ? completion : openAICompletionToClient(completion, FORMATS.OPENAI);
    },
  };

}

export function googleResponseBatch(value) {
  return Array.isArray(value) ? value : Array.isArray(value?.data) ? value.data : null;
}

// A Google RPC batch can contain a failure *after* a candidate that appears
// terminal. Consume the entire batch in order without serializing it to SSE.
export function aggregateGoogleBatch(frames, model, state, provider) {
  const aggregate = createSSEAggregator(model, state.targetFormat, state, provider);
  aggregate.batch(frames);
  const result = aggregate.result();
  state.accountingUsage = aggregate.snapshot().usage;
  return result;
}

export function parseSSEToOpenAIResponse(rawSSE, fallbackModel, targetFormat = FORMATS.OPENAI, translationState = null) {
  const aggregate = createSSEAggregator(fallbackModel, targetFormat, translationState);
  const parser = createSSEParser({ mode: targetFormat === FORMATS.OLLAMA ? "ndjson" : "sse", allowIndentedData: isGoogleFormat(targetFormat) });
  try {
    let stopped = false;
    for (const event of parser.feed(String(rawSSE || ""))) if (aggregate.event(event) === false) { stopped = true; break; }
    if (!stopped) for (const event of parser.end()) if (aggregate.event(event) === false) break;
    return aggregate.result();
  } catch { return { error: { type: "stream_error", code: "invalid_stream", message: "Invalid upstream stream event" } }; }
  finally { parser.reset(); }
}

export async function convertSSEToOpenAIResponse(stream, fallbackModel, targetFormat = FORMATS.OPENAI, translationState = null, { signal, onAbort, onActivity, provider, ndjson = false } = {}) {
  const aggregate = createSSEAggregator(fallbackModel, targetFormat, translationState, provider);
  try {
    await consumeSSEStream(stream, event => aggregate.event(event), {
      mode: targetFormat === FORMATS.OLLAMA || (ndjson && targetFormat === FORMATS.OPENAI && isCodeBuddy(provider)) ? "ndjson" : "sse", allowIndentedData: isGoogleFormat(targetFormat),
      signal, onActivity, deadline: aggregate.deadline, idleTimeoutMs: PROVIDERS[provider]?.stallTimeoutMs || STREAM_STALL_TIMEOUT_MS,
    });
    const result = aggregate.result();
    // An endpoint projection can omit fields or use a different cache
    // convention. Keep the measured attempt independent of client output.
    if (translationState) translationState.accountingUsage = aggregate.snapshot().usage;
    return result;
  } catch (error) {
    if (signal?.aborted) {
      await onAbort?.(aggregate.snapshot());
      throw signal.reason || error;
    }
    return { error: { type: "stream_error", code: error?.code === "stream_stall_timeout" ? "stream_stall_timeout" : "invalid_stream", message: error?.code === "stream_stall_timeout" ? error.message : "Invalid upstream stream event" }, ...aggregate.snapshot() };
  }
}

/**
 * Handle case: provider forced streaming but client wants JSON.
 * Supports both Codex/Responses API SSE and standard Chat Completions SSE.
 */
export async function handleForcedSSEToJson({ providerResponse, sourceFormat, provider, targetFormat = isResponsesProvider(provider) ? FORMATS.OPENAI_RESPONSES : FORMATS.OPENAI, model, body, stream, translatedBody, finalBody, requestStartTime, connectionId, apiKey, clientRawRequest, onRequestSuccess, toolNameMap, customToolNames, onActivity, appendLog, reqTag, log, serviceTier, signal, usageEventId = crypto.randomUUID(), usageTimestamp = new Date().toISOString() }) {
  const contentType = (providerResponse.headers.get("content-type") || "").toLowerCase();
  const isSSE = contentType.includes("text/event-stream") || (contentType === "" && isResponsesProvider(provider)) || (targetFormat === FORMATS.OLLAMA && contentType.includes("application/x-ndjson"));
  const ndjson = isCodeBuddyNDJSON(provider, targetFormat, contentType);
  if (!isSSE && !ndjson) return null; // not handled here

  customToolNames = restoredCustomNames(customToolNames, toolNameMap);

  const ctx = {
    provider, model, connectionId, serviceTier,
    request: extractRequestConfig(body, stream),
    providerRequest: finalBody || translatedBody || null
  };
  const persist = (tokens, status, accounting) => acceptUsageRecord({ provider, model, tokens, connectionId, apiKey, eventId: usageEventId, timestamp: usageTimestamp, endpoint: clientRawRequest?.endpoint, status, silent: true, serviceTier: accounting });
  const onAbort = snapshot => persist(extractUsageFromResponse(snapshot), "aborted", getServiceTierAccounting(provider, serviceTier || { requestedServiceTier: body?.service_tier }, snapshot));

  // Codex/Responses API SSE path
  // Branch on the UPSTREAM format (targetFormat = format we spoke to the provider in),
  // not the client format: a Responses-API client behind a chat-native forced-streaming
  // provider still receives chat SSE chunks, which must go through the standard path.
  if (targetFormat === FORMATS.OPENAI_RESPONSES || targetFormat === FORMATS.CODEX) {
    try {
      const jsonResponse = decloakOpenAIChunk(await convertResponsesStreamToJson(providerResponse.body, { signal, onAbort, onActivity, provider }), toolNameMap);
      const usage = jsonResponse.usage || {};
      const recordedUsage = extractUsageFromResponse(jsonResponse);
      ctx.serviceTier = getServiceTierAccounting(provider, serviceTier || { requestedServiceTier: body?.service_tier }, jsonResponse);
      const refusal = normalizeResponsesRefusal(jsonResponse);
      const nativeFailure = (!refusal && extractResponseError(jsonResponse, provider)) || unsupportedResponseMedia(targetFormat, sourceFormat, jsonResponse);
      let failure = outputBudgetError(jsonResponse, sourceFormat, body)
        || (nativeFailure ? createErrorResult(
          nativeFailure.status,
          nativeFailure.error.message || "Upstream Responses stream failed",
          nativeFailure.resetsAtMs, bufferedFailureDiagnostics(nativeFailure, recordedUsage)
        ) : null);
      const chat = failure || sourceFormat === FORMATS.OPENAI_RESPONSES || sourceFormat === FORMATS.CLAUDE
        ? null : openaiResponsesObjectToCompletion(jsonResponse, sourceFormat);
      let googleResponse;
      if (chat && isGoogleFormat(sourceFormat)) {
        chat.model ||= model;
        try { googleResponse = openAICompletionToClient(chat, sourceFormat, customToolNames); }
        catch (error) {
          if (error.code !== "malformed_function_call") throw error;
          const malformed = malformedGeminiCallFailure();
          failure = createErrorResult(malformed.status, malformed.error.message, null,
            bufferedFailureDiagnostics(malformed, recordedUsage));
        }
      }
      await persist(recordedUsage, failure ? "error" : "ok", ctx.serviceTier);
      if (failure) {
        appendLog({ tokens: recordedUsage, status: `FAILED ${failure.response.status}` });
        return recordBufferedFailure(ctx, failure, recordedUsage, requestStartTime, clientRawRequest?.endpoint);
      }
      if (onRequestSuccess) await onRequestSuccess();
      appendLog({ tokens: recordedUsage, status: "200 OK" });
      if (log?.line) log.line(reqTag, "📊", formatDoneLine({ usage, latency: { total: Date.now() - requestStartTime } }));

      const textContent = chat ? chat.choices[0].message.content : responseTextForLog(jsonResponse.output);
      const totalLatency = Date.now() - requestStartTime;

      saveRequestDetail(buildRequestDetail({
        ...ctx,
        latency: { ttft: totalLatency, total: totalLatency },
        tokens: recordedUsage,
        response: { content: textContent, thinking: null, finish_reason: jsonResponse.status || "unknown" },
        status: "success"
      }, { endpoint: clientRawRequest?.endpoint || null })).catch(() => {});

      // Client is Responses API → return as-is
      if (sourceFormat === FORMATS.OPENAI_RESPONSES) {
        normalizeResponseIdentity(jsonResponse, clientRawRequest?.body?.model);
        return { success: true, response: new Response(JSON.stringify(jsonResponse), { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }) };
      }

      if (sourceFormat === FORMATS.CLAUDE) {
        const message = responsesJsonToClaudeMessage(jsonResponse);
        normalizeResponseIdentity(message, clientRawRequest?.body?.model);
        return { success: true, response: new Response(JSON.stringify(message), { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }) };
      }

      // Use the same item/part projection as true JSON, including earlier
      // messages, refusal text and all reasoning summaries.
      chat.model ||= model;
      const finalResp = googleResponse || openAICompletionToClient(chat, sourceFormat, customToolNames);
      normalizeResponseIdentity(finalResp, clientRawRequest?.body?.model);

      return { success: true, response: new Response(JSON.stringify(finalResp), { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }) };
    } catch (err) {
      if (err?.code === "usage_acceptance_failed") return createErrorResult(503, err.message, null, { code: err.code });
      if (signal?.aborted) throw signal.reason || err;
      console.error("[ChatCore] Responses API SSE→JSON failed");
      return createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Failed to convert streaming response to JSON", null, { noReplay: true });
    }
  }

  // Standard Chat Completions SSE path
  try {
    const requestedChoices = forwardedChatChoices(sourceFormat, targetFormat, body, ctx.providerRequest || body);
    const aggregationState = createSSEAggregationState(targetFormat, sourceFormat, model, requestedChoices);
    aggregationState.toolNameMap = toolNameMap;
    const parsed = decloakOpenAIChunk(await convertSSEToOpenAIResponse(providerResponse.body, model, targetFormat, aggregationState, { signal, onAbort, onActivity, provider, ndjson }), toolNameMap);
    if (!parsed) return createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Invalid SSE response for non-streaming request");
    const usage = aggregationState.accountingUsage || extractUsageFromResponse(parsed);
    ctx.serviceTier = getServiceTierAccounting(provider, serviceTier || { requestedServiceTier: body?.service_tier }, parsed);
    const failed = async result => {
      await persist(usage, "error", ctx.serviceTier);
      appendLog({ tokens: usage, status: `FAILED ${result.status}` });
      return recordBufferedFailure(ctx, result, usage, requestStartTime, clientRawRequest?.endpoint);
    };
    const failure = aggregationState.aggregationFailure || extractResponseError(parsed, provider);
    if (failure) return await failed(failure.claudeAccessFailure ? createClaudeAccessError(failure.claudeAccessFailure)
      : createErrorResult(failure.status, failure.error.message || "Upstream SSE stream failed", failure.resetsAtMs,
        bufferedFailureDiagnostics(failure, usage)));
    const budgetError = outputBudgetError(aggregationState.nativeResponse || parsed, sourceFormat, body, aggregationState.googleChatParts);
    if (budgetError) return await failed(budgetError);
    const emptyError = emptyNonfinalCompletionError(parsed, usage);
    if (emptyError) return await failed(emptyError);
    let googleResponse;
    if (isGoogleFormat(sourceFormat)) {
      try {
        googleResponse = aggregationState.nativeResponse
          ? nativeGeminiResponseToClient(decloakOpenAIChunk(aggregationState.nativeResponse, toolNameMap), sourceFormat)
          : openAICompletionToClient(parsed, sourceFormat, customToolNames, aggregationState.googleChatParts);
      } catch (error) {
        if (error.code !== "malformed_function_call") throw error;
        const failure = malformedGeminiCallFailure();
        return await failed(createErrorResult(failure.status, failure.error.message, null, bufferedFailureDiagnostics(failure, usage)));
      }
    }
    const schemaFailure = sourceFormat === FORMATS.OPENAI_RESPONSES &&
      responsesSchemaError(parsed.choices?.[0]?.finish_reason);
    await persist(usage, schemaFailure ? "error" : "ok", ctx.serviceTier);
    if (!schemaFailure && onRequestSuccess) await onRequestSuccess();
    appendLog({ tokens: usage, status: schemaFailure ? "FAILED schema_enforcement_failed" : "200 OK" });
    if (log?.line) log.line(reqTag, "📊", formatDoneLine({ usage, latency: { total: Date.now() - requestStartTime } }));

    const totalLatency = Date.now() - requestStartTime;
    saveRequestDetail(buildRequestDetail({
      ...ctx,
      latency: { ttft: totalLatency, total: totalLatency },
      tokens: usage,
      response: {
        content: parsed.choices?.[0]?.message?.content || null,
        thinking: parsed.choices?.[0]?.message?.reasoning_content || null,
        finish_reason: parsed.choices?.[0]?.finish_reason || "unknown"
      },
      status: schemaFailure ? "failed" : "success"
    }, { endpoint: clientRawRequest?.endpoint || null })).catch(() => {});

    // Keep the native client projection. The storage snapshot is inclusive
    // and must not overwrite a Messages or Gemini reply's usage fields.

    // A Responses-format client (e.g. Codex) forced this provider to stream,
    // but wants JSON back. parseSSEToOpenAIResponse yields a Chat Completions
    // body; share the native JSON conversion so terminal semantics agree.
    const finalBody = googleResponse || (aggregationState.nativeResponse
      ? decloakToolNames(aggregationState.nativeResponse, toolNameMap)
      : openAICompletionToClient(parsed, sourceFormat, customToolNames, aggregationState.googleChatParts));
    normalizeResponseIdentity(finalBody, clientRawRequest?.body?.model);

    return { success: true, response: new Response(JSON.stringify(finalBody), { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }) };
  } catch (err) {
    if (err?.code === "usage_acceptance_failed") return createErrorResult(503, err.message, null, { code: err.code });
    if (signal?.aborted) throw signal.reason || err;
    console.error("[ChatCore] Chat Completions SSE→JSON failed");
    return createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Failed to convert streaming response to JSON", null, { noReplay: true });
  }
}
