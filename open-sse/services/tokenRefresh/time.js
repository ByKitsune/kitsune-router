// Persistence and scheduling share the same units and calendar rules. Keep
// this module independent of the network stack (proxyFetch installs fetch).
const DECIMAL = /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;
export const MAX_DATE_MS = 8.64e15;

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

// OAuth documents and imports must give a time zone, not a date interpreted in
// the gateway's local zone. Keep numeric epochs and the legacy DB reader above.
export function parseOAuthTimeMs(value) {
  if (typeof value === "string" && !DECIMAL.test(value.trim()) &&
      !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(value.trim())) return null;
  return parseTimeMs(value);
}
