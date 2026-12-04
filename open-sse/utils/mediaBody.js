import { Buffer } from "node:buffer";

export class MediaBodyError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export async function* mediaBodyChunks(message, { signal: callerSignal, maxBytes, timeoutMs }) {
  const deadline = new AbortController();
  const signal = callerSignal ? AbortSignal.any([callerSignal, deadline.signal]) : deadline.signal;
  if (signal.aborted) {
    try { void message.body?.cancel(signal.reason).catch(() => {}); } catch { /* Body already owned. */ }
    signal.throwIfAborted();
  }
  const reader = message.body?.getReader?.();
  if (!reader) return;

  const timer = setTimeout(() => deadline.abort(new MediaBodyError("media_body_timeout", "Media body read timed out")), timeoutMs);
  timer.unref?.();
  let bytes = 0;
  let complete = false;
  let rejectRead;
  const onAbort = () => rejectRead?.(signal.reason);
  const tooLarge = () => new MediaBodyError("media_body_too_large", "Media body exceeds size limit");
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const length = Number(message.headers?.get("content-length"));
    if (!message.headers?.get("content-encoding") && length > maxBytes) throw tooLarge();
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await new Promise((resolve, reject) => {
        rejectRead = reject;
        reader.read().then(resolve, reject);
      });
      rejectRead = null;
      signal.throwIfAborted();
      if (done) { complete = true; break; }
      bytes += value.byteLength;
      if (bytes > maxBytes) throw tooLarge();
      if (value.byteLength) yield value;
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof MediaBodyError) throw error;
    throw new MediaBodyError("media_body_unreadable", "Media body ended unexpectedly");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    if (!complete) {
      try { void reader.cancel(signal.reason).catch(() => {}); } catch { /* Cancellation is advisory. */ }
    }
    reader.releaseLock();
  }
}

export async function readMediaBody(message, limits) {
  const chunks = [];
  const blockSize = Math.min(limits.maxBytes, 64 * 1024);
  let block;
  let used = 0;
  let size = 0;
  const flush = () => {
    if (used) chunks.push(block.subarray(0, used));
    block = undefined;
    used = 0;
  };
  for await (const chunk of mediaBodyChunks(message, limits)) {
    const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    size += bytes.length;
    if (bytes.length >= blockSize) {
      flush();
      chunks.push(bytes);
      continue;
    }
    if (used + bytes.length > blockSize) flush();
    block ??= Buffer.allocUnsafe(blockSize);
    bytes.copy(block, used);
    used += bytes.length;
  }
  flush();
  return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size);
}
