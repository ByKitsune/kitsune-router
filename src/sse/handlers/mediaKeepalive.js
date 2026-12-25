// Long-running media generations otherwise send no bytes until the whole
// job finishes, so proxied hosts (Cloudflare ~100s) kill the request with
// 524 before the provider answers (decolua/9router#6032). If the dispatch
// has not settled within headersDelayMs, answer 200 with whitespace
// keepalives (valid leading JSON whitespace) and stream the final JSON
// body when it lands. Callers must only use this for identity/binary-free
// JSON responses: never for binary payloads or SSE streams, whose bytes
// would be corrupted by padding.

import { buildErrorBody } from "open-sse/utils/error.js";

const DEFAULT_HEADERS_DELAY_MS = 15_000;
const DEFAULT_KEEPALIVE_INTERVAL_MS = 20_000;
const encoder = new TextEncoder();
const SPACE = encoder.encode(" ");

export async function withMediaKeepalive(pending, {
  headersDelayMs = DEFAULT_HEADERS_DELAY_MS,
  intervalMs = DEFAULT_KEEPALIVE_INTERVAL_MS,
  onCancel,
} = {}) {
  const pendingPromise = Promise.resolve(pending);
  let timer;
  const raced = await Promise.race([
    pendingPromise.then(
      (value) => ({ settled: true, value }),
      (error) => ({ settled: true, error }),
    ),
    new Promise((resolve) => { timer = setTimeout(() => resolve({ settled: false }), headersDelayMs); }),
  ]);
  clearTimeout(timer);
  if (raced.settled) {
    if (raced.error) throw raced.error;
    return raced.value;
  }

  let interval = null;
  let cancelled = false;
  // The 200 headers are already committed. Carry a late HTTP failure's real
  // status in its error envelope, not in untrusted exception text.
  const resultPromise = pendingPromise.then(async response => {
    if (cancelled) {
      void response.body?.cancel().catch(() => {});
      return null;
    }
    if (!response.ok) {
      const { error } = await response.json();
      const body = buildErrorBody(response.status, error?.message, error);
      body.error.status = response.status;
      return encoder.encode(JSON.stringify(body));
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length) throw new Error("Empty media response");
    return bytes;
  }).catch(() => {
    const body = buildErrorBody(502, "Upstream media generation failed", { code: "upstream_unavailable" });
    body.error.status = 502;
    return encoder.encode(JSON.stringify(body));
  });
  const stop = () => {
    cancelled = true;
    if (interval) clearInterval(interval);
    interval = null;
  };
  const body = new ReadableStream({
    start(controller) {
      const enqueueSpace = () => {
        if (cancelled) return;
        try { controller.enqueue(SPACE); } catch { stop(); }
      };
      enqueueSpace();
      interval = setInterval(enqueueSpace, intervalMs);
      resultPromise.then(bytes => {
        if (interval) clearInterval(interval);
        interval = null;
        if (cancelled) return;
        try {
          controller.enqueue(bytes);
          controller.close();
        } catch { /* client already gone */ }
      });
    },
    cancel(reason) { stop(); onCancel?.(reason); },
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "application/json", "X-Accel-Buffering": "no", "x-should-retry": "false" },
  });
}
