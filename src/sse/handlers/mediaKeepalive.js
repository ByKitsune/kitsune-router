// Long-running media generations otherwise send no bytes until the whole
// job finishes, so proxied hosts (Cloudflare ~100s) kill the request with
// 524 before the provider answers (decolua/9router#6032). If the dispatch
// has not settled within headersDelayMs, answer 200 with whitespace
// keepalives (valid leading JSON whitespace) and stream the final JSON
// body when it lands. Callers must only use this for identity/binary-free
// JSON responses: never for binary payloads or SSE streams, whose bytes
// would be corrupted by padding.

const DEFAULT_HEADERS_DELAY_MS = 15_000;
const DEFAULT_KEEPALIVE_INTERVAL_MS = 20_000;
const encoder = new TextEncoder();
const SPACE = encoder.encode(" ");

export async function withMediaKeepalive(pending, {
  headersDelayMs = DEFAULT_HEADERS_DELAY_MS,
  intervalMs = DEFAULT_KEEPALIVE_INTERVAL_MS,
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

  const resultPromise = pendingPromise.then(
    async (response) => ({ ok: true, text: await response.text().catch(() => "") }),
    (error) => ({ ok: false, error }),
  );
  let interval = null;
  let cancelled = false;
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
      resultPromise.then(({ ok, text, error }) => {
        if (interval) clearInterval(interval);
        interval = null;
        if (cancelled) return;
        try {
          controller.enqueue(encoder.encode(ok
            ? text
            : JSON.stringify({ error: { message: error?.message || "Upstream media generation failed", type: "server_error", code: "upstream_unavailable" } })));
          controller.close();
        } catch { /* client already gone */ }
      });
    },
    cancel() { stop(); },
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "application/json", "X-Accel-Buffering": "no" },
  });
}
