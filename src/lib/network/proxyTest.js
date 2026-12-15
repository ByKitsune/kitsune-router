import { Agent, ProxyAgent, fetch as undiciFetch } from "undici/index.js";
import { createSocksConnect, isSocksProxyUrl } from "open-sse/utils/socksProxy.js";
import {
  assertNotCloudMetadata,
  isBlockedAlternativeIpv4,
  isBlockedIpv4,
  isBlockedIpv6,
} from "@/shared/utils/ssrfGuard.js";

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

// A proxy test legitimately probes a loopback fixture, but a caller-controlled
// private IP or internal hostname would turn this route into an outbound SSRF
// probe. Allow loopback; block every other private/metadata target.
function assertSafeProxyTestTarget(rawUrl) {
  assertNotCloudMetadata(rawUrl);
  const url = new URL(rawUrl);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Blocked proxy test URL: unsupported protocol");
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (host === "127.0.0.1" || host === "::1") return;
  if (isBlockedIpv4(host) || isBlockedAlternativeIpv4(host) || isBlockedIpv6(host)) {
    throw new Error("Blocked proxy test URL: private IP");
  }
  if (/(^|\.)(localhost|internal|local|nip\.io|sslip\.io|xip\.io)$/.test(host) || host === "localtest.me") {
    throw new Error("Blocked proxy test URL: internal host");
  }
}

export async function testProxyUrl({ proxyUrl, testUrl, timeoutMs, signal } = {}) {
  const normalizedProxyUrl = normalizeString(proxyUrl);
  if (!normalizedProxyUrl) {
    return { ok: false, status: 400, error: "proxyUrl is required" };
  }

  const normalizedTestUrl = normalizeString(testUrl) || DEFAULT_TEST_URL;
  // A proxy test must never be turned into an outbound probe of private
  // networks or cloud metadata. Validate the target before the HEAD request
  // is sent through the caller's proxy.
  try {
    assertSafeProxyTestTarget(normalizedTestUrl);
  } catch (error) {
    return { ok: false, status: 400, error: error?.message || "Blocked proxy test URL" };
  }
  const timeoutMsRaw = Number(timeoutMs);
  const normalizedTimeoutMs =
    Number.isFinite(timeoutMsRaw) && timeoutMsRaw > 0
      ? Math.min(timeoutMsRaw, 30000)
      : DEFAULT_TIMEOUT_MS;

  const startedAt = performance.now();
  let dispatcher;

  try {
    try {
      dispatcher = isSocksProxyUrl(normalizedProxyUrl)
        ? new Agent({ connect: createSocksConnect(normalizedProxyUrl, normalizedTimeoutMs) })
        : new ProxyAgent({ uri: normalizedProxyUrl, proxyTunnel: true });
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
