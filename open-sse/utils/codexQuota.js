import { CODEX_SUBSCRIPTION_SHARING_QUOTA_CODE } from "../config/errorConfig.js";
import { retryAfterDateMs } from "../services/accountFallback.js";

export const CODEX_USAGE_LIMIT_CODE = "usage_limit_reached";

export function codexQuotaCode(error) {
  // A specific rejection (including validation or access policy) cannot
  // become a quota lock because of a conflicting, generic wrapper type.
  const code = error?.code;
  const identity = code == null || code === "" || code === 429 || code === "429" ||
    code === "model_cooldown" || code === "rate_limit_exceeded" ? error?.type : code;
  return identity === CODEX_SUBSCRIPTION_SHARING_QUOTA_CODE || identity === CODEX_USAGE_LIMIT_CODE ? identity : null;
}

// Codex can carry retry hints in the event's headers or error.headers.
// Accept only the scheduling fields, never forward the upstream header map.
export function codexRetryHints(headers, now = Date.now()) {
  let retryAt = null;
  let veto = false;
  const read = (key, value) => {
    if (key !== "retry-after" && key !== "retry-after-ms" && key !== "x-should-retry" && key !== "x-retry-metadata") return;
    if (typeof value !== "string" && typeof value !== "number" && value !== false) return;
    const text = String(value).trim();
    if (key === "x-retry-metadata") {
      veto ||= /(?:^|,)\s*NO_MORE_RETRY\s*(?:,|$)/i.test(text);
      return;
    }
    if (key === "x-should-retry") {
      veto ||= /(?:^|,)\s*false\s*(?:,|$)/i.test(text);
      return;
    }
    const at = key === "retry-after" ? retryAfterDateMs(text, now)
      : key === "retry-after-ms" && /^\d+$/.test(text) ? now + Number(text) : null;
    if (at > now && at <= 8.64e15 && (retryAt === null || at > retryAt)) retryAt = at;
  };
  if (typeof headers?.get === "function") {
    read("retry-after", headers.get("retry-after"));
    read("retry-after-ms", headers.get("retry-after-ms"));
    read("x-should-retry", headers.get("x-should-retry"));
    read("x-retry-metadata", headers.get("x-retry-metadata"));
  } else if (headers && typeof headers === "object" && !Array.isArray(headers)) {
    for (const key of Object.keys(headers)) read(key.toLowerCase(), headers[key]);
  }
  return { retryAt, veto };
}

const RESET_EPOCH_LIMIT = Date.UTC(2101, 0, 1);

export function codexQuotaResetAtMs(error, now = Date.now()) {
  if (!codexQuotaCode(error)) return null;
  // An epoch in milliseconds is already a deadline. Multiplying it again
  // can produce a valid Date tens of thousands of years in the future.
  const epoch = error.resets_at;
  let reset = typeof epoch === "number" ? (epoch >= 1e12 ? epoch : epoch * 1000) : null;
  if (!Number.isSafeInteger(reset) || reset <= now || reset >= RESET_EPOCH_LIMIT) {
    const delay = error.resets_in_seconds;
    reset = typeof delay === "number" ? now + delay * 1000 : null;
    if (!Number.isSafeInteger(reset) || reset <= now || reset >= RESET_EPOCH_LIMIT) reset = null;
  }
  if (!error.headers) return reset;
  const { retryAt } = codexRetryHints(error.headers, now);
  return Math.max(reset || 0, retryAt || 0) || null;
}
