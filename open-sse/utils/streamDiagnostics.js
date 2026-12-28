import { requestLogContext } from "./requestLogContext.js";
import { FORMATS } from "../translator/formats.js";

// Never log arbitrary SSE labels, IDs, URLs, error text or packet contents.
// Unknown vendor extensions still contribute to counts, not label cardinality.
const events = new Set([
  "error", "ping", "usage", "message_start", "message_delta", "message_stop",
  "content_block_start", "content_block_delta", "content_block_stop",
  "response.created", "response.in_progress", "response.queued", "response.completed", "response.failed",
  "response.incomplete", "response.cancelled", "response.done", "response.output_item.added", "response.output_item.done",
  "response.content_part.added", "response.content_part.done", "response.output_text.delta", "response.output_text.done",
  "response.function_call_arguments.delta", "response.function_call_arguments.done",
  "response.reasoning_summary_text.delta", "response.reasoning_summary_text.done", "response.reasoning_text.delta",
  "response.custom_tool_call_input.delta", "response.custom_tool_call_input.done", "response.usage",
]);
const formats = new Set(Object.values(FORMATS));

export function streamReadCause(error) {
  switch (error?.code ?? error?.cause?.code) {
    case "UND_ERR_SOCKET": case "ECONNRESET": case "EPIPE": return "connection_reset";
    case "ERR_HTTP2_STREAM_ERROR": case "ERR_HTTP2_GOAWAY_SESSION": return "http2_stream_error";
    case "ERR_STREAM_PREMATURE_CLOSE": case "UND_ERR_RES_CONTENT_LENGTH_MISMATCH": return "unexpected_eof";
    case "ETIMEDOUT": case "UND_ERR_BODY_TIMEOUT": return "read_timeout";
    case "stream_first_byte_timeout": case "stream_stall_timeout": case "usage_acceptance_failed": return error.code ?? error.cause.code;
    default: return error?.name === "AbortError" ? "aborted" : "read_error";
  }
}

export function createStreamDiagnostics(log, format, status, started, ndjson) {
  const context = requestLogContext.getStore();
  const requestId = context?.requestId;
  const attempt = context?.attempt;
  let firstByteAt, lastByteAt, lastEventAt, lastEvent;
  let bytes = 0, chunks = 0, count = 0;
  let reported = false;
  return {
    terminalReceived: false, terminalSent: false, terminalIndex: null, emitted: 0, sent: 0,
    failed: false, failureStatus: null, cause: null,
    bytes(length) {
      lastByteAt = Date.now();
      firstByteAt ??= lastByteAt;
      bytes += length;
      chunks++;
    },
    event(type, data) {
      lastEventAt = Date.now();
      count++;
      lastEvent = type === "[DONE]" ? "done" : events.has(type) ? type : data?.error ? "error"
        : Array.isArray(data?.choices) ? "chat" : Array.isArray(data?.response?.candidates ?? data?.candidates) ? "candidates"
          : data?.usage || data?.usageMetadata || data?.usage_metadata ? "usage" : "other";
    },
    finish(cancelled = false) {
      if (reported) return;
      reported = true;
      const now = Date.now();
      const delta = (from, to = now) => from == null || to == null ? null : Math.max(0, Math.round(to - from));
      const terminalEnqueued = this.terminalSent || (this.terminalIndex != null && this.sent >= this.terminalIndex);
      const outcome = this.failed ? "failed" : cancelled && !terminalEnqueued ? "cancelled" : "completed";
      try {
        log.info("STREAM", JSON.stringify({
          requestId, attempt, transport: ndjson ? "http-ndjson" : "http-sse", format: formats.has(format) ? format : "other",
          upstreamStatus: status, outcome, cause: this.cause || (outcome === "cancelled" ? "caller_cancelled" : "terminal"),
          failureStatus: this.failureStatus, elapsedMs: delta(started), firstByteMs: firstByteAt == null ? null : delta(started, firstByteAt),
          bytes, chunks, events: count, lastEvent: lastEvent || null, sinceByteMs: delta(lastByteAt), sinceEventMs: delta(lastEventAt),
          terminalReceived: this.terminalReceived, terminalEnqueued, callerCancelled: cancelled,
        }));
      } catch { /* A diagnostic sink cannot decide delivery or accounting. */ }
    },
  };
}
