// Browser suggestions, saved connections and native provider services share
// the same framing, pagination and error-envelope checks.
export { catalogContentLength, readCatalogPage } from "../../../open-sse/utils/modelCatalog.js";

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

