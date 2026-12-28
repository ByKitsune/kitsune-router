import { HTTP_STATUS, FETCH_CONNECT_TIMEOUT_MS, UPSTREAM_JSON_MAX_BYTES } from "../config/runtimeConfig.js";
import { hasExplicitVeto, retryVetoed } from "../config/accountTransport.js";
import { getExecutor } from "../executors/index.js";
import { getEmbeddingAdapter } from "./embeddingProviders/index.js";
import { prepareEmbeddingRequest } from "./embeddingProviders/request.js";
import { normalizeVectors } from "./embeddingProviders/vectors.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { discardAccountResponse, getAccountRoutingPolicy } from "../utils/accountTransport.js";
import { awaitProvider, providerMeasurements, providerRejection, readProviderDocument, renewForRetry, terminalFailure } from "./embeddingVideoResponse.js";

/** Provider URL, headers and normalization live in embeddingProviders/. */
export async function handleEmbeddingsCore({
  body, modelInfo, credentials, log, onCredentialsRefreshed, onRequestSuccess,
  beforeRefresh, clientSignal, proxyOptions, prepared, deadline = AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS),
}) {
  const { provider, model } = modelInfo;
  let usage = null;
  const cancelled = () => terminalFailure(499, "Client closed request", usage);
  const timedOut = () => terminalFailure(HTTP_STATUS.BAD_GATEWAY, "Upstream response timed out", usage);
  if (clientSignal?.aborted) return cancelled();
  if (deadline.aborted) return timedOut();
  const adapter = getEmbeddingAdapter(provider);
  if (!adapter) return terminalFailure(400, "This model does not support embeddings.");
  const plan = prepared ?? prepareEmbeddingRequest(body, provider, model);
  if (plan.error) return terminalFailure(400, plan.error, null, { code: "invalid_parameter", param: plan.param });

  // Pin the URL and serialized payload before sending any credentials. A
  // refresh may change authentication, never the approved origin or input.
  const ctx = { input: plan.params.input, model };
  let url, headers, payload;
  try {
    url = adapter.buildUrl(model, credentials, ctx);
    headers = adapter.buildHeaders(credentials, ctx);
    payload = JSON.stringify(adapter.buildBody(model, plan.params));
  } catch (error) {
    const message = error?.isConfigError ? error.message : "Invalid embedding request or endpoint";
    return { ...terminalFailure(400, message), localFailure: true };
  }

  const policy = proxyOptions ?? getAccountRoutingPolicy(credentials);
  let active = credentials;
  const signal = clientSignal ? AbortSignal.any([clientSignal, deadline]) : deadline;
  let retried = false;
  let upstream, document;
  while (true) {
    try {
      signal.throwIfAborted();
      upstream = await awaitProvider(proxyAwareFetch(url, { method: "POST", headers, body: payload, signal, redirect: "error" }, policy),
        signal, discardAccountResponse);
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
  if (!normalizeVectors(normalized, plan)) return terminalFailure(502, "Invalid or incomplete embedding vectors", usage);
  if (usage) normalized.usage = usage;
  else delete normalized.usage;
  let response;
  try {
    response = Response.json(normalized, { headers: {
      "Access-Control-Allow-Origin": "*",
      ...((retryVetoed(upstream) || hasExplicitVeto(document.body)) && { "x-should-retry": "false" }),
    } });
  } catch {
    return terminalFailure(502, "Invalid embedding response", usage);
  }
  if (onRequestSuccess) await onRequestSuccess();
  if (clientSignal?.aborted) return cancelled();
  if (signal.aborted) return timedOut();
  return { success: true, usage, hasOutput: true, response };
}
