import { MODEL_CATALOG_MAX_BYTES, MODEL_CATALOG_MAX_CACHE_ENTRIES } from "../config/modelCatalog.js";

// Only retain active readers. A Promise.then per subscriber keeps cancelled
// requests alive until the transport settles and eventually crowds out new ones.
export function waitForCatalogRead(operation, signal) {
  const { controller } = operation;
  if (!operation.readers) {
    const readers = operation.readers = new Set();
    const finish = (ok, value) => {
      controller.signal.removeEventListener("abort", stop);
      for (const deliver of readers) deliver(ok, value);
    };
    const stop = () => finish(false, controller.signal.reason);
    controller.signal.addEventListener("abort", stop, { once: true });
    operation.promise.then(value => finish(true, value), error => finish(false, error));
  }
  const { readers } = operation;
  if (readers.size >= MODEL_CATALOG_MAX_CACHE_ENTRIES) throw catalogCapacityError();
  return new Promise((resolve, reject) => {
    const deliver = (ok, value) => {
      readers.delete(deliver);
      signal?.removeEventListener("abort", leave);
      if (ok) resolve(value);
      else reject(value);
    };
    const leave = () => {
      deliver(false, signal.reason);
      if (!readers.size) controller.abort(signal.reason);
    };
    readers.add(deliver);
    signal?.addEventListener("abort", leave, { once: true });
    if (signal?.aborted) leave();
    else if (controller.signal.aborted) deliver(false, controller.signal.reason);
  });
}

function catalogCapacityError() {
  return Object.assign(new Error("Model catalog request capacity exceeded"), { status: 503 });
}

// Share only an idempotent GET, never credential rotation, persistence or a
// caller's authorization decision. Keys include provider, proof and route.
export function shareCatalogRead(key, signal, timeoutMs, load) {
  signal?.throwIfAborted();
  const pool = globalThis[Symbol.for("kitsunerouter.catalog.reads")] ??= { pending: new Map(), active: 0 };
  let group = pool.pending.get(key);
  if (group) {
    for (const operation of group) {
      if (!operation.controller.signal.aborted) return waitForCatalogRead(operation, signal);
    }
  }
  // Count an abandoned dial until it settles. Permit one replacement without
  // letting one broken provider monopolize every other provider's capacity.
  if (group?.size >= 2 || pool.active >= MODEL_CATALOG_MAX_CACHE_ENTRIES) throw catalogCapacityError();
  if (!group) pool.pending.set(key, group = new Set());
  const controller = new AbortController();
  const operation = { controller };
  group.add(operation);
  pool.active++;
  const timer = setTimeout(() => controller.abort(new DOMException("Model catalog request timed out", "TimeoutError")), timeoutMs);
  operation.promise = load(controller.signal).finally(() => {
    clearTimeout(timer);
    group.delete(operation);
    if (!group.size) pool.pending.delete(key);
    pool.active--;
  });
  return waitForCatalogRead(operation, signal);
}

// Match proxyAwareFetch's precedence, including changes to inherited egress.
// Pass this projection to getRefreshProxyKey; never cache raw proxy credentials.
export function catalogRouteOptions(options, url) {
  const enabled = (options?.connectionProxyEnabled ?? options?.enabled) === true;
  const proxyPoolId = String(options?.proxyPoolId ?? options?.connectionProxyPoolId ?? "").trim();
  const vercelRelayUrl = String(options?.vercelRelayUrl ?? "").trim();
  const explicit = enabled || vercelRelayUrl || (proxyPoolId && proxyPoolId !== "__none__");
  const inherited = !explicit && ((url?.startsWith("http:") ? process.env.HTTP_PROXY || process.env.http_proxy
    : process.env.HTTPS_PROXY || process.env.https_proxy) || process.env.ALL_PROXY || process.env.all_proxy);
  const proxyUrl = explicit ? options.connectionProxyUrl ?? options.url : inherited;
  const noProxy = explicit ? options.connectionNoProxy ?? options.noProxy : process.env.NO_PROXY || process.env.no_proxy;
  return { enabled, proxyPoolId, vercelRelayUrl, strictProxy: options?.strictProxy,
    url: String(proxyUrl ?? ""), noProxy: String(noProxy ?? "") };
}

// These arrays describe this exact listing. Absence is not a negative claim.
export function catalogModelFields(row) {
  const fields = {};
  for (const [key, values] of [
    ["input_modalities", row.input_modalities ?? row.inputModalities ?? row.architecture?.input_modalities],
    ["output_modalities", row.output_modalities ?? row.outputModalities ?? row.architecture?.output_modalities],
    ["supported_parameters", row.supported_parameters ?? row.supportedParameters],
  ]) {
    if (Array.isArray(values) && values.every(value => typeof value === "string")) fields[key] = values;
  }
  return fields;
}

// A syntactically valid JSON fragment is still not a complete catalog. Fetch
// decodes compressed bodies, so their wire length cannot verify decoded bytes.
export function catalogContentLength(response, limit) {
  const length = response.headers.get("content-length");
  let error;
  if (response.status !== 200 || response.redirected || response.headers.has("content-range")) error = "Incomplete catalog response";
  else if (length !== null && !/^\d+$/.test(length)) error = "Invalid catalog response length";
  else if (Number(length) > limit) error = "Catalog response is too large";
  if (error) {
    void response.body?.cancel().catch(() => {});
    throw new Error(error);
  }
  const encoding = response.headers.get("content-encoding");
  return length === null || (encoding && encoding.toLowerCase() !== "identity") ? null : Number(length);
}

function conflicting(a, b) {
  return a != null && b != null && a !== b;
}

export function hasCatalogContinuation(headers) {
  return Boolean(headers.get("x-next-page") || headers.get("x-next-cursor")
    || /;\s*rel\s*=\s*(?:"[^"]*\bnext\b[^"]*"|next\b)/i.test(headers.get("link") || ""));
}

export async function readCatalogPage(response, signal, budget = { remaining: MODEL_CATALOG_MAX_BYTES }, pagination, inspect) {
  const available = budget.remaining;
  const length = catalogContentLength(response, available);
  const page = await readModelCatalogResponse(response, signal, budget);
  signal.throwIfAborted();
  if (length !== null && length !== available - budget.remaining) throw new Error("Incomplete catalog response");

  // Never follow next URLs or publish an unsupported first page as a full
  // list. Mixed aliases must agree; a false flag cannot hide another cursor.
  const more = page?.has_more ?? page?.hasMore;
  const next = page?.nextPageToken ?? page?.next_page_token;
  const meta = page?.pagination;
  if (page?.partial === true || page?.complete === false || page?.incomplete === true || page?.truncated === true
    || conflicting(page?.has_more, page?.hasMore) || conflicting(page?.nextPageToken, page?.next_page_token)
    || (more != null && typeof more !== "boolean")
    || (more && (pagination !== "anthropic" || conflicting(page.last_id, page.lastId)))
    || (next != null && next !== "" && (pagination !== "google" || more === false || typeof next !== "string"))
    || page?.next_cursor || page?.nextCursor || page?.next || page?.links?.next || page?.next_page || page?.nextPage
    || meta?.next || meta?.links?.next || meta?.next_page || meta?.nextPage
    || meta?.next_cursor || meta?.nextCursor || meta?.next_page_token || meta?.nextPageToken
    || meta?.has_more || meta?.hasMore || hasCatalogContinuation(response.headers)) {
    throw new Error("Incomplete catalog pagination");
  }
  inspect?.(page);
  if (page?.error || page?.response?.error || page?.type === "error" || page?.success === false
    || (page?.errors != null && (!Array.isArray(page.errors) || page.errors.length))) {
    throw new Error("Upstream catalog request failed");
  }
  return page;
}

// Share a budget across cursor pages. JSON is parsed only after the complete,
// bounded response arrives; a header-only success cannot publish availability.
export async function readModelCatalogResponse(response, signal, budget = { remaining: MODEL_CATALOG_MAX_BYTES }) {
  if (!response.body) throw new Error("Missing catalog response body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const chunks = [];
  // Native stream cancellation settles pending reads without waiting for the
  // underlying cancel callback. Keep one listener, not one pending race per chunk.
  const abort = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (!value.byteLength) continue;
      budget.remaining -= value.byteLength;
      if (budget.remaining < 0) throw new Error("Catalog response exceeds size limit");
      try { chunks.push(decoder.decode(value, { stream: true })); }
      catch { throw new Error("Invalid model catalog UTF-8"); }
    }
    try { chunks.push(decoder.decode()); }
    catch { throw new Error("Invalid model catalog UTF-8"); }
    try { return JSON.parse(chunks.join("")); }
    catch { throw new Error("Invalid model catalog JSON"); }
  } finally {
    signal.removeEventListener("abort", abort);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
