import { discardAccountResponse } from "../../utils/accountTransport.js";
import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { validToken } from "../tokenRefresh/grant.js";
import { quotaSignal } from "./observation.js";
import { U } from "./shared.js";

// Groq reports Go durations, not timestamps. Reject partial matches (for
// instance, a negative duration must not become a future reset).
function resetAtFromDuration(value, now) {
  if (!value || value.length > 64) return null;
  const parts = /^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/.exec(value);
  if (!parts) return null;
  const [, h = 0, m = 0, s = 0, ms = 0] = parts;
  const deadline = now + Math.ceil(h * 3600000 + m * 60000 + s * 1000 + Number(ms));
  return deadline <= 8.64e15 ? new Date(deadline).toISOString() : null;
}

function rateLimit(headers, unit, now) {
  const count = field => {
    const value = headers.get(`x-ratelimit-${field}-${unit}`);
    return value && /^\d+$/.test(value) ? Number(value) : null;
  };
  const limit = count("limit");
  const remaining = count("remaining");
  if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(remaining) || remaining > limit) return null;
  return {
    used: limit - remaining, total: limit, unlimited: false,
    resetAt: resetAtFromDuration(headers.get(`x-ratelimit-reset-${unit}`), now),
  };
}

// The configured models GET costs no generation tokens. Only its response
// headers carry quota information (https://console.groq.com/docs/rate-limits).
export async function getGroqUsage(apiKey, proxyOptions = null, { signal: callerSignal } = {}) {
  const key = typeof apiKey === "string" && apiKey.trim();
  if (!validToken(key)) return { message: "Groq API key not available. Add a key to view usage." };
  try {
    const signal = quotaSignal(callerSignal);
    const response = await proxyAwareFetch(U("groq").url, {
      method: "GET", redirect: "error", cache: "no-store", signal,
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    }, proxyOptions);
    discardAccountResponse(response);
    signal.throwIfAborted();
    if (response.status === 401 || response.status === 403) {
      return { plan: "Groq", message: "Groq authentication failed. Check the API key." };
    }
    if (response.status !== 200 || response.redirected || response.headers.has("content-range")) {
      return { plan: "Groq", message: `Groq usage API error (${response.status}).` };
    }
    const now = Date.now();
    const requests = rateLimit(response.headers, "requests", now);
    const tokens = rateLimit(response.headers, "tokens", now);
    if (!requests && !tokens) {
      return { plan: "Groq", message: "Groq connected. No rate-limit data reported for this key yet.", quotas: {} };
    }
    const quotas = {};
    if (requests) quotas.Requests = requests;
    if (tokens) quotas.Tokens = tokens;
    return { plan: "Groq", quotas };
  } catch {
    callerSignal?.throwIfAborted();
    return { message: "Unable to fetch Groq usage." };
  }
}
