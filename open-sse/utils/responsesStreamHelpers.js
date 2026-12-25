// Helpers for OpenAI Responses API streaming termination + event framing
import { FORMATS } from "../translator/formats.js";
import { formatSSE } from "./streamHelpers.js";
import { parseSSEEvent, SSE_LIMITS } from "./sse.js";
import { MAX_UPSTREAM_ACCOUNTING_BYTES } from "./error.js";
import { ERROR_EVENT_METADATA } from "../config/errorConfig.js";
import { reportedUsageCost } from "../translator/concerns/usage.js";

// Responses API events that signal the stream has reached a terminal state
const OPENAI_RESPONSES_TERMINAL_EVENTS = new Set([
  "response.completed",
  "response.incomplete",
  "response.done",
  "response.failed",
  "response.cancelled",
  "error"
]);

export function getOpenAIResponsesEventName(eventName, chunk) {
  // A relay can pair the next event field with a data-only item. Neither
  // that field nor a nested snapshot can turn a typed delta into a terminal.
  if (typeof chunk?.type === "string" && chunk.type) return chunk.type;
  if (eventName && eventName !== "message") return eventName;
  const status = chunk?.response?.status;
  if (status === "completed" || status === "incomplete" || status === "failed" || status === "cancelled") {
    return `response.${status}`;
  }
  return eventName || null;
}

export function isOpenAIResponsesTerminalEvent(eventName, chunk) {
  return OPENAI_RESPONSES_TERMINAL_EVENTS.has(getOpenAIResponsesEventName(eventName, chunk));
}

function completeUsage(usage) {
  return (usage?.input_tokens !== undefined || usage?.prompt_tokens !== undefined) &&
    (usage?.output_tokens !== undefined || usage?.completion_tokens !== undefined);
}

function mergeResponsesUsage(previous, next) {
  if (!next || typeof next !== "object" || Array.isArray(next)) return previous;
  if (!previous) return next;
  if (completeUsage(next)) {
    const cost = reportedUsageCost(previous);
    return cost !== undefined && next.cost === undefined ? { ...next, cost } : next;
  }
  const merged = { ...previous, ...next };
  const input = merged.input_tokens ?? merged.prompt_tokens;
  const output = merged.output_tokens ?? merged.completion_tokens;
  if (Number.isSafeInteger(input) && Number.isSafeInteger(output) && Number.isSafeInteger(input + output)) {
    merged.total_tokens = input + output;
  }
  return merged;
}

// A stream may begin with the failure itself, without response.created.
function consistentFailureIds(data, id) {
  return (id == null || (typeof id === "string" && !!id.trim())) &&
    (data.response?.id == null || data.response.id === id) &&
    (data.response_id == null || data.response_id === id) &&
    (data.error?.response_id == null || data.error.response_id === id) &&
    (data.response?.error?.response_id == null || data.response.error.response_id === id);
}

// Only a terminal error may consume lookahead. Codex can send the receipt
// in a companion response.failed. Do not wait for more bytes, cross DONE,
// or borrow usage from another error or response in the same transport read.
function pairedFailureReceipt(data, responseId, events) {
  const error = data.error ?? data.response?.error ?? data;
  const code = error.code ?? error.error_code;
  const id = responseId ?? data.response?.id ?? data.response_id ?? error.response_id;
  if (!events || !consistentFailureIds(data, id) || (code == null && !error.message)) return null;
  try {
    const frame = events.next().value;
    if (!frame || frame.data.length > MAX_UPSTREAM_ACCOUNTING_BYTES) return null;
    const next = parseSSEEvent(frame);
    const response = next.response;
    if (getOpenAIResponsesEventName(frame.event, next) !== "response.failed" || !response?.error ||
        (response.status != null && response.status !== "failed") || (id != null && response.id !== id) ||
        !consistentFailureIds(next, response.id)) return null;
    const other = response.error;
    if ((other.code ?? other.error_code) !== code || (code == null && error.message !== other.message)) return null;
    return response.usage ?? next.usage ?? other.usage;
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof RangeError || error instanceof TypeError)) throw error;
    // An invalid suffix cannot turn a known refusal into a disconnect.
    return null;
  }
}

// One lifecycle for native SSE, translated SSE and forced JSON. The input is
// owned by JSON.parse. Hold only completed items, never partial tool arguments
// or text deltas, when repairing an omitted/empty terminal output snapshot.
export function createResponsesStreamState({ collectOutput = false } = {}) {
  let items;
  let itemChars = 0;
  let nextItemIndex = 0;
  let terminal = null;
  let usage = null;
  let terminalUsage = null;
  let responseId;
  let sequence;
  const completedItems = () => items
    ? [...items.entries()].sort(([left], [right]) => left - right).map(([, entry]) => entry.item)
    : [];
  return {
    get responseId() { return responseId; },
    get nextSequence() { return sequence === undefined ? undefined : sequence + 1; },
    get usage() { return usage; },
    get terminal() { return terminal; },
    get hasFinalUsage() { return completeUsage(terminalUsage); },
    completedItems,
    observe(eventName, data, chars, bufferedEvents) {
      // Some gateways put the diagnostic type directly in event:error.
      // A real response.* delta still wins over a stray SSE field.
      if (eventName === "error" && !data.error && !data.response && typeof data.type === "string" &&
          /^(?:invalid_request|invalid_argument|bad_request|[a-z_]+_error)$/.test(data.type) &&
          (data.code != null || typeof data.message === "string")) {
        data = { type: "error", error: data, sequence_number: data.sequence_number };
      }
      // A native, typed error is already part of the Responses protocol.
      // A gateway's bare {error: …} envelope needs a response.failed event.
      const type = !data.type && data.error ? "response.failed" : getOpenAIResponsesEventName(eventName, data);
      if (type) data.type = type;
      const response = data.response && typeof data.response === "object" && !Array.isArray(data.response) ? data.response : null;
      const status = response?.status;
      const incomplete = type === "response.incomplete" || status === "incomplete";
      const cancelled = type === "response.cancelled" || status === "cancelled";
      const failed = type === "response.failed" || status === "failed" || cancelled ||
        data.error || (!incomplete && response?.error);
      let report = response?.usage ?? data.usage;
      if (type === "error" || failed) {
        report ??= data.error?.usage ?? response?.error?.usage;
        if (!completeUsage(report) && (type === "error" || data.error)) {
          report = mergeResponsesUsage(report, pairedFailureReceipt(data, responseId, bufferedEvents));
        }
      }

      // During terminal grace only usage and real failures belong to this
      // result. A repeated completion must not erase its output or change an
      // incomplete response into a success.
      if (terminal && responseId && response?.id && response.id !== responseId) return null;
      if (terminal && !failed && type !== "error") {
        if (report && (!type || type === "usage" || type === "response.usage" || OPENAI_RESPONSES_TERMINAL_EVENTS.has(type))) {
          terminalUsage = mergeResponsesUsage(terminalUsage, report);
          usage = mergeResponsesUsage(usage, report);
          if (usage) terminal.response.usage = usage;
          const tier = response?.service_tier ?? data.service_tier;
          if (typeof tier === "string" && tier) terminal.response.service_tier = tier;
        }
        return null;
      }

      if (typeof response?.id === "string" && response.id) responseId = response.id;
      if (Number.isSafeInteger(data.sequence_number)) sequence = data.sequence_number;
      usage = mergeResponsesUsage(usage, report);
      if (type === "error") {
        if (usage) data.usage = usage;
        return data;
      }
      if (failed || OPENAI_RESPONSES_TERMINAL_EVENTS.has(type)) {
        const invalid = !response || (response.output != null && !Array.isArray(response.output)) ||
          (status != null && status !== "completed" && status !== "incomplete");
        if (failed || invalid) {
          const error = response?.error || data.error || {
            type: "stream_error", code: cancelled ? "response_cancelled" : failed ? "upstream_error" : "invalid_stream",
            message: cancelled ? "Upstream response was cancelled" : failed ? "Upstream response failed" : "Invalid upstream response terminal",
          };
          const failureSequence = Number.isSafeInteger(data.sequence_number) ? data.sequence_number : this.nextSequence;
          return {
            type: "response.failed",
            ...(failureSequence !== undefined ? { sequence_number: failureSequence } : {}),
            ...(data.object == null && data.metadata && { [ERROR_EVENT_METADATA]: data.metadata }),
            response: { ...response, ...(responseId ? { id: responseId } : {}), status: "failed", error, ...(usage ? { usage } : {}) },
          };
        }
        if (incomplete) data.type = "response.incomplete";
        if (responseId && !response.id) response.id = responseId;
        response.status = incomplete ? "incomplete" : "completed";
        if (items && !response.output?.length) response.output = completedItems();
        items = undefined;
        terminal = data;
        terminalUsage = mergeResponsesUsage(null, report);
        if (usage) response.usage = usage;
      } else if (collectOutput && type === "response.output_item.done" && data.item) {
        if (typeof data.item !== "object" || Array.isArray(data.item)) throw new TypeError("Invalid upstream Responses output item");
        items ??= new Map();
        const index = data.output_index ?? nextItemIndex;
        nextItemIndex = Math.max(nextItemIndex, index + 1);
        itemChars += chars - (items.get(index)?.chars ?? 0);
        if (index >= SSE_LIMITS.outputItems || itemChars > SSE_LIMITS.eventChars) throw new RangeError("Upstream Responses output exceeds limit");
        items.set(index, { item: data.item, chars });
      }
      return data;
    },
  };
}

const sharedEncoder = new TextEncoder();

// Encoded response.failed + [DONE] payload for aborted/stalled Responses passthrough streams.
// Optional message carries the real abort cause (e.g. "stream stall timeout (360000ms)");
// defaults to the generic text so existing snapshots stay stable.
export function buildAbortedResponsesTerminalBytes(message) {
  return sharedEncoder.encode(`${formatIncompleteOpenAIResponsesStreamFailure(message)}data: [DONE]\n\n`);
}

// Synthesize a response.failed event for streams that close without a terminal event
export function formatIncompleteOpenAIResponsesStreamFailure(message) {
  return formatSSE({
    event: "response.failed",
    data: {
      type: "response.failed",
      response: {
        id: `resp_${Date.now()}`,
        status: "failed",
        error: {
          type: "stream_error",
          code: "stream_disconnected",
          message: message || "stream closed before response.completed"
        }
      }
    }
  }, FORMATS.OPENAI_RESPONSES);
}
