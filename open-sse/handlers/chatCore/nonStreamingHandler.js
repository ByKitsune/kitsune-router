import { restoredCustomNames } from "../../translator/concerns/responsesNamespaces.js";
import { compactionFailure, hasCompactionTrigger } from "../../services/compact.js";
import { bufferedFailureDiagnostics, outputBudgetError, emptyNonfinalCompletionError, openAICompletionToClient, nativeGeminiResponseToClient, normalizeResponsesRefusal, OUTPUT_ORDER, recordOutputRun } from "./jsonCompletionOutcome.js";
export { isTruncatedEmptyCompletion } from "./jsonCompletionOutcome.js";
import { FORMATS, isGoogleFormat } from "../../translator/formats.js";
import { needsTranslation } from "../../translator/index.js";
import { ollamaBodyToOpenAI, ollamaJsonFailure } from "../../translator/response/ollama-to-openai.js";
import { validClaudeToolIdentity } from "../../translator/response/claude-to-openai.js";
import { invalidClaudeTool } from "../../translator/response/openai-to-claude.js";
import { geminiUsageMetadata, toOpenAIUsage } from "../../translator/concerns/usage.js";
import { googleCreationTime, googleThoughtSignature, normalizeGeminiFrame } from "../../translator/concerns/googleResponse.js";
import { geminiAnnotations } from "../../translator/concerns/googleGrounding.js";
import { assembleGeminiCalls } from "../../translator/concerns/googleFunctionCalls.js";
import { canonicalizeUsage, filterUsageForFormat } from "../../utils/usageTracking.js";
import { completeErrorFraming, createClaudeAccessError, createErrorResult } from "../../utils/error.js";
import { HTTP_STATUS, UPSTREAM_JSON_MAX_BYTES, UPSTREAM_JSON_TIMEOUT_MS } from "../../config/runtimeConfig.js";
import { createUtf8Text } from "../../utils/utf8Text.js";
import { mediaBodyChunks } from "../../utils/mediaBody.js";
import { aggregateGoogleBatch, convertSSEToOpenAIResponse, createSSEAggregationState, forwardedChatChoices, googleResponseBatch, responsesJsonToClaudeMessage } from "./sseToJsonHandler.js";
import { acceptUsageRecord } from "./streamingHandler.js";
import { unsupportedResponseMedia } from "../../translator/concerns/responseMedia.js";
import { convertResponsesStreamToJson } from "../../transformer/streamToJsonConverter.js";
import { grokCliBudgetStop, grokCliCompletionFailure, grokCliContext, normalizeGrokCliError } from "../../translator/response/grok-cli.js";
import { openaiResponsesObjectToCompletion } from "../../translator/response/openai-responses.js";
import { buildRequestDetail, extractRequestConfig, extractUsageFromResponse, formatDoneLine, recordBufferedFailure } from "./requestDetail.js";
import { saveRequestDetail } from "@/lib/usageDb.js";
import { decloakToolNames } from "../../utils/claudeCloaking.js";
import { decloakOpenAIChunk } from "../../utils/toolCompressor.js";
import { claimGeminiToolCallId, geminiFunctionCall, reserveGeminiToolCallIds } from "../../translator/concerns/geminiToolIds.js";
import { extractReasoningText } from "../../translator/concerns/reasoning.js";
import { normalizeTypedContent } from "../../translator/concerns/typedContent.js";
import { normalizeMediaPart } from "../../translator/concerns/multimodal.js";
import { CLAUDE_REFUSAL_ERROR, claudeRefusalError, geminiFinishReason, geminiGenerationFailure, malformedFunctionCallFailure, responsesSchemaError, toOpenAIFinish } from "../../translator/concerns/finishReason.js";
import { CLAUDE_BLOCK, CLAUDE_STOP, OPENAI_FINISH, ROLE } from "../../translator/schema/index.js";
import { chatChoiceFailure, extractResponseError } from "../../translator/concerns/responseError.js";
import { getServiceTierAccounting } from "../../providers/serviceTiers.js";

import { normalizeResponseIdentity } from "../../utils/streamHelpers.js";
import { isCodeBuddy } from "../../config/codebuddy.js";
import { isCodeBuddyNDJSON, normalizeCodeBuddyFrame } from "../../utils/codebuddyStream.js";
import { acceptsChatEnvelope, unwrapChatEnvelope } from "../../utils/compatibleChat.js";

function convertGeminiParts(parts = [], order) {
  const text = [];
  const reasoning = [];
  const toolCalls = [];
  const reservedIds = reserveGeminiToolCallIds(parts);
  const usedIds = new Set();
  for (const part of parts || []) {
    if (part.thought === true && typeof part.text === "string" && part.text) {
      reasoning.push(part.text);
      recordOutputRun(order, "reasoning_content", part.text.length);
    } else if (typeof part.text === "string") {
      const value = part.text;
      text.push(value);
      recordOutputRun(order, "content", value.length);
    }
    const call = geminiFunctionCall(part);
    if (call) {
      recordOutputRun(order, "tool_calls", 1);
      // The provider's signature belongs only to the associated Part.
      const signature = googleThoughtSignature(part);
      const id = claimGeminiToolCallId(call.name, toolCalls.length, signature, call.id, usedIds, reservedIds);
      toolCalls.push({ id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) } });
    }
  }
  return { text: text.join(""), reasoning: reasoning.join(""), toolCalls };
}

export const __test__ = { convertGeminiParts };

function convertGeminiChoice(candidate, position, sourceFormat) {
  const parts = candidate.content?.parts || [];
  const order = sourceFormat === FORMATS.OPENAI_RESPONSES || sourceFormat === FORMATS.CLAUDE ? [] : null;
  const { text, reasoning, toolCalls } = convertGeminiParts(parts, order);
  const message = { role: ROLE.ASSISTANT };
  if (order) message[OUTPUT_ORDER] = order;
  if (text || !toolCalls.length) message.content = text;
  if (reasoning) message.reasoning_content = reasoning;
  if (toolCalls.length) message.tool_calls = toolCalls;
  for (const part of parts) {
    if (!part.inlineData) continue;
    const image = normalizeMediaPart(part);
    if (!image?.image_url) continue;
    const images = message.images ??= [];
    image.index = images.length;
    if (part.thoughtSignature) image.extra_content = { google: { thought_signature: part.thoughtSignature } };
    images.push(image);
  }
  if (candidate.groundingMetadata && text && sourceFormat !== FORMATS.CLAUDE) {
    const annotations = geminiAnnotations(candidate.groundingMetadata,
      parts.map(part => part.thought || typeof part.text !== "string" ? "" : part.text));
    if (annotations.length) message.annotations = annotations;
  }
  const terminal = geminiFinishReason(candidate);
  let reason = terminal ? toOpenAIFinish(terminal, FORMATS.GEMINI) : null;
  if (reason === OPENAI_FINISH.STOP && toolCalls.length) reason = OPENAI_FINISH.TOOL_CALLS;
  return { index: candidate.index ?? position, message, finish_reason: reason };
}


/**
 * Translate non-streaming response body from provider format → OpenAI format.
 */
export function translateNonStreamingResponse(responseBody, targetFormat, sourceFormat, customToolNames = null, googleChatParts = null) {
  // The actual body shape is authoritative, including gateways which answer
  // Chat JSON after accepting a provider-native request.
  if (Array.isArray(responseBody?.choices)) {
    if (!isGoogleFormat(sourceFormat)) {
      for (const choice of responseBody.choices) normalizeTypedContent(choice?.message);
    }
    return openAICompletionToClient(responseBody, sourceFormat, customToolNames, googleChatParts);
  }
  if (isGoogleFormat(targetFormat)) responseBody = normalizeGeminiFrame(responseBody);
  if (isGoogleFormat(sourceFormat) &&
      (responseBody?.candidates || responseBody?.response?.candidates)) {
    return nativeGeminiResponseToClient(responseBody, sourceFormat);
  }
  if (targetFormat === sourceFormat) return responseBody;
  if (targetFormat === FORMATS.OPENAI_RESPONSES && responseBody?.object === "response") {
    if (sourceFormat === FORMATS.CLAUDE) return responsesJsonToClaudeMessage(responseBody);
    return openAICompletionToClient(openaiResponsesObjectToCompletion(responseBody, sourceFormat), sourceFormat, customToolNames);
  }
  if (targetFormat === FORMATS.OPENAI) return responseBody;

  // Gemini / Antigravity
  if (isGoogleFormat(targetFormat)) {
    const response = responseBody.response || responseBody;
    if (!response?.candidates?.[0]) return responseBody;
    const primary = response.candidates.find(candidate => candidate.index === 0) || response.candidates[0];
    const usage = toOpenAIUsage(geminiUsageMetadata(response), "gemini");
    const result = {
      id: `chatcmpl-${response.responseId || crypto.randomUUID()}`,
      object: "chat.completion",
      created: googleCreationTime(response.createTime),
      model: response.modelVersion || FORMATS.GEMINI,
      choices: sourceFormat === FORMATS.OPENAI
        ? response.candidates.map((candidate, index) => convertGeminiChoice(candidate, index, sourceFormat))
        : [convertGeminiChoice(primary, 0, sourceFormat)],
      ...(usage ? { usage } : {}),
    };
    return openAICompletionToClient(result, sourceFormat, customToolNames);
  }

  // Claude
  if (targetFormat === FORMATS.CLAUDE) {
    // Always translate a Claude-format body to OpenAI, even if `content` is
    // missing/null (e.g. M3 with max_tokens:1 spends the budget on thinking
    // and returns `content: null`). Returning the raw body would leave the
    // OpenAI client without a `choices` array and surface as a UI test error.
    if (responseBody.content && !Array.isArray(responseBody.content)) return responseBody;

    const textParts = [], thinkingParts = [], toolCalls = [];
    const order = sourceFormat === FORMATS.OPENAI_RESPONSES ? [] : null;
    let toolIds;

    for (const block of (responseBody.content || [])) {
      if (block.type === CLAUDE_BLOCK.TEXT) {
        // Strip markdown code block markers (e.g. kimi wraps JSON in ```json...```)
        const raw = block.text ?? "";
        const text = raw.replace(/^\s*```\s*json\s*\n?/i, "").replace(/\n?\s*```\s*$/i, "");
        textParts.push(text);
        recordOutputRun(order, "content", text.length);
      } else if (block.type === CLAUDE_BLOCK.THINKING && typeof block.thinking === "string") {
        thinkingParts.push(block.thinking);
        recordOutputRun(order, "reasoning_content", block.thinking.length);
      } else if (block.type === CLAUDE_BLOCK.TOOL_USE) {
        if (!validClaudeToolIdentity(block, toolIds ??= new Set()) || !block.input ||
            typeof block.input !== "object" || Array.isArray(block.input)) {
          if ([CLAUDE_STOP.MAX_TOKENS, CLAUDE_STOP.CONTEXT_LIMIT, CLAUDE_STOP.REFUSAL].includes(responseBody.stop_reason)) continue;
          invalidClaudeTool();
        }
        recordOutputRun(order, "tool_calls", 1);
        toolCalls.push({ id: block.id, type: "function", function: { name: block.name, arguments: JSON.stringify(block.input) } });
      }
    }

    const message = { role: "assistant" };
    if (order) message[OUTPUT_ORDER] = order;
    const textContent = textParts.join("");
    const thinkingContent = thinkingParts.join("");
    if (textContent) message.content = textContent;
    if (thinkingContent) message.reasoning_content = thinkingContent;
    if (toolCalls.length > 0) message.tool_calls = toolCalls;
    if (!message.content && !message.tool_calls) message.content = "";

    const finishReason = sourceFormat === FORMATS.OPENAI_RESPONSES && responseBody.stop_reason === CLAUDE_STOP.PAUSE_TURN
      ? CLAUDE_STOP.PAUSE_TURN : toOpenAIFinish(responseBody.stop_reason || CLAUDE_STOP.END_TURN, FORMATS.CLAUDE);

    const result = {
      id: `chatcmpl-${responseBody.id || Date.now()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: responseBody.model || "claude",
      choices: [{ index: 0, message, finish_reason: finishReason }]
    };

    if (responseBody.usage) {
      result.usage = toOpenAIUsage(responseBody.usage, "claude");
    }
    if (sourceFormat === FORMATS.OPENAI && responseBody.safeguard_results != null) {
      result.safeguard_results = responseBody.safeguard_results;
    }
    if (sourceFormat === FORMATS.OPENAI_RESPONSES) result[CLAUDE_REFUSAL_ERROR] = claudeRefusalError(responseBody);
    return openAICompletionToClient(result, sourceFormat, customToolNames);
  }

  // Ollama
  if (targetFormat === FORMATS.OLLAMA) {
    const result = ollamaBodyToOpenAI(responseBody);
    return openAICompletionToClient(result, sourceFormat, customToolNames);
  }

  return responseBody;
}

export async function handleNonStreamingResponse({ providerResponse, provider, model, sourceFormat, targetFormat, body, stream, translatedBody, finalBody, requestStartTime, connectionId, apiKey, clientRawRequest, onRequestSuccess, reqLogger, toolNameMap, customToolNames, onActivity, appendLog, pxpipe, reqTag, log, serviceTier, signal, usageEventId = crypto.randomUUID(), usageTimestamp = new Date().toISOString() }) {
  const contentType = (providerResponse.headers.get("content-type") || "").toLowerCase();
  let responseBody;
  let googleChatParts = null;
  let accountingUsage;
  let aggregatedFailure;
  const requestedChoices = forwardedChatChoices(sourceFormat, targetFormat, body, finalBody || translatedBody || body);

  const ndjson = isCodeBuddyNDJSON(provider, targetFormat, contentType);
  if (ndjson || contentType.includes("text/event-stream") || (targetFormat === FORMATS.OLLAMA && contentType.includes("application/x-ndjson"))) {
    const onAbort = snapshot => acceptUsageRecord({ provider, model, tokens: extractUsageFromResponse(snapshot), connectionId, apiKey, eventId: usageEventId, timestamp: usageTimestamp, endpoint: clientRawRequest?.endpoint, status: "aborted", silent: true, serviceTier: getServiceTierAccounting(provider, serviceTier || { requestedServiceTier: body?.service_tier }, snapshot) });
    try {
      if (targetFormat === FORMATS.OPENAI_RESPONSES) {
        responseBody = await convertResponsesStreamToJson(providerResponse.body, { signal, onAbort, onActivity, provider });
      } else {
        const aggregationState = createSSEAggregationState(targetFormat, sourceFormat, model, requestedChoices);
        const parsed = await convertSSEToOpenAIResponse(providerResponse.body, model, targetFormat, aggregationState, { signal, onAbort, onActivity, provider, ndjson });
        if (!parsed) {
          appendLog({ status: `FAILED ${HTTP_STATUS.BAD_GATEWAY}` });
          return createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Invalid SSE response for non-streaming request", null,
            { code: "invalid_stream", noReplay: true });
        }
        responseBody = parsed.error ? parsed : aggregationState.nativeResponse || parsed;
        accountingUsage = aggregationState.accountingUsage;
        aggregatedFailure = aggregationState.aggregationFailure;
        googleChatParts = aggregationState.googleChatParts;
      }
    } catch (error) {
      if (error?.code === "usage_acceptance_failed") return createErrorResult(503, error.message, null, { code: error.code });
      throw error;
    }
  } else {
    try {
      const text = createUtf8Text(16 * 1024, Number(providerResponse.headers.get("content-length")));
      for await (const chunk of mediaBodyChunks(providerResponse, {
        signal, maxBytes: UPSTREAM_JSON_MAX_BYTES, timeoutMs: UPSTREAM_JSON_TIMEOUT_MS,
      })) text.append(chunk);
      signal?.throwIfAborted();
      if (!completeErrorFraming(providerResponse, text.bytes)) throw new Error("Incomplete upstream JSON");
      responseBody = JSON.parse(text.finish());
      if (!responseBody || typeof responseBody !== "object" || (Array.isArray(responseBody) && !isGoogleFormat(targetFormat))) {
        throw new Error("Invalid upstream response envelope");
      }
    } catch (err) {
      if (signal?.aborted) return createErrorResult(499, "Client closed request");
      const timeout = err?.code === "media_body_timeout";
      const status = timeout ? HTTP_STATUS.GATEWAY_TIMEOUT : HTTP_STATUS.BAD_GATEWAY;
      appendLog({ status: `FAILED ${status}` });
      // Headers already indicated acceptance. Corrupt output is not proof
      // that generation did not run and parser errors may contain private text.
      return createErrorResult(status, timeout ? "Upstream JSON response timed out" : "Invalid or incomplete upstream JSON response",
        null, { noReplay: true, code: timeout ? "upstream_body_timeout" : "invalid_upstream_response" });
    }
    if (targetFormat === FORMATS.OPENAI && isCodeBuddy(provider)) responseBody = normalizeCodeBuddyFrame(responseBody);
    else if (acceptsChatEnvelope(provider, targetFormat)) responseBody = unwrapChatEnvelope(responseBody);
    if (provider === "grok-cli") normalizeGrokCliError(responseBody);
    const batch = isGoogleFormat(targetFormat) && googleResponseBatch(responseBody);
    if (batch) {
      const aggregationState = createSSEAggregationState(targetFormat, sourceFormat, model);
      const parsed = aggregateGoogleBatch(batch, model, aggregationState, provider);
      responseBody = parsed?.error ? parsed : aggregationState.nativeResponse || parsed;
      accountingUsage = aggregationState.accountingUsage;
      aggregatedFailure = aggregationState.aggregationFailure;
    }
  }
  if (isGoogleFormat(targetFormat)) responseBody = normalizeGeminiFrame(responseBody);
  if (!isGoogleFormat(sourceFormat) && Array.isArray(responseBody?.choices)) {
    for (const choice of responseBody.choices) normalizeTypedContent(choice?.message);
  }

  reqLogger.logProviderResponse(providerResponse.status, providerResponse.statusText, providerResponse.headers, responseBody);
  const refusal = targetFormat === FORMATS.OPENAI_RESPONSES && normalizeResponsesRefusal(responseBody);
  const compact = body?._compact === true || (sourceFormat === FORMATS.OPENAI_RESPONSES && hasCompactionTrigger(body));
  // A bare failed Responses object is the JSON equivalent of the SSE
  // response.failed event, even when the provider omitted the error object.
  const outcome = responseBody?.object === "response" && responseBody.status === "failed"
    ? { response: responseBody } : responseBody;
  const failure = aggregatedFailure || (!refusal && extractResponseError(outcome, provider))
    || (provider === "grok-cli" && grokCliCompletionFailure(responseBody, grokCliContext(body, toolNameMap, sourceFormat)))
    || (compact && compactionFailure(responseBody, body._compact === true))
    || chatChoiceFailure(responseBody, provider)
    || (isGoogleFormat(targetFormat) && geminiGenerationFailure(responseBody, provider))
    || (targetFormat === FORMATS.OLLAMA && ollamaJsonFailure(responseBody))
    || unsupportedResponseMedia(targetFormat, sourceFormat, responseBody);
  // The Google RPC decoder can also recover counts inside a data envelope.
  const usage = accountingUsage || extractUsageFromResponse(responseBody)
    || (failure?.googleRpc ? canonicalizeUsage(failure.usage) : null);
  const tierAccounting = getServiceTierAccounting(provider, serviceTier || { requestedServiceTier: body?.service_tier }, responseBody);
  const persist = async (status, result) => {
    try {
      await acceptUsageRecord({ provider, model, tokens: usage, connectionId, apiKey, eventId: usageEventId, timestamp: usageTimestamp, endpoint: clientRawRequest?.endpoint, status, silent: true, serviceTier: tierAccounting });
    } catch (error) {
      result = createErrorResult(503, error.message, null, { code: error.code });
    }
    if (!result) return;
    return recordBufferedFailure({ provider, model, connectionId, serviceTier: tierAccounting }, result, usage, requestStartTime, clientRawRequest?.endpoint);
  };
  if (failure) {
    appendLog({ tokens: usage, status: `FAILED ${failure.status}` });
    return persist("error", failure.claudeAccessFailure ? createClaudeAccessError(failure.claudeAccessFailure)
      : createErrorResult(failure.status, failure.error.message || "Upstream response failed", failure.resetsAtMs,
        bufferedFailureDiagnostics(failure, usage)));
  }
  if (responseBody?.object === "response") {
    const { status, id, output } = responseBody;
    const cancelled = status === "cancelled" || status === "canceled";
    const background = sourceFormat === FORMATS.OPENAI_RESPONSES && (finalBody || translatedBody || body)?.background === true
      && typeof id === "string" && id.trim() && (status === "queued" || status === "in_progress");
    // A cancelled or pending snapshot cannot be projected as a completed
    // tool turn. A native client may explicitly request a background job.
    if ((status != null && status !== "completed" && status !== "incomplete" && !background) ||
        (output != null && !Array.isArray(output))) {
      appendLog({ tokens: usage, status: `FAILED ${HTTP_STATUS.BAD_GATEWAY}` });
      return persist("error", createErrorResult(HTTP_STATUS.BAD_GATEWAY,
        cancelled ? "The upstream response was cancelled." : "The upstream returned an invalid or nonterminal response.",
        null, { code: cancelled ? "response_cancelled" : "invalid_upstream_response", noReplay: true }));
    }
  }
  if (isGoogleFormat(targetFormat) && !Array.isArray(responseBody?.choices)) {
    const native = responseBody?.response || responseBody;
    const candidates = native?.candidates;
    if (!Array.isArray(candidates) || !candidates.length || candidates.some(candidate => !geminiFinishReason(candidate))) {
      appendLog({ tokens: usage, status: `FAILED ${HTTP_STATUS.BAD_GATEWAY}` });
      return persist("error", createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Upstream generation ended without a terminal candidate.",
        null, bufferedFailureDiagnostics({ error: { code: "stream_disconnected" } }, usage)));
    }
    try {
      for (const [index, candidate] of candidates.entries()) {
        const complete = assembleGeminiCalls(candidate, {});
        if (candidate !== complete) candidates[index] = complete;
      }
    } catch (error) {
      if (error.code !== "malformed_function_call") throw error;
      const failure = malformedFunctionCallFailure();
      appendLog({ tokens: usage, status: `FAILED ${failure.status}` });
      return persist("error", createErrorResult(failure.status, failure.error.message, null,
        bufferedFailureDiagnostics(failure, usage)));
    }
  }
  if (requestedChoices && !ndjson && !contentType.includes("text/event-stream")) {
    // A repeated choice or an extra high index cannot satisfy a missing seat.
    const returned = new Set();
    if (Array.isArray(responseBody?.choices)) {
      for (const [position, choice] of responseBody.choices.entries()) {
        const index = choice?.index ?? position;
        if (choice?.message && Number.isSafeInteger(index) && index >= 0 && index < requestedChoices) returned.add(index);
      }
    }
    const returnedChoices = returned.size;
    if (returnedChoices < requestedChoices) {
      appendLog({ tokens: usage, status: `FAILED ${HTTP_STATUS.BAD_GATEWAY}` });
      return persist("error", createErrorResult(HTTP_STATUS.BAD_GATEWAY, `Upstream returned ${returnedChoices} of ${requestedChoices} requested choices.`, null,
        { code: "upstream_incomplete_choices" }));
    }
  }
  const rawChoice = responseBody?.choices?.[0];
  if (targetFormat === FORMATS.OPENAI && !rawChoice &&
      (responseBody.object === "chat.completion" || Array.isArray(responseBody.choices) ||
       Object.keys(responseBody).length === 0 || responseBody.text === "" && !responseBody.output)) {
    appendLog({ tokens: usage, status: `FAILED ${HTTP_STATUS.BAD_GATEWAY}` });
    return persist("error", createErrorResult(HTTP_STATUS.BAD_GATEWAY, "The upstream service returned no completion choices.",
      null, { code: "empty_response", noReplay: true }));
  }

  // A request can spend its output budget on reasoning before producing text.
  // This is not an account outage: repeating the same budget cannot repair it,
  // and cooling down the credential would block unrelated healthy requests.
  const budgetError = !(provider === "grok-cli" && grokCliBudgetStop(responseBody)) &&
    outputBudgetError(responseBody, sourceFormat, body, googleChatParts);
  if (budgetError) {
    appendLog({ tokens: usage, status: `FAILED ${HTTP_STATUS.BAD_REQUEST}` });
    return persist("error", budgetError);
  }

  const emptyError = emptyNonfinalCompletionError(responseBody, usage);
  if (emptyError) {
    appendLog({ tokens: usage, status: `FAILED ${HTTP_STATUS.BAD_GATEWAY}` });
    return persist("error", emptyError);
  }

  // Complete destination serialization before accepting success. Malformed
  // arguments cannot be repaired by substituting an executable empty object.
  responseBody = decloakToolNames(responseBody, toolNameMap);
  responseBody = decloakOpenAIChunk(responseBody, toolNameMap);
  customToolNames = restoredCustomNames(customToolNames, toolNameMap);
  for (const choice of responseBody?.choices || []) {
    const reasoning = extractReasoningText(choice?.message);
    if (reasoning) choice.message.reasoning_content = reasoning;
  }
  let translatedResponse;
  try {
    translatedResponse = needsTranslation(targetFormat, sourceFormat) || Array.isArray(responseBody?.choices) || isGoogleFormat(sourceFormat)
      ? translateNonStreamingResponse(responseBody, targetFormat, sourceFormat, customToolNames, googleChatParts)
      : responseBody;
  } catch (error) {
    if (error.code !== "malformed_function_call") throw error;
    const failure = malformedFunctionCallFailure();
    appendLog({ tokens: usage, status: `FAILED ${failure.status}` });
    return persist("error", createErrorResult(failure.status, failure.error.message, null,
      bufferedFailureDiagnostics(failure, usage)));
  }
  const schemaFailure = sourceFormat === FORMATS.OPENAI_RESPONSES &&
    responsesSchemaError(rawChoice?.finish_reason ?? responseBody.stop_reason);
  const accountingError = await persist(schemaFailure ? "error" : "ok");
  if (accountingError) return accountingError;

  if (!schemaFailure && onRequestSuccess) {
    Promise.resolve()
      .then(onRequestSuccess)
      .catch(err => {
        console.error("[ChatCore] onRequestSuccess failed:", err?.message || err);
      });
  }

  appendLog({ tokens: usage, status: schemaFailure ? "FAILED schema_enforcement_failed" : "200 OK" });
  if (log?.line) log.line(reqTag, "📊", formatDoneLine({ usage, latency: { total: Date.now() - requestStartTime } }));

  const isClaudeMessageResponse = sourceFormat === FORMATS.CLAUDE && translatedResponse?.type === "message";
  // Responses-format translation produces a `object:"response"` body with no
  // `choices`; skip the Chat-Completions-specific post-processing below for it.
  const isResponsesResponse = compact || (sourceFormat === FORMATS.OPENAI_RESPONSES && translatedResponse?.object === "response");
  const isGeminiResponse = !!(translatedResponse?.candidates || translatedResponse?.response?.candidates);

  // Ensure OpenAI-required fields
  if (!isClaudeMessageResponse && !isResponsesResponse && !isGeminiResponse) {
    if (!translatedResponse.object) translatedResponse.object = "chat.completion";
    if (!translatedResponse.created) translatedResponse.created = Math.floor(Date.now() / 1000);
  }

  // Strip Azure-specific fields
  if (!isClaudeMessageResponse && !isResponsesResponse && !isGeminiResponse) {
    delete translatedResponse.prompt_filter_results;
    if (translatedResponse?.choices) {
      for (const choice of translatedResponse.choices) delete choice.content_filter_results;
    }
  }

  if (translatedResponse?.usage && !isResponsesResponse) {
    translatedResponse.usage = filterUsageForFormat(translatedResponse.usage, sourceFormat);
  }

  normalizeResponseIdentity(translatedResponse, clientRawRequest?.body?.model);

  reqLogger.logConvertedResponse(translatedResponse);

  const totalLatency = Date.now() - requestStartTime;
  saveRequestDetail(buildRequestDetail({
    provider, model, connectionId, serviceTier: tierAccounting,
    latency: { ttft: totalLatency, total: totalLatency },
    tokens: usage,
    request: extractRequestConfig(body, stream),
    providerRequest: finalBody || translatedBody || null,
    providerResponse: responseBody || null,
    response: {
      content: translatedResponse?.choices?.[0]?.message?.content || translatedResponse?.content || null,
      thinking: translatedResponse?.choices?.[0]?.message?.reasoning_content || translatedResponse?.reasoning_content || null,
      finish_reason: translatedResponse?.choices?.[0]?.finish_reason || "unknown"
    },
    pxpipe,
    status: schemaFailure ? "failed" : "success"
  }, { endpoint: clientRawRequest?.endpoint || null })).catch(err => {
    console.error("[RequestDetail] Failed to save:", err.message);
  });

  return {
    success: true,
    response: new Response(JSON.stringify(translatedResponse), {
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
    })
  };
}
