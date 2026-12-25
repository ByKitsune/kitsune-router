import { BaseExecutor, DEFER_RETRY_TO_ROUTER } from "./base.js";
import { CODEX_DEFAULT_INSTRUCTIONS, CODEX_SHORT_INSTRUCTIONS } from "../config/codexInstructions.js";
import { PROVIDERS } from "../config/providers.js";
import { CODEX_CLI_VERSION, CODEX_PROMPT_CACHE_TTLS } from "../config/clientVersions.js";
import { isGpt62Model, isGpt63AstraModel } from "../config/models.js";
import {
  refreshProviderCredentials,
  shouldRefreshCredentials,
} from "../services/oauthCredentialManager.js";
import { normalizeResponsesInput } from "../translator/formats/responsesApi.js";
import { translateOpenAIToolChoice } from "../translator/concerns/openAIToolChoice.js";
import { FORMATS } from "../translator/formats.js";
import { applyThinking, captureThinking, validateThinkingParams } from "../translator/concerns/thinkingUnified.js";
import { prefetchRemoteImages } from "../translator/concerns/prefetch.js";
import { normalizeMediaPart } from "../translator/concerns/multimodal.js";
import { OPENAI_BLOCK, RESPONSES_ITEM, RESPONSES_TOOL } from "../translator/schema/index.js";
import { getModelUpstreamId } from "../config/providerModels.js";
import { getThinkingLevels } from "../providers/thinkingLevels.js";
import { getThinkingContext, setThinkingContext } from "../translator/concerns/thinking.js";
import { CODEX_SSE_PEEK_TIMEOUT_MS, DEFAULT_RETRY_CONFIG, HTTP_STATUS, resolveRetryEntry } from "../config/runtimeConfig.js";
import { CODEX_ENTITLEMENT_DENIAL_TEXT, ERROR_TYPES } from "../config/errorConfig.js";
import { RETRY_INSPECTION, retryVetoResponses } from "../config/accountTransport.js";
import { isRequestValidationError } from "../services/accountFallback.js";
import { classifyProviderAccess } from "../services/providerAccess.js";
import { codexQuotaCode, codexQuotaResetAtMs, codexRetryHints } from "../utils/codexQuota.js";
import { redactClientDiagnostic } from "../utils/clientErrors.js";
import { completeErrorFraming, MAX_UPSTREAM_ERROR_BYTES, parseErrorJson, requestRefusalDetails } from "../utils/error.js";
import { hasResponseWork } from "../utils/incurredUsage.js";
import { createSSEParser, parseSSEEvent } from "../utils/sse.js";
import { dbg } from "../utils/debugLog.js";
import { resolveSessionId } from "../utils/sessionManager.js";
import { stripCodexUnsupportedPatterns } from "../utils/codexToolSchema.js";
import { getOpenAIResponsesEventName } from "../utils/responsesStreamHelpers.js";
import { prepareServiceTierRequest } from "../providers/serviceTiers.js";
import { cloneRequestBody } from "../utils/requestBody.js";

// SSE error patterns inside 200-OK bodies. Some retry same account first; capacity rotates accounts.
const CODEX_SSE_RETRY_CODES = new Set(["server_is_overloaded", "service_unavailable_error"]);
const CODEX_SSE_BILLING_CODES = new Set(["credit_balance_exhausted", "insufficient_quota", "billing_hard_limit_reached"]);
const CODEX_SSE_PREAMBLE = new Set(["response.metadata", "keepalive", "ping"]);
const CODEX_SSE_USER_OUTPUT_EVENTS = new Set([
  "response.output_text.delta",
  "response.refusal.delta",
  "response.function_call_arguments.delta",
  "response.custom_tool_call_input.delta",
  "response.reasoning_summary_text.delta",
  "response.reasoning_text.delta",
]);
// Request-scoped failures that ride inside a 200-OK SSE body. These describe the
// REQUEST, not upstream health, so they must surface as 400 (the client can fix
// the prompt) and must never cool the account down. Observed live: an over-long
// prompt produced `context_length_exceeded` inside the stream; the generic
// `response.failed` branch turned it into 503, the client saw 502 (which it
// treats as retryable), and every healthy account was locked for 30s in turn
// while the request could never succeed.
const CODEX_SSE_CLIENT_ERROR_PATTERNS = [
  "context_length_exceeded",
  "exceeds the context window",
  "maximum context length",
  "context length exceeded",
];
const CODEX_SSE_PEEK_BYTES = 256 * 1024;
const PREPARED_WIRE = Symbol("Codex dispatch wire");
const CODEX_MODEL_CAPACITY_MESSAGE = "Selected model is at capacity. Please try a different model.";

// Server-generated item id prefixes that Codex /responses cannot resolve when store=false
const SERVER_ID_PATTERN = /^(rs|fc|resp|msg)_/;

// Hosted tool types that Codex/OpenAI Responses executes server-side
const CODEX_HOSTED_TOOL_TYPES = new Set([
  "image_generation", "web_search", "web_search_preview", "file_search",
  "computer", "computer_use_preview", "code_interpreter", "mcp", "local_shell",
  "tool_search"
]);

// Responses-native freeform tools carry a name plus format payload and must pass through intact.
const CODEX_PASSTHROUGH_TOOL_TYPES = new Set(["custom"]);

// Allowlist of fields accepted by Codex Responses API — anything else is stripped
const RESPONSES_API_ALLOWLIST = new Set([
  "model", "input", "instructions", "tools", "tool_choice", "stream", "store",
  "reasoning", "service_tier", "include", "prompt_cache_key", "prompt_cache_options", "client_metadata",
  "text", "parallel_tool_calls"
]);

function validateCodexHttpContinuation(body) {
  // The Codex HTTP request is stateless and forces store:false. Dropping a
  // saved-state reference would dispatch a different conversation.
  const param = ["previous_response_id", "conversation"].find(key => body?.[key] != null);
  if (param) {
    throw Object.assign(new Error(`The selected HTTP route does not support ${param}. Resend the full conversation in input without ${param}.`), {
      code: "unsupported_parameter", param,
    });
  }
}

// Convert role=system → role=developer in body.input (keeps content in cacheable prefix)
function convertSystemToDeveloperRole(body) {
  if (!Array.isArray(body.input)) return;
  for (const item of body.input) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const isSystemMsg = item.role === "system" && (!item.type || item.type === "message");
    if (isSystemMsg) item.role = "developer";
  }
}

// Strip server-generated item IDs (rs_/fc_/resp_/msg_) from input — avoids 404 with store=false
function stripStoredItemReferences(body) {
  if (!Array.isArray(body.input)) return;
  body.input = body.input.filter((item) => {
    if (typeof item === "string" && SERVER_ID_PATTERN.test(item)) return false;
    if (item && typeof item === "object" && !Array.isArray(item)) {
      if (item.type === "item_reference") return false;
      // Some clients add a message-only field to every developer item.
      if (item.type === RESPONSES_ITEM.ADDITIONAL_TOOLS &&
          (item.content == null || item.content === "" || (Array.isArray(item.content) && !item.content.length))) {
        delete item.content;
      }
      if (typeof item.id === "string" && SERVER_ID_PATTERN.test(item.id)) delete item.id;
    }
    return true;
  });
}

// Native Responses can introduce tools inside the prefix or through a
// discovery result even when there is no top-level tools list. Only inspect
// real declarations. A function result containing JSON is caller data.
function cleanCodexDeclaration(tool, stats) {
  if (tool?.type === RESPONSES_TOOL.NAMESPACE && Array.isArray(tool.tools)) {
    return { ...tool, tools: tool.tools.map(child => cleanCodexDeclaration(child, stats)) };
  }
  if (tool?.type !== RESPONSES_TOOL.FUNCTION || !tool.parameters) return tool;
  const parameters = stripCodexUnsupportedPatterns(tool.parameters, stats);
  return parameters === tool.parameters ? tool : { ...tool, parameters };
}

// Flatten Chat-Completions tool shape into Responses flat format + filter unsupported tools
function normalizeCodexTools(body, modelId) {
  const patternStats = { removed: 0 };
  const selected = body.tool_choice?.type;
  const checkSelection = selected === RESPONSES_TOOL.FUNCTION || selected === RESPONSES_TOOL.CUSTOM ||
    selected === RESPONSES_TOOL.ALLOWED_TOOLS;
  let declarations;
  for (const item of Array.isArray(body.input) ? body.input : []) {
    if ((item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS || item?.type === RESPONSES_ITEM.TOOL_SEARCH_OUTPUT)
        && Array.isArray(item.tools)) {
      item.tools = item.tools.map(tool => cleanCodexDeclaration(tool, patternStats));
      if (checkSelection) {
        declarations ??= [];
        for (const tool of item.tools) declarations.push(tool);
      }
    }
  }
  if (Array.isArray(body.tools)) body.tools = body.tools.filter((tool) => {
    if (!tool || typeof tool !== "object" || Array.isArray(tool)) return false;
    const type = typeof tool.type === "string" ? tool.type : "";
    if (type === RESPONSES_TOOL.NAMESPACE) {
      if (Array.isArray(tool.tools)) {
        tool.tools = tool.tools.map(child => cleanCodexDeclaration(child, patternStats));
      }
      return true;
    }
    if (type !== "function") {
      // Hosted video-understanding tool: preserve explicit declarations only
      // for gpt-6.3-astra, the model that declares apiVideoUnderstandingTool;
      // other Codex models would reject the unknown hosted type
      // (cheaper-inference/OmniRoute#22723).
      if (type === "video_read") return isGpt63AstraModel(modelId);
      if (CODEX_PASSTHROUGH_TOOL_TYPES.has(type)) return true;
      if (!type || tool.function || typeof tool.name === "string") return false;
      return CODEX_HOSTED_TOOL_TYPES.has(type);
    }
    const fn = tool.function && typeof tool.function === "object" && !Array.isArray(tool.function) ? tool.function : null;
    const rawName = typeof tool.name === "string" ? tool.name : (typeof fn?.name === "string" ? fn.name : "");
    const name = rawName.trim();
    if (!name) return false;
    if (name !== rawName || (fn?.name != null && fn.name !== name)) {
      throw Object.assign(new Error("Provide one exact function name without surrounding whitespace."), {
        code: "unsupported_parameter", param: "tools",
      });
    }
    const description = typeof tool.description === "string" ? tool.description : (typeof fn?.description === "string" ? fn.description : "");
    const parameters = (tool.parameters && typeof tool.parameters === "object" && !Array.isArray(tool.parameters))
      ? tool.parameters
      : (fn?.parameters && typeof fn.parameters === "object" && !Array.isArray(fn.parameters) ? fn.parameters : { type: "object", properties: {} });
    // Native omission and null are distinct. Chat defaults are resolved by
    // the Chat translator, not by this shared native serializer.
    const deferLoading = tool.defer_loading;
    const strict = Object.hasOwn(tool, "strict") ? tool.strict : fn?.strict;
    for (const k of Object.keys(tool)) delete tool[k];
    tool.type = RESPONSES_TOOL.FUNCTION;
    // Long names are shortened reversibly by the translator. Truncating a
    // native name here could silently address a different declared function.
    tool.name = name;
    if (description) tool.description = description;
    tool.parameters = stripCodexUnsupportedPatterns(parameters, patternStats);
    if (typeof strict === "boolean" || strict === null) tool.strict = strict;
    if (typeof deferLoading === "boolean") tool.defer_loading = deferLoading;
    return true;
  });
  if (patternStats.removed > 0) {
    dbg("CODEX", `stripped ${patternStats.removed} unsupported tool schema constraint(s)`);
  }
  if (body.tool_choice && typeof body.tool_choice === "object") {
    if (declarations && Array.isArray(body.tools)) for (const tool of body.tools) declarations.push(tool);
    body.tool_choice = translateOpenAIToolChoice(body.tool_choice, declarations ?? body.tools, FORMATS.CODEX);
  }
}

// Resolve prompt-cache session id: client session → assistant-text-hash → workspaceId → connection
function resolveCacheSessionId(body, credentials) {
  return resolveSessionId({
    headers: credentials?.rawHeaders,
    body,
    connectionId: credentials?.connectionId,
    workspaceId: credentials?.providerSpecificData?.workspaceId,
    scope: "codex"
  });
}


function codexSseErrorResponse(status, message, { errorCode = null, param = null, retryAfter = null, veto = false } = {}) {
  // Keep the error `code` meaningful so callers can branch on it. The previous
  // single "upstream_error" value made a context overflow indistinguishable
  // from a genuine gateway fault.
  const { type, code: defaultCode } = ERROR_TYPES[status];
  const code = errorCode ?? (status === HTTP_STATUS.BAD_REQUEST ? type : defaultCode);
  return new Response(JSON.stringify({
    error: {
      message,
      type,
      code,
      ...(param ? { param } : {}),
    }
  }), {
    status,
    headers: { "Content-Type": "application/json",
      ...(veto ? { "x-should-retry": "false" } : retryAfter ? { "Retry-After": retryAfter } : {}) },
  });
}

// Keep even incomplete accounting on the original stream; only the final
// handler knows how to merge it. `response.text` can be an output format.
function hasCodexWork(data, error) {
  for (const value of [data, data.response, error]) {
    if (value?.usage != null || value?.usageMetadata != null || value?.usage_metadata != null ||
        (value?.output != null && !Array.isArray(value.output)) || value?.output_text || value?.encrypted_content ||
        value?.refusal || (typeof value?.text === "string" && value.text) || value?.content?.length) return true;
  }
  return hasResponseWork(data) || (error && error !== data.error && hasResponseWork(error));
}

function onlySseWhitespaceOrComments(chunks) {
  let comment = false;
  for (const chunk of chunks) {
    for (const byte of chunk) {
      if (byte === 10 || byte === 13) comment = false;
      else if (byte === 58) comment = true;
      else if (!comment && byte !== 32 && byte !== 9) return false;
    }
  }
  return true;
}

function isEmptyCodexOpener(type, data) {
  if (CODEX_SSE_USER_OUTPUT_EVENTS.has(type)) return data.delta === "";
  const item = data.item;
  return type === "response.output_item.added" && item?.type === RESPONSES_ITEM.REASONING &&
    Array.isArray(item.summary) && !item.summary.length && !item.encrypted_content &&
    (item.content == null || Array.isArray(item.content) && !item.content.length);
}

function codexSseFailure(type, error, now) {
  // Ask the same classifier as HTTP and late-stream errors. Pass only native
  // evidence to Core so a provider cannot inject an internal account decision.
  const denial = classifyProviderAccess("codex", 200, { error });
  const refusal = !denial?.providerAccessFailure && requestRefusalDetails(error, "codex");
  if (refusal) return { matched: refusal.code, status: refusal.status, message: refusal.message,
    errorCode: refusal.code, veto: true };
  if (denial) {
    const rawCode = error.code ?? error.error_code ?? (typeof error.error === "string" ? error.error : error.type);
    // The exact official-client refusal has no native code. It is never
    // proof of a ban, even if its envelope contains a conflicting code.
    const typed = denial.requestScoped ? classifyProviderAccess("codex", 200, { error: { code: rawCode } }) : denial;
    const code = denial.requestScoped && !typed?.requestScoped ? "official_client_required" : rawCode.trim().toLowerCase();
    return { matched: code, status: denial.status, message: denial.message, errorCode: code, veto: true };
  }

  const text = typeof error.message === "string" ? error.message : typeof error.detail === "string" ? error.detail : "";
  const diagnostic = text.length <= MAX_UPSTREAM_ERROR_BYTES ? text : "";
  const lower = diagnostic.trim().toLowerCase();
  const message = redactClientDiagnostic(diagnostic);
  const validation = isRequestValidationError(400, diagnostic, { code: error.code, type: error.type });
  if (validation || CODEX_SSE_CLIENT_ERROR_PATTERNS.some(pattern => lower.includes(pattern))) {
    return { matched: "invalid_request", status: HTTP_STATUS.BAD_REQUEST, message: message || "Invalid request",
      errorCode: isRequestValidationError(400, null, { code: error.code }) ? error.code : null,
      param: typeof error.param === "string" && error.param.length <= 128 ? error.param : null };
  }
  const quotaCode = codexQuotaCode(error);
  if (quotaCode) {
    return { matched: quotaCode, status: HTTP_STATUS.RATE_LIMITED, errorCode: quotaCode,
      message: message || "Codex usage limit reached", resetsAtMs: codexQuotaResetAtMs(error, now) };
  }
  const billing = [error.code, error.type].find(value => CODEX_SSE_BILLING_CODES.has(value));
  if (billing) return { matched: billing, status: HTTP_STATUS.PAYMENT_REQUIRED,
    message: "The Codex account has insufficient credits.", errorCode: billing };

  // Don't search rejected arguments, arbitrary objects or quoted examples.
  const entitlement = /^the (['"`])[^'"`\r\n]{1,256}\1 model is (.+?)\.?$/.exec(lower);
  if (entitlement?.[2] === CODEX_ENTITLEMENT_DENIAL_TEXT) {
    return { matched: "model_entitlement", status: HTTP_STATUS.BAD_REQUEST, message, accountFallback: true };
  }
  // Generic outage prose must not outrank an unrelated typed rejection.
  const generic = (error.code == null || error.code === "server_error") &&
    (error.type == null || error.type === "error" || error.type === "response.failed" ||
     error.type === "server_error" || CODEX_SSE_RETRY_CODES.has(error.type));
  const capacity = error.code === "model_at_capacity" ||
    (generic && /^selected model is at capacity(?:\. please try a different model)?\.?$/.test(lower));
  const overload = CODEX_SSE_RETRY_CODES.has(error.code) ? error.code : generic &&
    ([error.type, lower].find(value => CODEX_SSE_RETRY_CODES.has(value)) ||
      (lower === "our servers are currently overloaded. please try again later." && "server_is_overloaded"));
  if (!capacity && !overload) return null;
  return { matched: capacity ? "model_at_capacity" : overload, status: HTTP_STATUS.SERVICE_UNAVAILABLE,
    accountFallback: capacity || type === "response.failed", message: message || (capacity ? CODEX_MODEL_CAPACITY_MESSAGE : overload) };
}

function waitForCodexRetry(delayMs, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Codex Executor - handles OpenAI Codex API (Responses API format)
 * Automatically injects default instructions if missing
 */
export class CodexExecutor extends BaseExecutor {
  constructor() {
    super("codex", PROVIDERS.codex);
  }

  /**
   * Resolve identity from this request, never from a previous executor call.
   */
  buildHeaders(credentials, stream = true, url, model, body = null) {
    const headers = super.buildHeaders(credentials, stream);
    const sid = resolveCacheSessionId(body, credentials);
    headers["session_id"] = sid;
    headers["session-id"] = sid;
    headers["version"] = CODEX_CLI_VERSION;
    // Identify client type to Codex backend (matches official codex CLI)
    if (!headers["originator"]) headers["originator"] = "codex_cli_rs";
    // Account/workspace binding header — required when multiple Codex accounts
    // are configured. OAuth import stores ChatGPT account ID as chatgptAccountId;
    // older/custom rows may use workspaceId/accountId. Prefer explicit workspaceId
    // but fall back to chatgptAccountId so requests don't cross-bind to the wrong
    // OpenAI account and surface as token_invalid after adding another account.
    const accountId =
      credentials?.providerSpecificData?.workspaceId ||
      credentials?.providerSpecificData?.chatgptAccountId ||
      credentials?.providerSpecificData?.accountId;
    if (typeof accountId === "string" && accountId && !headers["ChatGPT-Account-ID"]) {
      headers["ChatGPT-Account-ID"] = accountId;
    }
    return headers;
  }

  buildUrl(model, stream, urlIndex = 0, credentials = null, requestContext = null) {
    const base = super.buildUrl(model, stream, urlIndex, credentials);
    return requestContext?.compact === true ? `${base}/compact` : base;
  }

  async refreshCredentials(credentials, log, proxyOptions = null, signal = null) {
    signal?.throwIfAborted();
    if (!credentials?.refreshToken) return null;
    const refreshed = await refreshProviderCredentials("codex", credentials, log, proxyOptions, signal);
    signal?.throwIfAborted();
    return refreshed;
  }

  needsRefresh(credentials) {
    return shouldRefreshCredentials("codex", credentials);
  }

  /**
   * Prefetch remote image URLs and inline them as base64 data URIs.
   * Runs before execute() because Codex backend cannot fetch remote images.
   * Mutates body.input in place.
   */
  async prefetchImages(body, options = {}) {
    if (!Array.isArray(body?.input) || options.signal?.aborted) return;
    for (const item of body.input) {
      const parts = item?.type === RESPONSES_ITEM.FUNCTION_CALL_OUTPUT || item?.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT
        ? item.output : item?.content;
      if (!Array.isArray(parts)) continue;
      for (let index = 0; index < parts.length; index++) {
        const part = parts[index];
        if (part?.type !== OPENAI_BLOCK.IMAGE_URL && part?.type !== RESPONSES_ITEM.INPUT_IMAGE) continue;
        const image = normalizeMediaPart(part);
        if (!image) continue;
        parts[index] = { ...part, type: RESPONSES_ITEM.INPUT_IMAGE,
          image_url: image.image_url.url, detail: image.image_url.detail || "auto" };
      }
    }
    await prefetchRemoteImages(body, FORMATS.CODEX, FORMATS.CODEX, { timeoutMs: 15000, ...options });
  }

  async execute(args) {
    args.signal?.throwIfAborted();
    validateCodexHttpContinuation(args.body);
    // URL selection happens before transformation in BaseExecutor. Never use
    // a shared executor flag or consume the app's marker for a later auth retry.
    args = { ...args, body: cloneRequestBody(args.body),
      requestContext: { ...args.requestContext, compact: args.body?._compact === true } };
    // BaseExecutor re-enters transformRequest for HTTP retries, as does the
    // SSE loop below. Prepare the private clone once: a second pass would
    // reinterpret compact requests and prepend another developer instruction.
    Object.defineProperty(args.body, PREPARED_WIRE, { value: null, writable: true });
    await this.prefetchImages(args.body, { signal: args.signal, required: true });

    // Retry loop for SSE-level overloaded errors (200 OK body contains event: error)
    // Reuses 503 retry config — same semantic: upstream temporarily unavailable
    const nativeResponsesStream = args.sourceFormat === FORMATS.OPENAI_RESPONSES && args.clientWantsStream === true;
    const retryConfig = { ...DEFAULT_RETRY_CONFIG, ...this.config.retry };
    const { attempts, delayMs } = resolveRetryEntry(retryConfig[503]);
    let attempt = 0;
    while (true) {
      args.signal?.throwIfAborted();
      const result = await super.execute(args);
      const peek = await this._peekSseTransientError(result.response, args.signal, nativeResponsesStream);
      if (!peek.matched) {
        // Replace body with re-assembled stream (prefix bytes already read + rest)
        if (peek.replacementBody) {
          result.response = new Response(peek.replacementBody, {
            status: result.response.status,
            statusText: result.response.statusText,
            headers: result.response.headers,
          });
          if (peek.veto) result.response.headers.set("x-should-retry", "false");
        }
        return result;
      }
      args.signal?.throwIfAborted();
      // The outer generic 5xx loop must never repeat this decision. A
      // provider deadline belongs to the router, not a same-account sleep.
      result.skipAccountRetry = true;
      const budget = args.attemptBudget;
      const stop = () => {
        result.response = codexSseErrorResponse(peek.status, peek.message, peek);
        return result;
      };
      if (args.transport) peek.veto = true;
      if (peek.status !== HTTP_STATUS.SERVICE_UNAVAILABLE || peek.veto || peek.accountFallback ||
          nativeResponsesStream || peek.retryAfter || attempt >= attempts ||
          (budget && (!budget.canRetry(503) || budget.expired(delayMs)))) return stop();

      attempt++;
      args.log?.debug?.("RETRY", `CODEX | SSE "${peek.matched}" retry ${attempt}/${attempts} after ${delayMs / 1000}s`);
      await waitForCodexRetry(delayMs, args.signal);
      if (budget?.expired()) return stop();
    }
  }

  // A native client gets its first complete startup event immediately.
  // Inspect already queued bytes, but never wait for the next network chunk
  // once that event is ready. Other callers use the original bounded window.
  async _peekSseTransientError(response, signal, nativeResponsesStream) {
    if (response?.status !== 200 || !response.body || response.headers.has("content-range") ||
        response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "text/event-stream") {
      return { matched: null };
    }
    signal?.throwIfAborted();
    const reader = response.body.getReader();
    const parser = createSSEParser({ responses: true, allowIndentedData: true, maxEventChars: CODEX_SSE_PEEK_BYTES });
    const chunks = [];
    const http = codexRetryHints(response.headers);
    const veto = http.veto || retryVetoResponses.has(response);
    let received = 0;
    let pendingRead = null;
    let ended = false;
    let readError = null;
    let failure = null;
    let pairedReceipt = false;
    let startupId = null;
    let accepted = false;

    const inspectFrame = frame => {
      const name = frame.event?.trim();
      if (!frame.data.trim()) return name && !CODEX_SSE_PREAMBLE.has(name);
      const data = parseSSEEvent(frame);
      if (failure && data.done) return false;
      const type = getOpenAIResponsesEventName(name, data);
      const snapshot = data.response;
      const error = data.error ?? snapshot?.error;
      if (hasCodexWork(data, error)) {
        // Keep both halves in the same parser window if the bounded peek
        // already read the receipt from a second queued transport chunk.
        pairedReceipt = !!failure && type === "response.failed" && !!(snapshot?.usage || data.usage || error?.usage);
        return true;
      }
      if (type === "response.created" || type === "response.in_progress" || type === "response.queued") {
        if (error || data.item || data.part || data.delta ||
            (snapshot?.status != null && !["in_progress", "queued"].includes(snapshot.status))) return true;
        if (failure || snapshot?.id == null) return false;
        if (typeof snapshot.id !== "string" || !snapshot.id || (startupId && startupId !== snapshot.id)) return true;
        startupId = snapshot.id;
        // A bare ID is ambiguous. Only a known-empty, still pending
        // handshake can precede an unbound billing/overload rejection.
        accepted ||= !Array.isArray(snapshot.output) || snapshot.status == null;
        return nativeResponsesStream && accepted;
      }
      if (!error && CODEX_SSE_PREAMBLE.has(type)) return !!(data.item || data.part || data.delta);
      if (!error && isEmptyCodexOpener(type, data)) return false;
      // Unknown events, malformed data, unrecognized outputs (including
      // hosted tools), sentinels and correlated failures commit the wire.
      const failed = type === "response.failed";
      const unbound = type === "error" || (!type && error) || (name === "error" && !type?.startsWith("response."));
      if (accepted || (!failed && !unbound) || (!failure && startupId && (failed || snapshot?.id || data.response_id || error?.response_id)) ||
          data.item || data.part || data.delta) return true;

      const diagnostic = error ?? data;
      if (!diagnostic || typeof diagnostic !== "object" || Array.isArray(diagnostic)) return true;
      const now = Date.now();
      const decision = codexSseFailure(type, diagnostic, now);
      if (!decision || (veto && !decision.veto)) return true;
      let reset = Math.max(http.retryAt || 0, decision.resetsAtMs || 0, failure?.resetsAtMs || 0);
      for (const value of [data, snapshot, error]) {
        if (!value) continue;
        if (value.retryable === false || value.should_retry === false) decision.veto = true;
        if (value.headers) {
          const hints = codexRetryHints(value.headers, now);
          if (hints.veto) decision.veto = true;
          reset = Math.max(reset, hints.retryAt || 0);
        }
      }
      // Some gateways pair an error with response.failed. Inspect already
      // available trailing frames for usage before discarding either event.
      if (failure && !decision.veto && decision.status !== failure.status) return true;
      if (!failure || decision.veto) failure = decision;
      if (startupId) failure.accountFallback = true;
      failure.resetsAtMs = reset;
      return false;
    };

    const deadline = Symbol("peek deadline");
    const deadlineAt = performance.now() + CODEX_SSE_PEEK_TIMEOUT_MS;
    let timer;
    let onAbort;
    const deadlinePromise = new Promise(resolve => {
      timer = setTimeout(() => resolve(deadline), CODEX_SSE_PEEK_TIMEOUT_MS);
    });
    const abortPromise = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    const cancelReader = reason => {
      // The underlying source can leave its cancellation acknowledgement pending.
      try { void reader.cancel(reason).catch(() => {}); } catch { /* The upstream may already have errored. */ }
      finally { try { reader.releaseLock(); } catch { /* Already released. */ } }
    };

    try {
      // A stream of immediately resolved zero-byte reads can starve timers.
      readPrefix: while (received < CODEX_SSE_PEEK_BYTES && chunks.length < RETRY_INSPECTION.maxChunks && performance.now() < deadlineAt) {
        signal?.throwIfAborted();
        pendingRead = reader.read();
        const readyOnly = veto || failure || (nativeResponsesStream && startupId);
        const result = await Promise.race([pendingRead, readyOnly ? deadline : deadlinePromise, abortPromise]);
        signal?.throwIfAborted();
        if (result === deadline) break;
        pendingRead = null;
        ended = result.done;
        const remaining = CODEX_SSE_PEEK_BYTES - received;
        if (!ended) {
          chunks.push(result.value);
          received += result.value.byteLength;
        }
        try {
          const frames = ended ? parser.end() : parser.feed(result.value.byteLength > remaining
            ? result.value.subarray(0, remaining) : result.value);
          for (const frame of frames) {
            if (inspectFrame(frame)) {
              failure = null;
              break readPrefix;
            }
          }
        } catch (error) {
          // Invalid UTF-8, framing or JSON is not a definitive rejection.
          // Let the ordinary stream parser see the unchanged bytes.
          if (!(error instanceof SyntaxError || error instanceof TypeError || error instanceof RangeError)) throw error;
          failure = null;
          break;
        }
        if (ended) {
          if (!failure && !veto && onlySseWhitespaceOrComments(chunks)) {
            failure = { matched: "empty_stream", accountFallback: true, status: HTTP_STATUS.SERVICE_UNAVAILABLE,
              message: "Codex stream ended without output" };
          }
          break;
        }
      }
    } catch (error) {
      if (signal?.aborted) {
        cancelReader(signal.reason);
        throw signal.reason;
      }
      failure = null;
      readError = error;
      dbg("CODEX", "SSE inspection ended on an upstream read error");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }

    if (failure && received < CODEX_SSE_PEEK_BYTES && chunks.length < RETRY_INSPECTION.maxChunks &&
        !parser.getStats().pendingChars && completeErrorFraming(response, received)) {
      cancelReader();
      const now = Date.now();
      const reset = failure.resetsAtMs || http.retryAt;
      if (!failure.veto && failure.status !== HTTP_STATUS.BAD_REQUEST && reset > now) {
        failure.retryAfter = String(Math.ceil((reset - now) / 1000));
      }
      return failure;
    }

    let finished = false;
    let onReplayAbort;
    const finish = () => {
      finished = true;
      signal?.removeEventListener("abort", onReplayAbort);
      try { reader.releaseLock(); } catch { /* Cancellation may still own a pending read. */ }
    };
    const replacementBody = new ReadableStream({
      start(controller) {
        if (pairedReceipt && chunks.length > 1 && received <= CODEX_SSE_PEEK_BYTES) {
          controller.enqueue(Buffer.concat(chunks, received));
        } else {
          for (const chunk of chunks) controller.enqueue(chunk);
        }
        if (ended) {
          finish();
          controller.close();
          return;
        }
        onReplayAbort = () => {
          if (finished) return;
          finished = true;
          signal.removeEventListener("abort", onReplayAbort);
          controller.error(signal.reason);
          cancelReader(signal.reason);
        };
        signal?.addEventListener("abort", onReplayAbort, { once: true });
        if (signal?.aborted) onReplayAbort();
      },
      async pull(controller) {
        try {
          if (readError) throw readError;
          const read = pendingRead || reader.read();
          pendingRead = null;
          const { done, value } = await read;
          if (finished) return;
          if (done) {
            finish();
            controller.close();
          } else controller.enqueue(value);
        } catch (error) {
          if (finished) return;
          finish();
          controller.error(error);
        }
      },
      cancel(reason) {
        finished = true;
        signal?.removeEventListener("abort", onReplayAbort);
        cancelReader(reason);
      },
    });
    return { matched: null, replacementBody, veto };
  }

  computeRetryDelay(response) {
    const hints = codexRetryHints(response.headers);
    if (hints.veto) retryVetoResponses.add(response);
    if (hints.veto || hints.retryAt) return DEFER_RETRY_TO_ROUTER;
  }

  // Codex reports some specific quota failures with a generic HTTP 400.
  parseError(response, bodyText, generic) {
    if ([400, 403, 429].includes(response.status) && bodyText && !generic?.noReplay) {
      const payload = parseErrorJson(bodyText);
      const error = payload?.error || payload?.response?.error || payload?.body?.error || payload;
      const code = codexQuotaCode(error);
      if (code) {
        const now = Date.now();
        const http = codexRetryHints(response.headers, now);
        if (http.veto || error.retryable === false || (error.headers && codexRetryHints(error.headers, now).veto)) retryVetoResponses.add(response);
        return {
          status: HTTP_STATUS.RATE_LIMITED, type: "rate_limit_error", code,
          message: error.message || "Codex usage limit reached",
          resetsAtMs: Math.max(codexQuotaResetAtMs(error, now) || 0, http.retryAt || 0) || null,
        };
      }
    }
    return super.parseError(response, bodyText, generic);
  }

  /**
   * Transform request before sending - inject default instructions if missing.
   * Image fetching is handled separately in prefetchImages() so this stays sync.
   */
  transformRequest(model, body, stream, credentials) {
    if (body[PREPARED_WIRE]) return body[PREPARED_WIRE];
    // Capture the requested ID before upstream mapping strips speed/review
    // variants, so `-fast`/`-ultrafast` IDs can imply their service tier.
    const requestedModel = body.model || model;
    validateCodexHttpContinuation(body);
    // Preserve the caller's native cache policy rather than silently lowering
    // it to the upstream default. Other API surfaces have different lifetime
    // vocabularies, so reject unsupported intent before dispatch.
    if (body.prompt_cache_retention != null) {
      throw Object.assign(new Error("Codex does not support prompt_cache_retention. Use prompt_cache_options.ttl instead."), {
        code: "unsupported_parameter", param: "prompt_cache_retention",
      });
    }
    if (body.prompt_cache_options !== undefined) {
      const options = body.prompt_cache_options;
      if (!options || typeof options !== "object" || Array.isArray(options)
        || Object.keys(options).length !== 1 || !Object.hasOwn(options, "ttl")
        || !CODEX_PROMPT_CACHE_TTLS.includes(options.ttl)) {
        throw Object.assign(new Error(`Codex prompt_cache_options must contain only ttl (${CODEX_PROMPT_CACHE_TTLS.join(" or ")}).`), {
          code: "unsupported_parameter", param: "prompt_cache_options",
        });
      }
    }
    validateThinkingParams(this.provider, getModelUpstreamId("cx", body.model || model), body, FORMATS.OPENAI_RESPONSES, body.model || model);
    const isCompact = body._compact === true;
    delete body._compact;
    // Resolve conversation-stable session_id (priority: body → assistant-text → workspace → machine)
    const sessionId = resolveCacheSessionId(body, credentials);
    // Convert string input to array format (Codex API requires input as array)
    const normalized = normalizeResponsesInput(body.input);
    if (normalized) body.input = normalized;

    // Ensure input is present and non-empty (Codex API rejects empty input)
    if (!body.input || (Array.isArray(body.input) && body.input.length === 0)) {
      body.input = [{ type: "message", role: "user", content: [{ type: "input_text", text: "..." }] }];
    }

    // Keep system prompts in body.input as role=developer so they stay in the cacheable prefix
    convertSystemToDeveloperRole(body);
    // Strip server-generated item IDs (rs_/fc_/resp_/msg_) — Codex /responses can't resolve when store=false
    stripStoredItemReferences(body);
    // Flatten function tools + drop unsupported types
    normalizeCodexTools(body, getModelUpstreamId("cx", body.model || model));

    // Ensure streaming is enabled (Codex API requires it)
    body.stream = true;

    // Caller system prompts arrive via `instructions`, which upstream does
    // not prefix-cache (non-Lite Codex models). Move a caller-supplied
    // instructions string into a leading developer input item — the
    // cacheable prefix position the translator already uses for positioned
    // instructions — and leave one short constant line behind. Compact
    // requests keep the legacy shape; no caller instructions still get the
    // Codex defaults (decolua/9router#6124).
    if (!isCompact && typeof body.instructions === "string" && body.instructions.trim() !== ""
      && body.instructions !== CODEX_DEFAULT_INSTRUCTIONS && Array.isArray(body.input)) {
      body.input.unshift({
        type: "message", role: "developer",
        content: [{ type: "input_text", text: body.instructions }],
      });
      body.instructions = CODEX_SHORT_INSTRUCTIONS;
    } else if (!body.instructions || body.instructions.trim() === "") {
      body.instructions = CODEX_DEFAULT_INSTRUCTIONS;
    }

    // Ensure store is false (Codex requirement)
    body.store = false;

    // Inject prompt_cache_key for stable Codex prompt caching
    if (!body.prompt_cache_key && sessionId) {
      body.prompt_cache_key = sessionId;
    }

    // Map virtual Codex review models to the upstream Codex model before suffix parsing.
    body.model = getModelUpstreamId("cx", body.model || model);

    // Consume legacy effort suffixes such as gpt-5.3-codex-high.
    const effortLevels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];
    let modelEffort = null;
    for (const level of effortLevels) {
      if (body.model.endsWith(`-${level}`)) {
        modelEffort = level;
        // Strip suffix from model name for actual API call
        body.model = body.model.replace(`-${level}`, '');
        break;
      }
    }

    if (modelEffort) validateThinkingParams(this.provider, body.model, { reasoning: { effort: modelEffort } }, FORMATS.OPENAI_RESPONSES);
    const thinkingIntent = captureThinking(body);
    if (thinkingIntent) applyThinking(FORMATS.OPENAI_RESPONSES, body.model, body, this.provider, thinkingIntent);

    // Native reasoning options do not imply an effort; resolve it independently.
    if (!body.reasoning || typeof body.reasoning !== "object" || Array.isArray(body.reasoning)) {
      body.reasoning = {};
    }
    if (body.reasoning.effort === undefined) {
      const defaultEffort = getThinkingLevels(this.provider, body.model)?.includes("low") ? "low" : undefined;
      body.reasoning.effort = body.reasoning_effort || modelEffort || defaultEffort;
    }
    if (body.reasoning.effort !== undefined) body.reasoning.effort = String(body.reasoning.effort).trim().toLowerCase();
    // These Codex models opt into summaries through the reasoning request.
    if (body.reasoning.summary === undefined && !isGpt62Model(body.model) && !isGpt63AstraModel(body.model)) {
      body.reasoning.summary = "auto";
    }
    delete body.reasoning_effort;

    // Include reasoning encrypted content (required by Codex backend for reasoning models)
    if (body.reasoning && body.reasoning.effort && body.reasoning.effort !== 'none') {
      if (body.include != null && (!Array.isArray(body.include) || body.include.some(value => typeof value !== "string"))) {
        throw Object.assign(new Error("Codex include must be an array of strings; resend the requested response fields in that form."), { code: "unsupported_parameter", param: "include" });
      }
      body.include = [...new Set([...(body.include || []), "reasoning.encrypted_content"])];
    }

    // Remove unsupported parameters for Codex API
    delete body.temperature;
    delete body.top_p;
    delete body.frequency_penalty;
    delete body.presence_penalty;
    delete body.logprobs;
    delete body.top_logprobs;
    delete body.n;
    delete body.seed;
    delete body.max_tokens;
    delete body.max_completion_tokens;
    delete body.max_output_tokens; // Responses API clients send this but Codex rejects it
    delete body.user; // Cursor sends this but Codex doesn't support it
    delete body.metadata; // Cursor sends this but Codex doesn't support it
    delete body.stream_options; // Cursor sends this but Codex doesn't support it
    delete body.safety_identifier; // Droid CLI sends this but Codex doesn't support it

    const serviceTier = prepareServiceTierRequest(this.provider, requestedModel, body, null, credentials);

    // Final allowlist filter — strip any unknown field that could trigger upstream "routing_unsupported"
    for (const k of Object.keys(body)) {
      if (!RESPONSES_API_ALLOWLIST.has(k)) delete body[k];
    }

    // Keep the historical in-place tool/schema normalization contract, but do
    // not erase a Standard/Auto selection on the reusable attempt body. Only
    // the wire copy lowers the sentinel/alias or inserts a catalog default.
    const wireTier = serviceTier.wireServiceTier ?? undefined;
    const wireBody = wireTier === body.service_tier ? body : { ...body };
    const thinkingContext = getThinkingContext(body);
    if (wireBody !== body && thinkingContext) setThinkingContext(wireBody, thinkingContext);
    if (wireTier === undefined) delete wireBody.service_tier;
    else wireBody.service_tier = wireTier;
    if (Object.hasOwn(body, PREPARED_WIRE)) body[PREPARED_WIRE] = wireBody;
    return wireBody;
  }
}
