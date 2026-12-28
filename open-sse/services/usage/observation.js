import { UPSTREAM_QUOTA_TIMEOUT_MS } from "../../config/runtimeConfig.js";
import { fetchQuotaJson } from "./shared.js";

// Native money and credit counters can be decimal strings. Number(null),
// Number(false), whitespace, hex and unsafe integers are not observations.
export function quotaAmount(value) {
  if (typeof value === "string") {
    if (value.length > 64 || !/^\d+(?:\.\d+)?$/.test(value.trim())) return null;
    value = Number(value);
  }
  return Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER ? value : null;
}

// One deadline per observation, including any optional secondary reads.
export function quotaSignal(callerSignal) {
  callerSignal?.throwIfAborted();
  const deadline = AbortSignal.timeout(UPSTREAM_QUOTA_TIMEOUT_MS);
  return callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline;
}

// A pending request or an error envelope carrying old counters is not a
// current observation. Keep the HTTP status separate from provider fields.
export async function readQuotaSnapshot(url, headers, proxyOptions, signal) {
  const result = await fetchQuotaJson(url, { headers, signal }, proxyOptions);
  signal.throwIfAborted();
  if (result.status !== 200 || result.data.error || result.data.success === false) return { status: result.status };
  return result;
}
