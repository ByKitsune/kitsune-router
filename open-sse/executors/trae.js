import { BaseExecutor } from "./base.js";
import { agentDocumentFailure, agentFailure, agentPolicy, agentUsage, checkAgentDispatch, fetchAgentRequest, readAgentDocument, textAgentMessages } from "./agentTransport.js";
import { envelopeErrorResponse, wrapChatEnvelopeStream } from "./chatEnvelopeStream.js";
import { retryVetoResponses, unconfirmedDelivery } from "../config/accountTransport.js";
import { FETCH_CONNECT_TIMEOUT_MS, HTTP_STATUS } from "../config/runtimeConfig.js";
import { consumeSSEStream, SSE_LIMITS } from "../utils/sse.js";
import { OPENAI_BLOCK, OPENAI_FINISH, ROLE } from "../translator/schema/index.js";
import { checkAttemptWindow } from "../services/attemptBudget.js";
import { PROVIDERS } from "../config/providers.js";
import { TRAE_APP_VERSION } from "../config/clientVersions.js";

// Trae executor — SOLO remote agent API.
//
// Flow:
//   1. POST {base}/chat_sessions          → { code:0, data:{ chat_session_id, message_id } }
//   2. GET  {base}/chat_sessions/{id}/events?reply_to_message_id={message_id}
//        → text/event-stream. Assistant text streams in `plan_item` events under
//          the `thought` field (cumulative per plan-item id). `token_usage` carries
//          usage; `done` ends the turn; `error` carries upstream errors.
//
// Auth: header `Authorization: Cloud-IDE-JWT <jwt>` (RS256, ~14-day lifetime).
// Identity fields for common_params live in credentials.providerSpecificData.

const timeout = Number(process.env.TRAE_STREAM_TIMEOUT_MS);
const STREAM_TIMEOUT_MS = Number.isInteger(timeout) && timeout > 0 && timeout <= 2_147_483_647 ? timeout : 300_000;
const TRAE_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36";

function flattenQuery(messages) {
  const parts = messages.map(({ role, content }) => {
    if (role === ROLE.SYSTEM || role === ROLE.DEVELOPER) return `[System]\n${content}`;
    if (role === ROLE.ASSISTANT) return `[Assistant]\n${content}`;
    return content;
  });
  // Trae expects query as a JSON-encoded string of typed content blocks.
  return JSON.stringify([{ type: OPENAI_BLOCK.TEXT, data: { content: parts.join("\n\n") } }]);
}

function sessionIdentifier(value) {
  if (Number.isSafeInteger(value) && value >= 0) return String(value);
  return typeof value === "string" && value.length <= 1024 && value.trim() && value !== "." && value !== ".."
    && value.isWellFormed() ? value : null;
}

async function readTurn(response, model, stream, signal, initialUsage, onUsageObserved) {
  const timeoutSignal = AbortSignal.timeout(STREAM_TIMEOUT_MS);
  const turnSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const identity = { id: `chatcmpl-trae-${Date.now()}`, created: Math.floor(Date.now() / 1000), model };
  const thoughts = new Map();
  const fragments = stream ? null : [];
  let sent = 0, events = 0, visible = false;
  let usage = initialUsage;
  let emittedUsage;
  const interrupted = () => ({
    status: timeoutSignal.aborted ? HTTP_STATUS.GATEWAY_TIMEOUT : HTTP_STATUS.BAD_GATEWAY, noRetry: true,
    payload: { error: { code: "stream_disconnected", message: "Upstream turn ended without a complete reply." }, usage },
  });
  const chunk = (delta, finish_reason = null) => ({ ...identity, object: "chat.completion.chunk",
    choices: [{ index: 0, delta, finish_reason }] });

  function decode({ event, data }) {
    if (++events > SSE_LIMITS.outputItems) return { failure: interrupted() };
    if (event && !["plan_item", "token_usage", "done", "error", "message"].includes(event)) return null;
    let value;
    try { value = JSON.parse(data); } catch { return { failure: interrupted() }; }
    if (!value || typeof value !== "object" || Array.isArray(value)) return { failure: interrupted() };
    const terminal = event === "done";
    const failed = terminal && (value.success === false || value.code != null && value.code !== 0 && value.code !== "0" ||
      ["failed", "error", "cancelled", "canceled"].includes(value.status) || Number(value.status_code ?? value.status) >= 400);
    if (event === "error" || failed || ((!event || terminal || event === "message") &&
        (value.error || value.type === "error" || value.response?.error))) {
      return { failure: agentFailure("trae", value, usage, onUsageObserved) };
    }
    if (event === "token_usage") {
      usage = agentUsage(usage, value, onUsageObserved);
      if (!stream || !usage) return null;
      emittedUsage = usage;
      return { metadata: true, body: { ...identity, object: "chat.completion.chunk", choices: [], usage } };
    }
    if (terminal) {
      usage = agentUsage(usage, value.usage, onUsageObserved);
      if (!visible) return { failure: interrupted() };
      return { done: true, body: { ...chunk({}, OPENAI_FINISH.STOP), ...(usage !== emittedUsage && { usage }) } };
    }
    if (event !== "plan_item" || !value.thought) return null;
    const id = sessionIdentifier(value.id);
    const text = value.thought;
    if (id === null || typeof text !== "string") return { failure: interrupted() };
    const previous = thoughts.get(id) ?? "";
    if (previous.startsWith(text)) return null; // Repeated or stale cumulative snapshot.
    if (!text.startsWith(previous) || (!previous && thoughts.size >= SSE_LIMITS.outputItems) ||
        sent + text.length - previous.length > SSE_LIMITS.eventChars) return { failure: interrupted() };
    const first = sent === 0;
    const content = text.slice(previous.length);
    visible ||= /\S/.test(content);
    sent += content.length;
    thoughts.set(id, text);
    // Different plan items may progress concurrently. Concatenating their
    // final values by ID would reorder bytes already seen by streaming callers.
    if (!stream) { fragments.push(content); return null; }
    const body = chunk({ ...(first && { role: ROLE.ASSISTANT }), content });
    if (usage && usage !== emittedUsage) body.usage = emittedUsage = usage;
    return { body };
  }

  try {
    if (stream) return await wrapChatEnvelopeStream(response, turnSignal, { decode, usage: () => usage, watchReads: true });
    let terminal;
    await consumeSSEStream(response.body, event => {
      const frame = decode(event);
      if (frame?.done || frame?.failure) { terminal = frame; return false; }
    }, { signal: turnSignal });
    turnSignal.throwIfAborted();
    if (!terminal?.done) return envelopeErrorResponse(terminal?.failure ?? interrupted(), response);
    return Response.json({ ...identity, object: "chat.completion",
      choices: [{ index: 0, message: { role: ROLE.ASSISTANT, content: fragments.join("") }, finish_reason: OPENAI_FINISH.STOP }],
      usage,
    }, { headers: { "x-should-retry": "false" } });
  } catch {
    signal?.throwIfAborted();
    return envelopeErrorResponse(interrupted(), response);
  }
}

export default class TraeExecutor extends BaseExecutor {
  constructor() {
    super("trae", PROVIDERS.trae);
  }

  base() {
    return (this.config?.baseUrl || "https://core-normal.trae.ai/api/remote/v1").replace(/\/$/, "");
  }

  buildHeaders(credentials, stream = true) {
    const token = credentials?.accessToken || "";
    const psd = credentials?.providerSpecificData || {};
    return {
      Authorization: `Cloud-IDE-JWT ${token}`,
      "Content-Type": "application/json",
      "X-Trae-Client-Type": "web",
      "X-Preferenced-Language": psd.appLanguage || "en",
      "x-user-region": psd.userRegion || "US",
      Referer: "https://solo.trae.ai/",
      "User-Agent": TRAE_UA,
      Accept: stream ? "text/event-stream" : "application/json",
    };
  }

  // SOLO session modes: "code" (model picker) vs "work" (fast auto lane).
  resolveMode(model) {
    const m = (model || "").trim().toLowerCase();
    if (m === "work" || m === "auto-work" || m === "solo-work") {
      return { mode: "work", strategy: "auto", modelName: "" };
    }
    const auto = !m || m === "auto";
    return { mode: "code", strategy: auto ? "auto" : "manual", modelName: auto ? "" : model };
  }

  // common_params is a JSON-encoded string embedded inside initial_message.
  commonParams(psd, mode, sessionId) {
    const cp = {
      language: "en-us",
      app_language: psd.appLanguage || "en",
      quality: "stable",
      app_version: psd.appVersion || TRAE_APP_VERSION,
      web_id: psd.webId || "",
      user_identity: psd.userIdentity || "Free",
      is_freshman: "0",
      biz_user_id: psd.bizUserId || "",
      user_unique_id: psd.userUniqueId || "",
      scope: psd.scope || "marscode-us",
      tenant: psd.tenant || "marscode",
      region: psd.region || "US-East",
      aiRegion: psd.aiRegion || psd.region || "US-East",
      is_privacy_mode: 0,
      privacy_mode: "off",
      solo_chat_mode: mode,
    };
    if (sessionId) cp.biz_session_id = sessionId;
    return JSON.stringify(cp);
  }

  // POST /chat_sessions — creates a session and submits the first turn.
  async createSession(headers, query, model, psd, signal, proxyOptions = null, admission = {}) {
    const { mode, strategy, modelName } = this.resolveMode(model);
    const body = {
      mode,
      environment_id: "default",
      initial_message: {
        chat_session_id: "",
        content: [],
        query,
        model_name: modelName,
        agent_type: "solo_agent_remote",
        model_selection_strategy: strategy,
        common_params: this.commonParams(psd, mode),
      },
      env: "remote",
      auto_create_project: false,
      origin: "web",
    };
    const request = { method: "POST", headers, body: JSON.stringify(body) };
    await checkAgentDispatch(admission);
    const response = await fetchAgentRequest(`${this.base()}/chat_sessions`, request, proxyOptions, signal, FETCH_CONNECT_TIMEOUT_MS);
    // Core owns bounded non-OK reads, including relay provenance and usage.
    if (!response.ok) return { response };
    const json = await readAgentDocument(response, signal);
    const sessionId = sessionIdentifier(json?.data?.chat_session_id);
    const messageId = sessionIdentifier(json?.data?.message_id);
    if (json?.code !== 0 || json.error || !sessionId || !messageId) {
      return { response: envelopeErrorResponse(agentFailure(this.provider, json, undefined, admission.onUsageObserved), response) };
    }
    return { sessionId, messageId, usage: agentUsage(undefined, json.usage, admission.onUsageObserved) };
  }

  async execute(options) {
    const { model, body, stream, credentials, signal, attemptBudget, checkAdmission } = options;
    checkAttemptWindow(attemptBudget, signal);
    const policy = agentPolicy(options);
    const headers = this.buildHeaders(credentials, stream !== false);
    const context = { url: this.base(), headers, transformedBody: body };
    const session = await this.createSession(headers, flattenQuery(textAgentMessages(body)), model,
      credentials?.providerSpecificData || {}, signal, policy, options);
    signal?.throwIfAborted();
    if (session.response) return { ...context, response: session.response };

    // This GET retrieves the submitted turn; an expired retry window must
    // not create a second session or discard work already in progress.
    try { await checkAgentDispatch({ signal, checkAdmission }); }
    catch (error) {
      signal?.throwIfAborted();
      if (error?.code === "STALE_CONNECTION_WRITE") throw error;
      throw unconfirmedDelivery();
    }
    const url = `${context.url}/chat_sessions/${encodeURIComponent(session.sessionId)}/events?reply_to_message_id=${encodeURIComponent(session.messageId)}`;
    const upstream = await fetchAgentRequest(url, {
      method: "GET", headers: { ...headers, Accept: "text/event-stream" },
    }, policy, signal);
    retryVetoResponses.add(upstream);
    if (!upstream.ok) return { ...context, response: upstream };
    if (!upstream.body || /json/i.test(upstream.headers.get("content-type"))) {
      const document = await readAgentDocument(upstream, signal);
      return { ...context, response: envelopeErrorResponse(agentDocumentFailure(this.provider, document, session.usage, options.onUsageObserved), upstream) };
    }
    const response = await readTurn(upstream, model, stream !== false, signal, session.usage, options.onUsageObserved);
    signal?.throwIfAborted();
    return { ...context, response };
  }

  // Cloud-IDE-JWT refresh is owned by services/tokenRefresh/providers.js.
  canRefreshCredentials() {
    return false;
  }

  async refreshCredentials() {
    return null;
  }
}
