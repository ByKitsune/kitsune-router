import { isDeepStrictEqual } from "node:util";
import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { ROLE, OPENAI_BLOCK, OPENAI_FINISH } from "../schema/index.js";
import { buildChunk } from "../concerns/chunk.js";
import { hasInvalidUsageCounters, mergeOpenAIUsage, reportedUsageCost, toOpenAIUsage } from "../concerns/usage.js";
import { reasoningDelta } from "../concerns/reasoning.js";
import { toOpenAIFinish } from "../concerns/finishReason.js";
import { classifyProviderAccess } from "../../services/providerAccess.js";
import { sanitizeClientError } from "../../utils/clientErrors.js";
import { requestRefusalDetails } from "../../utils/error.js";
import { parseSSEEvent, SSE_LIMITS } from "../../utils/sse.js";
import { parseChatToolInput } from "../../utils/chatToolCalls.js";

// The Responses encoder owns state.responseId, state.usage and its own tool
// indexes. Its preallocated ID is not proof the CommandCode decoder has run.
function commandState(state, model) {
  return state.commandCode ??= {
    // The Responses pivot adds resp_ to the intermediate ID itself.
    id: (state.sourceFormat === FORMATS.OPENAI_RESPONSES ? state.responseId?.replace(/^resp_/, "") : state.responseId) || `chatcmpl-${Date.now()}`,
    created: state.created ?? Math.floor(Date.now() / 1000),
    model: state.model || model || FORMATS.COMMANDCODE,
    tools: new Map(), toolChars: 0, toolFragments: 0, started: false, finished: false,
  };
}

export function parseCommandCodeFrame(line) {
  line = line.trim();
  if (!line || line.startsWith(":") || line.startsWith("event:")) return null;
  const data = line.startsWith("data:") ? line.slice(5).trim() : line;
  if (!data) return null;
  return parseSSEEvent({ data });
}

const record = value => value && typeof value === "object" && !Array.isArray(value);
const nonempty = value => typeof value === "string" && value.trim() !== "";
const supportedFinishes = new Set(Object.values(OPENAI_FINISH));

function measuredUsage(raw) {
  if (!record(raw)) return null;
  const native = raw.inputTokens !== undefined || raw.outputTokens !== undefined || raw.totalTokens !== undefined ||
    raw.cachedInputTokens !== undefined || raw.cacheReadTokens !== undefined || raw.reasoningTokens !== undefined ||
    raw.inputTokenDetails?.cacheReadTokens !== undefined || raw.inputTokenDetails?.cacheWriteTokens !== undefined ||
    raw.outputTokenDetails?.reasoningTokens !== undefined;
  const responses = raw.input_tokens !== undefined || raw.output_tokens !== undefined;
  const kind = native ? "commandcode" : responses ? "responses" : "openai";
  if (hasInvalidUsageCounters(raw, kind)) return null;
  if (!native && !responses && raw.prompt_tokens === undefined && raw.completion_tokens === undefined && raw.total_tokens === undefined) return null;
  return toOpenAIUsage(raw, kind);
}

// AI SDK finish-step.usage belongs to one model step; finish.totalUsage
// describes the entire generation. Never add a final report onto its steps.
function addStep(previous, current) {
  if (!previous) return current;
  const sum = {};
  for (const key of ["prompt_tokens", "completion_tokens", "total_tokens", "cost"]) {
    if (previous[key] !== undefined && current[key] !== undefined) sum[key] = previous[key] + current[key];
  }
  for (const key of ["prompt_tokens_details", "completion_tokens_details"]) {
    if (!previous[key] && !current[key]) continue;
    const details = { ...previous[key] };
    for (const [field, count] of Object.entries(current[key] || {})) {
      if (typeof count === "number") details[field] = (details[field] ?? 0) + count;
    }
    sum[key] = details;
  }
  if (previous.estimated || current.estimated) sum.estimated = true;
  if (previous.token_counts_partial || current.token_counts_partial) sum.token_counts_partial = true;
  if (previous.usage_invalid || current.usage_invalid || hasInvalidUsageCounters(sum)) sum.usage_invalid = true;
  return sum;
}

// `totalUsage` can be a sparse correction (including a cost-only receipt).
// Keep matching details, but never assign the old split to a different total.
function mergeReport(before, raw) {
  const next = measuredUsage(raw);
  if (!next) {
    const cost = reportedUsageCost(raw);
    return cost === undefined ? before : { ...before, cost };
  }
  if (!before) return next;
  const merged = mergeOpenAIUsage(before, next);
  if (next.total_tokens !== undefined && next.token_counts_partial &&
      next.total_tokens !== merged.prompt_tokens + merged.completion_tokens) {
    if (next.cost === undefined && before.cost !== undefined) next.cost = before.cost;
    return next;
  }
  if (merged.prompt_tokens != null && merged.completion_tokens != null &&
      merged.total_tokens === merged.prompt_tokens + merged.completion_tokens) delete merged.token_counts_partial;
  return merged;
}

export function recordCommandCodeUsage(event, state) {
  const step = event.type === "finish-step" && measuredUsage(event.usage);
  const rejection = event.type === "error" || event.type === "finish-step" || event.type === "finish" ? event.error : null;
  let usage = step ? addStep(state.usage, step) : state.usage;
  if (rejection) {
    usage = mergeReport(usage, rejection.usage);
    usage = mergeReport(usage, rejection.totalUsage);
  }
  if (!step) usage = mergeReport(usage, event.usage);
  state.usage = mergeReport(usage, event.totalUsage);
}

function wireError(event) {
  const raw = record(event.error) ? event.error : typeof event.error === "string" ? { message: event.error } : event;
  const explicit = [raw.statusCode, raw.status, raw.status_code, event.statusCode, event.status, raw.code]
    .find(value => (typeof value === "number" || typeof value === "string") && /^[45]\d{2}$/.test(value));
  // Only an error frame can carry access evidence. Preserve its allowlisted
  // native code for the downstream classifier, not private decision fields.
  const denial = classifyProviderAccess(FORMATS.COMMANDCODE, explicit ? Number(explicit) : 200, { type: "error", error: raw });
  // Preserve a native content code for both the preflight HTTP projection
  // and the late SSE path. Access checks may already have hidden private prose.
  const refusal = requestRefusalDetails(raw, FORMATS.COMMANDCODE);
  if (refusal) return { statusCode: refusal.status, type: refusal.type,
    code: refusal.code, message: denial?.message ?? refusal.message };
  if (denial) return { statusCode: denial.status, message: denial.message,
    code: raw.code ?? raw.error_code ?? (typeof raw.error === "string" ? raw.error : raw.type) };
  const safe = sanitizeClientError(raw, { status: Number(explicit) || 502 });
  return {
    message: safe.message,
    ...(raw.type && raw.type !== "error" && { type: safe.type }),
    ...(raw.code != null && { code: safe.code }),
    ...(safe.param && { param: safe.param }),
    ...(explicit && { statusCode: Number(explicit) }),
  };
}

function failure(state, error) {
  state.responseErrorSent = true;
  const usage = state.commandCode?.usage;
  return [{ error, ...(usage && { usage }) }];
}

export function interruptedCommandCodeResponse(state) {
  return failure(state, { type: "server_error", code: "stream_disconnected", statusCode: 502,
    message: "The upstream stream ended without a valid finish event." });
}

function invalidCall(state) {
  return failure(state, { type: "server_error", code: "malformed_function_call", statusCode: 502,
    message: "The upstream tool call was incomplete or inconsistent." });
}

function toolEvent(event, state, stream) {
  const id = event.toolCallId ?? event.id;
  if (!nonempty(id) || (event.toolCallId != null && event.id != null && event.toolCallId !== event.id) ||
      event.invalid === true || event.providerExecuted === true || stream.resolvedTools?.has(id) ||
      ++stream.toolFragments > SSE_LIMITS.outputItems) return invalidCall(state);
  let tool = stream.tools.get(id);
  if (!tool) {
    stream.toolChars += id.length;
    tool = { index: stream.tools.size, fragments: [], emitted: false };
    stream.tools.set(id, tool);
  }
  if (nonempty(event.toolName)) {
    if (tool.name && tool.name !== event.toolName) return invalidCall(state);
    if (!tool.name) stream.toolChars += event.toolName.length;
    tool.name = event.toolName;
  }
  if (stream.toolChars > SSE_LIMITS.eventChars) return invalidCall(state);
  let args = "";
  if (event.type === "tool-input-start") tool.opened = true;
  if (event.type === "tool-input-end") {
    tool.ended = true;
    return null;
  }
  if (event.type === "tool-input-delta") {
    args = event.delta ?? event.inputTextDelta;
    if (typeof args !== "string" || tool.complete || tool.ended) return invalidCall(state);
    if (args) {
      stream.toolChars += args.length;
      if (stream.toolChars > SSE_LIMITS.eventChars) return invalidCall(state);
      tool.fragments.push(args);
    }
  } else if (event.type === "tool-call") {
    const value = parseChatToolInput(event.input);
    if (!tool.name || !value) return invalidCall(state);
    const snapshot = typeof event.input === "string" ? event.input : JSON.stringify(value);
    const prefix = tool.fragments.join("");
    if (snapshot.startsWith(prefix)) {
      args = snapshot.slice(prefix.length);
      stream.toolChars += args.length;
      if (stream.toolChars > SSE_LIMITS.eventChars) return invalidCall(state);
      if (args) tool.fragments.push(args);
    } else if (!isDeepStrictEqual(parseChatToolInput(prefix), value)) return invalidCall(state);
    tool.complete = true;
  }
  if (!tool.name || (!tool.opened && !tool.complete)) return null;
  const call = { index: tool.index, function: {} };
  if (!tool.emitted) {
    tool.emitted = true;
    call.id = id;
    call.type = OPENAI_BLOCK.FUNCTION;
    call.function.name = tool.name;
    args = tool.fragments.join("");
  } else if (!args) return null;
  call.function.arguments = args;
  const delta = { ...(!stream.started && { role: ROLE.ASSISTANT }), tool_calls: [call] };
  stream.started = true;
  return [buildChunk(stream, delta)];
}

export function commandCodeToOpenAIResponse(chunk, state) {
  if (chunk == null || state.responseErrorSent || state.commandCode?.finished) return null;
  let event = chunk;
  if (typeof chunk === "string") {
    try { event = parseCommandCodeFrame(chunk); } catch { return interruptedCommandCodeResponse(state); }
    if (!event) return null;
  }
  if (event.object === "chat.completion.chunk" && !event.error) return event;
  if (!record(event) || (!event.type && !event.error)) return interruptedCommandCodeResponse(state);
  const stream = commandState(state, event.model);
  if (!event.type) event = { ...event, type: "error" };
  if (event.usage || event.totalUsage || event.error) recordCommandCodeUsage(event, stream);
  if (event.error && event.type !== "error" && event.type !== "finish-step" && event.type !== "finish") {
    // A tool's error payload is not a provider account decision.
    return interruptedCommandCodeResponse(state);
  }
  switch (event.type) {
    case "text-delta":
    case "reasoning-delta": {
      const text = event.text ?? event.delta;
      if (typeof text !== "string") return interruptedCommandCodeResponse(state);
      if (!text) return null;
      const delta = event.type === "reasoning-delta" ? reasoningDelta(text, !stream.started)
        : { ...(!stream.started && { role: ROLE.ASSISTANT }), content: text };
      stream.started = true;
      return [buildChunk(stream, delta)];
    }
    case "tool-input-start":
    case "tool-input-delta":
    case "tool-input-end":
    case "tool-call": return toolEvent(event, state, stream);
    case "tool-input-error":
    case "tool-error":
    case "tool-output-error":
    case "tool-output-denied":
    case "tool-execution-denied": return invalidCall(state);
    case "tool-result":
    case "tool-output-available": {
      // A native result means this invocation is no longer a client handoff,
      // even when a later snapshot repeats the tool call.
      const id = event.toolCallId ?? event.id;
      if (!nonempty(id) || stream.tools.has(id) || ++stream.toolFragments > SSE_LIMITS.outputItems) return invalidCall(state);
      stream.toolChars += id.length;
      if (stream.toolChars > SSE_LIMITS.eventChars) return invalidCall(state);
      (stream.resolvedTools ??= new Set()).add(id);
      return null;
    }
    case "finish-step":
    case "finish": {
      if (event.error) return failure(state, wireError(event));
      const reason = record(event.finishReason) ? event.finishReason.unified : event.finishReason;
      if (event.finishReason != null) {
        const mapped = toOpenAIFinish(reason, FORMATS.COMMANDCODE);
        if (!reason || reason === "error" || !supportedFinishes.has(mapped)) return interruptedCommandCodeResponse(state);
        if (stream.reason !== OPENAI_FINISH.CONTENT_FILTER &&
            (stream.reason !== OPENAI_FINISH.LENGTH || mapped === OPENAI_FINISH.CONTENT_FILTER)) stream.reason = mapped;
      }
      if (event.type !== "finish") return null;
      const incomplete = stream.reason === OPENAI_FINISH.CONTENT_FILTER || stream.reason === OPENAI_FINISH.LENGTH;
      if (!incomplete) {
        if (stream.reason === OPENAI_FINISH.TOOL_CALLS && !stream.tools.size) return invalidCall(state);
        for (const tool of stream.tools.values()) {
          if (!tool.emitted || (!tool.complete && !parseChatToolInput(tool.fragments.join("")))) return invalidCall(state);
        }
      }
      const finish = !incomplete && stream.tools.size ? OPENAI_FINISH.TOOL_CALLS : stream.reason || OPENAI_FINISH.STOP;
      const finalChunk = buildChunk(stream, {}, finish);
      if (stream.usage) finalChunk.usage = stream.usage;
      stream.finished = true;
      return [finalChunk];
    }
    case "error": return failure(state, wireError(event));
    case "abort": return interruptedCommandCodeResponse(state);
    default: return null;
  }
}

register(FORMATS.COMMANDCODE, FORMATS.OPENAI, null, commandCodeToOpenAIResponse);
