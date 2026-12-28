// Account credentials and request bodies must not follow an upstream redirect
// to an unapproved destination. Callers should configure the canonical API URL.
export const ACCOUNT_REDIRECT_STATUSES = Object.freeze([301, 302, 303, 307, 308]);
// TCP probes test the peer, not model output. Probe intervals and counts are
// kernel/runtime dependent; this is not a deadline for a silent response body.
export const UPSTREAM_TCP_KEEPALIVE_INITIAL_DELAY_MS = 15_000;

const readOnlyMethods = new Set(["GET", "HEAD", "OPTIONS"]);
export function isReadOnlyUpstreamMethod(method) {
  return readOnlyMethods.has((method ?? "GET").toUpperCase());
}

export const UPSTREAM_DELIVERY_UNCONFIRMED = "UPSTREAM_DELIVERY_UNCONFIRMED";
export const UPSTREAM_CAPACITY_ERRORS = new Set([
  "UPSTREAM_QUEUE_LIMIT", "UPSTREAM_POOL_LIMIT", "UPSTREAM_POOL_CLOSED",
  "TOKEN_REFRESH_CAPACITY_EXCEEDED", "CREDENTIAL_REFRESH_CAPACITY_EXCEEDED",
]);
export const MINIMAX_CODE_PROVIDERS = new Set(["minimax", "minimax-cn"]);
export const RETRY_INSPECTION = Object.freeze({ timeoutMs: 1000, untypedTimeoutMs: 100, maxChunks: 1024 });

// Private evidence for Core; do not mutate immutable upstream headers, body
// ownership, or another attempt that happens to have the same status.
export const retryVetoResponses = new WeakSet();

// A downstream relay can combine several fields. An explicit refusal wins
// over any affirmative hint, but the literal "false" in prose is not a hint.
export function retryVetoed(response) {
  if (retryVetoResponses.has(response)) return true;
  const value = response?.headers?.get?.("x-should-retry");
  return !!value && /(?:^|,)\s*false\s*(?:,|$)/i.test(value);
}

function vetoFlag(value) {
  return value?.retryable === false || value?.isRetryable === false || value?.should_retry === false || value?.noReplay === true;
}

export function hasExplicitVeto(body) {
  return vetoFlag(body) || vetoFlag(body?.error) || vetoFlag(body?.response) || vetoFlag(body?.response?.error);
}

export function unconfirmedDelivery() {
  return Object.assign(new Error("[ProxyFetch] Upstream delivery is unconfirmed; replay refused"), {
    code: UPSTREAM_DELIVERY_UNCONFIRMED,
  });
}

// Internal response-header deadlines may expire after a provider has read
// an upload. Caller AbortSignal reasons must still propagate unchanged.
export class UpstreamHeadersTimeout extends Error {
  constructor(timeoutMs) {
    super(`Upstream response headers timed out${timeoutMs ? ` after ${timeoutMs} ms` : ""}`);
    this.code = "UND_ERR_HEADERS_TIMEOUT";
  }
}
