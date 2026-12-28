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
import { hasExplicitVeto, RETRY_INSPECTION, retryVetoResponses, UpstreamHeadersTimeout } from "../config/accountTransport.js";
import { unmarkedManagedRelayDenials } from "../config/managedRelay.js";
import { PROVIDER_ID_TO_ALIAS } from "../config/providerModels.js";
import { classifyProviderAccess } from "../services/providerAccess.js";
import { PROVIDERS } from "../config/providers.js";
import { discardAccountResponse, fetchWithAccountPolicy, getAccountRoutingPolicy, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { completeErrorFraming, MAX_UPSTREAM_ERROR_BYTES } from "../utils/error.js";
import { checkAttemptWindow } from "../services/attemptBudget.js";
import { readOutputTokenCap } from "../translator/formats/maxTokens.js";
import { parseSuffix } from "../translator/concerns/thinkingUnified.js";
import { translateOpenAIToolChoice } from "../translator/concerns/openAIToolChoice.js";
import { FORMATS } from "../translator/formats.js";
import { ROLE, RESPONSES_TOOL, OPENAI_BLOCK, CLAUDE_BLOCK, RESPONSES_ITEM } from "../translator/schema/index.js";
import { normalizeMediaPart } from "../translator/concerns/multimodal.js";
import { mergeOpenAIUsage } from "../translator/concerns/usage.js";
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
import { getQoderModelConfig, resolveQoderModels, isQoderPat, resolveQoderCredentials, invalidateQoderJobToken } from "../services/qoderModels.js";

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
    const image = normalizeMediaPart(item);
    if (image?.type === OPENAI_BLOCK.IMAGE_URL) {
      blocks.push(image);
      hasImage = true;
    } else if (item?.type === OPENAI_BLOCK.IMAGE_URL || item?.type === CLAUDE_BLOCK.IMAGE || item?.type === RESPONSES_ITEM.INPUT_IMAGE) {
      throw Object.assign(new Error("The image is missing a usable URL or inline data."), { code: "unsupported_parameter", param: "messages" });
    } else {
      const text = typeof item === "string" ? item : item?.text;
      if (typeof text !== "string" || !text) continue;
      if (hasImage) blocks.push({ type: OPENAI_BLOCK.TEXT, text });
      else textParts.push(text);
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
      const text = typeof item === "string" ? item : item?.text;
      if (typeof text === "string") parts.push(text);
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
  const route = String(model || "");
  const requestedModel = route.startsWith("qoder/") || route.startsWith(`${PROVIDER_ID_TO_ALIAS.qoder}/`)
    ? route.slice(route.indexOf("/") + 1) : route;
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
    if (!refreshed) throw Object.assign(new Error("The Qoder account catalog is currently unavailable."), { code: "catalog_unavailable" });
    modelConfig = refreshed.rawConfigs.get(qoderKey);
    if (!modelConfig) {
      // A display name is not a stable routing identity. Suggest only a
      // unique key returned on this account; never substitute another model.
      const matches = refreshed.models.filter(row => row.name.toLowerCase() === qoderKey.toLowerCase());
      const hint = matches.length === 1 && /^[\w.-]{1,100}$/.test(matches[0].id) ? ` Use the listed model key "${matches[0].id}".` : "";
      throw Object.assign(new Error(`The requested model is not available in the account catalog.${hint}`), { code: "model_not_supported" });
    }
  }

  const { messages, systemText } = normalizeMessages(body.messages || []);
  // The vision path needs the same model source as X-Model-Source. Do not
  // drop or replace a provider-selected source, including for text traffic.
  if (messages.some(message => Array.isArray(message.content))) {
    if (modelConfig.is_vl === false) {
      throw Object.assign(new Error("The selected Qoder model does not support image input."), { code: "unsupported_parameter", param: "messages" });
    }
    if (!modelConfig.source) modelConfig = { ...modelConfig, source: "system" };
  }
  let tools = Array.isArray(body.tools) ? body.tools : [];
  const choice = translateOpenAIToolChoice(body.tool_choice, tools, FORMATS.OPENAI);
  if (choice === "none") tools = [];
  else if (choice?.type === RESPONSES_TOOL.FUNCTION || choice?.type === RESPONSES_TOOL.ALLOWED_TOOLS) {
    const names = new Set((choice.allowed_tools?.tools || [choice]).map(tool => tool.function.name));
    tools = tools.filter(tool => names.has(tool?.function?.name ?? tool?.name));
  }
  const isReasoning = modelConfig.is_reasoning === true;
  const maxOutputTokens = typeof modelConfig.max_output_tokens === "string" ? Number(modelConfig.max_output_tokens) : modelConfig.max_output_tokens;
  const requested = readOutputTokenCap(body);
  const maxTokens = Number.isSafeInteger(maxOutputTokens) && maxOutputTokens > 0
    ? Math.min(maxOutputTokens, requested ?? maxOutputTokens) : requested ?? 32_768;
  const parameters = { max_tokens: maxTokens };
  const effort = override?.mode === "auto" ? null : override?.mode === "none" ? "none"
    : override?.level ?? body.reasoning_effort ?? body.reasoning?.effort;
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

function qoderUsage(envelope, body) {
  const inner = mergeOpenAIUsage(body?.error?.usage, body?.usage);
  return normalizeUsage(envelope === body ? inner : mergeOpenAIUsage(envelope?.usage, inner));
}

/** Queue saturation is retryable, whereas quota/payment blocks keep the 403 policy. */
function classifyQoderError(envelope, body, event) {
  const detail = body?.error && typeof body.error === "object" ? body.error : body;
  const code = detail?.code;
  const nativeStatus = envelope?.statusCodeValue;
  let status = typeof nativeStatus === "string" && /^\d{3}$/.test(nativeStatus) ? Number(nativeStatus) : nativeStatus;
  if ((status == null || status === 200) && (body?.error || event === "error" || body?.type === "error")) {
    const hint = detail?.statusCode ?? detail?.status_code ?? detail?.status;
    if ((typeof hint === "string" || typeof hint === "number") && /^[45]\d\d$/.test(hint)) status = Number(hint);
  }
  const rejected = Number.isInteger(status) && status >= 400 && status <= 599;
  const malformed = nativeStatus != null && status !== 200 && !rejected;
  // A success envelope can contain a bare typed rejection. An application
  // queue hint must not override a credential or access denial.
  const typedError = rejected || body?.error || body?.type === "error" || event === "error";
  const bareLoginError = !body?.choices && (code === 105 || code === "105" || code === LOGIN_EXPIRED.code);
  const access = !malformed && code != null && (typedError || bareLoginError)
    && classifyProviderAccess("qoder", rejected ? status : 200, { error: detail });
  const expired = access?.providerAccessFailure === "credential_reauthentication";
  const billing = !access && (code === 110 || code === "110" || code === 112 || code === "112" || !!detail?.pricingUrl);
  const queue = !access && !billing && (code === 10605 || code === "10605" || detail?.isQueued === true);
  const tooLong = code === "80411" || code === 80411;
  const duplicate = code === 103 || code === "103";
  if (!access && !queue && !billing && !tooLong && !duplicate && !malformed && !rejected && !body?.error && event !== "error" && body?.type !== "error") return null;
  const usage = qoderUsage(envelope, body);
  if (malformed || tooLong || duplicate) {
    const error = tooLong && !malformed
      ? { code: "context_length_exceeded", type: "invalid_request_error", message: "The input is too long for the selected Qoder model." }
      : { code: duplicate ? "duplicate_request" : "invalid_upstream_response", message: duplicate
        ? "The provider has already received this request." : "The provider returned an invalid response status." };
    return { status: tooLong && !malformed ? 400 : 502, payload: { error, ...(usage && { usage }) }, noRetry: true };
  }
  const message = typeof detail?.message === "string" ? detail.message : typeof body?.error === "string" ? body.error : body;
  const error = expired ? { ...LOGIN_EXPIRED } : { message: access?.message ?? safeClientMessage(message, {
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
  return {
    status: access ? (rejected ? status : HTTP_STATUS.FORBIDDEN) : queue ? HTTP_STATUS.RATE_LIMITED
      : billing ? HTTP_STATUS.FORBIDDEN : rejected ? status : HTTP_STATUS.BAD_GATEWAY,
    payload: usage ? { error, usage } : { error }, retryAfterSeconds, expired,
    noRetry: !!access || hasExplicitVeto(body) || hasExplicitVeto(envelope) || hasResponseWork(body) || hasResponseWork(envelope),
  };
}

function decodeQoderFrame({ data, event }, state) {
  if (event !== "error") {
    if (!data) return null;
    if (data.trim() === "[DONE]") return { done: true };
  }
  const envelope = parseQoderBody(data);
  const wrapped = envelope != null && Object.hasOwn(envelope, "body");
  const body = wrapped ? parseQoderBody(envelope.body) : envelope;
  const failure = classifyQoderError(envelope, body, event);
  if (failure) {
    if (state.veto) failure.noRetry = true;
    if (failure.expired) state.onExpired?.();
    return { failure };
  }
  if (body === "[DONE]") {
    const usage = normalizeUsage(envelope.usage);
    return usage ? { done: true, body: { choices: [], usage } } : { done: true };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Malformed Qoder SSE event");
  if (wrapped && envelope.usage) {
    const usage = qoderUsage(envelope, body);
    if (usage) body.usage = usage;
  }
  if (Array.isArray(body.choices)) {
    for (const choice of body.choices) {
      if (choice?.delta?.role === "") delete choice.delta.role;
      if (choice?.message?.role === "") choice.message.role = ROLE.ASSISTANT;
    }
  }
  if (body.usage) state.usage = normalizeUsage(mergeOpenAIUsage(state.usage, body.usage));
  const metadata = !body.choices?.length && !body.usage;
  if (metadata) state.veto ||= hasExplicitVeto(body) || hasExplicitVeto(envelope) || hasResponseWork(body) || hasResponseWork(envelope);
  return { body, metadata };
}

const QODER_PEEK = { ...COMMANDCODE_PEEK_LIMITS, timeoutMs: QODER_SSE_PEEK_TIMEOUT_MS, bytes: QODER_SSE_PEEK_MAX_BYTES };

async function wrapQoderSSE(response, _model, signal, stream = false, onExpired) {
  if (!response.ok) return response;
  if (response.status === 206 || response.headers.has("content-range")) {
    discardAccountResponse(response);
    return chatJsonResponse(null, stream);
  }
  const state = { onExpired, veto: false };
  const contentType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType === "application/json") {
    let frame;
    try {
      const bytes = await readMediaBody(response, { signal, maxBytes: SSE_LIMITS.eventChars, timeoutMs: STREAM_FIRST_CHUNK_TIMEOUT_MS });
      if (completeErrorFraming(response, bytes.byteLength)) {
        frame = decodeQoderFrame({ data: new TextDecoder("utf-8", { fatal: true }).decode(bytes) }, state);
      }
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
  return wrapChatEnvelopeStream(response, signal, {
    mode: ndjson ? "ndjson" : "sse", decode: frame => decodeQoderFrame(frame, state),
    usage: () => state.usage, limits: QODER_PEEK,
  });
}

// A rejected PAT-derived job must not remain warm until its advertised expiry.
// Inspect only complete, trusted denials and leave the original response with
// Core for its own access decision and accounting. Never repeat this POST.
async function inspectQoderRejection(response, signal, onExpired) {
  if (unmarkedManagedRelayDenials.has(response) || ![400, 401, 403].includes(response.status)) return response;
  let body;
  try {
    const bytes = await readMediaBody(response.clone(), { signal, maxBytes: MAX_UPSTREAM_ERROR_BYTES, timeoutMs: RETRY_INSPECTION.timeoutMs });
    if (!completeErrorFraming(response, bytes.byteLength)) return response;
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    if (signal?.aborted) discardAccountResponse(response);
    signal?.throwIfAborted();
    return response;
  }
  const failure = classifyQoderError({ statusCodeValue: response.status }, body);
  if (failure.expired) onExpired?.();
  if (response.status === 401 || (failure.status !== 429 && failure.payload.error.code !== "context_length_exceeded" &&
      failure.payload.error.code !== "duplicate_request")) return response;
  discardAccountResponse(response);
  return envelopeErrorResponse(failure, response);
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
  async execute({ model, body, stream, credentials, signal, log, proxyOptions = null, attemptBudget, checkAdmission }) {
    checkAttemptWindow(attemptBudget, signal);
    proxyOptions ??= getAccountRoutingPolicy(credentials);
    // PAT (pt-...) → exchange for short-lived job token + resolve userId so
    // downstream COSY signing + catalog fetch work. Device tokens (dt-...) and
    // job tokens (jt-...) skip this and are used directly.
    const rawToken = credentials?.apiKey || credentials?.accessToken;
    let onExpired;
    if (isQoderPat(rawToken)) {
      try {
        credentials = await resolveQoderCredentials(credentials, proxyOptions, signal);
        onExpired = () => invalidateQoderJobToken(credentials);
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
      if (err.code !== "catalog_unavailable" && err.code !== "model_not_supported") throw err;
      const unavailable = err.code === "catalog_unavailable";
      const response = Response.json({ error: { code: err.code, message: err.message,
        type: unavailable ? "server_error" : "invalid_request_error" } }, { status: unavailable ? 503 : 400 });
      return { response, url, headers: {}, transformedBody: body };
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
    } catch {
      const fakeResp = new Response(
        JSON.stringify({ error: { message: "Qoder could not prepare the request. Check the account configuration." } }),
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

    // The account can be paused or replaced while resolving a job or catalog.
    if (checkAdmission && !await checkAdmission()) {
      signal?.throwIfAborted();
      throw Object.assign(new Error("The selected connection changed before dispatch"), { code: "STALE_CONNECTION_WRITE" });
    }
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
      const rejection = await inspectQoderRejection(response, mergedSignal, onExpired);
      return { response: rejection, url, headers, transformedBody: payload };
    }

    const wrapped = await wrapQoderSSE(response, `qoder/${qoderKey}`, mergedSignal, stream, onExpired);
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
