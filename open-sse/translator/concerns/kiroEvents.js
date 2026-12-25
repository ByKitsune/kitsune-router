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
    const markers = /<thinking(?:>|(?=[\t\r\n ]))|<\/thinking[\t\r\n ]*>/g;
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
      if (OPEN.startsWith(tail) || (depth && CLOSE.startsWith(tail))) pending = tail;
      else if (depth && /^<\/thinking[\t\r\n ]+$/.test(tail)) pending = CLOSE;
    }
    append(pending ? last : text.length);
    return visible.join("");
  };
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
  if (eventType === "contextUsageEvent") {
    const percentage = number(value?.contextUsagePercentage);
    if (percentage !== undefined && percentage <= 100) state.contextUsagePercentage = percentage;
    return;
  }
  if (eventType === "meteringEvent") {
    const credits = number(value?.usage);
    if (credits !== undefined) {
      const usage = state.usage ??= {};
      usage.kiro_credits = credits;
      usage.kiro_credit_unit = typeof value.unit === "string" ? value.unit : "credit";
    }
    return;
  }
  if (!value || typeof value !== "object") return;
  const usage = state.usage ??= {};
  mergeCount(usage, "prompt_tokens", value.inputTokens ?? value.input_tokens);
  mergeCount(usage, "completion_tokens", value.outputTokens ?? value.output_tokens);
  mergeCount(usage, "cache_read_input_tokens", value.cacheReadInputTokens ?? value.cache_read_input_tokens ?? value.cachedTokens ?? value.cached_tokens);
  mergeCount(usage, "cache_creation_input_tokens", value.cacheCreationInputTokens ?? value.cache_creation_input_tokens ?? value.cacheWriteInputTokens);
}

/** Kiro's input count already includes cache reads and writes. */
export function finishKiroUsage(state, contextWindow) {
  if (!state.usage) return null;
  const usage = { ...state.usage };
  const placeholder = usage.prompt_tokens === 0 && usage.completion_tokens === 0;
  if ((placeholder || usage.kiro_credits !== undefined) && !usage.prompt_tokens && !usage.completion_tokens && state.totalContentLength > 0) {
    usage.completion_tokens = estimateOutputTokens(state.totalContentLength);
    if (state.contextUsagePercentage !== undefined && contextWindow > 0) {
      usage.prompt_tokens = Math.floor(state.contextUsagePercentage * contextWindow / 100);
    } else {
      delete usage.prompt_tokens;
    }
    usage.estimated = true;
  }
  const total = usage.prompt_tokens + usage.completion_tokens;
  if (Number.isSafeInteger(total)) usage.total_tokens = total;
  else if (usage.prompt_tokens !== undefined && usage.completion_tokens !== undefined) usage.usage_invalid = true;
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
