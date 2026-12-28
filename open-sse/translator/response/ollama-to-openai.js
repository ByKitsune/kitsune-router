import { isDeepStrictEqual } from "node:util";
import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { ROLE, OPENAI_BLOCK, OPENAI_FINISH, CLAUDE_STOP } from "../schema/index.js";
import { buildChunk } from "../concerns/chunk.js";
import { ollamaUsage } from "../concerns/ollamaUsage.js";
import { isValidStreamIndex, SSE_LIMITS } from "../../utils/sse.js";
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
  if (!chunk || typeof chunk !== "object" || state.ollama?.finished) return null;
  if ((chunk.done != null && typeof chunk.done !== "boolean") || !validStop(chunk.done_reason)) {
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
    const calls = convertToolCalls(toolCalls, state.ollama);
    if (!calls) throw new TypeError("Invalid Ollama tool call");
    if (calls.length) delta.tool_calls = calls;
    else if (!chunk.done && !content && !thinking) return null;
  }

  if (chunk.done) {
    const hasTools = !!state.ollama.toolIndices?.size;
    const finishReason = ollamaFinish(chunk.done_reason, hasTools);
    if (!hasTools && finishReason === OPENAI_FINISH.TOOL_CALLS) throw new TypeError("Missing Ollama tool call");
    state.ollama.finished = true;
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

const ollamaStops = new Set([...Object.values(OPENAI_FINISH), CLAUDE_STOP.MAX_TOKENS, CLAUDE_STOP.TOOL_USE]);
function validStop(reason) {
  return reason == null || reason === "" || ollamaStops.has(reason);
}

function validMessage(msg) {
  return msg && typeof msg === "object" && !Array.isArray(msg)
    && (msg.role == null || msg.role === ROLE.ASSISTANT)
    && (msg.content == null || typeof msg.content === "string")
    && (msg.thinking == null || typeof msg.thinking === "string")
    && (msg.tool_calls == null || Array.isArray(msg.tool_calls));
}

// OpenAI-compatible JSON responses from local relays have their own terminal
// and usage shapes. Only a native /api/chat body requires `done: true`.
export function ollamaJsonFailure(body) {
  if (Array.isArray(body?.choices) && body.choices.length &&
      body.choices.every(choice => choice?.message && choice.finish_reason &&
        (validStop(choice.finish_reason) || choice.finish_reason === "function_call"))) return null;
  if (body?.done !== true || !validStop(body.done_reason)) return {
    status: 502, error: { code: "stream_disconnected", message: "Ollama returned an incomplete generation.", noReplay: true },
  };
  const msg = body.message;
  if (!validMessage(msg) || (msg.tool_calls?.length && !convertToolCalls(msg.tool_calls, undefined, true)) ||
      (!msg.tool_calls?.length && (ollamaFinish(body.done_reason, false) === OPENAI_FINISH.TOOL_CALLS ||
        (typeof msg.content !== "string" && typeof msg.thinking !== "string")))) {
    return { status: 502, error: { code: "malformed_response", message: "Ollama returned an invalid chat message.", noReplay: true } };
  }
  return null;
}

/**
 * Convert tool_calls from Ollama format to OpenAI format
 */
function convertToolCalls(toolCalls, state = { nextToolIndex: 0 }, validateOnly = false) {
  const seen = state.toolIndices ??= new Set();
  const result = validateOnly ? null : [];
  for (const tc of toolCalls) {
    const fn = tc?.function;
    if (typeof fn?.name !== "string" || !fn.name.trim() ||
        (tc.id != null && (typeof tc.id !== "string" || !tc.id.trim())) ||
        (tc.type != null && tc.type !== OPENAI_BLOCK.FUNCTION) ||
        !parseChatToolInput(fn.arguments)) return null;
    const args = typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments);
    // Some local frontends repeat completed calls on the done record. Only
    // a stable native ID proves a repeated snapshot: parallel calls may have
    // identical inputs, and their native indices can restart at zero.
    if (tc.id) {
      const ids = state.toolIds ??= new Map();
      state.toolChars = (state.toolChars ?? 0) + tc.id.length + fn.name.length + args.length;
      if (state.toolChars > SSE_LIMITS.eventChars) return null;
      const prior = ids.get(tc.id);
      if (prior) {
        if (prior.name !== fn.name || (prior.arguments !== args &&
            !isDeepStrictEqual(parseChatToolInput(prior.arguments), parseChatToolInput(args)))) return null;
        continue;
      }
      ids.set(tc.id, { name: fn.name, arguments: args });
    }
    const suppliedIndex = fn.index ?? tc.index;
    const index = isValidStreamIndex(suppliedIndex) && !seen.has(suppliedIndex) ? suppliedIndex : state.nextToolIndex;
    if (!isValidStreamIndex(index)) return null;
    seen.add(index);
    while (seen.has(state.nextToolIndex)) state.nextToolIndex++;
    result?.push({ index, id: tc.id || fallbackToolCallId(index), type: OPENAI_BLOCK.FUNCTION,
      function: { name: fn.name, arguments: args } });
  }
  return result ?? true;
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
  if (toolCalls.length > 0) {
    message.tool_calls = convertToolCalls(toolCalls);
    if (!message.tool_calls) throw new TypeError("Invalid Ollama tool call");
  }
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
