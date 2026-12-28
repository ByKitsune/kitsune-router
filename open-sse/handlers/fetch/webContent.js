import { assertPublicUrl } from "../../../src/shared/utils/ssrfGuard.js";
import { WEB_RESPONSE_MAX_BYTES } from "../../config/mediaConfig.js";
import { discardAccountResponse } from "../../utils/accountTransport.js";
import { readMediaBody } from "../../utils/mediaBody.js";
import { retryVetoed } from "../../config/accountTransport.js";
import { errorResponse, parseUpstreamError } from "../../utils/error.js";
import { isRequestValidationError } from "../../services/accountFallback.js";
import { canonicalizeUsage, extractUsage } from "../../utils/usageTracking.js";

// Search links are data, not a reason to resolve or visit another host. This
// literal check is not a substitute for DNS pinning on an actual network call.
export function publicWebUrl(value) {
  if (typeof value !== "string" || !/^https?:\/\/[^/]/i.test(value) || /[\s\\\p{Cc}]/u.test(value)) return null;
  const url = URL.parse(value);
  if (!url || url.username || url.password) return null;
  try { assertPublicUrl(url); } catch { return null; }
  return value;
}

// The existing API counts UTF-16 units. A cap must never emit a lone
// surrogate when it falls halfway through a supplementary character.
export function limitWebText(text, max) {
  if (!(max > 0) || text.length <= max) return text;
  const splitPair = /[\uD800-\uDBFF]/.test(text[max - 1]) && /[\uDC00-\uDFFF]/.test(text[max]);
  return text.slice(0, splitPair ? max - 1 : max);
}

// A partial transfer, even one ending at a syntactically valid JSON prefix,
// cannot establish successful extraction, citations, or account state.
export async function readWebBody(response, signal, timeoutMs) {
  if (response.status !== 200 || response.headers.has("content-range")) {
    discardAccountResponse(response);
    throw new Error("Incomplete web response");
  }
  const bytes = await readMediaBody(response, { signal, timeoutMs, maxBytes: WEB_RESPONSE_MAX_BYTES });
  signal.throwIfAborted();
  const encoding = response.headers.get("content-encoding");
  const length = response.headers.get("content-length");
  if ((!encoding || encoding.toLowerCase() === "identity") && length !== null &&
      (!/^\d+$/.test(length) || Number(length) !== bytes.length)) {
    throw new Error("Incomplete web response");
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

// Native failures and unfinished jobs occasionally carry a usable-looking
// document or result array inside HTTP 200. They are not completed work.
export function failedWebEnvelope(value) {
  const status = value?.status;
  return value?.error != null || value?.response?.error != null || value?.success === false || value?.type === "error" ||
    (typeof status === "number" && status >= 400) ||
    (typeof status === "string" && /^(?:error|failed|failure|incomplete|in_progress|pending|processing|cancelled|canceled)$/i.test(status));
}

// A web provider may return work alongside an HTTP error without ever
// reporting a token. Inspect only envelope fields, not page or tool contents.
function webWork(value) {
  if (!value || typeof value !== "object") return false;
  return value.success === true || value.status === "completed" ||
    (value.usage?.credits != null && value.usage.credits !== 0) ||
    (value.costDollars?.total != null && value.costDollars.total !== 0) ||
    (value.metadata?.creditsUsed != null && value.metadata.creditsUsed !== 0) ||
    value.results != null || value.failed_results != null || value.tweets != null ||
    value.organic != null || value.organic_results != null || value.top_stories != null || value.news_results != null ||
    value.news != null || value.web != null || value.items != null || value.images != null ||
    value.answer != null || value.citations != null || value.search_results != null ||
    value.content != null || value.markdown != null || value.html != null ||
    value.raw_content != null || value.result?.content != null || Array.isArray(value.data);
}

function hasWebWork(value) {
  return webWork(value) || webWork(value?.data) || webWork(value?.response) || webWork(value?.error);
}

export async function readWebError(response, provider, signal, observeUsage) {
  let uncertain;
  const diagnostics = await parseUpstreamError(response, { provider }, (evidence, capture) => {
    // A malformed JSON rejection or an opaque gateway failure cannot establish
    // whether the origin already processed the query.
    uncertain = capture.uncertain || (!evidence && (response.status >= 500 ||
      /json|event-stream/i.test(response.headers.get("content-type") || "")));
    if (observeUsage) observeUsage(canonicalizeUsage(extractUsage(evidence)));
  }, { signal, hasAdditionalWork: hasWebWork });
  signal.throwIfAborted();
  const status = response.status < 400 ? 502 : diagnostics.statusCode;
  const terminal = uncertain || retryVetoed(response) || diagnostics.noReplay || diagnostics.requestScoped ||
    isRequestValidationError(status, diagnostics) || response.status < 400 ||
    (status < 500 && ![401, 402, 429].includes(status));
  return { success: false, status, diagnostics, ...(terminal && { localFailure: true, errorScope: "request" }) };
}

export function webErrorResponse({ status, error, diagnostics, localFailure }) {
  const retryAfter = !localFailure && diagnostics?.resetsAtMs ? (diagnostics.resetsAtMs - Date.now()) / 1000 : null;
  const response = errorResponse(status || 502, error, diagnostics, retryAfter);
  if (localFailure) response.headers.set("x-should-retry", "false");
  return response;
}
