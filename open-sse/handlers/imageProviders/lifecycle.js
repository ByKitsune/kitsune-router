import { IMAGE_REQUEST_TIMEOUT_MS, IMAGE_CANCEL_GRACE_MS } from "../../config/mediaConfig.js";
import { discardAccountResponse } from "../../utils/accountTransport.js";
import { createErrorResult } from "../../utils/error.js";

// A caller can abort with any reason, including its own TimeoutError. Only the
// gateway's deadline is an upstream timeout; neither is an account failure.
class ImageDeadlineExceeded extends Error {
  constructor() {
    super("Image request timed out");
    this.name = "TimeoutError";
    this.code = "upstream_timeout";
  }
}

export function imageFailureStatus(signal) {
  return signal?.aborted && !(signal.reason instanceof ImageDeadlineExceeded) ? "aborted" : "error";
}

export function imageInterruption(signal) {
  const timeout = signal.reason instanceof ImageDeadlineExceeded;
  const result = timeout
    ? createErrorResult(504, signal.reason.message, null, { code: signal.reason.code })
    : createErrorResult(499, "Client closed request", null, { code: "client_aborted" });
  result.response.headers.set("x-should-retry", "false");
  return { ...result, localFailure: true, allowAccountFallback: false };
}

// Also observe late resolution/rejection when a dependency ignores its signal.
// A late response must release its socket without awaiting source cancellation.
export function waitForImage(operation, signal, discard) {
  if (!signal) return operation;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    Promise.resolve(operation).then(value => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) discard?.(value);
      else resolve(value);
    }, error => {
      signal.removeEventListener("abort", abort);
      reject(error);
    });
  });
}

export function createImageDeadline(callerSignal) {
  const stop = new AbortController();
  const signal = callerSignal ? AbortSignal.any([callerSignal, stop.signal]) : stop.signal;
  const expires = performance.now() + IMAGE_REQUEST_TIMEOUT_MS;
  const expire = () => stop.abort(new ImageDeadlineExceeded());
  const timer = setTimeout(expire, IMAGE_REQUEST_TIMEOUT_MS);
  timer.unref?.();
  function check() {
    // Large serialization and image validation can run through a timer turn.
    if (!signal.aborted && performance.now() >= expires) expire();
    signal.throwIfAborted();
  }
  let releaseStream;
  const dispose = () => {
    clearTimeout(timer);
    releaseStream?.();
  };
  function ownStream(onImageStream) {
    const { promise, resolve } = Promise.withResolvers();
    releaseStream = resolve;
    onImageStream?.(promise);
  }

  // Once headers are committed the deadline still owns the upstream reader,
  // including when a client never pulls or a combo has wrapped the SSE stream.
  function finish(response) {
    const sse = response.headers.get("content-type")?.includes("text/event-stream");
    if (!response.body || (sse ? !releaseStream : response.headers.get("x-accel-buffering") !== "no")) {
      dispose();
      return response;
    }
    const reader = response.body.getReader();
    let ended = false;
    let onAbort;
    const settled = () => {
      dispose();
      signal.removeEventListener("abort", onAbort);
    };
    const close = () => {
      ended = true;
      settled();
      reader.releaseLock();
    };
    // A terminal frame can be the last pull. Do not append a timeout merely
    // because the client never asks for a separate EOF notification.
    void reader.closed.then(settled, settled);
    const stream = new ReadableStream({
      start(controller) {
        onAbort = () => {
          if (ended) return;
          void reader.cancel(signal.reason).catch(() => {});
          close();
          if (signal.reason instanceof ImageDeadlineExceeded) {
            const { message, code } = signal.reason;
            const error = { message, code, type: "server_error", status: 504 };
            const wire = sse ? `event: error\ndata: ${JSON.stringify(error)}\n\n` : JSON.stringify({ error });
            controller.enqueue(new TextEncoder().encode(wire));
            controller.close();
          } else controller.error(signal.reason);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      },
      async pull(controller) {
        try {
          const { value, done } = await reader.read();
          if (ended) return;
          if (done) { close(); controller.close(); }
          else controller.enqueue(value);
        } catch (error) {
          if (!ended) { close(); controller.error(error); }
        }
      },
      cancel(reason) {
        if (ended) return;
        const cancelled = reader.cancel(reason);
        close();
        stop.abort(reason);
        // Preserve a prompt accounting failure, but never let a stalled sink
        // hold the downstream cancellation open. The recorder observes it too.
        let timer;
        const grace = new Promise(resolve => { timer = setTimeout(resolve, IMAGE_CANCEL_GRACE_MS); });
        return Promise.race([cancelled, grace]).finally(() => clearTimeout(timer));
      },
    }, { highWaterMark: 0 });
    return new Response(stream, { status: response.status, headers: response.headers });
  }
  return { signal, check, dispose, finish, ownStream };
}

export async function runImageRequest(callerSignal, run) {
  const deadline = createImageDeadline(callerSignal);
  try {
    deadline.signal.throwIfAborted();
    const response = await waitForImage(run(deadline), deadline.signal, discardAccountResponse);
    if (deadline.signal.aborted) {
      discardAccountResponse(response);
      deadline.dispose();
      return imageInterruption(deadline.signal).response;
    }
    return deadline.finish(response);
  } catch (error) {
    deadline.dispose();
    if (deadline.signal.aborted) return imageInterruption(deadline.signal).response;
    throw error;
  }
}
