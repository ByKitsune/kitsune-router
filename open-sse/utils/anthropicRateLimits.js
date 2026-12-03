import { PUBLIC_API_ORIGINS } from "../config/clientVersions.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";

const RATE_SCOPES = ["requests", "tokens", "input-tokens", "output-tokens"];
const RATE_FIELDS = ["limit", "remaining", "reset"];
const COUNTER = /^\d{1,16}$/;
const RESET_TIME = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

export function isAnthropicMessages(endpoint) {
  return endpoint?.origin === PUBLIC_API_ORIGINS.anthropic && endpoint.pathname === "/v1/messages";
}

function isValidReset(value) {
  if (!RESET_TIME.test(value) || !Number.isFinite(Date.parse(value))) return false;
  const day = value.slice(0, 10);
  const midnight = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(midnight.getTime()) && midnight.toISOString().startsWith(day);
}

export function preserveAnthropicRateLimitHeaders(response, upstream, upstreamUrl) {
  if (response.status !== HTTP_STATUS.RATE_LIMITED || upstream.status !== HTTP_STATUS.RATE_LIMITED) return;
  try {
    if (!isAnthropicMessages(new URL(upstreamUrl)) || (upstream.url && !isAnthropicMessages(new URL(upstream.url)))) return;
  } catch { return; }

  // These are the documented Messages API counters and reset timestamps.
  // Subscription windows, identities and headers from previous attempts stay private.
  for (const scope of RATE_SCOPES) {
    for (const field of RATE_FIELDS) {
      const name = `anthropic-ratelimit-${scope}-${field}`;
      const value = upstream.headers.get(name);
      if (value && (field === "reset" ? isValidReset(value) : COUNTER.test(value) && Number.isSafeInteger(Number(value)))) {
        response.headers.set(name, value);
      }
    }
  }
}
