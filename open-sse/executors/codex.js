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
import { FORMATS } from "../translator/formats.js";
import { applyThinking, captureThinking, validateThinkingParams } from "../translator/concerns/thinkingUnified.js";
import { prefetchRemoteImages } from "../translator/concerns/prefetch.js";
import { normalizeMediaPart } from "../translator/concerns/multimodal.js";
import { OPENAI_BLOCK, RESPONSES_ITEM, RESPONSES_TOOL } from "../translator/schema/index.js";
import { getModelUpstreamId } from "../config/providerModels.js";
import { getThinkingLevels } from "../providers/thinkingLevels.js";
import { getThinkingContext, setThinkingContext } from "../translator/concerns/thinking.js";
import { CODEX_SSE_PEEK_TIMEOUT_MS, DEFAULT_RETRY_CONFIG, HTTP_STATUS, resolveRetryEntry } from "../config/runtimeConfig.js";
import { ERROR_TYPES } from "../config/errorConfig.js";
import { isRequestRefusal, isRequestValidationError, retryAfterDateMs } from "../services/accountFallback.js";
import { codexQuotaCode, codexQuotaResetAtMs } from "../utils/codexQuota.js";
import { dbg } from "../utils/debugLog.js";
import { resolveSessionId } from "../utils/sessionManager.js";
import { stripCodexUnsupportedPatterns } from "../utils/codexToolSchema.js";
import { getOpenAIResponsesEventName, isOpenAIResponsesTerminalEvent } from "../utils/responsesStreamHelpers.js";
import { prepareServiceTierRequest } from "../providers/serviceTiers.js";
import { cloneRequestBody } from "../utils/requestBody.js";
import { captureResponsesReasoning } from "../translator/concerns/reasoning.js";

// SSE error patterns inside 200-OK bodies. Some retry same account first; capacity rotates accounts.
const CODEX_SSE_RETRY_CODES = new Set(["server_is_overloaded", "service_unavailable_error"]);
const CODEX_SSE_BILLING_CODES = new Set(["credit_balance_exhausted", "insufficient_quota"]);
const CODEX_SSE_ACCOUNT_FALLBACK_PATTERNS = [
  "selected model is at capacity",
  "model_at_capacity",
  "not supported when using codex with a chatgpt account",
];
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
      if (typeof item.id === "string" && SERVER_ID_PATTERN.test(item.id)) delete item.id;
    }
    return true;
  });
}

// Native Responses can introduce tools inside the prefix or through a
// discovery result even when there is no top-level tools list. Only inspect
// real declarations. A function result containing JSON is caller data.
function cleanCodexDeclaration(tool, stats, validNames) {
  if (tool?.type === RESPONSES_TOOL.NAMESPACE && Array.isArray(tool.tools)) {
    return { ...tool, tools: tool.tools.map(child => cleanCodexDeclaration(child, stats, validNames)) };
  }
  const name = typeof tool?.name === "string" ? tool.name.trim().slice(0, 128) : "";
  if (name) validNames.add(name);
  if (tool?.type !== RESPONSES_TOOL.FUNCTION || !tool.parameters) return tool;
  const parameters = stripCodexUnsupportedPatterns(tool.parameters, stats);
  return parameters === tool.parameters ? tool : { ...tool, parameters };
}

// Flatten Chat-Completions tool shape into Responses flat format + filter unsupported tools
function normalizeCodexTools(body, modelId) {
  const validNames = new Set();
  const patternStats = { removed: 0 };
  for (const item of Array.isArray(body.input) ? body.input : []) {
    if ((item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS || item?.type === RESPONSES_ITEM.TOOL_SEARCH_OUTPUT)
        && Array.isArray(item.tools)) {
      item.tools = item.tools.map(tool => cleanCodexDeclaration(tool, patternStats, validNames));
    }
  }
  if (!Array.isArray(body.tools)) return;
  body.tools = body.tools.filter((tool) => {
    if (!tool || typeof tool !== "object" || Array.isArray(tool)) return false;
    const type = typeof tool.type === "string" ? tool.type : "";
    if (type === RESPONSES_TOOL.NAMESPACE) {
      if (Array.isArray(tool.tools)) {
        tool.tools = tool.tools.map(child => cleanCodexDeclaration(child, patternStats, validNames));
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
    const description = typeof tool.description === "string" ? tool.description : (typeof fn?.description === "string" ? fn.description : "");
    const parameters = (tool.parameters && typeof tool.parameters === "object" && !Array.isArray(tool.parameters))
      ? tool.parameters
      : (fn?.parameters && typeof fn.parameters === "object" && !Array.isArray(fn.parameters) ? fn.parameters : { type: "object", properties: {} });
    // Capture strict before the delete loop clears it: rebuilding the flat
    // declaration without it silently lost both false and true (9router #4543,
    // fixes #4542 — losing strict:false let upstream defaults change
    // optional-argument behavior).
    const deferLoading = tool.defer_loading;
    const strict = typeof tool.strict === "boolean" ? tool.strict : fn?.strict;
    for (const k of Object.keys(tool)) delete tool[k];
    tool.type = "function";
    tool.name = name.slice(0, 128);
    if (description) tool.description = description;
    tool.parameters = stripCodexUnsupportedPatterns(parameters, patternStats);
    if (typeof strict === "boolean") tool.strict = strict;
    if (typeof deferLoading === "boolean") tool.defer_loading = deferLoading;
    validNames.add(name);
    return true;
  });
  if (patternStats.removed > 0) {
    dbg("CODEX", `stripped ${patternStats.removed} unsupported tool schema constraint(s)`);
  }
  // Drop tool_choice if it references an unknown function name
  if (body.tool_choice && typeof body.tool_choice === "object" && !Array.isArray(body.tool_choice)) {
    if (body.tool_choice.type === "function") {
      const n = typeof body.tool_choice.name === "string" ? body.tool_choice.name.trim() : "";
      if (!n || !validNames.has(n)) delete body.tool_choice;
    }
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


function findNestedMessage(value, depth = 0) {
  if (!value || depth > 6 || typeof value === "string") return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findNestedMessage(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof value !== "object") return null;
  if (typeof value.message === "string" && value.message.trim()) return value.message;
  if (typeof value.error?.message === "string" && value.error.message.trim()) return value.error.message;
  if (typeof value.response?.error?.message === "string" && value.response.error.message.trim()) return value.response.error.message;
  for (const child of Object.values(value)) {
    const found = findNestedMessage(child, depth + 1);
    if (found) return found;
  }
  return null;
}


function codexSseErrorResponse(status, message, { errorCode = null, param = null, retryAfter = null } = {}) {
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
    headers: { "Content-Type": "application/json", ...(retryAfter ? { "Retry-After": retryAfter } : {}) },
  });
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
    const imgCount = Array.isArray(args.body?.input) ? args.body.input.reduce((n, it) => n + (Array.isArray(it.content) ? it.content.filter(c => c.type === "image_url").length : 0), 0) : 0;
    const inputLen = Array.isArray(args.body?.input) ? args.body.input.length : 0;
    dbg("CODEX", `execute start | inputItems=${inputLen} | images=${imgCount}`);
    if (imgCount > 0) {
      const t0 = Date.now();
      await this.prefetchImages(args.body, { signal: args.signal });
      dbg("CODEX", `prefetchImages done | ${Date.now() - t0}ms`);
    } else {
      await this.prefetchImages(args.body, { signal: args.signal });
    }

    // Retry loop for SSE-level overloaded errors (200 OK body contains event: error)
    // Reuses 503 retry config — same semantic: upstream temporarily unavailable
    const nativeResponsesStream = args.sourceFormat === FORMATS.OPENAI_RESPONSES && args.clientWantsStream === true;
    const retryConfig = { ...DEFAULT_RETRY_CONFIG, ...this.config.retry };
    const { attempts, delayMs } = resolveRetryEntry(retryConfig[503]);
    let attempt = 0;
    while (true) {
      args.signal?.throwIfAborted();
      const result = await super.execute(args);
      if (result.response.headers?.get("x-should-retry") === "false") return result;
      const peek = await this._peekSseTransientError(result.response, args.signal, nativeResponsesStream);
      if (!peek.matched) {
        // Replace body with re-assembled stream (prefix bytes already read + rest)
        if (peek.replacementBody) {
          result.response = new Response(peek.replacementBody, {
            status: result.response.status,
            statusText: result.response.statusText,
            headers: result.response.headers,
          });
        }
        return result;
      }
      const retryAfter = result.response.headers.get("retry-after");
      // Request-scoped failure (context overflow, bad schema): surface it as a
      // 400 so the client can fix the request, and do NOT rotate accounts — the
      // credential is healthy and the identical request would fail on every one.
      if (peek.clientError) {
        args.log?.warn?.("RETRY", "CODEX | SSE request rejected before admission");
        result.response = codexSseErrorResponse(HTTP_STATUS.BAD_REQUEST, peek.message || peek.matched, peek.clientError);
        return result;
      }
      if (peek.billingCode) {
        result.response = codexSseErrorResponse(HTTP_STATUS.PAYMENT_REQUIRED, peek.message, { errorCode: peek.billingCode, retryAfter });
        return result;
      }
      if (peek.quotaCode) {
        const reset = Math.max(peek.resetsAtMs || 0, retryAfterDateMs(retryAfter) || 0);
        result.response = codexSseErrorResponse(HTTP_STATUS.RATE_LIMITED, peek.message, {
          errorCode: peek.quotaCode,
          retryAfter: reset > Date.now() ? String(Math.ceil((reset - Date.now()) / 1000)) : null,
        });
        return result;
      }
      // The startup classifier already chose account fallback or used its
      // own bounded retry. The outer generic 5xx retry must not replay it.
      result.skipAccountRetry = true;
      if (peek.accountFallback || nativeResponsesStream || retryAfterDateMs(retryAfter)) {
        args.log?.warn?.("RETRY", `CODEX | SSE account fallback "${peek.message}"`);
        result.response = codexSseErrorResponse(HTTP_STATUS.SERVICE_UNAVAILABLE, peek.message || CODEX_MODEL_CAPACITY_MESSAGE, { retryAfter });
        return result;
      }
      const budget = args.attemptBudget;
      if (attempt >= attempts || (budget && (!budget.canRetry(503) || budget.expired(delayMs)))) {
        args.log?.warn?.("RETRY", `CODEX | SSE overloaded "${peek.matched}" — retries exhausted (${attempt}/${attempts})`);
        result.response = codexSseErrorResponse(HTTP_STATUS.SERVICE_UNAVAILABLE, peek.message || peek.matched);
        return result;
      }
      attempt++;
      args.log?.debug?.("RETRY", `CODEX | SSE "${peek.matched}" retry ${attempt}/${attempts} after ${delayMs / 1000}s`);
      dbg("CODEX", `SSE overloaded "${peek.matched}" → retry ${attempt}/${attempts} in ${delayMs}ms`);
      await waitForCodexRetry(delayMs, args.signal);
      if (budget?.expired()) {
        result.response = codexSseErrorResponse(HTTP_STATUS.SERVICE_UNAVAILABLE, peek.message || peek.matched);
        return result;
      }
    }
  }

  // Bound preheader inspection, then replay the exact prefix and any outstanding read.
  // Native SSE can hand off on a complete Responses startup event. Other
  // callers wait for semantic output, a classified failure or the peek bound.
  async _peekSseTransientError(response, signal, nativeResponsesStream) {
    if (!response || !response.ok || !response.body
      || response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "text/event-stream") {
      return { matched: null, message: null, accountFallback: false, clientError: false, replacementBody: null };
    }
    signal?.throwIfAborted();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const chunks = [];
    let buffer = "";
    let dataLines = [];
    let eventName = null;
    let inspectedBytes = 0;
    let pendingRead = null;
    let ended = false;
    let readError = null;
    let matched = null;
    let message = null;
    let accountFallback = false;
    let clientError = null;
    let billingCode = null;
    let quotaCode = null;
    let resetsAtMs = null;
    let accepted = false;
    let sawOutput = false;
    const reasoningState = {};

    const inspectFrame = () => {
      const payload = dataLines.join("\n");
      dataLines = [];
      const name = eventName;
      eventName = null;
      if (!payload.trim() || payload.trim() === "[DONE]") return false;
      let data;
      try { data = JSON.parse(payload); } catch { return false; }
      const type = getOpenAIResponsesEventName(name, data);
      if ((type === "response.created" || type === "response.in_progress") &&
          typeof data?.response?.id === "string" && data.response.id) accepted = true;
      if (CODEX_SSE_USER_OUTPUT_EVENTS.has(type)
        && typeof data?.delta === "string" && data.delta.length > 0) { sawOutput = true; return true; }
      if ((type === "response.output_text.done" && typeof data?.text === "string" && data.text.length > 0)
        || (type === "response.refusal.done" && typeof data?.refusal === "string" && data.refusal.length > 0)) { sawOutput = true; return true; }
      if (captureResponsesReasoning({ event: type, data }, reasoningState)) { sawOutput = true; return true; }
      const items = data?.item ? [data.item] : data?.response?.output;
      if (Array.isArray(items) && items.some(item => item?.type === RESPONSES_ITEM.REASONING &&
        typeof item.encrypted_content === "string" && item.encrypted_content.length > 0)) { sawOutput = true; return true; }

      const error = data?.error || data?.response?.error;
      // Commit as soon as the provider supplies usage or generates a tool call.
      // Replaying the exact stream preserves accounting and avoids repeating work.
      if ([data, data?.response, error].some(value => value?.usage != null || value?.usageMetadata != null)
        || (Array.isArray(items) && items.some(item => typeof item?.type === "string" && /_call(?:_output)?$/.test(item.type)))
        || (type === "response.output_item.done" && Array.isArray(data?.item?.content)
          && data.item.content.some(part => (typeof part?.text === "string" && part.text.length > 0)
            || (typeof part?.refusal === "string" && part.refusal.length > 0)))
        || /^response\.\w+_call\.(?:in_progress|searching|interpreting|generating|completed|done)$/.test(type)
        || ["response.completed", "response.incomplete", "response.done"].includes(type)) { sawOutput = true; return true; }
      if (!error && type !== "error" && type !== "response.failed") {
        return nativeResponsesStream && accepted && !isOpenAIResponsesTerminalEvent(name, data);
      }
      if (accepted || sawOutput) return true;
      const diagnostic = error || data;
      quotaCode = codexQuotaCode(diagnostic);
      if (quotaCode) {
        matched = quotaCode;
        message = findNestedMessage(diagnostic) || "Codex usage limit reached";
        resetsAtMs = codexQuotaResetAtMs(diagnostic);
        return true;
      }
      const lowerError = typeof diagnostic.message === "string" ? diagnostic.message.trim().toLowerCase() : "";
      // Request-scoped failures are checked FIRST: upstream reports context
      // overflow as `response.failed` too, and matching that generic pattern
      // first is what converted a client error into a retryable 503/502.
      const validationCode = isRequestValidationError(400, null, { code: diagnostic.code }) ? diagnostic.code : null;
      const clientHit = validationCode || CODEX_SSE_CLIENT_ERROR_PATTERNS.find(pattern => lowerError.includes(pattern))
        || (isRequestRefusal(diagnostic) ? "request_refused" : null);
      if (clientHit) {
        matched = clientHit;
        clientError = { errorCode: validationCode, param: typeof diagnostic.param === "string" ? diagnostic.param : null };
        message = findNestedMessage(error || data) || clientHit;
        return true;
      }
      billingCode = [diagnostic.code, diagnostic.type].find(value => CODEX_SSE_BILLING_CODES.has(value)) || null;
      if (billingCode) {
        matched = billingCode;
        message = "The Codex account has insufficient credits.";
        return true;
      }
      const accountHit = CODEX_SSE_ACCOUNT_FALLBACK_PATTERNS.find(pattern => diagnostic.code === pattern || lowerError.includes(pattern));
      const overload = [diagnostic.code, diagnostic.type, lowerError].find(value => CODEX_SSE_RETRY_CODES.has(value));
      matched = accountHit || overload || null;
      if (!matched) return true;
      accountFallback = !!accountHit || type === "response.failed";
      message = findNestedMessage(error || data) || matched;
      return true;
    };

    const inspectLine = line => {
      if (line === "") return inspectFrame();
      if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
      else if (line.startsWith("event:")) eventName = line.slice(6).trim();
      return false;
    };

    const inspectBuffer = (eof = false) => {
      while (true) {
        const index = buffer.search(/[\r\n]/);
        if (index < 0 || (!eof && buffer[index] === "\r" && index === buffer.length - 1)) break;
        const line = buffer.slice(0, index);
        const delimiterLength = buffer[index] === "\r" && buffer[index + 1] === "\n" ? 2 : 1;
        buffer = buffer.slice(index + delimiterLength);
        if (inspectLine(line)) return true;
      }
      if (eof) {
        if (buffer && inspectLine(buffer)) return true;
        buffer = "";
        return inspectFrame();
      }
      return false;
    };

    const deadline = Symbol("peek deadline");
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
      while (inspectedBytes < CODEX_SSE_PEEK_BYTES) {
        signal?.throwIfAborted();
        pendingRead = reader.read();
        const result = await Promise.race([pendingRead, deadlinePromise, abortPromise]);
        signal?.throwIfAborted();
        if (result === deadline) break;
        pendingRead = null;
        if (result.done) {
          ended = true;
          buffer += decoder.decode();
          inspectBuffer(true);
          break;
        }
        chunks.push(result.value);
        const remaining = CODEX_SSE_PEEK_BYTES - inspectedBytes;
        const prefix = result.value.subarray(0, remaining);
        inspectedBytes += prefix.byteLength;
        buffer += decoder.decode(prefix, { stream: true });
        if (inspectBuffer()) break;
      }
    } catch (error) {
      if (signal?.aborted) {
        cancelReader(signal.reason);
        throw signal.reason;
      }
      readError = error;
      dbg("CODEX", `peek read error: ${error.message}`);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }

    // A completely empty 200 body is an empty success today: IN 0 / OUT 0
    // counted, no failover (decolua/9router#6031). Rotate accounts instead.
    // Boundary: handshake-only streams (response.created seen) keep the
    // exact-replay contract — downstream terminal validation owns them —
    // and deadline/byte-bound exits are not EOF at all.
    if (!matched && ended && !readError && !sawOutput && !accepted && inspectedBytes === 0) {
      matched = "empty_stream";
      accountFallback = true;
      message = "Codex stream ended without output";
    }

    if (matched) {
      cancelReader();
      return { matched, message, accountFallback, clientError, billingCode, quotaCode, resetsAtMs, replacementBody: null };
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
        for (const chunk of chunks) controller.enqueue(chunk);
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
    return { matched: null, message: null, accountFallback: false, clientError: false, replacementBody };
  }

  computeRetryDelay(response) {
    if (retryAfterDateMs(response.headers.get("retry-after"))) return DEFER_RETRY_TO_ROUTER;
  }

  // Codex reports some specific quota failures with a generic HTTP 400.
  parseError(response, bodyText, generic) {
    if ([400, 403, 429].includes(response.status) && bodyText) {
      try {
        const payload = JSON.parse(bodyText);
        const error = payload?.error || payload?.response?.error || payload?.body?.error || payload;
        const code = codexQuotaCode(error);
        if (code) return {
          status: HTTP_STATUS.RATE_LIMITED, type: "rate_limit_error", code,
          message: error.message || "Codex usage limit reached",
          resetsAtMs: Math.max(codexQuotaResetAtMs(error) || 0, retryAfterDateMs(response.headers.get("retry-after")) || 0) || null,
        };
      } catch { /* fall through to default */ }
    }
    return super.parseError(response, bodyText, generic);
  }

  /**
   * Transform request before sending - inject default instructions if missing.
   * Image fetching is handled separately in prefetchImages() so this stays sync.
   */
  transformRequest(model, body, stream, credentials) {
    // Capture the requested ID before upstream mapping strips speed/review
    // variants, so `-fast`/`-ultrafast` IDs can imply their service tier.
    const requestedModel = body.model || model;
    validateCodexHttpContinuation(body);
    // Preserve the caller's native cache policy rather than silently lowering
    // it to the upstream default. Other API surfaces have different lifetime
    // vocabularies, so reject unsupported intent before dispatch.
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
    delete body.prompt_cache_retention; // Cursor sends this but Codex doesn't support it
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
    return wireBody;
  }
}
