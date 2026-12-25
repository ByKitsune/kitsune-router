/**
 * Kiro → Claude Response Translator (DIRECT route, no OpenAI pivot)
 *
 * IMPORTANT: This translator does NOT receive raw Kiro AWS-EventStream frames.
 * KiroExecutor.transformEventStreamToSSE() (open-sse/executors/kiro.js) already
 * parses the binary EventStream and emits OpenAI-shaped
 * `chat.completion.chunk` objects. So the chunks arriving here are OpenAI
 * streaming chunks, and our job is OpenAI-chunk → Claude SSE events — the same
 * transformation openai-to-claude.js performs. We re-implement it here so the
 * direct `kiro:claude` route is self-contained and lossless (reasoning_content
 * → thinking blocks, tool_calls → tool_use blocks, usage → message_delta).
 *
 * Registered on the direct route by ../index.js; reached only when source
 * format is Claude and target is Kiro.
 */
import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { CLAUDE_BLOCK, ROLE } from "../schema/index.js";
import { fromOpenAIFinish } from "../concerns/finishReason.js";
import { extractReasoningText } from "../concerns/reasoning.js";
import { toClaudeUsage } from "../concerns/usage.js";

function stopThinkingBlock(state, results) {
  if (!state.thinkingBlockStarted) return;
  results.push({ type: "content_block_stop", index: state.thinkingBlockIndex });
  state.thinkingBlockStarted = false;
}

function stopTextBlock(state, results) {
  if (!state.textBlockStarted || state.textBlockClosed) return;
  state.textBlockClosed = true;
  results.push({ type: "content_block_stop", index: state.textBlockIndex });
  state.textBlockStarted = false;
}

function claudeUsage(usage) {
  // Both spellings are inclusive Chat input. Messages reports the uncached
  // portion separately, just like the gateway's non-streaming converter.
  const cached = usage?.cache_read_input_tokens ?? usage?.prompt_tokens_details?.cached_tokens;
  const creation = usage?.cache_creation_input_tokens ?? usage?.prompt_tokens_details?.cache_creation_tokens;
  const result = toClaudeUsage(cached !== undefined && usage.cached_tokens === undefined
    ? { ...usage, cached_tokens: cached } : usage, FORMATS.OPENAI);
  if (cached === 0) result.cache_read_input_tokens = 0;
  if (creation === 0) result.cache_creation_input_tokens = 0;
  return result;
}

function startTool(state, tool, results) {
  tool.blockIndex = state.nextBlockIndex++;
  results.push({
    type: "content_block_start",
    index: tool.blockIndex,
    content_block: { type: CLAUDE_BLOCK.TOOL_USE, id: tool.id, name: tool.name, input: {} },
  });
}

// Parallel Chat calls can interleave fragments. Messages requires each block
// to be closed before the next one starts, including a later text block.
function flushTools(state, results) {
  if (!state.kiroTools?.size) return;
  for (const tool of state.kiroTools.values()) {
    if (tool.blockIndex === undefined) startTool(state, tool, results);
    if (tool.args.length) {
      results.push({
        type: "content_block_delta",
        index: tool.blockIndex,
        delta: { type: "input_json_delta", partial_json: tool.args.join("") },
      });
    }
    results.push({ type: "content_block_stop", index: tool.blockIndex });
  }
  state.kiroTools.clear();
}

/**
 * Convert one OpenAI-format chunk (from KiroExecutor) into Claude SSE events.
 * Returns an array of Claude events, or null when the chunk yields nothing.
 */
export function kiroToClaudeResponse(chunk, state) {
  // KiroExecutor emits chat.completion.chunk objects; tolerate string chunks
  // by attempting a parse (defensive — the direct path is always objects).
  let data = chunk;
  if (typeof chunk === "string") {
    const trimmed = chunk.trim();
    if (!trimmed || trimmed === "[DONE]") return null;
    try {
      data = JSON.parse(trimmed.startsWith("data:") ? trimmed.slice(5).trim() : trimmed);
    } catch {
      return null;
    }
  }

  if (!data || state.kiroStopped) return null;
  if (data.usage && typeof data.usage === "object") state.usage = claudeUsage(data.usage);
  const choice = data.choices?.[0];
  if (!choice) return null;
  const results = [];
  const delta = choice.delta || {};

  // First chunk → emit message_start.
  if (!state.messageStartSent) {
    state.messageStartSent = true;
    state.messageId =
      (typeof data.id === "string" && data.id.replace("chatcmpl-", "")) ||
      `msg_${Date.now()}`;
    state.model = data.model || "kiro";
    state.nextBlockIndex = 0;
    results.push({
      type: "message_start",
      message: {
        id: state.messageId,
        type: "message",
        role: ROLE.ASSISTANT,
        model: state.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });
  }

  // Reasoning / thinking content (Kiro reasoningContentEvent → reasoning_content).
  const reasoningContent = extractReasoningText(delta);
  if (reasoningContent || delta.content) flushTools(state, results);
  if (reasoningContent) {
    stopTextBlock(state, results);
    if (!state.thinkingBlockStarted) {
      state.thinkingBlockIndex = state.nextBlockIndex++;
      state.thinkingBlockStarted = true;
      results.push({
        type: "content_block_start",
        index: state.thinkingBlockIndex,
        content_block: { type: CLAUDE_BLOCK.THINKING, thinking: "" },
      });
    }
    results.push({
      type: "content_block_delta",
      index: state.thinkingBlockIndex,
      delta: { type: "thinking_delta", thinking: reasoningContent },
    });
  }

  // Regular text content.
  if (delta.content) {
    stopThinkingBlock(state, results);
    if (!state.textBlockStarted) {
      state.textBlockIndex = state.nextBlockIndex++;
      state.textBlockStarted = true;
      state.textBlockClosed = false;
      results.push({
        type: "content_block_start",
        index: state.textBlockIndex,
        content_block: { type: CLAUDE_BLOCK.TEXT, text: "" },
      });
    }
    results.push({
      type: "content_block_delta",
      index: state.textBlockIndex,
      delta: { type: "text_delta", text: delta.content },
    });
  }

  if (delta.tool_calls?.length) {
    const tools = state.kiroTools ??= new Map();
    for (const tc of delta.tool_calls) {
      const index = tc.index ?? 0;
      let tool = tools.get(index);
      if (!tool && tc.id) {
        stopThinkingBlock(state, results);
        stopTextBlock(state, results);
        const rawName = tc.function?.name || "";
        tool = { id: tc.id, name: state.toolNameMap?.get(rawName) ?? rawName, args: [] };
        if (!tools.size) startTool(state, tool, results);
        tools.set(index, tool);
      }
      if (tool && tc.function?.arguments) tool.args.push(tc.function.arguments);
    }
  }

  if (choice.finish_reason) {
    stopThinkingBlock(state, results);
    stopTextBlock(state, results);
    flushTools(state, results);
    state.kiroStopped = true;
    state.finishReason = choice.finish_reason;
    const finalUsage = state.usage || { input_tokens: 0, output_tokens: 0 };
    results.push({
      type: "message_delta",
      delta: { stop_reason: fromOpenAIFinish(choice.finish_reason, FORMATS.CLAUDE) },
      usage: finalUsage,
    });
    results.push({ type: "message_stop" });
  }

  return results.length > 0 ? results : null;
}

/**
 * Non-streaming Kiro → Claude. KiroExecutor only produces a stream, so this is
 * a defensive helper for any non-streaming caller that hands us an aggregated
 * OpenAI-shaped completion.
 */
export function kiroToClaudeNonStreaming(data) {
  const content = [];
  const choice = data?.choices?.[0];
  const message = choice?.message || {};

  const thinking = extractReasoningText(message);
  if (thinking) content.push({ type: CLAUDE_BLOCK.THINKING, thinking });
  if (message.content) {
    content.push({ type: CLAUDE_BLOCK.TEXT, text: message.content });
  }
  if (Array.isArray(message.tool_calls)) {
    for (const tc of message.tool_calls) {
      let input = {};
      try {
        input =
          typeof tc.function?.arguments === "string"
            ? JSON.parse(tc.function.arguments)
            : tc.function?.arguments || {};
      } catch {
        input = {};
      }
      content.push({
        type: CLAUDE_BLOCK.TOOL_USE,
        id: tc.id || `toolu_${crypto.randomUUID()}`,
        name: (data?.toolNameMap || data?._toolNameMap)?.get?.(tc.function?.name || "") ?? tc.function?.name ?? "",
        input,
      });
    }
  }

  const usage = data?.usage || {};
  return {
    id: `msg_${Date.now()}`,
    type: "message",
    role: ROLE.ASSISTANT,
    content,
    model: data?.model || FORMATS.KIRO,
    stop_reason: fromOpenAIFinish(choice?.finish_reason, FORMATS.CLAUDE),
    usage: claudeUsage(usage),
  };
}

register(FORMATS.KIRO, FORMATS.CLAUDE, null, kiroToClaudeResponse);
