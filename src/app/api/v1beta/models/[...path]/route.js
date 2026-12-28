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
import { FETCH_CONNECT_TIMEOUT_MS, GEMINI_NATIVE_TTS_FETCH_TIMEOUT_MS, STREAM_STALL_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { hasExplicitVeto, retryVetoed, UPSTREAM_DELIVERY_UNCONFIRMED } from "open-sse/config/accountTransport.js";
import { awaitProvider } from "open-sse/handlers/embeddingVideoResponse.js";
import { PROVIDERS } from "open-sse/config/providers.js";
import { FORMATS } from "open-sse/translator/formats.js";
import { GOOGLE_RPC_HTTP } from "open-sse/config/errorConfig.js";
import { googleRpcError } from "open-sse/services/googleEligibility.js";
import { KITSUNE_API_USER_AGENT } from "open-sse/config/clientVersions.js";
import { initTranslators } from "open-sse/translator/index.js";
import { publicMessage, sanitizeClientError } from "open-sse/utils/clientErrors.js";
import { API_CORS_HEADERS } from "@/shared/utils/cors.js";
import { filteredHeaders } from "@/shared/utils/forwardedHeaders.js";
import { createAccountTransport, discardAccountResponse, isAccountRoutingFailure } from "open-sse/utils/accountTransport.js";
import { completeErrorFraming, extractResetsAtMs, googleErrorAccounting, MAX_UPSTREAM_ERROR_BYTES, parseUpstreamError } from "open-sse/utils/error.js";
import { hasIncurredUsage } from "open-sse/utils/incurredUsage.js";
import { readMediaBody } from "open-sse/utils/mediaBody.js";
import { extractResponseError, geminiResponseError } from "open-sse/translator/concerns/responseError.js";
import { withInferenceLimit } from "@/lib/rateLimit/inferenceLimit.js";
import { withInferenceJsonBody } from "@/sse/utils/inferenceJson.js";
import { sanitizeErrorResponse } from "@/sse/utils/requestCorrelation.js";
import { getRetiredModelResponse } from "@/sse/utils/modelLifecycle.js";
import { randomUUID } from "node:crypto";
import { enqueueRequestUsage } from "@/lib/usageDb.js";
import { canonicalizeUsage, extractUsage } from "open-sse/utils/usageTracking.js";
import { mergeGeminiUsageMetadata, reportedUsageCost } from "open-sse/translator/concerns/usage.js";
import { GEMINI_ALLOWED_HEADERS, geminiModelsResponse } from "../catalog.js";
import {
  admitsNativeAction, COUNT_TOKENS, GEMINI_JSON_LIMITS, GEMINI_JSON_METHODS, geminiModelDisabled,
  geminiActionModelKind, geminiNativeModelId, prepareGeminiJson, validGeminiJsonResponse, validGeminiPrompt, validGeminiTokenDetails,
} from "../nativeActions.js";

let initialized = false;
const GEMINI_NATIVE_BASE_URL = PROVIDERS.gemini.baseUrl;
const NATIVE_USAGE_FIELDS = Object.entries({
  promptTokenCount: "prompt_token_count", candidatesTokenCount: "candidates_token_count",
  thoughtsTokenCount: "thoughts_token_count", totalTokenCount: "total_token_count", cachedContentTokenCount: "cached_content_token_count",
  toolUsePromptTokenCount: "tool_use_prompt_token_count",
});
const NATIVE_USAGE_DETAILS = [
  ["promptTokensDetails", "prompt_tokens_details", "promptTokenCount"],
  ["candidatesTokensDetails", "candidates_tokens_details", "candidatesTokenCount"],
  ["cacheTokensDetails", "cache_tokens_details", "cachedContentTokenCount"],
];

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
      "Access-Control-Allow-Headers": GEMINI_ALLOWED_HEADERS,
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
    const settings = await awaitProvider(getSettings(), request.signal);
    if (request.signal.aborted) return cancelled();
    const authError = await awaitProvider(validateGeminiClientKey(settings, apiKey), request.signal);
    if (request.signal?.aborted) return cancelled();
    if (authError) return authError;

    let admitted = false;
    const response = await withInferenceLimit(request, apiKey, rateLimit => withInferenceJsonBody(request, async body => {
      admitted = true;
      if (request.signal.aborted) return cancelled();
      const modelId = geminiNativeModelId(model);
      const kind = geminiActionModelKind(modelId, action);
      if (nativeJson || kind === "tts") {
        return forwardAdmittedGeminiNativeRequest(request, body, modelId, action, kind, apiKey);
      }

      // The public resource prefix is not a provider. Bind catalogued bare
      // selectors (including Gemma) to their owner instead of guessing from
      // a name prefix. Keep other provider namespaces and chat aliases intact.
      const selector = model.replace(/^models\//i, "");
      if (!selector || selector.startsWith("/") || /^models\//i.test(selector)
          || (body.model !== undefined && (typeof body.model !== "string"
            || (kind ? geminiNativeModelId(body.model) !== modelId : body.model.replace(/^models\//i, "") !== selector)))) {
        return nativeError(400, "Invalid model or request model mismatch");
      }
      if (kind === "embedding" || ((kind || selector.startsWith("gemini/") || selector.startsWith("gemini-")) && hasAudioResponseModality(body))) {
        return nativeError(404, publicMessage("provider_unsupported_modality"));
      }
      if (!validGeminiPrompt(body)) return nativeError(400, "Invalid Gemini contents or system instruction");
      const target = kind ? `gemini/${modelId}` : selector;
      await awaitProvider(ensureInitialized(), request.signal);
      if (request.signal.aborted) return cancelled();

      // The URL action owns streaming intent. Pass the once-decoded request
      // and its admission through to chat without a synthetic second body.
      const stream = action === "streamGenerateContent";
      return handleChat(request, null, undefined, {
        admission: { apiKey, settings, rateLimit, body: { ...body, model: target, stream } },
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
  const config = body.generationConfig ?? body.generation_config;
  const modalities = config?.responseModalities ?? config?.response_modalities;
  return Array.isArray(modalities) && modalities.some(value => typeof value === "string" && value.toUpperCase() === "AUDIO");
}

function buildGeminiNativeUrl(requestUrl, modelId, action, nativeJson) {
  const upstreamUrl = new URL(`${GEMINI_NATIVE_BASE_URL}/${modelId}:${action}`);
  // Only speech has a streaming/field-selection contract. In particular do
  // not send client keys, body overrides, quotaUser, callbacks or alternate
  // output encodings to the account selected by the gateway.
  if (!nativeJson) {
    for (const [key, value] of new URL(requestUrl).searchParams) {
      if (key === "fields" || key === "prettyPrint" || (key === "alt" && (value === "json"
          || (value === "sse" && action === "streamGenerateContent")))) {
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

function nativeUsageSnapshot(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.estimated === true
      || raw.usage_invalid === true || raw.token_counts_missing === true) return null;
  const normalized = {};
  for (const [name, wireName] of NATIVE_USAGE_FIELDS) {
    const camel = raw[name], snake = raw[wireName];
    if (camel != null && snake != null && camel !== snake) return null;
    const value = camel ?? snake;
    if (value == null) continue;
    if (!Number.isSafeInteger(value) || value < 0) return null;
    normalized[name] = value;
  }
  for (const [name, wireName, counter] of NATIVE_USAGE_DETAILS) {
    if (raw[name] != null && raw[wireName] != null) return null;
    const details = raw[name] ?? raw[wireName];
    if (details == null) continue;
    if (!validGeminiTokenDetails(details, normalized[counter])) return null;
    normalized[name] = details;
  }
  const cost = reportedUsageCost(raw);
  if (cost !== undefined) normalized.cost = cost;
  if (raw.token_counts_partial === true) normalized.token_counts_partial = true;
  return normalized;
}

function consistentNativeUsage(metadata, embedding) {
  const { promptTokenCount: prompt, candidatesTokenCount: candidates, totalTokenCount: total,
    cachedContentTokenCount: cached, thoughtsTokenCount: thoughts = 0, toolUsePromptTokenCount: tools = 0 } = metadata;
  if (embedding && ((candidates ?? 0) !== 0 || thoughts || tools
      || (prompt !== undefined && total !== undefined && total !== prompt))) return false;
  const known = (prompt ?? 0) + tools + (candidates ?? 0) + thoughts;
  return Number.isSafeInteger(known) && !(cached > (prompt ?? total))
    && (total === undefined || (known <= total && (prompt === undefined || candidates === undefined || total === known)));
}

function measuredZero(metadata) {
  return metadata?.promptTokenCount === 0 && metadata.totalTokenCount === 0 && !metadata.token_counts_partial;
}

function createGeminiNativeUsageRecorder(request, credentials, model, embedding, apiKey) {
  const eventId = randomUUID();
  const timestamp = new Date().toISOString();
  let metadata = null;
  let persisted = null;
  let failed = false;
  return {
    observe(value) {
      if (value?.error) failed = true;
      if (value?.usageMetadata != null && value?.usage_metadata != null) return;
      const snapshot = nativeUsageSnapshot(value?.usageMetadata ?? value?.usage_metadata);
      if (!snapshot || !consistentNativeUsage(snapshot, embedding)) return;
      // Merge cumulative native reports before deriving an output split.
      // A leading placeholder cannot supply a missing leg of a later receipt.
      const placeholder = metadata && (metadata.totalTokenCount === 0
        || (metadata.promptTokenCount === 0 && metadata.candidatesTokenCount === 0));
      const previous = placeholder && !hasIncurredUsage(metadata) && hasIncurredUsage(snapshot) ? null : metadata;
      const merged = mergeGeminiUsageMetadata(previous, snapshot);
      if (consistentNativeUsage(merged, embedding)) metadata = merged;
    },
    failed: () => failed,
    measured: () => hasIncurredUsage(metadata),
    persist(status = "success", completed = false) {
      if (status === "success" && failed) status = "error";
      if (!metadata || (!hasIncurredUsage(metadata) && metadata.cost === undefined
          && !(status === "success" && completed && measuredZero(metadata)))) return Promise.resolve();
      if (!persisted) {
        // A reasoning subtotal alone is not the complete generated output.
        if (metadata.candidatesTokenCount === undefined && metadata.totalTokenCount === undefined) metadata.token_counts_partial = true;
        const tokens = canonicalizeUsage(extractUsage({ usageMetadata: metadata }));
        if (!tokens || tokens.usage_invalid) return Promise.resolve();
        const entry = {
          eventId, timestamp, provider: "gemini", model, connectionId: credentials.connectionId,
          apiKey, endpoint: new URL(request.url).pathname, tokens, status,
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
  let candidateDepth;
  let sawCandidate = false;
  let complete = false;
  let envelope = false;
  let nestedResponse = false;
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
  function observe(text) {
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
          envelope = true;
          captured = "{";
          capturedDepth = depth;
          oversized = false;
        }
        if (key === "error" && char !== "n") recorder.observe({ error: true });
        if (key === "candidates" && char === "[") candidateDepth = depth + 1;
        if (key === "promptFeedback" || key === "prompt_feedback" || key === "modelVersion" || key === "responseId") envelope = true;
        if (key === "response" && char === "{" && !nestedResponse) {
          nestedResponse = true;
          keyDepth++;
          expectKey = true;
        }
      }
      if (char === '"') {
        inString = true;
        readingKey = depth === keyDepth && expectKey;
        if (readingKey) { keyText = '"'; expectKey = false; }
      } else if (char === "{" || char === "[") {
        if (depth === candidateDepth && char === "{") sawCandidate = true;
        if (depth === 0 && char === "[") rootArray = true;
        if (char === "{" && (depth === 0 || (rootArray && depth === 1))) {
          keyDepth = depth + 1;
          expectKey = true;
          key = null;
        }
        depth++;
      } else if (char === "}" || char === "]") {
        if (depth === candidateDepth) candidateDepth = undefined;
        if (nestedResponse && depth === keyDepth) {
          nestedResponse = false;
          keyDepth--;
        }
        depth--;
        if (captured !== null && depth === capturedDepth) {
          if (!oversized) {
            try { recorder.observe({ usageMetadata: JSON.parse(captured) }); } catch { /* Invalid counters are not usage. */ }
          }
          captured = null;
        }
        if (!depth) { complete = true; rootArray = false; expectKey = false; expectValue = false; }
      } else if (depth === keyDepth && char === ":") {
        expectValue = true;
      } else if (depth === keyDepth && char === ",") {
        expectKey = true;
        expectValue = false;
        key = null;
      }
    }
  }
  observe.complete = () => (sawCandidate || envelope) && complete && !inString && depth === 0;
  observe.hasCandidate = () => sawCandidate;
  return observe;
}

function observeGeminiNativeBody(response, recorder, request, attemptController, isSse, accountLoad, onSuccess) {
  const reader = response.body.getReader();
  accountLoad.until(reader.closed);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const observeJson = createGeminiNativeJsonObserver(recorder);
  let prefix = "";
  let dataLine = false;
  let ignoredLine = false;
  let finished = false;
  let bytes = 0;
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
  let completion;
  const finish = (status, reason, cancelUpstream = false) => {
    if (completion) return completion;
    finished = true;
    cleanup();
    if (cancelUpstream) {
      attemptController.abort(reason);
      // A transport cleanup acknowledgment can hang after a disconnect.
      try { void reader.cancel(reason).catch(() => {}); } catch { /* Already closed. */ }
    }
    reader.releaseLock();
    completion = (async () => {
      await recorder.persist(status, !isSse && observeJson.hasCandidate());
      if (status === "success" && !recorder.failed() && !request.signal?.aborted) await onSuccess();
    })();
    return completion;
  };
  const fail = (status, reason) => {
    if (finished) return;
    void finish(status, reason, true).then(
      () => streamController.error(reason),
      error => streamController.error(error),
    ).catch(() => {});
  };
  const onAbort = () => fail("aborted", request.signal.reason || new Error("Client closed request"));
  return new ReadableStream({
    start(controller) {
      streamController = controller;
      request.signal?.addEventListener("abort", onAbort, { once: true });
      if (request.signal?.aborted) onAbort();
    },
    async pull(controller) {
      // Time only active reads, not downstream backpressure.
      const timer = setTimeout(() => fail("error", new Error("Gemini speech body timed out")), STREAM_STALL_TIMEOUT_MS);
      timer.unref?.();
      try {
        const chunk = await reader.read();
        if (finished) return;
        observe(decoder.decode(chunk.value, { stream: !chunk.done }));
        if (recorder.failed()) throw new Error("Gemini speech generation failed");
        if (!chunk.done) {
          bytes += chunk.value.byteLength;
          controller.enqueue(chunk.value);
        } else {
          if (!observeJson.complete() || !completeErrorFraming(response, bytes)) throw new Error("Incomplete Gemini speech body");
          await finish("success");
          controller.close();
        }
      } catch (error) {
        if (!finished) fail(request.signal?.aborted ? "aborted" : "error", error);
        else if (error?.code === "usage_acceptance_failed") controller.error(error);
      } finally {
        clearTimeout(timer);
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

// Only an identified dial failure proves that a paid speech POST did not
// reach the provider. Missing response headers alone do not prove this.
const DIAL_FAILURES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);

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
    response = await awaitProvider(transport.fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": KITSUNE_API_USER_AGENT,
        "x-goog-api-key": credentials.apiKey,
      },
      body,
    }), signal, discardAccountResponse);
    // Never expose a login/error page as native audio or trust its contents
    // as a Google RPC. JSON and SSE have separate response readers below.
    if (response.ok && /^text\/html(?:\s*;|$)/i.test(response.headers.get("content-type"))) {
      discardAccountResponse(response);
      return { status: 502, message: "Invalid upstream response" };
    }
    let value;
    if (nativeJson && response.ok) {
      const bytes = await readMediaBody(response, { signal, timeoutMs, maxBytes: GEMINI_JSON_LIMITS[action] });
      if (!completeErrorFraming(response, bytes.byteLength)) throw new Error("Incomplete Gemini response");
      value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    }
    return { response, value, attemptController };
  } catch (error) {
    const code = error?.cause?.code || error?.code || error?.cause?.name || error?.name;
    const timedOut = attemptController.signal.aborted || code === "media_body_timeout" || code === "ETIMEDOUT"
      || code === "UND_ERR_HEADERS_TIMEOUT" || code === "HeadersTimeoutError" || code === "UND_ERR_CONNECT_TIMEOUT";
    const dialFailed = !response && !attemptController.signal.aborted && !isAccountRoutingFailure(error) && DIAL_FAILURES.has(code);
    const message = timedOut ? "Upstream request timed out"
      : response ? "Invalid upstream response"
        : code === UPSTREAM_DELIVERY_UNCONFIRMED ? "The upstream may have accepted this request. Delivery could not be confirmed."
          : publicMessage("upstream_failed");
    return { status: timedOut ? 504 : 502, message: dialFailed ? `${message} (${code})` : message, dialFailed };
  } finally {
    clearTimeout(timeout);
  }
}

function speechResponse(response, recorder, request, attemptController, accountLoad, credentials, modelId) {
  const isSse = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() === "text/event-stream";
  const body = observeGeminiNativeBody(response, recorder, request, attemptController, isSse, accountLoad,
    () => clearNativeError(credentials, modelId));
  return new Response(body, { headers: corsHeadersFrom(response) });
}

function observeNativeSnapshots(recorder, value) {
  if (!recorder) return;
  const body = value?.data && typeof value.data === "object" ? value.data : value;
  if (Array.isArray(body)) {
    // Only frames belonging to one failed attempt are cumulative snapshots.
    if (googleErrorAccounting(body).uncertain) return;
    for (const frame of body) {
      const source = frame.data ?? frame;
      recorder.observe(source);
      if (source.response) recorder.observe(source.response);
    }
  } else {
    recorder.observe(body);
    if (body?.response) recorder.observe(body.response);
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
        if (completeBody && (Array.isArray(value) || Array.isArray(value?.data)) && Buffer.byteLength(text) < MAX_UPSTREAM_ERROR_BYTES) {
          observeNativeSnapshots(recorder, value);
        }
      } catch { /* Non-JSON diagnostics use the shared fallback. */ }
      return null;
    },
  }, (evidence, { complete, uncertain }) => {
    completeBody = complete && !uncertain && !signal.aborted;
    if (completeBody) observeNativeSnapshots(recorder, evidence);
  }, { signal });
  return { ...diagnostics, rpcStatus: rpcStatus ?? diagnostics.type, status: response.status };
}

async function nativePolicy(signal) {
  try { return await awaitProvider(getDisabledModels(), signal); }
  catch { return null; }
}

const forwardAdmittedGeminiNativeRequest = withAccountLoad(async (accountLoad, request, body, modelId, action, kind, apiKey) => {
  if (!modelId) return nativeError(400, "Invalid model");
  if (!kind) return nativeError(404, publicMessage("provider_unsupported_modality"));
  const nativeJson = GEMINI_JSON_METHODS.includes(action);
  const retirement = getRetiredModelResponse("gemini", modelId, kind);
  if (retirement) return retirement;

  const payload = prepareGeminiJson(body, modelId, action);
  if (!payload) return nativeError(400, "Invalid request body or model mismatch for the selected action");
  const disabled = await nativePolicy(request.signal);
  if (request.signal.aborted) return cancelled();
  if (!disabled) return nativeError(503, publicMessage("all_accounts_unavailable"));
  if (geminiModelDisabled(disabled, modelId)) return nativeError(403, publicMessage("model_disabled"));

  const excludeConnectionIds = new Set();
  const upstreamUrl = buildGeminiNativeUrl(request.url, modelId, action, nativeJson);
  const requiredConnectionId = request.headers.get("x-connection-id");
  let bodyText;
  try { bodyText = JSON.stringify(payload); }
  catch { return nativeError(400, "Invalid request body"); }
  let lastStatus;
  while (true) {
    if (request.signal?.aborted) return cancelled();
    const credentials = await awaitProvider(getProviderCredentials("gemini", excludeConnectionIds, modelId, {
      accountLoad, service: kind, signal: request.signal, requiredConnectionId,
    }), request.signal);
    if (request.signal?.aborted) return cancelled();
    if (!credentials || credentials.allRateLimited || excludeConnectionIds.has(credentials.connectionId)) {
      const status = lastStatus || (Number(credentials?.lastErrorCode) === 429 ? 429 : 503);
      return nativeError(status, publicMessage("no_credentials"), { retryAt: Date.parse(credentials?.retryAfter) });
    }

    // A skipped reservation has made no request. Re-select only before
    // dispatch; a unary action must never be replayed under another identity.
    const fence = credentials._healthWriteFence;
    if (fence && !await awaitProvider(revalidateAccountAdmission(credentials, credentials, modelId), request.signal)) {
      excludeConnectionIds.add(credentials.connectionId);
      continue;
    }
    if (request.signal.aborted) return cancelled();
    const account = fence?.connection ?? credentials._connection ?? credentials;
    // Selection can wait on quota or pool I/O. The connection fence covers
    // grant and route changes, not the independently stored disabled table.
    const current = await nativePolicy(request.signal);
    if (request.signal.aborted) return cancelled();
    if (!current) return nativeError(503, publicMessage("all_accounts_unavailable"));
    if (geminiModelDisabled(current, modelId)) return nativeError(403, publicMessage("model_disabled"));
    if (!admitsNativeAction(account, modelId, kind, current) || credentials.apiKey !== account.apiKey
        || (account.id ?? account.connectionId) !== credentials.connectionId
        || (requiredConnectionId && requiredConnectionId !== credentials.connectionId)) {
      excludeConnectionIds.add(credentials.connectionId);
      continue;
    }

    // A tokenizer's totalTokens is a measurement of the supplied prompt, not
    // incurred inference. Embeddings use only provider-reported counters.
    const recorder = action === COUNT_TOKENS ? null : createGeminiNativeUsageRecorder(request, credentials, modelId, nativeJson, apiKey);
    const result = await fetchNativeResponse(request, credentials, upstreamUrl, bodyText, action, nativeJson);
    const { response, value, attemptController } = result;
    if (request.signal?.aborted && !(nativeJson && response?.ok)) {
      discardAccountResponse(response);
      return cancelled();
    }
    if (!response) {
      const { status, message, dialFailed } = result;
      const failure = dialFailed && await markNativeFailure(credentials, modelId, status, message);
      if (request.signal?.aborted) return cancelled();
      if (!nativeJson && !requiredConnectionId && failure?.shouldFallback) {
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
      if (!response.body || response.status !== 200 || response.headers.has("content-range")) {
        discardAccountResponse(response);
        return nativeError(502, "Invalid upstream response", { noRetry: true });
      }
      return speechResponse(response, recorder, request, attemptController, accountLoad, credentials, modelId);
    }

    let failure;
    if (response.ok) {
      observeNativeSnapshots(recorder, value);
      const inBand = extractResponseError(value, "gemini");
      if (inBand) {
        failure = { ...inBand.error, status: inBand.status, rpcStatus: inBand.error.status,
          requestScoped: inBand.requestScoped || inBand.error.requestScoped };
        if (inBand.status === 429 || inBand.status === 503) {
          failure.resetsAtMs ??= extractResetsAtMs(response, null);
        }
      } else if (response.status !== 200 || !validGeminiJsonResponse(value, action, payload)) {
        failure = { status: 502, message: "Invalid upstream response", requestScoped: true };
      }
    } else {
      failure = await readHttpFailure(response, recorder, request.signal);
    }

    try { await recorder?.persist(request.signal?.aborted ? "aborted" : failure ? "error" : "success", !failure); }
    catch { return accountingFailure(); }
    if (request.signal?.aborted) return cancelled();
    if (!failure) {
      await clearNativeError(credentials, modelId);
      if (request.signal?.aborted) return cancelled();
      return Response.json(value, { headers: { "Access-Control-Allow-Origin": "*" } });
    }

    const { status, rpcStatus, resetsAtMs } = failure;
    const secret = credentials.apiKey;
    const message = typeof failure.message === "string" ? failure.message.replaceAll(secret, "[REDACTED]") : publicMessage("upstream_failed");
    const denied = (status === 401 || status === 403) && !failure.googleQuota;
    const requestScoped = denied || failure.requestScoped || (action === COUNT_TOKENS && status === 501)
      || (status < 500 && status !== 429 && !failure.googleQuota);
    const noRetry = requestScoped || failure.noReplay || retryVetoed(response) || hasExplicitVeto(value)
      || (Array.isArray(value) && value.some(hasExplicitVeto)) || recorder?.measured();
    const availability = !requestScoped && await markNativeFailure(credentials, modelId, status, message, resetsAtMs);
    if (request.signal?.aborted) return cancelled();
    if (!nativeJson && !requiredConnectionId && !noRetry && availability?.shouldFallback) {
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
