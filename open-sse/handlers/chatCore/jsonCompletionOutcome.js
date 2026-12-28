import { bufferedResponsesTool, validateResponsesTools } from "../../translator/response/openai-responses.js";
import { restoredCustomNames } from "../../translator/concerns/responsesNamespaces.js";
import { FORMATS, isGoogleFormat } from "../../translator/formats.js";
import { ROLE, CLAUDE_BLOCK, RESPONSES_ITEM, OPENAI_FINISH } from "../../translator/schema/index.js";
import { extractReasoningText } from "../../translator/concerns/reasoning.js";
import { CLAUDE_REFUSAL_ERROR, fromOpenAIFinish, geminiFinishReason, refusalDiagnostic, responsesIncompleteDetails, responsesIncompleteReason, responsesMessagePhase, responsesSchemaError } from "../../translator/concerns/finishReason.js";
import { chatTextFields, splitChatThinking } from "../../translator/concerns/responsesText.js";
import { toResponsesUsage } from "../../translator/concerns/responsesUsage.js";
import { SSE_LIMITS } from "../../utils/sse.js";
import { geminiFunctionCall } from "../../translator/concerns/geminiToolIds.js";
import { filterUsageForFormat } from "../../utils/usageTracking.js";
import { blocksChatToolFinish, isCompleteChatTool } from "../../utils/chatToolCalls.js";
import { interruptedChatFinish, invalidClaudeTool, messagesToolInput, normalizeReadInput } from "../../translator/response/openai-to-claude.js";
import { toGeminiUsage, toClaudeUsage } from "../../translator/concerns/usage.js";
import { createErrorResult } from "../../utils/error.js";
import { HTTP_STATUS } from "../../config/runtimeConfig.js";
import { NONFINAL_CHAT_FINISH_REASONS } from "../../config/errorConfig.js";
import { hasIncurredUsage } from "../../utils/incurredUsage.js";
import { googleCandidate, openAIContentToGeminiParts, openAIToolCallToGeminiPart } from "../../translator/concerns/googleResponseParts.js";
import { googleResponseEnvelope, googleTimestamp } from "../../translator/concerns/googleResponse.js";
import { responsesAnnotations } from "../../translator/concerns/googleGrounding.js";

// Reasoning alone is not a usable answer; genuine partial output must survive.
export function isTruncatedEmptyCompletion(responseBody, orderedGoogleParts = null) {
  if (!responseBody || typeof responseBody !== "object") return false;

  let truncated = false;
  let usable = false;

  // OpenAI Chat shape
  const choice = responseBody?.choices?.[0];
  if (choice) {
    if (choice.finish_reason === "length") truncated = true;
    const msg = choice.message || {};
    const { content, refusal } = chatTextFields(msg);
    if (typeof content === "string" && content.length > 0) usable = true;
    if (orderedGoogleParts?.some(part => !part.thought)) usable = true;
    if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) usable = true;
    if (typeof refusal === "string" && refusal.length > 0) usable = true;
    if (Array.isArray(msg.images) && msg.images.length > 0) usable = true;
  }

  // OpenAI Responses shape
  if (responseBody?.object === "response") {
    if (responseBody.status === "incomplete" &&
        (!responseBody.incomplete_details?.reason || responseBody.incomplete_details.reason === "max_output_tokens")) {
      truncated = true;
    }
    for (const item of responseBody.output || []) {
      if (item?.type === "function_call" || item?.type === "custom_tool_call") { usable = true; break; }
      for (const part of item?.content || []) {
        if ((part?.type === "output_text" && typeof part.text === "string" && part.text.length > 0) || (part?.type === RESPONSES_ITEM.REFUSAL && typeof part.refusal === "string" && part.refusal.length > 0)) { usable = true; break; }
      }
      if (usable) break;
    }
  }

  // Claude Messages shape
  if (responseBody?.type === "message" && Array.isArray(responseBody?.content)) {
    if (responseBody.stop_reason === "max_tokens") truncated = true;
    for (const block of responseBody.content) {
      if ((block?.type === "text" && block?.text) || block?.type === "tool_use") { usable = true; break; }
    }
  }

  // Gemini OAuth endpoints wrap the native generation response.
  const gemini = responseBody.response || responseBody;
  const candidate = gemini.candidates?.[0];
  if (candidate) {
    if (geminiFinishReason(candidate) === "MAX_TOKENS") truncated = true;
    for (const part of candidate.content?.parts || []) {
      if ((part?.thought !== true && part?.text) || geminiFunctionCall(part) || part?.inlineData || part?.inline_data || part?.fileData || part?.file_data) { usable = true; break; }
    }
  }
  return truncated && !usable;
}

// Never replay generated content or known incurred usage as an empty transport.
export function emptyNonfinalCompletionError(responseBody, usage) {
  const choices = responseBody?.choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  for (const key in usage) {
    if (typeof usage[key] === "number" && usage[key] > 0) return null;
  }
  for (const choice of choices) {
    if (!NONFINAL_CHAT_FINISH_REASONS.has(choice?.finish_reason)) return null;
    const message = choice?.message || {};
    if ((typeof message.content === "string" && message.content.length > 0)
        || (Array.isArray(message.content) && message.content.length > 0)
        || extractReasoningText(message)
        || message.thinking?.length
        || message.reasoning_details?.length
        || message.provider_specific_fields?.reasoning_details?.length
        || message.tool_calls?.length || message.function_call
        || message.refusal || message.images?.length
        || message.audio?.id || message.audio?.data || message.audio?.transcript) return null;
  }
  return createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Empty nonterminal completion from upstream",
    undefined, { code: "empty_response" });
}

// A buffered reply can fail after generation. Preserve the real status and
// quota deadline, but never repeat measured work on another account.
export function bufferedFailureDiagnostics(failure, usage) {
  const error = failure.error;
  // Framing faults are synthesized by the local decoder. A truncated 200
  // is not proof of an unused account, even when no counter arrived.
  const protocolFailure = error.code === "stream_disconnected" || error.code === "invalid_stream" ||
    error.code === "stream_stall_timeout" || error.code === "response_cancelled";
  if (error.noReplay || (!failure.noReplay && !protocolFailure && !hasIncurredUsage(usage))) return error;
  return { ...error, noReplay: true };
}

// Native Responses can carry a refusal explanation in error without being a
// failed transport. Do not forward that untrusted object or trigger a retry.
export function normalizeResponsesRefusal(response) {
  if (response?.object !== "response" || response.status !== "incomplete" ||
      response.incomplete_details?.reason !== OPENAI_FINISH.CONTENT_FILTER || !response.error) return false;
  response.error = refusalDiagnostic(response.error.code, response.error.message);
  return true;
}

// Chat splits an answer into independent strings and a list of calls. Retain
// only the run lengths when projecting a stream into an ordered block format;
// strings are joined once and tool names can still be restored afterwards.
export const OUTPUT_ORDER = Symbol("outputOrder");

export function recordOutputRun(order, field, length, phase) {
  if (!order || !length) return;
  const last = order.at(-1);
  if (last?.field === field && field !== "tool_calls" && (!phase || !last.phase || phase === last.phase)) {
    last.length += length;
    last.phase ||= phase;
    return;
  }
  if (order.length >= SSE_LIMITS.outputItems) throw new RangeError("Upstream output exceeds limit");
  order.push({ field, length, phase });
}

function* messageSegments(message, finishReason) {
  const order = message[OUTPUT_ORDER];
  if (order) {
    const offsets = { reasoning_content: 0, content: 0, refusal: 0, tool_calls: 0 };
    for (const [index, { field, length, phase }] of order.entries()) {
      const start = offsets[field];
      offsets[field] += length;
      const next = order[index + 1];
      const reason = next?.field === "tool_calls" ? OPENAI_FINISH.TOOL_CALLS : next ? undefined : finishReason;
      yield { field, start, value: field === "tool_calls" ? message.tool_calls[start] : message[field].slice(start, offsets[field]),
        phase: field === "content" ? responsesMessagePhase(phase, reason) : undefined };
    }
    return;
  }
  const reasoning = extractReasoningText(message);
  const { content, refusal } = chatTextFields(message);
  if (reasoning) yield { field: "reasoning_content", value: reasoning };
  if (typeof content === "string" && content) {
    const reason = message.tool_calls?.length ? OPENAI_FINISH.TOOL_CALLS : finishReason;
    yield { field: "content", value: content, phase: responsesMessagePhase(message.phase, reason) };
  }
  if (typeof refusal === "string" && refusal) yield { field: "refusal", value: refusal };
  for (const value of message.tool_calls || []) yield { field: "tool_calls", value };
}

function mayRepairToolFinish(choice) {
  return [OPENAI_FINISH.STOP, "other", "", null, undefined].includes(choice.finish_reason) &&
    !blocksChatToolFinish(choice);
}

export function openAICompletionToClaudeMessage(responseBody) {
  if (!responseBody?.choices?.[0]) return responseBody;
  const choice = responseBody.choices.find(item => (item.index ?? 0) === 0) || responseBody.choices[0];
  const message = choice.message || {};
  const content = [];
  const interrupted = interruptedChatFinish(choice, chatTextFields(message).refusal);
  if ((message.tool_calls != null && !Array.isArray(message.tool_calls)) ||
      (!interrupted && choice.finish_reason === OPENAI_FINISH.TOOL_CALLS && !message.tool_calls?.length)) invalidClaudeTool();
  let ids;

  for (const { field, value } of messageSegments(message, choice.finish_reason)) {
    if (field === "reasoning_content") {
      if (value.trim()) content.push({ type: CLAUDE_BLOCK.THINKING, thinking: value });
      continue;
    }
    if (field !== "tool_calls") {
      content.push({ type: CLAUDE_BLOCK.TEXT, text: value });
      continue;
    }
    // Messages has no representation of a partial input object. Retain
    // the provider's interrupted outcome and any accompanying prose instead.
    let call = value;
    if (!interrupted && call && (call.id == null || call.id === "") &&
        [OPENAI_FINISH.STOP, OPENAI_FINISH.TOOL_CALLS].includes(choice.finish_reason)) {
      call = { ...call, id: `call_${crypto.randomUUID()}` };
    }
    const input = messagesToolInput(call, ids ??= new Set(), interrupted);
    if (!input) continue;
    content.push({ type: CLAUDE_BLOCK.TOOL_USE, id: call.id, name: call.custom?.name ?? call.function.name,
      input: call.function?.name === "Read" ? normalizeReadInput(input) : input });
  }
  if (content.length === 0) content.push({ type: CLAUDE_BLOCK.TEXT, text: "" });

  const usage = responseBody.usage || {};
  return {
    id: String(responseBody.id || `msg_${Date.now()}`).replace(/^chatcmpl-/, ""),
    type: "message",
    role: ROLE.ASSISTANT,
    model: responseBody.model || "unknown",
    content,
    stop_reason: fromOpenAIFinish(interrupted || (ids?.size && mayRepairToolFinish(choice) ? OPENAI_FINISH.TOOL_CALLS : choice.finish_reason), FORMATS.CLAUDE),
    stop_sequence: null,
    usage: filterUsageForFormat(toClaudeUsage(usage,
      usage.prompt_tokens == null && usage.input_tokens != null ? "responses" : "openai"), FORMATS.CLAUDE),
  };
}

export function nativeGeminiResponseToClient(responseBody, sourceFormat = FORMATS.GEMINI) {
  return googleResponseEnvelope(responseBody, sourceFormat);
}

export function openAICompletionToGemini(responseBody, sourceFormat = FORMATS.GEMINI, orderedParts = null) {
  if (!responseBody?.choices?.length) return responseBody;
  const candidates = responseBody.choices.map((choice, position) => {
    const message = choice.message || {};
    const ordered = orderedParts?.[position];
    const parts = ordered ? (message.tool_calls?.length || !ordered.length ? ordered.slice() : ordered)
      : openAIContentToGeminiParts(message);
    if (!ordered) for (const toolCall of message.tool_calls || []) parts.push(openAIToolCallToGeminiPart(toolCall));
    if (!parts.length) parts.push({ text: "" });
    return googleCandidate(choice.index ?? position, parts, choice.finish_reason, ordered && message.tool_calls);
  });
  if (candidates.length > 1) candidates.sort((a, b) => a.index - b.index);
  const response = {
    candidates,
    modelVersion: responseBody.model || "unknown",
    responseId: responseBody.id || `resp_${Date.now()}`,
    createTime: googleTimestamp(responseBody.created),
    ...(responseBody.usage ? { usageMetadata: toGeminiUsage(responseBody.usage) } : {}),
  };
  return nativeGeminiResponseToClient(response, sourceFormat);
}

// Some compatible providers send "stop" after a preamble and tool calls
// (#6196). Copy only the affected choices, never their original arguments.
function normalizeToolFinishes(responseBody) {
  if (!Array.isArray(responseBody?.choices)) return responseBody;
  let choices;
  for (const [index, choice] of responseBody.choices.entries()) {
    const calls = choice?.message?.tool_calls;
    if (!Array.isArray(calls) || !calls.length) continue;
    if (!mayRepairToolFinish(choice) || !calls.every(call => isCompleteChatTool(call))) continue;
    choices ??= responseBody.choices.slice();
    choices[index] = { ...choice, finish_reason: OPENAI_FINISH.TOOL_CALLS };
  }
  return choices ? { ...responseBody, choices } : responseBody;
}

export function openAICompletionToClient(responseBody, sourceFormat, customToolNames = null, googleChatParts = null) {
  if (sourceFormat === FORMATS.OPENAI) return normalizeToolFinishes(responseBody);
  if (sourceFormat === FORMATS.CLAUDE) return openAICompletionToClaudeMessage(responseBody);
  if (sourceFormat === FORMATS.OPENAI_RESPONSES) return openAICompletionToResponses(responseBody, customToolNames);
  if (isGoogleFormat(sourceFormat)) {
    return openAICompletionToGemini(responseBody, sourceFormat, googleChatParts);
  }
  return responseBody;
}


export function openAICompletionToResponses(responseBody, customToolNames = null) {
  const choices = responseBody?.choices;
  const choice = choices?.length > 1 ? choices.find(item => (item.index ?? 0) === 0) || choices[0] : choices?.[0];
  if (!choice) return responseBody;
  const customNames = customToolNames instanceof Set ? customToolNames : restoredCustomNames(customToolNames);

  const message = choice.message || {};
  const id = `resp_${responseBody.id || crypto.randomUUID()}`.replace(/^resp_chatcmpl-/, "resp_");
  const output = [];

  const incomplete = responsesIncompleteReason(choice.finish_reason);
  const failure = responsesSchemaError(choice.finish_reason);
  const status = failure ? "failed" : incomplete ? "incomplete" : "completed";
  if (!failure) validateResponsesTools(message.tool_calls, choice.finish_reason);
  let toolIds;
  const appendReasoning = text => output.push({
    id: `rs_${id}_${output.length}`, type: RESPONSES_ITEM.REASONING, status: "completed",
    summary: [{ type: RESPONSES_ITEM.SUMMARY_TEXT, text }],
  });
  if (!failure) for (const { field, value, phase, start = 0 } of messageSegments(message, choice.finish_reason)) {
    if (field === "reasoning_content") {
      appendReasoning(value);
    } else if (field === "tool_calls") {
      output.push(bufferedResponsesTool(value, customNames, incomplete, toolIds ??= new Set(), choice.finish_reason));
    } else if (field === "refusal") {
      output.push({
        id: `msg_${id}_${output.length}`, type: RESPONSES_ITEM.MESSAGE, status: "completed", role: ROLE.ASSISTANT,
        content: [{ type: RESPONSES_ITEM.REFUSAL, refusal: value }],
      });
    } else {
      splitChatThinking({}, value, true, (text, thinking, offset) => {
        if (thinking) return appendReasoning(text);
        output.push({
          id: `msg_${id}_${output.length}`, type: RESPONSES_ITEM.MESSAGE, status: "completed", role: ROLE.ASSISTANT,
          ...(phase && offset + text.length === value.length ? { phase } : {}),
          content: [{ type: RESPONSES_ITEM.OUTPUT_TEXT, text, annotations: responsesAnnotations(message.annotations, start + offset, text.length) }],
        });
      });
    }
  }
  if (incomplete && output.length) output.at(-1).status = "incomplete";
  const usage = toResponsesUsage(responseBody.usage, true);

  return {
    id,
    object: "response",
    created_at: responseBody.created || Math.floor(Date.now() / 1000),
    model: responseBody.model || "unknown",
    status,
    ...(typeof responseBody.service_tier === "string" ? { service_tier: responseBody.service_tier } : {}),
    ...(incomplete ? { incomplete_details: responsesIncompleteDetails(incomplete) } : {}),
    background: false,
    error: incomplete === OPENAI_FINISH.CONTENT_FILTER ? responseBody[CLAUDE_REFUSAL_ERROR] ?? null : failure,
    output,
    ...(usage ? { usage } : {}),
  };
}

export function outputBudgetError(responseBody, sourceFormat, body = {}, orderedGoogleParts = null) {
  const gemini = isGoogleFormat(sourceFormat);
  const message = responseBody?.choices?.[0]?.message;
  const typedParts = gemini && Array.isArray(message?.content) ? openAIContentToGeminiParts(message) : null;
  if (!isTruncatedEmptyCompletion(responseBody, gemini ? orderedGoogleParts?.[0] || typedParts : null)) return null;
  // GenerateContent can expose MAX_TOKENS on one candidate while returning
  // a usable answer on another. Do not discard the sibling as an empty turn.
  if (gemini && responseBody?.choices?.length > 1) {
    for (let i = 1; i < responseBody.choices.length; i++) {
      const sibling = responseBody.choices[i].message || {};
      if (sibling.tool_calls?.length || (orderedGoogleParts?.[i] || openAIContentToGeminiParts(sibling)).some(part => !part.thought)) return null;
    }
  }
  const param = sourceFormat === FORMATS.OPENAI_RESPONSES ? "max_output_tokens"
    : gemini ? "generationConfig.maxOutputTokens"
      : body.max_completion_tokens !== undefined ? "max_completion_tokens" : "max_tokens";
  return createErrorResult(HTTP_STATUS.BAD_REQUEST,
    `Output budget exhausted before any text or tool calls; increase ${param} or reduce reasoning effort`,
    // A generation reached its output cap, even if the provider omitted
    // the receipt. Another account cannot restore the spent budget.
    undefined, { type: "invalid_request_error", code: "output_budget_exhausted", param, noReplay: true });
}
