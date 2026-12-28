/**
 * Shared usage helpers (cross-provider)
 */

import { UPSTREAM_QUOTA_MAX_RESPONSE_BYTES, UPSTREAM_QUOTA_TIMEOUT_MS } from "../../config/runtimeConfig.js";
import { PROVIDERS } from "../../providers/index.js";
import { discardAccountResponse } from "../../utils/accountTransport.js";
import { readMediaBody } from "../../utils/mediaBody.js";
import { proxyAwareFetch } from "../../utils/proxyFetch.js";

// usage endpoints: single source from registry transport.usage
export const U = (id) => PROVIDERS[id]?.usage || {};

// A complete JSON prefix is not evidence of quota if the transfer was partial.
// Fetch returns decoded bytes, so only compare lengths for identity encoding.
export async function readQuotaJson(response, signal, maxBytes, { allowArray = false } = {}) {
  if (response.status === 206 || response.headers.has("content-range")) {
    discardAccountResponse(response);
    throw new Error("Partial quota response");
  }
  const bytes = await readMediaBody(response, { signal, maxBytes, timeoutMs: UPSTREAM_QUOTA_TIMEOUT_MS });
  signal.throwIfAborted();
  const encoding = response.headers.get("content-encoding");
  const length = response.headers.get("content-length");
  if ((!encoding || encoding.toLowerCase() === "identity") && length !== null
    && (!/^\d+$/.test(length) || Number(length) !== bytes.length)) {
    throw new Error("Incomplete quota response");
  }
  const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!data || typeof data !== "object" || (!allowArray && Array.isArray(data))) throw new Error("Invalid quota response");
  return data;
}

// Claude and Codex inspect structured denials under a smaller diagnostic
// limit. Never expose a rejected response as a successful counter.
export async function fetchQuotaJson(url, { headers, signal, authErrorMaxBytes, includeRetryAfter }, proxyOptions) {
  signal.throwIfAborted();
  let response;
  try {
    response = await proxyAwareFetch(url, { method: "GET", headers, signal, redirect: "error", cache: "no-store" }, proxyOptions);
    if (signal.aborted || response.redirected) {
      discardAccountResponse(response);
      signal.throwIfAborted();
      throw new Error("Redirected quota response");
    }
    const { status } = response;
    if (!response.ok) {
      if (authErrorMaxBytes && (status === 401 || status === 403)) {
        return { status, authError: await readQuotaJson(response, signal, authErrorMaxBytes) };
      }
      discardAccountResponse(response);
      signal.throwIfAborted();
      if (status === 429 && includeRetryAfter) return { status, retryAfter: response.headers.get("retry-after") };
      return { status };
    }
    return { status, data: await readQuotaJson(response, signal, UPSTREAM_QUOTA_MAX_RESPONSE_BYTES) };
  } catch {
    signal.throwIfAborted();
    if (response && !response.redirected && !response.ok) return { status: response.status };
    // Both transport and parser errors can quote credentials or payloads.
    throw new Error("Provider quota request failed.");
  }
}

/**
 * Parse reset date/time to ISO string
 * Handles multiple formats: Unix timestamp (ms), ISO date string, etc.
 */
export function parseResetTime(resetValue) {
  if (!resetValue) return null;

  try {
    // If it's already a Date object
    if (resetValue instanceof Date) {
      return resetValue.toISOString();
    }

    // Unix timestamps from provider APIs may be seconds or milliseconds.
    if (typeof resetValue === 'number') {
      return new Date(resetValue < 1e12 ? resetValue * 1000 : resetValue).toISOString();
    }

    // If it's a numeric string, treat it like a Unix timestamp too.
    if (typeof resetValue === 'string') {
      if (/^\d+$/.test(resetValue)) {
        const timestamp = Number(resetValue);
        return new Date(timestamp < 1e12 ? timestamp * 1000 : timestamp).toISOString();
      }
      return new Date(resetValue).toISOString();
    }

    return null;
  } catch {
    return null;
  }
}

export function toFiniteNumber(value, fallback = 0) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export async function fetchWithTimeout(url, opts, ms = 10000, proxyOptions = null) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), ms);
  try {
    return await proxyAwareFetch(url, { ...opts, signal: controller.signal }, proxyOptions);
  } finally {
    clearTimeout(timeoutId);
  }
}
