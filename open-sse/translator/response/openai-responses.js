import { responsesToolIdentity } from "../concerns/responsesNamespaces.js";
/**
 * Translator: OpenAI Chat Completions → OpenAI Responses API (response)
 * Converts streaming chunks from Chat Completions to Responses API events
 */
import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { buildChunk } from "../concerns/chunk.js";
import { getOpenAICacheWriteUsage, toOpenAIUsage } from "../concerns/usage.js";
import { fallbackToolCallId } from "../concerns/toolCall.js";
import { reasoningDelta, extractReasoningText, extractResponsesReasoningText, captureResponsesReasoning } from "../concerns/reasoning.js";
import { responsesSchemaError } from "../concerns/finishReason.js";
import { captureResponsesText } from "../concerns/responsesText.js";
import { ROLE, OPENAI_BLOCK, RESPONSES_ITEM, OPENAI_FINISH, MODEL_FALLBACK } from "../schema/index.js";
import { isCompleteToolName } from "../../utils/toolCompressor.js";
import { extractResponseError, responseErrorToClient } from "../concerns/responseError.js";
import { getResponseServiceTier } from "../../providers/serviceTiers.js";
import { normalizeResponseIdentity } from "../../utils/streamHelpers.js";
import { SSE_LIMITS } from "../../utils/sse.js";

/**
 * Translate OpenAI chunk to Responses API events
 * @returns {Array} Array of events with { event, data } structure
 */
function toResponsesUsage(usage, allowZero = false) {
  if (!usage || typeof usage !== "object") return null;

  const inputTokens = [usage.input_tokens, usage.prompt_tokens].find(Number.isInteger);
  const outputTokens = [usage.output_tokens, usage.completion_tokens].find(Number.isInteger);
  // Some upstreams attach zeroed placeholders to every chunk. Wait for real counts
  // so response.completed cannot freeze the placeholder before the usage trailer.
  if (inputTokens === undefined || outputTokens === undefined || (!allowZero && inputTokens + outputTokens <= 0)) {
    return null;
  }
  const responseUsage = {
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    total_tokens: inputTokens + outputTokens
  };
  const cachedTokens = [usage.input_tokens_details?.cached_tokens, usage.prompt_tokens_details?.cached_tokens].find(Number.isInteger);
  const reasoningTokens = [usage.output_tokens_details?.reasoning_tokens, usage.completion_tokens_details?.reasoning_tokens].find(Number.isInteger);
  if (Number.isInteger(cachedTokens)) responseUsage.input_tokens_details = { cached_tokens: cachedTokens };
  if (Number.isInteger(reasoningTokens)) responseUsage.output_tokens_details = { reasoning_tokens: reasoningTokens };
  const writes = getOpenAICacheWriteUsage(usage);
  if (writes) {
    const details = responseUsage.input_tokens_details ||= {};
    details.cache_write_tokens = writes.total;
    if (writes.thirtyMinute !== undefined || writes.twelveHour !== undefined) {
      details.cache_write_tokens_details = {
        ...(writes.thirtyMinute === undefined ? {} : { ttl_30m_tokens: writes.thirtyMinute }),
        ...(writes.twelveHour === undefined ? {} : { ttl_12h_tokens: writes.twelveHour }),
      };
    }
    if (writes.invalid) responseUsage.cache_write_invalid = true;
  }

  return responseUsage;
}

export function openaiToOpenAIResponsesResponse(chunk, state = {}) {
  state.seq ??= 0;
  state.responseId ??= `resp_${Date.now()}`;
  state.created ??= Math.floor(Date.now() / 1000);
  state.msgOutputIndexes ??= {};
  state.msgItemAdded ??= {};
  state.msgItemDone ??= {};
  state.msgContentAdded ??= {};
  state.msgTextBuf ??= {};
  if (state.completedSent) return [];

  if (!chunk) {
    return flushEvents(state);
  }
  state.serviceTier = getResponseServiceTier(chunk) ?? state.serviceTier;

  // Capture usage before the choices guard: OpenAI may send it in a trailer
  // whose choices array is empty.
  const responseUsage = toResponsesUsage(chunk.usage, Array.isArray(chunk.choices) && chunk.choices.length === 0);
  const latestUsage = toResponsesUsage(chunk.usage, true);
  if (latestUsage) state.responsesUsage = latestUsage;

  if (!chunk.choices?.length || state.completionPending) {
    return state.completionPending && state.responsesUsage ? flushEvents(state) : [];
  }

  const events = [];
  const nextSeq = () => ++state.seq;
  
  const emit = (eventType, data) => {
    data.sequence_number = nextSeq();
    events.push({ event: eventType, data });
  };

  const choice = chunk.choices[0];
  const idx = choice.index || 0;
  const delta = choice.delta || {};

  // Emit initial events
  if (!state.started) {
    state.started = true;
    state.responseId = chunk.id ? `resp_${chunk.id}` : state.responseId;
    
    emit("response.created", {
      type: "response.created",
      response: {
        id: state.responseId,
        object: "response",
        created_at: state.created,
        status: "in_progress",
        background: false,
        error: null,
        output: []
      }
    });

    emit("response.in_progress", {
      type: "response.in_progress",
      response: {
        id: state.responseId,
        object: "response",
        created_at: state.created,
        status: "in_progress"
      }
    });
  }

  // Handle reasoning across vendor shapes (reasoning_content / reasoning / reasoning_details)
  const reasoningText = extractReasoningText(delta);
  if (reasoningText) {
    startReasoning(state, emit, idx);
    emitReasoningDelta(state, emit, reasoningText);
  }

  // Handle text content
  if (delta.content) {
    let content = delta.content;

    // Reasoning arrived via reasoning_content (not inline <think> tags) and now
    // normal text begins → the reasoning section is over. Close it here on the
    // state transition, so consumers get an explicit "reasoning ended" event
    // before the first output_text.delta (#454) without translators having to
    // inject literal tag markers into content.
    if (state.reasoningId && !state.reasoningDone && !state.inThinking) {
      closeReasoning(state, emit);
    }

    if (content.includes("<think>")) {
      state.inThinking = true;
      content = content.replace("<think>", "");
      startReasoning(state, emit, idx);
    }

    if (content.includes("</think>")) {
      const parts = content.split("</think>");
      const thinkPart = parts[0];
      const textPart = parts.slice(1).join("</think>");
      if (thinkPart) emitReasoningDelta(state, emit, thinkPart);
      closeReasoning(state, emit);
      state.inThinking = false;
      content = textPart;
    }

    if (state.inThinking && content) {
      emitReasoningDelta(state, emit, content);
    } else if (content) {
      emitTextContent(state, emit, idx, content);
    }
  }
  if (typeof delta.refusal === "string" && delta.refusal) {
    closeReasoning(state, emit);
    emitTextContent(state, emit, `refusal_${idx}`, delta.refusal, true);
  }

  // Handle tool_calls (empty array is truthy; require a real call)
  if (delta.tool_calls && delta.tool_calls.length) {
    closeReasoning(state, emit);
    state.inThinking = false;
    closeMessage(state, emit, idx);
    for (const tc of delta.tool_calls) emitToolCall(state, emit, tc);
    startReadyTools(state, emit);
  }

  // Handle finish_reason
  if (choice.finish_reason) {
    state.responsesFinishReason = choice.finish_reason;
    state.responsesSchemaError = responsesSchemaError(choice.finish_reason);
    if (!state.responsesSchemaError) {
      for (const i in state.msgItemAdded) closeMessage(state, emit, i);
      closeReasoning(state, emit);
      startReadyTools(state, emit, true);
      if (state.responseCalls) for (const tool of state.responseCalls.values()) closeToolCall(state, emit, tool);
    }
    // Every leg receives EOF, so pivots can wait for a separate usage trailer too.
    if (responseUsage) sendCompleted(state, emit);
    else state.completionPending = true;
  }

  return events;
}

// Helper functions
function startReasoning(state, emit, idx) {
  if (!state.reasoningId || state.reasoningDone) {
    state.reasoningIndex = state.nextOutputIndex ?? 0;
    state.nextOutputIndex = state.reasoningIndex + 1;
    state.reasoningId = `rs_${state.responseId}_${state.reasoningIndex}`;
    state.reasoningDone = false;
    state.reasoningBuf = [];
    
    emit("response.output_item.added", {
      type: "response.output_item.added",
      output_index: state.reasoningIndex,
      item: { id: state.reasoningId, type: RESPONSES_ITEM.REASONING, status: "in_progress", summary: [] }
    });

    emit("response.reasoning_summary_part.added", {
      type: "response.reasoning_summary_part.added",
      item_id: state.reasoningId,
      output_index: state.reasoningIndex,
      summary_index: 0,
      part: { type: RESPONSES_ITEM.SUMMARY_TEXT, text: "" }
    });
    state.reasoningPartAdded = true;
  }
}

function emitReasoningDelta(state, emit, text) {
  if (!text) return;
  if (!Array.isArray(state.reasoningBuf)) state.reasoningBuf = state.reasoningBuf ? [state.reasoningBuf] : [];
  state.reasoningBuf.push(text);
  emit("response.reasoning_summary_text.delta", {
    type: "response.reasoning_summary_text.delta",
    item_id: state.reasoningId,
    output_index: state.reasoningIndex,
    summary_index: 0,
    delta: text
  });
}

function closeReasoning(state, emit) {
  if (state.reasoningId && !state.reasoningDone) {
    state.reasoningDone = true;
    const text = Array.isArray(state.reasoningBuf) ? state.reasoningBuf.join("") : state.reasoningBuf || "";
    state.reasoningBuf = [];
    
    emit("response.reasoning_summary_text.done", {
      type: "response.reasoning_summary_text.done",
      item_id: state.reasoningId,
      output_index: state.reasoningIndex,
      summary_index: 0,
      text
    });

    emit("response.reasoning_summary_part.done", {
      type: "response.reasoning_summary_part.done",
      item_id: state.reasoningId,
      output_index: state.reasoningIndex,
      summary_index: 0,
      part: { type: RESPONSES_ITEM.SUMMARY_TEXT, text }
    });

    const item = {
      id: state.reasoningId,
      type: RESPONSES_ITEM.REASONING,
      status: "completed",
      summary: [{ type: RESPONSES_ITEM.SUMMARY_TEXT, text }]
    };

    emit("response.output_item.done", {
      type: "response.output_item.done",
      output_index: state.reasoningIndex,
      item
    });

    recordCompletedOutputItem(state, state.reasoningIndex, item);
  }
}

function emitTextContent(state, emit, idx, content, refusal = false) {
  state.msgOutputIndexes ??= {};
  if (!state.msgItemAdded[idx] || state.msgItemDone[idx]) {
    state.msgOutputIndexes[idx] = state.nextOutputIndex ?? 0;
    state.nextOutputIndex = state.msgOutputIndexes[idx] + 1;
    state.msgItemAdded[idx] = true;
    state.msgItemDone[idx] = false;
    state.msgContentAdded[idx] = false;
    state.msgTextBuf[idx] = [];
    state.msgRefusal ??= {};
    state.msgRefusal[idx] = refusal;
    const msgId = `msg_${state.responseId}_${state.msgOutputIndexes[idx]}`;
    
    emit("response.output_item.added", {
      type: "response.output_item.added",
      output_index: state.msgOutputIndexes[idx],
      item: { id: msgId, type: RESPONSES_ITEM.MESSAGE, status: "in_progress", content: [], role: ROLE.ASSISTANT }
    });
  }

  if (!state.msgContentAdded[idx]) {
    state.msgContentAdded[idx] = true;
    
    emit("response.content_part.added", {
      type: "response.content_part.added",
      item_id: `msg_${state.responseId}_${state.msgOutputIndexes[idx]}`,
      output_index: state.msgOutputIndexes[idx],
      content_index: 0,
      part: refusal ? { type: RESPONSES_ITEM.REFUSAL, refusal: "" } : { type: RESPONSES_ITEM.OUTPUT_TEXT, annotations: [], logprobs: [], text: "" }
    });
  }

  const event = refusal ? "response.refusal.delta" : "response.output_text.delta";
  emit(event, {
    type: event,
    item_id: `msg_${state.responseId}_${state.msgOutputIndexes[idx]}`,
    output_index: state.msgOutputIndexes[idx],
    content_index: 0,
    delta: content,
    ...(!refusal ? { logprobs: [] } : {})
  });

  (state.msgTextBuf[idx] ??= []).push(content);
}

function closeMessage(state, emit, idx) {
  if (state.msgItemAdded[idx] && !state.msgItemDone[idx]) {
    state.msgItemDone[idx] = true;
    const fullText = Array.isArray(state.msgTextBuf[idx]) ? state.msgTextBuf[idx].join("") : state.msgTextBuf[idx] || "";
    delete state.msgTextBuf[idx];
    const outputIndex = state.msgOutputIndexes[idx];
    const msgId = `msg_${state.responseId}_${outputIndex}`;

    const refusal = state.msgRefusal?.[idx];
    const event = refusal ? "response.refusal.done" : "response.output_text.done";
    const part = refusal ? { type: RESPONSES_ITEM.REFUSAL, refusal: fullText }
      : { type: RESPONSES_ITEM.OUTPUT_TEXT, annotations: [], logprobs: [], text: fullText };
    emit(event, {
      type: event, item_id: msgId, output_index: outputIndex, content_index: 0,
      ...(refusal ? { refusal: fullText } : { text: fullText, logprobs: [] })
    });
    emit("response.content_part.done", {
      type: "response.content_part.done", item_id: msgId, output_index: outputIndex, content_index: 0, part
    });
    const item = {
      id: msgId, type: RESPONSES_ITEM.MESSAGE, status: "completed", content: [part], role: ROLE.ASSISTANT
    };

    emit("response.output_item.done", {
      type: "response.output_item.done",
      output_index: outputIndex,
      item
    });

    recordCompletedOutputItem(state, outputIndex, item);
  }
}

function extractCustomToolInput(argumentsText) {
  if (typeof argumentsText !== "string") return "";
  try {
    const parsed = JSON.parse(argumentsText);
    if (parsed && typeof parsed === "object" && typeof parsed.input === "string") return parsed.input;
  } catch { /* incomplete or raw freeform input */ }
  return argumentsText;
}

function emitArguments(emit, tool, delta) {
  emit("response.function_call_arguments.delta", {
    type: "response.function_call_arguments.delta", item_id: `fc_${tool.id}`,
    output_index: tool.outputIndex, delta
  });
}

// A later parallel call may already have arguments while the first name is
// still fragmented. Announce immutable starts in arrival order, never by the
// numeric value of a sparse Chat index or by the order arguments arrived.
function startReadyTools(state, emit, finishing = false) {
  const pending = state.pendingResponseStarts;
  if (!pending) return;
  while (state.nextResponseStart < pending.length) {
    const tool = pending[state.nextResponseStart];
    if (!finishing && (!tool.id || !tool.ready)) break;
    state.nextResponseStart++;
    if (!tool.id || !tool.name) continue;
    tool.started = true;
    tool.name = state.toolNameMap?.get(tool.name) || tool.name;
    tool.custom = state.customToolNames?.has(tool.name);
    const { custom, id, outputIndex } = tool;
    emit("response.output_item.added", {
      type: "response.output_item.added", output_index: outputIndex,
      item: { id: `${custom ? "ctc" : "fc"}_${id}`,
        type: custom ? RESPONSES_ITEM.CUSTOM_TOOL_CALL : RESPONSES_ITEM.FUNCTION_CALL,
        status: "in_progress", ...(custom ? { input: "" } : { arguments: "" }),
        call_id: id, ...responsesToolIdentity(state.toolNameMap, tool.name) }
    });
    if (!custom && tool.args.length) emitArguments(emit, tool, tool.args.join(""));
  }
  if (state.nextResponseStart === pending.length) {
    pending.length = 0;
    state.nextResponseStart = 0;
  }
}

function emitToolCall(state, emit, tc) {
  const idx = tc.index ?? 0;
  const calls = state.responseCalls ??= new Map();
  let tool = calls.get(idx);
  if (!tool) {
    if (calls.size >= SSE_LIMITS.outputItems) throw new RangeError("Upstream tool count exceeds limit");
    const outputIndex = state.nextOutputIndex ?? 0;
    state.nextOutputIndex = outputIndex + 1;
    tool = { outputIndex, name: "", args: [], started: false };
    calls.set(idx, tool);
    (state.pendingResponseStarts ??= []).push(tool);
    state.nextResponseStart ??= 0;
  }
  const args = tc.function?.arguments;
  if (args) {
    tool.args.push(args);
    if (tool.started && !tool.custom) emitArguments(emit, tool, args);
  }
  if (!tool.started) {
    if (tc.id) tool.id = tc.id;
    if (tc.function?.name) tool.name += tc.function.name;
    tool.ready = isCompleteToolName(state, tool.name, tool.args.length > 0);
  }
}

function closeToolCall(state, emit, tool) {
  if (!tool.started) return;
  const { custom, id, outputIndex } = tool;
  const args = tool.args.length ? tool.args.join("") : "{}";
  tool.args = null;
  const input = custom ? extractCustomToolInput(args) : null;
  const itemId = `${custom ? "ctc" : "fc"}_${id}`;
  if (custom) {
    emit("response.custom_tool_call_input.delta", {
      type: "response.custom_tool_call_input.delta", item_id: itemId, output_index: outputIndex, delta: input
    });
    emit("response.custom_tool_call_input.done", {
      type: "response.custom_tool_call_input.done", item_id: itemId, output_index: outputIndex, input
    });
  } else {
    emit("response.function_call_arguments.done", {
      type: "response.function_call_arguments.done", item_id: itemId, output_index: outputIndex, arguments: args
    });
  }
  const item = {
    id: itemId, type: custom ? RESPONSES_ITEM.CUSTOM_TOOL_CALL : RESPONSES_ITEM.FUNCTION_CALL,
    status: incompleteReason(state) ? "incomplete" : "completed",
    ...(custom ? { input } : { arguments: args }),
    call_id: id, ...responsesToolIdentity(state.toolNameMap, tool.name)
  };
  emit("response.output_item.done", { type: "response.output_item.done", output_index: outputIndex, item });
  recordCompletedOutputItem(state, outputIndex, item);
}

function incompleteReason(state) {
  if (state.responsesFinishReason === OPENAI_FINISH.LENGTH) return "max_output_tokens";
  if (state.responsesFinishReason === OPENAI_FINISH.CONTENT_FILTER) return OPENAI_FINISH.CONTENT_FILTER;
  return null;
}

// response.completed carries the finished Response object, so response.output has
// to repeat the items already delivered in response.output_item.done. Clients that
// build their final result from the terminal event (GitHub Copilot CLI, the OpenAI
// SDK "final response" helpers) otherwise treat the turn as empty even though the
// text was streamed - see issue #4307.
//
// Keyed by the unique output_index allocated when each item is opened, so repeated
// closes cannot duplicate an item and response.output preserves item-added order.
// Lazily created because stream.js can hand us a state it built itself rather
// than one from initState().
function recordCompletedOutputItem(state, outputIndex, item) {
  state.completedOutputItems ??= new Map();
  const index = Number.isInteger(outputIndex) ? outputIndex : Number.parseInt(outputIndex, 10) || 0;
  state.completedOutputItems.set(index, item);
}

function collectCompletedOutputItems(state) {
  const recorded = state.completedOutputItems;
  if (!(recorded instanceof Map) || recorded.size === 0) return [];
  return [...recorded.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([, item]) => item);
}

function sendCompleted(state, emit) {
  if (!state.completedSent) {
    state.completedSent = true;
    const incomplete = incompleteReason(state);
    const error = state.responsesSchemaError ?? null;
    const event = error ? "response.failed" : incomplete ? "response.incomplete" : "response.completed";
    emit(event, {
      type: event,
      response: {
        id: state.responseId,
        object: "response",
        created_at: state.created,
        status: error ? "failed" : incomplete ? "incomplete" : "completed",
        ...(incomplete ? { incomplete_details: { reason: incomplete } } : {}),
        background: false,
        error,
        output: error ? [] : collectCompletedOutputItems(state),
        ...(state.serviceTier ? { service_tier: state.serviceTier } : {}),
        ...(state.responsesUsage ? { usage: state.responsesUsage } : {})
      }
    });
  }
}

function flushEvents(state) {
  if (state.completedSent || state.responseErrorSent || !state.responsesFinishReason) return [];
  
  const events = [];
  const nextSeq = () => ++state.seq;
  const emit = (eventType, data) => {
    data.sequence_number = nextSeq();
    events.push({ event: eventType, data });
  };

  sendCompleted(state, emit);
  
  return events;
}

function responsesFinishReason(response, hasTools, incomplete = false) {
  if (incomplete || response?.status === "incomplete") {
    return response?.incomplete_details?.reason === OPENAI_FINISH.CONTENT_FILTER
      ? OPENAI_FINISH.CONTENT_FILTER : OPENAI_FINISH.LENGTH;
  }
  return hasTools ? OPENAI_FINISH.TOOL_CALLS : OPENAI_FINISH.STOP;
}

function responseTool(state, data) {
  const { item, output_index: outputIndex } = data;
  const itemId = data.item_id || item?.id;
  // Item IDs and execution IDs are different key spaces. A provider may
  // legitimately use one call's ID as the next call's item ID.
  state.responsesToolsByIndex ??= new Map();
  state.responsesToolsById ??= new Map();
  state.responsesToolsByCall ??= new Map();
  state.responsesOpenTools ??= new Set();
  let tool = state.responsesToolsById.get(itemId) || state.responsesToolsByCall.get(item?.call_id);
  if (!tool && outputIndex != null) {
    const indexed = state.responsesToolsByIndex.get(outputIndex);
    if (indexed && (!itemId || !indexed.itemId || indexed.itemId === itemId) &&
        (!item?.call_id || !indexed.callId || indexed.callId === item.call_id)) tool = indexed;
  }
  if (!tool && !item && outputIndex == null && !itemId && state.responsesOpenTools.size === 1) {
    tool = state.responsesOpenTools.values().next().value;
  }
  if (!tool && item) {
    const index = state.toolCallIndex++;
    if (index >= SSE_LIMITS.outputItems) throw new RangeError("Upstream tool count exceeds limit");
    const custom = item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL;
    const initial = custom ? item.input : item.arguments;
    tool = { index, id: item.call_id || itemId || fallbackToolCallId(index),
      name: state.toolNameMap?.get(item.name) || item.name || "", custom,
      initial, parts: [], chars: 0 };
    if (typeof initial === "string" && initial) reserveArgumentChars(state, initial.length);
    state.responsesOpenTools.add(tool);
  }
  if (!tool || tool.done) return null;
  if (itemId && !tool.itemId) {
    tool.itemId = itemId;
    state.responsesToolsById.set(itemId, tool);
  }
  if (item?.call_id && !tool.callId) {
    tool.callId = item.call_id;
    state.responsesToolsByCall.set(item.call_id, tool);
  }
  if (outputIndex != null && tool.outputIndex == null) {
    tool.outputIndex = outputIndex;
    state.responsesToolsByIndex.set(outputIndex, tool);
  }
  return tool;
}

function responseToolChunks(tool, state, args) {
  if (!tool) return [];
  const meta = { id: state.chatId, created: state.created, model: state.model || MODEL_FALLBACK };
  const results = [];
  if (!tool.started) {
    tool.started = true;
    results.push(buildChunk(meta, { tool_calls: [{ index: tool.index, id: tool.id,
      type: OPENAI_BLOCK.FUNCTION, function: { name: tool.name, arguments: "" } }] }));
  }
  if (typeof args === "string" && args) {
    results.push(buildChunk(meta, { tool_calls: [{ index: tool.index, function: { arguments: args } }] }));
  }
  return results;
}

function reserveArgumentChars(state, chars) {
  state.pendingArgumentChars = (state.pendingArgumentChars || 0) + chars;
  if (state.pendingArgumentChars > SSE_LIMITS.eventChars) throw new RangeError("Pending upstream tool arguments exceed limit");
}

function responseToolDelta(tool, state, delta, custom) {
  if (!tool || tool.custom !== custom || typeof delta !== "string" || !delta) return null;
  reserveArgumentChars(state, delta.length);
  state.pendingArgumentParts = (state.pendingArgumentParts || 0) + 1;
  if (state.pendingArgumentParts > SSE_LIMITS.outputItems) throw new RangeError("Pending upstream tool arguments exceed limit");
  tool.parts.push(delta);
  tool.chars += delta.length;
  return custom ? null : responseToolChunks(tool, state, delta);
}

function completeResponseTool(tool, state, item) {
  if (!tool) return [];
  // Only a native snapshot can supply a missing suffix. Never deduplicate
  // actual argument deltas or splice together inconsistent JSON spellings.
  const snapshot = (tool.custom ? item.input : item.arguments) ?? tool.initial;
  let value = snapshot;
  if (tool.parts.length) {
    let offset = 0;
    const extendsDeltas = typeof snapshot === "string" && snapshot.length > tool.chars &&
      tool.parts.every(part => {
        const matches = snapshot.startsWith(part, offset);
        offset += part.length;
        return matches;
      });
    if (tool.custom) value = extendsDeltas ? snapshot : tool.parts.join("");
    else value = extendsDeltas ? snapshot.slice(tool.chars) : null;
    state.pendingArgumentChars -= tool.chars;
    state.pendingArgumentParts -= tool.parts.length;
  }
  if (typeof tool.initial === "string" && tool.initial) state.pendingArgumentChars -= tool.initial.length;
  tool.done = true;
  state.responsesOpenTools.delete(tool);
  tool.parts = tool.initial = null;
  return responseToolChunks(tool, state, tool.custom ? JSON.stringify({ input: value ?? "" }) : value);
}

/**
 * Translate OpenAI Responses API chunk to OpenAI Chat Completions format
 * This is for when Codex returns data and we need to send it to an OpenAI-compatible client
 */
export function openaiResponsesToOpenAIResponse(chunk, state) {
  if (!chunk || state.finishReasonSent) return null;

  // Handle different event types from Responses API
  const eventType = chunk.type || chunk.event;
  const data = chunk.data || chunk;
  state.serviceTier = getResponseServiceTier(data) ?? state.serviceTier;

  // Initialize state
  if (!state.started) {
    state.started = true;
    state.chatId = `chatcmpl-${Date.now()}`;
    state.created = Math.floor(Date.now() / 1000);
    state.toolCallIndex = 0;
  }

  const terminalEvent = ["response.completed", "response.done", "response.incomplete"].includes(eventType);
  const reasoning = terminalEvent ? "" : captureResponsesReasoning(chunk, state);
  const reasoningChunk = reasoning ? buildChunk(
    { id: state.chatId, created: state.created, model: state.model || MODEL_FALLBACK },
    reasoningDelta(reasoning)
  ) : null;
  const textChunks = terminalEvent ? [] : captureResponsesText(chunk, state).map(part => buildChunk(
    { id: state.chatId, created: state.created, model: state.model || MODEL_FALLBACK },
    part.type === RESPONSES_ITEM.REFUSAL ? { refusal: part.text } : { content: part.text }
  ));

  const toolItem = data.item;
  const isToolItem = toolItem?.type === RESPONSES_ITEM.FUNCTION_CALL || toolItem?.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL;
  if (eventType === "response.output_item.added" && isToolItem) {
    return responseToolChunks(responseTool(state, data), state);
  }
  if (eventType === "response.function_call_arguments.delta" || eventType === "response.custom_tool_call_input.delta") {
    return responseToolDelta(responseTool(state, data), state, data.delta, eventType === "response.custom_tool_call_input.delta");
  }
  if (eventType === "response.function_call_arguments.done" || eventType === "response.custom_tool_call_input.done") {
    const custom = eventType === "response.custom_tool_call_input.done";
    const tool = responseTool(state, data);
    if (tool?.custom !== custom || typeof (custom ? data.input : data.arguments) !== "string") return null;
    return completeResponseTool(tool, state, data);
  }
  if (eventType === "response.output_item.done" && isToolItem) {
    return completeResponseTool(responseTool(state, data), state, toolItem);
  }

  // Response completed
  if (terminalEvent) {
    const pendingOutput = [];
    for (const [outputIndex, item] of (data.response?.output || []).entries()) {
      if (item.type === RESPONSES_ITEM.FUNCTION_CALL || item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL) {
        const tool = responseTool(state, { item, output_index: outputIndex });
        pendingOutput.push(...completeResponseTool(tool, state, item));
      } else {
        const snapshot = { type: "response.output_item.done", item, output_index: outputIndex };
        const unseenReasoning = captureResponsesReasoning(snapshot, state);
        if (unseenReasoning) pendingOutput.push(buildChunk(
          { id: state.chatId, created: state.created, model: state.model || MODEL_FALLBACK },
          reasoningDelta(unseenReasoning)
        ));
        for (const part of captureResponsesText(snapshot, state)) pendingOutput.push(buildChunk(
          { id: state.chatId, created: state.created, model: state.model || MODEL_FALLBACK },
          part.type === RESPONSES_ITEM.REFUSAL ? { refusal: part.text } : { content: part.text }
        ));
      }
    }
    // Some compatible providers omit output_item.done and do not repeat
    // streamed tools in the terminal output array.
    if (state.responsesOpenTools) for (const tool of state.responsesOpenTools) {
      if (tool.parts.length || tool.initial) pendingOutput.push(...completeResponseTool(tool, state, {}));
    }
    // Extract usage from response.completed event
    const responseUsage = data.response?.usage;
    if (responseUsage && typeof responseUsage === "object") {
      // Input is already inclusive of cache reads/writes. Preserve native
      // 30m/12h subsets through the shared normalizer; never add them as extra
      // Anthropic-style input or invent a missing lifetime split.
      state.usage = toOpenAIUsage({
        ...responseUsage,
        cached_tokens: responseUsage.input_tokens_details?.cached_tokens ?? responseUsage.cache_read_input_tokens ?? responseUsage.cached_tokens,
      }, "responses");
    }
    
    state.finishReasonSent = true;
    state.finishReason = responsesFinishReason(data.response, state.toolCallIndex > 0, eventType === "response.incomplete");
    const finalChunk = buildChunk(
      { id: state.chatId, created: state.created, model: state.model || MODEL_FALLBACK },
      {},
      state.finishReason
    );
    if (state.usage && typeof state.usage === "object") finalChunk.usage = state.usage;
    if (state.serviceTier) finalChunk.service_tier = state.serviceTier;
    if (!pendingOutput.length) return finalChunk;
    pendingOutput.push(finalChunk);
    return pendingOutput;
  }

  // Error events from Responses API (e.g. model_not_found)
  if (eventType === "error" || eventType === "response.failed") {
    const failure = extractResponseError(data);
    if (!failure) return null;
    state.error = failure.error;
    state.finishReasonSent = true;
    return responseErrorToClient(FORMATS.OPENAI, failure, state);
  }

  return textChunks.length ? textChunks : reasoningChunk;
}

/**
 * Convert a completed Responses-API JSON body (`object:"response"`) into an
 * OpenAI Chat Completions response. Used when a chat-native client talks to a
 * provider that only speaks the Responses transport (e.g. OpenCode zen muse)
 * and the upstream answered non-streaming.
 */
export function openaiResponsesObjectToCompletion(body) {
  if (!body || typeof body !== "object" || body.object !== "response") return body;
  const output = Array.isArray(body.output) ? body.output : [];

  let content = "";
  let reasoning = "";
  const toolCalls = [];
  let refusal = "";

  for (const item of output) {
    if (item?.type === RESPONSES_ITEM.MESSAGE && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (part?.type === RESPONSES_ITEM.OUTPUT_TEXT && typeof part.text === "string") {
          content += part.text;
        }
        if (part?.type === RESPONSES_ITEM.REFUSAL && typeof part.refusal === "string") refusal += part.refusal;
      }
    } else if (item?.type === RESPONSES_ITEM.REASONING) {
      reasoning += extractResponsesReasoningText(item);
    } else if (item?.type === RESPONSES_ITEM.FUNCTION_CALL || item?.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL) {
      toolCalls.push({
        id: item.call_id || item.id || fallbackToolCallId(toolCalls.length),
        type: OPENAI_BLOCK.FUNCTION,
        function: {
          name: item.name,
          arguments: item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL
            ? JSON.stringify({ input: item.input ?? "" })
            : typeof item.arguments === "string" ? item.arguments : JSON.stringify(item.arguments ?? {}),
        },
      });
    }
  }

  const message = { role: ROLE.ASSISTANT, content };
  if (reasoning) message.reasoning_content = reasoning;
  if (refusal) message.refusal = refusal;
  if (toolCalls.length > 0) message.tool_calls = toolCalls;

  const usageIn = body.usage?.input_tokens;
  const usageOut = body.usage?.output_tokens;
  const completion = {
    id: body.id || `chatcmpl-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: body.model,
    ...(getResponseServiceTier(body) ? { service_tier: body.service_tier } : {}),
    choices: [{
      index: 0,
      message,
      finish_reason: responsesFinishReason(body, toolCalls.length > 0),
    }],
  };
  if (usageIn != null || usageOut != null) {
    completion.usage = {
      prompt_tokens: usageIn || 0,
      completion_tokens: usageOut || 0,
      total_tokens: body.usage?.total_tokens ?? (usageIn || 0) + (usageOut || 0),
      ...(body.usage?.input_tokens_details ? { prompt_tokens_details: body.usage.input_tokens_details } : {}),
      ...(body.usage?.output_tokens_details ? { completion_tokens_details: body.usage.output_tokens_details } : {}),
    };
  }
  normalizeResponseIdentity(completion);
  return completion;
}

// Register both directions
register(FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES, null, openaiToOpenAIResponsesResponse);
register(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI, null, openaiResponsesToOpenAIResponse);
