import { ProxyAgent, fetch as undiciFetch } from "undici/index.js";

const DEFAULT_TEST_URL = "https://google.com/";
const DEFAULT_TIMEOUT_MS = 8000;

function getErrorMessage(err) {
  if (!err) return "Unknown error";
  const base = err?.message || String(err);
  const causeCode = err?.cause?.code || err?.code;
  const causeMessage = err?.cause?.message;

  if (causeMessage && causeMessage !== base) {
    return causeCode ? `${base}: ${causeMessage} (${causeCode})` : `${base}: ${causeMessage}`;
  }

  if (causeCode && !base.includes(causeCode)) {
    return `${base} (${causeCode})`;
  }

  return base;
}

function normalizeString(value) {
  if (value === undefined || value === null) return "";
  return String(value).trim();
}

export async function testProxyUrl({ proxyUrl, testUrl, timeoutMs, signal } = {}) {
  const normalizedProxyUrl = normalizeString(proxyUrl);
  if (!normalizedProxyUrl) {
    return { ok: false, status: 400, error: "proxyUrl is required" };
  }

  const normalizedTestUrl = normalizeString(testUrl) || DEFAULT_TEST_URL;
  const timeoutMsRaw = Number(timeoutMs);
  const normalizedTimeoutMs =
    Number.isFinite(timeoutMsRaw) && timeoutMsRaw > 0
      ? Math.min(timeoutMsRaw, 30000)
      : DEFAULT_TIMEOUT_MS;

  const startedAt = performance.now();
  let dispatcher;

  try {
    try {
      dispatcher = new ProxyAgent({ uri: normalizedProxyUrl, proxyTunnel: true });
    } catch (err) {
      return {
        ok: false,
        status: 400,
        error: `Invalid proxy URL: ${err?.message || String(err)}`,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), normalizedTimeoutMs);

    try {
      const res = await undiciFetch(normalizedTestUrl, {
        method: "HEAD",
        dispatcher,
        signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
        headers: {
          "User-Agent": "Kitsune Router",
        },
      });

      return {
        ok: res.ok,
        status: res.status,
        statusText: res.statusText,
        url: normalizedTestUrl,
        elapsedMs: Math.round(performance.now() - startedAt),
      };
    } catch (err) {
      const elapsedMs = Math.round(performance.now() - startedAt);
      if (signal?.aborted) return { ok: false, status: 499, error: "Proxy test cancelled", elapsedMs };
      if (controller.signal.aborted) return { ok: false, status: 504, error: "Proxy test timed out", elapsedMs };
      return { ok: false, status: 502, error: getErrorMessage(err), elapsedMs };
    } finally {
      clearTimeout(timer);
    }
  } finally {
    try {
      // This dispatcher belongs to one HEAD probe. A graceful close would
      // wait for a proxy that accepted TCP but never answered CONNECT.
      await dispatcher?.destroy();
    } catch {
      // Preserve the diagnostic response if transport cleanup fails.
    }
  }
}
