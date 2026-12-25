import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { ROLE, OPENAI_BLOCK, OPENAI_FINISH } from "../schema/index.js";
import { buildChunk } from "../concerns/chunk.js";
import { ollamaUsage } from "../concerns/ollamaUsage.js";
import { isValidStreamIndex } from "../../utils/sse.js";
import { parseChatToolInput } from "../../utils/chatToolCalls.js";
import { fallbackToolCallId } from "../concerns/toolCall.js";
import { toOpenAIFinish } from "../concerns/finishReason.js";

/**
 * Convert Ollama NDJSON response to OpenAI SSE format
 *
 * Ollama response format:
 * {"model": "...", "message": {"role": "assistant", "content": "..."}, "done": false}
 * {"model": "...", "done": true, "prompt_eval_count": 123, "eval_count": 456}
 *
 * OpenAI format:
 * {"id": "...", "object": "chat.completion.chunk", "created": 123, "model": "...",
 *  "choices": [{"index": 0, "delta": {"content": "..."}, "finish_reason": null}]}
 */
export function ollamaToOpenAIResponse(chunk, state) {
  if (!chunk || typeof chunk !== "object") return null;
  if ((chunk.done != null && typeof chunk.done !== "boolean") || failedStop(chunk.done_reason)) {
    throw new TypeError("Invalid Ollama completion marker");
  }
  if (chunk.message != null && !validMessage(chunk.message)) throw new TypeError("Invalid Ollama chat message");

  // Initialize state on first chunk
  if (!state.ollama) {
    state.ollama = {
      id: `chatcmpl-${Date.now()}`,
      created: Math.floor(Date.now() / 1000),
      model: chunk.model || state.model,
      nextToolIndex: 0,
    };
  }

  const { id, created, model } = state.ollama;

  // A final NDJSON record may carry content or complete tools as well as usage.
  // Lower its message before emitting the finish instead of discarding it.
  const message = chunk.message;
  const content = typeof message?.content === "string" ? message.content : "";
  const thinking = typeof message?.thinking === "string" ? message.thinking : "";
  const toolCalls = Array.isArray(message?.tool_calls) && message.tool_calls.length ? message.tool_calls : null;

  // Skip empty chunks
  if (!chunk.done && !content && !thinking && !toolCalls) return null;

  const delta = {};
  if (content) delta.content = content;
  if (thinking) delta.reasoning_content = thinking;
  
  // Convert Ollama tool_calls to OpenAI format
  if (toolCalls) {
    state.hadToolCalls = true;
    delta.tool_calls = convertToolCalls(toolCalls, state.ollama);
  }

  if (chunk.done) {
    const finishReason = ollamaFinish(chunk.done_reason, state.hadToolCalls);
    const doneChunk = buildChunk({ id, created, model }, delta, finishReason);
    const usage = ollamaUsage(chunk);
    if (usage) doneChunk.usage = usage;
    return doneChunk;
  }
  return buildChunk({ id, created, model }, delta, null);
}

function ollamaFinish(reason, hasTools) {
  if (reason === OPENAI_FINISH.CONTENT_FILTER) return reason;
  const finish = toOpenAIFinish(reason, FORMATS.OLLAMA);
  return hasTools && finish === OPENAI_FINISH.STOP ? OPENAI_FINISH.TOOL_CALLS : finish;
}

function failedStop(reason) {
  return reason === "error" || reason === "network_error" || reason === "cancelled" || reason === "timeout";
}

function validMessage(msg) {
  return msg && typeof msg === "object" && !Array.isArray(msg)
    && (msg.content == null || typeof msg.content === "string")
    && (msg.thinking == null || typeof msg.thinking === "string")
    && (msg.tool_calls == null || Array.isArray(msg.tool_calls));
}

function validToolCall(call) {
  return typeof call?.function?.name === "string" && !!call.function.name.trim()
    && (call.function.arguments === undefined || parseChatToolInput(call.function.arguments) !== null);
}

// OpenAI-compatible JSON responses from local relays have their own terminal
// and usage shapes. Only a native /api/chat body requires `done: true`.
export function ollamaJsonFailure(body) {
  if (Array.isArray(body?.choices) && body.choices.length &&
      body.choices.every(choice => choice?.message && choice.finish_reason && !failedStop(choice.finish_reason))) return null;
  if (body?.done !== true || failedStop(body.done_reason)) return {
    status: 502, error: { code: "stream_disconnected", message: "Ollama returned an incomplete generation.", noReplay: true },
  };
  const msg = body.message;
  if (!validMessage(msg) || (msg.tool_calls && !msg.tool_calls.every(validToolCall)) ||
      (!msg.tool_calls?.length && typeof msg.content !== "string" && typeof msg.thinking !== "string")) {
    return { status: 502, error: { code: "malformed_response", message: "Ollama returned an invalid chat message.", noReplay: true } };
  }
  return null;
}

/**
 * Convert tool_calls from Ollama format to OpenAI format
 */
function convertToolCalls(toolCalls, streamState = { nextToolIndex: 0 }) {
  const seen = streamState.toolIndices ??= new Set();
  return toolCalls.map(tc => {
    // Native calls are complete records. Some servers restart their index
    // at zero on each line; those calls must not be concatenated by Chat.
    if (!validToolCall(tc)) throw new TypeError("Invalid Ollama tool call");
    const suppliedIndex = tc.function.index ?? tc.index;
    const index = isValidStreamIndex(suppliedIndex) && !seen.has(suppliedIndex) ? suppliedIndex : streamState.nextToolIndex;
    if (!isValidStreamIndex(index)) throw new RangeError("Too many Ollama tool calls");
    seen.add(index);
    while (seen.has(streamState.nextToolIndex)) streamState.nextToolIndex++;
    return {
      index,
      id: tc.id || fallbackToolCallId(index),
      type: OPENAI_BLOCK.FUNCTION,
      function: {
        name: tc.function?.name || "",
        arguments: typeof tc.function?.arguments === "string"
          ? tc.function.arguments : JSON.stringify(tc.function?.arguments || {}),
      },
    };
  });
}

/**
 * Convert Ollama non-streaming response body to OpenAI chat.completion format
 */
export function ollamaBodyToOpenAI(body) {
  const msg = body.message || {};
  const content = msg.content || "";
  const thinking = msg.thinking || "";
  const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];

  const message = { role: ROLE.ASSISTANT };
  if (content) message.content = content;
  if (thinking) message.reasoning_content = thinking;
  if (toolCalls.length > 0) message.tool_calls = convertToolCalls(toolCalls);
  if (!message.content && !message.tool_calls) message.content = "";

  const finishReason = ollamaFinish(body.done_reason, toolCalls.length);
  const usage = ollamaUsage(body);

  return {
    id: `chatcmpl-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: body.model || "ollama",
    choices: [{ index: 0, message, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  };
}

// Register translator
register(FORMATS.OLLAMA, FORMATS.OPENAI, null, ollamaToOpenAIResponse);
