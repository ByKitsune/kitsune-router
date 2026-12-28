/**
 * Wrap provider endpoints (with built-in web search) into the unified
 * /v1/search response format. Supports gemini, antigravity, openai, xai, kimi,
 * perplexity.
 */
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { ANTIGRAVITY_CLI_USER_AGENT } from "../../providers/shared.js";
import { getModelUpstreamId } from "../../config/providerModels.js";
import { applyThinking, stripThinkingSuffix } from "../../translator/concerns/thinkingUnified.js";
import { randomUUID } from "node:crypto";
import { resolveSessionId } from "../../utils/sessionManager.js";
import { createAccountTransport, isAccountRoutingFailure } from "../../utils/accountTransport.js";
import { GOOGLE_RPC_HTTP, GOOGLE_RPC_STATUSES } from "../../config/errorConfig.js";
import { googleRpcError } from "../../services/googleEligibility.js";
import { classifyProviderAccess } from "../../services/providerAccess.js";
import { googleInBandFailure } from "../../utils/error.js";
import { limitWebText, publicWebUrl, readWebBody, readWebError } from "../fetch/webContent.js";
import { geminiGenerationFailure, geminiPromptBlock, toOpenAIFinish } from "../../translator/concerns/finishReason.js";
import { normalizeGeminiFrame } from "../../translator/concerns/googleResponse.js";
import { geminiAnnotations } from "../../translator/concerns/googleGrounding.js";
import { GEMINI_FINISH, OPENAI_FINISH } from "../../translator/schema/finishReasons.js";
import { GEMINI_ROLE, ROLE } from "../../translator/schema/roles.js";
import { RESPONSES_ITEM } from "../../translator/schema/blocks.js";
import { canonicalizeUsage, extractUsage } from "../../utils/usageTracking.js";

// Default search model + endpoint derive from registry searchViaChat (single source)
const searchModel = (id) => PROVIDER_MEDIA[id]?.searchViaChat?.defaultModel;
const searchEndpoint = (id, model) =>
  (PROVIDER_MEDIA[id]?.searchViaChat?.endpoint || "").replace("{model}", model || "");

const REQUEST_TIMEOUT_MS = 15000;
const DEFAULT_MAX_RESULTS = 10;

/**
 * Normalize a citation entry into the unified result shape.
 * @param {{url:string, title?:string, snippet?:string}} c
 * @param {number} index
 * @param {string} provider
 * @param {string} retrievedAt
 */
function toResult(c, index, provider, retrievedAt, contentOptions) {
  return {
    title: typeof c.title === "string" ? c.title : "",
    url: c.url,
    snippet: contentOptions?.snippet !== false && typeof c.snippet === "string" ? c.snippet : "",
    position: index + 1,
    score: null,
    published_at: typeof c.published_at === "string" ? c.published_at : null,
    favicon_url: null,
    content: contentOptions?.full_page !== false && typeof c.content === "string"
      ? limitWebText(c.content, contentOptions?.max_characters) : null,
    metadata: {},
    citation: { provider, retrieved_at: retrievedAt, rank: index + 1 },
    provider_raw: null
  };
}

// Antigravity search request envelope (mirrors the IDE client)
const AG_CLIENT_NAME = "antigravity";
const AG_SEARCH_GENERATION_CONFIG = { temperature: 1.0, maxOutputTokens: 8192 };
const AG_CONTEXT_BEFORE = 150;
const AG_CONTEXT_AFTER = 250;

/** Widen a grounded segment to its surrounding sentence(s) in the answer text. */
function expandSegment(text, startIndex, endIndex) {
  const start = Math.max(0, startIndex - AG_CONTEXT_BEFORE);
  const end = Math.min(text.length, endIndex + AG_CONTEXT_AFTER);
  let out = text.slice(start, end).trim();
  // Drop the partial words the window cut off at either edge
  if (start > 0) out = `...${out.replace(/^\S+/, "")}`;
  if (end < text.length) out = `${out.replace(/\S+$/, "")}...`;
  return out.trim();
}

/** Join deduped grounding pieces, skipping empties. */
function joinPieces(set, sep) {
  return [...(set || [])].filter(Boolean).join(sep).trim();
}

// A Responses tool action can contain sources not cited in the final text.
// Keep answer annotations first and never interpret tool/reasoning text as
// assistant output. Deduplication and URL checks are shared across adapters.
function readResponsesSearch(data, provider) {
  const text = [];
  const citations = [];
  const sources = [];
  let refused = false;
  let searched = false;
  const addResults = results => {
    if (!Array.isArray(results)) return;
    for (const result of results) {
      if (typeof result === "string") sources.push({ url: result });
      else if (result?.url || result?.link) sources.push({ title: result.title, snippet: result.snippet, url: result.url || result.link });
    }
  };
  if (!Array.isArray(data?.output)) throw new Error("Missing search output");
  for (const item of data.output) {
    if (item?.type === "web_search_call") {
      if (item.error != null || (item.status != null && item.status !== "completed")) throw new Error("Incomplete web search");
      searched = true;
      addResults(item.results);
      if (Array.isArray(item.action?.sources)) {
        for (const source of item.action.sources) {
          if (source?.type === "url") sources.push({ url: source.url, title: source.title });
        }
      }
    }
    if (provider === "perplexity-agent" && ["search_results", "web_search_results"].includes(item?.type)) {
      if (item.error != null || (item.status != null && item.status !== "completed")) throw new Error("Incomplete search results");
      addResults(item.results);
    }
    if (item?.type !== RESPONSES_ITEM.MESSAGE || (item.role !== ROLE.ASSISTANT && (provider === "openai" || item.role != null))) continue;
    if (item.error != null || (item.status != null && item.status !== "completed") || !Array.isArray(item.content)) {
      throw new Error("Incomplete web answer");
    }
    for (const part of item.content) {
      if (part?.type === RESPONSES_ITEM.REFUSAL) refused = true;
      if (part?.type !== RESPONSES_ITEM.OUTPUT_TEXT) continue;
      if (typeof part.text !== "string") throw new Error("Invalid web answer");
      text.push(part.text);
      for (const annotation of Array.isArray(part.annotations) ? part.annotations : []) {
        if (annotation?.type !== "url_citation") continue;
        const source = annotation.url_citation ?? annotation;
        citations.push({ url: source.url, title: source.title });
      }
    }
  }
  if (refused && !text.some(value => value.trim())) throw new Error("Web answer refused");
  if (searched) addResults(data.results);
  if (provider !== "openai" && Array.isArray(data.citations)) {
    for (const citation of data.citations) {
      const entry = normalizeCitation(citation);
      if (entry) citations.push({ url: entry.url, title: entry.title });
    }
  }
  return { text: text.join(""), citations: citations.concat(sources), tokens: data?.usage?.total_tokens };
}

/** Coerce a citation that might be a raw URL string or an object. */
function normalizeCitation(c) {
  if (!c) return null;
  if (typeof c === "string") return { url: c };
  if (typeof c === "object" && typeof c.url === "string") return c;
  return null;
}

// Some Google-compatible JSON responses use web.url. Preserve this existing
// spelling before the shared native decoder validates and indexes web.uri.
function normalizeGoogleSearch(data) {
  const candidate = (data?.response?.candidates ?? data?.candidates)?.[0];
  const metadata = candidate?.groundingMetadata ?? candidate?.grounding_metadata;
  const chunks = metadata?.groundingChunks ?? metadata?.grounding_chunks;
  if (Array.isArray(chunks)) {
    for (const chunk of chunks) {
      const web = chunk?.web;
      if (web?.uri == null && typeof web?.url === "string") web.uri = web.url;
    }
  }
  return normalizeGeminiFrame(data);
}

function readGoogleAnswer(response, limit) {
  const candidate = response?.candidates?.[0];
  if (candidate?.content?.role != null && candidate.content.role !== GEMINI_ROLE.MODEL) throw new Error("Invalid search role");
  if (candidate?.finishReason != null && candidate.finishReason !== GEMINI_FINISH.STOP) throw new Error("Incomplete search");
  // Keep empty slots for hidden and non-text parts. A Segment.partIndex
  // addresses the original part, not its rank among visible text parts.
  const parts = (candidate?.content?.parts ?? []).map(part =>
    (part.thought == null || part.thought === false) && typeof part.text === "string" ? part.text : "");
  const text = parts.join("");
  const grounding = candidate?.groundingMetadata;
  const sources = new Map();
  for (const chunk of grounding?.groundingChunks ?? []) {
    const web = chunk?.web;
    const url = web?.uri;
    if (!sources.has(url) && publicWebUrl(url)) {
      sources.set(url, { title: web.title || "", snippets: new Set(), contexts: new Set() });
      if (sources.size === limit) break;
    }
  }
  // Reuse the translator's UTF-8 byte boundary and exact quote checks.
  // Out-of-range, stale or thought-only evidence cannot invent a citation.
  if (sources.size) {
    for (const { url_citation: citation } of geminiAnnotations(grounding, parts)) {
      const source = sources.get(citation.url);
      if (!source) continue;
      const { start_index: start, end_index: end } = citation;
      source.snippets.add(text.slice(start, end));
      source.contexts.add(expandSegment(text, start, end));
    }
    // Some replies supply only the literal segment, with no offsets. Keep
    // that quote only if it is present in the indicated visible part.
    for (const support of grounding.groundingSupports ?? []) {
      const segment = support.segment;
      if (!segment || segment.startIndex != null || segment.endIndex != null || typeof segment.text !== "string" ||
          !segment.text || !Array.isArray(support.groundingChunkIndices)) continue;
      const visible = segment.partIndex == null ? text : Number.isSafeInteger(segment.partIndex) && parts[segment.partIndex];
      if (!visible || !visible.includes(segment.text)) continue;
      for (const index of support.groundingChunkIndices) {
        const source = Number.isSafeInteger(index) && sources.get(grounding.groundingChunks[index]?.web?.uri);
        if (source) {
          source.snippets.add(segment.text);
          source.contexts.add(segment.text);
        }
      }
    }
  }
  const citations = [...sources].map(([url, source]) => ({
    url, title: source.title, snippet: joinPieces(source.snippets, " | "), content: joinPieces(source.contexts, "\n\n") || null,
  }));
  return { text, citations, tokens: response?.usageMetadata?.totalTokenCount };
}

function completedChatMessage(data, allowSearchCall = false) {
  const choice = data?.choices?.[0];
  const message = choice?.message;
  if (!message || (message.role != null && message.role !== ROLE.ASSISTANT) || message.refusal || choice.error != null ||
      (choice.finish_reason != null && choice.finish_reason !== OPENAI_FINISH.STOP &&
        !(allowSearchCall && choice.finish_reason === OPENAI_FINISH.TOOL_CALLS))) throw new Error("Incomplete search answer");
  return message;
}

/**
 * Provider-specific configuration map. All providers must implement:
 * { endpoint, defaultModel, buildBody, buildHeaders, extractAnswer }
 * Optional: requireCredentials(credentials) → error string when a provider needs
 * more than a token (returns null when satisfied).
 */
const CHAT_SEARCH_CONFIG = {
  gemini: {
    endpoint: (model) => searchEndpoint("gemini", model),
    buildBody: (query) => ({
      contents: [{ role: "user", parts: [{ text: query }] }],
      tools: [{ google_search: {} }]
    }),
    buildHeaders: (token) => ({
      "Content-Type": "application/json",
      "x-goog-api-key": token
    }),
    extractAnswer: (data, limit) => readGoogleAnswer(data?.response ?? data, limit)
  },

  antigravity: {
    endpoint: () => searchEndpoint("antigravity"),
    // Upstream 403s on a missing or fabricated project — surface the real cause
    requireCredentials: (credentials) =>
      credentials?.projectId ? null : "Antigravity account has no projectId — reconnect the account",
    buildBody: (query, model, credentials) => {
      const upstreamModel = getModelUpstreamId("ag", model);
      const body = {
        project: credentials.projectId,
        model: stripThinkingSuffix(upstreamModel),
        userAgent: AG_CLIENT_NAME,
        requestId: `agent/${randomUUID()}/${Date.now()}/${randomUUID()}/1`,
        request: {
          sessionId: resolveSessionId({ connectionId: credentials.connectionId, scope: "antigravity" }),
          contents: [{ role: "user", parts: [{ text: query }] }],
          tools: [{ googleSearch: {} }],
          generationConfig: { ...AG_SEARCH_GENERATION_CONFIG }
        }
      };
      // Resolve the same model aliases and effort presets as chat, but retain
      // googleSearch: the chat executor's function-tool normalization drops it.
      return applyThinking("antigravity", upstreamModel, body, "antigravity");
    },
    buildHeaders: (token) => ({
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "User-Agent": ANTIGRAVITY_CLI_USER_AGENT
    }),
    extractAnswer: (data, limit) => readGoogleAnswer(data?.response ?? data, limit)
  },

  openai: {
    endpoint: () => searchEndpoint("openai"),
    // Hosted web_search uses Responses; require the tool for this search lane.
    // https://developers.openai.com/api/docs/guides/tools-web-search
    buildBody: (query, model) => ({
      model,
      input: query,
      store: false,
      tools: [{ type: "web_search" }],
      tool_choice: "required",
      include: ["web_search_call.action.sources"]
    }),
    buildHeaders: (token) => ({
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    }),
    extractAnswer: data => readResponsesSearch(data, "openai")
  },

  xai: {
    endpoint: () => searchEndpoint("xai"),
    buildBody: (query, model) => ({
      model,
      input: [{ role: "user", content: query }],
      tools: [{ type: "web_search" }]
    }),
    buildHeaders: (token) => ({
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    }),
    extractAnswer: data => readResponsesSearch(data, "xai")
  },

  kimi: {
    endpoint: () => searchEndpoint("kimi"),
    buildBody: (query, model) => ({
      model,
      messages: [{ role: "user", content: query }],
      tools: [
        { type: "builtin_function", function: { name: "$web_search" } }
      ]
    }),
    buildHeaders: (token) => ({
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    }),
    extractAnswer: (data) => {
      const msg = completedChatMessage(data, true);
      const text = msg.content ?? "";
      const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      const citations = [];
      for (const call of calls) {
        if (call?.function?.name !== "$web_search") throw new Error("Unexpected search tool");
        const argStr = call.function.arguments;
        const parsed = typeof argStr === "string" ? JSON.parse(argStr) : argStr;
        const items =
          parsed?.search_results ||
          parsed?.results ||
          parsed?.references ||
          [];
        if (Array.isArray(items)) {
          for (const it of items) {
            const url = it?.url || it?.link;
            if (!url) continue;
            citations.push({
              url,
              title: it.title || "",
              snippet: it.snippet || it.summary || ""
            });
          }
        }
      }
      if ((calls.length || data.choices[0].finish_reason === OPENAI_FINISH.TOOL_CALLS) &&
          !citations.some(citation => publicWebUrl(citation.url))) throw new Error("Pending search tool");
      const tokens = data?.usage?.total_tokens;
      return { text, citations, tokens };
    }
  },

  perplexity: {
    endpoint: () => searchEndpoint("perplexity"),
    buildBody: (query, model) => ({
      model,
      messages: [{ role: "user", content: query }]
    }),
    buildHeaders: (token) => ({
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    }),
    extractAnswer: (data) => {
      const msg = completedChatMessage(data);
      if (msg.tool_calls?.length) throw new Error("Pending search tool");
      const text = msg.content ?? "";
      // Citations define the order. Sonar reports titles and excerpts
      // separately, so merge only by exact URL, never by array position.
      const sources = new Map();
      for (const item of Array.isArray(data.citations) ? data.citations : []) {
        const entry = normalizeCitation(item);
        if (entry && !sources.has(entry.url)) sources.set(entry.url, { url: entry.url, title: entry.title, snippet: entry.snippet });
      }
      for (const item of Array.isArray(data.search_results) ? data.search_results : []) {
        if (typeof item?.url !== "string") continue;
        const source = sources.get(item.url) ?? { url: item.url };
        source.title ??= item.title;
        source.snippet ??= item.snippet;
        source.published_at ??= item.date ?? item.last_updated;
        sources.set(item.url, source);
      }
      const citations = sources.values();
      const tokens = data?.usage?.total_tokens;
      return { text, citations, tokens };
    }
  },

  "perplexity-agent": {
    endpoint: () => searchEndpoint("perplexity-agent"),
    buildBody: (query, model) => ({
      model,
      input: query,
      tools: [{ type: "web_search" }]
    }),
    buildHeaders: (token) => ({
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    }),
    extractAnswer: data => readResponsesSearch(data, "perplexity-agent")
  }
};

/**
 * Execute a chat-search request against the chosen provider.
 * @param {object} params
 * @param {string} params.provider
 * @param {string} params.query
 * @param {number} [params.maxResults]
 * @param {string} [params.model]
 * @param {{apiKey?:string, accessToken?:string}} params.credentials
 * @param {{info?:Function, warn?:Function, error?:Function}} [params.log]
 * @returns {Promise<{success:boolean, status?:number, error?:string, data?:object}>}
 */
export async function handleChatSearch({
  provider,
  query,
  maxResults,
  contentOptions,
  model,
  credentials,
  log,
  signal,
  observeUsage,
  proxyOptions = null
}) {
  const cancelled = () => ({ success: false, status: 499, error: "Client closed request", localFailure: true, errorScope: "request" });
  if (signal?.aborted) return cancelled();
  const startTime = Date.now();
  const cfg = Object.hasOwn(CHAT_SEARCH_CONFIG, provider) && CHAT_SEARCH_CONFIG[provider];

  if (!cfg) {
    return {
      success: false,
      status: 400,
      error: `Unsupported chat-search provider: ${provider}`
    };
  }

  if (!query || typeof query !== "string") {
    return { success: false, status: 400, error: "Missing query" };
  }

  const token = credentials?.apiKey || credentials?.accessToken;
  if (!token) {
    return {
      success: false,
      status: 401,
      error: "Missing credentials (apiKey or accessToken)"
    };
  }

  const credentialError = cfg.requireCredentials?.(credentials);
  if (credentialError) {
    return { success: false, status: 401, error: credentialError };
  }

  const limit = Number.isSafeInteger(maxResults) && maxResults > 0 ? maxResults : DEFAULT_MAX_RESULTS;
  const useModel = model || searchModel(provider);
  if (provider === "gemini" && (typeof useModel !== "string" || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(useModel) ||
      useModel.split("/").some(part => part === "." || part === ".."))) {
    return { success: false, status: 400, error: "Invalid search model", errorScope: "request", localFailure: true };
  }
  const url = cfg.endpoint(useModel);
  const body = cfg.buildBody(query, useModel, credentials);
  const headers = cfg.buildHeaders(token);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const transport = createAccountTransport(credentials, { signal: requestSignal, proxyOptions });

  const upstreamStart = Date.now();
  const google = provider === "antigravity" || provider === "gemini";
  let upstreamLatency;
  let answer;
  try {
    const resp = await transport.fetch(url, {
      method: "POST", headers, body: JSON.stringify(body),
    });
    upstreamLatency = Date.now() - upstreamStart;
    if (!resp.ok) {
      const failure = await readWebError(resp, provider, requestSignal, observeUsage);
      const denied = google && [401, 403].includes(resp.status);
      log?.warn?.("SEARCH", `[chatSearch] upstream error provider=${provider} status=${resp.status}`);
      return {
        ...failure, error: denied ? "Google denied search access" : failure.diagnostics.message,
        ...(denied ? { errorScope: "request", localFailure: true } : {}),
      };
    }
    let data = JSON.parse(await readWebBody(resp, requestSignal, REQUEST_TIMEOUT_MS));
    const rpc = google && googleRpcError(data);
    if (rpc) {
      const http = GOOGLE_RPC_HTTP.get(rpc.status) ?? GOOGLE_RPC_HTTP.get(GOOGLE_RPC_STATUSES[rpc.code]) ??
        (Number.isInteger(rpc.code) && rpc.code >= 400 && rpc.code <= 599 ? rpc.code : 502);
      const failure = googleInBandFailure(data, provider, http, rpc);
      if (observeUsage) observeUsage(canonicalizeUsage(failure.usage));
      return {
        success: false, status: failure.status, diagnostics: failure.error,
        error: [401, 403].includes(failure.status) ? "Google denied search access" : "Upstream search failed",
        localFailure: true, errorScope: "request",
      };
    }
    if (google) data = normalizeGoogleSearch(data);
    if (observeUsage) observeUsage(canonicalizeUsage(extractUsage(data)));
    const denial = !google && classifyProviderAccess(provider, resp.status, data);
    if (denial) return { success: false, status: denial.status, error: denial.message, diagnostics: denial, localFailure: true };
    if (data?.error != null || data?.response?.error != null || data?.incomplete_details != null ||
        data?.response?.incomplete_details != null || (data?.status != null && data.status !== "completed") ||
        (data?.response?.status != null && data.response.status !== "completed")) throw new Error("Incomplete search");
    if (google) {
      const failure = geminiGenerationFailure(data, provider);
      if (failure) return { success: false, status: failure.status, diagnostics: failure.error, error: failure.error.message,
        localFailure: true, errorScope: "request" };
      const candidate = (data?.response ?? data)?.candidates?.[0];
      if (geminiPromptBlock(data) || toOpenAIFinish(candidate?.finishReason, "gemini") === OPENAI_FINISH.CONTENT_FILTER) {
        return { success: false, status: 400, error: "The upstream service refused this search.",
          diagnostics: { code: OPENAI_FINISH.CONTENT_FILTER }, localFailure: true, errorScope: "request" };
      }
    }
    answer = cfg.extractAnswer(data, limit);
    if (typeof answer.text !== "string") throw new Error("Invalid search answer");
  } catch (err) {
    if (signal?.aborted) return cancelled();
    const timeout = controller.signal.aborted || err?.name === "AbortError" || err?.code === "media_body_timeout";
    log?.warn?.("SEARCH", `[chatSearch] ${timeout ? "timeout" : "failed"} provider=${provider}`);
    const error = timeout ? "Upstream timeout" : isAccountRoutingFailure(err)
      ? err.message : upstreamLatency == null ? "Upstream search unavailable" : "Invalid upstream search response";
    return { success: false, status: timeout ? 504 : 502, error, localFailure: true, errorScope: "request" };
  } finally {
    clearTimeout(timer);
  }

  const { text, citations, tokens } = answer;
  const retrievedAt = new Date().toISOString();
  const seen = new Set();
  const results = [];
  for (const entry of citations) {
    const citation = normalizeCitation(entry);
    if (!publicWebUrl(citation?.url) || seen.has(citation.url)) continue;
    seen.add(citation.url);
    results.push(toResult(citation, results.length, provider, retrievedAt, contentOptions));
    if (results.length === limit) break;
  }

  if (!text.trim() && !results.length) {
    return { success: false, status: 502, error: "No usable search result", localFailure: true, errorScope: "request" };
  }
  return {
    success: true,
    status: 200,
    data: {
      provider,
      query,
      results,
      answer: { source: provider, text: text || "", model: useModel },
      usage: { queries_used: 1, search_cost_usd: null, llm_tokens: Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : null },
      metrics: {
        response_time_ms: Date.now() - startTime,
        upstream_latency_ms: upstreamLatency,
        total_results_available: null
      },
      errors: []
    }
  };
}

export { CHAT_SEARCH_CONFIG };
