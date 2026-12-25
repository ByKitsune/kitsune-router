// ZedHostedExecutor — routes requests to Zed's hosted LLM aggregator
// (cloud.zed.dev/completions), a multi-format proxy fronting
// Anthropic/OpenAI/Google/xAI depending on the requested model.
//
// Wire protocol: POST /completions with an NDJSON/SSE-ish body-per-line
// response stream (`{"event": <provider-shaped-chunk>}` / `{"status": ...}` /
// `[DONE]`), authenticated with a short-lived LLM bearer token exchanged from
// the RSA-decrypted access_token (see open-sse/shared/zedAuth.js). The
// provider-shaped chunk is Claude/Gemini/OpenAI-Responses/xAI(OpenAI-shaped)
// depending on which upstream Zed fronts for the model — translated back to
// OpenAI Chat Completions by reusing the existing translators.
//
// Overrides execute() entirely (does NOT use DefaultExecutor's pipeline) because the Zed wire
// shape (thread envelope, LLM-token exchange, NDJSON status frames) doesn't
// fit the generic transformRequest/buildUrl contract.

import { BaseExecutor } from "./base.js";
import {
  ZED_USER_AGENT,
  ZED_DEFAULT_APP_VERSION,
} from "../config/clientVersions.js";
import { FORMATS } from "../translator/formats.js";
import { initState } from "../translator/index.js";
import { ensureToolCallIds } from "../translator/concerns/toolCall.js";
import { filterToOpenAIFormat } from "../translator/formats/openai.js";
import { extractResponseError } from "../translator/concerns/responseError.js";
import { geminiGenerationFailure } from "../translator/concerns/finishReason.js";
import { extractUsage, normalizeUsage } from "../utils/usageTracking.js";
import { hasResponseWork } from "../utils/incurredUsage.js";
import { sanitizeClientError } from "../utils/clientErrors.js";
import { checkAttemptWindow } from "../services/attemptBudget.js";
import { getAccountRoutingPolicy, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { wrapChatEnvelopeStream } from "./chatEnvelopeStream.js";
import { openaiToClaudeRequest } from "../translator/request/openai-to-claude.js";
import { openaiToGeminiRequest } from "../translator/request/openai-to-gemini.js";
import { openaiToOpenAIResponsesRequest } from "../translator/request/openai-responses.js";
import { claudeToOpenAIResponse } from "../translator/response/claude-to-openai.js";
import { geminiToOpenAIResponse } from "../translator/response/gemini-to-openai.js";
import { openaiResponsesToOpenAIResponse } from "../translator/response/openai-responses.js";
import {
  ZED_HEADERS,
  resolveZedModels,
  zedLlmFetch,
} from "../shared/zedAuth.js";

const ZED_PROVIDER = {
  anthropic: "Anthropic",
  openai: "OpenAi",
  google: "Google",
  xai: "XAi",
};

function normalizeZedProvider(value, model) {
  const raw = String(value || "").toLowerCase();
  if (raw === "anthropic") return ZED_PROVIDER.anthropic;
  if (raw === "openai" || raw === "open_ai") return ZED_PROVIDER.openai;
  if (raw === "google" || raw === "gemini") return ZED_PROVIDER.google;
  if (raw === "xai" || raw === "x_ai" || raw === "x-ai") return ZED_PROVIDER.xai;

  const m = String(model || "").toLowerCase();
  if (m.includes("claude")) return ZED_PROVIDER.anthropic;
  if (m.includes("gemini")) return ZED_PROVIDER.google;
  if (m.includes("grok") || m.includes("xai")) return ZED_PROVIDER.xai;
  return ZED_PROVIDER.openai;
}

function buildProviderRequest(provider, model, body, stream, credentials) {
  if (provider === ZED_PROVIDER.anthropic) {
    const request = openaiToClaudeRequest(model, body, true);
    // Normalize the ID alphabet only after choosing Messages; the Chat
    // pivot must not change opaque IDs for other catalog destinations.
    ensureToolCallIds(request);
    delete request._toolNameMap;
    return request;
  }
  if (provider === ZED_PROVIDER.google) {
    return openaiToGeminiRequest(model, body, true);
  }
  if (provider === ZED_PROVIDER.openai) {
    return openaiToOpenAIResponsesRequest(model, body, true, credentials);
  }
  // xAI is the one final Chat wire. Lower any typed tool flags/media that
  // were retained for the other catalog destinations.
  return filterToOpenAIFormat({ ...body, model, stream: stream !== false });
}

function initProviderState(provider, model) {
  if (provider === ZED_PROVIDER.anthropic) return initState(FORMATS.CLAUDE);
  if (provider === ZED_PROVIDER.google) return initState(FORMATS.GEMINI);
  if (provider === ZED_PROVIDER.openai) return initState(FORMATS.OPENAI_RESPONSES);
  const state = initState(FORMATS.OPENAI);
  state.model = model;
  return state;
}

function convertProviderEvent(provider, event, state) {
  if (provider === ZED_PROVIDER.anthropic) return claudeToOpenAIResponse(event, state);
  if (provider === ZED_PROVIDER.google) return geminiToOpenAIResponse(event, state);
  if (provider === ZED_PROVIDER.openai) return openaiResponsesToOpenAIResponse(event, state);
  return event;
}

function wrapZedCompletionStream(response, provider, model, signal) {
  const state = initProviderState(provider, model);
  state.model = model;
  let pendingStop;
  const usage = () => normalizeUsage(state.usage);
  const mode = response.headers.get("content-type")?.toLowerCase().includes("text/event-stream") ? "sse" : "ndjson";

  function rejected(failure, source) {
    const { status } = failure;
    const error = sanitizeClientError(failure.error, { status });
    const tokens = extractUsage(source) || usage();
    return { failure: { status, payload: tokens ? { error, usage: tokens } : { error },
      noRetry: hasResponseWork(source) } };
  }

  function decode({ data, event: eventName }) {
    let text = data.trim();
    if (mode === "ndjson") {
      if (text.startsWith(":") || text.startsWith("event:")) return null;
      if (text.startsWith("data:")) text = text.slice(5).trimStart();
    }
    if (text === "[DONE]") return { done: true, body: pendingStop };
    let envelope;
    try { envelope = JSON.parse(text); } catch { throw new Error("Malformed completion stream"); }
    if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) throw new Error("Invalid completion envelope");
    if (envelope.status != null && !envelope.type && !envelope.event) {
      const status = envelope.status;
      const type = typeof status === "string" ? status : status.type ?? Object.keys(status)[0];
      if (type === "stream_ended") return { done: true, body: pendingStop };
      if (type === "failed" || status.failed || envelope.error) {
        const detail = status.failed ?? status;
        const cause = detail.error ?? envelope.error ?? detail;
        const error = typeof cause === "object" ? cause : { message: cause };
        const native = { error: { ...error, status: error.status ?? detail.status ?? detail.status_code ?? envelope.status_code },
          usage: detail.usage ?? error.usage ?? envelope.usage };
        return rejected(extractResponseError(native), native);
      }
      return null;
    }
    const event = Object.hasOwn(envelope, "event") ? envelope.event : envelope;
    if (!event || typeof event !== "object" || Array.isArray(event)) throw new Error("Invalid provider event");
    if (!event.type && eventName) event.type = eventName;
    const failure = extractResponseError(event) || (provider === ZED_PROVIDER.google && geminiGenerationFailure(event));
    if (failure) return rejected(failure, event);
    let body = convertProviderEvent(provider, event, state);
    if (provider === ZED_PROVIDER.anthropic) {
      // message_delta's stop is provisional until message_stop or an
      // explicit outer terminal. A later status failure must win.
      if (event.type === "message_delta" && body?.at(-1)?.choices?.[0]?.finish_reason) pendingStop = body.pop();
      if (event.type === "message_stop" && pendingStop) {
        body = body ? [...body, pendingStop] : pendingStop;
        pendingStop = null;
      }
    }
    if (!body || (Array.isArray(body) && !body.length)) return null;
    return { body };
  }
  return wrapChatEnvelopeStream(response, signal, { mode, decode, usage });
}

class ZedExecutor extends BaseExecutor {
  constructor() {
    super("zed");
  }

  async resolveModel(model, credentials, signal, log, proxyOptions = null) {
    signal?.throwIfAborted();
    try {
      const catalog = await resolveZedModels(credentials, { config: this.config, signal, proxyOptions });
      let raw = catalog?.rawById?.get(model) ?? null;
      if (!raw) {
        const refreshed = await resolveZedModels(credentials, {
          config: this.config,
          signal,
          proxyOptions,
          forceRefresh: true,
        });
        raw = refreshed?.rawById?.get(model) ?? null;
      }
      return { raw, provider: normalizeZedProvider(raw?.provider, model) };
    } catch (error) {
      signal?.throwIfAborted();
      if (isAccountRoutingFailure(error)) throw error;
      log?.warn?.("ZED", "Model catalog unavailable, inferring provider from the requested model.");
      return { raw: null, provider: normalizeZedProvider(null, model) };
    }
  }

  async execute({ model, body, stream, credentials, signal, log, proxyOptions = null, attemptBudget }) {
    checkAttemptWindow(attemptBudget, signal);
    proxyOptions ??= getAccountRoutingPolicy(credentials);
    const { provider } = await this.resolveModel(model, credentials, signal, log, proxyOptions);
    checkAttemptWindow(attemptBudget, signal);
    const providerRequest = buildProviderRequest(provider, model, body, stream, credentials);
    const bodyRecord = body || {};
    const payload = {
      thread_id: bodyRecord.thread_id || credentials?._clientSessionId,
      prompt_id: bodyRecord.prompt_id,
      provider,
      model,
      provider_request: providerRequest,
    };

    const response = await zedLlmFetch(credentials, "/completions", {
      config: this.config,
      attemptBudget,
      signal,
      proxyOptions,
      fetchOptions: {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/x-ndjson, text/event-stream, */*",
          "User-Agent": ZED_USER_AGENT,
          "x-zed-version": this.config?.appVersion?.toString() || ZED_DEFAULT_APP_VERSION,
          [ZED_HEADERS.clientSupportsStatus]: "true",
          [ZED_HEADERS.clientSupportsStreamEnded]: "true",
        },
        body: JSON.stringify(payload),
      },
    });

    const wrapped = response.ok ? await wrapZedCompletionStream(response, provider, model, signal) : response;
    return {
      response: wrapped,
      responseFormat: FORMATS.OPENAI,
      url: `${this.config?.llmBaseUrl || "https://cloud.zed.dev"}/completions`,
      headers: { "Content-Type": "application/json", Authorization: "Bearer <zed-llm-token>" },
      transformedBody: payload,
    };
  }

  parseError(response, bodyText, generic) {
    const parsed = super.parseError(response, bodyText, generic);
    if (parsed.code === "trial_blocked") {
      parsed.message = "Trial access is blocked upstream. Check the account's trial or billing status.";
    }
    return parsed;
  }

  canRefreshCredentials() {
    return false;
  }

  async refreshCredentials() {
    // Zed uses a long-lived RSA-decrypted access_token — no OAuth refresh.
    return null;
  }

  needsRefresh() {
    return false;
  }
}

export default ZedExecutor;
