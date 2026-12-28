import { setImmediate as yieldToIO } from "node:timers/promises";
import { COMMANDCODE_PEEK_LIMITS, HTTP_STATUS, STREAM_FIRST_CHUNK_TIMEOUT_MS, STREAM_STALL_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { createSSEParser, sseChunk } from "../utils/sse.js";
import { SSE_DONE, SSE_HEADERS_NO_BUFFER } from "../utils/sseConstants.js";
import { retryAfterDateMs } from "../services/accountFallback.js";
import { hasExplicitVeto, retryVetoed } from "../config/accountTransport.js";

const encoder = new TextEncoder();

// Bound a native read, not the time a ready frame spends waiting for the
// downstream consumer. The same pending read can outlive the preflight peek.
async function watchedRead(reader, cursor) {
  const grace = cursor.parser.completionGraceMs;
  if (grace != null && !cursor.terminal) {
    cursor.terminal = true;
    cursor.waited = 0;
  }
  const budget = grace ?? (cursor.received ? STREAM_STALL_TIMEOUT_MS : STREAM_FIRST_CHUNK_TIMEOUT_MS);
  const timeout = budget - cursor.waited;
  if (timeout <= 0) return { stalled: true };
  const started = performance.now();
  let stalled = false;
  const timer = setTimeout(() => {
    stalled = true;
    void reader.cancel().catch(() => {});
  }, timeout);
  timer.unref?.();
  try {
    const packet = await reader.read();
    if (stalled) return { stalled };
    return packet;
  } finally {
    clearTimeout(timer);
    // A slowly dripped incomplete frame or heartbeat is not a new response
    // deadline. Time spent paused at a downstream yield is not charged.
    cursor.waited += performance.now() - started;
  }
}

// Agent transports can report a rejection inside an HTTP success. The
// initial inspection and the live reader own the same text or binary parser,
// paused iterator and pending read. A deadline transfers ownership, not a POST.
async function nextFrame(reader, cursor, deadline) {
  const limits = cursor.limits;
  let bytes = limits.bytes;
  let reads = limits.chunks;
  let events = limits.chunks;
  while (!cursor.closed) {
    if (deadline && performance.now() >= deadline.until) return;
    if (cursor.events && events) {
      const next = cursor.events.next();
      if (!next.done) {
        events--;
        const frame = cursor.decode(next.value);
        if (!frame) continue;
        if (!frame.metadata) {
          cursor.received = true;
          cursor.waited = 0;
        }
        if (!deadline || !frame.metadata) return frame;
        (cursor.prefix ??= []).push(frame);
        continue;
      }
      cursor.events = null;
    }
    if (!events || !bytes || !reads) {
      if (deadline) return;
      await yieldToIO();
      bytes = limits.bytes;
      reads = events = limits.chunks;
      continue;
    }
    if (cursor.eof) return cursor.onEof?.() ?? { eof: true };
    if (!cursor.tail) {
      const read = cursor.pendingRead ??= cursor.watchReads ? watchedRead(reader, cursor) : reader.read();
      const packet = deadline ? await Promise.race([read, deadline.expired]) : await read;
      if (cursor.closed || !packet) return;
      cursor.pendingRead = null;
      if (packet.stalled) {
        const error = { code: "stream_stall_timeout", message: "Upstream stream stopped responding." };
        return { failure: { status: HTTP_STATUS.GATEWAY_TIMEOUT, noRetry: true, payload: { error, usage: cursor.usage?.() } } };
      }
      if (packet.done) {
        cursor.eof = true;
        reader.releaseLock();
        cursor.events = cursor.parser.end();
        continue;
      }
      reads--;
      if (!packet.value.byteLength) continue;
      cursor.tail = packet.value;
    }
    const chunk = cursor.tail;
    cursor.tail = chunk.byteLength > bytes ? chunk.subarray(bytes) : null;
    cursor.events = cursor.parser.feed(cursor.tail ? chunk.subarray(0, bytes) : chunk);
    bytes -= Math.min(bytes, chunk.byteLength);
  }
}

export function envelopeErrorResponse(failure, upstream) {
  const { status, payload, retryAfterSeconds } = failure;
  const headers = new Headers();
  if (status === 429 || status === 503) {
    const retryAfter = upstream.headers.get("retry-after");
    const deadline = retryAfterDateMs(retryAfter);
    if (deadline && (!retryAfterSeconds || deadline >= Date.now() + retryAfterSeconds * 1000)) headers.set("retry-after", retryAfter);
    else if (retryAfterSeconds) headers.set("retry-after", String(retryAfterSeconds));
  }
  if (failure.noRetry || payload.usage || hasExplicitVeto(payload) || retryVetoed(upstream)) headers.set("x-should-retry", "false");
  return Response.json(payload, { status, headers });
}

// A complete fallback JSON reply can satisfy a streaming client without
// repeating inference. Chat messages become deltas; a bare delta cannot be
// upgraded into a completed message in the other direction.
export function chatJsonResponse(body, stream) {
  if (!Array.isArray(body?.choices) || !body.choices.length ||
      body.choices.some(choice => !choice?.message || !choice.finish_reason)) {
    return Response.json(interrupted(body?.usage).payload, { status: HTTP_STATUS.BAD_GATEWAY, headers: { "x-should-retry": "false" } });
  }
  if (!stream) return Response.json(body, { headers: { "x-should-retry": "false" } });
  const choices = body.choices.map(({ message, ...choice }) => {
    if (Array.isArray(message.tool_calls)) {
      for (const [index, call] of message.tool_calls.entries()) call.index ??= index;
    }
    return { ...choice, delta: message };
  });
  return new Response(sseChunk({ ...body, object: "chat.completion.chunk", choices }) + SSE_DONE, {
    headers: { ...SSE_HEADERS_NO_BUFFER, "x-should-retry": "false" },
  });
}

function interrupted(usage) {
  const error = { code: "stream_disconnected", message: "Upstream stream closed without a terminal event." };
  return { status: HTTP_STATUS.BAD_GATEWAY, noRetry: true, payload: usage ? { error, usage } : { error } };
}

export async function wrapChatEnvelopeStream(response, signal, { mode, parser, decode, onEof, limits = COMMANDCODE_PEEK_LIMITS, usage, watchReads = false }) {
  if (!response.ok) return response;
  if (!response.body || response.status === 206 || response.headers.has("content-range")) {
    void response.body?.cancel().catch(() => {});
    signal?.throwIfAborted();
    return envelopeErrorResponse(interrupted(usage?.()), response);
  }
  const reader = response.body.getReader();
  const cursor = { parser: parser ?? createSSEParser({ mode }), decode, onEof, limits, usage, watchReads, received: false, waited: 0,
    events: null, tail: null, pendingRead: null, prefix: null, eof: false, closed: false };
  let first;
  let output;
  const onAbort = () => {
    output?.error(signal.reason);
    close(signal.reason);
  };
  function releaseInput(reason) {
    cursor.parser.reset();
    cursor.events = cursor.tail = cursor.pendingRead = null;
    if (cursor.eof) return;
    cursor.eof = true;
    // Cancellation releases a pending read even if transport cleanup stalls.
    void reader.cancel(reason).catch(() => {});
    reader.releaseLock();
  }
  function close(reason) {
    if (cursor.closed) return;
    cursor.closed = true;
    signal?.removeEventListener("abort", onAbort);
    first = cursor.prefix = null;
    releaseInput(reason);
  }

  let timer;
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    signal?.throwIfAborted();
    first = await nextFrame(reader, cursor, {
      until: performance.now() + limits.timeoutMs,
      expired: new Promise(resolve => { timer = setTimeout(resolve, limits.timeoutMs); }),
    });
    signal?.throwIfAborted();
  } catch (error) {
    close(signal?.reason ?? error);
    signal?.throwIfAborted();
    return envelopeErrorResponse(interrupted(usage?.()), response);
  } finally { clearTimeout(timer); }

  if (first?.failure || first?.eof) {
    const failure = first.failure || interrupted(usage?.());
    close();
    return envelopeErrorResponse(failure, response);
  }
  if (first?.done) releaseInput();

  let index = 0;
  let finished = false;
  const stream = new ReadableStream({
    start(controller) { output = controller; },
    async pull(controller) {
      try {
        let frame;
        if (cursor.prefix) {
          frame = cursor.prefix[index++];
          if (index === cursor.prefix.length) cursor.prefix = null;
        } else {
          frame = first ?? await nextFrame(reader, cursor);
          first = null;
        }
        if (cursor.closed) return;
        if (frame.body) {
          const chunks = Array.isArray(frame.body) ? frame.body : [frame.body];
          for (const chunk of chunks) {
            if (chunk.choices?.some(choice => choice.finish_reason)) finished = true;
            controller.enqueue(encoder.encode(sseChunk(chunk)));
          }
          if (!frame.done) return;
        }
        // A bare EOF after a delta is not the provider's [DONE]. Making one
        // up here lets the Chat compatibility layer synthesize a false stop.
        const failure = frame.failure || (frame.eof && !finished && interrupted(usage?.()));
        if (failure) {
          const { payload, status } = failure;
          controller.enqueue(encoder.encode(sseChunk({ ...payload, error: { ...payload.error, status } })));
        }
        close();
        controller.enqueue(encoder.encode(SSE_DONE));
        controller.close();
      } catch (error) {
        if (cursor.closed) return;
        close(error);
        // The client already owns these headers. Preserve observed usage and
        // emit an in-band failure, never the thrown transport/parser message.
        const { payload, status } = interrupted(usage?.());
        controller.enqueue(encoder.encode(sseChunk({ ...payload, error: { ...payload.error, status } }) + SSE_DONE));
        controller.close();
      }
    },
    cancel: close,
  }, { highWaterMark: 0 });
  return new Response(stream, { status: response.status, statusText: response.statusText,
    headers: { ...SSE_HEADERS_NO_BUFFER, "x-should-retry": "false" } });
}
