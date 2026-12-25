import { BaseExecutor } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import { OAUTH_ENDPOINTS, GITHUB_COPILOT } from "../config/appConstants.js";
import { FETCH_CONNECT_TIMEOUT_MS, HTTP_STATUS, STREAM_HEADERS_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { RETRY_INSPECTION, UpstreamHeadersTimeout, hasExplicitVeto, retryVetoed } from "../config/accountTransport.js";
import { openaiToOpenAIResponsesRequest } from "../translator/request/openai-responses.js";
import { translateRequest } from "../translator/index.js";
import { FORMATS } from "../translator/formats.js";
import { readOutputTokenCap, requiresMaxCompletionTokens } from "../translator/formats/maxTokens.js";
import { discardAccountResponse, fetchWithAccountPolicy, getAccountRoutingPolicy, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { safeRefreshErrorType } from "../utils/oauthDiagnostics.js";
import { completeErrorFraming, MAX_UPSTREAM_ERROR_BYTES } from "../utils/error.js";
import { hasResponseWork } from "../utils/incurredUsage.js";
import { readMediaBody } from "../utils/mediaBody.js";
import { ANTHROPIC_API_VERSION } from "../providers/shared.js";
import { checkAttemptWindow } from "../services/attemptBudget.js";
import { parseExpiresIn, parseTimeMs, permitsRefresh, refreshPolicy, validToken } from "../services/tokenRefresh/grant.js";
import { dedupRefresh } from "../services/tokenRefresh/dedup.js";
import { getCapabilitiesForModel } from "../providers/capabilities.js";
import {
  confirmCopilotResponses, copilotToken, copilotWireModel, resolveCopilotWire,
  supportsCopilotResponses, validateCopilotRequest,
} from "../services/copilotWire.js";
import { getThinkingContext, reconcileClaudeThinkingBudget, setThinkingContext } from "../translator/concerns/thinking.js";
import { applyThinking, captureThinking } from "../translator/concerns/thinkingUnified.js";
import { stripUnsupportedParams } from "../translator/concerns/paramSupport.js";
import { normalizeMediaPart, splitToolResultContent } from "../translator/concerns/multimodal.js";
import { OPENAI_BLOCK, CLAUDE_BLOCK, RESPONSES_ITEM, ROLE } from "../translator/schema/index.js";
import crypto from "crypto";

// Only a complete, unmetered rejection of this endpoint is evidence that
// switching the same model to its Responses wire is safe. A model/policy
// denial or quoted validation error is not an invitation to retry.
async function responsesRejection(response, model, signal) {
  if (retryVetoed(response)) return null;
  let data;
  try {
    const bytes = await readMediaBody(response.clone(), {
      signal, maxBytes: MAX_UPSTREAM_ERROR_BYTES, timeoutMs: RETRY_INSPECTION.timeoutMs,
    });
    if (!completeErrorFraming(response, bytes.length)) return null;
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    if (signal?.aborted) discardAccountResponse(response);
    signal?.throwIfAborted();
    return null;
  }
  const error = data?.error;
  if (!error || hasExplicitVeto(data) || hasResponseWork(data) || (error.param != null && error.param !== "model") ||
    (error.type && error.type !== "invalid_request_error")) return null;
  if (error.code === "unsupported_api_for_model") return "model";
  if (typeof error.message !== "string") return null;
  if (error.code && error.code !== "model_not_supported" && error.code !== "invalid_request_body") return null;
  const message = error.message.trim();
  const endpoint = /^(?:(?:the (?:requested )?)?model(?: ['"]?([\w.-]+)['"]?)? is )?not accessible via the \/(?:v1\/)?chat\/completions endpoint\.?$/i.exec(message);
  if (endpoint && (!endpoint[1] || endpoint[1] === model)) return "model";
  const tools = /^Function tools with reasoning_effort are not supported for ([\w.-]+) in \/v1\/chat\/completions\. To use function tools, use \/v1\/responses or set reasoning_effort to ['"]none['"]\.?$/i.exec(message);
  return tools?.[1] === model ? "tools" : null;
}

async function readGrant(response, signal) {
  const bytes = await readMediaBody(response, { signal, maxBytes: 128 * 1024, timeoutMs: FETCH_CONNECT_TIMEOUT_MS });
  signal?.throwIfAborted();
  if (!completeErrorFraming(response, bytes.length)) return null;
  const grant = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  return grant?.error ? null : grant;
}

function plainAssistantText(part) {
  return part?.type === OPENAI_BLOCK.TEXT && typeof part.text === "string" && Object.keys(part).length === 2;
}

export class GithubExecutor extends BaseExecutor {
  constructor() {
    super("github", PROVIDERS.github);
  }

  buildUrl(model, stream, urlIndex = 0) {
    return this.config.baseUrl;
  }

  buildHeaders(credentials, stream = true) {
    const token = copilotToken(credentials) || credentials.accessToken;
    return {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json",
      "copilot-integration-id": "vscode-chat",
      "editor-version": `vscode/${GITHUB_COPILOT.VSCODE_VERSION}`,
      "editor-plugin-version": `copilot-chat/${GITHUB_COPILOT.COPILOT_CHAT_VERSION}`,
      "user-agent": GITHUB_COPILOT.USER_AGENT,
      "openai-intent": "conversation-panel",
      "x-github-api-version": GITHUB_COPILOT.API_VERSION,
      "x-request-id": crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      "x-vscode-user-agent-library-version": "electron-fetch",
      "X-Initiator": "user",
      // Harmless no-op on /chat/completions and /responses; required by /v1/messages.
      "anthropic-version": ANTHROPIC_API_VERSION,
      "Accept": stream ? "text/event-stream" : "application/json"
    };
  }

  // Sanitize messages for GitHub Copilot /chat/completions endpoint (gpt/gemini/grok models —
  // claude models never reach this, see execute() below).
  // The endpoint only accepts 'text' and 'image_url' content part types.
  // Preserve typed images when flattening non-native tool content.
  sanitizeMessagesForChatCompletions(body) {
    if (!Array.isArray(body?.messages) || !body.messages.some(message => Array.isArray(message?.content))) return body;

    const sanitized = { ...body };
    sanitized.messages = body.messages.map(msg => {
      // assistant messages with only tool_calls have content: null — leave as-is
      if (!msg.content) return msg;

      // String content is always fine
      if (typeof msg.content === "string") return msg;

      // Array content: filter/convert unsupported part types
      if (Array.isArray(msg.content)) {
        // Copilot Chat may ignore assistant history encoded as text blocks.
        // Never flatten annotated text, tool calls, or mixed-media history.
        if (msg.role === ROLE.ASSISTANT && msg.content.length && msg.content.every(plainAssistantText)) {
          return { ...msg, content: msg.content.map(part => part.text).join("") };
        }
        const cleanContent = msg.content
          .flatMap(part => {
            const media = normalizeMediaPart(part);
            if (media?.type === OPENAI_BLOCK.IMAGE_URL) {
              return { type: OPENAI_BLOCK.IMAGE_URL, image_url: { url: media.image_url.url, ...(media.image_url.detail ? { detail: media.image_url.detail } : {}) } };
            }
            if (part.type === CLAUDE_BLOCK.TOOL_RESULT) {
              const { text, media: attachments } = splitToolResultContent(part.content);
              return [
                ...(text ? [{ type: OPENAI_BLOCK.TEXT, text }] : []),
                ...attachments.filter(item => item.type === OPENAI_BLOCK.IMAGE_URL).map(item => ({
                  type: OPENAI_BLOCK.IMAGE_URL, image_url: { url: item.image_url.url },
                })),
              ];
            }
            if (part.type === OPENAI_BLOCK.TEXT || part.type === OPENAI_BLOCK.IMAGE_URL) return part;
            // Serialize tool_use, tool_result, thinking, etc. as text
            const text = part.text || part.content || JSON.stringify(part);
            return { type: OPENAI_BLOCK.TEXT, text: typeof text === "string" ? text : JSON.stringify(text) };
          })
          .filter(part => part.text !== ""); // remove empty text parts

        // If all content was stripped (e.g. only tool_result with no text), drop content
        return { ...msg, content: cleanContent.length > 0 ? cleanContent : null };
      }

      return msg;
    });

    return sanitized;
  }

  // Newer OpenAI models (gpt-5+, o1, o3, o4) require max_completion_tokens instead of max_tokens
  requiresMaxCompletionTokens(model) {
    return requiresMaxCompletionTokens(model);
  }

  transformRequest(model, body, stream, credentials) {
    const transformed = { ...body, model };
    const outputCap = readOutputTokenCap(body);
    if (outputCap !== undefined && (this.requiresMaxCompletionTokens(model) || body.max_completion_tokens !== undefined)) {
      transformed.max_completion_tokens = outputCap;
      delete transformed.max_tokens;
    }
    return transformed;
  }

  supportsResponsesEndpoint(model) {
    return supportsCopilotResponses(model);
  }

  async execute(options) {
    const { model, body, credentials, signal, attemptBudget, proxyOptions, log } = options;
    checkAttemptWindow(attemptBudget, signal);
    const source = options.sourceFormat ?? (Object.hasOwn(body, "input") ? FORMATS.OPENAI_RESPONSES : FORMATS.OPENAI);
    const copilot = options.copilot ?? resolveCopilotWire(model, source, credentials, proxyOptions);
    if (!options.copilot) {
      validateCopilotRequest(copilot, body, options.stream);
      options = { ...options, copilot };
    }
    const format = options.targetFormat || copilot.format;
    if (format === FORMATS.CLAUDE) return this.executeWithMessagesEndpoint(options);
    if (format === FORMATS.OPENAI_RESPONSES && this.supportsResponsesEndpoint(model)) {
      return this.executeWithResponsesEndpoint(options);
    }

    const result = await super.execute({ ...options, model: copilot.id, body: this.sanitizeMessagesForChatCompletions(body) });
    if (result.response.status !== HTTP_STATUS.BAD_REQUEST || !this.supportsResponsesEndpoint(model) ||
      (copilot.formats && !copilot.formats.includes(FORMATS.OPENAI_RESPONSES)) ||
      result.skipAccountRetry || (attemptBudget && !attemptBudget.canRetry(HTTP_STATUS.BAD_REQUEST))) return result;

    const rejection = await responsesRejection(result.response, copilot.id, signal);
    if (!rejection || attemptBudget?.expired()) return result;
    const routeKey = rejection === "model" && copilot.confirmationKey;
    discardAccountResponse(result.response);
    log?.debug?.("GITHUB", "Chat endpoint rejected this request; using Responses for the same model");
    const retry = await this.executeWithResponsesEndpoint(options);
    if (routeKey && retry.response.ok && retry.response.body && !retryVetoed(retry.response)) confirmCopilotResponses(routeKey);
    return retry;
  }

  // Let Core's native JSON and SSE readers own conversion, terminal errors,
  // tool restoration, cancellation and accounting. An SSE-only shim drops
  // JSON responses and can turn a native response.failed into an empty answer.
  async dispatchNative(options, url, transformedBody, responseFormat) {
    const { credentials, signal, proxyOptions, attemptBudget } = options;
    const headers = this.buildHeaders(credentials, transformedBody.stream);
    const policy = proxyOptions ?? (credentials.providerSpecificData ? getAccountRoutingPolicy(credentials) : null);
    const body = JSON.stringify(transformedBody);
    checkAttemptWindow(attemptBudget, signal);
    const timeoutMs = transformedBody.stream ? STREAM_HEADERS_TIMEOUT_MS : FETCH_CONNECT_TIMEOUT_MS;
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(new UpstreamHeadersTimeout(timeoutMs)), timeoutMs);
    try {
      const response = await fetchWithAccountPolicy(url, {
        method: "POST", headers, body, upstreamHeadersTimeoutMs: timeoutMs,
        signal: signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal,
      }, policy);
      return { response, url, headers, transformedBody, responseFormat };
    } finally {
      clearTimeout(timer);
    }
  }

  async executeWithResponsesEndpoint(options) {
    const { model, body, stream, credentials } = options;
    const wireModel = options.copilot?.id ?? copilotWireModel(model);
    let transformedBody;
    if (options.targetFormat === FORMATS.OPENAI_RESPONSES) {
      // A native continuation may have previous_response_id and no new input.
      // Running a second Chat conversion would silently replace the request.
      transformedBody = { ...body, model: wireModel };
      const cap = readOutputTokenCap(body, ["max_output_tokens", "max_completion_tokens", "max_tokens"]);
      if (cap !== undefined) transformedBody.max_output_tokens = cap;
      delete transformedBody.max_completion_tokens;
      delete transformedBody.max_tokens;
    } else {
      transformedBody = openaiToOpenAIResponsesRequest(wireModel, body, stream, credentials, this.provider);
      const capabilities = options.copilot?.capabilities;
      applyThinking(FORMATS.OPENAI_RESPONSES, model, transformedBody, this.provider, captureThinking(body),
        capabilities && { ...getCapabilitiesForModel(this.provider, wireModel), ...capabilities });
    }
    transformedBody.stream = stream === true;
    stripUnsupportedParams(this.provider, wireModel, transformedBody);

    // Grok rejects a nullable reasoning replay field. It is not safe to
    // rewrite tool parameters or JSON literals with a similarly named key.
    if (/^grok-4\.[67]$/i.test(wireModel) && Array.isArray(transformedBody.input)) {
      let input;
      for (const [index, item] of transformedBody.input.entries()) {
        if (item?.type !== RESPONSES_ITEM.REASONING || item.content !== null) continue;
        input ??= transformedBody.input.slice();
        input[index] = { ...item };
        delete input[index].content;
      }
      if (input) transformedBody.input = input;
    }
    return this.dispatchNative(options, this.config.responsesUrl, transformedBody, FORMATS.OPENAI_RESPONSES);
  }

  async executeWithMessagesEndpoint(options) {
    const { model, body, stream, credentials } = options;
    const prepared = options.targetFormat === FORMATS.CLAUDE;
    const transformedBody = prepared ? { ...body } : translateRequest(
      options.sourceFormat || FORMATS.OPENAI, FORMATS.CLAUDE, model, body, stream, credentials, this.provider,
    );
    if (prepared && getThinkingContext(body)) setThinkingContext(transformedBody, getThinkingContext(body));
    transformedBody.model = options.copilot?.id ?? copilotWireModel(model);
    transformedBody.stream = stream === true;
    // The Copilot transport does not forward the interleaved-thinking beta.
    reconcileClaudeThinkingBudget(transformedBody);
    delete transformedBody._toolNameMap;
    delete transformedBody._customToolNames;
    return this.dispatchNative(options, this.config.messagesUrl, transformedBody, FORMATS.CLAUDE);
  }

  async refreshCopilotToken(githubAccessToken, log, proxyOptions = null, signal = null) {
    signal?.throwIfAborted();
    if (!validToken(githubAccessToken)) return null;
    try {
      const response = await fetchWithAccountPolicy("https://api.github.com/copilot_internal/v2/token", {
        signal,
        headers: {
          "Authorization": `token ${githubAccessToken}`,
          "User-Agent": GITHUB_COPILOT.USER_AGENT,
          "Editor-Version": `vscode/${GITHUB_COPILOT.VSCODE_VERSION}`,
          "Editor-Plugin-Version": `copilot-chat/${GITHUB_COPILOT.COPILOT_CHAT_VERSION}`,
          "Accept": "application/json",
          "x-github-api-version": GITHUB_COPILOT.TOKEN_API_VERSION
        }
      }, proxyOptions);
      if (!response.ok) {
        discardAccountResponse(response);
        log?.error?.("TOKEN", `Copilot token refresh failed: HTTP ${response.status}`);
        return null;
      }
      const data = await readGrant(response, signal);
      if (!validToken(data?.token)) return null;
      const expires = parseTimeMs(data.expires_at);
      log?.info?.("TOKEN", "Copilot token refreshed");
      return { token: data.token, expiresAt: expires === null ? null : expires / 1000 };
    } catch (error) {
      signal?.throwIfAborted();
      if (isAccountRoutingFailure(error) || error?.code === "ACCOUNT_REDIRECT_REFUSED") throw error;
      log?.error?.("TOKEN", `Copilot refresh error: ${safeRefreshErrorType(error)}`);
      return null;
    }
  }

  async refreshGitHubToken(refreshToken, log, proxyOptions = null, signal = null) {
    signal?.throwIfAborted();
    if (!validToken(refreshToken)) return null;
    try {
      const params = {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: this.config.clientId,
      };
      if (this.config.clientSecret) {
        params.client_secret = this.config.clientSecret;
      }

      const response = await fetchWithAccountPolicy(OAUTH_ENDPOINTS.github.token, {
        signal,
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json" },
        body: new URLSearchParams(params)
      }, proxyOptions);
      if (!response.ok) { discardAccountResponse(response); return null; }
      const tokens = await readGrant(response, signal);
      if (!validToken(tokens?.access_token) || (tokens.refresh_token != null && !validToken(tokens.refresh_token))) return null;
      log?.info?.("TOKEN", "GitHub token refreshed");
      return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token || refreshToken, expiresIn: parseExpiresIn(tokens.expires_in) };
    } catch (error) {
      signal?.throwIfAborted();
      if (isAccountRoutingFailure(error) || error?.code === "ACCOUNT_REDIRECT_REFUSED") throw error;
      log?.error?.("TOKEN", `GitHub refresh error: ${safeRefreshErrorType(error)}`);
      return null;
    }
  }

  canRefreshCredentials(credentials) {
    return Boolean(permitsRefresh(credentials) && (validToken(credentials.accessToken) || validToken(credentials.refreshToken)));
  }

  async refreshCredentials(credentials, log, proxyOptions = null, signal = null) {
    signal?.throwIfAborted();
    if (!this.canRefreshCredentials(credentials)) return null;
    const policy = refreshPolicy(credentials, proxyOptions);
    // The reactive path must join the scheduled path's grant, not rotate a
    // single-use refresh token twice for concurrent inference requests.
    const exchange = token => dedupRefresh("copilot", token,
      shared => this.refreshCopilotToken(token, log, policy, shared), log, policy, signal);
    let copilotResult = validToken(credentials.accessToken) ? await exchange(credentials.accessToken) : null;

    if (!copilotResult && validToken(credentials.refreshToken)) {
      const proof = credentials.refreshToken;
      const githubTokens = await dedupRefresh("github", proof,
        shared => this.refreshGitHubToken(proof, log, policy, shared), log, policy, signal);
      if (githubTokens?.accessToken) {
        copilotResult = await exchange(githubTokens.accessToken);
        if (copilotResult) {
          return { ...githubTokens, copilotToken: copilotResult.token, copilotTokenExpiresAt: copilotResult.expiresAt };
        }
        return githubTokens;
      }
    }

    if (copilotResult) {
      return { accessToken: credentials.accessToken, refreshToken: credentials.refreshToken, copilotToken: copilotResult.token, copilotTokenExpiresAt: copilotResult.expiresAt };
    }

    return null;
  }

  needsRefresh(credentials) {
    if (!permitsRefresh(credentials)) return false;
    if (!copilotToken(credentials)) return true;
    const expires = credentials.copilotTokenExpiresAt ?? credentials.providerSpecificData?.copilotTokenExpiresAt;
    if (expires != null && (parseTimeMs(expires) ?? 0) - Date.now() < 5 * 60 * 1000) return true;
    return super.needsRefresh(credentials);
  }
}

export default GithubExecutor;
