import { readModelCatalogResponse } from "open-sse/utils/modelCatalog.js";

const PROBE_TIMEOUT_MS = 15_000;

export function probeSignal(callerSignal, timeoutMs = PROBE_TIMEOUT_MS) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
}

export function timedOut(error) {
  return error?.name === "TimeoutError" || error?.name === "AbortError" || error?.code === "ETIMEDOUT"
    || error?.cause?.code === "ETIMEDOUT" || error?.cause?.code === "UND_ERR_CONNECT_TIMEOUT";
}

export function discardProbe(response) {
  if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
}

// Some adapters settle after cancellation. Never leave a late response holding
// a connection, and don't keep the next batch worker waiting on its cancel hook.
export async function waitForProbe(operation, signal) {
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  const work = Promise.resolve().then(() => {
    signal.throwIfAborted();
    return operation();
  }).then(response => {
    if (signal.aborted) discardProbe(response);
    signal.throwIfAborted();
    return response;
  });
  try {
    return await Promise.race([work, cancelled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

// Reject partial JSON even when a truncated transfer ends on a valid prefix.
// The transport has already decoded compressed bytes, not the wire length.
export async function readProbeJson(response, signal, maxBytes) {
  const encoding = response.headers.get("content-encoding");
  const length = !encoding || encoding.toLowerCase() === "identity" ? response.headers.get("content-length") : null;
  if (response.status === 206 || response.headers.has("content-range") || (length !== null && Number(length) > maxBytes)) {
    discardProbe(response);
    throw new Error("Invalid probe response size");
  }
  const budget = { remaining: maxBytes };
  const data = await readModelCatalogResponse(response, signal, budget);
  if (length !== null && Number(length) !== maxBytes - budget.remaining) throw new Error("Incomplete probe response");
  return data;
}
