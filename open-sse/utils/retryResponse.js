import { RETRY_INSPECTION, retryVetoed, retryVetoResponses } from "../config/accountTransport.js";
import { GOOGLE_QUOTA_RESET_HINTS } from "../config/errorConfig.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { unmarkedManagedRelayDenials } from "../config/managedRelay.js";
import { googleRpcError } from "../services/googleEligibility.js";
import {
  antigravityRetryAt, completeErrorFraming, errorRetryAt, errorStreamMode, googleErrorAccounting, googleErrorRouting,
  hasChallengeHeader, hasErrorVeto, isBinaryError, isEdgeChallenge, isHtmlResponse,
  MAX_UPSTREAM_ACCOUNTING_BYTES, parseErrorJson, readBoundedErrorBody,
} from "./error.js";
import { hasIncurredUsage, hasResponseWork } from "./incurredUsage.js";
import { extractUsage } from "./usageTracking.js";
import { classifyProviderAccess } from "../services/providerAccess.js";
import { isRequestRefusal } from "../services/accountFallback.js";

function veto(response) {
  retryVetoResponses.add(response);
  return null;
}

// A retry deadline returns null without a replay veto: the router may still
// have a different eligible account. Never discard the original error body.
export async function inspectRetryResponse(response, provider, signal) {
  signal?.throwIfAborted();
  if (retryVetoed(response) || unmarkedManagedRelayDenials.has(response) ||
      hasChallengeHeader(response) || isHtmlResponse(response)) return veto(response);
  if (!response.body) return completeErrorFraming(response, 0) ? "" : veto(response);
  if (response.headers?.has?.("content-range")) return veto(response);
  const type = response.headers?.get?.("content-type") || "";
  const structured = /json|text\/event-stream/i.test(type);
  const length = Number(response.headers?.get?.("content-length"));
  if (!response.headers?.get?.("content-encoding") && length >= MAX_UPSTREAM_ACCOUNTING_BYTES) return veto(response);
  const timeoutMs = structured ? RETRY_INSPECTION.timeoutMs : RETRY_INSPECTION.untypedTimeoutMs;
  let capture;
  try {
    capture = await readBoundedErrorBody(response.clone(), MAX_UPSTREAM_ACCOUNTING_BYTES - 1, signal, timeoutMs);
  } catch {
    signal?.throwIfAborted();
    return veto(response);
  }
  signal?.throwIfAborted();
  const { body: text, bytes } = capture;
  if (!capture.complete) {
    // Keep the short, untyped gateway exception limited to bare ASCII
    // rejections. Neither an encoded body nor an ambiguous prefix qualifies.
    if (capture.timedOut && (!type || /^text\/plain\b/i.test(type)) && length === 0 &&
        !response.headers?.has?.("content-encoding") && completeErrorFraming(response, bytes)) {
      if (bytes === 0) return "";
      if (text.length === bytes && /^(?:retry|fallback|(?:server )?(?:busy|overloaded)|bad gateway|service unavailable|gateway timeout|too many requests)$/i.test(text.trim())) return "";
    }
    return veto(response);
  }
  const body = parseErrorJson(text);
  if (isHtmlResponse(response, text) || isEdgeChallenge(response, body, text)) return veto(response);
  // Transport retries precede the normal error handler. A prompt refusal
  // packaged as an overload cannot authorize even one other HTTP submission.
  if (isRequestRefusal(body ?? text)) return veto(response);
  if (body === undefined) {
    return (structured && text.trim()) || errorStreamMode(response, text) || /^\s*(?:[\[{]|upstream error:)/i.test(text)
      || isBinaryError(response, text) ? veto(response) : text;
  }
  if (hasErrorVeto(body) || hasResponseWork(body) || classifyProviderAccess(provider, response.status, body)) return veto(response);
  if (GOOGLE_QUOTA_RESET_HINTS.providers.has(provider)) {
    const evidence = googleErrorAccounting(body);
    if (evidence?.generated || evidence?.uncertain) return veto(response);
    const error = googleRpcError(body);
    const routing = googleErrorRouting(provider, response.status, error, response.headers);
    if (routing?.noReplay) return veto(response);
    if (routing?.requestScoped || (routing?.resetsAtMs && provider !== "antigravity")) return null;
    // A known model-wide capacity refusal is not a short per-user burst.
    // Even a short reported recovery window belongs to the router.
    if (provider === "antigravity" && response.status === HTTP_STATUS.RATE_LIMITED && error?.status === "RESOURCE_EXHAUSTED" &&
        Array.isArray(error.details) && (routing?.resetsAtMs || antigravityRetryAt(response.headers)) &&
        error.details.slice(0, GOOGLE_QUOTA_RESET_HINTS.maxDetails).some(detail =>
          detail?.["@type"] === GOOGLE_QUOTA_RESET_HINTS.errorInfoType && detail.reason === "MODEL_CAPACITY_EXHAUSTED" &&
          GOOGLE_QUOTA_RESET_HINTS.domains.has(detail.domain))) return null;
  } else {
    if (Array.isArray(body) || hasIncurredUsage(extractUsage(body))) return veto(response);
    if (response.status === HTTP_STATUS.RATE_LIMITED && errorRetryAt(body)) return null;
  }
  return text;
}
