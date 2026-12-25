import { MODEL_CATALOG_MAX_BYTES } from "../../../open-sse/config/modelCatalog.js";
import { readModelCatalogResponse } from "../../../open-sse/utils/modelCatalog.js";

// The caller owns the deadline. An aborted dial may still resolve with a body;
// discard it without making other readers or shutdown wait for cancel().
export function waitForCatalogHeaders(request, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    request.then(response => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) void response.body?.cancel().catch(() => {});
      else resolve(response);
    }, error => {
      signal.removeEventListener("abort", abort);
      reject(error);
    });
  });
}

// A syntactically valid JSON fragment is still not a complete catalog. Fetch
// decodes compressed bodies, so their wire length cannot verify decoded bytes.
export function catalogContentLength(response, limit) {
  const length = response.headers.get("content-length");
  let error;
  if (response.status !== 200 || response.headers.has("content-range")) error = "Incomplete catalog response";
  else if (length !== null && !/^\d+$/.test(length)) error = "Invalid catalog response length";
  else if (Number(length) > limit) error = "Catalog response is too large";
  if (error) {
    void response.body?.cancel().catch(() => {});
    throw new Error(error);
  }
  const encoding = response.headers.get("content-encoding");
  return length === null || (encoding && encoding.toLowerCase() !== "identity") ? null : Number(length);
}

export async function readCatalogPage(response, signal, budget = { remaining: MODEL_CATALOG_MAX_BYTES }, pagination, inspect) {
  const available = budget.remaining;
  const length = catalogContentLength(response, available);
  const page = await readModelCatalogResponse(response, signal, budget);
  if (length !== null && length !== available - budget.remaining) throw new Error("Incomplete catalog response");
  inspect?.(page);
  if (page?.error || page?.success === false || page?.errors?.length) throw new Error("Upstream catalog request failed");
  // A cursor can only be followed under a known provider contract. Do not
  // publish a first page as complete, or follow an arbitrary next URL.
  const more = page?.has_more ?? page?.hasMore;
  const next = page?.nextPageToken ?? page?.next_page_token;
  if ((more != null && typeof more !== "boolean") || (more && pagination !== "anthropic")
    || (next != null && next !== "" && pagination !== "google")
    || page?.next_cursor || page?.nextCursor || page?.links?.next) throw new Error("Incomplete catalog pagination");
  return page;
}
