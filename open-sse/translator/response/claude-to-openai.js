import { register } from "../index.js";
import { FORMATS, isGoogleFormat } from "../formats.js";
import { ROLE, OPENAI_BLOCK, CLAUDE_BLOCK, CLAUDE_STOP, OPENAI_FINISH } from "../schema/index.js";
import { buildChunk } from "../concerns/chunk.js";
import { mergeClaudeUsage, toOpenAIUsage } from "../concerns/usage.js";
import { reasoningDelta } from "../concerns/reasoning.js";
import { CLAUDE_REFUSAL_ERROR, claudeRefusalError, toOpenAIFinish } from "../concerns/finishReason.js";
import { extractResponseError } from "../concerns/responseError.js";
import { sanitizeClientError } from "../../utils/clientErrors.js";
import { parseChatToolInput } from "../../utils/chatToolCalls.js";
import { isValidStreamIndex, SSE_LIMITS } from "../../utils/sse.js";
import { invalidClaudeTool } from "./openai-to-claude.js";

// Create OpenAI chunk helper
function createChunk(state, delta, finishReason = null) {
  return buildChunk(
    { id: `chatcmpl-${state.messageId}`, created: Math.floor(Date.now() / 1000), model: state.model },
    delta,
    finishReason
  );
}

// The stream observer and another translator in a pivot both use state.usage.
// Neither may become the base of the next native cumulative update: Chat input
// already includes the cache buckets, whereas Messages input excludes them.
function observeUsage(state, current) {
  state.claudeNativeUsage = mergeClaudeUsage(state.claudeNativeUsage, current);
  const chat = toOpenAIUsage(state.claudeNativeUsage, "claude");
  state.claudeChatUsage = chat;
  const cached = chat?.prompt_tokens_details?.cached_tokens;
  state.usage = cached === undefined ? chat : { ...chat, cached_tokens: cached };
}

export function validClaudeToolIdentity(block, ids) {
  if (typeof block.id !== "string" || !block.id.trim() || ids.has(block.id) ||
      typeof block.name !== "string" || !block.name.trim()) return false;
  ids.add(block.id);
  return true;
}

function closeToolInput(state, blockIndex, results) {
  const tool = state.toolCalls?.get(blockIndex);
  if (!tool) return;
  state.toolCalls.delete(blockIndex);
  const raw = tool.parts?.join("");
  const input = raw === undefined ? tool.input : parseChatToolInput(raw);
  if (!input || tool.invalid) {
    // A later native max_tokens/refusal can explain the interruption. Never
    // retain the empty opening snapshot in place of malformed partial_json.
    state.invalidClaudeTool = true;
    if (state.nativeResponse) delete state.nativeResponse.content[blockIndex];
    return;
  }
  if (tool.typedCall) {
    tool.typedCall.function.arguments = raw ?? JSON.stringify(input);
    results.push(createChunk(state, { tool_calls: [tool.typedCall] }));
  } else if (tool.parts) {
    if (state.nativeResponse) state.nativeResponse.content[blockIndex].input = input;
  } else {
    results.push(createChunk(state, { tool_calls: [{
      index: tool.index, function: { arguments: JSON.stringify(input) },
    }] }));
  }
}

function finishMessage(state, results) {
  if (state.finishReasonSent) return;
  if (state.toolCalls) for (const index of state.toolCalls.keys()) closeToolInput(state, index, results);
  const finish = state.finishReason || (state.toolCallIndex > 0 ? OPENAI_FINISH.TOOL_CALLS : OPENAI_FINISH.STOP);
  if (state.invalidClaudeTool && finish !== OPENAI_FINISH.LENGTH && finish !== OPENAI_FINISH.CONTENT_FILTER &&
      finish !== CLAUDE_STOP.SCHEMA_FAILED && finish !== CLAUDE_STOP.PAUSE_TURN) invalidClaudeTool();
  const finalChunk = createChunk(state, {}, finish);
  if (state.claudeChatUsage) finalChunk.usage = state.claudeChatUsage;
  if (state.claudeSafeguards !== undefined) finalChunk.safeguard_results = state.claudeSafeguards;
  if (state.nativeResponse) state.nativeResponse.content = state.nativeResponse.content.filter(Boolean);
  results.push(finalChunk);
  state.finishReasonSent = true;
}

function finalizeNativeBlock(message, chunks, index) {
  const fields = chunks.get(index);
  if (!fields) return;
  chunks.delete(index);
  const block = message.content[index];
  for (const field of ["text", "thinking", "signature"]) {
    if (fields[field]) block[field] = (block[field] || "") + fields[field].join("");
  }
  if (fields.partial_json) {
    try { block.input = JSON.parse(fields.partial_json.join("")); }
    catch { /* An interrupted tool block has no completed native input object. */ }
  }
}

function captureNativeClaudeResponse(chunk, state) {
  if (chunk?.type === "message_start") {
    const message = chunk.message || {};
    state.nativeResponse = { ...message, content: [...(message.content || [])], usage: { ...message.usage } };
    state.nativeBlockChunks = new Map();
  }
  const message = state.nativeResponse;
  if (!message) return;
  if (chunk?.type === "content_block_start") {
    message.content[chunk.index] = { ...chunk.content_block };
    state.nativeBlockChunks.set(chunk.index, {});
  } else if (chunk?.type === "content_block_delta") {
    const delta = chunk.delta;
    const field = delta?.type === "text_delta" ? "text"
      : delta?.type === "thinking_delta" ? "thinking"
        : delta?.type === "signature_delta" ? "signature"
          : delta?.type === "input_json_delta" ? "partial_json" : null;
    const fields = state.nativeBlockChunks.get(chunk.index);
    // Client tool fragments are retained and parsed once by closeToolInput.
    if (field === "partial_json" && message.content[chunk.index]?.type === CLAUDE_BLOCK.TOOL_USE) return;
    if (field && fields && typeof delta[field] === "string") (fields[field] ??= []).push(delta[field]);
  } else if (chunk?.type === "content_block_stop") {
    finalizeNativeBlock(message, state.nativeBlockChunks, chunk.index);
  } else if (chunk?.type === "message_delta") {
    const stop = message.stop_reason;
    Object.assign(message, chunk.delta);
    if (message.stop_reason == null && stop) message.stop_reason = stop;
    if (chunk.usage) {
      const usage = { ...message.usage, ...chunk.usage };
      // Preserve unrelated native metadata (server tools, service tier, etc.)
      // while applying the same nullable updates and TTL resets as the pivot.
      for (const field of ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens_details"]) {
        if (chunk.usage[field] === null && message.usage[field] != null) usage[field] = message.usage[field];
      }
      if (state.claudeNativeUsage?.cache_creation) usage.cache_creation = state.claudeNativeUsage.cache_creation;
      else if (chunk.usage.cache_creation_input_tokens != null) delete usage.cache_creation;
      message.usage = usage;
    }
  }
  if (chunk.type === "message_delta" || chunk.type === "message_stop") {
    if (state.claudeSafeguards !== undefined) message.safeguard_results = state.claudeSafeguards;
    else if (chunk.delta?.safeguard_results !== undefined) delete message.safeguard_results;
  }
  if (chunk.type === "message_stop") {
    for (const index of state.nativeBlockChunks.keys()) finalizeNativeBlock(message, state.nativeBlockChunks, index);
  }
}

// Convert Claude stream chunk to OpenAI format
export function claudeToOpenAIResponse(chunk, state) {
  if (state.responseErrorSent) return null;
  if (!chunk) {
    if (chunk !== null || !state.toolCalls?.size || (state.clientFormat || state.sourceFormat) !== FORMATS.OPENAI) return null;
    // An interrupted Chat stream can still deliver actual argument snapshots
    // behind their openers. Never finish a tool turn or replay streamed input:
    // the first nonempty partial_json has already discarded its snapshot.
    const snapshots = [];
    for (const [index, tool] of state.toolCalls) {
      if (tool.input) closeToolInput(state, index, snapshots);
    }
    return snapshots.length ? snapshots : null;
  }
  const usage = chunk.type === "message_start" ? chunk.message?.usage : chunk.type === "message_delta" ? chunk.usage : null;
  if (usage) observeUsage(state, usage);
  // Authority belongs only to the native Messages envelope, never to a
  // content block, tool input, or a synthesized decision on a foreign route.
  if (chunk.type === "message_delta" || chunk.type === "message_stop") {
    const safeguards = chunk.safeguard_results ?? chunk.delta?.safeguard_results;
    if (safeguards && typeof safeguards === "object") state.claudeSafeguards = safeguards;
  }
  if (state.collectNativeResponse) captureNativeClaudeResponse(chunk, state);

  const results = [];
  const event = chunk.type;

  switch (event) {
    case "message_start": {
      state.messageId = chunk.message?.id || `msg_${Date.now()}`;
      state.model = chunk.message?.model;
      state.toolCallIndex = 0;
      results.push(createChunk(state, { role: ROLE.ASSISTANT }));
      break;
    }

    case "content_block_start": {
      const block = chunk.content_block;
      if (block?.type === CLAUDE_BLOCK.SERVER_TOOL_USE) {
        // Built-in tool (web search) - Claude handles internally, skip
        state.serverToolBlockIndex = chunk.index;
        break;
      }
      if (block?.type === CLAUDE_BLOCK.TEXT) {
        state.textBlockStarted = true;
        if (typeof block.text === "string" && block.text) results.push(createChunk(state, { content: block.text }));
      } else if (block?.type === CLAUDE_BLOCK.THINKING) {
        // Track the thinking block internally only. Thinking text flows through
        // reasoning_content (see thinking_delta below) — never inject literal
        // <think>/</think> markers into content: they leak as visible text to
        // any external OpenAI consumer (Claude Code / Zed via a downstream
        // proxy render them verbatim) and displace the thinking block from
        // first position when a downstream proxy rebuilds a Claude message.
        state.inThinkingBlock = true;
        state.currentBlockIndex = chunk.index;
        if (typeof block.thinking === "string" && block.thinking) results.push(createChunk(state, reasoningDelta(block.thinking)));
      } else if (block?.type === CLAUDE_BLOCK.TOOL_USE) {
        if (!isValidStreamIndex(chunk.index) || state.claudeToolBlocks?.has(chunk.index) ||
            !validClaudeToolIdentity(block, state.claudeToolIds ??= new Set())) {
          state.invalidClaudeTool = true;
          state.toolCalls.delete(chunk.index);
          if (state.nativeResponse) {
            delete state.nativeResponse.content[chunk.index];
            state.nativeBlockChunks.delete(chunk.index);
          }
          break;
        }
        (state.claudeToolBlocks ??= new Set()).add(chunk.index);
        const toolCallIndex = state.toolCallIndex++;
        // Restore original tool name from mapping (Claude OAuth)
        const toolName = state.toolNameMap?.get(block.name) || block.name;
        const toolCall = {
          index: toolCallIndex,
          id: block.id,
          type: OPENAI_BLOCK.FUNCTION,
          function: {
            name: toolName,
            arguments: ""
          }
        };
        // GenerateContent requires an object. Do not hand its serializer
        // an empty placeholder if a later max_tokens interrupts the JSON.
        const typedCall = isGoogleFormat(state.clientFormat || state.sourceFormat) ? toolCall : null;
        state.toolCalls.set(chunk.index, {
          index: toolCallIndex, typedCall,
          input: block.input && typeof block.input === "object" && !Array.isArray(block.input) ? block.input : null,
        });
        if (!typedCall) results.push(createChunk(state, { tool_calls: [toolCall] }));
      }
      break;
    }

    case "content_block_delta": {
      // Skip deltas for built-in server tool blocks (web search)
      if (chunk.index === state.serverToolBlockIndex) break;
      const delta = chunk.delta;
      if (delta?.type === "text_delta" && delta.text) {
        results.push(createChunk(state, { content: delta.text }));
      } else if (delta?.type === "thinking_delta" && delta.thinking) {
        results.push(createChunk(state, reasoningDelta(delta.thinking)));
      } else if (delta?.type === "input_json_delta") {
        const tool = state.toolCalls.get(chunk.index);
        if (!tool) {
          if (state.claudeToolBlocks?.has(chunk.index)) state.invalidClaudeTool = true;
          break;
        }
        if (typeof delta.partial_json !== "string") { tool.invalid = true; break; }
        if (!delta.partial_json) break;
        state.claudeInputChars = (state.claudeInputChars || 0) + delta.partial_json.length;
        state.claudeInputParts = (state.claudeInputParts || 0) + 1;
        if (state.claudeInputChars > SSE_LIMITS.eventChars || state.claudeInputParts > SSE_LIMITS.outputItems) {
          throw new RangeError("Upstream tool calls exceed limit");
        }
        (tool.parts ??= []).push(delta.partial_json);
        tool.input = null;
        if (tool.typedCall) break;
        results.push(createChunk(state, { tool_calls: [{
          index: tool.index, function: { arguments: delta.partial_json },
        }] }));
      }
      break;
    }

    case "content_block_stop": {
      // Skip stop for built-in server tool blocks (web search)
      if (chunk.index === state.serverToolBlockIndex) {
        state.serverToolBlockIndex = -1;
        break;
      }
      closeToolInput(state, chunk.index, results);
      if (state.inThinkingBlock && chunk.index === state.currentBlockIndex) {
        // End of thinking is signaled by state, not by a literal </think> text
        // chunk (see content_block_start above). Consumers that need an explicit
        // "reasoning ended" event (#454) detect the reasoning_content → content
        // transition instead (see openai-responses.js).
        state.inThinkingBlock = false;
      }
      state.textBlockStarted = false;
      state.thinkingBlockStarted = false;
      break;
    }

    case "message_delta": {
      if (chunk.delta?.stop_reason) {
        const responses = state.sourceFormat === FORMATS.OPENAI_RESPONSES || state.clientFormat === FORMATS.OPENAI_RESPONSES;
        state.finishReason = responses && chunk.delta.stop_reason === CLAUDE_STOP.PAUSE_TURN
          ? CLAUDE_STOP.PAUSE_TURN : convertStopReason(chunk.delta.stop_reason);
        if (responses) {
          state[CLAUDE_REFUSAL_ERROR] = claudeRefusalError(chunk.delta);
        }
        // Registered Messages routes wait for message_stop: an error or a
        // corrected cumulative usage frame may still follow the stop reason.
        // Direct executor adapters have their own outer terminal envelope.
        if (state.targetFormat !== FORMATS.CLAUDE) finishMessage(state, results);
      }
      break;
    }

    case "message_stop": {
      finishMessage(state, results);
      break;
    }

    case "error": {
      const failure = extractResponseError(chunk, state.provider);
      state.responseErrorSent = true;
      results.push({ error: sanitizeClientError(failure.error, { status: failure.status }) });
      break;
    }

    case "ping": {
      // Keepalive — no client-visible content by design (outbound pings are
      // generated by streamHandler, inbound ones must not leak as text).
      break;
    }
  }

  return results.length > 0 ? results : null;
}

const convertStopReason = (reason) => toOpenAIFinish(reason, "claude");

// Register
register(FORMATS.CLAUDE, FORMATS.OPENAI, null, claudeToOpenAIResponse);

