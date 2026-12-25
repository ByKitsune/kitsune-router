import { BaseExecutor } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import { SSE_DONE, SSE_HEADERS_NO_BUFFER } from "../utils/sseConstants.js";
import { setImmediate as yieldToIO } from "node:timers/promises";
import { createSSEParser, parseSSEEvent, SSE_LIMITS, sseChunk } from "../utils/sse.js";
import { discardAccountResponse, fetchWithAccountPolicy, getAccountRoutingPolicy, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { RETRY_INSPECTION, retryVetoResponses, unconfirmedDelivery } from "../config/accountTransport.js";
import { unmarkedManagedRelayDenials } from "../config/managedRelay.js";
import { UPSTREAM_JSON_MAX_BYTES, UPSTREAM_JSON_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { readMediaBody } from "../utils/mediaBody.js";
import { completeErrorFraming, MAX_UPSTREAM_ACCOUNTING_BYTES, parseErrorJson, requestRefusalDetails } from "../utils/error.js";
import { classifyProviderAccess } from "../services/providerAccess.js";
import { FORMATS } from "../translator/formats.js";
import { OPENAI_BLOCK, OPENAI_FINISH, ROLE } from "../translator/schema/index.js";
import { buildChunk } from "../translator/concerns/chunk.js";
import { extractResponseError } from "../translator/concerns/responseError.js";
import { reportedUsageCost, toOpenAIUsage } from "../translator/concerns/usage.js";
import { mergeUsageSnapshot } from "../utils/usageTracking.js";

const PPLX_SSE_ENDPOINT = PROVIDERS["perplexity-web"].baseUrl;
const PPLX_API_VERSION = "2.18";
const PPLX_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

const MODEL_MAP = {
  "pplx-auto": ["concise", "pplx_pro"],
  "pplx-sonar": ["copilot", "experimental"],
  "pplx-gpt": ["copilot", "gpt54"],
  "pplx-gemini": ["copilot", "gemini31pro_high"],
  "pplx-sonnet": ["copilot", "claude46sonnet"],
  "pplx-opus": ["copilot", "claude46opus"],
  "pplx-nemotron": ["copilot", "nv_nemotron_3_super"],
};

const THINKING_MAP = {
  "pplx-gpt": "gpt54_thinking",
  "pplx-sonnet": "claude46sonnetthinking",
  "pplx-opus": "claude46opusthinking",
};

const CITATION_RE = /\[\d+\]/g;
const GROK_TAG_RE = /<grok:[^>]*>.*?<\/grok:[^>]*>/gs;
const GROK_SELF_RE = /<grok:[^>]*\/>/g;
const XML_DECL_RE = /<[?]xml[^?]*[?]>/g;
const RESPONSE_TAG_RE = /<\/?response\b[^>]*>/gi;
const MAX_QUERY_CHARS = 96000;
const EMPTY_EVENTS = new Set(["end_of_stream", "error"]);

function cleanResponse(text) {
  let t = text;
  t = t.replace(XML_DECL_RE, "");
  t = t.replace(CITATION_RE, "");
  t = t.replace(GROK_TAG_RE, "");
  t = t.replace(GROK_SELF_RE, "");
  t = t.replace(RESPONSE_TAG_RE, "");
  return t;
}

function parseOpenAIMessages(messages) {
  const instructions = [];
  const history = [];
  for (const msg of messages) {
    const role = msg?.role || ROLE.USER;
    let content = "";
    if (typeof msg?.content === "string") content = msg.content;
    else if (Array.isArray(msg?.content)) {
      content = msg.content.map(part => typeof part === "string" ? part : part?.text ?? "").join(" ");
    }
    if (!content.trim()) continue;
    if (role === ROLE.SYSTEM || role === ROLE.DEVELOPER) instructions.push(content);
    else if (role === ROLE.USER || role === ROLE.ASSISTANT) history.push({ role, content });
  }
  const currentMsg = history.at(-1)?.role === ROLE.USER ? history.pop().content : "";
  return { systemMsg: instructions.join("\n"), history, currentMsg };
}

function buildPplxRequestBody(query, mode, modelPref, followUpUuid) {
  const tz = typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC";
  return {
    query_str: query,
    params: {
      query_str: query,
      search_focus: "internet",
      mode,
      model_preference: modelPref,
      sources: ["web"],
      attachments: [],
      frontend_uuid: crypto.randomUUID(),
      frontend_context_uuid: crypto.randomUUID(),
      version: PPLX_API_VERSION,
      language: "en-US",
      timezone: tz,
      search_recency_filter: null,
      is_incognito: true,
      use_schematized_api: true,
      last_backend_uuid: followUpUuid,
    },
  };
}

function formatToolsHint(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return "";
  const lines = tools.map((t) => {
    const fn = t?.function || t || {};
    const name = fn.name || "unnamed";
    const desc = (fn.description || "").split("\n")[0].slice(0, 200);
    return `- ${name}: ${desc}`;
  });
  return `Available tools (reference only, cannot invoke):\n${lines.join("\n")}`;
}

function buildQuery(parsed, followUpUuid, tools) {
  if (followUpUuid) return parsed.currentMsg;
  const obj = {};
  const instr = [];
  if (parsed.systemMsg.trim()) instr.push(parsed.systemMsg.trim());
  const toolsHint = formatToolsHint(tools);
  if (toolsHint) instr.push(toolsHint);
  instr.push("You have built-in web search. Answer questions directly using search results.");
  obj.instructions = instr;
  if (parsed.history.length > 0) obj.history = parsed.history;
  if (parsed.currentMsg) obj.query = parsed.currentMsg;
  else if (parsed.history.length === 0) obj.query = "";
  return JSON.stringify(obj);
}

function reportedUsage(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const responses = raw.input_tokens !== undefined || raw.output_tokens !== undefined;
  if (!responses && raw.prompt_tokens === undefined && raw.completion_tokens === undefined && raw.total_tokens === undefined) {
    const cost = reportedUsageCost(raw);
    return cost === undefined ? null : { cost };
  }
  return toOpenAIUsage(raw, responses ? "responses" : "openai");
}

function providerFailure(event, httpStatus) {
  const raw = event?.error && typeof event.error === "object" && !Array.isArray(event.error) ? event.error : event;
  const code = raw?.code ?? raw?.error_code;
  const numericStatus = [raw?.statusCode, raw?.status_code, raw?.status]
    .find(status => (typeof status === "number" || typeof status === "string") && /^[45]\d{2}$/.test(status));
  const error = { code, type: raw?.type, statusCode: numericStatus };
  const refusal = requestRefusalDetails({ ...error, message: raw?.error_message ?? raw?.message }, "perplexity-web");
  // The web endpoint embeds private query/session data in error_message.
  if (refusal) return { statusCode: refusal.status, type: refusal.type, code: refusal.code,
    message: "The upstream service refused this prompt." };
  const denial = classifyProviderAccess("perplexity-web", httpStatus ?? 200, { error });
  const status = denial?.status ?? httpStatus ?? extractResponseError({ error }).status;
  const message = denial?.message ?? (status === 401 ? "Upstream authentication failed. Check your session."
    : status === 403 ? "The upstream service denied this request."
    : status === 429 ? "The upstream service rate limited this request."
    : "The upstream service failed to complete this request.");
  // Preserve the verified native code across the internal Chat bridge. The
  // shared classifier derives its own private decision at the consumer.
  return { message, type: "upstream_error", statusCode: status,
    code: denial ? (code ?? raw.type) : "upstream_error" };
}

function errorResponse(error, usage, upstream) {
  const headers = new Headers({ "x-should-retry": "false" });
  for (const name of ["retry-after", "retry-after-ms", "x-request-id"]) {
    if (error.statusCode === 400 && name !== "x-request-id") continue;
    const value = upstream?.headers.get(name);
    if (value) headers.set(name, value);
  }
  return Response.json({ error, ...(usage && { usage }) }, { status: error.statusCode, headers });
}

async function httpFailure(response, signal) {
  retryVetoResponses.add(response);
  // The shared HTTP reader owns structured responses, including the private
  // relay marker. A web frontend can also return endless plain text or HTML.
  if (!response.ok && (/json/i.test(response.headers.get("content-type")) || unmarkedManagedRelayDenials.has(response))) return response;
  let data;
  try {
    const bytes = await readMediaBody(response, {
      signal, maxBytes: MAX_UPSTREAM_ACCOUNTING_BYTES,
      timeoutMs: response.ok ? RETRY_INSPECTION.timeoutMs : RETRY_INSPECTION.untypedTimeoutMs,
    });
    if (completeErrorFraming(response, bytes.length)) data = parseErrorJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    signal?.throwIfAborted();
  }
  const status = response.ok ? (isFailure(data) ? undefined : 502) : response.status;
  return errorResponse(providerFailure(data, status), reportedUsage(data?.usage ?? data?.error?.usage), response);
}

function isFailure(event) {
  return event?.type === "error" || event?.error || event?.error_code || event?.error_message ||
    ["FAILED", "ERROR", "ABORTED", "CANCELLED", "BLOCKED"].includes(event?.status);
}

function* searchSteps(block) {
  if (block?.intended_usage === "pro_search_steps") {
    for (const step of block.plan_block?.steps ?? []) {
      if (step.step_type === "SEARCH_WEB") {
        for (const entry of step.search_web_content?.queries ?? []) {
          if (typeof entry?.query === "string" && entry.query) yield `Searching: ${entry.query}`;
        }
      } else if (step.step_type === "READ_RESULTS") {
        for (const url of (step.read_results_content?.urls ?? []).slice(0, 3)) {
          if (typeof url === "string" && url) yield `Reading: ${url}`;
        }
      }
    }
  } else if (block?.intended_usage === "plan") {
    for (const goal of block.plan_block?.goals ?? []) {
      if (typeof goal?.description === "string" && goal.description) yield goal.description;
    }
  }
}

function* decodeEvent(frame, state) {
  const end = frame.event === "end_of_stream";
  if (!frame.data.trim() && !end && frame.event !== "error") return;
  const event = frame.data.trim() ? parseSSEEvent(frame) : {};
  const raw = event.usage ?? event.error?.usage;
  const usage = reportedUsage(raw);
  if (usage) state.usage = mergeUsageSnapshot(state.usage, { usage: raw }, usage);
  if (frame.event === "error" || isFailure(event)) {
    state.error = providerFailure(event);
    return;
  }
  const blocks = event.blocks ?? [];
  if (!Array.isArray(blocks)) throw new TypeError("Invalid answer blocks");
  for (const block of blocks) {
    for (const step of searchSteps(block)) {
      if (state.seen.has(step)) continue;
      if (state.seen.size >= SSE_LIMITS.outputItems || (state.thinkingChars += step.length) > SSE_LIMITS.eventChars) {
        throw new RangeError("Search metadata exceeds limit");
      }
      state.seen.add(step);
      yield { reasoning_content: step + "\n" };
    }
    if (!block?.intended_usage?.includes("markdown")) continue;
    const markdown = block.markdown_block;
    if (!markdown?.chunks?.length) continue;
    if (!Array.isArray(markdown.chunks) || markdown.chunks.some(text => typeof text !== "string")) throw new TypeError("Invalid answer text");
    const text = markdown.chunks.join("");
    const delta = answerDelta(text, markdown.progress === "DONE", state);
    if (delta) yield { content: delta };
  }
  if (!blocks.length && typeof event.text === "string" && event.text) {
    const delta = answerDelta(event.text, true, state);
    if (delta) yield { content: delta };
  }
  state.done = end || frame.data.trim() === "[DONE]" || event.final === true || event.status === "COMPLETED";
  if (usage && !state.done) yield { usage: state.usage };
}

// Markdown progress carries fragments; DONE and legacy text carry snapshots.
// Emit the previously unseen suffix even for a single DONE-only answer.
function answerDelta(text, snapshot, state) {
  if (snapshot) {
    const previous = state.answer.join("");
    if (!text.startsWith(previous)) {
      if (state.streaming) throw new TypeError("Inconsistent answer snapshots");
      state.answer = [text];
      state.answerChars = text.length;
      return "";
    }
    state.answer = [text];
    state.answerChars = text.length;
    return cleanResponse(text.slice(previous.length));
  }
  if ((state.answerChars += text.length) > SSE_LIMITS.eventChars) throw new RangeError("Answer exceeds limit");
  state.answer.push(text);
  return cleanResponse(text);
}

function openAnswer(response, state, signal) {
  const parser = createSSEParser({ emptyEvents: EMPTY_EVENTS });
  const reader = response.body.getReader();
  let closed = false;
  const close = reason => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", abort);
    parser.reset();
    void reader.cancel(reason).catch(() => {});
    reader.releaseLock();
  };
  const abort = () => close(signal.reason);
  signal?.addEventListener("abort", abort, { once: true });
  async function* events() {
    let bytes = 0;
    let steps = 0;
    try {
      while (!closed && !state.done && !state.error) {
        signal?.throwIfAborted();
        if (++steps % 64 === 0) await yieldToIO();
        if (closed) break;
        const packet = await reader.read();
        if (closed) break;
        if (!packet.done && !state.streaming && (bytes += packet.value.byteLength) > UPSTREAM_JSON_MAX_BYTES) {
          throw new RangeError("Buffered response exceeds limit");
        }
        for (const frame of packet.done ? parser.end() : parser.feed(packet.value)) {
          if (++steps % 64 === 0) await yieldToIO();
          if (closed) break;
          yield* decodeEvent(frame, state);
          if (state.done || state.error) break;
        }
        if (packet.done) break;
      }
    } catch {
      state.error = providerFailure(null, 502);
    } finally {
      close();
    }
    if (!state.done || !state.answerChars) state.error ??= providerFailure(null, 502);
    signal?.throwIfAborted();
  }
  return { events: events(), close };
}

function streamAnswer(response, state, signal) {
  const { events, close } = openAnswer(response, state, signal);
  const encoder = new TextEncoder();
  let started = false;
  let closed = false;
  let onAbort;
  const stop = reason => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", onAbort);
    close(reason);
    void events.return().catch(() => {});
  };
  return new ReadableStream({
    start(controller) {
      onAbort = () => {
        stop(signal.reason);
        controller.error(signal.reason);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
    },
    async pull(controller) {
      const { value, done } = await events.next();
      if (closed) return;
      let frame;
      if (done) {
        frame = state.error ? { error: state.error } : buildChunk(state, {}, OPENAI_FINISH.STOP);
        if (state.usage) frame.usage = state.usage;
      } else if (value.usage) {
        frame = { id: state.id, object: "chat.completion.chunk", created: state.created, model: state.model, choices: [], usage: value.usage };
      } else {
        frame = buildChunk(state, started ? value : { role: ROLE.ASSISTANT, ...value });
        started = true;
      }
      controller.enqueue(encoder.encode(sseChunk(frame)));
      if (done) {
        stop();
        controller.enqueue(encoder.encode(SSE_DONE));
        controller.close();
      }
    },
    cancel: stop,
  }, { highWaterMark: 0 });
}

async function bufferAnswer(response, state, signal) {
  const deadline = AbortSignal.timeout(UPSTREAM_JSON_TIMEOUT_MS);
  const { events } = openAnswer(response, state, signal ? AbortSignal.any([signal, deadline]) : deadline);
  const thinkingParts = [];
  try {
    for await (const delta of events) {
      if (delta.reasoning_content) thinkingParts.push(delta.reasoning_content);
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (!deadline.aborted) throw error;
    state.error = providerFailure(null, 504);
  }
  if (state.error) return errorResponse(state.error, state.usage, response);
  const message = { role: ROLE.ASSISTANT, content: cleanResponse(state.answer.join("")) };
  if (thinkingParts.length) message.reasoning_content = thinkingParts.join("").trimEnd();
  return Response.json({
    id: state.id, object: "chat.completion", created: state.created, model: state.model,
    choices: [{ index: 0, message, finish_reason: OPENAI_FINISH.STOP, logprobs: null }],
    ...(state.usage && { usage: state.usage }),
  }, { headers: { "x-should-retry": "false" } });
}

export class PerplexityWebExecutor extends BaseExecutor {
  constructor() {
    super("perplexity-web", PROVIDERS["perplexity-web"]);
  }

  buildHeaders(credentials) {
    const headers = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      Origin: "https://www.perplexity.ai",
      Referer: "https://www.perplexity.ai/",
      "User-Agent": PPLX_USER_AGENT,
      "X-App-ApiClient": "default",
      "X-App-ApiVersion": PPLX_API_VERSION,
    };

    if (credentials.accessToken) {
      headers["Authorization"] = `Bearer ${credentials.accessToken}`;
    } else if (credentials.apiKey) {
      headers["Cookie"] = `__Secure-next-auth.session-token=${credentials.apiKey}`;
    }

    return headers;
  }

  async execute(options) {
    const { model, body, stream, credentials, signal } = options;
    signal?.throwIfAborted();
    const invalid = (message, param = "messages", code = "invalid_request_error") => ({
      response: Response.json({ error: { type: "invalid_request_error", message, param, code } }, { status: 400 }),
      url: PPLX_SSE_ENDPOINT, headers: {}, transformedBody: body,
    });
    if (!Array.isArray(body?.messages) || !body.messages.length) return invalid("Missing or empty messages array");
    const choice = body.tool_choice?.type ?? body.tool_choice;
    if (choice != null && choice !== "auto" && choice !== "none") {
      return invalid("This destination cannot invoke client tools.", "tool_choice", "unsupported_parameter");
    }
    if (body.messages.some(msg => msg?.role === ROLE.TOOL || msg?.tool_calls?.length ||
        (Array.isArray(msg?.content) && msg.content.some(part => typeof part !== "string" && part?.type !== OPENAI_BLOCK.TEXT)))) {
      return invalid("This destination accepts only text messages.", "messages", "unsupported_parameter");
    }
    const parsed = parseOpenAIMessages(body.messages);
    if (!parsed.currentMsg) return invalid("A nonempty user query is required.");
    // No authenticated client/session binding reaches this executor. A history
    // hash is not authority to reuse a backend UUID across users or accounts.
    const query = buildQuery(parsed, null, choice === "none" ? undefined : body.tools);
    if (query.length > MAX_QUERY_CHARS) return invalid("The query exceeds this route's context limit.", "messages", "context_length_exceeded");
    const thinking = body.thinking === true || (body.reasoning_effort != null && body.reasoning_effort !== "none");
    const [mode, preference] = thinking && Object.hasOwn(THINKING_MAP, model) ? ["copilot", THINKING_MAP[model]]
      : Object.hasOwn(MODEL_MAP, model) ? MODEL_MAP[model] : ["copilot", model];
    const request = buildPplxRequestBody(query, mode, preference, null);
    const policy = options.proxyOptions ?? getAccountRoutingPolicy(credentials);
    const result = await super.execute({ ...options, body: request, transport: {
      async fetch(url, init) {
        try { return await (options.transport ? options.transport.fetch(url, init) : fetchWithAccountPolicy(url, init, policy)); }
        catch (error) {
          signal?.throwIfAborted();
          if (isAccountRoutingFailure(error)) throw error;
          throw unconfirmedDelivery();
        }
      },
    } });
    const { response } = result;
    result.responseFormat = FORMATS.OPENAI;
    result.skipAccountRetry = true;
    if (!response.ok || /^application\/(?:[\w.-]+\+)?json(?:;|$)/i.test(response.headers.get("content-type") || "")) {
      result.response = await httpFailure(response, signal);
    } else if (!response.body || response.status === 206 || response.headers.has("content-range")) {
      discardAccountResponse(response);
      result.response = errorResponse(providerFailure(null, 502), null, response);
    } else {
      const state = {
        model, streaming: stream, id: `chatcmpl-pplx-${crypto.randomUUID().slice(0, 12)}`, created: Math.floor(Date.now() / 1000),
        answer: [], answerChars: 0, seen: new Set(), thinkingChars: 0,
      };
      result.response = stream ? new Response(streamAnswer(response, state, signal), {
        headers: { ...SSE_HEADERS_NO_BUFFER, "x-should-retry": "false" },
      }) : await bufferAnswer(response, state, signal);
    }
    return result;
  }
}

export { parseOpenAIMessages, buildQuery, buildPplxRequestBody, formatToolsHint };

export default PerplexityWebExecutor;
