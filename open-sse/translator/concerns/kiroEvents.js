import { parseChatToolInput } from "../../utils/chatToolCalls.js";
import { estimateOutputTokens } from "../../utils/usageTracking.js";

const OPEN = "<thinking";
const CLOSE = "</thinking";

/**
 * Kiro sometimes puts private reasoning in the assistant channel. Only the
 * native reasoningContentEvent is publishable as reasoning. Keep at most a
 * delimiter prefix across events, never the hidden body. Pass null at EOF.
 */
export function createKiroTextFilter() {
  let pending = "";
  let depth = 0;
  let skipNewline = false;
  return (value) => {
    if (value === null) {
      const tail = depth ? "" : pending;
      pending = "";
      return tail;
    }
    if (!value) return "";
    const text = pending ? pending + value : value;
    pending = "";
    if (!text.includes("<") && !skipNewline) return depth ? "" : text;

    const visible = [];
    let start = 0;
    const append = end => {
      if (depth || end <= start) return;
      if (skipNewline) {
        if (text[start] === "\n") start++;
        else if (text.startsWith("\r\n", start)) start += 2;
        else if (text[start] === "\r" && start + 1 === text.length) {
          pending = "\r";
          return;
        }
        skipNewline = false;
      }
      if (end > start) visible.push(text.slice(start, end));
    };
    // Some events end in '<thinking' and continue with a newline instead of
    // '>'. Require a delimiter so e.g. <thinking_mode> stays ordinary markup.
    const markers = /<thinking(?:>|(?=[\t\r\n ]))|<\/thinking[\t\r\n ]*>/gi;
    for (let match; (match = markers.exec(text));) {
      const closing = match[0][1] === "/";
      if (closing && !depth) continue;
      append(match.index);
      depth += closing ? -1 : 1;
      skipNewline = depth === 0;
      start = markers.lastIndex;
    }
    const last = text.lastIndexOf("<");
    if (last >= start) {
      const tail = text.slice(last);
      if (tail.length <= CLOSE.length && (OPEN.startsWith(tail.toLowerCase()) || (depth && CLOSE.startsWith(tail.toLowerCase())))) pending = tail;
      else if (depth && /^<\/thinking[\t\r\n ]+$/i.test(tail)) pending = CLOSE;
    }
    append(pending ? last : text.length);
    return visible.join("");
  };
}

// AWS object events are snapshots, whereas string events are concatenable
// fragments. Some responses include both for one ID. Never serialize the
// snapshots as successive Chat argument deltas or discard the fragments.
export function appendKiroToolInput(tool, input) {
  if (input === undefined || input === "") return 0;
  if (typeof input === "string") {
    (tool.inputChunks ??= []).push(input);
    return Buffer.byteLength(input) + 8;
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Kiro tool input must be a JSON object");
  }
  const previous = tool.inputBytes ?? 0;
  tool.snapshot = input;
  tool.inputBytes = Buffer.byteLength(JSON.stringify(input));
  return tool.inputBytes - previous;
}

export function finishKiroToolInput(tool) {
  const raw = tool.inputChunks?.join("");
  let input = tool.snapshot;
  if (raw) {
    const parsed = parseChatToolInput(raw);
    if (!parsed) {
      throw new Error("Kiro tool input must be valid object JSON");
    }
    if (input) {
      for (const key of Object.keys(input)) {
        if (Object.hasOwn(parsed, key) && JSON.stringify(parsed[key]) !== JSON.stringify(input[key])) {
          throw new Error("Kiro tool input conflicts with its final snapshot");
        }
      }
      input = { ...parsed, ...input };
    } else input = parsed;
  }
  if (!input) throw new Error("Kiro tool call is missing input");
  if (tool.name === "tool_call") {
    if (typeof input.name !== "string" || !input.name.trim()) {
      throw new Error("Invalid Kiro tool_call payload: missing nested MCP tool name");
    }
    if (!Object.hasOwn(input, "arguments")) {
      throw new Error("Invalid Kiro tool_call payload: missing nested MCP tool arguments");
    }
  }
  return raw && !tool.snapshot ? raw : JSON.stringify(input);
}

function number(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return undefined;
  const count = Number(value);
  return Number.isFinite(count) && count >= 0 ? count : undefined;
}

function mergeCount(usage, key, value) {
  if (value === undefined) return;
  const count = number(value);
  if (!Number.isSafeInteger(count)) usage.usage_invalid = true;
  // A zero trailer is a placeholder, not a correction of a measured count.
  else if (count > 0 || usage[key] === undefined) usage[key] = count;
}

/** Accumulate only native usage envelopes, never arbitrary tool result fields. */
export function captureKiroUsage(state, eventType, payload) {
  const value = payload?.[eventType] ?? payload;
  if (eventType === "messageStopEvent" || eventType === "metadataEvent" || eventType === "MetadataEvent") {
    for (const metadata of [value, value?.metadataEvent, value?.metadata]) {
      if (metadata?.usage) captureKiroUsage(state, "usageEvent", metadata.usage);
      if (metadata?.metrics) captureKiroUsage(state, "metricsEvent", metadata.metrics);
    }
    return;
  }
  if (eventType === "contextUsageEvent") {
    const percentage = number(value?.contextUsagePercentage);
    if (percentage !== undefined && percentage <= 100) state.contextUsagePercentage = percentage;
    return;
  }
  if (eventType === "meteringEvent") {
    const credits = number(value?.usage);
    if (credits !== undefined) {
      const usage = state.usage ??= {};
      if (credits > 0 || usage.kiro_credits === undefined) {
        usage.kiro_credits = credits;
        usage.kiro_credit_unit = typeof value.unit === "string" ? value.unit : "credit";
      }
    } else if (value?.usage !== undefined) (state.usage ??= {}).usage_invalid = true;
    return;
  }
  if (!value || typeof value !== "object") return;
  const usage = state.usage ??= {};
  mergeCount(usage, "prompt_tokens", value.inputTokens ?? value.input_tokens);
  mergeCount(usage, "completion_tokens", value.outputTokens ?? value.output_tokens);
  mergeCount(usage, "total_tokens", value.totalTokens ?? value.total_tokens);
  mergeCount(usage, "reasoning_tokens", value.reasoningTokens ?? value.reasoning_tokens);
  mergeCount(usage, "cache_read_input_tokens", value.cacheReadInputTokens ?? value.cache_read_input_tokens ?? value.cachedTokens ?? value.cached_tokens);
  mergeCount(usage, "cache_creation_input_tokens", value.cacheCreationInputTokens ?? value.cache_creation_input_tokens ?? value.cacheWriteInputTokens ?? value.cache_write_input_tokens);
}

/** Kiro's input count already includes cache reads and writes. */
export function finishKiroUsage(state, contextWindow) {
  if (!state.usage) return null;
  const usage = { ...state.usage };
  const placeholder = usage.prompt_tokens === 0 && usage.completion_tokens === 0;
  if ((placeholder || usage.kiro_credits !== undefined) && !usage.total_tokens && !usage.prompt_tokens && !usage.completion_tokens && state.totalContentLength > 0) {
    delete usage.total_tokens;
    usage.completion_tokens = estimateOutputTokens(state.totalContentLength);
    if (state.contextUsagePercentage !== undefined && contextWindow > 0) {
      usage.prompt_tokens = Math.floor(state.contextUsagePercentage * contextWindow / 100);
    } else {
      delete usage.prompt_tokens;
    }
    usage.estimated = true;
  }
  const total = usage.prompt_tokens + usage.completion_tokens;
  if (Number.isSafeInteger(total)) {
    if (usage.total_tokens && usage.total_tokens !== total) usage.usage_invalid = true;
    else usage.total_tokens = total;
  } else if (usage.prompt_tokens !== undefined && usage.completion_tokens !== undefined) usage.usage_invalid = true;
  if (usage.reasoning_tokens !== undefined) {
    if (usage.reasoning_tokens > usage.completion_tokens) usage.usage_invalid = true;
    usage.completion_tokens_details = { reasoning_tokens: usage.reasoning_tokens };
  }
  const cached = usage.cache_read_input_tokens;
  const creation = usage.cache_creation_input_tokens;
  if (cached !== undefined || creation !== undefined) {
    usage.prompt_tokens_details = {};
    if (cached !== undefined) {
      usage.cached_tokens = cached;
      usage.prompt_tokens_details.cached_tokens = cached;
    }
    if (creation !== undefined) {
      usage.prompt_tokens_details.cache_creation_tokens = creation;
      // Without the inclusive cached_tokens discriminator, a flat creation
      // counter would make accounting add the writes to the prompt twice.
      if (cached === undefined) delete usage.cache_creation_input_tokens;
    }
  }
  return Object.keys(usage).length ? usage : null;
}
