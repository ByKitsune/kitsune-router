import { responsesToolIdentity, restoredCustomNames } from "../concerns/responsesNamespaces.js";
/**
 * Translator: OpenAI Chat Completions → OpenAI Responses API (response)
 * Converts streaming chunks from Chat Completions to Responses API events
 */
import { register } from "../index.js";
import { FORMATS, isGoogleFormat } from "../formats.js";
import { responsesAnnotations } from "../concerns/googleGrounding.js";
import { googleTimestamp } from "../concerns/googleResponse.js";
import { buildChunk } from "../concerns/chunk.js";
import { toOpenAIUsage } from "../concerns/usage.js";
import { toResponsesUsage } from "../concerns/responsesUsage.js";
import { parseChatToolInput } from "../../utils/chatToolCalls.js";
import { reasoningDelta, extractReasoningText, extractResponsesReasoningText, captureResponsesReasoning } from "../concerns/reasoning.js";
import { CLAUDE_REFUSAL_ERROR, malformedFunctionCallFailure, responsesIncompleteDetails, responsesIncompleteReason, responsesMessagePhase, responsesSchemaError } from "../concerns/finishReason.js";
import { captureResponsesText, chatTextFields, splitChatThinking } from "../concerns/responsesText.js";
import { ROLE, OPENAI_BLOCK, RESPONSES_ITEM, RESPONSES_TOOL, OPENAI_FINISH, MODEL_FALLBACK } from "../schema/index.js";
import { isCompleteToolName } from "../../utils/toolCompressor.js";
import { extractResponseError, responseErrorToClient } from "../concerns/responseError.js";
import { getResponseServiceTier } from "../../providers/serviceTiers.js";
import { normalizeResponseIdentity } from "../../utils/streamHelpers.js";
import { SSE_LIMITS } from "../../utils/sse.js";


export function openaiToOpenAIResponsesResponse(chunk, state = {}) {
  state.seq ??= 0;
  state.responseId ??= `resp_${Date.now()}`;
  state.created ??= Math.floor(Date.now() / 1000);
  state.msgOutputIndexes ??= {};
  state.msgItemAdded ??= {};
  state.msgItemDone ??= {};
  state.msgContentAdded ??= {};
  state.msgTextBuf ??= {};
  if (state.completedSent || state.responseErrorSent) return [];
  if (Array.isArray(state.customToolNames)) state.customToolNames = restoredCustomNames(state.customToolNames, state.toolNameMap);

  // Commit sequence numbers only if this whole batch can be returned. A
  // rejected batch must not leave a gap before the transport's failure event.
  const events = [];
  const emit = (event, data) => {
    data.sequence_number = state.seq + events.length;
    events.push({ event, data });
  };
  if (chunk) translateChatChunk(chunk, state, emit);
  else flushEvents(state, emit);
  state.seq += events.length;
  return events;
}

function translateChatChunk(chunk, state, emit) {
  state.serviceTier = getResponseServiceTier(chunk) ?? state.serviceTier;
  state.responsesModel ||= state.responseModel || state.model || (identified(chunk.model) ? chunk.model : undefined);

  // Capture usage before the choices guard: OpenAI may send it in a trailer
  // whose choices array is empty.
  const responseUsage = toResponsesUsage(chunk.usage);
  if (responseUsage) state.responsesUsage = responseUsage;

  if (!chunk.choices?.length || (state.completionPending && !state.waitingForToolArgs)) {
    if (state.completionPending && responseUsage && (!state.waitingForToolArgs ||
        (responseUsage.input_tokens != null && responseUsage.output_tokens != null))) flushEvents(state, emit);
    return;
  }

  const choice = chunk.choices.length > 1
    ? chunk.choices.find(candidate => (candidate.index ?? 0) === 0) || chunk.choices[0] : chunk.choices[0];
  const idx = choice.index ?? 0;
  const delta = choice.delta ?? choice.message ?? {};
  validateResponsesTools(delta.tool_calls);
  if (isGoogleFormat(state.targetFormat) && delta.annotations?.length) state.geminiAnnotations = delta.annotations;

  if (state.waitingForToolArgs) {
    // Some compatible providers repeat finish_reason on every continuation.
    // Wait for the trailer/flush instead of reparsing a growing input each time.
    if (responsesIncompleteReason(choice.finish_reason) && state.responsesFinishReason !== OPENAI_FINISH.CONTENT_FILTER) {
      state.responsesFinishReason = choice.finish_reason;
    }
    for (const tc of delta.tool_calls || []) emitToolCall(state, emit, tc, idx);
    startReadyTools(state, emit);
    const { refusal } = chatTextFields(delta);
    if (typeof refusal === "string" && refusal) emitTextContent(state, emit, `refusal_${idx}`, refusal, true);
    return;
  }

  // Emit initial events
  if (!state.started) {
    state.started = true;
    if (isGoogleFormat(state.targetFormat)) {
      if (chunk.id) state.responseId = `resp_${chunk.id.replace(/^chatcmpl-/, "")}`;
      if (chunk.created != null) state.created = chunk.created;
    } else if (chunk.id) state.responseId = `resp_${chunk.id}`;
    
    emit("response.created", {
      type: "response.created",
      response: {
        id: state.responseId,
        object: "response",
        ...(state.responsesModel && { model: state.responsesModel }),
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
        ...(state.responsesModel && { model: state.responsesModel }),
        created_at: state.created,
        status: "in_progress"
      }
    });
  }

  const reasoningText = extractReasoningText(delta);
  const phase = responsesMessagePhase(delta.phase);
  if (state.thinkingChoice !== idx || (phase && phase !== state.msgPhases?.[idx])) {
    if (state.thinkingTail) emitChatText(state, emit, state.thinkingChoice, "", true);
    state.thinkingClose = null;
  }
  if (reasoningText) {
    startReasoning(state, emit, idx);
    emitReasoningDelta(state, emit, reasoningText);
  }

  if (phase) {
    state.msgPhases ??= {};
    if (state.msgPhases[idx] && state.msgPhases[idx] !== phase) closeMessage(state, emit, idx);
    state.msgPhases[idx] = phase;
  }

  const { content, refusal } = chatTextFields(delta);
  if (typeof content === "string" && content) emitChatText(state, emit, idx, content, false);
  if (refusal || delta.tool_calls?.length || choice.finish_reason) {
    if (state.thinkingTail) emitChatText(state, emit, state.thinkingChoice, "", true);
    state.thinkingClose = null;
  }
  if (typeof refusal === "string" && refusal) {
    closeReasoning(state, emit);
    closeMessage(state, emit, idx);
    emitTextContent(state, emit, `refusal_${idx}`, refusal, true);
  }

  // Handle tool_calls (empty array is truthy; require a real call)
  if (delta.tool_calls && delta.tool_calls.length) {
    closeReasoning(state, emit);
    closeMessage(state, emit, idx, OPENAI_FINISH.TOOL_CALLS);
    closeMessage(state, emit, `refusal_${idx}`);
    for (const tc of delta.tool_calls) emitToolCall(state, emit, tc, idx);
    startReadyTools(state, emit);
  }

  // Handle finish_reason
  if (choice.finish_reason) {
    state.responsesFinishReason = choice.finish_reason;
    state.responsesSchemaError = responsesSchemaError(choice.finish_reason);
    if (!state.responsesSchemaError) {
      for (const i in state.msgItemAdded) closeMessage(state, emit, i, choice.finish_reason);
      closeReasoning(state, emit, choice.finish_reason);
      finishTools(state, emit, false);
    }
    // Every leg receives EOF, so pivots can wait for a separate usage trailer too.
    if (responseUsage?.total_tokens > 0 && !state.waitingForToolArgs) sendCompleted(state, emit);
    else state.completionPending = true;
  }
}

function emitChatText(state, emit, idx, text, final) {
  state.thinkingChoice = idx;
  splitChatThinking(state, text, final, (part, thinking) => {
    if (thinking) {
      startReasoning(state, emit, idx);
      emitReasoningDelta(state, emit, part);
    } else {
      closeReasoning(state, emit);
      closeMessage(state, emit, `refusal_${idx}`);
      emitTextContent(state, emit, idx, part);
    }
  });
}

function nextOutputIndex(state) {
  const index = state.nextOutputIndex ?? 0;
  if (index >= SSE_LIMITS.outputItems) throw new RangeError("Upstream Responses output exceeds limit");
  state.nextOutputIndex = index + 1;
  return index;
}

function startReasoning(state, emit, idx) {
  if (!state.reasoningId || state.reasoningDone) {
    closeMessage(state, emit, idx);
    closeMessage(state, emit, `refusal_${idx}`);
    state.reasoningIndex = nextOutputIndex(state);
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

function closeReasoning(state, emit, finishReason) {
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
      status: responsesIncompleteReason(finishReason) ? "incomplete" : "completed",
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
    state.msgOutputIndexes[idx] = nextOutputIndex(state);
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
      item: { id: msgId, type: RESPONSES_ITEM.MESSAGE, status: "in_progress", content: [], role: ROLE.ASSISTANT,
        ...(state.msgPhases?.[idx] ? { phase: state.msgPhases[idx] } : {}) }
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

function closeMessage(state, emit, idx, finishReason) {
  if (state.msgItemAdded[idx] && !state.msgItemDone[idx]) {
    state.msgItemDone[idx] = true;
    const fullText = Array.isArray(state.msgTextBuf[idx]) ? state.msgTextBuf[idx].join("") : state.msgTextBuf[idx] || "";
    delete state.msgTextBuf[idx];
    const outputIndex = state.msgOutputIndexes[idx];
    const msgId = `msg_${state.responseId}_${outputIndex}`;

    const refusal = state.msgRefusal?.[idx];
    const event = refusal ? "response.refusal.done" : "response.output_text.done";
    const annotations = responsesAnnotations(state.geminiAnnotations, state.geminiTextOffset ?? 0, fullText.length);
    if (!refusal && isGoogleFormat(state.targetFormat)) {
      state.geminiTextOffset = (state.geminiTextOffset || 0) + fullText.length;
      for (const [index, annotation] of annotations.entries()) {
        emit("response.output_text.annotation.added", {
          type: "response.output_text.annotation.added", item_id: msgId, output_index: outputIndex, content_index: 0,
          annotation_index: index, annotation,
        });
      }
    }
    const part = refusal ? { type: RESPONSES_ITEM.REFUSAL, refusal: fullText }
      : { type: RESPONSES_ITEM.OUTPUT_TEXT, annotations, logprobs: [], text: fullText };
    emit(event, {
      type: event, item_id: msgId, output_index: outputIndex, content_index: 0,
      ...(refusal ? { refusal: fullText } : { text: fullText, logprobs: [] })
    });
    emit("response.content_part.done", {
      type: "response.content_part.done", item_id: msgId, output_index: outputIndex, content_index: 0, part
    });
    const phase = !refusal && responsesMessagePhase(state.msgPhases?.[idx], finishReason);
    if (state.msgPhases) delete state.msgPhases[idx];
    const item = {
      id: msgId, type: RESPONSES_ITEM.MESSAGE, status: responsesIncompleteReason(finishReason) ? "incomplete" : "completed",
      content: [part], role: ROLE.ASSISTANT,
      ...(phase ? { phase } : {}),
    };

    emit("response.output_item.done", {
      type: "response.output_item.done",
      output_index: outputIndex,
      item
    });

    recordCompletedOutputItem(state, outputIndex, item);
  }
}

const identified = value => typeof value === "string" && !!value.trim();

function invalidCall() {
  const { error } = malformedFunctionCallFailure();
  throw Object.assign(new Error(error.message), { code: error.code });
}

export function validateResponsesTools(calls, finish) {
  if ((calls != null && !Array.isArray(calls)) || (finish === OPENAI_FINISH.TOOL_CALLS && !calls?.length)) invalidCall();
}

// A Chat function carries a JSON object; a native Chat custom tool carries
// literal text, even if it looks exactly like the bridge's {"input":...}
// envelope. A nonempty malformed object must never turn into an empty call.
function toolInput(raw, custom, nativeCustom, incomplete) {
  if (nativeCustom) return typeof raw === "string" ? raw : incomplete && raw == null ? "" : null;
  if (raw == null || raw === "") return incomplete ? "" : null;
  const parsed = parseChatToolInput(raw);
  if (!parsed && !(incomplete && typeof raw === "string")) return null;
  if (custom && typeof parsed?.input === "string") return parsed.input;
  if (custom && !incomplete && Object.hasOwn(parsed, "input")) return null;
  return typeof raw === "string" ? raw : JSON.stringify(raw);
}

function toolItem(id, name, custom, value, names, status) {
  return {
    id: `${custom ? "ctc" : "fc"}_${id}`,
    type: custom ? RESPONSES_ITEM.CUSTOM_TOOL_CALL : RESPONSES_ITEM.FUNCTION_CALL,
    status, ...(custom ? { input: value } : { arguments: value }),
    call_id: id, ...responsesToolIdentity(names, name),
  };
}

// Shared by true JSON and forced SSE aggregation. Allocate a local ID only
// after a complete named call has been validated, never for a partial call.
export function bufferedResponsesTool(call, customNames, incomplete, ids, finish) {
  const nativeCustom = !!call?.custom;
  const fn = nativeCustom ? call.custom : call?.function;
  if (!identified(fn?.name) || (nativeCustom && call.function) ||
      (call.type != null && call.type !== (nativeCustom ? RESPONSES_TOOL.CUSTOM : RESPONSES_TOOL.FUNCTION))) invalidCall();
  const custom = nativeCustom || customNames.has(fn.name);
  const raw = nativeCustom ? fn.input : fn.arguments;
  const value = toolInput(raw, custom, nativeCustom, incomplete);
  if (value == null) invalidCall();
  let id = call.id;
  if ((id == null || id === "") && (finish === OPENAI_FINISH.TOOL_CALLS || finish === OPENAI_FINISH.STOP) &&
      !incomplete && raw != null && raw !== "") id = `call_${crypto.randomUUID()}`;
  if (!identified(id) || ids.has(id)) invalidCall();
  ids.add(id);
  return toolItem(id, fn.name, custom, value, customNames, incomplete ? "incomplete" : "completed");
}

function emitArguments(emit, tool, delta) {
  const type = tool.nativeCustom ? "response.custom_tool_call_input.delta" : "response.function_call_arguments.delta";
  emit(type, { type, item_id: tool.itemId, output_index: tool.outputIndex, delta });
}

// A later parallel call may already have arguments while the first name is
// still fragmented. Announce immutable starts in arrival order.
function startReadyTools(state, emit, finishing = false, final = false) {
  const pending = state.pendingResponseStarts;
  if (!pending) return;
  const incomplete = responsesIncompleteReason(state.responsesFinishReason);
  while (state.nextResponseStart < pending.length) {
    const tool = pending[state.nextResponseStart];
    if (!finishing && (!tool.id || !tool.ready)) break;
    const ambiguous = !tool.ready && !isCompleteToolName(state, tool.name, true);
    if (!identified(tool.id) || !identified(tool.name) || ambiguous) {
      if (!final && !incomplete) {
        state.waitingForToolArgs = true;
        break;
      }
      // An exact short declaration may itself prefix another valid tool.
      if (!identified(tool.id) || !identified(tool.name) ||
          !(state.customToolNames?.has(tool.name) || state.declaredToolNames?.has(tool.name) || state.toolNameMap?.has(tool.name))) {
        if (!incomplete) invalidCall();
        state.nextResponseStart++;
        continue;
      }
    }
    state.nextResponseStart++;
    tool.started = true;
    tool.outputIndex = nextOutputIndex(state);
    tool.name = state.toolNameMap?.get(tool.name) || tool.name;
    tool.custom = tool.nativeCustom || state.customToolNames?.has(tool.name);
    const item = toolItem(tool.id, tool.name, tool.custom, "", state.toolNameMap, "in_progress");
    tool.itemId = item.id;
    emit("response.output_item.added", {
      type: "response.output_item.added", output_index: tool.outputIndex, item
    });
    if ((!tool.custom || tool.nativeCustom) && tool.args.length) emitArguments(emit, tool, tool.args.join(""));
  }
  if (state.nextResponseStart === pending.length) {
    pending.length = 0;
    state.nextResponseStart = 0;
  }
}

function emitToolCall(state, emit, tc, choiceIndex) {
  const calls = state.responseCalls ??= new Map();
  const byId = state.responseCallIds ??= new Map();
  if (!tc || typeof tc !== "object") invalidCall();
  const id = tc.id;
  const indexed = tc.index != null;
  if (!indexed && !identified(id)) invalidCall();
  const key = indexed ? `${choiceIndex}:${tc.index}` : `id:${id}`;
  let tool = calls.get(key);
  if (!indexed && !tool) tool = byId.get(id);
  if (!tool) {
    if (calls.size >= SSE_LIMITS.outputItems) throw new RangeError("Upstream tool count exceeds limit");
    tool = { choiceIndex, name: "", args: [], started: false };
    calls.set(key, tool);
    (state.pendingResponseStarts ??= []).push(tool);
    state.nextResponseStart ??= 0;
  }
  if (tool.choiceIndex !== choiceIndex) invalidCall();
  if (id != null && id !== "") {
    if (!identified(id) || (byId.has(id) && byId.get(id) !== tool)) invalidCall();
    if (!tool.id) {
      tool.id = id;
      byId.set(id, tool);
    } else if (tool.id !== id) {
      if (tool.started) invalidCall();
      byId.delete(tool.id);
      tool.id += id;
      if (byId.has(tool.id)) invalidCall();
      byId.set(tool.id, tool);
    }
  }
  const kind = tc.type ?? (tc.custom ? RESPONSES_TOOL.CUSTOM : tc.function ? RESPONSES_TOOL.FUNCTION : null);
  if (kind != null) {
    if ((kind !== RESPONSES_TOOL.CUSTOM && kind !== RESPONSES_TOOL.FUNCTION) || (tool.kind && tool.kind !== kind)) invalidCall();
    tool.kind = kind;
    tool.nativeCustom = kind === RESPONSES_TOOL.CUSTOM;
  }
  if (tool.nativeCustom ? tc.function : tc.custom) invalidCall();
  const fn = tool.nativeCustom ? tc.custom : tc.function;
  const args = tool.nativeCustom ? fn?.input : fn?.arguments;
  if ((fn != null && (typeof fn !== "object" || Array.isArray(fn))) ||
      (args != null && typeof args !== "string") || (fn?.name != null && typeof fn.name !== "string")) invalidCall();
  if (args != null) tool.hasInput = true;
  if (args) {
    tool.args.push(args);
    if (tool.started && (!tool.custom || tool.nativeCustom)) emitArguments(emit, tool, args);
  }
  if (!tool.started) {
    if (fn?.name) tool.name += fn.name;
    tool.ready = identified(tool.name) && isCompleteToolName(state, tool.name, tool.args.length > 0);
  } else if (fn?.name && (state.toolNameMap?.get(fn.name) || fn.name) !== tool.name) invalidCall();
}

function finishTools(state, emit, final) {
  if (!state.responseCalls) return validateResponsesTools(null, state.responsesFinishReason);
  startReadyTools(state, emit, true, final);
  if (!final && state.waitingForToolArgs) return;
  const incomplete = responsesIncompleteReason(state.responsesFinishReason);
  // A premature finish is provisional for the whole batch. Don't mark a
  // sibling executable while another call is still waiting on its suffix.
  for (const tool of state.responseCalls.values()) {
    if (!tool.started) continue;
    const input = toolInput(tool.hasInput ? tool.args.join("") : undefined, tool.custom, tool.nativeCustom, incomplete);
    if (input == null) {
      if (final || incomplete) invalidCall();
      state.waitingForToolArgs = true;
      return;
    }
    tool.value = input;
  }
  for (const tool of state.responseCalls.values()) {
    if (!tool.started) continue;
    const { custom, id, outputIndex, itemId, value } = tool;
    const item = toolItem(id, tool.name, custom, value, state.toolNameMap, incomplete ? "incomplete" : "completed");
    if (custom) {
      if (!tool.nativeCustom) emit("response.custom_tool_call_input.delta", {
        type: "response.custom_tool_call_input.delta", item_id: itemId, output_index: outputIndex, delta: value
      });
      emit("response.custom_tool_call_input.done", {
        type: "response.custom_tool_call_input.done", item_id: itemId, output_index: outputIndex, input: value
      });
    } else {
      emit("response.function_call_arguments.done", {
        type: "response.function_call_arguments.done", item_id: itemId, output_index: outputIndex, arguments: value, name: item.name
      });
    }
    tool.args = null;
    emit("response.output_item.done", { type: "response.output_item.done", output_index: outputIndex, item });
    recordCompletedOutputItem(state, outputIndex, item);
  }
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
    const incomplete = responsesIncompleteReason(state.responsesFinishReason);
    const error = state.responsesSchemaError ?? null;
    const event = error ? "response.failed" : incomplete ? "response.incomplete" : "response.completed";
    emit(event, {
      type: event,
      response: {
        id: state.responseId,
        object: "response",
        ...(state.responsesModel && { model: state.responsesModel }),
        created_at: state.created,
        status: error ? "failed" : incomplete ? "incomplete" : "completed",
        ...(incomplete ? { incomplete_details: responsesIncompleteDetails(incomplete) } : {}),
        background: false,
        error: incomplete === OPENAI_FINISH.CONTENT_FILTER ? state[CLAUDE_REFUSAL_ERROR] ?? null : error,
        output: error ? [] : collectCompletedOutputItems(state),
        ...(state.serviceTier ? { service_tier: state.serviceTier } : {}),
        ...(state.responsesUsage ? { usage: state.responsesUsage } : {})
      }
    });
  }
}

function flushEvents(state, emit) {
  if (!state.responsesFinishReason) return;
  if (state.waitingForToolArgs) {
    finishTools(state, emit, true);
    for (const idx in state.msgItemAdded) closeMessage(state, emit, idx, state.responsesFinishReason);
  }
  sendCompleted(state, emit);
}

function responsesFinishReason(response, hasTools, incomplete = false) {
  if (incomplete || response?.status === "incomplete") {
    return response?.incomplete_details?.reason === OPENAI_FINISH.CONTENT_FILTER
      ? OPENAI_FINISH.CONTENT_FILTER : OPENAI_FINISH.LENGTH;
  }
  return hasTools ? OPENAI_FINISH.TOOL_CALLS : OPENAI_FINISH.STOP;
}

function responseTool(state, data, custom, eventType) {
  const terminal = eventType === undefined;
  const opening = eventType === "response.output_item.added";
  const outputIndex = data.output_index;
  const item = terminal || opening || eventType === "response.output_item.done" ? data.item : null;
  const itemId = data.item_id || item?.id;
  const callId = data.call_id || item?.call_id;
  if ((itemId != null && itemId !== "" && !identified(itemId)) || (callId != null && callId !== "" && !identified(callId)) ||
      (item?.id && item.id !== itemId) || (item?.call_id && item.call_id !== callId)) invalidCall();

  // An item ID, an execution ID and a stream slot are independent evidence.
  // The terminal array may compact sparse slots, so its position must never
  // override an explicit identity. A delta with contradictory keys is unsafe.
  const byId = state.responsesToolsById ??= new Map();
  const byCall = state.responsesToolsByCall ??= new Map();
  const byIndex = state.responsesToolsByIndex ??= new Map();
  const open = state.responsesOpenTools ??= new Set();
  const named = byId.get(itemId);
  const called = byCall.get(callId);
  const indexed = byIndex.get(outputIndex);
  let tool = named || called;
  if (named && called && named !== called) invalidCall();
  if (!tool && indexed && (!itemId || !indexed.itemId || itemId === indexed.itemId) &&
      (!callId || !indexed.callId || callId === indexed.callId)) tool = indexed;
  if (!terminal && indexed && indexed !== tool) invalidCall();
  if (!item && outputIndex == null && !itemId && !callId) {
    if (!open.size && (data.delta || data.arguments || data.input)) state.unownedResponseArguments = true;
    if (open.size !== 1) return null;
    tool = open.values().next().value;
  }
  if (!tool) {
    state.responsesToolCount = (state.responsesToolCount || 0) + 1;
    if (state.responsesToolCount > SSE_LIMITS.outputItems) throw new RangeError("Upstream tool count exceeds limit");
    tool = { custom, parts: [], chars: 0, sent: 0 };
    open.add(tool);
  }
  if (tool.custom !== custom || (tool.itemId && itemId && tool.itemId !== itemId) ||
      (tool.callId && callId && tool.callId !== callId) ||
      (!terminal && outputIndex != null && tool.outputIndex != null && tool.outputIndex !== outputIndex)) invalidCall();

  if (itemId && !tool.itemId) {
    tool.itemId = itemId;
    byId.set(itemId, tool);
  }
  if (callId && !tool.callId) {
    tool.callId = callId;
    byCall.set(callId, tool);
  }
  if (!terminal && outputIndex != null && tool.outputIndex == null) {
    tool.outputIndex = outputIndex;
    byIndex.set(outputIndex, tool);
  }
  if (item) {
    if (opening && item.status === "queued") return null;
    if (item.status != null && item.status !== "completed" && !(opening && item.status === "in_progress")) {
      tool.unfinished = state.incompleteResponseTool = true;
      return null;
    }
    tool.announced = true;
  }
  if (tool.unfinished) return null;
  const name = item?.name || (eventType === "response.function_call_arguments.done" && data.name);
  if (name) {
    if (!identified(name)) invalidCall();
    const restored = state.toolNameMap?.get(name) || name;
    if (tool.name && tool.name !== restored) invalidCall();
    tool.name = restored;
  }
  if (tool.done) return null;

  // Some backends send the full input in an argument-done event before the
  // item exposes its name/call_id. Retain that snapshot without publishing a
  // placeholder identity. Only an actual output item authorizes a call.
  const source = item || (eventType.endsWith(".done") ? data : null);
  let snapshot = custom ? source?.input : source?.arguments;
  if (snapshot != null && typeof snapshot !== "string") {
    if (custom || !parseChatToolInput(snapshot)) invalidCall();
    snapshot = JSON.stringify(snapshot);
  }
  if (custom && !opening && typeof snapshot === "string") tool.hasCustomInput = true;
  if (snapshot && opening && !tool.initial) {
    reserveArgumentChars(state, snapshot.length);
    tool.initial = snapshot;
  } else if (snapshot && !opening && snapshot !== tool.snapshot) {
    reserveArgumentChars(state, snapshot.length - (tool.snapshot?.length || 0));
    tool.snapshot = snapshot;
  }
  return tool;
}

function responseToolChunks(tool, state, args) {
  if (!tool?.announced || !tool.callId || !tool.name) return [];
  const meta = { id: state.chatId, created: state.created, model: state.model || MODEL_FALLBACK };
  const results = [];
  if (!tool.started) {
    tool.started = true;
    tool.index = state.toolCallIndex++;
    results.push(buildChunk(meta, { tool_calls: [{ index: tool.index, id: tool.callId,
      type: OPENAI_BLOCK.FUNCTION, function: { name: tool.name, arguments: "" } }] }));
  }
  if (args) {
    tool.sent += args.length;
    results.push(buildChunk(meta, { tool_calls: [{ index: tool.index, function: { arguments: args } }] }));
  }
  return results;
}

function reserveArgumentChars(state, chars) {
  state.pendingArgumentChars = (state.pendingArgumentChars || 0) + chars;
  if (state.pendingArgumentChars > SSE_LIMITS.eventChars) throw new RangeError("Pending upstream tool arguments exceed limit");
}

function responseToolDelta(tool, state, delta) {
  if (!tool || delta == null || delta === "") return null;
  if (typeof delta !== "string") invalidCall();
  reserveArgumentChars(state, delta.length);
  state.pendingArgumentParts = (state.pendingArgumentParts || 0) + 1;
  if (state.pendingArgumentParts > SSE_LIMITS.outputItems) throw new RangeError("Pending upstream tool arguments exceed limit");
  tool.parts.push(delta);
  tool.chars += delta.length;
  if (tool.custom || tool.initial || !tool.announced || !tool.callId || !tool.name) return null;
  return responseToolChunks(tool, state, !tool.sent && tool.parts.length > 1 ? tool.parts.join("") : delta);
}

function completeResponseTool(tool, state, terminal = false, incomplete = false) {
  if (!tool || tool.unfinished) return [];
  if (!tool.announced || !tool.name || !tool.callId) {
    if (!terminal || incomplete) return [];
    // Only call_id identifies the native invocation. Using the output item's
    // id would create a replay which cannot match the original tool call.
    invalidCall();
  }

  let value = tool.snapshot || tool.initial;
  if (tool.parts.length) {
    // A nonempty opener can be a prefix or a preview. Never guess which one
    // from matching delta strings. Only a full snapshot can attest the prefix.
    const matches = offset => value && value.length >= offset + tool.chars && tool.parts.every(part => {
      const match = value.startsWith(part, offset);
      offset += part.length;
      return match;
    });
    if (!matches(0) && !(tool.initial && tool.snapshot?.startsWith(tool.initial) && matches(tool.initial.length))) {
      value = tool.parts.join("");
    }
  }
  if (!value && !terminal) return [];
  if (!value && !incomplete && !(tool.custom && tool.hasCustomInput)) invalidCall();
  if (!tool.custom && !incomplete && !parseChatToolInput(value)) {
    if (terminal) invalidCall();
    // A premature arguments.done may still be repaired by output_item.done.
    return [];
  }
  if (tool.chars) {
    state.pendingArgumentChars -= tool.chars;
    state.pendingArgumentParts -= tool.parts.length;
  }
  if (tool.initial) state.pendingArgumentChars -= tool.initial.length;
  if (tool.snapshot) state.pendingArgumentChars -= tool.snapshot.length;
  tool.done = true;
  state.responsesOpenTools.delete(tool);
  tool.parts = tool.initial = tool.snapshot = null;
  const args = tool.custom ? JSON.stringify({ input: value ?? "" }) : value?.slice(tool.sent);
  return responseToolChunks(tool, state, args);
}

/**
 * Translate OpenAI Responses API chunk to OpenAI Chat Completions format
 * This is for when Codex returns data and we need to send it to an OpenAI-compatible client
 */
export function openaiResponsesToOpenAIResponse(chunk, state) {
  if (!chunk || state.finishReasonSent) return null;

  // Handle different event types from Responses API
  const data = chunk.data || chunk;
  const eventType = data.type || chunk.event;
  state.serviceTier = getResponseServiceTier(data) ?? state.serviceTier;

  // Initialize state
  if (!state.started) {
    state.started = true;
    state.chatId = `chatcmpl-${Date.now()}`;
    state.created = Math.floor(Date.now() / 1000);
    state.toolCallIndex = 0;
  }

  const terminalEvent = ["response.completed", "response.done", "response.incomplete"].includes(eventType);
  if (isGoogleFormat(state.sourceFormat) && (eventType === "response.created" || terminalEvent)) {
    const response = data.response;
    if (typeof response?.id === "string" && response.id) state.googleResponseId ||= response.id;
    if (!response?.id || response.id === state.googleResponseId) state.googleCreateTime ??= googleTimestamp(response?.created_at);
  }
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
  if (isToolItem && (eventType === "response.output_item.added" || eventType === "response.output_item.done")) {
    const tool = responseTool(state, data, toolItem.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL, eventType);
    if (!tool) return null;
    if (eventType === "response.output_item.added") return responseToolChunks(tool, state);
    return completeResponseTool(tool, state);
  }
  if (eventType === "response.function_call_arguments.delta" || eventType === "response.custom_tool_call_input.delta") {
    const tool = responseTool(state, data, eventType === "response.custom_tool_call_input.delta", eventType);
    return responseToolDelta(tool, state, data.delta);
  }
  if (eventType === "response.function_call_arguments.done" || eventType === "response.custom_tool_call_input.done") {
    const tool = responseTool(state, data, eventType === "response.custom_tool_call_input.done", eventType);
    return completeResponseTool(tool, state);
  }

  // Response completed
  if (terminalEvent) {
    const pendingOutput = [];
    const incomplete = eventType === "response.incomplete" || data.response?.status === "incomplete";
    for (const [outputIndex, item] of (data.response?.output || []).entries()) {
      if (item.type === RESPONSES_ITEM.FUNCTION_CALL || item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL) {
        const tool = responseTool(state, { item, output_index: outputIndex }, item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL);
        pendingOutput.push(...completeResponseTool(tool, state, true, incomplete));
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
    if (state.incompleteResponseTool && !incomplete) invalidCall();
    if (state.responsesOpenTools) for (const tool of state.responsesOpenTools) {
      pendingOutput.push(...completeResponseTool(tool, state, true, incomplete));
    }
    if (state.unownedResponseArguments && !state.toolCallIndex && !incomplete) invalidCall();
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
    state.finishReason = responsesFinishReason(data.response, state.toolCallIndex > 0, incomplete);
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
export function openaiResponsesObjectToCompletion(body, clientFormat = FORMATS.OPENAI) {
  if (!body || typeof body !== "object" || body.object !== "response") return body;
  const output = Array.isArray(body.output) ? body.output : [];

  const content = [], reasoning = [], toolCalls = [], refusal = [];
  const incomplete = body.status === "incomplete";
  let callIds;

  for (const item of output) {
    if (item?.type === RESPONSES_ITEM.MESSAGE && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (part?.type === RESPONSES_ITEM.OUTPUT_TEXT && typeof part.text === "string") {
          content.push(part.text);
        }
        if (part?.type === RESPONSES_ITEM.REFUSAL && typeof part.refusal === "string") refusal.push(part.refusal);
      }
    } else if (item?.type === RESPONSES_ITEM.REASONING) {
      const text = extractResponsesReasoningText(item);
      if (text) reasoning.push(text);
    } else if (item?.type === RESPONSES_ITEM.FUNCTION_CALL || item?.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL) {
      if (item.status != null && item.status !== "completed") {
        if (incomplete) continue;
        invalidCall();
      }
      if (incomplete && (!identified(item.name) || !identified(item.call_id))) continue;
      const custom = item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL;
      const input = toolInput(custom ? item.input : item.arguments, custom, custom, incomplete);
      const id = item.call_id;
      if (!identified(id) || !identified(item.name) || input == null || callIds?.has(id)) invalidCall();
      (callIds ??= new Set()).add(id);
      toolCalls.push({
        id, type: OPENAI_BLOCK.FUNCTION,
        function: { name: item.name, arguments: custom ? JSON.stringify({ input }) : input },
      });
    }
  }

  const message = { role: ROLE.ASSISTANT, content: content.join("") };
  if (reasoning.length) message.reasoning_content = reasoning.join("");
  if (refusal.length) message.refusal = refusal.join("");
  if (toolCalls.length > 0) message.tool_calls = toolCalls;

  const usage = toOpenAIUsage(body.usage, "responses");
  const completion = {
    ...(usage && { usage }),
    id: body.id || `chatcmpl-${Date.now()}`,
    object: "chat.completion",
    created: body.created_at ?? Math.floor(Date.now() / 1000),
    model: body.model,
    ...(getResponseServiceTier(body) ? { service_tier: body.service_tier } : {}),
    choices: [{
      index: 0,
      message,
      finish_reason: responsesFinishReason(body, toolCalls.length > 0, incomplete),
    }],
  };
  if (isGoogleFormat(clientFormat)) {
    completion.created = body.created_at;
    if (typeof body.id !== "string" || !body.id) delete completion.id;
  } else normalizeResponseIdentity(completion);
  return completion;
}

// Register both directions
register(FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES, null, openaiToOpenAIResponsesResponse);
register(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI, null, openaiResponsesToOpenAIResponse);
