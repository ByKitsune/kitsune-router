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
import { chatChoiceFailure, extractResponseError } from "../translator/concerns/responseError.js";
import { geminiGenerationFailure } from "../translator/concerns/finishReason.js";
import { mergeClaudeUsage, toOpenAIUsage } from "../translator/concerns/usage.js";
import { extractUsage } from "../utils/usageTracking.js";
import { isValidStreamIndex } from "../utils/sse.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { agentPolicy, agentUsage, checkAgentDispatch } from "./agentTransport.js";
import { sanitizeClientError } from "../utils/clientErrors.js";
import { checkAttemptWindow } from "../services/attemptBudget.js";
import { isAccountRoutingFailure } from "../utils/accountTransport.js";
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

function buildProviderRequest(provider, model, body, credentials) {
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
  return filterToOpenAIFormat({ ...body, model, stream: true });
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

function wrapZedCompletionStream(response, provider, model, signal, onUsageObserved) {
  const state = initProviderState(provider, model);
  state.model = model;
  const mode = response.headers.get("content-type")?.toLowerCase().includes("text/event-stream") ? "sse" : "ndjson";
  const open = new Set();
  const stops = new Map();
  let messageStopped = false;
  let usage;
  let transferred;

  function observe(raw) {
    if (!raw) return;
    if (provider === ZED_PROVIDER.anthropic && raw.prompt_tokens === undefined &&
        (raw.input_tokens !== undefined || raw.output_tokens !== undefined || raw.cache_read_input_tokens !== undefined)) {
      raw = toOpenAIUsage(mergeClaudeUsage(state.claudeNativeUsage, raw), "claude");
    } else if (provider === ZED_PROVIDER.openai && raw.input_tokens !== undefined) {
      raw = toOpenAIUsage(raw, "responses");
    }
    usage = agentUsage(usage, raw, onUsageObserved);
  }

  function rejected(failure, source) {
    const { status } = failure;
    const error = sanitizeClientError(failure.error, { status });
    observe(source?.response?.usage ?? source?.usage ?? source?.error?.usage ?? source?.response?.error?.usage ?? extractUsage(source));
    return { failure: { status, noRetry: true, payload: usage ? { error, usage } : { error } } };
  }

  function interrupted() {
    const error = { code: "stream_disconnected", message: "The upstream turn ended without a complete reply." };
    return { failure: { status: HTTP_STATUS.BAD_GATEWAY, noRetry: true, payload: { error, usage } } };
  }

  // Provider finishes are provisional inside Zed's outer status stream. An
  // explicit outer end can confirm a Messages stop_reason; a bare EOF cannot.
  function finish(eof = false) {
    if (!stops.size || open.size || (eof && provider === ZED_PROVIDER.anthropic && !messageStopped)) return interrupted();
    const body = Array.from(stops.values());
    if (usage) body.at(-1).usage = usage;
    return { done: true, body };
  }

  function providerChunks(converted) {
    const chunks = Array.isArray(converted) ? converted : [converted];
    const body = [];
    let metadata = true;
    for (const chunk of chunks) {
      if (!chunk) continue;
      if (chunk.error) return rejected(extractResponseError(chunk), chunk);
      if (!Array.isArray(chunk.choices)) continue;
      const choices = [];
      for (const [position, choice] of chunk.choices.entries()) {
        const index = choice.index ?? position;
        if (!isValidStreamIndex(index)) return interrupted();
        const delta = choice.delta ?? choice.message;
        if (stops.has(index)) {
          // Some compatible Chat streams repeat the same empty finish with
          // a final usage snapshot. Never repeat its finish or its content.
          if (choice.finish_reason === stops.get(index).choices[0].finish_reason &&
              (!delta || !Object.keys(delta).length)) continue;
          return interrupted();
        }
        if (!choice.finish_reason) open.add(index);
        else {
          open.delete(index);
          const stop = { id: chunk.id, model: chunk.model, created: chunk.created, object: "chat.completion.chunk",
            choices: [{ index, delta: {}, finish_reason: choice.finish_reason }] };
          if (chunk.service_tier) stop.service_tier = chunk.service_tier;
          if (chunk.safeguard_results) stop.safeguard_results = chunk.safeguard_results;
          stops.set(index, stop);
        }
        if (!delta) continue;
        const keys = Object.keys(delta);
        if (!keys.length) continue;
        if (keys.length > 1 || keys[0] !== "role") metadata = false;
        if (choice.message?.tool_calls) {
          for (const [i, tool] of choice.message.tool_calls.entries()) tool.index ??= i;
        }
        choices.push(choice.delta && !choice.finish_reason ? choice : { index, delta, finish_reason: null });
      }
      if (choices.length) {
        const part = { ...chunk, choices };
        delete part.usage;
        body.push(part);
      }
    }
    // Give the normal stream observer its snapshot as soon as we have
    // output. The outer status may still be pending when a caller leaves.
    if (usage && usage !== transferred && (body.length || !stops.size)) {
      if (!body.length) body.push({ object: "chat.completion.chunk", model, choices: [] });
      body.at(-1).usage = transferred = usage;
    }
    return body.length ? { body, metadata } : null;
  }

  function decode({ data, event: eventName }) {
    let text = data.trim();
    if (mode === "ndjson") {
      if (text.startsWith(":") || text.startsWith("event:")) return null;
      if (text.startsWith("data:")) text = text.slice(5).trimStart();
    }
    if (text === "[DONE]") return eventName === "error" ? interrupted() : finish();
    let envelope;
    try { envelope = JSON.parse(text); } catch { throw new Error("Malformed completion stream"); }
    if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) throw new Error("Invalid completion envelope");
    const status = envelope.status;
    const type = typeof status === "string" ? status : status?.type;
    const failed = type === "failed" || type === "error" || type === "cancelled" || type === "canceled" ||
      status?.failed != null || status?.error || Number(status) >= 400;
    if (failed || envelope.error || eventName === "error") {
      const detail = status?.failed ?? (status && typeof status === "object" ? status : envelope);
      const cause = detail?.error ?? envelope.error ?? envelope.event?.error ?? (eventName === "error" ? envelope.event ?? envelope : detail);
      const error = cause && typeof cause === "object" ? cause : { message: cause };
      const native = { error: { ...error, status: error.status ?? detail?.status_code ?? detail?.status ??
        envelope.status_code ?? (typeof status !== "object" ? status : undefined) },
        usage: detail?.usage ?? error.usage ?? envelope.usage ?? envelope.event?.usage };
      return rejected(extractResponseError(native), native);
    }
    const ended = type === "stream_ended" || status?.stream_ended != null;
    if (status != null && !envelope.type && !envelope.event && !envelope.choices) {
      observe(envelope.usage ?? status.usage ?? status.stream_ended?.usage);
      return ended ? finish() : null;
    }
    const event = Object.hasOwn(envelope, "event") ? envelope.event : envelope;
    if (!event || typeof event !== "object" || Array.isArray(event)) throw new Error("Invalid provider event");
    if (!event.type && eventName) event.type = eventName;
    if (event !== envelope) observe(envelope.usage);
    const failure = extractResponseError(event) || (provider === ZED_PROVIDER.google && geminiGenerationFailure(event)) ||
      (provider === ZED_PROVIDER.xai && chatChoiceFailure(event));
    if (failure) return rejected(failure, event);
    if (event.type === "message_stop") messageStopped = true;
    const before = state.usage;
    let converted;
    try {
      converted = convertProviderEvent(provider, event, state);
    } finally {
      // A terminal can carry valid accounting alongside an undecodable item.
      if (state.usage !== before) observe(state.usage);
      else if (event.usage || event.response?.usage) observe(event.usage ?? event.response.usage);
    }
    const frame = providerChunks(converted);
    if (!ended || frame?.failure) return frame;
    const terminal = finish();
    if (frame && terminal.body) terminal.body = frame.body.concat(terminal.body);
    return terminal;
  }
  return wrapChatEnvelopeStream(response, signal, { mode, decode, usage: () => usage, watchReads: true, onEof: () => finish(true) });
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

  async execute({ model, body, credentials, signal, log, proxyOptions = null, attemptBudget, checkAdmission, onUsageObserved }) {
    checkAttemptWindow(attemptBudget, signal);
    proxyOptions = agentPolicy({ credentials, proxyOptions });
    const { provider } = await this.resolveModel(model, credentials, signal, log, proxyOptions);
    checkAttemptWindow(attemptBudget, signal);
    const providerRequest = buildProviderRequest(provider, model, body, credentials);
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
      beforeDispatch: () => checkAgentDispatch({ attemptBudget, signal, checkAdmission }),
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

    const wrapped = response.ok ? await wrapZedCompletionStream(response, provider, model, signal, onUsageObserved) : response;
    signal?.throwIfAborted();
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
