import { responsesToolIdentity } from "../../translator/concerns/responsesNamespaces.js";
import { FORMATS, isGoogleFormat } from "../../translator/formats.js";
import { ROLE, GEMINI_ROLE, CLAUDE_BLOCK, RESPONSES_ITEM, OPENAI_FINISH } from "../../translator/schema/index.js";
import { extractReasoningText } from "../../translator/concerns/reasoning.js";
import { CLAUDE_REFUSAL_ERROR, fromOpenAIFinish, geminiFinishReason, refusalDiagnostic, responsesIncompleteReason, responsesMessagePhase, responsesSchemaError } from "../../translator/concerns/finishReason.js";
import { chatTextFields } from "../../translator/concerns/responsesText.js";
import { toResponsesUsage } from "../../translator/concerns/responsesUsage.js";
import { SSE_LIMITS } from "../../utils/sse.js";
import { geminiFunctionCall } from "../../translator/concerns/geminiToolIds.js";
import { filterUsageForFormat } from "../../utils/usageTracking.js";
import { blocksChatToolFinish, isCompleteChatTool, parseChatToolInput } from "../../utils/chatToolCalls.js";
import { toGeminiUsage, toClaudeUsage } from "../../translator/concerns/usage.js";
import { createErrorResult } from "../../utils/error.js";
import { HTTP_STATUS } from "../../config/runtimeConfig.js";
import { NONFINAL_CHAT_FINISH_REASONS } from "../../config/errorConfig.js";
import { hasIncurredUsage } from "../../utils/incurredUsage.js";
import { openAIContentToGeminiParts, openAIToolCallToGeminiPart } from "../../translator/concerns/googleResponseParts.js";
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
  if (error.noReplay || !hasIncurredUsage(usage)) return error;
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
  let repairFinish = message.tool_calls?.length && mayRepairToolFinish(choice);

  for (const { field, value } of messageSegments(message, choice.finish_reason)) {
    if (field === "reasoning_content") {
      content.push({ type: CLAUDE_BLOCK.THINKING, thinking: value });
      continue;
    }
    if (field !== "tool_calls") {
      content.push({ type: CLAUDE_BLOCK.TEXT, text: value });
      continue;
    }
    const toolCall = value;
    if (!toolCall) { repairFinish = false; continue; }
    const fn = toolCall.function || {};
    const input = parseChatToolInput(fn.arguments ?? toolCall.arguments);
    if (repairFinish && (toolCall.custom || !isCompleteChatTool(toolCall, input))) repairFinish = false;
    content.push({
      type: CLAUDE_BLOCK.TOOL_USE,
      id: toolCall.id || `toolu_${Date.now()}_${content.length}`,
      name: fn.name || toolCall.name || "",
      input: input ?? {},
    });
  }
  if (content.length === 0) content.push({ type: CLAUDE_BLOCK.TEXT, text: "" });

  const usage = responseBody.usage || {};
  return {
    id: String(responseBody.id || `msg_${Date.now()}`).replace(/^chatcmpl-/, ""),
    type: "message",
    role: ROLE.ASSISTANT,
    model: responseBody.model || "unknown",
    content,
    stop_reason: fromOpenAIFinish(repairFinish ? OPENAI_FINISH.TOOL_CALLS : choice.finish_reason, FORMATS.CLAUDE),
    stop_sequence: null,
    usage: filterUsageForFormat(toClaudeUsage(usage,
      usage.prompt_tokens == null && usage.input_tokens != null ? "responses" : "openai"), FORMATS.CLAUDE),
  };
}

export function nativeGeminiResponseToClient(responseBody, sourceFormat = FORMATS.GEMINI) {
  return googleResponseEnvelope(responseBody, sourceFormat);
}

export function openAICompletionToGemini(responseBody, sourceFormat = FORMATS.GEMINI, orderedParts = null) {
  const choice = responseBody?.choices?.[0];
  if (!choice) return responseBody;
  const message = choice.message || {};
  const parts = orderedParts ? [...orderedParts] : openAIContentToGeminiParts(message);
  for (const toolCall of message.tool_calls || []) parts.push(openAIToolCallToGeminiPart(toolCall));
  if (parts.length === 0) parts.push({ text: "" });
  const response = {
    candidates: [{ content: { role: GEMINI_ROLE.MODEL, parts }, index: 0,
      ...(choice.finish_reason ? { finishReason: fromOpenAIFinish(choice.finish_reason, FORMATS.GEMINI) } : {}) }],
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


function extractCustomToolInput(argumentsValue) {
  const argumentsText = typeof argumentsValue === "string" ? argumentsValue : JSON.stringify(argumentsValue || {});
  try {
    const parsed = JSON.parse(argumentsText);
    if (parsed && typeof parsed === "object" && typeof parsed.input === "string") return parsed.input;
  } catch { /* raw freeform input */ }
  return argumentsText;
}

export function openAICompletionToResponses(responseBody, customToolNames = null) {
  const choice = responseBody?.choices?.[0];
  if (!choice) return responseBody;
  const customNames = customToolNames instanceof Set ? customToolNames : new Set(customToolNames || []);

  const message = choice.message || {};
  const output = [];

  const incomplete = responsesIncompleteReason(choice.finish_reason);
  const failure = responsesSchemaError(choice.finish_reason);
  const status = failure ? "failed" : incomplete ? "incomplete" : "completed";
  for (const { field, value, phase, start = 0 } of messageSegments(message, choice.finish_reason)) {
    if (field === "reasoning_content") {
      output.push({
        type: RESPONSES_ITEM.REASONING, status: "completed",
        summary: [{ type: RESPONSES_ITEM.SUMMARY_TEXT, text: value }],
      });
    } else if (field === "tool_calls") {
      const fn = value.function || {};
      const custom = customNames.has(fn.name);
      output.push({
        type: custom ? RESPONSES_ITEM.CUSTOM_TOOL_CALL : RESPONSES_ITEM.FUNCTION_CALL,
        status: incomplete ? "incomplete" : "completed",
        id: `${custom ? "ctc" : "fc"}_${value.id || ""}`,
        call_id: value.id || "",
        ...responsesToolIdentity(customToolNames, fn.name),
        ...(custom
          ? { input: extractCustomToolInput(fn.arguments) }
          : { arguments: typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments || {}) }),
      });
    } else {
      output.push({
        type: RESPONSES_ITEM.MESSAGE, status: "completed", role: ROLE.ASSISTANT,
        ...(phase ? { phase } : {}),
        content: [field === "refusal" ? { type: RESPONSES_ITEM.REFUSAL, refusal: value }
          : { type: RESPONSES_ITEM.OUTPUT_TEXT, text: value, annotations: responsesAnnotations(message.annotations, start, value.length) }],
      });
    }
  }
  const usage = toResponsesUsage(responseBody.usage, true);

  return {
    id: `resp_${responseBody.id || ""}`.replace(/^resp_chatcmpl-/, "resp_"),
    object: "response",
    created_at: responseBody.created || Math.floor(Date.now() / 1000),
    model: responseBody.model || "unknown",
    status,
    ...(typeof responseBody.service_tier === "string" ? { service_tier: responseBody.service_tier } : {}),
    ...(incomplete ? { incomplete_details: { reason: incomplete } } : {}),
    background: false,
    error: incomplete === OPENAI_FINISH.CONTENT_FILTER ? responseBody[CLAUDE_REFUSAL_ERROR] ?? null : failure,
    output: failure ? [] : output,
    ...(usage ? { usage } : {}),
  };
}

export function outputBudgetError(responseBody, sourceFormat, body = {}, orderedGoogleParts = null) {
  const gemini = isGoogleFormat(sourceFormat);
  const message = responseBody?.choices?.[0]?.message;
  const typedParts = gemini && Array.isArray(message?.content) ? openAIContentToGeminiParts(message) : null;
  if (!isTruncatedEmptyCompletion(responseBody, gemini ? orderedGoogleParts || typedParts : null)) return null;
  const param = sourceFormat === FORMATS.OPENAI_RESPONSES ? "max_output_tokens"
    : gemini ? "generationConfig.maxOutputTokens"
      : body.max_completion_tokens !== undefined ? "max_completion_tokens" : "max_tokens";
  return createErrorResult(HTTP_STATUS.BAD_REQUEST,
    `Output budget exhausted before any text or tool calls; increase ${param} or reduce reasoning effort`,
    // A generation reached its output cap, even if the provider omitted
    // the receipt. Another account cannot restore the spent budget.
    undefined, { type: "invalid_request_error", code: "output_budget_exhausted", param, noReplay: true });
}
