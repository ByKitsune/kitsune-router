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

function isOfficialMessagesResponse(upstream, requestUrl) {
  try {
    return isAnthropicMessages(new URL(requestUrl)) &&
      (!upstream.url || isAnthropicMessages(new URL(upstream.url)));
  } catch { return false; }
}

// Internal evidence cannot be supplied by a JSON error or exposed by spreading
// diagnostics onto a public error. A model-specific billing reset is NOT a
// rejection of a subscription's five-hour or weekly window.
export const CLAUDE_SHARED_QUOTA = Symbol("claudeSharedQuota");

function hopHeaders(headers) {
  const nominated = headers.get("connection");
  return nominated ? new Set(nominated.toLowerCase().split(",").map(name => name.trim())) : null;
}

const UNIFIED = "anthropic-ratelimit-unified-";
const SHARED_WINDOWS = [
  { name: "5h", claim: "five_hour", hours: 5 },
  { name: "7d", claim: "seven_day", hours: 7 * 24 },
];

function windowReset(value, now, hours) {
  if (!value || !/^(?:\d{10}|\d{13})$/.test(value)) return 0;
  const time = Number(value) * (value.length === 10 ? 1000 : 1);
  // Allow modest clock skew, not a monthly spend boundary or a unit typo.
  return time > now && time - now <= (hours * 60 + 10) * 60_000 ? time : 0;
}

export function claudeSubscriptionQuota(upstream, requestUrl, retryAt, now = Date.now()) {
  if (upstream.status !== HTTP_STATUS.RATE_LIMITED || !isOfficialMessagesResponse(upstream, requestUrl)) return null;
  const headers = upstream.headers;
  const excluded = hopHeaders(headers);
  const read = key => excluded?.has(UNIFIED + key) ? null : headers.get(UNIFIED + key);
  if (read("status") !== "rejected") return null;
  const representative = read("representative-claim");
  const retry = !excluded?.has("retry-after") && Number.isFinite(retryAt) && retryAt > now ? retryAt : 0;
  let shared = 0;
  for (const { name, claim, hours } of SHARED_WINDOWS) {
    if (read(`${name}-status`) !== "rejected") continue;
    shared = Math.max(shared, windowReset(read(`${name}-reset`), now, hours),
      representative === claim ? windowReset(read("reset"), now, hours) : 0);
  }
  if (shared) return { deadline: Math.max(shared, retry), shared: true };
  // The overage window can point at next month's bill. Only an explicit
  // Retry-After on this model is a recovery time, not that monthly reset.
  if (retry && (representative === "overage" || representative === "seven_day_overage_included") &&
      (read("overage-status") === "rejected" || read("7d_oi-status") === "rejected")) {
    return { deadline: retry, shared: false };
  }
  return null;
}

export function exhaustedAnthropicRateLimitReset(upstream, requestUrl, now = Date.now()) {
  if (upstream.status !== HTTP_STATUS.RATE_LIMITED || !isOfficialMessagesResponse(upstream, requestUrl)) return null;
  const excluded = hopHeaders(upstream.headers);
  let latest = now;
  for (const scope of RATE_SCOPES) {
    if (excluded?.has(`anthropic-ratelimit-${scope}-remaining`) || excluded?.has(`anthropic-ratelimit-${scope}-reset`)) continue;
    const remaining = upstream.headers.get(`anthropic-ratelimit-${scope}-remaining`);
    if (!COUNTER.test(remaining || "") || Number(remaining) !== 0) continue;
    const reset = upstream.headers.get(`anthropic-ratelimit-${scope}-reset`);
    if (reset && isValidReset(reset)) latest = Math.max(latest, Date.parse(reset));
  }
  return latest > now ? latest : null;
}

export function preserveAnthropicRateLimitHeaders(response, upstream, upstreamUrl) {
  if (response.status !== upstream.status || (!response.ok && response.status !== HTTP_STATUS.RATE_LIMITED) ||
      !isOfficialMessagesResponse(upstream, upstreamUrl)) return;
  const hopOnly = hopHeaders(upstream.headers);
  // Preserve an explicit refusal, never turn a gateway veto into permission.
  if (!hopOnly?.has("x-should-retry") && upstream.headers.get("x-should-retry") === "false") {
    response.headers.set("x-should-retry", "false");
  }

  // These are the documented Messages API counters and reset timestamps.
  // Subscription windows, identities and headers from previous attempts stay private.
  for (const scope of RATE_SCOPES) {
    for (const field of RATE_FIELDS) {
      const name = `anthropic-ratelimit-${scope}-${field}`;
      if (hopOnly?.has(name)) continue;
      const value = upstream.headers.get(name);
      if (value && (field === "reset" ? isValidReset(value) : COUNTER.test(value) && Number.isSafeInteger(Number(value)))) {
        response.headers.set(name, value);
      }
    }
  }
}
