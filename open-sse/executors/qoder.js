/**
 * QoderExecutor — sends OpenAI-format chat requests to Qoder's COSY-signed
 * inference endpoint at api3.qoder.sh, then unwraps Qoder's `{statusCodeValue,
 * body}` SSE envelope back into plain OpenAI SSE for the rest of the pipeline.
 *
 * Differences vs the previous placeholder:
 *   - URL is api3.qoder.sh/algo/api/v2/service/pro/sse/agent_chat_generation
 *     with `&Encode=1` so we can ship the body through the WAF-bypass
 *     encoder.
 *   - Authentication is COSY (RSA + AES + MD5 + ~17 Cosy-* headers), not
 *     a static HMAC.
 *   - The request shape Qoder expects is non-trivial (chat_context with
 *     mirrored modelConfig, business block with stable IDs, system text
 *     hoisted out of the messages array). All ported from the reference.
 *   - Model identifier is one of the canonical Qoder keys (auto / ultimate /
 *     performance / efficient / lite + frontier "*model" ids); the
 *     translator layer feeds us "qoder/<key>" so we strip the prefix.
 *   - Per-model `model_config` is fetched live from /algo/api/v2/model/list
 *     and cached. Sending the wrong block silently downgrades to a
 *     different model upstream, so a missing entry is a hard error.
 */

import { qoderEncodeBody } from "../shared/qoder/encoding.js";
import { buildCosyHeaders } from "../shared/qoder/cosy.js";
import { v4 as uuidv4 } from "uuid";
import { createHash } from "crypto";

import { BaseExecutor } from "./base.js";
import { retryVetoResponses, UpstreamHeadersTimeout } from "../config/accountTransport.js";
import { classifyProviderAccess } from "../services/providerAccess.js";
import { PROVIDERS } from "../config/providers.js";
import { fetchWithAccountPolicy, getAccountRoutingPolicy, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { checkAttemptWindow } from "../services/attemptBudget.js";
import { readOutputTokenCap } from "../translator/formats/maxTokens.js";
import { parseSuffix } from "../translator/concerns/thinkingUnified.js";
import { translateOpenAIToolChoice } from "../translator/concerns/openAIToolChoice.js";
import { FORMATS } from "../translator/formats.js";
import { ROLE, RESPONSES_TOOL } from "../translator/schema/index.js";
import { readMediaBody } from "../utils/mediaBody.js";
import { hasResponseWork } from "../utils/incurredUsage.js";
import { safeClientMessage } from "../utils/clientErrors.js";
import { chatJsonResponse, envelopeErrorResponse, wrapChatEnvelopeStream } from "./chatEnvelopeStream.js";
import { retryAfterDateMs } from "../services/accountFallback.js";
import { SSE_LIMITS } from "../utils/sse.js";
import { normalizeUsage } from "../utils/usageTracking.js";
import {
  COMMANDCODE_PEEK_LIMITS,
  STREAM_FIRST_CHUNK_TIMEOUT_MS,
  STREAM_HEADERS_TIMEOUT_MS,
  HTTP_STATUS,
  QODER_SSE_PEEK_TIMEOUT_MS,
  QODER_SSE_PEEK_MAX_BYTES,
} from "../config/runtimeConfig.js";
import {
  QODER_CHAT_URL_ENCODED,
  QODER_CHAT_BASE_ALT,
  QODER_CHAT_SIG_PATH,
} from "../shared/qoder/constants.js";
import { getQoderModelConfig, resolveQoderModels, isQoderPat, resolveQoderCredentials } from "../services/qoderModels.js";
import { OPENAI_BLOCK, CLAUDE_BLOCK } from "../translator/schema/blocks.js";
import { encodeDataUri } from "../translator/concerns/image.js";

/**
 * Hoist role:"system" messages out of the messages array (Qoder rejects
 * system in messages) and flatten multipart content arrays — EXCEPT image
 * blocks, which are preserved (see normalizeContent).
 */
function normalizeMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { messages: [], systemText: "" };
  }
  const systemParts = [];
  const out = [];
  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    if (msg.role === ROLE.SYSTEM || msg.role === ROLE.DEVELOPER) {
      const text = extractText(msg.content);
      if (text) systemParts.push(text);
      continue;
    }
    const cloned = { ...msg };
    cloned.content = normalizeContent(msg.content);
    out.push(cloned);
  }
  return { messages: out, systemText: systemParts.join("\n\n") };
}

/**
 * Normalize one message's content for Qoder.
 */
function normalizeContent(content) {
  if (typeof content === "string") return content;
  if (content == null) return "";
  if (!Array.isArray(content)) return String(content);

  const blocks = [];
  const textParts = [];
  let hasImage = false;
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    if (item.type === OPENAI_BLOCK.IMAGE_URL) {
      const url = typeof item.image_url === "string" ? item.image_url : item.image_url?.url;
      if (typeof url === "string" && url) {
        blocks.push({ type: OPENAI_BLOCK.IMAGE_URL, image_url: { url } });
        hasImage = true;
      }
    } else if (item.type === CLAUDE_BLOCK.IMAGE && item.source) {
      const src = item.source;
      const url = src.type === "base64" && src.data
        ? encodeDataUri(src.media_type || "image/png", src.data)
        : typeof src.url === "string" && src.url ? src.url : null;
      if (url) {
        blocks.push({ type: OPENAI_BLOCK.IMAGE_URL, image_url: { url } });
        hasImage = true;
      }
    } else if (typeof item.text === "string" && item.text) {
      if (hasImage || blocks.length) {
        blocks.push({ type: OPENAI_BLOCK.TEXT, text: item.text });
      } else {
        textParts.push(item.text);
      }
    }
  }

  if (!hasImage) return textParts.join("\n");
  if (textParts.length) blocks.unshift({ type: OPENAI_BLOCK.TEXT, text: textParts.join("\n") });
  return blocks;
}

function extractText(content) {
  if (typeof content === "string") return content;
  if (content == null) return "";
  if (Array.isArray(content)) {
    const parts = [];
    for (const item of content) {
      if (item && typeof item === "object") {
        if (item.type === "text" && typeof item.text === "string") {
          parts.push(item.text);
        } else if (typeof item.text === "string") {
          parts.push(item.text);
        }
      }
    }
    return parts.join("\n");
  }
  return String(content);
}

function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role === ROLE.USER) return extractText(m.content);
  }
  return "";
}

function stableHash(prefix, ...parts) {
  const h = createHash("sha256");
  h.update(prefix);
  for (const p of parts) {
    h.update("\0");
    h.update(String(p ?? ""));
  }
  return h.digest("hex").slice(0, 16);
}

function stableChatRecordId(model, messages, tools, maxTokens) {
  const h = createHash("sha256");
  h.update("qoder-record\0");
  h.update(String(model));
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    if (m.role) { h.update("\0"); h.update(m.role); }
    if (typeof m.content === "string" && m.content) {
      h.update("\0"); h.update(m.content);
    } else if (Array.isArray(m.content)) {
      h.update("\0");
      try { h.update(JSON.stringify(m.content)); } catch {}
    }
  }
  if (tools) {
    h.update("\0");
    try { h.update(JSON.stringify(tools)); } catch {}
  }
  h.update(`\0mt=${maxTokens}`);
  return h.digest("hex").slice(0, 16);
}

function truncate(s, n) {
  return s && s.length > n ? `${s.slice(0, n)}...` : s || "";
}

/**
 * Map the OpenAI-style request body into the exact shape Qoder expects.
 */
async function buildQoderRequestBody({ model, body, credentials, log, proxyOptions, signal, attemptBudget }) {
  const requestedModel = String(model || "").replace(/^qoder\//, "");
  const { cleanModel, override } = parseSuffix(requestedModel);
  const qoderKey = override ? cleanModel : requestedModel;
  
  // Fetch model config from dynamic API instead of relying on static QODER_MODEL_MAP.
  // This allows support for new Qoder models (e.g., qmodel_latest) without code changes.
  let modelConfig = await getQoderModelConfig(credentials, qoderKey, { log, proxyOptions, signal });
  if (!modelConfig) {
    checkAttemptWindow(attemptBudget, signal);
    // Try a forced refresh once before giving up — the cache may simply
    // not be populated yet on first ever call for this credential.
    const refreshed = await resolveQoderModels(credentials, { forceRefresh: true, log, proxyOptions, signal });
    const retried = refreshed?.rawConfigs.get(qoderKey);
    if (!retried) {
      throw new Error(
        `qoder: model_config for "${qoderKey}" not yet known (run a model list fetch or check upstream connectivity)`,
      );
    }
    modelConfig = { ...retried, key: qoderKey };
  }

  const { messages, systemText } = normalizeMessages(body.messages || []);
  let tools = Array.isArray(body.tools) ? body.tools : [];
  const choice = translateOpenAIToolChoice(body.tool_choice, tools, FORMATS.OPENAI);
  if (choice === "none") tools = [];
  else if (choice?.type === RESPONSES_TOOL.FUNCTION || choice?.type === RESPONSES_TOOL.ALLOWED_TOOLS) {
    const names = new Set((choice.allowed_tools?.tools || [choice]).map(tool => tool.function.name));
    tools = tools.filter(tool => names.has(tool?.function?.name ?? tool?.name));
  }
  const isReasoning = !!modelConfig.is_reasoning;
  const maxOutputTokens = Number(modelConfig.max_output_tokens);
  const requested = readOutputTokenCap(body);
  const maxTokens = Number.isSafeInteger(maxOutputTokens) && maxOutputTokens > 0
    ? Math.min(maxOutputTokens, requested ?? maxOutputTokens) : requested ?? 32_768;
  const parameters = { max_tokens: maxTokens };
  const effort = override?.mode === "auto" ? null : override?.level ?? body.reasoning_effort ?? body.reasoning?.effort;
  if (typeof effort === "string" && effort && effort !== "auto") parameters.reasoning_effort = effort;

  const lastUser = lastUserText(messages);
  const psd = credentials.providerSpecificData || {};
  const sessionId = stableHash("qoder-session", psd.userId, qoderKey);
  const recordId = stableChatRecordId(qoderKey, messages, tools, maxTokens);

  return {
    qoderKey,
    payload: {
      request_id: uuidv4(),
      request_set_id: recordId,
      chat_record_id: recordId,
      session_id: sessionId,
      stream: true,
      chat_task: "FREE_INPUT",
      is_reply: true,
      is_retry: false,
      source: 1,
      version: "3",
      session_type: "qodercli",
      agent_id: "agent_common",
      task_id: "common",
      code_language: "",
      chat_prompt: "",
      image_urls: null,
      aliyun_user_type: "",
      system: systemText,
      messages,
      tools,
      parameters,
      chat_context: {
        chatPrompt: "",
        imageUrls: null,
        extra: {
          context: [],
          modelConfig: { key: qoderKey, is_reasoning: isReasoning },
          originalContent: lastUser,
        },
        features: [],
        text: lastUser,
      },
      model_config: modelConfig,
      business: {
        product: "cli",
        version: "1.0.0",
        type: "agent",
        stage: "start",
        id: uuidv4(),
        name: truncate(lastUser, 30),
        begin_at: Date.now(),
      },
    },
    modelConfig,
  };
}

function parseQoderBody(body) {
  if (typeof body !== "string") return body;
  try { return JSON.parse(body); } catch { return body; }
}

const LOGIN_EXPIRED = {
  code: "login_expired", type: "authentication_error", message: "Login expired. Reconnect the account to continue.",
};

/** Queue saturation is retryable, whereas quota/payment blocks keep the 403 policy. */
function classifyQoderError(envelope, body, event) {
  const detail = body?.error && typeof body.error === "object" ? body.error : body;
  const code = detail?.code;
  const status = Number(envelope?.statusCodeValue);
  const rejected = Number.isInteger(status) && status >= 400 && status <= 599;
  // A success envelope can contain a bare typed rejection. Only classify
  // complete frames; raw HTTP errors go through the shared bounded parser.
  const expired = (!rejected || status === 401 || status === 403) && code != null
    && classifyProviderAccess("qoder", rejected ? status : 200, { error: detail })?.providerAccessFailure === "credential_reauthentication";
  const billing = String(code) === "110" || String(code) === "112" || !!detail?.pricingUrl;
  const queue = !expired && !billing && (String(code) === "10605" || detail?.isQueued === true);
  if (!expired && !queue && !billing && !rejected && !body?.error && event !== "error" && body?.type !== "error") return null;
  const message = typeof detail?.message === "string" ? detail.message : typeof body?.error === "string" ? body.error : body;
  const error = expired ? { ...LOGIN_EXPIRED } : { message: safeClientMessage(message, {
    fallback: queue ? "Upstream queue is full." : "Upstream request failed.",
  }) };
  if (!expired) {
    if (typeof code === "string" || Number.isInteger(code)) error.code = code;
    else if (rejected) error.code = status;
    for (const key of ["type", "param", "request_id"]) if (typeof detail?.[key] === "string") error[key] = detail[key];
  }
  const delay = detail?.retryAfterSeconds ?? envelope?.retryAfterSeconds;
  const seconds = typeof delay === "string" && /^\d+$/.test(delay) ? Number(delay) : delay;
  const retryAfterSeconds = (queue || status === 429 || status === 503) && Number.isSafeInteger(seconds) && retryAfterDateMs(String(seconds))
    ? seconds : null;
  if (retryAfterSeconds) error.retryAfterSeconds = delay;
  const usage = normalizeUsage(body?.usage ?? envelope?.usage ?? detail?.usage);
  return {
    status: expired ? (rejected ? status : HTTP_STATUS.FORBIDDEN) : queue ? HTTP_STATUS.RATE_LIMITED
      : billing ? HTTP_STATUS.FORBIDDEN : rejected ? status : HTTP_STATUS.BAD_GATEWAY,
    payload: usage ? { error, usage } : { error }, retryAfterSeconds,
    noRetry: hasResponseWork(body) || hasResponseWork(envelope),
  };
}

function decodeQoderFrame({ data, event }) {
  if (event !== "error") {
    if (!data) return null;
    if (data.trim() === "[DONE]") return { done: true };
  }
  const envelope = parseQoderBody(data);
  const wrapped = envelope != null && Object.hasOwn(envelope, "body");
  const body = wrapped ? parseQoderBody(envelope.body) : envelope;
  const failure = classifyQoderError(envelope, body, event);
  if (failure) return { failure };
  if (body === "[DONE]") {
    const usage = normalizeUsage(envelope.usage);
    return usage ? { done: true, body: { choices: [], usage } } : { done: true };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Malformed Qoder SSE event");
  const usage = wrapped && !body.usage && normalizeUsage(envelope.usage);
  if (usage) body.usage = usage;
  return { body, metadata: !body.choices && !body.usage };
}

const QODER_PEEK = { ...COMMANDCODE_PEEK_LIMITS, timeoutMs: QODER_SSE_PEEK_TIMEOUT_MS, bytes: QODER_SSE_PEEK_MAX_BYTES };

async function wrapQoderSSE(response, _model, signal, stream = false) {
  if (!response.ok) return response;
  const contentType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType === "application/json") {
    let frame;
    try {
      const bytes = await readMediaBody(response, { signal, maxBytes: SSE_LIMITS.eventChars, timeoutMs: STREAM_FIRST_CHUNK_TIMEOUT_MS });
      frame = decodeQoderFrame({ data: new TextDecoder("utf-8", { fatal: true }).decode(bytes) });
    } catch { signal?.throwIfAborted(); }
    signal?.throwIfAborted();
    if (frame?.failure) return envelopeErrorResponse(frame.failure, response);
    return chatJsonResponse(frame?.body, stream);
  }
  const ndjson = contentType === "application/x-ndjson" || contentType === "application/ndjson";
  if (contentType && !ndjson && contentType !== "text/event-stream") {
    retryVetoResponses.add(response);
    return response;
  }
  return wrapChatEnvelopeStream(response, signal, { mode: ndjson ? "ndjson" : "sse", decode: decodeQoderFrame, limits: QODER_PEEK });
}

export class QoderExecutor extends BaseExecutor {
  constructor() {
    super("qoder", PROVIDERS.qoder);
  }

  buildUrl(credentials) {
    // Job-token (jt-...) traffic must hit api2.qoder.sh — api3 rejects jt-
    // with "Login expired" (403). Device tokens (dt-...) stay on api3.
    const raw = credentials?.apiKey || credentials?.accessToken;
    if (typeof raw === "string" && !raw.startsWith("pt-") && (raw.startsWith("jt-") || (credentials?.accessToken || "").startsWith("jt-"))) {
      return `${QODER_CHAT_BASE_ALT}/algo${QODER_CHAT_SIG_PATH}?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1`;
    }
    return QODER_CHAT_URL_ENCODED;
  }

  // Override execute entirely — Qoder needs:
  //   - body built from translated chat completion payload
  //   - body encoded with QoderEncodeBody before signing
  //   - COSY headers built from the *encoded* body bytes
  //   - response stream re-wrapped from {statusCodeValue, body} to OpenAI SSE
  async execute({ model, body, stream, credentials, signal, log, proxyOptions = null, attemptBudget }) {
    checkAttemptWindow(attemptBudget, signal);
    proxyOptions ??= getAccountRoutingPolicy(credentials);
    // PAT (pt-...) → exchange for short-lived job token + resolve userId so
    // downstream COSY signing + catalog fetch work. Device tokens (dt-...) and
    // job tokens (jt-...) skip this and are used directly.
    const rawToken = credentials?.apiKey || credentials?.accessToken;
    if (isQoderPat(rawToken)) {
      try {
        credentials = await resolveQoderCredentials(credentials, proxyOptions, signal);
      } catch (err) {
        signal?.throwIfAborted();
        if (isAccountRoutingFailure(err)) throw err;
        log?.error?.("QODER", "PAT exchange failed");
        const fakeResp = new Response(
          JSON.stringify({ error: { message: "Account authorization failed. Reconnect the account." } }),
          { status: 401, headers: { "Content-Type": "application/json" } },
        );
        return { response: fakeResp, url: this.buildUrl(credentials), headers: {}, transformedBody: body };
      }
    }

    const url = this.buildUrl(credentials);
    const psd = credentials?.providerSpecificData || {};
    if (!psd.userId) {
      // No user id → no way to sign. Surface a 401 so the dashboard nudges
      // the user back to OAuth.
      const fakeResp = new Response(
        JSON.stringify({ error: { message: "qoder credential is missing userId; reconnect the account" } }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      );
      return { response: fakeResp, url, headers: {}, transformedBody: body };
    }
    if (!credentials?.accessToken) {
      // Same shape as the userId guard — clean 401 so chatCore reports
      // "reconnect" rather than bubbling cosy.js's synchronous throw as 500.
      const fakeResp = new Response(
        JSON.stringify({ error: { message: "qoder credential is missing accessToken; reconnect the account" } }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      );
      return { response: fakeResp, url, headers: {}, transformedBody: body };
    }

    let qoderKey;
    let payload;
    try {
      checkAttemptWindow(attemptBudget, signal);
      ({ qoderKey, payload } = await buildQoderRequestBody({ model, body, credentials, log, proxyOptions, signal, attemptBudget }));
    } catch (err) {
      checkAttemptWindow(attemptBudget, signal);
      if (isAccountRoutingFailure(err) || err.code === "unsupported_parameter" || err.code === "invalid_output_budget") throw err;
      const fakeResp = new Response(
        JSON.stringify({ error: { message: "The requested model is not available in the account catalog." } }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
      return { response: fakeResp, url, headers: {}, transformedBody: body };
    }

    checkAttemptWindow(attemptBudget, signal);
    const plainBody = Buffer.from(JSON.stringify(payload), "utf8");
    const encodedBodyStr = qoderEncodeBody(plainBody);
    const encodedBodyBuf = Buffer.from(encodedBodyStr, "latin1");

    let cosyHeaders;
    try {
      cosyHeaders = buildCosyHeaders(
        encodedBodyBuf,
        url,
        {
          userId: psd.userId,
          authToken: credentials.accessToken,
          name: credentials.displayName || "",
          email: credentials.email || "",
          machineId: psd.machineId || "",
        },
      );
    } catch (err) {
      // cosy.js throws synchronously on missing userId/authToken — surface
      // as 401 so chatCore prompts re-auth instead of returning a 500.
      const fakeResp = new Response(
        JSON.stringify({ error: { message: `qoder cosy signing failed: ${err.message}` } }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      );
      return { response: fakeResp, url, headers: {}, transformedBody: body };
    }

    const modelSource = (payload.model_config && payload.model_config.source) || "system";
    const headers = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "Cache-Control": "no-cache",
      "X-Model-Key": qoderKey,
      "X-Model-Source": modelSource,
      // gzip triggers signature validation on Qoder's CDN; force identity.
      "Accept-Encoding": "identity",
      ...cosyHeaders,
    };

    // Abort if upstream doesn't return response headers within connect timeout.
    checkAttemptWindow(attemptBudget, signal);
    const timeoutMs = this.config?.timeoutMs || STREAM_HEADERS_TIMEOUT_MS;
    const connectCtrl = new AbortController();
    const connectTimer = setTimeout(() => connectCtrl.abort(new UpstreamHeadersTimeout()), timeoutMs);
    const mergedSignal = signal ? AbortSignal.any([signal, connectCtrl.signal]) : connectCtrl.signal;

    let response;
    try {
      response = await fetchWithAccountPolicy(
        url,
        { method: "POST", headers, body: encodedBodyBuf, signal: mergedSignal, upstreamHeadersTimeoutMs: timeoutMs },
        proxyOptions,
      );
    } finally {
      clearTimeout(connectTimer);
    }

    if (!response.ok) {
      // Pass error response through unchanged so chatCore can capture it.
      return { response, url, headers, transformedBody: payload };
    }

    const wrapped = await wrapQoderSSE(response, `qoder/${qoderKey}`, mergedSignal, stream);
    return { response: wrapped, url, headers, transformedBody: payload };
  }

  parseError(response, bodyText, generic) {
    const parsed = super.parseError(response, bodyText, generic);
    if (response.status !== HTTP_STATUS.RATE_LIMITED) return parsed;
    const resetsAtMs = retryAfterDateMs(response.headers.get("retry-after"));
    return resetsAtMs ? { ...parsed, resetsAtMs } : parsed;
  }

  // Qoder device tokens don't refresh through OAuth — the upstream returns
  // 403 for our flow. Surfacing failure via 401-on-chat is enough; the
  // dashboard tells users to re-login when their token expires (~30 days).
  canRefreshCredentials() {
    return false;
  }

  async refreshCredentials() {
    return null;
  }

  needsRefresh() {
    return false;
  }
}

export default QoderExecutor;

// Internals exposed for unit tests. Not part of the public API — callers
// should import QoderExecutor and use its public methods.
export const __test__ = {
  normalizeMessages,
  wrapQoderSSE,
  buildQoderRequestBody,
};
