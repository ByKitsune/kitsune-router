import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { ROLE, CLAUDE_BLOCK, MODEL_FALLBACK, OPENAI_FINISH } from "../schema/index.js";
import { fromOpenAIFinish } from "../concerns/finishReason.js";
import { extractReasoningText } from "../concerns/reasoning.js";
import { chatTextFields } from "../concerns/responsesText.js";
import { chatUsageToClaude, getCacheCreationUsage, toOpenAIUsage } from "../concerns/usage.js";
import { mergeUsageSnapshot } from "../../utils/usageTracking.js";
import { isCompleteToolName } from "../../utils/toolCompressor.js";
import { parseChatToolInput } from "../../utils/chatToolCalls.js";

// Sanitize tool call arguments to fix bad params from non-Anthropic models
function sanitizeToolArgs(argsJson, final) {
  try {
    const args = JSON.parse(argsJson);
    const before = JSON.stringify(args);
    sanitizeReadArgs(args);
    const after = JSON.stringify(args);
    return before === after ? argsJson : after;
  } catch {
    // At the actual boundary preserve malformed bytes for the client to
    // reject. Before then, even a closing brace may belong to a nested value.
    return final ? argsJson : null;
  }
}

function sanitizeReadArgs(args) {
  if (typeof args.limit === "string" && /^\d+$/.test(args.limit)) args.limit = Number(args.limit);
  if (typeof args.offset === "string" && /^-?\d+$/.test(args.offset)) args.offset = Number(args.offset);

  if (typeof args.limit === "number") {
    if (args.limit > 2000) args.limit = 2000;
    if (args.limit < 1) delete args.limit;
  }
  if (typeof args.offset === "number" && args.offset < 0) args.offset = 0;

  if ("pages" in args && !isValidPdfPagesArg(args.file_path, args.pages)) {
    delete args.pages;
  }
}

function isValidPdfPagesArg(filePath, pages) {
  return typeof filePath === "string" &&
    filePath.toLowerCase().endsWith(".pdf") &&
    typeof pages === "string" &&
    /^\d+(?:-\d+)?$/.test(pages);
}

// Helper: stop thinking block if started
function stopThinkingBlock(state, results) {
  if (!state.thinkingBlockStarted) return;
  results.push({
    type: "content_block_stop",
    index: state.thinkingBlockIndex
  });
  state.thinkingBlockStarted = false;
}

// Helper: stop text block if started
function stopTextBlock(state, results) {
  if (!state.textBlockStarted || state.textBlockClosed) return;
  state.textBlockClosed = true;
  results.push({
    type: "content_block_stop",
    index: state.textBlockIndex
  });
  state.textBlockStarted = false;
}

function flushToolArguments(state, index, tool, results) {
  const parts = state.toolArgBuffers?.get(index);
  if (tool.name === "Read" || !parts?.length) return;
  const partial_json = parts.join("");
  // Keep references only through the first finish. Ordinary deltas still
  // stream immediately; a partial object must not close its owning block.
  if (!state.claudeFinishPending && (!state.targetFormat || state.targetFormat === FORMATS.OPENAI)) {
    (tool.sentParts ??= []).push(partial_json);
  }
  results.push({ type: "content_block_delta", index: tool.blockIndex,
    delta: { type: "input_json_delta", partial_json } });
  state.toolArgBuffers.delete(index);
}

function startPendingTools(state, results, finishing = false) {
  // Started tools are immutable. Retain only the unresolved opener frontier so
  // fragmented arguments do not rescan every earlier parallel tool.
  for (const [index, tool] of state.pendingClaudeToolStarts || []) {
    if (!tool.ids.length || !tool.name || (!finishing && !tool.ready)) break;
    tool.started = true;
    tool.id = tool.ids.join("");
    tool.ids = null;
    tool.name = state.toolNameMap?.get(tool.name) || tool.name;
    state.pendingClaudeToolStarts.delete(index);
    results.push({ type: "content_block_start", index: tool.blockIndex,
      content_block: { type: CLAUDE_BLOCK.TOOL_USE, id: tool.id, name: tool.name, input: {} } });
    flushToolArguments(state, index, tool, results);
  }
}

function closeClaudeBlocks(state, results, final) {
  stopThinkingBlock(state, results);
  stopTextBlock(state, results);
  startPendingTools(state, results, true);
  for (const [index, tool] of state.toolCalls) {
    if (!tool.started || tool.closed) continue;
    if (tool.name === "Read") {
      const parts = state.toolArgBuffers?.get(index);
      if (parts?.length) {
        const partial_json = sanitizeToolArgs(parts.join(""), final);
        if (partial_json === null) continue;
        results.push({ type: "content_block_delta", index: tool.blockIndex,
          delta: { type: "input_json_delta", partial_json } });
        state.toolArgBuffers.delete(index);
      } else if (!final) continue;
    } else if (!final && (!state.targetFormat || state.targetFormat === FORMATS.OPENAI)) {
      const input = tool.sentParts?.join("");
      tool.sentParts = null;
      if (!parseChatToolInput(input)) continue;
    }
    tool.closed = true;
    results.push({ type: "content_block_stop", index: tool.blockIndex });
  }
}

function emitClaudeTerminal(state) {
  if (!state.claudeFinishPending || state.claudeTerminalEmitted) return null;
  state.claudeTerminalEmitted = true;
  const finishReason = state.claudeFinishPending;
  state.claudeFinishPending = null;
  const results = [];
  closeClaudeBlocks(state, results, true);
  state.toolArgBuffers?.clear();
  results.push(
    { type: "message_delta", delta: { stop_reason: convertFinishReason(finishReason) }, usage: state.claudeUsage || {} },
    { type: "message_stop" },
  );
  return results;
}

// Convert OpenAI stream chunk to Claude format
export function openaiToClaudeResponse(chunk, state) {
  if (!chunk) return emitClaudeTerminal(state);

  const results = [];

  // Split usage-only frames can arrive before or after the finish. Merge on
  // the inclusive side, then subtract cache reads/creation exactly once. Keep
  // OpenAI-only write lifetimes in accounting, never in the Messages buckets.
  const report = chunk.usage || chunk.x_groq?.usage;
  if (report) {
    const usage = mergeUsageSnapshot(state.claudeChatUsage, chunk);
    if (usage && usage !== state.claudeChatUsage) {
      state.claudeChatUsage = usage;
      state.usage = toOpenAIUsage(usage, "openai");
      state.claudeUsage = chatUsageToClaude(state.usage);
      // A Messages consumer merges deltas into the opening usage. Omission
      // would leave that consumer holding a superseded positive cache bucket.
      if (state.claudeStartUsage?.cache_read_input_tokens && usage.cached_tokens === 0) {
        state.claudeUsage.cache_read_input_tokens = 0;
      }
      if (state.claudeStartUsage?.cache_creation_input_tokens && getCacheCreationUsage(usage)?.total === 0) {
        state.claudeUsage.cache_creation_input_tokens = 0;
      }
    }
  }
  const completeUsage = (report?.prompt_tokens !== undefined || report?.input_tokens !== undefined) &&
    (report?.completion_tokens !== undefined || report?.output_tokens !== undefined);
  // Messages carries one answer. Never splice a multiplexed sibling's tool
  // deltas or terminal into choice zero when a provider changes frame order.
  const choice = chunk.choices?.find(item => (item.index ?? 0) === 0);
  if (!choice) return completeUsage ? emitClaudeTerminal(state) : null;
  const delta = choice.delta || {};
  if (state.claudeTerminalEmitted) return null;
  // First chunk - ALWAYS send message_start first
  if (!state.messageStartSent) {
    state.messageStartSent = true;
    state.messageId = chunk.id?.replace("chatcmpl-", "") || `msg_${Date.now()}`;
    if (!state.messageId || state.messageId === "chat" || state.messageId.length < 8) {
      state.messageId = chunk.extend_fields?.requestId ||
        chunk.extend_fields?.traceId ||
        `msg_${Date.now()}`;
    }
    state.model = state.responseModel || state.model || chunk.model || MODEL_FALLBACK;
    state.nextBlockIndex = 0;
    const initialUsage = state.claudeUsage || (state.geminiUsage && chatUsageToClaude(state.geminiUsage));
    state.claudeStartUsage = initialUsage;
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
        usage: { input_tokens: initialUsage?.input_tokens ?? 0, output_tokens: 0,
          ...(initialUsage?.cache_read_input_tokens ? { cache_read_input_tokens: initialUsage.cache_read_input_tokens } : {}),
          ...(initialUsage?.cache_creation_input_tokens ? { cache_creation_input_tokens: initialUsage.cache_creation_input_tokens } : {}),
          ...(initialUsage?.cache_creation ? { cache_creation: initialUsage.cache_creation } : {}),
          ...(initialUsage?.estimated ? { estimated: true } : {}),
          ...(initialUsage?.usage_invalid ? { usage_invalid: true } : {}) }
      }
    });
  }

  // Handle reasoning (thinking) across vendor shapes - GLM/DeepSeek/Qwen/MiniMax/etc.
  const reasoningContent = extractReasoningText(delta);
  if (reasoningContent) {
    stopTextBlock(state, results);

    if (!state.thinkingBlockStarted) {
      state.thinkingBlockIndex = state.nextBlockIndex++;
      state.thinkingBlockStarted = true;
      results.push({
        type: "content_block_start",
        index: state.thinkingBlockIndex,
        content_block: { type: CLAUDE_BLOCK.THINKING, thinking: "" }
      });
    }

    results.push({
      type: "content_block_delta",
      index: state.thinkingBlockIndex,
      delta: { type: "thinking_delta", thinking: reasoningContent }
    });
  }

  // Messages has text blocks and a refusal stop reason, not a refusal text block.
  const { content, refusal } = chatTextFields(delta);
  const textContent = (typeof content === "string" ? content : "") + (typeof refusal === "string" ? refusal : "");
  if (textContent) {
    stopThinkingBlock(state, results);

    if (!state.textBlockStarted) {
      state.textBlockIndex = state.nextBlockIndex++;
      state.textBlockStarted = true;
      state.textBlockClosed = false;
      results.push({
        type: "content_block_start",
        index: state.textBlockIndex,
        content_block: { type: CLAUDE_BLOCK.TEXT, text: "" }
      });
    }

    results.push({
      type: "content_block_delta",
      index: state.textBlockIndex,
      delta: { type: "text_delta", text: textContent }
    });
  }

  // Chat names can be fragmented independently of ids/arguments. Reserve block
  // order on first sight, but publish each immutable native start only once its
  // name is complete (the first argument, an exact declaration, or terminal).
  if (delta?.tool_calls) {
    const activeTools = new Map();
    for (const tc of delta.tool_calls) {
      const idx = tc.index ?? 0;
      let tool = state.toolCalls.get(idx);
      if (tool?.closed) continue;
      if (!tool) {
        stopThinkingBlock(state, results);
        stopTextBlock(state, results);
        tool = { ids: [], name: "", blockIndex: state.nextBlockIndex++, started: false, ready: false };
        state.toolCalls.set(idx, tool);
        (state.pendingClaudeToolStarts ??= new Map()).set(idx, tool);
      }
      if (!tool.started) {
        if (tc.id) tool.ids.push(tc.id);
        if (tc.function?.name) tool.name += tc.function.name;
        tool.ready = isCompleteToolName(state, tool.name, !!tc.function?.arguments || state.toolArgBuffers?.has(idx));
      }
      if (typeof tc.function?.arguments === "string" && tc.function.arguments) {
        state.toolArgBuffers ??= new Map();
        let parts = state.toolArgBuffers.get(idx);
        if (!parts) { parts = []; state.toolArgBuffers.set(idx, parts); }
        parts.push(tc.function.arguments);
        if (tool.started && tool.name !== "Read") activeTools.set(idx, tool);
      }
    }
    // Preserve native block order even when a single Chat delta lists active
    // tools in reverse order; untouched tools need no work.
    const ordered = activeTools.size > 1
      ? [...activeTools].sort((left, right) => left[1].blockIndex - right[1].blockIndex) : activeTools;
    for (const [index, tool] of ordered) flushToolArguments(state, index, tool, results);
    startPendingTools(state, results);
  }

  // Preserve the usual block-stop timing for complete inputs. Only partial
  // tool calls wait for the real usage trailer or stream boundary.
  if (choice.finish_reason && !state.claudeFinishPending) {
    closeClaudeBlocks(state, results, false);
    state.finishReason = choice.finish_reason;
    state.claudeFinishPending = choice.finish_reason;
  } else if (choice.finish_reason === OPENAI_FINISH.CONTENT_FILTER ||
      (choice.finish_reason === OPENAI_FINISH.LENGTH && state.claudeFinishPending !== OPENAI_FINISH.CONTENT_FILTER)) {
    // A later explicit refusal/truncation overrides a premature tool finish.
    state.finishReason = state.claudeFinishPending = choice.finish_reason;
  }
  if (state.claudeFinishPending && completeUsage && !state.toolCalls.size) results.push(...emitClaudeTerminal(state));

  return results.length > 0 ? results : null;
}

const convertFinishReason = (reason) => fromOpenAIFinish(reason, "claude");

// Register
register(FORMATS.OPENAI, FORMATS.CLAUDE, null, openaiToClaudeResponse);
