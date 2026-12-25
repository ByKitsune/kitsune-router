import { HTTP_STATUS, FETCH_CONNECT_TIMEOUT_MS, UPSTREAM_JSON_MAX_BYTES } from "../config/runtimeConfig.js";
import { hasExplicitVeto, retryVetoed } from "../config/accountTransport.js";
import { getExecutor } from "../executors/index.js";
import { getEmbeddingAdapter } from "./embeddingProviders/index.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { discardAccountResponse, getAccountRoutingPolicy } from "../utils/accountTransport.js";
import { providerMeasurements, providerRejection, readProviderDocument, renewForRetry, terminalFailure } from "./embeddingVideoResponse.js";

function validVectors(result, input, encoding) {
  const rows = result?.data ?? result?.embeddings;
  const expected = Array.isArray(input) && typeof input[0] !== "number" ? input.length : 1;
  if (!Array.isArray(rows) || !rows.length || rows.length !== expected) return false;
  let width;
  const indexes = new Set();
  for (const row of rows) {
    const vector = result.data ? row?.embedding : row;
    if (row?.index !== undefined) {
      if (!Number.isInteger(row.index) || row.index < 0 || row.index >= expected || indexes.has(row.index)) return false;
      indexes.add(row.index);
    }
    if (typeof vector === "string") {
      if (encoding !== "base64" || !vector.length || vector.length % 4 !== 0 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(vector)) return false;
    } else if (!Array.isArray(vector) || !vector.length || !vector.every(Number.isFinite)) return false;
    if (width !== undefined && vector.length !== width) return false;
    width = vector.length;
  }
  return indexes.size === 0 || indexes.size === expected;
}

/** Provider URL, headers and normalization live in embeddingProviders/. */
export async function handleEmbeddingsCore({
  body, modelInfo, credentials, log, onCredentialsRefreshed, onRequestSuccess,
  beforeRefresh, clientSignal, proxyOptions,
}) {
  const { provider, model } = modelInfo;
  let usage = null;
  const cancelled = () => terminalFailure(499, "Client closed request", usage);
  const timedOut = () => terminalFailure(HTTP_STATUS.BAD_GATEWAY, "Upstream response timed out", usage);
  if (clientSignal?.aborted) return cancelled();
  const input = body.input;
  if (!input) return terminalFailure(400, "Missing required field: input");
  if (typeof input !== "string" && (!Array.isArray(input) || !input.length)) {
    return terminalFailure(400, "input must be a string or array with at least one item");
  }
  const adapter = getEmbeddingAdapter(provider);
  if (!adapter) return terminalFailure(400, "This model does not support embeddings.");

  // Pin the URL and serialized payload before sending any credentials. A
  // refresh may change authentication, never the approved origin or input.
  const ctx = { input, model };
  let url, headers, payload;
  try {
    url = adapter.buildUrl(model, credentials, ctx);
    headers = adapter.buildHeaders(credentials, ctx);
    payload = JSON.stringify(adapter.buildBody(model, {
      input, encoding_format: body.encoding_format || "float", dimensions: body.dimensions,
    }));
  } catch (error) {
    const message = error?.isConfigError ? error.message : "Invalid embedding request or endpoint";
    return { ...terminalFailure(400, message), localFailure: true };
  }

  const policy = proxyOptions ?? getAccountRoutingPolicy(credentials);
  let active = credentials;
  const deadline = AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS);
  const signal = clientSignal ? AbortSignal.any([clientSignal, deadline]) : deadline;
  let retried = false;
  let upstream, document;
  while (true) {
    try {
      signal.throwIfAborted();
      upstream = await proxyAwareFetch(url, { method: "POST", headers, body: payload, signal, redirect: "error" }, policy);
      if (signal.aborted || (upstream.status >= 300 && upstream.status < 400)) {
        discardAccountResponse(upstream);
        signal.throwIfAborted();
        return terminalFailure(502, "Embedding provider redirect refused");
      }
      document = await readProviderDocument(upstream, signal, UPSTREAM_JSON_MAX_BYTES);
      usage = providerMeasurements(document?.body, provider);
      signal.throwIfAborted();
      const failure = providerRejection(upstream, document, provider, usage, active);
      if (!failure) break;
      if (retried || !failure.allowRefresh) return failure;
      const executor = getExecutor(provider);
      if (!executor || executor.noAuth || executor.canRefreshCredentials?.(credentials) === false) return failure;
      const renewed = await renewForRetry({ provider, credentials, signal, beforeRefresh, onCredentialsRefreshed },
        () => executor.refreshCredentials(credentials, log, policy, signal));
      signal.throwIfAborted();
      if (!renewed?.credentials) return renewed ?? failure;
      active = renewed.credentials;
      const nextHeaders = adapter.buildHeaders(active, ctx);
      if (nextHeaders.Authorization === headers.Authorization && nextHeaders["x-goog-api-key"] === headers["x-goog-api-key"]) return failure;
      headers = nextHeaders;
      retried = true;
      continue;
    } catch (error) {
      if (clientSignal?.aborted) return cancelled();
      if (signal.aborted || error?.name === "TimeoutError") return timedOut();
      // Never return raw fetch diagnostics: they may carry proxy credentials.
      const reason = error?.message === "ECONNREFUSED" ? " (ECONNREFUSED)"
        : error?.message?.startsWith("[ProxyFetch]") && policy.strictProxy ? " (strictProxy=true)" : "";
      return terminalFailure(502, `Embedding provider request failed${reason}`, usage);
    }
  }

  let normalized;
  try {
    normalized = adapter.normalize(document.body, model);
  } catch {
    return terminalFailure(502, "Invalid embedding response", usage);
  }
  if (clientSignal?.aborted) return cancelled();
  if (signal.aborted) return timedOut();
  if (!validVectors(normalized, input, body.encoding_format)) return terminalFailure(502, "Invalid or incomplete embedding vectors", usage);
  if (usage) normalized.usage = usage;
  else delete normalized.usage;
  if (onRequestSuccess) await onRequestSuccess();
  if (clientSignal?.aborted) return cancelled();
  if (signal.aborted) return timedOut();
  return {
    success: true, usage,
    response: Response.json(normalized, { headers: {
      "Access-Control-Allow-Origin": "*",
      ...((retryVetoed(upstream) || hasExplicitVeto(document.body)) && { "x-should-retry": "false" }),
    } }),
  };
}
