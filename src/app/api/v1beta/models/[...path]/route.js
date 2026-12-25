import { withAccountLoad } from "@/sse/services/accountLoad.js";
import { handleChat } from "@/sse/handlers/chat.js";
import {
  clearAccountError,
  getProviderCredentials,
  isValidApiKey,
  markAccountUnavailable,
  revalidateAccountAdmission,
} from "@/sse/services/auth.js";
import { getSettings, isApiKeyRequired } from "@/lib/localDb";
import { getDisabledModels } from "@/lib/disabledModelsDb";
import { PROVIDER_MODELS } from "@/shared/constants/models";
import { FETCH_CONNECT_TIMEOUT_MS, GEMINI_NATIVE_TTS_FETCH_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { PROVIDERS } from "open-sse/config/providers.js";
import { FORMATS } from "open-sse/translator/formats.js";
import { GOOGLE_RPC_HTTP } from "open-sse/config/errorConfig.js";
import { googleRpcError } from "open-sse/services/googleEligibility.js";
import { KITSUNE_API_USER_AGENT } from "open-sse/config/clientVersions.js";
import { initTranslators } from "open-sse/translator/index.js";
import { publicMessage, sanitizeClientError } from "open-sse/utils/clientErrors.js";
import { API_CORS_HEADERS } from "@/shared/utils/cors.js";
import { filteredHeaders } from "@/shared/utils/forwardedHeaders.js";
import { isConnectionModelEnabled } from "@/shared/utils/enabledModels.js";
import { createAccountTransport, discardAccountResponse, isAccountRoutingFailure } from "open-sse/utils/accountTransport.js";
import { extractResetsAtMs, MAX_UPSTREAM_ERROR_BYTES, parseUpstreamError } from "open-sse/utils/error.js";
import { readMediaBody } from "open-sse/utils/mediaBody.js";
import { extractResponseError, geminiResponseError } from "open-sse/translator/concerns/responseError.js";
import { withInferenceLimit } from "@/lib/rateLimit/inferenceLimit.js";
import { withInferenceJsonBody } from "@/sse/utils/inferenceJson.js";
import { sanitizeErrorResponse } from "@/sse/utils/requestCorrelation.js";
import { getRetiredModelResponse } from "@/sse/utils/modelLifecycle.js";
import { randomUUID } from "node:crypto";
import { enqueueRequestUsage } from "@/lib/usageDb.js";
import { canonicalizeUsage, extractUsage } from "open-sse/utils/usageTracking.js";
import { geminiUsageMetadata } from "open-sse/translator/concerns/usage.js";
import { geminiModelsResponse } from "../catalog.js";
import {
  admitsNativeAction, COUNT_TOKENS, GEMINI_JSON_LIMITS, GEMINI_JSON_METHODS, geminiModelDisabled,
  geminiNativeModelId, nativeJsonModelKind, prepareGeminiJson, validGeminiJsonResponse,
} from "../nativeActions.js";

let initialized = false;
const GEMINI_NATIVE_BASE_URL = PROVIDERS.gemini.baseUrl;
const GEMINI_TTS_MODELS = new Set([
  ...PROVIDER_MODELS.gemini.filter(row => (row.kind || row.type) === "tts").map(row => row.id),
  ...(PROVIDER_MODELS["gemini-tts-models"] || []).map(row => row.id),
]);
const NATIVE_USAGE_FIELDS = Object.freeze({
  promptTokenCount: "prompt_token_count", candidatesTokenCount: "candidates_token_count",
  thoughtsTokenCount: "thoughts_token_count", totalTokenCount: "total_token_count", cachedContentTokenCount: "cached_content_token_count",
});

/**
 * Initialize translators once
 */
async function ensureInitialized() {
  if (!initialized) {
    await initTranslators();
    initialized = true;
  }
}

/**
 * Handle CORS preflight
 */
export async function OPTIONS() {
  return new Response(null, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": `${API_CORS_HEADERS["Access-Control-Allow-Headers"]}, X-Goog-Api-Key, X-Goog-Api-Client`,
    }
  });
}

export async function GET(_request, { params }) {
  const { path } = await params;
  return geminiModelsResponse(path.join("/"));
}

/**
 * POST /v1beta/models/{model}:generateContent        — non-streaming
 * POST /v1beta/models/{model}:streamGenerateContent  — streaming (SSE)
 * POST /v1beta/models/{model}:countTokens, :embedContent, :batchEmbedContents
 *   — Gemini Developer API JSON only; never routed through chat or OAuth.
 *
 * Streaming intent is determined by the URL action suffix (canonical Gemini API
 * convention), NOT by a body field. generationConfig.stream is not a real
 * Gemini API field and Gemini CLI never sets it.
 *
 * Preserve the native Gemini wire. The shared pipeline owns request conversion,
 * response framing, tool calls, multimodal parts and reasoning continuity.
 */
export async function POST(request, { params }) {
  try {
    const { path } = await params;
    const modelAction = path.join("/");
    // Model aliases can contain colons and namespaces. Only the final
    // colon introduces an action. Older paths without an action use JSON.
    const separator = modelAction.lastIndexOf(":");
    const model = separator < 0 ? modelAction : modelAction.slice(0, separator);
    const action = separator < 0 ? "generateContent" : modelAction.slice(separator + 1);
    const nativeJson = GEMINI_JSON_METHODS.includes(action);
    if (!model || (!nativeJson && action !== "generateContent" && action !== "streamGenerateContent")) {
      return nativeError(404, "Unsupported model action");
    }

    if (request.signal?.aborted) return cancelled();
    const apiKey = extractGeminiClientApiKey(request);
    const settings = await getSettings();
    const authError = await validateGeminiClientKey(settings, apiKey);
    if (request.signal?.aborted) return cancelled();
    if (authError) return authError;

    let admitted = false;
    const response = await withInferenceLimit(request, apiKey, rateLimit => withInferenceJsonBody(request, async body => {
      admitted = true;
      if (nativeJson || isGeminiNativeTtsRequest(model, body)) {
        return forwardAdmittedGeminiNativeRequest(request, body, model, action, nativeJson);
      }

      await ensureInitialized();

      // The URL action owns streaming intent. Pass the once-decoded request
      // and its admission through to chat without a synthetic second body.
      const stream = action === "streamGenerateContent";
      return handleChat(request, null, undefined, {
        admission: { apiKey, settings, rateLimit, body: { ...body, model, stream } },
      });
    }));
    // The limiter and JSON reader are shared with OpenAI endpoints. Only
    // their local refusals need conversion; chat owns its final wire format.
    return admitted ? response : sanitizeErrorResponse(response, response.headers.get("x-request-id"), FORMATS.GEMINI);
  } catch {
    if (request.signal?.aborted) return cancelled();
    return nativeError(500, publicMessage("internal"), { noRetry: true });
  }
}

function extractGeminiClientApiKey(request) {
  const authHeader = request.headers.get("Authorization");
  if (authHeader?.startsWith("Bearer ")) return authHeader.slice(7);

  const googleApiKey = request.headers.get("x-goog-api-key");
  if (googleApiKey) return googleApiKey;

  const url = new URL(request.url);
  return url.searchParams.get("key");
}

function hasAudioResponseModality(body) {
  const modalities = body?.generationConfig?.responseModalities;
  return Array.isArray(modalities)
    && modalities.some((modality) => String(modality).toUpperCase() === "AUDIO");
}

function isGeminiNativeTtsRequest(model, body) {
  const rawModel = String(model || "");
  if (rawModel.includes("/") && !rawModel.startsWith("gemini/") && !rawModel.startsWith("models/")) {
    return false;
  }

  return hasAudioResponseModality(body) || GEMINI_TTS_MODELS.has(geminiNativeModelId(model));
}

function buildGeminiNativeUrl(requestUrl, modelId, action, nativeJson) {
  const upstreamUrl = new URL(`${GEMINI_NATIVE_BASE_URL}/${modelId}:${action}`);
  // Only speech has a streaming/field-selection contract. In particular do
  // not send client keys, body overrides, quotaUser, callbacks or alternate
  // output encodings to the account selected by the gateway.
  if (!nativeJson) {
    for (const [key, value] of new URL(requestUrl).searchParams) {
      if (key === "fields" || key === "prettyPrint" || (key === "alt" && (value === "sse" || value === "json"))) {
        upstreamUrl.searchParams.append(key, value);
      }
    }
  }
  return upstreamUrl.toString();
}

async function validateGeminiClientKey(settings, apiKey) {
  if (!isApiKeyRequired(settings)) return null;

  if (!apiKey) {
    return nativeError(401, "Missing API key");
  }

  const valid = await isValidApiKey(apiKey);
  if (!valid) {
    return nativeError(401, "Invalid API key");
  }

  return null;
}

function nativeError(status, message, { rpcStatus, retryAt, noRetry = false } = {}) {
  const safe = sanitizeClientError({ message }, { status, providerIds: ["gemini"] });
  const { error } = geminiResponseError({ status: rpcStatus }, status, safe.message);
  error.request_id = safe.request_id;
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": API_CORS_HEADERS["Access-Control-Expose-Headers"],
    "x-request-id": safe.request_id,
  };
  const delay = retryAt - Date.now();
  if (noRetry) headers["x-should-retry"] = "false";
  else if (delay > 0) headers["Retry-After"] = String(Math.ceil(delay / 1000));
  return Response.json({ error }, { status, headers });
}

const cancelled = () => nativeError(499, "Client closed request", { noRetry: true });

function corsHeadersFrom(response) {
  // Fetch may already have decoded the upstream representation.
  const headers = filteredHeaders(response.headers, { rewritten: true });
  headers.set("Access-Control-Allow-Origin", "*");
  return headers;
}

function exactGeminiNativeUsage(raw, embedding) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.estimated === true || raw.usage_invalid === true) return null;
  const normalized = {};
  for (const [name, wireName] of Object.entries(NATIVE_USAGE_FIELDS)) {
    const camel = raw[name], snake = raw[wireName];
    if (camel !== undefined && snake !== undefined && camel !== snake) return null;
    const value = camel === undefined ? snake : camel;
    if (value === undefined) continue;
    if (!Number.isSafeInteger(value) || value < 0) return null;
    normalized[name] = value;
  }
  const { promptTokenCount: prompt, candidatesTokenCount, totalTokenCount, cachedContentTokenCount, thoughtsTokenCount: thoughts = 0 } = normalized;
  if (prompt === undefined || (candidatesTokenCount === undefined && totalTokenCount === undefined)) return null;
  if (embedding && (totalTokenCount !== prompt || (candidatesTokenCount ?? 0) !== 0 || thoughts !== 0)) return null;
  const output = candidatesTokenCount ?? totalTokenCount - prompt - thoughts;
  const total = prompt + output + thoughts;
  if (output < 0 || !Number.isSafeInteger(total) || total <= 0 ||
      (totalTokenCount !== undefined && totalTokenCount !== total) ||
      (cachedContentTokenCount ?? 0) > prompt) return null;
  return canonicalizeUsage(extractUsage({ usageMetadata: normalized }));
}

function createGeminiNativeUsageRecorder(request, credentials, model, embedding) {
  const eventId = randomUUID();
  const timestamp = new Date().toISOString();
  let tokens = null;
  let persisted = null;
  let failed = false;
  return {
    observe(value) {
      if (value?.error) failed = true;
      if (embedding && value?.usageMetadata && value?.usage_metadata) return;
      const usage = exactGeminiNativeUsage(geminiUsageMetadata(value), embedding);
      // Gemini stream counters are cumulative, not per-audio-chunk increments.
      if (usage && (!tokens || usage.total_tokens >= tokens.total_tokens)) tokens = usage;
    },
    failed: () => failed,
    measured: () => tokens !== null,
    persist(status = "success") {
      if (!tokens) return Promise.resolve();
      if (!persisted) {
        const entry = {
          eventId, timestamp, provider: "gemini", model, connectionId: credentials.connectionId,
          apiKey: extractGeminiClientApiKey(request), endpoint: new URL(request.url).pathname,
          tokens, status: status === "success" && failed ? "error" : status,
        };
        persisted = enqueueRequestUsage(entry).catch(() => {
          console.error("[GEMINI_NATIVE] Durable usage acceptance failed");
          throw Object.assign(new Error("Usage accounting could not be accepted"), { code: "usage_acceptance_failed" });
        });
      }
      return persisted;
    },
  };
}

// Select only root usageMetadata, skipping strings/objects such as large base64
// audio without retaining them. The metadata object itself is bounded by the
// shared diagnostic limit. No regex search through model prose or typed media.
function createGeminiNativeJsonObserver(recorder) {
  let depth = 0;
  let rootArray = false;
  let keyDepth = 1;
  let inString = false;
  let escaped = false;
  let readingKey = false;
  let keyText = "";
  let key = null;
  let expectKey = false;
  let expectValue = false;
  let captured = null;
  let capturedDepth = 0;
  let oversized = false;
  return text => {
    for (const char of text) {
      if (captured !== null && !oversized) {
        captured += char;
        if (captured.length > MAX_UPSTREAM_ERROR_BYTES) { captured = ""; oversized = true; }
      }
      if (inString) {
        if (readingKey && keyText.length <= 128) keyText += char;
        if (escaped) { escaped = false; continue; }
        if (char === "\\") { escaped = true; continue; }
        if (char === '"') {
          inString = false;
          if (readingKey) {
            try { key = JSON.parse(keyText); } catch { key = null; }
            readingKey = false;
          }
        }
        continue;
      }
      if (expectValue && depth === keyDepth && !/\s/.test(char)) {
        expectValue = false;
        if ((key === "usageMetadata" || key === "usage_metadata") && char === "{") {
          captured = "{";
          capturedDepth = depth;
          oversized = false;
        }
        if (key === "error" && char !== "n") recorder.observe({ error: true });
      }
      if (char === '"') {
        inString = true;
        readingKey = depth === keyDepth && expectKey;
        if (readingKey) { keyText = '"'; expectKey = false; }
      } else if (char === "{" || char === "[") {
        if (depth === 0 && char === "[") rootArray = true;
        if (char === "{" && (depth === 0 || (rootArray && depth === 1))) {
          keyDepth = depth + 1;
          expectKey = true;
          key = null;
        }
        depth++;
      } else if (char === "}" || char === "]") {
        depth--;
        if (captured !== null && depth === capturedDepth) {
          if (!oversized) {
            try { recorder.observe({ usageMetadata: JSON.parse(captured) }); } catch { /* Invalid counters are not usage. */ }
          }
          captured = null;
        }
        if (!depth) { rootArray = false; expectKey = false; expectValue = false; }
      } else if (depth === keyDepth && char === ":") {
        expectValue = true;
      } else if (depth === keyDepth && char === ",") {
        expectKey = true;
        expectValue = false;
        key = null;
      }
    }
  };
}

function observeGeminiNativeBody(response, recorder, request, attemptController, isSse, accountLoad, onSuccess) {
  const reader = response.body.getReader();
  accountLoad.until(reader.closed);
  const decoder = new TextDecoder();
  const observeJson = createGeminiNativeJsonObserver(recorder);
  let prefix = "";
  let dataLine = false;
  let ignoredLine = false;
  let finished = false;
  let streamController;
  const cleanup = () => request.signal?.removeEventListener("abort", onAbort);
  const observe = isSse ? (text) => {
    for (const char of text) {
      if (char === "\n" || char === "\r") {
        if (dataLine) observeJson("\n");
        prefix = "";
        dataLine = false;
        ignoredLine = false;
      } else if (dataLine) {
        observeJson(char);
      } else if (!ignoredLine) {
        if (!prefix && (char === " " || char === "\t")) continue;
        prefix += char;
        if (prefix === "data:") dataLine = true;
        else if (!"data:".startsWith(prefix)) ignoredLine = true;
      }
    }
  } : observeJson;
  const flush = () => observe(decoder.decode());
  let completion;
  const finish = (status, reason, cancelUpstream = false) => {
    if (completion) return completion;
    finished = true;
    cleanup();
    flush();
    if (cancelUpstream) {
      attemptController.abort(reason);
      // A transport cleanup acknowledgment can hang after a disconnect.
      try { void reader.cancel(reason).catch(() => {}); } catch { /* Already closed. */ }
    }
    reader.releaseLock();
    completion = (async () => {
      await recorder.persist(status);
      if (status === "success" && !recorder.failed() && !request.signal?.aborted) await onSuccess();
    })();
    return completion;
  };
  const onAbort = () => {
    if (finished) return;
    const reason = request.signal.reason || new Error("Client closed request");
    void finish("aborted", reason, true).then(
      () => streamController.error(reason),
      error => streamController.error(error),
    ).catch(() => {});
  };
  return new ReadableStream({
    start(controller) {
      streamController = controller;
      request.signal?.addEventListener("abort", onAbort, { once: true });
      if (request.signal?.aborted) onAbort();
    },
    async pull(controller) {
      let chunk;
      try { chunk = await reader.read(); }
      catch (error) {
        if (finished) return;
        try { await finish(request.signal?.aborted ? "aborted" : "error", error, true); }
        catch (acceptanceError) { controller.error(acceptanceError); return; }
        controller.error(error);
        return;
      }
      if (finished) return;
      if (chunk.done) {
        try { await finish("success"); controller.close(); }
        catch (error) { controller.error(error); }
      } else {
        observe(decoder.decode(chunk.value, { stream: true }));
        controller.enqueue(chunk.value);
      }
    },
    async cancel(reason) {
      await finish("aborted", reason, true);
    },
  });
}

function markNativeFailure(credentials, modelId, status, message, resetsAtMs) {
  const fence = credentials._healthWriteFence;
  return markAccountUnavailable(credentials.connectionId, status, message, "gemini", modelId,
    ...(fence ? [resetsAtMs ?? null, null, fence] : resetsAtMs == null ? [] : [resetsAtMs]));
}

async function clearNativeError(credentials, modelId) {
  try { await clearAccountError(credentials.connectionId, credentials, modelId, null, { preserveNewerHealth: true }); }
  catch { console.warn("[GEMINI_NATIVE] Could not update account health after completion"); }
}

function accountingFailure() {
  return Response.json({ error: { code: "usage_acceptance_failed", message: "Usage accounting could not be accepted" } }, {
    status: 503,
    headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": API_CORS_HEADERS["Access-Control-Expose-Headers"], "x-should-retry": "false" },
  });
}

const TRANSPORT_CODES = new Set([
  "UND_ERR_HEADERS_TIMEOUT", "HeadersTimeoutError", "ECONNRESET", "ECONNREFUSED",
  "ENOTFOUND", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT",
]);

async function fetchNativeResponse(request, credentials, url, body, action, nativeJson) {
  const attemptController = new AbortController();
  const signal = request.signal
    ? AbortSignal.any([request.signal, attemptController.signal])
    : attemptController.signal;
  const transport = createAccountTransport(credentials, { signal });
  const timeoutMs = nativeJson ? FETCH_CONNECT_TIMEOUT_MS : GEMINI_NATIVE_TTS_FETCH_TIMEOUT_MS;
  const timeout = setTimeout(() => attemptController.abort(), timeoutMs);
  let response;
  try {
    // A transport still acquiring its dispatcher may outlast a disconnected
    // client. The account transport also discards any late response body.
    let onAbort;
    const interrupted = new Promise((_, reject) => { onAbort = () => reject(signal.reason); });
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      response = await Promise.race([transport.fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": KITSUNE_API_USER_AGENT,
          ...(credentials.apiKey ? { "x-goog-api-key": credentials.apiKey } : { Authorization: `Bearer ${credentials.accessToken}` }),
        },
        body,
      }), interrupted]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
    // Speech hands the live body to the stream observer; its deadline is
    // headers-only. Unary actions require a complete bounded UTF-8 document.
    let value;
    if (nativeJson && response.ok) {
      const bytes = await readMediaBody(response, { signal, timeoutMs, maxBytes: GEMINI_JSON_LIMITS[action] });
      value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    }
    return { response, value, attemptController };
  } catch (error) {
    const code = error?.cause?.code || error?.code || error?.cause?.name || error?.name;
    const timedOut = attemptController.signal.aborted || code === "media_body_timeout"
      || code === "UND_ERR_HEADERS_TIMEOUT" || code === "HeadersTimeoutError";
    const status = timedOut ? 504 : 502;
    const message = timedOut ? "Upstream request timed out" : response ? "Invalid upstream response" : publicMessage("upstream_failed");
    return {
      status, message: TRANSPORT_CODES.has(code) ? `${message} (${code})` : message,
      local: Boolean(response) || isAccountRoutingFailure(error),
    };
  } finally {
    clearTimeout(timeout);
  }
}

function speechResponse(response, recorder, request, attemptController, accountLoad, credentials, modelId) {
  const isSse = (response.headers.get("content-type") || "").includes("text/event-stream");
  const body = response.body
    ? observeGeminiNativeBody(response, recorder, request, attemptController, isSse, accountLoad,
      () => clearNativeError(credentials, modelId))
    : null;
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: corsHeadersFrom(response),
  });
}

function observeNativeSnapshots(recorder, value) {
  if (!recorder) return;
  if (Array.isArray(value)) {
    for (const frame of value) {
      recorder.observe(frame);
      if (frame?.response) recorder.observe(frame.response);
    }
  } else {
    recorder.observe(value);
    if (value?.response) recorder.observe(value.response);
  }
}

async function readHttpFailure(response, recorder, signal) {
  let rpcStatus;
  let completeBody;
  const diagnostics = await parseUpstreamError(response, {
    provider: "gemini",
    parseError(_response, text) {
      // Keep only the protocol enum, not upstream details, credentials or
      // arbitrary response headers. Shared parsing owns reset/denial policy.
      try {
        const value = JSON.parse(text);
        rpcStatus = googleRpcError(value)?.status;
        // The shared array projection is already normalized. Use only the
        // original complete snapshots to certify native integer counters.
        if (completeBody && Array.isArray(value) && Buffer.byteLength(text) < MAX_UPSTREAM_ERROR_BYTES) {
          observeNativeSnapshots(recorder, value);
        }
      } catch { /* Non-JSON diagnostics use the shared fallback. */ }
      return null;
    },
  }, (evidence, { complete, uncertain }) => {
    completeBody = complete && !uncertain;
    if (completeBody) observeNativeSnapshots(recorder, evidence);
  }, { signal });
  return { ...diagnostics, rpcStatus: rpcStatus ?? diagnostics.type, status: response.status };
}

const forwardAdmittedGeminiNativeRequest = withAccountLoad(async (accountLoad, request, body, model, action, nativeJson) => {
  const modelId = geminiNativeModelId(model);
  if (!modelId) return nativeError(400, "Invalid model");
  if (request.signal?.aborted) return cancelled();
  const kind = nativeJson ? nativeJsonModelKind(modelId, action) : "tts";
  if (!kind) return nativeError(404, publicMessage("provider_unsupported_modality"));
  const retirement = getRetiredModelResponse("gemini", modelId, kind);
  if (retirement) return retirement;

  const payload = nativeJson ? prepareGeminiJson(body, modelId, action) : body;
  if (!payload || (!nativeJson && body.model !== undefined && geminiNativeModelId(body.model) !== modelId)) {
    return nativeError(400, "Invalid request body or model mismatch for the selected action");
  }
  let disabled;
  try { disabled = await getDisabledModels(); }
  catch { return request.signal?.aborted ? cancelled() : nativeError(503, publicMessage("all_accounts_unavailable")); }
  if (request.signal?.aborted) return cancelled();
  if (geminiModelDisabled(disabled, modelId)) return nativeError(403, publicMessage("model_disabled"));

  const excludeConnectionIds = new Set();
  const upstreamUrl = buildGeminiNativeUrl(request.url, modelId, action, nativeJson);
  const requiredConnectionId = nativeJson ? request.headers.get("x-connection-id") : null;
  let bodyText;
  try { bodyText = JSON.stringify(payload); }
  catch { return nativeError(400, "Invalid request body"); }
  let lastStatus;
  while (true) {
    if (request.signal?.aborted) return cancelled();
    const credentials = await getProviderCredentials("gemini", excludeConnectionIds, modelId, {
      accountLoad, service: kind, signal: request.signal, requiredConnectionId,
    });
    if (request.signal?.aborted) return cancelled();
    if (!credentials || credentials.allRateLimited || excludeConnectionIds.has(credentials.connectionId)) {
      const status = lastStatus || (Number(credentials?.lastErrorCode) === 429 ? 429 : 503);
      return nativeError(status, publicMessage("no_credentials"), { retryAt: Date.parse(credentials?.retryAfter) });
    }

    // A skipped reservation has made no request. Re-select only before
    // dispatch; a unary action must never be replayed under another identity.
    const fence = credentials._healthWriteFence;
    if (fence && !await revalidateAccountAdmission(credentials, credentials, modelId)) {
      excludeConnectionIds.add(credentials.connectionId);
      continue;
    }
    if (request.signal?.aborted) return cancelled();
    const account = fence?.connection ?? credentials._connection ?? credentials;
    const allowed = nativeJson
      ? admitsNativeAction(account, modelId, kind, disabled) && credentials.apiKey === account.apiKey
        && (!requiredConnectionId || requiredConnectionId === credentials.connectionId)
      : isConnectionModelEnabled(account, "gemini", modelId);
    if (!allowed) {
      excludeConnectionIds.add(credentials.connectionId);
      continue;
    }
    if (!credentials.apiKey && !credentials.accessToken) return nativeError(404, publicMessage("no_credentials"));

    // A tokenizer's totalTokens is a measurement of the supplied prompt, not
    // incurred inference. Embeddings use only exact aggregate provider usage.
    const recorder = action === COUNT_TOKENS ? null : createGeminiNativeUsageRecorder(request, credentials, modelId, nativeJson);
    const result = await fetchNativeResponse(request, credentials, upstreamUrl, bodyText, action, nativeJson);
    const { response, value, attemptController } = result;
    if (request.signal?.aborted && !(nativeJson && response?.ok)) {
      discardAccountResponse(response);
      return cancelled();
    }
    if (!response) {
      const { status, message, local } = result;
      const failure = !local && await markNativeFailure(credentials, modelId, status, message);
      if (request.signal?.aborted) return cancelled();
      if (!nativeJson && failure?.shouldFallback) {
        lastStatus = status;
        excludeConnectionIds.add(credentials.connectionId);
        continue;
      }
      return nativeError(status, message, { noRetry: true });
    }
    if (!response.ok && response.status < 400) {
      discardAccountResponse(response);
      return nativeError(502, "Invalid upstream response", { noRetry: true });
    }
    if (response.ok && !nativeJson) {
      return speechResponse(response, recorder, request, attemptController, accountLoad, credentials, modelId);
    }

    let failure;
    if (response.ok) {
      observeNativeSnapshots(recorder, value);
      const inBand = extractResponseError(value, "gemini");
      if (inBand) {
        failure = { ...inBand.error, status: inBand.status, rpcStatus: inBand.error.status };
        if (inBand.status === 429 || inBand.status === 503) {
          failure.resetsAtMs ??= extractResetsAtMs(response, null);
        }
      } else if (response.status !== 200 || !validGeminiJsonResponse(value, action, payload)) {
        failure = { status: 502, message: "Invalid upstream response", requestScoped: true };
      }
    } else {
      failure = await readHttpFailure(response, recorder, request.signal);
    }

    try { await recorder?.persist(request.signal?.aborted ? "aborted" : failure ? "error" : "success"); }
    catch { return accountingFailure(); }
    if (request.signal?.aborted) return cancelled();
    if (!failure) {
      await clearNativeError(credentials, modelId);
      if (request.signal?.aborted) return cancelled();
      return Response.json(value, { headers: { "Access-Control-Allow-Origin": "*" } });
    }

    const { status, rpcStatus, resetsAtMs } = failure;
    const secret = credentials.apiKey || credentials.accessToken;
    const message = typeof failure.message === "string" ? failure.message.replaceAll(secret, "[REDACTED]") : publicMessage("upstream_failed");
    const denied = (status === 401 || status === 403) && !failure.googleQuota;
    const requestScoped = denied || failure.requestScoped || (status < 500 && status !== 429 && !failure.googleQuota);
    const noRetry = requestScoped || failure.noReplay || recorder?.measured();
    const availability = !requestScoped && await markNativeFailure(credentials, modelId, status, message, resetsAtMs);
    if (request.signal?.aborted) return cancelled();
    if (!nativeJson && !noRetry && availability?.shouldFallback) {
      lastStatus = status;
      excludeConnectionIds.add(credentials.connectionId);
      continue;
    }
    return nativeError(status, message, {
      rpcStatus: failure.googleQuota || GOOGLE_RPC_HTTP.get(rpcStatus) === status ? rpcStatus : undefined,
      retryAt: resetsAtMs, noRetry,
    });
  }
});
