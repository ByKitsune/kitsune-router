import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { ROLE, OPENAI_BLOCK, CLAUDE_BLOCK, OPENAI_FINISH } from "../schema/index.js";
import { buildChunk } from "../concerns/chunk.js";
import { mergeClaudeUsage, toOpenAIUsage } from "../concerns/usage.js";
import { reasoningDelta } from "../concerns/reasoning.js";
import { CLAUDE_REFUSAL_ERROR, claudeRefusalError, toOpenAIFinish } from "../concerns/finishReason.js";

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

function closeToolInput(state, blockIndex, results) {
  const toolCall = state.toolCalls?.get(blockIndex);
  if (!toolCall) return;
  state.toolCalls.delete(blockIndex);
  if (!toolCall.hasInputDeltas) {
    results.push(createChunk(state, { tool_calls: [{
      index: toolCall.index, function: { arguments: JSON.stringify(toolCall.input ?? {}) },
    }] }));
  }
}

function closeToolInputs(state, results) {
  if (!state.toolCalls) return;
  for (const index of state.toolCalls.keys()) closeToolInput(state, index, results);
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
    if (field && fields && typeof delta[field] === "string") (fields[field] ??= []).push(delta[field]);
  } else if (chunk?.type === "content_block_stop") {
    finalizeNativeBlock(message, state.nativeBlockChunks, chunk.index);
  } else if (chunk?.type === "message_delta") {
    Object.assign(message, chunk.delta);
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
  if (!chunk || chunk.type === "message_stop") {
    for (const index of state.nativeBlockChunks.keys()) finalizeNativeBlock(message, state.nativeBlockChunks, index);
    message.content = message.content.filter(Boolean);
  }
}

// Convert Claude stream chunk to OpenAI format
export function claudeToOpenAIResponse(chunk, state) {
  const usage = chunk?.type === "message_start" ? chunk.message?.usage : chunk?.type === "message_delta" ? chunk.usage : null;
  if (usage) observeUsage(state, usage);
  if (state.collectNativeResponse) captureNativeClaudeResponse(chunk, state);
  if (!chunk) {
    const results = [];
    closeToolInputs(state, results);
    return results.length > 0 ? results : null;
  }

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
      if (block?.type === "server_tool_use") {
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
        state.toolCalls.set(chunk.index, {
          index: toolCallIndex,
          input: block.input && typeof block.input === "object" ? block.input : null,
          hasInputDeltas: false,
        });
        results.push(createChunk(state, { tool_calls: [toolCall] }));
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
      } else if (delta?.type === "input_json_delta" && typeof delta.partial_json === "string") {
        const toolCall = state.toolCalls.get(chunk.index);
        if (toolCall) {
          if (!delta.partial_json) break;
          toolCall.hasInputDeltas = true;
          toolCall.input = null;
          results.push(createChunk(state, {
            tool_calls: [{
              index: toolCall.index,
              function: { arguments: delta.partial_json }
            }]
          }));
        }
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
        closeToolInputs(state, results);
        state.finishReason = convertStopReason(chunk.delta.stop_reason);
        if (state.sourceFormat === FORMATS.OPENAI_RESPONSES || state.clientFormat === FORMATS.OPENAI_RESPONSES) {
          state[CLAUDE_REFUSAL_ERROR] = claudeRefusalError(chunk.delta);
        }
        const finalChunk = createChunk(state, {}, state.finishReason);

        if (state.claudeChatUsage) finalChunk.usage = state.claudeChatUsage;

        if (chunk.safeguard_results !== undefined || chunk.delta?.safeguard_results !== undefined) {
          finalChunk.safeguard_results = chunk.safeguard_results || chunk.delta?.safeguard_results;
        }

        results.push(finalChunk);
        state.finishReasonSent = true;
      }
      break;
    }

    case "message_stop": {
      closeToolInputs(state, results);
      if (!state.finishReasonSent) {
        const finishReason = state.finishReason || (state.toolCallIndex > 0 ? OPENAI_FINISH.TOOL_CALLS : OPENAI_FINISH.STOP);
        const usageObj = state.claudeChatUsage ? { usage: state.claudeChatUsage } : {};
        results.push({ ...createChunk(state, {}, finishReason), ...usageObj });
        state.finishReasonSent = true;
      }
      break;
    }

    case "error": {
      // Mid-stream upstream failure (e.g. overloaded_error, which is HTTP 529
      // in non-streaming). Previously swallowed (no case → null), so the
      // client saw a clean empty stream. Surface it as terminal content + STOP
      // so combo failover and clients can tell failure from empty success.
      const errVal = chunk.error ?? chunk.message ?? "unknown";
      const errStr = typeof errVal === "string" ? errVal : JSON.stringify(errVal);
      results.push(createChunk(state, { content: `\n\n[Claude error: ${errStr}]` }));
      results.push(createChunk(state, {}, OPENAI_FINISH.STOP));
      state.finishReason = OPENAI_FINISH.STOP;
      state.finishReasonSent = true;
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

