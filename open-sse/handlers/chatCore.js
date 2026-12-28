import { AttemptWindowExpired, checkAttemptWindow } from "../services/attemptBudget.js";
import { compactionParameter, hasCompactionTrigger, prepareResponsesCompaction } from "../services/compact.js";
import { OPENAI_BLOCK } from "../translator/schema/index.js";
import { compatibleModelApi, detectFormat, getTargetFormat, resolveTransport, isOpenAICompatible, isAnthropicCompatible } from "../services/provider.js";
import { resolveCopilotWire, validateCopilotRequest } from "../services/copilotWire.js";
import { goConversationId, readNativeOpenCodeHeaders } from "../utils/opencodeClientHeaders.js";
import { OPENCODE_QUOTA, openCodeRetryAt } from "../utils/opencodeQuota.js";
import { rejectGoKimiDeferredTools, translateRequest } from "../translator/index.js";
import { claude56Family } from "../translator/concerns/claude56.js";
import { applyThinking, extractThinking, needsClaudeThinkingNormalization, normalizeTurnEffort, parseSuffix, stripThinkingSuffix } from "../translator/concerns/thinkingUnified.js";
import { normalizeOpenAIOutputCap } from "../translator/formats/maxTokens.js";
import { FORMATS, isGoogleFormat } from "../translator/formats.js";
import { bindRequestLogContext } from "../utils/requestLogContext.js";
import { normalizeClaudePassthrough, anchorClaudeCache, clampClaudeOutputTokens, usesCallerClaudeCache } from "../translator/formats/claude.js";
import { hasClaudeToolAllowlist } from "../translator/concerns/claudeToolAllowlist.js";
import { createStreamController } from "../utils/streamHandler.js";
import { createAccountTransport, discardAccountResponse, getAccountRoutingPolicy, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { retryVetoed, UPSTREAM_CAPACITY_ERRORS, UPSTREAM_DELIVERY_UNCONFIRMED, UpstreamHeadersTimeout } from "../config/accountTransport.js";
import { ManagedRelayConfigurationError, unmarkedManagedRelayDenials } from "../config/managedRelay.js";
import { safeRefreshErrorType } from "../utils/oauthDiagnostics.js";
import { refreshWithRetry } from "../services/tokenRefresh.js";
import { getGrantTime } from "../services/tokenRefresh/dedup.js";
import { isPermanentAuthDenial, retryAfterDateMs } from "../services/accountFallback.js";
import { codexQuotaCode, codexQuotaResetAtMs } from "../utils/codexQuota.js";
import { createRequestLogger } from "../utils/requestLogger.js";
import { getModelTargetFormat, getModelSupportedFormats, getModelStrip, getModelUpstreamId, getModelType, PROVIDER_ID_TO_ALIAS } from "../config/providerModels.js";
import { PROVIDERS } from "../config/providers.js";
import { createClaudeAccessError, createErrorResult, parseUpstreamError, formatProviderError, unreadErrorBodyShape } from "../utils/error.js";
import { CLAUDE_SHARED_QUOTA, claudeSubscriptionQuota, exhaustedAnthropicRateLimitReset, preserveAnthropicRateLimitHeaders } from "../utils/anthropicRateLimits.js";
import { HTTP_STATUS, TOKEN_SAVER_HEADER } from "../config/runtimeConfig.js";
import { handleBypassRequest } from "../utils/bypassHandler.js";
import { trackPendingRequest, appendRequestLog, saveRequestDetail } from "@/lib/usageDb.js";
import { getExecutor } from "../executors/index.js";
import { supportsGrokCliReasoningEffort } from "../config/grokCli.js";
import { buildRequestDetail, extractRequestConfig, extractUsageFromResponse } from "./chatCore/requestDetail.js";
import { handleForcedSSEToJson } from "./chatCore/sseToJsonHandler.js";
import { handleNonStreamingResponse } from "./chatCore/nonStreamingHandler.js";
import { handleStreamingResponse, buildOnStreamComplete, acceptUsageRecord } from "./chatCore/streamingHandler.js";
import { detectClientTool, isNativePassthrough } from "../utils/clientDetector.js";
import { dedupeTools } from "../utils/toolDeduper.js";
import { withNativeFunctionNamespaces } from "../utils/toolCompressor.js";
import { injectCaveman } from "../rtk/caveman.js";
import { injectPonytail } from "../rtk/ponytail.js";
import { compressMessages, formatRtkLog } from "../rtk/index.js";
import { compressWithHeadroom, formatHeadroomLog, formatHeadroomSizeLog, isHeadroomPhantomSavings } from "../rtk/headroom.js";
import { compressWithPxpipe } from "../rtk/pxpipe.js";
import { getCapabilitiesForModel, isUnspecifiedReasoning, withDeclaredCapabilities } from "../providers/capabilities.js";
import { getDeclaredModelCaps } from "../providers/declaredCaps.js";
import { stripUnsupportedModalities } from "../translator/concerns/modality.js";
import { prefetchRemoteImages } from "../translator/concerns/prefetch.js";
import { defaultClaudeToolType, shouldDefaultClaudeToolType } from "../translator/concerns/toolCall.js";
import { clientRequestedStreaming } from "./chatCore/streamMode.js";
import { resolveSessionId } from "../utils/sessionManager.js";
import { normalizeToolSchemasForProvider } from "../utils/toolSchemaCompatibility.js";
import { parseTimeMs } from "../services/oauthCredentialManager.js";
import { redactAccountName } from "@/shared/utils/accountRedaction.js";
import { cloneRequestBody } from "../utils/requestBody.js";
import { normalizeGeminiContents, normalizeGeminiToolResultMedia, normalizeGoogleRequestAliases } from "../translator/formats/gemini.js";
import { needsGoogleThinkingNormalization, normalizeGoogleThinkingAliases } from "../translator/concerns/googleThinking.js";
import { isGemini4Model, isGpt63AstraModel } from "../config/models.js";
import { validateSupportedParams } from "../translator/concerns/paramSupport.js";
import { getGeminiServiceTierSelection, getServiceTierAccounting, prepareServiceTierRequest } from "../providers/serviceTiers.js";
import { isResponsesAudioRoute, rejectUnsupportedDocuments, rejectUnsupportedTranslationMedia } from "../translator/concerns/requestMedia.js";
import { hasIncurredUsage } from "../utils/incurredUsage.js";
import { refreshAccessDecision } from "../services/providerAccess.js";
import { getThinkingContext, setThinkingContext } from "../translator/concerns/thinking.js";
import { startRequestPhase } from "../utils/requestTiming.js";
import { IMAGE_PREFETCH_FAILURE, OPENCODE_QUOTA_PROVIDERS, REQUEST_SAFETY_ERROR_CODES, REQUEST_SAFETY_ERROR_MESSAGES, UPSTREAM_ACCOUNT_POLICY_DENIED } from "../config/errorConfig.js";

function localCapacityFailure(error) {
  return error?.code !== UPSTREAM_DELIVERY_UNCONFIRMED &&
    (UPSTREAM_CAPACITY_ERRORS.has(error?.code) || UPSTREAM_CAPACITY_ERRORS.has(error?.cause?.code));
}

function routingFailureMessage(error) {
  if (error instanceof ManagedRelayConfigurationError) return error.publicMessage;
  if (localCapacityFailure(error)) return "The router is at capacity. Please try again shortly.";
  return error?.code === UPSTREAM_DELIVERY_UNCONFIRMED
    ? "The upstream may have accepted this request. Delivery could not be confirmed."
    : "Account routing configuration failed";
}

function attemptWindowFailure() {
  return { ...createErrorResult(HTTP_STATUS.SERVICE_UNAVAILABLE, "Account attempt budget exhausted", null, {
    code: "attempt_budget_exhausted",
  }), localRoutingFailure: true };
}

export function createChatRoutingFailure(error) {
  const uncertain = error?.code === UPSTREAM_DELIVERY_UNCONFIRMED;
  const busy = localCapacityFailure(error);
  const message = routingFailureMessage(error);
  const result = createErrorResult(busy ? HTTP_STATUS.SERVICE_UNAVAILABLE : HTTP_STATUS.BAD_GATEWAY,
    uncertain || busy || error instanceof ManagedRelayConfigurationError ? message : `${message}; contact the administrator`,
    undefined, { code: uncertain ? "upstream_delivery_unconfirmed" : busy ? "upstream_capacity_unavailable" : "routing_configuration_error" });
  result.response.headers.set("x-should-retry", "false");
  return { ...result, localRoutingFailure: true };
}


/**
 * Core chat handler - shared between SSE and Worker
 * @param {object} options.body - Request body
 * @param {object} options.modelInfo - { provider, model }
 * @param {object} options.credentials - Provider credentials
 * @param {string} options.sourceFormatOverride - Override detected source format (e.g. "openai-responses")
 */
/**
 * Remove translator-internal continuity fields from the outbound upstream
 * body. The Responses→Chat request translator stashes reasoning
 * `encrypted_content` on assistant messages so a later openai→responses
 * round-trip can restore the store=false continuity blob; that stash must
 * never reach an upstream provider. Chat-native proxies reject the unknown
 * assistant-message field and answer every turn with a literal "400" body
 * (observed with multi-turn Codex sessions via OpenAI-compatible nodes).
 */
export function stripContinuityFields(body) {
  if (!body || !Array.isArray(body.messages)) return body;
  for (const msg of body.messages) {
    if (msg && typeof msg === "object") {
      delete msg.encrypted_content;
      delete msg.reasoning_encrypted_content;
    }
  }
  return body;
}

function requestParameterError(error) {
  if (error?.code === IMAGE_PREFETCH_FAILURE.code) {
    return createErrorResult(HTTP_STATUS.BAD_REQUEST, IMAGE_PREFETCH_FAILURE.message, undefined, {
      type: "invalid_request_error", code: error.code, param: error.param,
    });
  }
  if (!REQUEST_SAFETY_ERROR_CODES.has(error?.code) && !["invalid_thinking_budget", "invalid_output_budget", "unsupported_parameter", "invalid_service_tier", "unsupported_service_tier"].includes(error?.code)) return null;
  return createErrorResult(HTTP_STATUS.BAD_REQUEST, REQUEST_SAFETY_ERROR_MESSAGES[error.code] || error.message, undefined, {
    type: "invalid_request_error", code: error.code, param: error.param,
  });
}

// Go asks clients to identify themselves. Keep a specific caller identity
// unchanged; generic SDK/default agents fall back to the registry's truthful
// router identity. Go can route native calls by their caller-supplied session.
function goCallerUserAgent(clientRawRequest, userAgent) {
  const headers = clientRawRequest?.headers;
  const key = headers && typeof headers.get !== "function"
    ? Object.keys(headers).find(name => name.toLowerCase() === "user-agent") : null;
  const raw = userAgent || (typeof headers?.get === "function" ? headers.get("user-agent") : key ? headers[key] : null);
  if (typeof raw !== "string" || raw.length > 512 || /[^\x20-\x7e]/.test(raw)) return null;
  const value = raw.trim();
  if (!value || /^(?:node(?:-fetch)?|undici|curl|wget|python-(?:requests|httpx)|httpx|axios|go-http-client|okhttp|openai\/(?:js|python)|openai-(?:node|python)|anthropic\/(?:js|python)|anthropic-(?:sdk|node|python))(?:\/|\s|$)/i.test(value)) return null;
  return value;
}

function openCodeTransportWithCaller(provider, targetTransport, targetFormat, clientRawRequest, userAgent, body, connectionId, apiKey) {
  if (provider !== "opencode-go" && provider !== "opencode-zen") return targetTransport;
  const caller = goCallerUserAgent(clientRawRequest, userAgent);
  const native = caller && readNativeOpenCodeHeaders(clientRawRequest?.headers);
  const isNative = native && native["user-agent"] === caller;
  if (provider === "opencode-zen" && !isNative) return targetTransport;
  const session = isNative ? native["x-opencode-session"]
    : goConversationId(clientRawRequest?.headers, clientRawRequest?.body ?? body, connectionId, apiKey);
  if (!caller && !session) return targetTransport;
  const config = PROVIDERS[provider];
  const transport = targetTransport || { ...config, format: targetFormat };
  const headerKey = Object.keys(transport.headers || {}).find(name => name.toLowerCase() === "user-agent");
  const configured = headerKey ? transport.headers[headerKey] : null;
  const fallbackKey = Object.keys(config.headers || {}).find(name => name.toLowerCase() === "user-agent");
  if (configured && configured !== config.headers?.[fallbackKey]) return targetTransport;
  const headers = { ...transport.headers };
  if (caller) {
    if (headerKey) delete headers[headerKey];
    headers["User-Agent"] = caller;
  }
  if (session) headers["x-opencode-session"] = session;
  return { ...transport, headers };
}

function permanentDenialEvidence(status, responseBody, diagnostics) {
  const error = responseBody?.error && typeof responseBody.error === "object" && !Array.isArray(responseBody.error) ? responseBody.error : responseBody;
  const details = error?.details;
  const typedCodes = [error?.code, error?.error_code, diagnostics?.code,
    ...[details, ...(Array.isArray(details) ? details.slice(0, 32) : [])].map(detail => detail?.error_code)];
  if (typedCodes.some(code => typeof code === "string" && /^[a-z][a-z0-9_]{0,127}$/.test(code) && isPermanentAuthDenial(status, code))) return true;
  const message = typeof error?.message === "string" ? error.message : diagnostics?.message;
  const unquoted = String(message || "").slice(0, 8192).replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`/g, "");
  return isPermanentAuthDenial(status, unquoted);
}

// Keep the long-lived callbacks outside the dispatch scope. Otherwise a
// closure over an attempt counter can retain the same lexical environment
// as request preparation, including the original and translated histories.
function createAttemptController(clientSignal, pendingAttempt, onDisconnect, log, provider, model, reqTag) {
  let releaseLoad;
  let abort;
  const finish = () => {
    pendingAttempt?.finish();
    if (abort) clientSignal.removeEventListener("abort", abort);
    releaseLoad?.();
    releaseLoad = null;
  };
  const controller = createStreamController({
    onDisconnect(reason) { finish(); onDisconnect?.(reason); }, log, provider, model, reqTag,
  });
  controller.onActivity = pendingAttempt?.touch;
  const complete = controller.handleComplete;
  const error = controller.handleError;
  controller.handleComplete = () => { finish(); complete(); };
  controller.handleError = reason => { finish(); error(reason); };
  controller.trackLoad = open => { releaseLoad = open(); };
  if (clientSignal) {
    abort = () => controller.handleDisconnect("client_aborted");
    if (clientSignal.aborted) abort();
    else clientSignal.addEventListener("abort", abort, { once: true });
  }
  return controller;
}

function bindStreamReceipts(context, onStreamFailed, openCodeReset, pendingAttempt) {
  const report = openCodeReset && onStreamFailed
    ? failure => onStreamFailed(failure.status === 429 && openCodeReset > Date.now()
      ? { ...failure, resetsAtMs: openCodeReset } : failure) : onStreamFailed;
  const { onStreamComplete, onStreamAborted, streamDetailId } = buildOnStreamComplete({ ...context, onStreamFailed: report });
  return {
    streamDetailId,
    onStreamAborted: bindRequestLogContext(onStreamAborted),
    onStreamComplete: bindRequestLogContext((...args) => {
      pendingAttempt?.finish();
      return onStreamComplete(...args);
    }),
  };
}

export async function handleChatCore({
  attemptBudget, checkAdmission, body, modelInfo, credentials, log, onCredentialsRefreshed, onRequestSuccess,
  onDisconnect, onStreamOpen, onStreamFailed, clientRawRequest, connectionId, userAgent, apiKey, ccFilterNaming,
  rtkEnabled, headroomEnabled, headroomUrl, headroomTrustedLocal = false, headroomCompressUserMessages, headroomTimeoutMs,
  cavemanEnabled, cavemanLevel, ponytailEnabled, ponytailLevel, pxpipeEnabled, pxpipeMinChars,
  pxpipeTimeoutMs, pxpipeTransform, onPxpipeEvent, sourceFormatOverride, sourceBody, providerThinking,
  providerServiceTier, clientSignal, proxyOptions: selectedProxyOptions = null, compactionParam,
}) {
  const { provider, model } = modelInfo;
  // Runtime transports and raw client headers belong to this request. API-key
  // connection records can be reused across concurrent calls to different APIs.
  const openCode = OPENCODE_QUOTA_PROVIDERS.has(provider);
  if (credentials) {
    const selected = credentials;
    credentials = { ...selected };
    // These admission facts are private, non-enumerable on repository
    // snapshots and still required when a grant is shared across requests.
    for (const key of ["_writeFence", "_healthWriteFence", "_connection"]) {
      if (selected[key] != null) Object.defineProperty(credentials, key, { value: selected[key], enumerable: false });
    }
    delete credentials._clientSessionId;
  }
  const requestStartTime = Date.now();
  // Stable per-session color so all lines of one CLI conversation share a tag
  const sessionSeed = clientRawRequest?.serverRequestId || (() => {
    try {
      return resolveSessionId({ headers: clientRawRequest?.headers, body, connectionId, scope: provider });
    } catch {
      return connectionId || "";
    }
  })();
  const reqTag = log?.tagForSession ? log.tagForSession(sessionSeed) : (log?.nextTag ? log.nextTag() : "");

  const sourceFormat = sourceFormatOverride || detectFormat(body);
  const dedicatedCompact = body._compact === true;
  const compactOperation = dedicatedCompact || (sourceFormat === FORMATS.OPENAI_RESPONSES && hasCompactionTrigger(body));
  if (compactionParam === undefined) compactionParam = compactionParameter(body, sourceFormat);
  // Media lowering and CLI shortcuts inspect message envelopes before the
  // translator validates individual calls and content. Tool data is opaque.
  if ((sourceFormat === FORMATS.OPENAI || sourceFormat === FORMATS.CLAUDE) && body.messages != null) {
    if (!Array.isArray(body.messages)) {
      return requestParameterError({ code: "unsupported_parameter", param: "messages", message: "Supply an array of messages." });
    }
    const index = body.messages.findIndex(msg => !msg || typeof msg !== "object" || Array.isArray(msg));
    if (index >= 0) {
      return requestParameterError({ code: "unsupported_parameter", param: `messages.${index}`, message: "Supply a message object." });
    }
  }
  // Converters can drop extension fields; they cannot grant host filesystem scope.
  const originalBody = provider === "devin-cli" ? sourceBody ?? clientRawRequest?.body ?? body : undefined;
  const preparationDone = startRequestPhase("request_prepare");

  // Each account/model attempt owns its mutations; retries keep the source history.
  body = cloneRequestBody(body);

  let serviceTier;
  let serviceTierParam;
  try {
    serviceTier = prepareServiceTierRequest(provider, model, body, providerServiceTier, credentials);
    serviceTierParam = provider === "openai" && !dedicatedCompact
      ? serviceTier?.wireServiceTier ?? serviceTier?.selection : serviceTier?.selection;
    if (serviceTierParam !== undefined) body.service_tier = serviceTierParam;
  } catch (error) {
    const invalidRequest = requestParameterError(error);
    if (invalidRequest) {
      // Trusted pre-dispatch metadata only. Never infer this marker from a
      // provider's HTTP status or error text: those keep normal error handling.
      if (error.code === "unsupported_service_tier" && error.scope === "account") {
        invalidRequest.accountServiceTierDenied = true;
      }
      return invalidRequest;
    }
    throw error;
  }

  const alias = PROVIDER_ID_TO_ALIAS[provider] || provider;
  const compatible = isOpenAICompatible(provider);
  const capabilityModel = compatible ? parseSuffix(model).cleanModel : stripThinkingSuffix(model);
  const declared = await getDeclaredModelCaps(provider, capabilityModel);
  if (compatible && credentials) {
    const apiType = compatibleModelApi(declared?.upstreamApi, sourceFormat);
    // Use the same attempt-local setting for translation, media validation,
    // executor URL selection, forced SSE and any credential retry.
    if (apiType && apiType !== credentials.providerSpecificData?.apiType) {
      credentials.providerSpecificData = { ...credentials.providerSpecificData, apiType };
    }
  }
  const modelTargetFormat = getModelTargetFormat(alias, model);
  // Multi-endpoint providers: pick transport matching sourceFormat → zero translation.
  // Per-model guard: only use the transport when the model declares support for that
  // sourceFormat — opencode-go models differ in endpoint support (kimi/glm only do
  // /chat/completions), so without this guard a claude-format request would wrongly
  // route kimi to /messages.
  const modelSupportedFormats = getModelSupportedFormats(alias, model);
  const runtimeTransport = resolveTransport(provider, sourceFormat, model);
  // Per-model guard: when a model declares supportedFormats, only use the
  // sourceFormat-matched transport if that format is declared (opencode-go models
  // differ — kimi/glm only do /chat/completions). Undeclared models keep the
  // upstream default (use the transport), preserving behavior for glm/deepseek/...
  // Native Chat remains available for ordinary Astra text. Its inline
  // recordings and tool declarations require the public Responses wire.
  const chatInput = sourceFormat === FORMATS.OPENAI;
  const inlineAudio = chatInput && (provider === "openai" || provider === "codex" || isOpenAICompatible(provider)) &&
    Array.isArray(body.messages) && body.messages.some(message => Array.isArray(message?.content)
      && message.content.some(block => block?.type === OPENAI_BLOCK.INPUT_AUDIO));
  const astraResponses = provider === "openai" && chatInput && isGpt63AstraModel(stripThinkingSuffix(model))
    && (inlineAudio || (Array.isArray(body.tools) && body.tools.length > 0));
  const useTransport = serviceTier?.requiresResponses || astraResponses ? resolveTransport(provider, FORMATS.OPENAI_RESPONSES, model)
    : (!modelSupportedFormats || modelSupportedFormats.includes(sourceFormat)) ? runtimeTransport : null;
  // A source-format-matched endpoint keeps the request lossless. Prefer it
  // over a model-level targetFormat, which is only the fallback for clients
  // whose wire format has no supported transport (for example MiniMax-M3:
  // OpenAI clients should stay on /chat/completions; other clients can fall
  // back to its declared Claude target).
  // Resolve both facts once. A concurrent discovery must not switch the
  // endpoint or re-interpret an already translated request on auth renewal.
  const copilot = provider === "github" ? resolveCopilotWire(model, sourceFormat, credentials, selectedProxyOptions) : null;
  const targetFormat = copilot?.format || useTransport?.format || modelTargetFormat || getTargetFormat(provider, credentials);
  const googleSource = isGoogleFormat(sourceFormat);
  // Admit native and translated requests through the same alias rules before
  // any default can mask an explicit false, zero, or alternate spelling.
  try {
    normalizeTurnEffort(body, sourceFormat, targetFormat);
    if (googleSource || isGoogleFormat(targetFormat)) normalizeGoogleThinkingAliases(body);
    if (googleSource) body = normalizeGoogleRequestAliases(body, targetFormat);
  } catch (error) {
    const invalidRequest = requestParameterError(error);
    if (invalidRequest) return invalidRequest;
    throw error;
  }
  // A model-level translation target needs its matching endpoint as well.
  // Provider-default targets already use the executor's default transport.
  const targetTransport = openCodeTransportWithCaller(provider,
    useTransport || (modelTargetFormat ? resolveTransport(provider, targetFormat, model) : null),
    targetFormat, clientRawRequest, userAgent, body, connectionId ?? credentials?.connectionId, apiKey);
  if (credentials) {
    if (targetTransport) credentials.runtimeTransport = targetTransport;
    else delete credentials.runtimeTransport; // Reused credentials must not retain a prior request's endpoint.
  }
  try {
    prepareResponsesCompaction(body, sourceFormat, targetFormat, provider, credentials, compactionParam);
  } catch (error) {
    if (isAccountRoutingFailure(error)) return createChatRoutingFailure(error);
    const invalidRequest = requestParameterError(error);
    if (!invalidRequest) throw error;
    invalidRequest.diagnostics.requestScoped = true;
    return invalidRequest;
  }
  const stripList = getModelStrip(alias, model);

  // Inject provider-level thinking config override (only if client hasn't set)
  // on/off → extended type (body.thinking), none/low/medium/high → effort type (body.reasoning_effort)
  const useProviderThinking = !dedicatedCompact && providerThinking?.mode && providerThinking.mode !== "auto" && !extractThinking(body);
  if (useProviderThinking) {
    const sourceContext = getThinkingContext(body);
    const mode = providerThinking.mode;
    if (mode === "on" && !body.thinking) {
      log?.debug?.("THINK", "Applying provider thinking configuration");
      const thinking = claude56Family(provider, model) ? { type: "adaptive" } : { type: "enabled", budget_tokens: 10000 };
      body = { ...body, thinking };
    } else if (mode === "off" && !body.thinking) {
      body = { ...body, thinking: { type: "disabled" } };
    } else if (!body.reasoning_effort) {
      body = { ...body, reasoning_effort: mode };
    }
    setThinkingContext(body, { ...sourceContext, providerDefault: true, explicitBudget: false });
  }

  const upstreamModel = getModelUpstreamId(alias, model, extractThinking(body));

  const clientWantsStream = clientRequestedStreaming(body, sourceFormat);
  const transportConfig = PROVIDERS[provider];
  const compatibleNode = compatible && (targetFormat === FORMATS.OPENAI || targetFormat === FORMATS.OPENAI_RESPONSES);
  const forceNodeStream = compatibleNode && credentials?.providerSpecificData?.forceStream === true;
  const providerRequiresStreaming = !dedicatedCompact && (forceNodeStream || (transportConfig?.forceStream === true
    && !transportConfig.honorClientStreamFor?.includes(upstreamModel)));
  // OpenAI Chat Completions defines an omitted `stream` field as false.
  // Providers that only expose SSE still stream upstream and are aggregated
  // back to JSON below when the client did not explicitly request streaming.
  let stream = providerRequiresStreaming || clientWantsStream;

  // Image generation models require non-streaming (Google v1internal:generateContent)
  const modelType = getModelType(alias, model);
  const isImageGenModel = modelType === "imageGen" || /image|imagen|image-generation/i.test(model);
  if (isImageGenModel && (provider === "antigravity" || provider === "gemini-cli")) {
    stream = false;
  }

  // DeepSeek-TUI: interactive TUI panel sends stream:true and needs SSE.
  // Non-interactive mode (-p flag) sends without stream and can't parse SSE.
  // Only force non-streaming when client didn't explicitly request it.
  const clientTool = detectClientTool(clientRawRequest?.headers || {}, body);
  if (clientTool === "deepseek-tui" && body.stream !== true && !forceNodeStream) stream = false;

  // Check client Accept header preference for non-streaming requests
  // This fixes AI SDK compatibility where clients send Accept: application/json
  const acceptHeader = clientRawRequest?.headers?.accept || "";
  const clientPrefersJson = acceptHeader.includes("application/json");
  const clientPrefersSSE = acceptHeader.includes("text/event-stream");
  if (clientPrefersJson && !clientPrefersSSE && body.stream !== true && !providerRequiresStreaming) {
    stream = false;
  }

  const reqLogger = await createRequestLogger(sourceFormat, targetFormat, model);
  if (clientRawRequest) reqLogger.logClientRawRequest(clientRawRequest.endpoint, clientRawRequest.body, clientRawRequest.headers);
  reqLogger.logRawRequest(body);
  log?.debug?.("FORMAT", `${sourceFormat} → ${targetFormat} | stream=${stream}`);

  // Native CLI headers only enable passthrough when the actual wire format matches.
  const responsesWire = (sourceFormat === FORMATS.OPENAI_RESPONSES || sourceFormat === FORMATS.CODEX) &&
    (targetFormat === FORMATS.OPENAI_RESPONSES || targetFormat === FORMATS.CODEX);
  const googleWire = googleSource && isGoogleFormat(targetFormat);
  const passthrough = (responsesWire && !!compactionParam) ||
    (isNativePassthrough(clientTool, provider) && (sourceFormat === targetFormat || responsesWire || googleWire));

  // Expose raw client headers to translators/executors for session-id resolution
  if (credentials) credentials.rawHeaders = clientRawRequest?.headers || {};

  try {
    validateSupportedParams(provider, upstreamModel, body, targetFormat, model, { sourceFormat, providerThinkingInjected: useProviderThinking });
    // Pivots defer media until all parallel replies are present. Native
    // Google lowering can also reject conflicting signature aliases.
    if (googleSource && (passthrough || sourceFormat === targetFormat)) normalizeGeminiToolResultMedia(body);
  } catch (error) {
    const invalidRequest = requestParameterError(error);
    if (invalidRequest) return invalidRequest;
    throw error;
  }

  // Documents must never disappear into an omitted-file placeholder, including
  // native passthrough. Reject unsupported routes before any billable dispatch.
  const baseline = getCapabilitiesForModel(provider, capabilityModel);
  let capabilities = withDeclaredCapabilities(copilot?.capabilities ? { ...baseline, ...copilot.capabilities } : baseline,
    declared, provider, capabilityModel);
  // An unlisted compatible Chat model can accept native audio even when
  // there is no catalog entry (#6244). Preserve its input instead of silently
  // turning the request into text. An explicit operator denial is terminal.
  const responsesTarget = targetFormat === FORMATS.CODEX || targetFormat === FORMATS.OPENAI_RESPONSES;
  const codexResponses = provider === "codex" && responsesTarget;
  const directAudio = inlineAudio && (responsesTarget || (compatibleNode && targetFormat === FORMATS.OPENAI));
  if (directAudio && compatibleNode && (!responsesTarget || isResponsesAudioRoute(provider, upstreamModel, credentials))) {
    if (declared?.audioInput === false) {
      return requestParameterError({ code: "unsupported_parameter", param: "messages",
        message: "Audio input is disabled for this custom model. Review its capabilities before sending audio." });
    }
    capabilities = { ...capabilities, audioInput: true };
  }
  let hasDocuments;
  try {
    if (copilot) validateCopilotRequest(copilot, body, stream);
    hasDocuments = rejectUnsupportedDocuments(body, capabilities);
    // Validate the unstripped source. A lossy modality downgrade must not
    // convert an unsupported Codex attachment into a text-only paid request.
    if ((codexResponses && responsesWire) || (responsesTarget && chatInput)) {
      rejectUnsupportedTranslationMedia(body, sourceFormat, targetFormat, provider, upstreamModel, capabilities, credentials);
    }
  } catch (error) {
    const invalidRequest = requestParameterError(error);
    if (invalidRequest) return invalidRequest;
    throw error;
  }
  // Validate before both the core shortcut and modality filtering: a shortcut
  // cannot synthesize success for a deferred tool that this route cannot honor,
  // and the diagnostic must reference the original message content indexes.
  try {
    if (sourceBody && sourceBody !== body) rejectGoKimiDeferredTools(sourceFormat, targetFormat, provider, upstreamModel, sourceBody);
    rejectGoKimiDeferredTools(sourceFormat, targetFormat, provider, upstreamModel, body);
  } catch (error) {
    const invalidRequest = requestParameterError(error);
    if (invalidRequest) return invalidRequest;
    throw error;
  }
  // CLI warmup/title bypasses are text optimizations, not permission to return
  // synthetic success after silently ignoring unsupported attachments.
  const preserveToolPolicy = hasClaudeToolAllowlist(sourceFormat, targetFormat, body);
  const bypassResponse = hasDocuments || directAudio || preserveToolPolicy || compactionParam ? null : handleBypassRequest(body, model, userAgent, ccFilterNaming);
  if (bypassResponse) return bypassResponse;
  // Other legacy media downgrade policies remain translation-only.
  if (!passthrough) {
    if (stripUnsupportedModalities(body, sourceFormat, capabilities)) {
      log?.debug?.("MODALITY", `stripped unsupported media for ${provider}/${model}`);
    }
  }
  // Remote-image prefetch runs on BOTH paths.
  //
  // It used to be inside the `!passthrough` branch, so a native passthrough
  // request carrying an HTTP image_url was forwarded as-is to a target that
  // cannot fetch URLs, and the upstream failed with a confusing 400. The helper
  // is a no-op when the target does not need inlining (prefetch.js checks the
  // format itself), so running it on the passthrough path only adds work when
  // there is work to do.
  //
  // stripUnsupportedModalities stays translation-only on purpose: dropping a
  // media block from a body the client sent in the provider's OWN native format
  // would silently alter a request the gateway promised to pass through.
  try {
    const n = await prefetchRemoteImages(body, sourceFormat, targetFormat, { signal: clientSignal, required: true });
    if (n > 0) log?.debug?.("MODALITY", `prefetched ${n} remote image(s) for ${targetFormat}`);
  } catch (error) {
    if (clientSignal?.aborted) return createErrorResult(499, "Client closed request");
    const rejected = requestParameterError(error);
    if (rejected) return rejected;
    throw error;
  }
  if (clientSignal?.aborted) return createErrorResult(499, "Client closed request");

  let translatedBody;
  let toolNameMap;
  let customToolNames;
  const preserveCallerCache = usesCallerClaudeCache(sourceFormat, targetFormat, provider, body);
  if (passthrough) {
    log?.debug?.("PASSTHROUGH", `${clientTool} → ${provider} | native lossless`);
    translatedBody = { ...body, model: stripThinkingSuffix(upstreamModel) };
    if (targetFormat === FORMATS.CLAUDE) clampClaudeOutputTokens(translatedBody, capabilities.maxOutput);
    const thinkingContext = getThinkingContext(body);
    if (thinkingContext) setThinkingContext(translatedBody, thinkingContext);
    // Gateway defaults, suffixes and compatibility controls still need the
    // destination's native schema when the caller uses Messages passthrough.
    const claudeReasoningAlias = targetFormat === FORMATS.CLAUDE && needsClaudeThinkingNormalization(body, capabilities);
    const deniedReasoning = (compatibleNode || isAnthropicCompatible(provider)) && capabilities.reasoning === false &&
      !isUnspecifiedReasoning(capabilities);
    try {
      if (parseSuffix(upstreamModel).override || useProviderThinking || claudeReasoningAlias || deniedReasoning ||
        (googleWire && needsGoogleThinkingNormalization(body))) {
        applyThinking(targetFormat, upstreamModel, translatedBody, provider, undefined, capabilities);
      }
      normalizeOpenAIOutputCap(targetFormat, upstreamModel, translatedBody);
      if (claudeReasoningAlias) {
        // Native manual/disabled modes can retain independent output_config.
        // The legacy OpenAI aliases are never valid on the Messages wire.
        delete translatedBody.reasoning_effort;
        delete translatedBody.reasoning;
      }
      if (clientTool === "claude") {
        normalizeClaudePassthrough(translatedBody, translatedBody.model, clientRawRequest?.headers || null, provider, upstreamModel);
      }
    } catch (error) {
      const invalidRequest = requestParameterError(error);
      if (invalidRequest) return invalidRequest;
      throw error;
    }
  } else {
    try {
      // The Kiro builder resolves the upstream ID after interpreting the
      // requested reasoning/agent variant; both may share one registry ID.
      const translationModel = targetFormat === FORMATS.KIRO ? model : upstreamModel;
      translatedBody = translateRequest(sourceFormat, targetFormat, translationModel, body, stream, credentials, provider, reqLogger, stripList, connectionId, clientTool, capabilities, { ownership: "owned", preserveCallerCache, googleNormalized: true });
    } catch (error) {
      const invalidRequest = requestParameterError(error);
      if (invalidRequest) return invalidRequest;
      throw error;
    }
    if (!translatedBody) {
      return createErrorResult(HTTP_STATUS.BAD_REQUEST, `Failed to translate request for ${sourceFormat} → ${targetFormat}`);
    }
    toolNameMap = translatedBody._toolNameMap;
    delete translatedBody._toolNameMap;
    customToolNames = translatedBody._customToolNames;
    delete translatedBody._customToolNames;
    translatedBody.model = stripThinkingSuffix(upstreamModel);
    stripContinuityFields(translatedBody);
  }

  // Same-format requests can retain the client's stream:false even though
  // the upstream requires SSE. Native Chat rejects stream_options in JSON mode.
  if (compatibleNode || (provider === "openai" && targetFormat === FORMATS.OPENAI)) {
    if (stream || translatedBody.stream !== undefined) translatedBody.stream = stream;
  }
  if (compatibleNode) {
    delete translatedBody.forceStream;
    delete translatedBody.providerSpecificData;
  }
  if (dedicatedCompact) {
    // Only the Codex executor consumes the private marker for URL selection.
    // Other native transports already hold the request-local compact endpoint.
    delete translatedBody.stream;
    if (provider !== "codex") delete translatedBody._compact;
  }

  // Speed is orthogonal to the source format. Claude and other translators
  // need not know OpenAI-only extension fields; retain the selected intent here.
  if (serviceTierParam !== undefined) translatedBody.service_tier = serviceTierParam;

  // Same-format and native passthrough bypass the request translators. Normalize
  // their actual outbound Parts too, without inventing a native tool result.
  if (isGoogleFormat(targetFormat) && isGemini4Model(upstreamModel)) {
    const request = translatedBody.request || translatedBody;
    if (Array.isArray(request.contents)) {
      request.contents = normalizeGeminiContents(request.contents, upstreamModel, { ensureUserTurns: false });
    }
  }

  // Tool normalization: MCP-equivalent built-in dedup (Claude clients) + same-name
  // dedup for DeepSeek models (upstream rejects duplicate tool names on all endpoints).
  if (Array.isArray(translatedBody.tools)) {
    const { tools: deduped, stripped } = dedupeTools(translatedBody.tools, {
      clientTool, model, messages: translatedBody.messages, input: translatedBody.input, toolChoice: translatedBody.tool_choice,
    });
    if (stripped.length > 0) {
      translatedBody.tools = deduped;
      log?.debug?.("TOOLDEDUP", `stripped ${stripped.length}: ${stripped.slice(0, 3).join(", ")}${stripped.length > 3 ? "..." : ""}`);
    }
  }

  translatedBody.tools = normalizeToolSchemasForProvider(provider, translatedBody.tools, log);

  // Token savers: applied at the final body just before dispatch
  // Covers both passthrough (source shape) and translated (target shape) flows
  const finalFormat = passthrough ? sourceFormat : targetFormat;

  // Request line: one correlated summary (fmt + thinking + counts + account)
  if (log?.line) {
    const clientModel = clientRawRequest?.body?.model || `${provider}/${model}`;
    const msgN = translatedBody.messages?.length || translatedBody.input?.length || translatedBody.contents?.length || body.messages?.length || body.input?.length || 0;
    const toolN = translatedBody.tools?.length || body.tools?.length || 0;
    const fmtStr = passthrough ? `FMT: ${sourceFormat} (passthrough)` : `FMT: ${sourceFormat}→${targetFormat}`;
    const showThinking = provider !== "grok-cli" || supportsGrokCliReasoningEffort(model);
    const think = showThinking ? log.fmtThink?.(extractThinking(translatedBody)) : null;
    const acc = credentials?.connectionName || credentials?.connectionId
      ? redactAccountName(credentials?.connectionName, credentials?.connectionId)
      : "-";
    const parts = [
      `POST ${clientModel} → ${provider}/${model}`,
      fmtStr,
      stream ? "STREAM" : "JSON",
      `${msgN} MSG`,
    ];
    if (toolN) parts.push(`${toolN} TOOL`);
    if (think) parts.push(`THINK:${think}`);
    parts.push(`ACC:${acc}`);
    log.line(reqTag, "▶", parts.join(" · "));
  }

  // TTS models don't support tool messages/function calling
  if (modelType === "tts" && translatedBody.messages) {
    translatedBody.messages = translatedBody.messages.filter((msg) => msg.role !== "tool");
    delete translatedBody.tools;
  }

  // Claude tool schema requires `type` to be explicitly set; strict gateways (e.g., MiniMax)
  // reject legacy payloads that omit it with HTTP 400. Default to "custom" when missing.
  // Provider-scoped via quirks (shouldDefaultClaudeToolType): only gateways that declare
  // requireClaudeToolType get the explicit type. Applying it unconditionally breaks
  // Claude-format endpoints that only accept the legacy typeless tool shape — DeepSeek's
  // Anthropic-compatible endpoint 400s with "unknown variant `custom`" (#3905).
  if (shouldDefaultClaudeToolType(provider, finalFormat, translatedBody.tools, PROVIDERS)) {
    translatedBody.tools = defaultClaudeToolType(translatedBody.tools);
  }

  // Per-request opt-out: client can bypass all token savers via header
  const tokenSaverEnabled = !compactOperation && clientRawRequest?.headers?.[TOKEN_SAVER_HEADER]?.toLowerCase() !== "off";

  // RTK: compress tool_result content
  const rtkLine = tokenSaverEnabled && rtkEnabled ? formatRtkLog(compressMessages(translatedBody, true)) : null;

  // Headroom: no async boundary or diagnostics allocation when disabled.
  if (tokenSaverEnabled && headroomEnabled) {
    const diagnostics = {};
    const stats = await compressWithHeadroom(translatedBody, {
      enabled: true, url: headroomUrl, model: upstreamModel, format: finalFormat, signal: clientSignal, trustedLocal: headroomTrustedLocal,
      compressUserMessages: headroomCompressUserMessages, timeoutMs: headroomTimeoutMs, diagnostics,
    });
    const line = formatHeadroomLog(stats);
    if (line) {
      const size = formatHeadroomSizeLog(diagnostics);
      log?.info?.("HEADROOM", `${line}${size ? ` | ${size}` : ""}`);
      if (isHeadroomPhantomSavings(stats, diagnostics)) {
        log?.warn?.("HEADROOM", `reported token delta, but outbound JSON shrank <5%; provider may bill near-original payload | ${size}`);
      }
    } else {
      log?.warn?.("HEADROOM", `skipped: ${diagnostics.reason || "compression unavailable"}${diagnostics.endpoint ? ` (${diagnostics.endpoint})` : ""}`);
    }
  }

  // Token-saver flags accumulator for the single "⚙" log line below.
  const xf = rtkLine ? [rtkLine] : [];

  // Caveman: inject terse-style system prompt
  if (tokenSaverEnabled && cavemanEnabled && cavemanLevel) {
    injectCaveman(translatedBody, finalFormat, cavemanLevel);
    xf.push(`CAVEMAN:${cavemanLevel}`);
  }

  // Ponytail: inject lazy-senior-dev system prompt
  if (tokenSaverEnabled && ponytailEnabled && ponytailLevel) {
    injectPonytail(translatedBody, finalFormat, ponytailLevel);
    xf.push(`PONYTAIL:${ponytailLevel}`);
  }

  // PXPIPE: image bulky context (Claude-format bodies only), last saver before dispatch
  let pxpipeSummary = null;
  if (tokenSaverEnabled && pxpipeEnabled) {
    const pxpipeResult = await compressWithPxpipe(translatedBody, {
      enabled: true, format: finalFormat, model: upstreamModel,
      minChars: pxpipeMinChars, timeoutMs: pxpipeTimeoutMs, transform: pxpipeTransform, signal: clientSignal,
    });
    pxpipeSummary = pxpipeResult.summary;
    if (pxpipeResult.body) translatedBody = pxpipeResult.body;
    if (pxpipeSummary?.applied) xf.push(`PXPIPE:${pxpipeSummary.imageCount}img`);
    try { onPxpipeEvent?.({ provider, model, ...pxpipeSummary }); } catch { /* stats must not break requests */ }
  }

  if (xf.length && log?.line) log.line(reqTag, "⚙", xf.join(" · "));

  // Pin cache breakpoints to the final body — every saver above can reshape
  // system/tools/messages, and a stale anchor costs a full prefix rewrite.
  // Applies whenever the final wire format is Claude / Anthropic-compatible.
  if (finalFormat === FORMATS.CLAUDE || (passthrough && clientTool === "claude")) {
    anchorClaudeCache(translatedBody, preserveCallerCache);
  }

  preparationDone();
  if (clientSignal?.aborted) return createErrorResult(499, "Client closed request");
  if (attemptBudget?.expired()) return attemptWindowFailure();

  if (modelInfo.verifiedGoogleModel && translatedBody.model !== modelInfo.verifiedGoogleModel) {
    // No upstream call was made. A local binding mismatch cannot establish
    // an upstream denial or start a cooldown for the verified model.
    return createErrorResult(403, "Google model changed after access verification", null,
      { requestScoped: true, noReplay: true });
  }
  // Discovery, remote media and compression may have outlived the selected
  // credentials. A stale admission is local: no request, billing or cooldown.
  if (checkAdmission) {
    const admitted = await checkAdmission();
    if (clientSignal?.aborted) return createErrorResult(499, "Client closed request");
    if (attemptBudget?.expired()) return attemptWindowFailure();
    if (!admitted) return { success: false, staleAdmission: true };
  }
  const executor = getExecutor(provider);
  let usageEventId = crypto.randomUUID();
  let usageTimestamp = new Date(requestStartTime).toISOString();
  const pendingAttempt = trackPendingRequest(model, provider, connectionId, { owned: true });
  appendRequestLog({ model, provider, connectionId, status: "PENDING" }).catch(() => { });

  const msgCount = translatedBody.messages?.length || translatedBody.input?.length || translatedBody.contents?.length || translatedBody.request?.contents?.length || 0;
  log?.debug?.("REQUEST", `${provider.toUpperCase()} | ${model} | ${msgCount} msgs`);

  const streamController = createAttemptController(clientSignal, pendingAttempt, onDisconnect, log, provider, model, reqTag);

  const proxyOptions = selectedProxyOptions && Object.isFrozen(selectedProxyOptions)
    ? selectedProxyOptions : getAccountRoutingPolicy(credentials, selectedProxyOptions);

  if (proxyOptions.vercelRelayUrl) {
    log?.info?.("PROXY", `${provider.toUpperCase()} | ${model} | relay configured`);
  } else if (proxyOptions.connectionProxyEnabled && proxyOptions.connectionProxyUrl) {
    log?.info?.("PROXY", `${provider.toUpperCase()} | ${model} | forward proxy configured`);
  }

  if (proxyOptions.connectionProxyEnabled && proxyOptions.connectionNoProxy) {
    log?.debug?.("PROXY", `${provider.toUpperCase()} | ${model} | proxy exclusions configured`);
  }

  // Execute request
  let providerResponse, providerUrl, providerHeaders, finalBody, grokToolNames, copilotNamespaces;
  let skipAccountRetry = false;
  // Some adapters must read native events before they can return a Response.
  // If they lose the handoff, no normal body consumer can see the receipt.
  let preflightUsage;
  const onUsageObserved = provider === "trae" || provider === "windsurf" || provider === "devin-cli" ||
      provider === "zed" || provider === "cursor"
    ? usage => { preflightUsage = usage; } : undefined;
  const failedPreflight = async aborted => {
    pendingAttempt?.finish(true);
    discardAccountResponse(providerResponse);
    streamController.handleComplete();
    try {
      await acceptUsageRecord({ provider, model, connectionId, apiKey, eventId: usageEventId, timestamp: usageTimestamp,
        endpoint: clientRawRequest?.endpoint, tokens: preflightUsage, status: aborted ? "aborted" : "error", silent: true, serviceTier });
    } catch (error) {
      return createErrorResult(503, error.message, null, { code: error.code, noReplay: true });
    }
    return createErrorResult(aborted ? 499 : 502, aborted ? "Client closed request" : "Provider response interrupted after work began", null, { noReplay: true });
  };
  // Most executors return their registry format. Cursor AgentService is an
  // exception: it is decoded by the executor into OpenAI-compatible output.
  let providerResponseFormat = targetFormat;
  // A failed second dispatch is not the first dispatch's 401. Preserve the
  // actual delivery decision and receipt, including after credential renewal.
  const executeAttempt = async (afterRefresh = false) => {
    const upstreamHeadersDone = startRequestPhase("upstream_headers");
    try {
      checkAttemptWindow(attemptBudget, streamController.signal);
      // Compaction replaces the caller's history. A transport failure is
      // not permission to produce a second replacement on this or another route.
      const result = await executor.execute({ attemptBudget, checkAdmission, model, body: translatedBody, stream, sourceFormat, targetFormat, clientWantsStream, copilot, originalBody, onUsageObserved,
        ...(compactOperation && { transport: createAccountTransport(credentials, { signal: streamController.signal, proxyOptions }) }),
        credentials, signal: streamController.signal, log, proxyOptions });
      providerResponse = result.response;
      skipAccountRetry = result.skipAccountRetry === true;
      providerUrl = result.url;
      providerHeaders = result.headers;
      finalBody = result.transformedBody;
      if (provider === "grok-cli") grokToolNames = result.grokToolNames;
      if (provider === "github") copilotNamespaces = result.copilotNamespaces;
      providerResponseFormat = result.responseFormat || targetFormat;
      upstreamHeadersDone();
      // A diagnostic failure after dispatch is never a reason to retry.
      try {
        reqLogger.logTargetRequest(providerUrl, providerHeaders, finalBody, providerResponse.status, providerResponse.headers, requestStartTime);
        if (provider === "codex" && finalBody) {
          log?.codexDispatch?.(finalBody.service_tier, finalBody.reasoning?.effort, providerResponse.status);
        }
      } catch { /* Best-effort metadata only. */ }
    } catch (error) {
      return dispatchFailed(error, afterRefresh);
    } finally { upstreamHeadersDone(); }
  };
  const dispatchFailed = (error, afterRefresh) => {
    const invalidRequest = requestParameterError(error);
    const cancelled = clientSignal?.aborted || streamController.signal?.aborted || error.name === "AbortError";
    if (preflightUsage) return failedPreflight(cancelled);
    if (!cancelled && error instanceof AttemptWindowExpired) {
      streamController.handleComplete();
      return attemptWindowFailure();
    }
    if (!cancelled && error?.code === "STALE_CONNECTION_WRITE") {
      streamController.handleComplete();
      return { ...createErrorResult(503, "The selected connection changed before dispatch", null, { noReplay: true }), credentialsSuperseded: true };
    }
    const busy = localCapacityFailure(error);
    const routingFailure = busy || isAccountRoutingFailure(error) || error?.code === "ACCOUNT_REDIRECT_REFUSED" ||
      error?.code === UPSTREAM_DELIVERY_UNCONFIRMED;
    const headerTimeout = !routingFailure && (error instanceof UpstreamHeadersTimeout ||
      error?.code === "UND_ERR_HEADERS_TIMEOUT" || error?.cause?.code === "UND_ERR_HEADERS_TIMEOUT");
    const status = cancelled ? 499 : invalidRequest ? HTTP_STATUS.BAD_REQUEST
      : busy ? HTTP_STATUS.SERVICE_UNAVAILABLE : headerTimeout ? HTTP_STATUS.GATEWAY_TIMEOUT : HTTP_STATUS.BAD_GATEWAY;
    pendingAttempt?.finish(true);
    appendRequestLog({ model, provider, connectionId, status: `FAILED ${status}` }).catch(() => { });
    saveRequestDetail(buildRequestDetail({
      provider, model, connectionId,
      latency: { ttft: 0, total: Date.now() - requestStartTime },
      request: extractRequestConfig(body, stream),
      providerRequest: translatedBody || null,
      response: { error: routingFailure ? routingFailureMessage(error) : error.message || String(error), status, thinking: null },
      pxpipe: pxpipeSummary,
      status: "error"
    })).catch(() => { });

    if (cancelled) {
      streamController.handleError(error);
      return createErrorResult(499, "Request aborted");
    }
    streamController.handleComplete();
    if (routingFailure) {
      log?.warn?.("PROXY", routingFailureMessage(error));
      return createChatRoutingFailure(error);
    }
    if (invalidRequest) return invalidRequest;
    if (log?.errorLine) {
      log.errorLine(reqTag, "✗", `ERROR ${status} · ${provider}/${model} · ${Date.now() - requestStartTime}ms · ${headerTimeout ? "header timeout" : safeRefreshErrorType(error)}`);
    }
    if (headerTimeout) return createErrorResult(status, "Timed out waiting for upstream response headers", undefined, {
      code: "upstream_headers_timeout", type: "timeout_error", noReplay: true,
    });
    if (compactOperation) return createErrorResult(status, "Compaction could not be confirmed. Keep the original conversation.", null, {
      code: "upstream_delivery_unconfirmed", noReplay: true,
    });
    if (afterRefresh) return createErrorResult(status, "Provider request interrupted after credential renewal", undefined, {
      code: "upstream_delivery_unconfirmed", noReplay: true,
    });
    return createErrorResult(status, formatProviderError(error, provider, model, status));
  };
  const dispatchError = await executeAttempt();
  if (dispatchError) {
    if (compactOperation) dispatchError.response?.headers.set("x-should-retry", "false");
    return dispatchError;
  }

  // Only an eligible credential can renew on an authentication error.
  // A confirmed policy restriction stops the request before sibling selection.
  let providerErrorDiagnostics = null;
  let incurredUsage = null;
  let errorServiceTier = serviceTier;
  let permanentDenial = false;
  let claudeRefreshFailure = null;
  let accountingUncertain = false;
  const responseServiceTier = () => {
    if (provider === "gemini") return getGeminiServiceTierSelection(finalBody?.service_tier ?? body?.service_tier, providerResponse.headers);
    if (provider === "anthropic") {
      const speed = (finalBody ?? translatedBody)?.speed;
      return { requestedServiceTier: speed === "standard" ? "default" : speed ?? null };
    }
    return serviceTier;
  };
  const readProviderError = () => parseUpstreamError(providerResponse, executor, (responseBody, capture) => {
    accountingUncertain = capture.uncertain;
    incurredUsage = extractUsageFromResponse(responseBody) || preflightUsage;
    errorServiceTier = getServiceTierAccounting(provider, responseServiceTier(), responseBody);
    permanentDenial = permanentDenialEvidence(providerResponse.status, responseBody);
  }, { signal: streamController.signal });
  // A terminal upstream response (including a gateway behind a compatible
  // endpoint) must not be replayed by refresh, account or combo fallback.
  const upstreamNoRetry = () => compactOperation || retryVetoed(providerResponse) || hasIncurredUsage(preflightUsage);
  if (!executor.noAuth && (providerResponse.status === HTTP_STATUS.UNAUTHORIZED || providerResponse.status === HTTP_STATUS.FORBIDDEN) && !upstreamNoRetry()) {
    providerErrorDiagnostics = await readProviderError();
    // A Google authorization denial is not a request to try another identity.
    // Refresh expired OAuth before dispatch. Do not replay a rejected prompt.
    permanentDenial ||= providerErrorDiagnostics.noReplay === true || providerErrorDiagnostics.requestScoped === true ||
      ["antigravity", "gemini-cli", "gemini"].includes(provider) ||
      Boolean(providerErrorDiagnostics.claudeAccessFailure) || providerErrorDiagnostics.code === UPSTREAM_ACCOUNT_POLICY_DENIED ||
      permanentDenialEvidence(providerResponse.status, null, providerErrorDiagnostics);
    const alreadyIncurred = hasIncurredUsage(incurredUsage);
    const knownQuota = providerErrorDiagnostics.googleQuota === true ||
      (provider === "codex" && !!codexQuotaCode(providerErrorDiagnostics));
    const claudeForbidden = provider === "claude" && providerResponse.status === HTTP_STATUS.FORBIDDEN;
    // API-key connections have no refresh material: refreshWithRetry would
    // sleep 1s+2s across deterministic null results before fallback
    // (decolua/9router#6120). Skip straight to fallback when the executor
    // reports it cannot refresh these credentials.
    // Executors without the capability method keep the legacy attempt; only
    // an explicit false skips the (deterministically futile) retry sleeps.
    const noRefreshMaterial = typeof executor.canRefreshCredentials === "function"
      ? !executor.canRefreshCredentials(credentials)
      : false;
    if (permanentDenial || alreadyIncurred || accountingUncertain || upstreamNoRetry() || knownQuota || claudeForbidden || noRefreshMaterial) {
      if (log?.line) log.line(reqTag, "⛔", `${accountingUncertain ? "ACCOUNTING UNCERTAIN" : noRefreshMaterial ? "NO REFRESH MATERIAL" : permanentDenial || claudeForbidden ? "UPSTREAM ACCESS DENIAL" : knownQuota ? "UPSTREAM QUOTA DEADLINE" : "INCURRED USAGE"} · ${provider}/${model} · skipping token refresh`);
    } else {
    try {
      // Mutate credentials after each successful refresh: rotating refresh_token
      // providers (xAI/grok-cli) issue a new RT on every refresh; without this,
      // refreshWithRetry's 2nd/3rd attempt reuses the already-consumed RT →
      // invalid_grant → auth_failed retryable=false.
      const newCredentials = await refreshWithRetry(async () => {
        if (checkAdmission && !await checkAdmission()) {
          throw Object.assign(new Error("The selected connection changed before refresh"), { code: "STALE_CONNECTION_WRITE" });
        }
        checkAttemptWindow(attemptBudget, streamController.signal);
        const result = await executor.refreshCredentials(credentials, log, proxyOptions, streamController.signal);
        const rotated = result?.refreshToken && result.refreshToken !== credentials.refreshToken;
        const acquired = result?.accessToken && (rotated || result.accessToken !== credentials.accessToken)
          && !result.lastRefreshAt ? getGrantTime(result, null) : null;
        if (rotated) {
          if (result.accessToken) credentials.accessToken = result.accessToken;
          credentials.refreshToken = result.refreshToken;
        }
        // The acquisition timestamp is attached by object identity. Transfer
        // it before the persistence callback spreads a shared grant.
        return acquired == null ? result : { ...result, lastRefreshAt: new Date(acquired).toISOString() };
      }, provider === "claude" ? 1 : 3, log, streamController.signal, attemptBudget);
      const grantFailure = refreshAccessDecision(provider, newCredentials);
      if (provider === "claude" && newCredentials?.claudeAccessFailure) {
        claudeRefreshFailure = newCredentials.claudeAccessFailure;
      } else if (grantFailure) {
        providerErrorDiagnostics = { ...grantFailure, statusCode: grantFailure.status, request_id: providerErrorDiagnostics.request_id };
      } else if (newCredentials?.accessToken || newCredentials?.copilotToken) {
        if (log?.line) log.line(reqTag, "🔑", `TOKEN REFRESHED · ${provider}/${model}`);
        const previousSpecific = credentials.providerSpecificData;
        Object.assign(credentials, newCredentials);
        if (newCredentials.providerSpecificData) credentials.providerSpecificData = { ...previousSpecific, ...newCredentials.providerSpecificData };
        if (onCredentialsRefreshed) {
          try {
            const committed = await onCredentialsRefreshed(newCredentials);
            if (committed === false) throw Object.assign(new Error("Selected credentials changed during refresh"), { code: "STALE_CONNECTION_WRITE" });
          } catch (e) {
            if (e?.code === "STALE_CONNECTION_WRITE" || isAccountRoutingFailure(e) || e?.code === "ACCOUNT_REDIRECT_REFUSED") throw e;
            if (clientSignal?.aborted || streamController.signal?.aborted || e?.name === "AbortError") throw e;
            log?.warn?.("TOKEN", `onCredentialsRefreshed failed: ${safeRefreshErrorType(e)}`);
            discardAccountResponse(providerResponse);
            streamController.handleComplete();
            return createErrorResult(503, "Could not save renewed credentials", null,
              { code: "credential_commit_failed", noReplay: true });
          }
        }
        preflightUsage = null;
        usageEventId = crypto.randomUUID();
        usageTimestamp = new Date().toISOString();
        const retryError = await executeAttempt(true);
        if (retryError) return retryError;
        providerErrorDiagnostics = null;
        incurredUsage = null;
        errorServiceTier = serviceTier;
        permanentDenial = false;
        accountingUncertain = false;
      } else {
        log?.warn?.("TOKEN", `${provider.toUpperCase()} | refresh failed`);
      }
    } catch (e) {
      if (clientSignal?.aborted || streamController.signal?.aborted || e?.name === "AbortError") {
        discardAccountResponse(providerResponse);
        streamController.handleComplete();
        return createErrorResult(499, "Client closed request");
      }
      if (e instanceof AttemptWindowExpired) {
        discardAccountResponse(providerResponse);
        streamController.handleComplete();
        return attemptWindowFailure();
      }
      if (isAccountRoutingFailure(e)) {
        discardAccountResponse(providerResponse);
        streamController.handleComplete();
        log?.warn?.("PROXY", routingFailureMessage(e));
        return createChatRoutingFailure(e);
      }
      if (e?.code === "STALE_CONNECTION_WRITE") {
        discardAccountResponse(providerResponse);
        streamController.handleComplete();
        return { ...createErrorResult(HTTP_STATUS.SERVICE_UNAVAILABLE, "Routing configuration changed; retry the request",
          null, { noReplay: true }), credentialsSuperseded: true };
      }
      log?.warn?.("TOKEN", `${provider.toUpperCase()} | refresh threw: ${safeRefreshErrorType(e)}`);
    }
    } // end else (non-permanent 401/403 → refresh path)
  }

  // A refresh/refresh-retry catch must not turn caller cancellation back into
  // the original 401/403 and cool down or rotate a healthy account.
  if (providerResponse.ok && (clientSignal?.aborted || streamController.signal?.aborted)) {
    if (preflightUsage) return failedPreflight(true);
    streamController.handleComplete();
    discardAccountResponse(providerResponse);
    return createErrorResult(499, "Client closed request");
  }

  // Provider returned error
  if (!providerResponse.ok) {
    pendingAttempt?.finish(true);
    const diagnostics = providerErrorDiagnostics || await readProviderError();
    try {
      const status = clientSignal?.aborted || streamController.signal?.aborted ? "aborted" : "error";
      await acceptUsageRecord({ provider, model, tokens: incurredUsage, connectionId, apiKey, eventId: usageEventId, timestamp: usageTimestamp, endpoint: clientRawRequest?.endpoint, status, silent: true, serviceTier: errorServiceTier });
    } catch (error) {
      streamController.handleComplete();
      return createErrorResult(503, error.message, null, { code: error.code });
    }
    if (clientSignal?.aborted || streamController.signal?.aborted) {
      streamController.handleComplete();
      return createErrorResult(499, "Client closed request");
    }
    if (accountingUncertain) {
      streamController.handleComplete();
      return createErrorResult(503, "Usage accounting could not be determined; do not retry this request", null, { code: "usage_accounting_uncertain" });
    }
    const claudeAccessFailure = claudeRefreshFailure ?? diagnostics.claudeAccessFailure;
    if (claudeAccessFailure) {
      const result = createClaudeAccessError(claudeAccessFailure, diagnostics.request_id);
      appendRequestLog({ model, provider, connectionId, status: `FAILED ${result.status}` }).catch(() => {});
      streamController.handleComplete();
      return result;
    }
    const { statusCode, message } = diagnostics;
    const directLimit = statusCode === HTTP_STATUS.RATE_LIMITED && !proxyOptions.vercelRelayUrl &&
      providerResponseFormat === FORMATS.CLAUDE && !diagnostics.requestScoped;
    const subscription = directLimit && provider === "claude" && credentials?.accessToken && !credentials?.apiKey &&
      !hasIncurredUsage(incurredUsage) && diagnostics.type === "rate_limit_error"
      ? claudeSubscriptionQuota(providerResponse, providerUrl, retryAfterDateMs(providerResponse.headers.get("retry-after")))
      : null;
    const counterReset = directLimit && (provider === "anthropic" || provider === "claude")
      ? exhaustedAnthropicRateLimitReset(providerResponse, providerUrl) : null;
    const anthropicResetAtMs = subscription ? Math.max(subscription.deadline, counterReset ?? 0) : counterReset;
    const resetsAtMs = anthropicResetAtMs === null ? diagnostics.resetsAtMs
      : Math.max(anthropicResetAtMs, Number.isFinite(diagnostics.resetsAtMs) ? diagnostics.resetsAtMs : 0);
    appendRequestLog({ model, provider, connectionId, status: `FAILED ${statusCode}` }).catch(() => { });
    saveRequestDetail(buildRequestDetail({
      provider, model, connectionId,
      ...(["gemini", "anthropic"].includes(provider) && { serviceTier: errorServiceTier }),
      latency: { ttft: 0, total: Date.now() - requestStartTime },
      tokens: incurredUsage,
      request: extractRequestConfig(body, stream),
      providerRequest: finalBody || translatedBody || null,
      response: { error: message, status: statusCode, thinking: null },
      pxpipe: pxpipeSummary,
      status: "error"
    }, { httpStatus: statusCode, upstreamRequestId: diagnostics.request_id })).catch(() => { });

    const errMsg = formatProviderError(new Error(message), provider, model, statusCode);
    if (log?.errorLine) {
      let detail = providerUrl ? `\n    URL: ${providerUrl}` : "";
      const unreadBody = unreadErrorBodyShape(providerResponse);
      if (statusCode === 403 && unreadBody && unmarkedManagedRelayDenials.has(providerResponse)) {
        detail = "\n    The managed relay returned HTTP 403 with no local rejection marker. Check relay deployment access and provider model access.";
      }
      if (unreadBody) detail += `\n    Upstream error body has no readable message: ${unreadBody}`;
      log.errorLine(reqTag, "✗", `ERROR ${statusCode} · ${provider}/${model} · ${Date.now() - requestStartTime}ms${detail}\n    ${errMsg}`);
    }
    reqLogger.logError(new Error(message));
    streamController.handleComplete();
    const result = createErrorResult(statusCode, errMsg, resetsAtMs, anthropicResetAtMs === null
      ? diagnostics : { ...diagnostics, anthropicResetAtMs });
    if (subscription?.shared) result.diagnostics[CLAUDE_SHARED_QUOTA] = subscription.deadline;
    if (skipAccountRetry) result.skipAccountRetry = true;
    if (upstreamNoRetry() || hasIncurredUsage(incurredUsage)) result.response.headers.set("x-should-retry", "false");
    if (["antigravity", "gemini-cli", "gemini"].includes(provider) &&
        [HTTP_STATUS.UNAUTHORIZED, HTTP_STATUS.FORBIDDEN].includes(result.status)) {
      result.response.headers.set("x-should-retry", "false");
    }
    if (provider === "claude" && (result.status === HTTP_STATUS.UNAUTHORIZED ||
        (result.status === HTTP_STATUS.FORBIDDEN && !resetsAtMs))) {
      result.response.headers.set("x-should-retry", "false");
    }
    if (provider === "anthropic" && credentials?.apiKey && !proxyOptions.vercelRelayUrl &&
        sourceFormat === FORMATS.CLAUDE && providerResponseFormat === FORMATS.CLAUDE) {
      preserveAnthropicRateLimitHeaders(result.response, providerResponse, providerUrl);
    }
    return result;
  }

  // Only the final dispatch can authorize restoration of a wire alias.
  if (copilotNamespaces) toolNameMap = withNativeFunctionNamespaces(toolNameMap, copilotNamespaces);
  if (grokToolNames) {
    toolNameMap ??= new Map();
    for (const [wire, name] of grokToolNames) if (!toolNameMap.has(wire)) toolNameMap.set(wire, name);
  }
  // HTTP 200 can still carry a quota error inside JSON or SSE. Anchor a
  // relative header to receipt, not to the end of a long stream.
  const openCodeReset = openCode && openCodeRetryAt(providerResponse);
  const withQuotaHeader = result => {
    if (result.success && provider === "anthropic" && credentials?.apiKey && !proxyOptions.vercelRelayUrl &&
        sourceFormat === FORMATS.CLAUDE && providerResponseFormat === FORMATS.CLAUDE) {
      preserveAnthropicRateLimitHeaders(result.response, providerResponse, providerUrl);
    }
    if (openCodeReset && result.status === 429 && result.diagnostics?.[OPENCODE_QUOTA]) {
      const seconds = Math.ceil((openCodeReset - Date.now()) / 1000);
      if (seconds > 0) {
        result.resetsAtMs = openCodeReset;
        result.diagnostics.resetsAtMs = openCodeReset;
        result.response.headers.set("Retry-After", String(seconds));
      }
    }
    return result;
  };
  const sharedCtx = { onActivity: pendingAttempt?.touch, provider, model, body, stream, translatedBody, finalBody, requestStartTime, connectionId, apiKey, clientRawRequest,
    onRequestSuccess: compactOperation ? null : onRequestSuccess, serviceTier: responseServiceTier(), usageEventId, usageTimestamp, pxpipe: pxpipeSummary, reqTag, log };
  const appendLog = (extra) => appendRequestLog({ model, provider, connectionId, ...extra }).catch(() => { });
  const finishBufferedResult = result => {
    if (result.success !== false) {
      result.contextWindow = capabilities.contextWindow;
      return withQuotaHeader(result);
    }
    if (provider !== "codex") {
      // A failed conversion after HTTP success may already have incurred
      // generation. Don't replay it through another account or combo seat.
      if (forceNodeStream || openCode || upstreamNoRetry()) result.response.headers.set("x-should-retry", "false");
      return withQuotaHeader(result);
    }
    // An upstream HTTP success with an invalid/failed body may already have
    // incurred work. A buffered client still gets the failure without replay.
    result.response.headers.set("x-should-retry", "false");
    const errorCode = codexQuotaCode(result.diagnostics);
    if (errorCode && result.status === HTTP_STATUS.RATE_LIMITED) {
      const now = Date.now();
      const resetsAtMs = Math.max(codexQuotaResetAtMs(result.diagnostics, now) || 0,
        retryAfterDateMs(providerResponse.headers.get("retry-after"), now) || 0, result.resetsAtMs || 0);
      if (resetsAtMs > now) result.response.headers.set("Retry-After", String(Math.ceil((resetsAtMs - now) / 1000)));
      if (onStreamFailed) void Promise.resolve().then(() => onStreamFailed({
        error: result.error, status: result.status, errorCode, resetsAtMs: resetsAtMs || undefined,
      })).catch(() => log?.warn?.("CODEX", "Could not update account health after a buffered failure"));
    }
    return result;
  };

  // Provider forced streaming but client wants JSON
  if (!clientWantsStream && providerRequiresStreaming) {
    try {
      const result = await handleForcedSSEToJson({ ...sharedCtx, providerResponse, sourceFormat, targetFormat: providerResponseFormat, toolNameMap, customToolNames, appendLog, signal: streamController.signal });
      if (result) { streamController.handleComplete(); return finishBufferedResult(result); }
    } catch (error) {
      streamController.handleComplete();
      if (clientSignal?.aborted || streamController.signal?.aborted) return createErrorResult(499, "Client closed request");
      throw error;
    }
  }

  // Non-streaming response. Stream-only providers normally arrive here only
  // after the SSE-to-JSON handler determined that their upstream returned JSON.
  if (!stream || (!clientWantsStream && providerRequiresStreaming)) {
    try {
      const result = await handleNonStreamingResponse({ ...sharedCtx, providerResponse, sourceFormat, targetFormat: providerResponseFormat, reqLogger, toolNameMap, customToolNames, appendLog, signal: streamController.signal });
      if (retryVetoed(result.response)) return withQuotaHeader(result);
      if (clientSignal?.aborted || streamController.signal?.aborted) return createErrorResult(499, "Client closed request");
      return finishBufferedResult(result);
    } catch (error) {
      if (clientSignal?.aborted || streamController.signal?.aborted) return createErrorResult(499, "Client closed request");
      throw error;
    } finally { streamController.handleComplete(); }
  }

  // Streaming response
  const receipts = bindStreamReceipts(sharedCtx, onStreamFailed, openCodeReset, pendingAttempt);
  const result = await handleStreamingResponse({ ...sharedCtx, providerResponse, sourceFormat, targetFormat: providerResponseFormat,
    userAgent, reqLogger, toolNameMap, customToolNames, streamController, ...receipts });
  if (((forceNodeStream || openCode) && !result.success) || upstreamNoRetry()) result.response.headers.set("x-should-retry", "false");
  // Transfer ownership only for a live body. Setup errors and a stream
  // which already ended are released by the caller's normal finally path.
  if (result.success) result.contextWindow = capabilities.contextWindow;
  if (result.success && onStreamOpen && streamController.isConnected()) streamController.trackLoad(onStreamOpen);
  return withQuotaHeader(result);
}

export function isTokenExpiringSoon(expiresAt, bufferMs = 5 * 60 * 1000) {
  if (!expiresAt) return false;
  const expiryMs = parseTimeMs(expiresAt);
  return expiryMs !== null && expiryMs - Date.now() < bufferMs;
}
