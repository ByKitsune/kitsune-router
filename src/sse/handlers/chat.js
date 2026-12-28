import { getAttemptBudget } from "open-sse/services/attemptBudget.js";
import { excludedTokenSavers } from "@/shared/utils/comboTokenSavers.js";
import { withAccountLoad } from "../services/accountLoad.js";
import { requiresOfficialAgent, officialAgentResponse } from "open-sse/services/antigravityAccess.js";
import "open-sse/index.js";

import {
  getProviderCredentials,
  revalidateAccountAdmission,
  markAccountUnavailable,
  clearAccountError,
  extractApiKey,
  isValidApiKey,
} from "../services/auth.js";
import { captureCodexEntitlementContext } from "../services/codexEntitlementScope.js";
import { handleAntigravityQuotaError, clearAntigravityStrikes } from "../services/antigravityQuota.js";
import { getSettings, isApiKeyRequired, getProviderConnectionById } from "@/lib/localDb";
import { recordProviderAccessFailure } from "../services/providerAccessState.js";
import { ACCESS_DECISION, providerAccessDetails } from "open-sse/services/providerAccess.js";
import { getDisabledByProvider } from "@/lib/disabledModelsDb";
import { createDisabledModelMatcher, disabledModelProviderKeys } from "@/shared/utils/disabledModels.js";
import { getModelInfo, getComboModels, resolveModelCapabilities } from "../services/model.js";
import { getOpenCodeFreeCooldown, recordOpenCodeFreeCooldown } from "../services/opencodeFreeCooldown.js";
import { OPENCODE_QUOTA } from "open-sse/utils/opencodeQuota.js";
import { CLAUDE_SHARED_QUOTA } from "open-sse/utils/anthropicRateLimits.js";
import { handleChatCore, createChatRoutingFailure } from "open-sse/handlers/chatCore.js";
import { DEFAULT_HEADROOM_URL } from "@/lib/headroom/detect";
import { getTransform as getPxpipeTransform } from "@/lib/pxpipe/loader.js";
import { appendPxpipeEvent } from "@/lib/pxpipe/events.js";
import { createClaudeAccessError, createErrorResult, errorResponse, modelRetiredResponse, unavailableResponse } from "open-sse/utils/error.js";
import { recordClaudeAccessFailure } from "../services/claudeConnectionState.js";
import { MIXED_COOLDOWN_MESSAGE, OPENCODE_FREE_COOLDOWN_MESSAGE, OPENCODE_QUOTA_CODES, OPENCODE_QUOTA_PROVIDERS, UPSTREAM_ACCOUNT_POLICY_DENIED } from "open-sse/config/errorConfig.js";
import { handleComboChat, handleFusionChat, detectRequiredCapabilities, mediaCompatibleModels } from "open-sse/services/combo.js";
import { COMPACTION_UNSUPPORTED, compactionParameter, supportsCompactEndpoint } from "open-sse/services/compact.js";
import { classifyAvailabilityError } from "open-sse/services/accountFallback.js";
import { augmentModelsWithCapacityAdapter, withCapacityAdapterStripping, getActiveAdapterStrategy, getCapacityAdapterModels } from "open-sse/services/capacityAdapter.js";
import { handleBypassRequest } from "open-sse/utils/bypassHandler.js";
import { findClaudeToolAddition, isGoKimiDeferredToolRoute } from "open-sse/translator/index.js";
import { HTTP_STATUS, TOKEN_SAVER_HEADER, poolRecoveryWaitLimit } from "open-sse/config/runtimeConfig.js";
import { getDbImportGeneration } from "@/lib/db/helpers/importGeneration.js";
import { correlateResponse, withPoolDeadline } from "../utils/requestCorrelation.js";
import { detectFormatByEndpoint, FORMATS } from "open-sse/translator/formats.js";
import { detectFormat } from "open-sse/services/provider.js";
import { getModelUpstreamId, getModelType, PROVIDER_ID_TO_ALIAS } from "open-sse/config/providerModels.js";
import { isModelRetired } from "open-sse/providers/modelLifecycle.js";
import { isRetiredMiMoChannel } from "open-sse/config/mimoFree.js";
import { extractThinking, stripThinkingSuffix } from "open-sse/translator/concerns/thinkingUnified.js";
import { resolveAffinityKey } from "open-sse/utils/sessionManager.js";
import * as log from "../utils/logger.js";
import { updateProviderCredentials, checkAndRefreshToken } from "../services/tokenRefresh.js";
import { getAccountRoutingPolicy, isAccountRoutingFailure } from "open-sse/utils/accountTransport.js";
import { verifyGoogleAccess, blockGoogleAccess, clearGoogleModelBackoff } from "open-sse/services/projectId.js";
import { stripModelContextMarker } from "open-sse/utils/modelMarkers.js";
import { redactAccount, redactAccountName } from "@/shared/utils/accountRedaction.js";
import { publicMessage, publicRequestId, redactClientDiagnostic } from "open-sse/utils/clientErrors.js";
import { requestLogContext } from "open-sse/utils/requestLogContext.js";
import { logRequestFailure } from "../utils/requestFailure.js";
import { consume, rateLimitKey, rateLimitHeaders, rateLimitedResponse } from "@/lib/rateLimit/v1Limiter.js";
import { getClientIp } from "@/lib/auth/loginLimiter.js";
import { readRequestJson, RequestBodyError } from "@/shared/utils/requestJson.js";
import { startRequestPhase } from "open-sse/utils/requestTiming.js";
import { isShuttingDown } from "@/lib/shutdownLifecycle.js";

// Routing names are operator data. Never derive them from an upstream response,
// a request header, an account ID or a credential. Only the selected leaf owns
// its labels, even when multiple Fusion seats resolve concurrently.
const CONTEXT_HEADER = "x-kitsune-router-context-window";
const ROUTE_HEADERS = ["x-kitsune-router-provider", "x-kitsune-router-model", "x-kitsune-router-combo", "x-kitsune-router-attempts", CONTEXT_HEADER];

function addRouteLabels(headers, route) {
  const exposed = [];
  const labels = [route.provider, route.model, route.combo];
  for (const [index, label] of labels.entries()) {
    if (typeof label !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.:+/()[\]-]{0,255}$/.test(label)
      || label.includes("//") || redactClientDiagnostic(label) !== label) continue;
    headers.set(ROUTE_HEADERS[index], label);
    exposed.push(ROUTE_HEADERS[index]);
  }
  if (Number.isSafeInteger(route.contextWindow) && route.contextWindow > 0) {
    headers.set(CONTEXT_HEADER, String(route.contextWindow));
    exposed.push(CONTEXT_HEADER);
  }
  exposed.push(ROUTE_HEADERS[3]);
  headers.append("access-control-expose-headers", exposed.join(", "));
}

// Attach the advisory x-ratelimit-* headers to a response.
//
// Takes the limiter result explicitly rather than reading module state, so it is
// pure and testable. Copies into a new Response instead of mutating: the body
// may be a live SSE ReadableStream, and constructing a Response around the same
// stream preserves it (no buffering, no re-read).
function withRateLimitHeaders(response, limitInfo, route = null) {
  if (!(response instanceof Response) || response.bodyUsed) return response;
  if (!limitInfo && !route && !ROUTE_HEADERS.some(name => response.headers.has(name))) return response;
  try {
    const headers = new Headers(response.headers);
    for (const name of ROUTE_HEADERS) headers.delete(name);
    if (route && response.ok) addRouteLabels(headers, route);
    if (limitInfo) for (const [k, v] of Object.entries(rateLimitHeaders(limitInfo))) headers.set(k, v);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch {
    // Never let advisory headers break a response.
    return response;
  }
}

function freeCooldownResponse(cooldown, rateLimit, trace) {
  trace.openCodeThrottled = true;
  log.debug("QUOTA", "OpenCode Free: active local cooldown; skipped upstream dispatch");
  const { response } = createErrorResult(429, OPENCODE_FREE_COOLDOWN_MESSAGE, cooldown.resetsAtMs, { code: OPENCODE_QUOTA_CODES.free });
  return withRateLimitHeaders(response, rateLimit);
}

function logGoogleDenial(connectionId, access) {
  const until = access?.resetsAtMs;
  const scope = access?.state === "model_backoff" ? "upstream_403"
    : access?.accountPolicyDenied ? UPSTREAM_ACCOUNT_POLICY_DENIED
      : access?.httpStatus === 429 ? "rate_limited" : "access_unverified";
  log.warn("AUTH", `Google dispatch blocked for acc_${redactAccount(connectionId)}`, {
    reason: scope, status: access?.httpStatus || 503,
    ...(Number.isFinite(until) && until > Date.now() && until <= 8.64e15 && { until: new Date(until).toISOString() }),
  });
}

function isRetiredChatModel(provider, model) {
  if (isRetiredMiMoChannel(provider)) return true;
  const now = Date.now();
  // Chat can also dispatch registered image generators to GenerateContent.
  if (isModelRetired(provider, model, now, "image")) {
    const modelType = getModelType(PROVIDER_ID_TO_ALIAS[provider] || provider, model);
    if (modelType === "image" || modelType === "imageGen") return true;
  }
  return isModelRetired(provider, model, now, "llm");
}

// A shortcut runs before model selection. Resolve only shortcut-shaped Claude
// requests carrying additions so saved aliases, combos, and eligible capacity
// adapters cannot hide a Go Kimi validation error. Ordinary shortcuts retain
// their existing fast path, and unrelated models retain their shortcut result.
async function shortcutMaySelectGoKimi(modelStr, body, settings, signal) {
  if (typeof modelStr !== "string") return false;
  const required = detectRequiredCapabilities(body);
  const pool = getCapacityAdapterModels(settings, required);
  const pending = [{ model: modelStr, root: true, allowAdapter: true }];
  const visited = new Set();
  while (pending.length && !signal?.aborted) {
    const { model, root, allowAdapter = false } = pending.pop();
    if (typeof model !== "string" || visited.has(model)) continue;
    visited.add(model);
    const combo = await getComboModels(model);
    if (signal?.aborted) return false;
    const base = combo || [model];
    const comboOptions = settings.comboStrategies?.[model];
    const fusion = !!combo && (comboOptions?.fallbackStrategy || settings.comboStrategy || "fallback") === "fusion";
    let candidates = base;
    if (fusion) {
      // Mirror fusion's input-modality panel filter. If it leaves one panel
      // member, the configured judge is not called at all.
      const media = [...required].filter(cap => ["vision", "pdf", "audioInput", "videoInput"].includes(cap));
      if (media.length) {
        const caps = await resolveModelCapabilities([...base, ...pool], required);
        if (signal?.aborted) return false;
        const capable = base.filter(candidate => media.every(cap => caps.get(candidate)?.[cap] === true));
        if (capable.length) candidates = capable;
      }
    }
    // Fusion uses its original panel, not the augmented capacity-adapter list.
    if (!fusion && allowAdapter && pool.length && (root || combo)) {
      const caps = await resolveModelCapabilities([...base, ...pool], required);
      if (signal?.aborted) return false;
      candidates = augmentModelsWithCapacityAdapter(base, required, settings, caps);
    }
    if (combo) {
      pending.push(...candidates.map(candidate => ({ model: candidate, root: false, allowAdapter: allowAdapter && fusion })));
      // A multi-member fusion can select a separately configured judge that is
      // not in the panel; it receives the original conversation and tools.
      if (fusion && candidates.length > 1 && typeof comboOptions?.judgeModel === "string" && comboOptions.judgeModel.trim()) {
        pending.push({ model: comboOptions.judgeModel.trim(), root: false, allowAdapter });
      }
      continue;
    }
    for (const candidate of candidates) {
      if (candidate !== model) pending.push({ model: candidate, root: false });
    }
    const resolved = await getModelInfo(model);
    if (signal?.aborted) return false;
    if (isGoKimiDeferredToolRoute(resolved.provider, resolved.model)) return true;
  }
  return false;
}

const MAX_SHORTCUT_MODELS = 256;

async function shortcutModelsAreRetired(modelStr, body, settings, signal) {
  const required = detectRequiredCapabilities(body);
  const adapterModels = getCapacityAdapterModels(settings, required);
  const visiting = new Set();
  const retired = new Set();
  let visitedCount = 0;

  async function visit(candidate, root = false, allowAdapter = true) {
    if (signal?.aborted || typeof candidate !== "string" || visiting.has(candidate) || visitedCount >= MAX_SHORTCUT_MODELS) return false;
    visitedCount++;
    if (retired.has(candidate)) return true;
    visiting.add(candidate);
    try {
      const combo = await getComboModels(candidate);
      if (signal?.aborted) return false;
      if (!combo) {
        const { provider, model } = await getModelInfo(candidate);
        if (signal?.aborted || !isRetiredChatModel(provider, model)) return false;
      }

      const strategy = settings.comboStrategies?.[candidate]?.fallbackStrategy || settings.comboStrategy;
      let candidates = combo || [candidate];
      if (!Array.isArray(candidates) || candidates.length > MAX_SHORTCUT_MODELS ||
          candidates.some(member => typeof member !== "string" || !member.trim())) return false;
      if (allowAdapter && adapterModels.length && (root || combo) && !(combo && strategy === "fusion")) {
        if (candidates.length + adapterModels.length > MAX_SHORTCUT_MODELS) return false;
        const capabilities = await resolveModelCapabilities([...candidates, ...adapterModels], required);
        if (signal?.aborted) return false;
        candidates = augmentModelsWithCapacityAdapter(candidates, required, settings, capabilities);
      }
      for (const member of candidates) {
        if (!combo && member === candidate) continue;
        if (!await visit(member, false, allowAdapter && !!combo && strategy === "fusion")) return false;
      }
      retired.add(candidate);
      return true;
    } finally {
      visiting.delete(candidate);
    }
  }

  return visit(modelStr, true);
}

// Stop waiting on shortcut validation as soon as the caller leaves. Observe
// a late lookup through the race so it cannot become an unhandled rejection.
async function waitForShortcutLookup(lookup, signal) {
  if (!signal) return lookup();
  if (signal.aborted) return null;
  let onAbort;
  const aborted = new Promise(resolve => {
    onAbort = () => resolve(null);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    if (signal.aborted) return null;
    return await Promise.race([lookup(), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Handle chat completion request
 * Supports: OpenAI, Claude, Gemini, OpenAI Responses API formats
 * Format detection and translation handled by translator
 * options are trusted internal route controls, never client query parameters.
 */
export async function handleChat(request, clientRawRequest = null, serverRequestId, options = {}) {
  const requestId = publicRequestId(serverRequestId);
  return requestLogContext.run({ requestId }, handleCorrelatedChat, request, clientRawRequest, requestId, options);
}

async function handleCorrelatedChat(request, clientRawRequest, serverRequestId, options) {
  const correlationContext = { sourceFormat: null, attempts: 0, exposeRoutes: process.env.KITSUNE_ROUTER_ROUTE_HEADERS === "1" };
  try {
    try {
      const endpointPath = clientRawRequest?.endpoint || (request?.url ? new URL(request.url).pathname : "");
      correlationContext.sourceFormat = detectFormatByEndpoint(endpointPath);
    } catch { /* preserve the existing request validation path */ }
    const response = await handleChatInternal(request, clientRawRequest, serverRequestId, options, correlationContext);
    // Count all admitted panel calls, including seats started after an early
    // surviving answer. Never count executor-internal transport retries twice.
    if (correlationContext.exposeRoutes && correlationContext.attempts && response?.ok) {
      response.headers.set("x-kitsune-router-attempts", String(correlationContext.attempts));
    }
    // OpenCode CLI retries even a generic 429. Stop the SDK only after
    // independent combo routes have had their chance. The inbound gateway
    // limiter and other providers can use the same public error code.
    if (response?.status === 429 && correlationContext.openCodeThrottled) {
      response.headers.set("x-should-retry", "false");
    }
    return correlateResponse(response, serverRequestId, correlationContext.sourceFormat);
  } catch (error) {
    logRequestFailure("CHAT", serverRequestId, error);
    return correlateResponse(errorResponse(HTTP_STATUS.SERVER_ERROR, "Chat request failed"), serverRequestId, correlationContext.sourceFormat);
  }
}

async function handleChatInternal(request, clientRawRequest = null, serverRequestId, options = {}, correlationContext = null) {
  if (isShuttingDown()) return errorResponse(HTTP_STATUS.SERVICE_UNAVAILABLE, "Service is restarting", { code: "service_draining" });
  if (request?.signal?.aborted) {
    return errorResponse(499, "Client Closed Request", { code: "client_aborted" });
  }
  // Authenticate and rate-limit before reading or decompressing any body.
  // Keep auth error semantics and auth -> limiter -> routing order unchanged.
  // Log API key (masked)
  const authHeader = request.headers.get("Authorization");
  const admission = options.admission;
  const apiKey = admission ? admission.apiKey : extractApiKey(request);
  if (authHeader && apiKey) {
    const masked = log.maskKey(apiKey);
    log.debug("AUTH", `API Key: ${masked}`);
  } else {
    log.debug("AUTH", "No API key provided (local mode)");
  }

  let settings = admission?.settings;
  if (!admission) {
    const authenticationDone = startRequestPhase("authentication");
    try {
      settings = await getSettings();
      if (isApiKeyRequired(settings)) {
        if (!apiKey) {
          log.warn("AUTH", "Missing API key (requireApiKey=true)");
          return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
        }
        const valid = await isValidApiKey(apiKey);
        if (!valid) {
          log.warn("AUTH", "Invalid API key (requireApiKey=true)");
          return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
        }
      }
    } finally { authenticationDone(); }
  }

  // Inbound rate limit, after authentication so the bucket is attributable.
  // Keyed by the API key (many clients share one NAT); an unauthenticated
  // request falls back to the peer address so a missing key cannot become an
  // unmetered path. Counters are hashed, bounded and in-memory — see
  // src/lib/rateLimit/v1Limiter.js for the reasoning and the tunables.
  const rateLimit = admission?.rateLimit ?? consume(apiKey ? rateLimitKey(apiKey) : `ip:${getClientIp(request)}`);
  if (!rateLimit.allowed) {
    log.warn("RATELIMIT", `429 for ${apiKey ? log.maskKey(apiKey) : "unauthenticated"} (limit ${rateLimit.limit}/min)`);
    return rateLimitedResponse(rateLimit, { "Access-Control-Allow-Origin": "*" });
  }

  let body;
  const decodingDone = startRequestPhase("request_decode");
  try {
    body = admission ? admission.body : await readRequestJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new RequestBodyError(HTTP_STATUS.BAD_REQUEST, "JSON body must be an object", "bad_request");
    }
    if (options.prepareBody) body = options.prepareBody(body);
    // Compact shares the original request's auth, rate bucket, decoder and
    // signal. Apply its internal marker only after bounded JSON validation.
    if (options.compact === true) body = { ...body, _compact: true };
    else if (Object.hasOwn(body, "_compact")) {
      throw new RequestBodyError(400, "Use /v1/responses/compact instead of a private routing parameter.", "unsupported_parameter", "_compact");
    }
  } catch (error) {
    if (error instanceof RequestBodyError) {
      log.warn("CHAT", error.message);
      return withRateLimitHeaders(errorResponse(error.status, error.message, {
        type: error.type, code: error.code, param: error.param,
      }), rateLimit);
    }
    log.warn("CHAT", "Invalid JSON body");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid JSON body");
  } finally { decodingDone(); }

  // Build clientRawRequest for logging (if not provided)
  if (!clientRawRequest) {
    const url = new URL(request.url);
    clientRawRequest = {
      endpoint: url.pathname,
      body,
      headers: Object.fromEntries(request.headers.entries()),
      serverRequestId
    };
  } else {
    clientRawRequest = { ...clientRawRequest, serverRequestId };
  }
  // Per OpenAI Chat Completions API spec, stream defaults to false (#4122)
  const endpointPath = clientRawRequest?.endpoint || (request?.url ? new URL(request.url).pathname : "");
  const sourceFormat = detectFormatByEndpoint(endpointPath, body);
  // chatCore detects non-standard endpoint bodies after replacing model with
  // provider/model. Mirror that shape without changing routing or the body.
  try { correlationContext.sourceFormat = sourceFormat || detectFormat({ ...body, model: `/${body.model ?? ""}` }); }
  catch { /* a malformed body must not change existing routing/error behavior */ }
  // Keep the decoded source for route-specific validation even if a capacity
  // adapter later compacts or reorders a private per-attempt copy.
  const requestContext = { settings, sourceFormat, sourceBody: body, trace: correlationContext,
    compactionParam: compactionParameter(body, correlationContext.sourceFormat), requiredConnectionId: options.requiredConnectionId };
  if (endpointPath.includes("/chat/completions") && body.stream === undefined) {
    body = { ...body, stream: false };
    if (clientRawRequest?.body) clientRawRequest.body = { ...clientRawRequest.body, stream: false };
  }

  let modelStr = body.model;
  if (modelStr != null && typeof modelStr !== "string") {
    return withRateLimitHeaders(errorResponse(HTTP_STATUS.BAD_REQUEST, "Model must be a string", { param: "model" }), rateLimit);
  }
  // Claude Code 1M-context beta appends "[1m]" to model name (e.g. "claude-opus-5[1m]")
  // while the capability rides in anthropic-beta header. Strip the marker for routing
  // so combo lookup and provider/model parsing succeed. See decolua/9router#3690.
  const { model: cleanModel, contextMarker } = stripModelContextMarker(modelStr);
  if (contextMarker) {
    log.debug("CHAT", `Stripped [${contextMarker}] marker: "${modelStr}" -> "${cleanModel}"`);
    modelStr = cleanModel;
    body = { ...body, model: cleanModel };
  }

  // Request summary is emitted as the unified "▶" line in chatCore (has fmt/thinking/account)

  if (!modelStr?.trim()) {
    log.warn("CHAT", "Missing model");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing model");
  }

  // An in-process account probe must not invoke a combo, a fallback adapter
  // or a different account. A client pin remains a soft preference only.
  if (requestContext.requiredConnectionId) {
    if (!modelStr.includes("/")) return errorResponse(400, "A model probe requires a provider-qualified model");
    return handleSingleModelChat(body, modelStr, clientRawRequest, request, apiKey, rateLimit, requestContext);
  }

  // Bypass naming/warmup requests before combo rotation to avoid wasting rotation slots
  const userAgent = request?.headers?.get("user-agent") || "";
  const bypassResponse = requestContext.compactionParam ? null : handleBypassRequest(body, modelStr, userAgent, !!settings.ccFilterNaming);
  if (bypassResponse) {
    const signal = request?.signal || null;
    const mayNeedAdmission = (sourceFormat || correlationContext?.sourceFormat) === FORMATS.CLAUDE && findClaudeToolAddition(body);
    const deferBypass = mayNeedAdmission && await waitForShortcutLookup(() => shortcutMaySelectGoKimi(modelStr, body, settings, signal), signal);
    if (signal?.aborted) return withRateLimitHeaders(errorResponse(499, "Client Closed Request"), rateLimit);
    if (!deferBypass) {
      const retired = await waitForShortcutLookup(() => shortcutModelsAreRetired(modelStr, body, settings, signal), signal);
      if (signal?.aborted) return withRateLimitHeaders(errorResponse(499, "Client Closed Request"), rateLimit);
      if (retired) return withRateLimitHeaders(modelRetiredResponse(), rateLimit);
      return bypassResponse.response || bypassResponse;
    }
  }

  if (settings.comboTokenSaverRules?.length) requestContext.comboIds = new Map();
  const comboModels = await getComboModels(modelStr, requestContext.comboIds);
  const required = detectRequiredCapabilities(body);
  if (!comboModels && !getCapacityAdapterModels(settings, required).length) {
    return handleSingleModelChat(body, modelStr, clientRawRequest, request, apiKey, rateLimit, requestContext);
  }
  return dispatchChatCombo(body, modelStr, comboModels || [modelStr], {
    clientRawRequest, request, apiKey, rateLimit, requestContext,
    ancestors: [], deferred: null, allowAdapter: true, solo: !comboModels,
  }, required);
}

// Both top-level and nested combos use the same dispatch rules. A media-aware
// parent can hold a child's incompatible fallback seats until every sibling
// that can keep the original inputs has had a chance (9router #6212, #6213).
async function dispatchChatCombo(body, name, members, scope, required = detectRequiredCapabilities(body)) {
  const { clientRawRequest, request, apiKey, rateLimit, requestContext, ancestors, deferred, allowAdapter, solo } = scope;
  if (ancestors.length >= 24 || ancestors.includes(name)) {
    const blocked = errorResponse(400, "Invalid recursive combo or excessive nesting");
    blocked.headers.set("x-should-retry", "false");
    return withRateLimitHeaders(blocked, rateLimit);
  }

  const path = solo ? ancestors : [...ancestors, name];
  const { settings } = requestContext;
  const config = settings.comboStrategies?.[name];
  const strategy = solo ? getActiveAdapterStrategy(required, settings) : config?.fallbackStrategy || settings.comboStrategy || "fallback";
  const fusion = strategy === "fusion";
  // A panel fans out one operation and appends a judge turn after the
  // trigger. Neither its synthesized prompt nor its answer is compact state.
  if (fusion && requestContext.compactionParam) {
    return withRateLimitHeaders(errorResponse(400, COMPACTION_UNSUPPORTED,
      { code: "unsupported_parameter", param: requestContext.compactionParam }), rateLimit);
  }
  // A non-Fusion parent has already checked its whole tree and inserted
  // the global pool if needed. Never reinsert it on each failed branch.
  const checkAdapter = allowAdapter && !fusion;
  const pool = checkAdapter ? getCapacityAdapterModels(settings, required) : [];
  const modelCapabilities = required.size
    ? await resolveModelCapabilities([...members, ...pool], required, {
      requestFacts: requestContext.routeFacts ??= new Map(), ancestors: path,
    }) : null;
  const candidates = checkAdapter
    ? augmentModelsWithCapacityAdapter(members, required, settings, modelCapabilities) : members;
  if (solo && candidates.length === 1) {
    return handleSingleModelChat(body, name, clientRawRequest, request, apiKey, rateLimit, requestContext);
  }
  const eligible = mediaCompatibleModels(candidates, required, modelCapabilities);
  const compatible = new Set(eligible);
  const postpone = deferred && eligible.length > 0 && eligible.length < candidates.length;
  const models = postpone ? eligible : candidates;
  const options = { body, models, modelCapabilities, requiredCapabilities: required, log, signal: request?.signal || null, comboName: name };
  if (solo) log.info("CHAT", `Capacity adapter for [${[...required].join(",")}] on "${name}" → trying ${models.join(", ")}`);
  else log.info("CHAT", `Combo "${name}" with ${models.length} models (strategy: ${strategy})`);

  // Parallel panel completions must not reorder deferred branches. Publish
  // one queue per seat, in panel order, when the panel has settled.
  const seats = fusion && deferred ? [] : null;
  try {
    if (fusion) {
      return await handleFusionChat({
        ...options,
        panelSlots: scope.panelSlots,
        handleSingleModel: (b, id, isPanel, attemptSignal, panelSlots = scope.panelSlots) => {
          const attemptRequest = attemptSignal ? new Request(request.url, {
            method: request.method || "POST", headers: request.headers, signal: attemptSignal,
          }) : request;
          let raw = clientRawRequest;
          if (isPanel && clientRawRequest) {
            const { tools, tool_choice, ...cleanBody } = clientRawRequest.body || {};
            raw = { ...clientRawRequest, body: cleanBody };
          }
          const child = seats && (isPanel || !seats.length) ? { ...deferred, attempts: [] } : null;
          if (child) seats.push(child.attempts);
          return handleSingleModelChat(b, id, raw, attemptRequest, apiKey, rateLimit, requestContext, {
            ancestors: path, deferred: child, allowAdapter, panelSlots,
          });
        },
        judgeModel: config?.judgeModel,
        tuning: config?.fusionTuning,
      });
    }

    const collect = !deferred && eligible.length > 1 && eligible.some(id => !id.includes("/"));
    const queue = collect ? { attempts: [], clientRawRequest, request, panelSlots: scope.panelSlots } : deferred;
    // A shorter replacement transcript must come from the compact operation
    // itself, never from dropping the middle of its input to fit an adapter.
    const adapterAdded = requestContext.compactionParam || candidates === members ? [] : candidates.filter(id => !members.includes(id));
    return await handleComboChat({
      ...options,
      deferredAttempts: collect ? queue.attempts : null,
      panelSeat: scope.panelSlots !== undefined,
      handleSingleModel: withCapacityAdapterStripping(
        (b, id) => handleSingleModelChat(b, id, clientRawRequest, request, apiKey, rateLimit, requestContext, {
          ancestors: path, deferred: compatible.has(id) ? queue : null, allowAdapter: false, panelSlots: scope.panelSlots,
        }),
        adapterAdded, modelCapabilities
      ),
      comboStrategy: strategy,
      comboStickyLimit: solo ? 1 : settings.comboStickyRoundRobinLimit,
    });
  } finally {
    if (seats) {
      for (const attempts of seats) deferred.attempts.push(...attempts);
    }
    if (postpone) {
      const remaining = candidates.filter(id => !compatible.has(id));
      // Resume from the original caller, never from a cancelled panel signal
      // or a panel body stripped of the client's tools.
      deferred.attempts.push({
        model: name,
        run: b => dispatchChatCombo(b, name, remaining, {
          ...scope, request: deferred.request, clientRawRequest: deferred.clientRawRequest,
          deferred: null, allowAdapter: false, panelSlots: deferred.panelSlots,
        }),
      });
    }
  }
}

async function checkModelAccess(provider, model, modelStr, signal) {
  try {
    const routePrefix = modelStr.includes("/") ? modelStr.slice(0, modelStr.indexOf("/")) : null;
    const [key, ...aliases] = disabledModelProviderKeys(provider, routePrefix);
    const disabled = await getDisabledByProvider(key, aliases);
    if (createDisabledModelMatcher(provider, disabled)(model)) {
      log.warn("CHAT", `Model ${provider}/${model} is disabled by configuration`);
      return errorResponse(HTTP_STATUS.FORBIDDEN, publicMessage("model_disabled"));
    }
  } catch {
    log.warn("CHAT", "Unable to read the disabled-model policy");
    return errorResponse(HTTP_STATUS.SERVICE_UNAVAILABLE, publicMessage("all_accounts_unavailable"));
  }
  if (signal?.aborted) return errorResponse(499, "Client Closed Request");
  // Only a reviewed runtime retirement, not a catalog omission, authorizes
  // the model-scoped 410. Never rotate an account to repair a retired model.
  if (isRetiredChatModel(provider, model)) {
    log.warn("CHAT", `Retired model requested: ${provider}/${model}`);
    return modelRetiredResponse();
  }
  return null;
}

// Only registration and routing facts survive a streaming handoff. Closures
// created in handleSingleModelChat would also retain the decoded request,
// auth envelope and combo history until the client finished reading.
function observeAccountAttempt({ provider, model, credentials, refreshedCredentials, proxyOptions, access, signal, entitlementContext }) {
  const accessFence = () => refreshedCredentials._writeFence && { ...refreshedCredentials._writeFence, signal };
  const denyGoogleAccess = access && (async (code, policyReason) => {
    if (signal?.aborted) return;
    const hold = blockGoogleAccess(credentials.connectionId, refreshedCredentials.accessToken, provider, proxyOptions, {
      access, wireModel: access.wireModel, projectId: refreshedCredentials.projectId, code, policyReason,
    });
    if (hold) logGoogleDenial(credentials.connectionId, hold);
    // The database verifies the registration separately. A cache revision
    // may expire while a long stream is still returning policy evidence.
    if (code === UPSTREAM_ACCOUNT_POLICY_DENIED && policyReason) {
      await recordProviderAccessFailure(credentials.connectionId, policyReason, accessFence());
    }
  });

  // A sibling request can establish a free-tier limit during translation or
  // overload backoff. Recheck before authorizing a new send.
  let newFreeCooldown;
  const checkAdmission = provider === "opencode" || credentials._healthWriteFence ? async () => {
    if (provider === "opencode") {
      newFreeCooldown = await getOpenCodeFreeCooldown();
      if (newFreeCooldown) return false;
    }
    return !credentials._healthWriteFence || revalidateAccountAdmission(credentials, refreshedCredentials, model);
  } : null;
  return {
    checkAdmission, accessFence, denyGoogleAccess,
    get entitlementContext() { return entitlementContext; },
    get freeCooldown() { return newFreeCooldown; },
    onCredentialsRefreshed: async (newCreds) => {
      const committed = await updateProviderCredentials(credentials.connectionId, {
        ...newCreds,
        existingProviderSpecificData: refreshedCredentials.providerSpecificData,
        testStatus: "active"
      }, { expected: refreshedCredentials._writeFence });
      if (!committed) {
        throw Object.assign(new Error("Selected credentials changed during refresh"), { code: "STALE_CONNECTION_WRITE" });
      }
      if (refreshedCredentials._writeFence) {
        const latest = await getProviderConnectionById(credentials.connectionId);
        if (!latest || (newCreds.accessToken && latest.accessToken !== newCreds.accessToken)
          || (newCreds.refreshToken && latest.refreshToken !== newCreds.refreshToken)) {
          throw Object.assign(new Error("Selected credentials changed after refresh"), { code: "STALE_CONNECTION_WRITE" });
        }
        Object.defineProperty(refreshedCredentials, "_writeFence", { value: latest._writeFence, configurable: true });
      }
      // Admission compares the committed proof, never the private dispatch
      // copy (which also contains the current client's session and headers).
      for (const field of ["accessToken", "refreshToken", "idToken", "projectId"]) {
        if (newCreds[field]) refreshedCredentials[field] = newCreds[field];
      }
      if (checkAdmission && !await checkAdmission()) {
        throw Object.assign(new Error("Selected credentials changed after refresh"), { code: "STALE_CONNECTION_WRITE" });
      }
      entitlementContext = captureCodexEntitlementContext(provider, refreshedCredentials, signal, entitlementContext);
    },
    // A mid-stream provider rejection affects future calls only. Never replay this turn.
    onStreamFailed: async ({ error: streamError = "upstream stream failed", status, errorCode, resetsAtMs, claudeAccessFailure, providerAccessFailure }) => {
      if (provider === "opencode" && status === 429 && errorCode === OPENCODE_QUOTA_CODES.free) {
        if (!signal?.aborted) await recordOpenCodeFreeCooldown(resetsAtMs);
        return;
      }
      if (access && status === 403) {
        await denyGoogleAccess(errorCode, providerAccessFailure);
        return;
      }
      if (providerAccessFailure) {
        await recordProviderAccessFailure(credentials.connectionId, providerAccessFailure, accessFence());
        return;
      }
      if (provider === "claude" && claudeAccessFailure) {
        await recordClaudeAccessFailure(credentials.connectionId, claudeAccessFailure, accessFence());
        return;
      }
      log.warn("FALLBACK", `⇄ ACC:${redactAccountName(credentials.connectionName, credentials.connectionId)} mid-stream failure (${status}) — marking unavailable`);
      await markAccountUnavailable(
        credentials.connectionId,
        status || 502,
        errorCode ? { message: streamError, code: errorCode } : streamError,
        provider,
        model,
        resetsAtMs,
        entitlementContext,
        credentials._healthWriteFence
      );
    },
    onRequestSuccess: async ({ completedStream } = {}) => {
      if (access) clearGoogleModelBackoff(access);
      const clearResult = completedStream
        ? await clearAccountError(credentials.connectionId, credentials, model, entitlementContext, { preserveNewerHealth: true })
        : await clearAccountError(credentials.connectionId, credentials, model, entitlementContext);
      // Antigravity: success resets "consecutive" strike counter so a future
      // 429-burst must re-accumulate 3 strikes from scratch. Also clears any
      // synthesized 15m block (but keeps a real upstream 0% block intact).
      if (provider === "antigravity" && clearResult !== false) {
        try {
          clearAntigravityStrikes(credentials.connectionId, model, credentials._healthWriteFence);
        } catch {
          // never let quota bookkeeping crash a successful response
        }
      }
    }
  };
}

// A recovery wait is only allowed before the first dispatch. Keep the
// provider mutex free, bound the retained request population and never
// select a credential on the strength of a timer alone.
let waitingForRecovery = 0;
const MAX_RECOVERY_WAITERS = 64;
function waitForRecovery(ms, signal) {
  waitingForRecovery++;
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      waitingForRecovery--;
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * Handle single model chat request
 */
const handleSingleModelChat = withAccountLoad(async (accountLoad, body, modelStr, clientRawRequest = null, request = null, apiKey = null, rateLimit = null, requestContext = null, comboScope = {}) => {
  const settings = requestContext?.settings || await getSettings();
  const sourceFormat = requestContext?.sourceFormat || (request?.url ? detectFormatByEndpoint(new URL(request.url).pathname, body) : null);
  // Optional account pinning, same opt-in header as the image/video endpoints:
  // `x-connection-id: <providerConnection id>` (9router #4718). Falls back to
  // the normal account strategy when the header is absent or the id is
  // unknown/unavailable — getProviderCredentials only honors ids that are in
  // the resolved provider's active, unexcluded, unlocked selectable set, so a
  // pinned id can never select a cross-provider account.
  const { requiredConnectionId, trace } = requestContext;
  const preferredConnectionId = requiredConnectionId || request?.headers?.get("x-connection-id") || null;
  const modelResolutionDone = startRequestPhase("model_resolution");
  let modelInfo;
  try { modelInfo = await getModelInfo(modelStr); }
  finally { modelResolutionDone(); }
  if (request?.signal?.aborted) return withRateLimitHeaders(errorResponse(499, "Client Closed Request"), rateLimit);

  // If provider is null, this might be a combo name - check and handle
  if (!modelInfo.provider) {
    const comboModels = await getComboModels(modelStr, requestContext.comboIds);
    if (comboModels) {
      return dispatchChatCombo(body, modelStr, comboModels, {
        clientRawRequest, request, apiKey, rateLimit, requestContext,
        ancestors: [], deferred: null, allowAdapter: false, ...comboScope,
      });
    }
    log.warn("CHAT", "Invalid model format", { model: modelStr });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");
  }

  const { provider, model } = modelInfo;
  if (requiresOfficialAgent(provider)) return withRateLimitHeaders(officialAgentResponse(), rateLimit);
  if (typeof model !== "string" || !model.trim()) {
    return withRateLimitHeaders(errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format", { param: "model" }), rateLimit);
  }

  const unavailable = await checkModelAccess(provider, model, modelStr, request?.signal);
  if (unavailable) return withRateLimitHeaders(unavailable, rateLimit);
  // These routes cannot use native compact state. In particular, don't
  // perform an OAuth project check for a turn that cannot be represented.
  if (requestContext.compactionParam && !supportsCompactEndpoint(provider) &&
      (body._compact === true || provider === "antigravity" || provider === "gemini-cli")) {
    return withRateLimitHeaders(errorResponse(400, COMPACTION_UNSUPPORTED,
      { code: "unsupported_parameter", param: requestContext.compactionParam }), rateLimit);
  }

  // Extract userAgent from request
  const userAgent = request?.headers?.get("user-agent") || "";

  // The other strategies do not use a session key. Do not walk long histories
  // or generate random identifiers for unbound requests on the hot path.
  const strategy = settings.providerStrategies?.[provider]?.fallbackStrategy || settings.fallbackStrategy;
  const sessionKey = strategy === "session-sticky" ? resolveAffinityKey(clientRawRequest?.headers, body, provider) : "";
  const providerServiceTier = settings.providerServiceTier?.[provider]?.mode || null;
  const tierRequest = provider === "codex" || provider === "openai" ? { body, mode: providerServiceTier } : null;

  // Selection, quota gating and the access check must agree on the wire alias.
  const googleOAuth = provider === "antigravity" || provider === "gemini-cli";
  const mode = settings.providerThinking?.[provider]?.mode;
  const thinkingIntent = googleOAuth
    ? extractThinking(body, sourceFormat) || (mode && mode !== "auto" ? extractThinking({ reasoning_effort: mode }) : null)
    : null;
  const excluded = excludedTokenSavers(settings.comboTokenSaverRules, comboScope.ancestors, requestContext.comboIds);
  const pxpipeEnabled = !!settings.pxpipeEnabled && !excluded?.has("pxpipe") &&
    clientRawRequest?.headers?.[TOKEN_SAVER_HEADER]?.toLowerCase() !== "off";

  // Try with available accounts (fallback on errors)
  const excludeConnectionIds = new Set();
  // Accounts already granted one immediate retry for a sporadic 5xx.
  const retriedConnectionIds = new Set();
  let pendingRetry = null;
  let waitedForRecovery = false;
  let lastStatus = null;
  // Keep the engine's structured diagnostics, not raw upstream bodies.
  let lastResponse = null;
  let earliestQuota = null;
  let lastTimedQuota = false;
  let lastServiceTierDenial = null;
  let consecutiveSameErrors = 0;
  const MAX_CONSECUTIVE_SAME_ERRORS = 3;
  const attemptBudget = getAttemptBudget(requestContext ?? { settings }, provider, model, comboScope.ancestors);
  const exhausted = () => {
    log.warn("FALLBACK", "Account attempt budget exhausted", { provider, reason: attemptBudget.expired() ? "window" : "attempts" });
    return withRateLimitHeaders(errorResponse(503, "Account attempt budget exhausted", { code: "attempt_budget_exhausted" }), rateLimit);
  };

  while (true) {
    if (request?.signal?.aborted) {
      log.warn("CHAT", "Client aborted before upstream connection");
      return errorResponse(499, "Client Closed Request");
    }

    // Aliases and nested combos share this request's first upstream refusal.
    const throttles = requestContext?.openCodeThrottles;
    const observed = throttles?.get(provider) || throttles?.get(`${provider}/${stripThinkingSuffix(model)}`);
    if (observed) {
      const { response } = createErrorResult(429, observed.error, observed.resetsAtMs, observed.diagnostics);
      return withRateLimitHeaders(response, rateLimit);
    }

    const freeCooldown = provider === "opencode" ? await getOpenCodeFreeCooldown() : null;
    if (freeCooldown) return freeCooldownResponse(freeCooldown, rateLimit, trace);

    if (attemptBudget && (attemptBudget.expired() || (!pendingRetry && attemptBudget.atLimit()))) return exhausted();
    const selectionDone = startRequestPhase("provider_selection");
    const retry = pendingRetry;
    pendingRetry = null;
    let credentials;
    try {
      credentials = await getProviderCredentials(provider, excludeConnectionIds, model, {
        accountLoad, sessionKey, preferredConnectionId, retryConnectionId: retry?.connectionId, signal: request?.signal,
        service: "llm", surfaceClaudeAccessFailure: true, tierRequest, ...(thinkingIntent && { thinkingIntent }),
        ...(requiredConnectionId && { requiredConnectionId, probeOnly: true }),
      });
    } finally { selectionDone(); }
    if (request?.signal?.aborted) return withRateLimitHeaders(errorResponse(499, "Client Closed Request"), rateLimit);
    if (provider === "claude" && credentials?.claudeAccessFailure) {
      return withRateLimitHeaders(createClaudeAccessError(credentials.claudeAccessFailure).response, rateLimit);
    }

    // All accounts unavailable
    if (!credentials || credentials.allRateLimited || credentials.serviceTierError) {
      if (retry?.response) return withRateLimitHeaders(retry.response, rateLimit);
      // Locally known tier ineligibility is not quota exhaustion. If no
      // eligible account was attempted, retain the actionable tier error.
      if (lastServiceTierDenial && !lastResponse) return withRateLimitHeaders(lastServiceTierDenial, rateLimit);
      if (credentials?.serviceTierError && !lastResponse) {
        const error = credentials.serviceTierError;
        return withRateLimitHeaders(errorResponse(400, error.message, error), rateLimit);
      }
      // An actionable upstream failure still wins. For a timed quota
      // rejection, however, the last account's wait is not the pool's wait.
      const deadline = credentials?.retryAfter ? Date.parse(credentials.retryAfter) : null;
      if (lastResponse && !(lastTimedQuota && credentials?.allRateLimited && deadline > Date.now())) {
        return withRateLimitHeaders(lastResponse, rateLimit);
      }
      if (credentials?.allRateLimited) {
        if (credentials.canAwaitOpening && !waitedForRecovery && !trace.attempts && !excludeConnectionIds.size &&
            !requiredConnectionId && !comboScope.ancestors?.length && waitingForRecovery < MAX_RECOVERY_WAITERS) {
          const waitMs = deadline - Date.now();
          if (waitMs > 0 && waitMs <= poolRecoveryWaitLimit() && !attemptBudget?.expired(waitMs)) {
            waitedForRecovery = true;
            const generation = getDbImportGeneration();
            await waitForRecovery(waitMs, request?.signal);
            if (request?.signal?.aborted) return withRateLimitHeaders(errorResponse(499, "Client Closed Request"), rateLimit);
            if (isShuttingDown() || generation !== getDbImportGeneration()) {
              return withRateLimitHeaders(createErrorResult(503, "Routing state changed while waiting for recovery", null,
                { code: "routing_state_changed", noReplay: true }).response, rateLimit);
            }
            if (attemptBudget?.expired()) return exhausted();
            const blocked = await checkModelAccess(provider, model, modelStr, request?.signal);
            if (blocked) return withRateLimitHeaders(blocked, rateLimit);
            continue;
          }
        }
        const status = Number(credentials.lastErrorCode) === 429
          ? HTTP_STATUS.RATE_LIMITED : HTTP_STATUS.SERVICE_UNAVAILABLE;
        if (status === 429 && OPENCODE_QUOTA_PROVIDERS.has(provider)) trace.openCodeThrottled = true;
        log.warn("CHAT", `[${provider}/${model}] Pool unavailable (${status}, ${credentials.retryAfterHuman || "no known deadline"})`);
        // Keep a fresh diagnostic (including official rate headers) only
        // for the opening it describes. Never quote a cached account error.
        const matching = status === 429 && earliestQuota?.until === deadline;
        const response = withRateLimitHeaders(matching ? earliestQuota.response : unavailableResponse(
          status,
          credentials.mixedCooldown ? MIXED_COOLDOWN_MESSAGE : publicMessage("all_accounts_unavailable"),
          credentials.retryAfter,
          credentials.retryAfterHuman,
        ), rateLimit);
        const usageLimit = credentials.usageLimitResetMs === deadline && deadline > 0;
        return usageLimit || (matching && sourceFormat === FORMATS.CLAUDE)
          ? withPoolDeadline(response, deadline, usageLimit) : response;
      }
      if (excludeConnectionIds.size === 0) {
        // Full detail stays in the operator log; the client gets a neutral message
        // that does not name the upstream provider (see clientErrors.js).
        log.warn("AUTH", `No active credentials for provider: ${provider}`);
        return errorResponse(HTTP_STATUS.SERVICE_UNAVAILABLE, publicMessage("no_credentials"));
      }
      log.warn("CHAT", "No more accounts available", { provider });
      return errorResponse(
        lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE,
        publicMessage("all_accounts_unavailable"),
      );
    }

    if (requiredConnectionId && credentials.connectionId !== requiredConnectionId) {
      return withRateLimitHeaders(errorResponse(409, "The selected connection is unavailable"), rateLimit);
    }

    if (attemptBudget) {
      // Another parallel combo seat may have claimed the last slot while
      // selection was awaiting I/O. Only a real same-account retry is free.
      if (attemptBudget.expired()) return exhausted();
      if (!retry || retry.connectionId !== credentials.connectionId) {
        if (attemptBudget.atLimit()) return exhausted();
        attemptBudget.admit();
      }
    }
    // Account selection shown in the unified "▶" line (acc:...)
    const proxyOptions = getAccountRoutingPolicy(credentials);
    let entitlementContext = captureCodexEntitlementContext(provider, credentials, request?.signal);
    let refreshedCredentials;
    try {
      refreshedCredentials = credentials.id === "noauth" ? credentials : await checkAndRefreshToken(provider, credentials, { signal: request?.signal || null, proxyOptions });
    } catch (error) {
      if (request?.signal?.aborted) return withRateLimitHeaders(errorResponse(499, "Client Closed Request"), rateLimit);
      if (provider === "claude" && error?.claudeAccessFailure) {
        return withRateLimitHeaders(createClaudeAccessError(error.claudeAccessFailure).response, rateLimit);
      }
      const denied = providerAccessDetails(error?.providerAccessFailure, provider);
      if (denied) return withRateLimitHeaders(createErrorResult(denied.status, denied.message, null, denied).response, rateLimit);
      if (isAccountRoutingFailure(error) || error?.code === "ACCOUNT_REDIRECT_REFUSED") {
        const failure = createChatRoutingFailure(error);
        log.warn("PROXY", failure.error);
        return withRateLimitHeaders(failure.response, rateLimit);
      }
      if (error?.code !== "STALE_CONNECTION_WRITE") throw error;
      excludeConnectionIds.add(credentials.connectionId);
      continue;
    }
    if (request?.signal?.aborted) return withRateLimitHeaders(errorResponse(499, "Client Closed Request"), rateLimit);
    if (attemptBudget?.expired()) return exhausted();
    entitlementContext = captureCodexEntitlementContext(provider, refreshedCredentials, request?.signal, entitlementContext);

    let verifiedGoogleModel;
    let access;
    // A saved project alone does not prove that this token is entitled to it.
    // No inference, provisioning, fallback or identity switching on a failed check.
    if (googleOAuth) {
      try {
        const wireModel = stripThinkingSuffix(getModelUpstreamId(PROVIDER_ID_TO_ALIAS[provider] || provider, model, thinkingIntent));
        access = await verifyGoogleAccess({
          wireModel,
          provider, model, proxyOptions, connectionId: credentials.connectionId,
          googleAccount: refreshedCredentials._writeFence?.connection ?? refreshedCredentials,
          accessToken: refreshedCredentials.accessToken, projectId: refreshedCredentials.projectId,
          signal: request?.signal, policy: settings.providerStrategies?.[provider],
        });
      } catch (error) {
        if (request?.signal?.aborted) return withRateLimitHeaders(errorResponse(499, "Client Closed Request"), rateLimit);
        if (isAccountRoutingFailure(error) || error?.code === "ACCOUNT_REDIRECT_REFUSED") {
          return withRateLimitHeaders(createChatRoutingFailure(error).response, rateLimit);
        }
      }
      if (!access?.eligible) {
        if (request?.signal?.aborted) return withRateLimitHeaders(errorResponse(499, "Client Closed Request"), rateLimit);
        logGoogleDenial(credentials.connectionId, access);
        if (access?.accountPolicyDenied) {
          const fence = refreshedCredentials._writeFence;
          await recordProviderAccessFailure(credentials.connectionId, access.reason, fence && { ...fence, signal: request?.signal });
        }
        const retryAfterSec = access?.resetsAtMs > Date.now() ? (access.resetsAtMs - Date.now()) / 1000 : null;
        const blocked = errorResponse(access?.httpStatus || 503,
          access?.httpStatus === 429 ? "Usage limit reached. Please wait for the provider reset."
            : "Google account access, tier or project could not be verified. Check the account with the provider before retrying.",
          access?.accountPolicyDenied ? { code: UPSTREAM_ACCOUNT_POLICY_DENIED } : {}, retryAfterSec);
        blocked.headers.set("x-should-retry", "false");
        return withRateLimitHeaders(blocked, rateLimit);
      }
      verifiedGoogleModel = access.wireModel;
      const pid = access.projectId;
      if (!refreshedCredentials.projectId && pid) {
        refreshedCredentials.projectId = pid;
        const committed = await updateProviderCredentials(credentials.connectionId, { projectId: pid }, {
          expected: refreshedCredentials._writeFence,
        });
        if (!committed && refreshedCredentials._writeFence) {
          excludeConnectionIds.add(credentials.connectionId);
          continue;
        }
        if (refreshedCredentials._writeFence) {
          const latest = await getProviderConnectionById(credentials.connectionId);
          if (!latest || latest.projectId !== pid || latest.accessToken !== refreshedCredentials.accessToken) {
            excludeConnectionIds.add(credentials.connectionId);
            continue;
          }
          Object.defineProperty(refreshedCredentials, "_writeFence", { value: latest._writeFence, configurable: true });
        }
      }
    }

    const health = observeAccountAttempt({ provider, model, credentials, refreshedCredentials,
      proxyOptions, access, signal: request?.signal, entitlementContext });
    const { checkAdmission, accessFence, denyGoogleAccess } = health;

    // Keep feature defaults consistent with the authenticated request snapshot.
    const chatSettings = settings;
    const providerThinking = (chatSettings.providerThinking || {})[provider] || null;
    const pxpipeTransform = pxpipeEnabled ? await getPxpipeTransform() : null;
    if (request?.signal?.aborted) return withRateLimitHeaders(errorResponse(499, "Client Closed Request"), rateLimit);
    if (attemptBudget?.expired()) return exhausted();
    const attempt = ++trace.attempts;
    const context = { requestId: clientRawRequest.serverRequestId, attempt, comboPath: comboScope.ancestors };
    const result = await requestLogContext.run(context, handleChatCore, {
      attemptBudget, checkAdmission,
      onStreamOpen: accountLoad.detach,
      body: { ...body, model: `${provider}/${model}` },
      modelInfo: { provider, model, ...(verifiedGoogleModel ? { verifiedGoogleModel } : {}) },
      credentials: refreshedCredentials,
      proxyOptions,
      log,
      clientRawRequest,
      connectionId: credentials.connectionId,
      userAgent,
      apiKey,
      ccFilterNaming: !!chatSettings.ccFilterNaming,
      rtkEnabled: !!chatSettings.rtkEnabled && !excluded?.has("rtk"),
      headroomEnabled: !!chatSettings.headroomEnabled && !excluded?.has("headroom"),
      headroomUrl: chatSettings.headroomUrl || DEFAULT_HEADROOM_URL,
      // This endpoint is server-controlled. Inbound prompts and headers must
      // never select a network policy or redirect the compressor.
      headroomTrustedLocal: true,
      headroomCompressUserMessages: !!chatSettings.headroomCompressUserMessages,
      headroomTimeoutMs: chatSettings.headroomTimeoutMs,
      cavemanEnabled: !!chatSettings.cavemanEnabled && !excluded?.has("caveman"),
      cavemanLevel: chatSettings.cavemanLevel || "full",
      ponytailEnabled: !!chatSettings.ponytailEnabled && !excluded?.has("ponytail"),
      ponytailLevel: chatSettings.ponytailLevel || "full",
      pxpipeEnabled,
      pxpipeMinChars: chatSettings.pxpipeMinChars,
      pxpipeTimeoutMs: chatSettings.pxpipeTimeoutMs,
      pxpipeTransform,
      onPxpipeEvent: appendPxpipeEvent,
      sourceBody: requestContext?.sourceBody,
      compactionParam: requestContext.compactionParam,
      providerThinking,
      providerServiceTier,
      clientSignal: request?.signal || null,
      sourceFormatOverride: sourceFormat,
      onCredentialsRefreshed: health.onCredentialsRefreshed,
      onStreamFailed: health.onStreamFailed,
      onRequestSuccess: health.onRequestSuccess,
    });
    entitlementContext = health.entitlementContext;
    const newFreeCooldown = health.freeCooldown;

    // A combo may already have returned 499 while this attempt finishes its
    // accounting. Keep a privacy-safe operator signal if acceptance failed.
    if (request?.signal?.aborted && result.diagnostics?.code === "usage_acceptance_failed") {
      log.error("CHAT", "Durable usage acceptance failed after client cancellation");
    }
    if (newFreeCooldown && result.credentialsSuperseded && !request?.signal?.aborted) {
      return freeCooldownResponse(newFreeCooldown, rateLimit, trace);
    }
    if (result.staleAdmission) {
      if (requiredConnectionId) return withRateLimitHeaders(errorResponse(409, "The selected connection changed"), rateLimit);
      excludeConnectionIds.add(credentials.connectionId);
      continue;
    }
    if (result.localRoutingFailure === true) return withRateLimitHeaders(result.response, rateLimit);
    if (result.success) return withRateLimitHeaders(result.response, rateLimit, trace.exposeRoutes ? {
      provider: Object.hasOwn(PROVIDER_ID_TO_ALIAS, provider) ? PROVIDER_ID_TO_ALIAS[provider] : refreshedCredentials.providerSpecificData?.prefix,
      model,
      combo: comboScope.ancestors?.[0],
      contextWindow: result.contextWindow,
    } : null);
    if (provider === "claude" && result.diagnostics?.claudeAccessFailure) {
      await recordClaudeAccessFailure(credentials.connectionId, result.diagnostics.claudeAccessFailure, accessFence());
      return withRateLimitHeaders(result.response, rateLimit);
    }
    const restriction = result.diagnostics?.[ACCESS_DECISION];
    if (restriction && !(googleOAuth && result.status === 403)) {
      if (!request?.signal?.aborted && !result.credentialsSuperseded) {
        await recordProviderAccessFailure(credentials.connectionId, restriction, accessFence());
      }
      result.response.headers.set("x-should-retry", "false");
      return withRateLimitHeaders(result.response, rateLimit);
    }
    if ((googleOAuth || provider === "gemini") && [401, 403].includes(result.status) && result.response) {
      if (googleOAuth && result.status === 403 && !request?.signal?.aborted && !result.credentialsSuperseded
          && (result.diagnostics?.code === UPSTREAM_ACCOUNT_POLICY_DENIED
            || (!requiredConnectionId && result.diagnostics?.requestScoped !== true))) {
        await denyGoogleAccess(result.diagnostics?.code, restriction);
      }
      result.response.headers.set("x-should-retry", "false");
      return withRateLimitHeaders(result.response, rateLimit);
    }
    const openCodeThrottle = result.status === 429 && OPENCODE_QUOTA_PROVIDERS.has(provider);
    if (openCodeThrottle) trace.openCodeThrottled = true;
    if (requiredConnectionId || result.diagnostics?.requestScoped === true) return withRateLimitHeaders(result.response, rateLimit);
    // Keep the first refusal for aliases and nested combos even if a short
    // deadline expires while another model is running. A later independent
    // request rechecks the actual deadline.
    if (openCodeThrottle && !request?.signal?.aborted && !result.credentialsSuperseded) {
      const quotaCode = result.diagnostics?.[OPENCODE_QUOTA];
      const scope = quotaCode === OPENCODE_QUOTA_CODES.modelBudget ? `${provider}/${stripThinkingSuffix(model)}` : provider;
      const veto = result.response?.headers?.get("x-should-retry") === "false";
      const recorded = requestContext.openCodeThrottles ??= new Map();
      if (!recorded.has(scope)) recorded.set(scope, {
        error: result.error, resetsAtMs: result.resetsAtMs,
        diagnostics: veto ? { ...result.diagnostics, noReplay: true } : result.diagnostics,
      });
      // A replay veto can accompany a verified quota. Remember the reset
      // before returning the original response, including embedded failures.
      if (provider === "opencode" && quotaCode === OPENCODE_QUOTA_CODES.free) {
        await recordOpenCodeFreeCooldown(result.resetsAtMs);
        return withRateLimitHeaders(result.response, rateLimit);
      }
      if (quotaCode && veto) {
        await markAccountUnavailable(credentials.connectionId, result.status, { code: quotaCode, message: result.error },
          provider, model, result.resetsAtMs, entitlementContext, credentials._healthWriteFence);
        return withRateLimitHeaders(result.response, rateLimit);
      }
    }
    if (result.credentialsSuperseded === true || result.response?.headers?.get("x-should-retry") === "false") {
      if (!result.credentialsSuperseded && !request?.signal?.aborted && result.diagnostics?.[CLAUDE_SHARED_QUOTA]) {
        await markAccountUnavailable(credentials.connectionId, result.status, result.diagnostics,
          provider, model, result.resetsAtMs, entitlementContext, credentials._healthWriteFence);
      }
      return withRateLimitHeaders(result.response, rateLimit);
    }

    // Client abort: client disconnected / cancelled. Do not lock account or retry/fallback.
    const isClientAborted = request?.signal?.aborted || result.error === "client_aborted" || Number(result.status) === 499;
    if (isClientAborted) {
      log.warn("CHAT", "Client aborted before upstream completion");
      return withRateLimitHeaders(result.response || errorResponse(499, "Client Closed Request"), rateLimit);
    }
    if (result.accountServiceTierDenied === true) {
      // Skip only this account for this request, keeping the selected tier.
      // No health writes/cooldowns and no generic-error circuit breaker: every
      // selected account can be checked once, including a soft-pinned account.
      lastServiceTierDenial = result.response;
      if (excludeConnectionIds.has(credentials.connectionId)) return withRateLimitHeaders(lastServiceTierDenial, rateLimit);
      excludeConnectionIds.add(credentials.connectionId);
      log.info("SERVICE_TIER", "Selected account does not advertise or permit the requested tier; trying the next account");
      continue;
    }
    // Sporadic upstream 5xx (9router #4277): grant one immediate same-account
    // retry BEFORE locking/fallback. A single flaky 500 (identical request
    // succeeds seconds later) must not poison the account for 30s while fast
    // clients burn all retries on the cached lock error. Bounded: once per
    // account per logical request, 5xx only, never after client abort.
    // A virtual proxy route has no account to retry. Classify its failure before
    // selecting another pool, especially for quota/abuse denials sent as 5xx.
    const errorEvidence = { ...result.diagnostics, message: result.error };
    const availability = classifyAvailabilityError(result.status, result.error, result.diagnostics);
    const retryable5xx = [500, 502, 503, 504].includes(Number(result.status))
      && !availability.kind && !result.resetsAtMs && !result.response?.headers?.get("retry-after")
      && !(credentials.id === "noauth" && credentials.providerSpecificData?.connectionProxyPoolId);
    if (retryable5xx && !result.skipAccountRetry && (!attemptBudget || attemptBudget.canRetry(result.status)) && !retriedConnectionIds.has(credentials.connectionId) && !request?.signal?.aborted) {
      retriedConnectionIds.add(credentials.connectionId);
      pendingRetry = { connectionId: credentials.connectionId, response: result.response };
      log.warn("RETRY", `transient ${result.status} on ACC:${redactAccountName(credentials.connectionName, credentials.connectionId)} — one immediate retry before fallback`);
      continue;
    }

    // An explicit typed deadline can use the scoped model lock directly.
    // Other Antigravity 409/429 errors still use the live quota probe.
    let quotaResetMs = null;
    let resetsAtMs = result.resetsAtMs;
    const hasGoogleQuotaDeadline = result.diagnostics?.googleQuota === true && resetsAtMs > Date.now();
    if (!hasGoogleQuotaDeadline && provider === "antigravity" && (result.status === 409 || result.status === 429)) {
      quotaResetMs = await handleAntigravityQuotaError(
        credentials.connectionId, result.status, model,
        refreshedCredentials.accessToken, credentials.providerSpecificData, credentials._healthWriteFence
      );
      if (request?.signal?.aborted) return withRateLimitHeaders(errorResponse(499, "Client Closed Request"), rateLimit);
      if (quotaResetMs?.accountPolicyDenied === true) {
        const blocked = errorResponse(403, "Account authorization or verification is required.", { code: UPSTREAM_ACCOUNT_POLICY_DENIED });
        return withRateLimitHeaders(blocked, rateLimit);
      }
      if (quotaResetMs) resetsAtMs = quotaResetMs;
    }
    if (resetsAtMs > Date.now() && [429, 503].includes(Number(result.response?.status))) {
      const headers = new Headers(result.response.headers);
      headers.set("Retry-After", String(Math.max(1, Math.ceil((resetsAtMs - Date.now()) / 1000))));
      result.response = new Response(result.response.body, { status: result.response.status, headers });
    }

    // Exhausted Antigravity model is blocked only in RAM cache until upstream resetAt.
    // Do not persist a modelLock_* for this path.
    const { shouldFallback, entitlementDenial } = provider === "antigravity" && quotaResetMs
      ? { shouldFallback: true }
      : await markAccountUnavailable(credentials.connectionId, result.status, errorEvidence, provider, model, resetsAtMs,
        entitlementContext, credentials._healthWriteFence);

    if (shouldFallback) {
      log.warn("FALLBACK", `⇄ ACC:${redactAccountName(credentials.connectionName, credentials.connectionId)} UNAVAILABLE (${result.status}) → NEXT ACCOUNT`);
      excludeConnectionIds.add(credentials.connectionId);
      
      // Fast-fail circuit breaker: if multiple accounts fail with the exact same systemic error,
      // stop endless retries and return error immediately to save time and sockets.
      if (entitlementDenial) {
        consecutiveSameErrors = 0;
      } else if (lastStatus === result.status && (Number(result.status) === 400 || Number(result.status) === 402 || Number(result.status) === 403 || Number(result.status) >= 500)) {
        consecutiveSameErrors++;
      } else {
        consecutiveSameErrors = 1;
      }
      lastStatus = result.status;
      lastResponse = result.response;
      lastTimedQuota = availability.kind === "quota" && result.response?.status === 429 && resetsAtMs > Date.now();
      if (lastTimedQuota && (!earliestQuota || resetsAtMs < earliestQuota.until)) {
        earliestQuota = { until: resetsAtMs, response: result.response };
      }

      if (consecutiveSameErrors >= MAX_CONSECUTIVE_SAME_ERRORS) {
        log.warn("FALLBACK", `Circuit breaker: fast-failing ${provider}/${model} after ${consecutiveSameErrors} consecutive accounts failed with status ${result.status}`);
        return withRateLimitHeaders(result.response, rateLimit);
      }

      continue;
    }

    return withRateLimitHeaders(result.response, rateLimit);
  }
});
