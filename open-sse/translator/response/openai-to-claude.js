import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { ROLE, CLAUDE_BLOCK, CLAUDE_STOP, MODEL_FALLBACK, OPENAI_FINISH, RESPONSES_TOOL } from "../schema/index.js";
import { fromOpenAIFinish, malformedFunctionCallFailure } from "../concerns/finishReason.js";
import { extractReasoningText } from "../concerns/reasoning.js";
import { chatTextFields } from "../concerns/responsesText.js";
import { chatUsageToClaude, getCacheCreationUsage, toOpenAIUsage } from "../concerns/usage.js";
import { mergeUsageSnapshot } from "../../utils/usageTracking.js";
import { isCompleteToolName } from "../../utils/toolCompressor.js";
import { blocksChatToolFinish, chatToolSnapshot, createChatToolCollector, isCompleteChatTool, parseChatToolInput } from "../../utils/chatToolCalls.js";
import { messagesToolSlot } from "../../utils/chatDelta.js";
import { SSE_LIMITS } from "../../utils/sse.js";

export function invalidClaudeTool() {
  const { error } = malformedFunctionCallFailure();
  throw Object.assign(new Error(error.message), { code: error.code });
}

// The Chat custom-tool payload is literal text, not serialized function JSON.
// In particular a real empty string is different from missing input.
export function messagesToolInput(call, ids, interrupted) {
  // A complete object can precede a length limit (including a signed
  // Gemini invocation). There is no such evidence for freeform text.
  if (interrupted === OPENAI_FINISH.CONTENT_FILTER || (interrupted && call?.custom)) return null;
  const input = call?.custom ? { input: call.custom.input } : parseChatToolInput(call?.function?.arguments);
  if (!isCompleteChatTool(call, input) || ids.has(call.id)) {
    if (interrupted) return null;
    invalidClaudeTool();
  }
  ids.add(call.id);
  return input;
}

export function interruptedChatFinish(choice, refusal) {
  const native = typeof choice.native_finish_reason === "string" ? choice.native_finish_reason.toLowerCase() : null;
  if (choice.finish_reason === OPENAI_FINISH.CONTENT_FILTER || native === OPENAI_FINISH.CONTENT_FILTER ||
      native === CLAUDE_STOP.REFUSAL || refusal) return OPENAI_FINISH.CONTENT_FILTER;
  if (choice.finish_reason === OPENAI_FINISH.LENGTH || native === OPENAI_FINISH.LENGTH ||
      native === CLAUDE_STOP.MAX_TOKENS || native === CLAUDE_STOP.CONTEXT_LIMIT) return OPENAI_FINISH.LENGTH;
  return null;
}

// Only the Read compatibility adapter edits input. Preserve the provider's
// original serialization when none of those fields needs a correction.
export function normalizeReadInput(args) {
  let { limit, offset, pages } = args;
  if (typeof limit === "string" && /^\d+$/.test(limit)) limit = Number(limit);
  if (typeof offset === "string" && /^-?\d+$/.test(offset) && Number.isSafeInteger(Number(offset))) offset = Number(offset);
  if (typeof limit === "number") limit = limit < 1 ? undefined : Math.min(limit, 2000);
  if (typeof offset === "number" && offset < 0) offset = 0;
  if (pages !== undefined && !(typeof args.file_path === "string" && args.file_path.toLowerCase().endsWith(".pdf") &&
      typeof pages === "string" && /^\d+(?:-\d+)?$/.test(pages))) pages = undefined;
  if (limit === args.limit && offset === args.offset && pages === args.pages) return args;
  const normalized = { ...args };
  if (limit === undefined) delete normalized.limit;
  else normalized.limit = limit;
  if (offset !== undefined) normalized.offset = offset;
  if (pages === undefined) delete normalized.pages;
  if (!Object.keys(normalized).length) invalidClaudeTool();
  return normalized;
}

function stopText(state, results) {
  if (!state.claudeTextType) return;
  results.push({ type: "content_block_stop", index: state.nextBlockIndex - 1 });
  state.claudeTextType = null;
}

function retainText(state, parts, text) {
  state.claudePendingChars = (state.claudePendingChars || 0) + text.length;
  state.claudePendingParts = (state.claudePendingParts || 0) + 1;
  if (state.claudePendingChars > SSE_LIMITS.eventChars || state.claudePendingParts > SSE_LIMITS.outputItems) {
    throw new RangeError("Pending Messages content exceeds limit");
  }
  parts.push(text);
}

function emitText(state, type, text, results) {
  if (!text) return;
  const thinking = type === CLAUDE_BLOCK.THINKING;
  // Claude accepts whitespace inside real reasoning, not a blank thinking
  // block. Keep an undecided prefix only until the next block transition.
  if (thinking && state.claudeTextType !== type && !/\S/.test(text)) {
    retainText(state, state.claudeThinkingPrefix ??= [], text);
    return;
  }
  if (state.claudeThinkingPrefix) {
    if (thinking) text = state.claudeThinkingPrefix.join("") + text;
    state.claudeThinkingPrefix = null;
  }
  if (state.claudeTextType !== type) {
    stopText(state, results);
    state.claudeTextType = type;
    results.push({ type: "content_block_start", index: state.nextBlockIndex++,
      content_block: thinking ? { type, thinking: "" } : { type, text: "" } });
  }
  results.push({ type: "content_block_delta", index: state.nextBlockIndex - 1,
    delta: thinking ? { type: "thinking_delta", thinking: text } : { type: "text_delta", text } });
}

function appendText(state, type, text, results) {
  if (!text) return;
  const pending = state.claudeBlocks;
  if (!pending) return emitText(state, type, text, results);
  let run = pending.at(-1);
  if (run.type !== type) pending.push(run = { type, parts: [] });
  retainText(state, run.parts, text);
}

function startTool(state, tool, id, name, results) {
  tool.blockIndex = state.nextBlockIndex++;
  results.push({ type: "content_block_start", index: tool.blockIndex,
    content_block: { type: CLAUDE_BLOCK.TOOL_USE, id, name, input: {} } });
}

function emitArguments(results, index, partial_json) {
  results.push({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json } });
}

// Messages permits one active block. Stream the first ordinary tool's input
// immediately, but keep interleaved text and parallel calls in first-seen
// order until the owning block can really close. All fragments stay bounded.
function captureTools(state, calls, results) {
  if (!Array.isArray(calls)) invalidClaudeTool();
  state.collectClaudeTool ??= createChatToolCollector();
  for (const raw of calls) {
    if (!raw) continue;
    const call = raw.index == null || state.claudeSlots
      ? messagesToolSlot(state.claudeSlots ??= {}, raw, index => state.toolCalls.has(index)) : raw;
    if (!call) continue;
    const tool = state.collectClaudeTool(state.toolCalls, call);
    if (!tool.type) {
      state.claudeThinkingPrefix = null;
      stopText(state, results);
      tool.type = CLAUDE_BLOCK.TOOL_USE;
      (state.claudeBlocks ??= []).push(tool);
    }
    if (tool !== state.claudeBlocks[0] || tool.invalid || tool.kind === RESPONSES_TOOL.CUSTOM) continue;
    const args = call.function?.arguments;
    if (tool.blockIndex !== undefined) {
      // The immutable opener already belongs to this ID and name.
      if (call.id || call.function?.name) tool.invalid = true;
      else if (args) emitArguments(results, tool.blockIndex, args);
      continue;
    }
    if (tool.hasObjectStart == null && args && /\S/.test(args)) tool.hasObjectStart = args.trimStart()[0] === "{";
    if (!tool.hasObjectStart || !tool.ids.length || !tool.names.length || tool.waitForBoundary || state.claudeInterrupted) continue;
    if (tool.waitingForName && !call.function?.name) continue;
    const name = tool.names.join("");
    tool.waitingForName = !name.trim() || !isCompleteToolName(state, name, true);
    if (tool.waitingForName) continue;
    const id = tool.ids.join("");
    if (!id.trim()) continue;
    const restored = state.toolNameMap?.get(name) || name;
    if (restored === "Read") { tool.waitForBoundary = true; continue; }
    startTool(state, tool, id, restored, results);
    for (const part of tool.arguments) emitArguments(results, tool.blockIndex, part);
  }
}

function finishBlocks(state, results, interrupted) {
  stopText(state, results);
  if (!state.claudeBlocks) return;
  const ids = new Set();
  for (const block of state.claudeBlocks) {
    if (block.type !== CLAUDE_BLOCK.TOOL_USE) {
      emitText(state, block.type, block.parts.join(""), results);
      stopText(state, results);
      continue;
    }
    state.claudeThinkingPrefix = null;
    if (block.invalid && !interrupted) invalidClaudeTool();
    const call = chatToolSnapshot(block);
    const input = !block.invalid && messagesToolInput(call, ids, interrupted);
    if (input && block.blockIndex === undefined) {
      const name = call.custom?.name ?? call.function.name;
      if (!isCompleteToolName(state, name, true) && !state.declaredToolNames?.has(name) &&
          !state.toolNameMap?.has(name) && !state.customToolNames?.has(name)) {
        if (interrupted) continue;
        invalidClaudeTool();
      }
      const restored = state.toolNameMap?.get(name) || name;
      startTool(state, block, call.id, restored, results);
      if (call.custom) emitArguments(results, block.blockIndex, JSON.stringify(input));
      else if (restored === "Read") {
        const normalized = normalizeReadInput(input);
        emitArguments(results, block.blockIndex, normalized === input ? call.function.arguments : JSON.stringify(normalized));
      } else for (const part of block.arguments) emitArguments(results, block.blockIndex, part);
    }
    if (block.blockIndex !== undefined) results.push({ type: "content_block_stop", index: block.blockIndex });
  }
  state.claudeBlocks = null;
  state.toolCalls.clear();
}

function emitClaudeTerminal(state) {
  if (!state.claudeFinishPending || state.claudeTerminalEmitted) return null;
  state.claudeTerminalEmitted = true;
  let finish = state.claudeInterrupted || state.claudeFinishPending;
  if (state.claudeSlots?.invalid || (!state.claudeInterrupted && finish === OPENAI_FINISH.TOOL_CALLS && !state.claudeBlocks)) invalidClaudeTool();
  if (state.claudeBlocks && !state.claudeRepairBlocked && [OPENAI_FINISH.STOP, "other"].includes(finish)) {
    finish = OPENAI_FINISH.TOOL_CALLS;
  }
  const results = [];
  finishBlocks(state, results, state.claudeInterrupted);
  state.finishReason = finish;
  results.push(
    { type: "message_delta", delta: { stop_reason: fromOpenAIFinish(finish, FORMATS.CLAUDE) }, usage: state.claudeUsage || {} },
    { type: "message_stop" },
  );
  return results;
}

export function openaiToClaudeResponse(chunk, state) {
  if (!chunk) return emitClaudeTerminal(state);
  if (state.claudeTerminalEmitted) return null;
  const results = [];

  // Split usage-only frames can arrive before or after the finish. Merge on
  // the inclusive side, then subtract cache reads/creation exactly once. Keep
  // OpenAI-only write lifetimes in accounting, never in the Messages buckets.
  if (chunk.usage || chunk.x_groq?.usage) {
    const usage = mergeUsageSnapshot(state.claudeChatUsage, chunk);
    if (usage && usage !== state.claudeChatUsage) {
      state.claudeChatUsage = usage;
      state.usage = toOpenAIUsage(usage, "openai");
      state.claudeUsage = chatUsageToClaude(state.usage);
      // Omission would leave a Messages consumer holding a superseded bucket.
      if (state.claudeStartUsage?.cache_read_input_tokens && usage.cached_tokens === 0) {
        state.claudeUsage.cache_read_input_tokens = 0;
      }
      if (state.claudeStartUsage?.cache_creation_input_tokens && getCacheCreationUsage(usage)?.total === 0) {
        state.claudeUsage.cache_creation_input_tokens = 0;
      }
    }
  }
  const choice = chunk.choices?.find(item => (item.index ?? 0) === 0);
  if (!choice) return null;
  const delta = choice.delta || {};
  if (!state.messageStartSent) {
    state.messageStartSent = true;
    state.messageId = chunk.id?.replace("chatcmpl-", "") || `msg_${Date.now()}`;
    if (!state.messageId || state.messageId === "chat" || state.messageId.length < 8) {
      state.messageId = chunk.extend_fields?.requestId || chunk.extend_fields?.traceId || `msg_${Date.now()}`;
    }
    state.model = state.responseModel || state.model || chunk.model || MODEL_FALLBACK;
    state.nextBlockIndex = 0;
    const initialUsage = state.claudeUsage || (state.geminiUsage && chatUsageToClaude(state.geminiUsage));
    state.claudeStartUsage = initialUsage;
    results.push({
      type: "message_start",
      message: {
        id: state.messageId, type: "message", role: ROLE.ASSISTANT, model: state.model,
        content: [], stop_reason: null, stop_sequence: null,
        usage: { input_tokens: initialUsage?.input_tokens ?? 0, output_tokens: 0,
          ...(initialUsage?.cache_read_input_tokens ? { cache_read_input_tokens: initialUsage.cache_read_input_tokens } : {}),
          ...(initialUsage?.cache_creation_input_tokens ? { cache_creation_input_tokens: initialUsage.cache_creation_input_tokens } : {}),
          ...(initialUsage?.cache_creation ? { cache_creation: initialUsage.cache_creation } : {}),
          ...(initialUsage?.estimated ? { estimated: true } : {}),
          ...(initialUsage?.usage_invalid ? { usage_invalid: true } : {}) }
      }
    });
  }

  const { content, refusal } = chatTextFields(delta);
  appendText(state, CLAUDE_BLOCK.THINKING, extractReasoningText(delta), results);
  if (typeof content === "string") appendText(state, CLAUDE_BLOCK.TEXT, content, results);
  if (typeof refusal === "string") appendText(state, CLAUDE_BLOCK.TEXT, refusal, results);

  const interrupted = interruptedChatFinish(choice, refusal);
  if (interrupted && state.claudeInterrupted !== OPENAI_FINISH.CONTENT_FILTER) state.claudeInterrupted = interrupted;
  state.claudeRepairBlocked ||= blocksChatToolFinish(choice);
  if (delta.tool_calls != null) captureTools(state, delta.tool_calls, results);
  // Chat providers can repeat a preliminary finish, deliver more arguments,
  // correct cumulative usage or send a real error. The transport owns the
  // bounded trailer grace and calls us with null at the actual boundary.
  if (choice.finish_reason) state.claudeFinishPending ||= choice.finish_reason;
  return results.length > 0 ? results : null;
}

register(FORMATS.OPENAI, FORMATS.CLAUDE, null, openaiToClaudeResponse);
