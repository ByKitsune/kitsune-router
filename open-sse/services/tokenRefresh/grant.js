import { getAccountRoutingPolicy, hasAccountProxyPolicy } from "../../utils/accountTransport.js";

const DECIMAL = /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;
const MAX_DATE_MS = 8.64e15;

export function validToken(value) {
  return typeof value === "string" && /^[\x21-\x7e]+$/.test(value);
}

export function permitsRefresh(credentials) {
  return credentials && !credentials.providerAccessFailure && credentials.isActive !== false && credentials.testStatus !== "needs_reauth"
    && credentials.testStatus !== "restricted" && !/^api_?key$/i.test(credentials.authType);
}

// An explicitly resolved route belongs to this attempt. Direct engine callers
// may instead carry the selection on their credentials; an unresolved pool ID
// must still reach proxyAwareFetch so it cannot silently become direct traffic.
export function refreshPolicy(credentials, proxyOptions) {
  const data = credentials?.providerSpecificData;
  if (!data) return proxyOptions ?? null;
  const selected = getAccountRoutingPolicy(credentials);
  if (!hasAccountProxyPolicy(selected)) return proxyOptions ?? null;
  if (proxyOptions == null) return selected;
  const resolved = getAccountRoutingPolicy(null, proxyOptions);
  if (!hasAccountProxyPolicy(resolved) || (selected.strictProxy && !resolved.strictProxy)
    || (selected.proxyPoolId && resolved.proxyPoolId && selected.proxyPoolId !== resolved.proxyPoolId)) {
    throw new Error("[ProxyFetch] Credential refresh policy changed; direct egress is disabled");
  }
  return proxyOptions;
}

function numeric(value) {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return NaN;
  const text = value.trim();
  return DECIMAL.test(text) ? Number(text) : NaN;
}

// OAuth imports record seconds, milliseconds and occasionally µs/ns. Scale
// before clipping to Date's millisecond precision. Never let Date parse e.g.
// "-1" as January 2001, or coerce booleans and arrays to timestamps.
export function parseTimeMs(value) {
  if (value == null) return null;
  let ms = numeric(value);
  if (Number.isFinite(ms)) {
    if (ms >= 1e18) ms /= 1e6;
    else if (ms >= 1e15) ms /= 1e3;
    else if (ms < 1e12) ms *= 1e3;
  } else if (value instanceof Date) {
    ms = value.getTime();
  } else if (typeof value === "string" && /[a-z]|\d[-/]\d/i.test(value) && !/^\s*[+-]/.test(value)) {
    // Date.parse otherwise rolls impossible ISO dates such as February 30
    // into a different month, potentially postponing an expired credential.
    const date = /^\s*(\d{4})-(\d\d)-(29|3\d)/.exec(value);
    if (date && Number(date[3]) > new Date(Date.UTC(Number(date[1]), Number(date[2]), 0)).getUTCDate()) return null;
    ms = Date.parse(value);
  }
  return ms >= 1 && ms <= MAX_DATE_MS ? Math.trunc(ms) : null;
}

// Relative lifetimes are always seconds, never epochs. A malformed lifetime
// cannot discard an acquired rotating proof or extend the previous bearer.
export function parseExpiresIn(value, nowMs = Date.now()) {
  const ms = Math.round(numeric(value) * 1000);
  return ms > 0 && ms <= MAX_DATE_MS - nowMs ? ms / 1000 : null;
}

export function refreshedExpiry(grant, nowMs = Date.now()) {
  const seconds = parseExpiresIn(grant.expiresIn, nowMs);
  const end = parseTimeMs(grant.expiresAt) ?? (seconds === null ? null : nowMs + Math.round(seconds * 1000));
  if (end === null) return { expiresAt: null, expiresIn: null };
  return {
    expiresAt: new Date(end).toISOString(),
    expiresIn: seconds ?? (end > nowMs ? (end - nowMs) / 1000 : null),
  };
}
