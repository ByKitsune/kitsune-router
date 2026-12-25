import { BaseExecutor } from "./base.js";
import { PROVIDERS, PROVIDER_OAUTH } from "../config/providers.js";
import {
  HTTP_STATUS, STREAM_HEADERS_TIMEOUT_MS, STREAM_FIRST_CHUNK_TIMEOUT_MS,
  STREAM_STALL_TIMEOUT_MS, UPSTREAM_JSON_TIMEOUT_MS, UPSTREAM_JSON_MAX_BYTES,
} from "../config/runtimeConfig.js";
import { CURSOR_CONNECT_ERROR_STATUS, CURSOR_CONNECT_LIMITS } from "../config/cursorConstants.js";
import { UPSTREAM_DELIVERY_UNCONFIRMED } from "../config/accountTransport.js";
import { IMAGE_PREFETCH_FAILURE, UPSTREAM_ERROR_BODY_TIMEOUT_MS } from "../config/errorConfig.js";
import { AttemptWindowExpired, checkAttemptWindow } from "../services/attemptBudget.js";
import { redactClientDiagnostic } from "../utils/clientErrors.js";
import {
  encodeField,
  encodeMcpTools,
  encodeAgentSelectedContext,
  encodeAgentHistoryMessage,
  wrapConnectRPCFrame,
  decodeMcpArgs,
  AGENT_TOOL_PROVIDER,
  validateAgentRequestControls,
  decodeMessage,
  cursorField,
  cursorString,
  cursorProtocolError,
  CursorFrameReader,
  extractTextFromResponse,
} from "../utils/cursorProtobuf.js";
import { buildCursorHeaders } from "../utils/cursorChecksum.js";
import { estimateUsage } from "../utils/usageTracking.js";
import { SSE_DONE, SSE_HEADERS } from "../utils/sseConstants.js";
import { chatChunkSse, sseChunk, SSE_COMPLETION_GRACE_MS } from "../utils/sse.js";
import { FORMATS } from "../translator/formats.js";
import { ROLE, OPENAI_BLOCK, OPENAI_FINISH, CLAUDE_BLOCK } from "../translator/schema/index.js";
import { normalizeMediaPart } from "../translator/concerns/multimodal.js";
import { parseDataUri } from "../translator/concerns/image.js";
import { inlineRemoteImages } from "../translator/concerns/prefetch.js";
import { cloneRequestBody } from "../utils/requestBody.js";
import { getEnvProxyUrl, isLoopbackTarget } from "../utils/proxyFetch.js";
import { getAccountRoutingPolicy } from "../utils/accountTransport.js";
import crypto from "crypto";

// Detect cloud environment
const isCloudEnv = () => {
  if (typeof caches !== "undefined" && typeof caches === "object") return true;
  if (typeof EdgeRuntime !== "undefined") return true;
  return false;
};

// Lazy import http2 (only in Node.js environment)
let http2 = null;
if (!isCloudEnv()) {
  try {
    http2 = await import("http2");
  } catch {
    // http2 not available
  }
}

const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

const AGENT_RUN_PATH = "/agent.v1.AgentService/Run";
const PROTOBUF_LEN = 2;
const PROTOBUF_VARINT = 0;

function requiresNativeProxy(url, proxyOptions) {
  const relay = String(proxyOptions?.vercelRelayUrl ?? "").trim();
  const poolId = String(proxyOptions?.proxyPoolId ?? proxyOptions?.connectionProxyPoolId ?? "").trim();
  const configured = proxyOptions?.enabled === true || proxyOptions?.connectionProxyEnabled === true ||
    (!!poolId && poolId !== "__none__") || !!relay;
  if (proxyOptions?.strictProxy === true) return true;

  // Match proxyAwareFetch's explicit exclusions, not just its resolved URL:
  // an enabled-but-empty proxy still forbids direct transport. Relays do not
  // have the automatic loopback exemption that connection/env proxies have.
  if (configured) {
    if (!relay && isLoopbackTarget(url)) return false;
    const hostname = new URL(url).hostname.toLowerCase();
    const noProxy = String(proxyOptions?.noProxy ?? proxyOptions?.connectionNoProxy ?? "").trim();
    const excluded = noProxy.split(",").map(pattern => pattern.trim().toLowerCase()).filter(Boolean).some(pattern => {
      if (pattern === "*") return true;
      if (pattern.startsWith(".")) return hostname.endsWith(pattern) || hostname === pattern.slice(1);
      return hostname === pattern || hostname.endsWith(`.${pattern}`);
    });
    // Account exclusions authorize direct transport; do not substitute an env
    // proxy after them. Disabled/stale account fields do not imply a selection.
    return !excluded;
  }
  return !!String(getEnvProxyUrl(url) ?? "").trim();
}

function concatBuffers(...parts) {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const result = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

const agentString = (field, value) => encodeField(field, PROTOBUF_LEN, value);
const agentMessage = (field, value) => encodeField(field, PROTOBUF_LEN, value);
const agentBool = (field, value) => encodeField(field, PROTOBUF_VARINT, value ? 1 : 0);

function textFromContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part?.type === OPENAI_BLOCK.TEXT && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

export function isAgentCapableRequest(body) {
  if (!Array.isArray(body?.messages) || !body.messages.length) return false;
  return body.messages.every((message) => {
    const role = message?.role;
    if (![ROLE.SYSTEM, ROLE.DEVELOPER, ROLE.USER, ROLE.ASSISTANT, ROLE.TOOL].includes(role)) return false;
    if (role === ROLE.TOOL && !validId(message.tool_call_id)) return false;
    if (message.tool_calls != null && (role !== ROLE.ASSISTANT || !Array.isArray(message.tool_calls)
      || message.tool_calls.some(call => !validId(call?.id) || !validId(call.function?.name)
        || call.type != null && call.type !== OPENAI_BLOCK.FUNCTION))) return false;
    const content = message.content;
    if (typeof content === "string") return true;
    if (content == null) return Boolean(message.tool_calls?.length || role === ROLE.TOOL);
    if (!Array.isArray(content)) return false;
    return content.every((part) => {
      if (part?.type === OPENAI_BLOCK.TEXT && typeof part.text === "string") return true;
      if (role === ROLE.ASSISTANT && [CLAUDE_BLOCK.THINKING, CLAUDE_BLOCK.REDACTED_THINKING].includes(part?.type)) return true;
      if (role === ROLE.ASSISTANT && part?.type === CLAUDE_BLOCK.TOOL_USE) return validId(part.id) && validId(part.name);
      return (role === ROLE.USER || role === ROLE.TOOL) && normalizeMediaPart(part)?.type === OPENAI_BLOCK.IMAGE_URL;
    });
  });
}

function validId(value) {
  return typeof value === "string" && value.trim().length > 0;
}

async function resolveAgentImages(body, signal) {
  let remote = false;
  for (const [i, message] of body.messages.entries()) {
    if (!Array.isArray(message.content)) continue;
    for (const [j, part] of message.content.entries()) {
      const media = normalizeMediaPart(part);
      if (media?.type !== OPENAI_BLOCK.IMAGE_URL) continue;
      const url = media.image_url.url;
      if (parseDataUri(url)?.mimeType.toLowerCase().startsWith("image/")) continue;
      if (!/^\s*https?:\/\//i.test(url)) {
        throw Object.assign(new Error(IMAGE_PREFETCH_FAILURE.message), {
          code: IMAGE_PREFETCH_FAILURE.code, param: `messages.${i}.content.${j}.image_url`,
        });
      }
      remote = true;
    }
  }
  if (!remote) return body.messages;
  const snapshot = { messages: cloneRequestBody(body.messages) };
  await inlineRemoteImages(snapshot, FORMATS.OPENAI, FORMATS.CURSOR, { signal, required: true });
  signal?.throwIfAborted();
  return snapshot.messages;
}

export function buildAgentRunFrame(messages, model, tools = []) {
  const isSystem = (message) => message?.role === ROLE.SYSTEM || message?.role === ROLE.DEVELOPER;
  const system = messages.filter(isSystem).map((message) => textFromContent(message.content)).filter(Boolean).join("\n\n");
  const chatMessages = messages.filter((message) => !isSystem(message));
  const currentIndex = chatMessages.findLastIndex((message) => message?.role === ROLE.USER);
  const current = currentIndex >= 0 ? chatMessages[currentIndex] : null;
  // An ID may recur in a later round. Only earlier calls can supply the name
  // of a result; a full-history lookup would relabel the first occurrence.
  const toolNames = new Map();
  const encodeHistory = (start, end) => {
    if (start >= end) return null;
    const entries = [];
    for (let i = start; i < end; i++) {
      const message = chatMessages[i];
      if (message.role === ROLE.ASSISTANT) {
        if (Array.isArray(message.content)) for (const part of message.content) {
          if (part.type === CLAUDE_BLOCK.TOOL_USE) toolNames.set(part.id, part.name);
        }
        for (const call of message.tool_calls || []) toolNames.set(call.id, call.function?.name);
      }
      entries.push(agentMessage(1, encodeAgentHistoryMessage(message, toolNames)));
      if (message.role === ROLE.TOOL) toolNames.delete(message.tool_call_id);
    }
    return Buffer.concat(entries);
  };
  const history = encodeHistory(0, currentIndex >= 0 ? currentIndex : chatMessages.length);
  const trailing = currentIndex >= 0 ? encodeHistory(currentIndex + 1, chatMessages.length) : null;
  const userText = textFromContent(current?.content);
  const selectedContext = encodeAgentSelectedContext(current?.content);
  // agent.v1.UserMessageAction.user_message and its optional history.
  const userMessage = concatBuffers(
    agentString(1, userText),
    agentString(2, crypto.randomUUID()),
    ...(selectedContext ? [agentMessage(3, selectedContext)] : []),
  );
  // Calls/results following the last real user turn remain trailing history.
  // Client-executed results resume in the next Run, never a fabricated reply.
  const userAction = concatBuffers(
    agentMessage(1, userMessage),
    ...(history ? [agentMessage(7, history)] : []),
    ...(trailing ? [agentMessage(8, trailing)] : []),
  );
  const conversationAction = agentMessage(1, userAction);
  const requestedModel = concatBuffers(agentString(1, model), agentBool(7, true));
  // RunRequest.mcp_tools is only emitted when the client actually declared
  // tools — an empty/absent list keeps the field omitted entirely.
  const mcpTools = tools?.length ? agentMessage(4, encodeMcpTools(tools)) : null;
  const runRequest = concatBuffers(
    // An empty ConversationStateStructure starts a fresh local agent session.
    agentMessage(1, new Uint8Array()),
    agentMessage(2, conversationAction),
    ...(mcpTools ? [mcpTools] : []),
    ...(system ? [agentString(8, system)] : []),
    agentMessage(9, requestedModel),
  );

  // agent.v1.AgentClientMessage.run_request.
  return wrapConnectRPCFrame(agentMessage(1, runRequest));
}

function createAgentExecResponse(execRequest, field, payload) {
  const id = cursorField(execRequest, 1, PROTOBUF_VARINT);
  if (id !== undefined && (!Number.isInteger(id) || id > 0xffffffff)) throw cursorProtocolError("invalid execution ID");
  const message = concatBuffers(
    ...(id !== undefined ? [encodeField(1, PROTOBUF_VARINT, id)] : []),
    ...(execRequest.has(15) ? [agentString(15, cursorString(execRequest, 15))] : []),
    agentMessage(field, payload),
  );
  return wrapConnectRPCFrame(agentMessage(2, message));
}

function createRequestContextResponse(execRequest) {
  // AgentService asks every run for client context. kitsunerouter has no IDE file
  // context, so acknowledge with an empty RequestContext.
  const requestContextSuccess = agentMessage(1, new Uint8Array());
  const requestContextResult = agentMessage(1, requestContextSuccess);
  return createAgentExecResponse(execRequest, 10, requestContextResult);
}

function isComposerModel(model) {
  const modelId = String(model || "").split("/").pop();
  return /^composer(?:-|$)/i.test(modelId);
}

function visibleComposerContentFromThinking(thinking) {
  if (!thinking) return "";
  const endTag = "</think>";
  const endIdx = thinking.lastIndexOf(endTag);
  if (endIdx < 0) return "";
  return thinking.slice(endIdx + endTag.length).trimStart();
}

class AgentFailure extends Error {
  constructor(code, message, status = HTTP_STATUS.BAD_GATEWAY, retryAfter) {
    super(message);
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function errorBody(error) {
  if (error instanceof AgentFailure || error?.code === "protocol_error") {
    const status = error instanceof AgentFailure ? error.status : HTTP_STATUS.BAD_GATEWAY;
    const type = status === HTTP_STATUS.RATE_LIMITED ? "rate_limit_error" : "api_error";
    return { code: error.code, type, message: error.message, status };
  }
  return { code: "connection_error", type: "api_error", message: "Cursor AgentService connection interrupted", status: HTTP_STATUS.BAD_GATEWAY };
}

function errorResponse(error, retryAfter) {
  const body = errorBody(error);
  // A Run was already dispatched. Missing output is not proof that repeating
  // it on this or another account is safe.
  const headers = { "x-should-retry": "false" };
  const retry = error instanceof AgentFailure && error.retryAfter != null ? error.retryAfter : retryAfter;
  if (typeof retry === "string" && (/^\d{1,10}$/.test(retry) ||
    /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(retry) && Number.isFinite(Date.parse(retry)))) {
    headers["Retry-After"] = retry;
  }
  return Response.json({ error: body }, { status: body.status, headers });
}

function parseTerminal(payload) {
  // EndStreamResponse is JSON even on application/connect+proto.
  // https://connectrpc.com/docs/protocol/#error-end-stream
  let terminal;
  try {
    terminal = JSON.parse(decoder.decode(payload));
  } catch {
    throw cursorProtocolError("invalid EndStreamResponse JSON");
  }
  if (!terminal || typeof terminal !== "object" || Array.isArray(terminal)) {
    throw cursorProtocolError("invalid EndStreamResponse");
  }
  if (!Object.hasOwn(terminal, "error")) return;
  const { error, metadata } = terminal;
  if (!error || typeof error.code !== "string" || !Object.hasOwn(CURSOR_CONNECT_ERROR_STATUS, error.code)
    || error.message !== undefined && typeof error.message !== "string") {
    throw cursorProtocolError("invalid EndStreamResponse error");
  }
  const retry = metadata && typeof metadata === "object" && !Array.isArray(metadata)
    ? Object.entries(metadata).find(([key]) => key.toLowerCase() === "retry-after")?.[1] : undefined;
  throw new AgentFailure(error.code, redactClientDiagnostic(error.message) || `Cursor AgentService returned ${error.code}`,
    CURSOR_CONNECT_ERROR_STATUS[error.code], Array.isArray(retry) ? retry[0] : undefined);
}

async function readHttpError(run, status, contentType) {
  const fallback = new AgentFailure("upstream_error", `Cursor AgentService returned HTTP ${status}`, status);
  if (contentType && !/^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(contentType)) return fallback;
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await run.read();
      if (done) break;
      length += value.byteLength;
      if (length > CURSOR_CONNECT_LIMITS.terminalBytes) return fallback;
      if (value.byteLength) chunks.push(value);
      else await new Promise(resolve => setImmediate(resolve));
    }
    const body = JSON.parse(decoder.decode(Buffer.concat(chunks, length)));
    const error = body?.error ?? body;
    const code = typeof error?.code === "string" && Object.hasOwn(CURSOR_CONNECT_ERROR_STATUS, error.code)
      ? error.code : fallback.code;
    return new AgentFailure(code, redactClientDiagnostic(error?.message) || fallback.message, status);
  } catch {
    // An unreadable error body cannot override a definitive HTTP status.
    return fallback;
  }
}

// One outstanding read/write at a time. Deadlines apply even if a peer sends
// heartbeats or never ends an error body. Only visible progress renews them.
function openRun(executor, url, headers, signal) {
  const controller = new AbortController();
  const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const session = executor.openAgentHttp2Stream(url, headers, requestSignal);
  let timer;
  let timeoutMs;
  let rejectPending;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    requestSignal.removeEventListener("abort", onAbort);
    session.close();
  };
  const onAbort = () => {
    rejectPending?.(requestSignal.reason);
    close();
  };
  requestSignal.addEventListener("abort", onAbort, { once: true });
  const wait = async pending => {
    try {
      const value = await new Promise((resolve, reject) => {
        rejectPending = reject;
        pending.then(resolve, reject);
        if (requestSignal.aborted) onAbort();
      });
      requestSignal.throwIfAborted();
      return value;
    } finally {
      rejectPending = null;
    }
  };
  return {
    signal: requestSignal,
    close,
    cancel: reason => controller.abort(reason),
    deadline(ms) {
      if (closed) return;
      if (timeoutMs === ms && timer?.refresh) {
        timer.refresh();
        return;
      }
      timeoutMs = ms;
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(new AgentFailure("deadline_exceeded",
        "Cursor AgentService response timed out", HTTP_STATUS.GATEWAY_TIMEOUT)), ms);
      timer.unref?.();
    },
    start(frame) {
      const response = wait(session.responseHeaders);
      try {
        session.write(frame);
      } catch (error) {
        controller.abort(error);
      }
      return response;
    },
    read() {
      requestSignal.throwIfAborted();
      return wait(session.read());
    },
    write(frame) {
      requestSignal.throwIfAborted();
      const pending = session.write(frame);
      if (pending?.then) return wait(pending);
    },
    end: () => session.end(),
  };
}

function mcpCall(data, declared) {
  const call = decodeMcpArgs(data);
  const name = call.toolName || call.name;
  if (!validId(call.toolCallId) || !declared.has(name)
    || call.name && call.name !== name
    || call.providerIdentifier && call.providerIdentifier !== AGENT_TOOL_PROVIDER) {
    throw new AgentFailure("unsupported_mcp_tool", "Cursor AgentService requested an unsupported IDE tool or malformed MCP call", HTTP_STATUS.BAD_REQUEST);
  }
  return { id: call.toolCallId, type: OPENAI_BLOCK.FUNCTION, function: { name, arguments: JSON.stringify(call.args) } };
}

async function* agentDeltas(run, declared, stream, gzip) {
  const frames = new CursorFrameReader(gzip);
  const calls = new Map();
  const batch = [];
  let expected = null;
  let batchBytes = 0;
  let total = 0;
  let visible = false;
  let ended = false;
  let terminal = false;
  try {
    for (;;) {
      const { done, value } = await run.read();
      if (done) break;
      if (!value.byteLength) {
        await new Promise(resolve => setImmediate(resolve));
        continue;
      }
      if (terminal) throw cursorProtocolError("data after EndStreamResponse");
      for (const { flags, payload } of frames.feed(value)) {
        run.signal.throwIfAborted();
        if (terminal) throw cursorProtocolError("data after EndStreamResponse");
        total += payload.byteLength + 5;
        if (!stream && total > UPSTREAM_JSON_MAX_BYTES) throw cursorProtocolError("response exceeds size limit");
        if (flags & 2) {
          parseTerminal(payload);
          terminal = true;
          continue;
        }
        const message = decodeMessage(payload);
        if (message.has(1) && message.has(2)) throw cursorProtocolError("ambiguous agent message");
        if (message.has(1)) {
          const update = decodeMessage(cursorField(message, 1));
          if (update.has(1)) {
            if (ended) throw cursorProtocolError("text after turn end");
            const content = cursorString(decodeMessage(cursorField(update, 1)), 1);
            if (content) {
              if (/\S/.test(content)) visible = true;
              if (calls.size) {
                batchBytes += Buffer.byteLength(content);
                if (batchBytes > CURSOR_CONNECT_LIMITS.toolBytes || batch.length >= CURSOR_CONNECT_LIMITS.batchItems) {
                  throw cursorProtocolError("MCP batch exceeds size limit");
                }
                batch.push({ content });
              } else {
                if (stream && visible) run.deadline(STREAM_STALL_TIMEOUT_MS);
                yield { content };
              }
            }
          }
          if (update.has(27)) {
            const listed = decodeMessage(cursorField(update, 27));
            const count = cursorField(listed, 1, PROTOBUF_VARINT) ?? 0;
            if (!Number.isInteger(count) || count > CURSOR_CONNECT_LIMITS.toolCalls || count < calls.size
              || expected !== null && expected !== count) throw cursorProtocolError("invalid MCP batch count");
            expected = count;
          }
          // AgentService private reasoning and other bytes fields are not
          // assistant text. Do not try to guess an answer from their contents.
          if (update.has(14)) {
            cursorField(update, 14);
            ended = true;
          }
        } else if (message.has(2)) {
          if (ended) throw cursorProtocolError("execution after turn end");
          const exec = decodeMessage(cursorField(message, 2));
          if (Number(exec.has(10)) + Number(exec.has(11)) + Number(exec.has(42)) > 1) {
            throw cursorProtocolError("ambiguous execution request");
          }
          if (exec.has(10)) {
            cursorField(exec, 10);
            await run.write(createRequestContextResponse(exec));
          } else if (exec.has(42)) {
            const args = decodeMessage(cursorField(exec, 42));
            const allowed = cursorString(args, 1) === AGENT_TOOL_PROVIDER && declared.has(cursorString(args, 2));
            await run.write(createAgentExecResponse(exec, 42, agentBool(1, allowed)));
          } else if (exec.has(11)) {
            const call = mcpCall(cursorField(exec, 11), declared);
            const previous = calls.get(call.id);
            if (previous) {
              if (previous.function.name !== call.function.name || previous.function.arguments !== call.function.arguments) {
                throw cursorProtocolError("conflicting MCP tool-call ID");
              }
              continue;
            }
            batchBytes += Buffer.byteLength(call.id) + Buffer.byteLength(call.function.name) + Buffer.byteLength(call.function.arguments);
            if (batchBytes > CURSOR_CONNECT_LIMITS.toolBytes || calls.size >= (expected ?? CURSOR_CONNECT_LIMITS.toolCalls)) {
              throw cursorProtocolError("MCP batch exceeds limit");
            }
            batch.push({ tool_calls: [{ index: calls.size, ...call }] });
            calls.set(call.id, call);
          } else {
            throw new AgentFailure("unsupported_ide_tool", "Cursor AgentService requested an unsupported IDE tool", HTTP_STATUS.BAD_REQUEST);
          }
        }
      }
      if (terminal) {
        if (frames.pending) throw cursorProtocolError("data after EndStreamResponse");
        // Half-close before checking EOF. A second envelope is invalid even
        // when HTTP/2 delivered it in a separate read.
        run.end();
        run.deadline(SSE_COMPLETION_GRACE_MS);
      } else if (!ended && !frames.pending && calls.size && (expected === null || calls.size === expected)) {
        // The server is awaiting the actual client results. Only a complete
        // handoff may terminate deliberately without an EndStreamResponse.
        break;
      }
    }
    if (frames.pending) throw cursorProtocolError("truncated protobuf frame");
    if (expected !== null && calls.size !== expected) throw cursorProtocolError("incomplete MCP tool-call batch");
    if (!terminal && (!calls.size || ended)) throw cursorProtocolError("missing EndStreamResponse (unexpected EOF)");
    if (!visible && !calls.size) throw new AgentFailure("empty_response", "Cursor AgentService returned no visible output or tool calls");
  } finally {
    run.close();
  }
  // Publish nothing executable until every announced call has validated.
  yield* batch;
}

function agentStream(run, deltas, identity, signal) {
  let first = true;
  let tools = false;
  let cancelled = false;
  let onAbort;
  const release = () => signal?.removeEventListener("abort", onAbort);
  const cancel = reason => {
    cancelled = true;
    release();
    run.cancel(reason);
    return deltas.return();
  };
  return new ReadableStream({
    start(controller) {
      if (!signal) return;
      onAbort = () => {
        controller.error(signal.reason);
        void cancel(signal.reason);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
    },
    async pull(controller) {
      let item;
      try {
        item = await deltas.next();
      } catch (error) {
        if (cancelled) return;
        release();
        controller.enqueue(encoder.encode(sseChunk({ error: errorBody(error) }) + SSE_DONE));
        controller.close();
        return;
      }
      if (cancelled) return;
      if (item.done) {
        release();
        const finishReason = tools ? OPENAI_FINISH.TOOL_CALLS : OPENAI_FINISH.STOP;
        controller.enqueue(encoder.encode(chatChunkSse({ ...identity, delta: {}, finishReason }) + SSE_DONE));
        controller.close();
        return;
      }
      const delta = item.value;
      if (delta.tool_calls) tools = true;
      if (first) delta.role = ROLE.ASSISTANT;
      first = false;
      controller.enqueue(encoder.encode(chatChunkSse({ ...identity, delta })));
    },
    cancel,
  });
}

// Buffered ChatService compatibility decoding only. Native AgentService never
// sends these messages and must not inspect its unrelated opaque fields.
function bufferedResponse(buffer, model, body, stream) {
  const identity = { id: `chatcmpl-cursor-${crypto.randomUUID()}`, created: Math.floor(Date.now() / 1000), model };
  const reader = new CursorFrameReader();
  const text = [];
  const thinking = isComposerModel(model) ? [] : null;
  const calls = new Map();
  let terminal = false;
  let bytes = 0;
  try {
    for (const { flags, payload } of reader.feed(buffer)) {
      if (terminal) throw cursorProtocolError("data after EndStreamResponse");
      bytes += payload.byteLength + 5;
      if (bytes > UPSTREAM_JSON_MAX_BYTES) throw cursorProtocolError("response exceeds size limit");
      if (flags & 2) {
        parseTerminal(payload);
        terminal = true;
        continue;
      }
      const result = extractTextFromResponse(payload);
      if (result.text) text.push(result.text);
      if (thinking && result.thinking) thinking.push(result.thinking);
      const call = result.toolCall;
      if (!call) continue;
      let pending = calls.get(call.id);
      if (!pending) {
        if (calls.size >= CURSOR_CONNECT_LIMITS.toolCalls) throw cursorProtocolError("tool-call limit exceeded");
        pending = { name: call.function.name, args: [], complete: false };
        calls.set(call.id, pending);
      }
      if (pending.complete || (pending.name && call.function.name && pending.name !== call.function.name)) {
        throw cursorProtocolError("conflicting tool-call ID");
      }
      pending.name ||= call.function.name;
      pending.args.push(call.function.arguments);
      pending.complete = call.isLast;
    }
    if (reader.pending) throw cursorProtocolError("truncated protobuf frame");
    const toolCalls = [];
    let argumentLength = 0;
    for (const [id, call] of calls) {
      if (!call.name) throw cursorProtocolError("missing tool name");
      const args = call.args.join("") || "{}";
      let data;
      try { data = JSON.parse(args); }
      catch { throw cursorProtocolError("incomplete tool arguments"); }
      if (!data || typeof data !== "object" || Array.isArray(data)) throw cursorProtocolError("invalid tool arguments");
      argumentLength += args.length;
      toolCalls.push({ id, type: OPENAI_BLOCK.FUNCTION, function: { name: call.name, arguments: args } });
    }
    const content = text.join("") || (thinking ? visibleComposerContentFromThinking(thinking.join("")) : "");
    if (!/\S/.test(content) && !toolCalls.length) throw new AgentFailure("empty_response", "No visible output or tool calls");
    const usage = estimateUsage(body, content.length + argumentLength, FORMATS.OPENAI);
    const finish = toolCalls.length ? OPENAI_FINISH.TOOL_CALLS : OPENAI_FINISH.STOP;
    const message = { role: ROLE.ASSISTANT, content: content || null };
    if (!stream) {
      if (toolCalls.length) message.tool_calls = toolCalls;
      return Response.json({ ...identity, object: "chat.completion", choices: [{ index: 0, message, finish_reason: finish }], usage });
    }
    if (toolCalls.length) message.tool_calls = toolCalls.map((call, index) => ({ index, ...call }));
    const last = { ...identity, object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: finish }], usage };
    return new Response(chatChunkSse({ ...identity, delta: message }) + sseChunk(last) + SSE_DONE, { headers: SSE_HEADERS });
  } catch (error) {
    return errorResponse(error);
  }
}

export class CursorExecutor extends BaseExecutor {
  constructor() {
    super("cursor", PROVIDERS.cursor);
  }

  buildUrl() {
    const endpoint = PROVIDER_OAUTH.cursor?.agentEndpoint;
    if (!endpoint) throw new Error("Cursor AgentService endpoint is not configured");
    return `${endpoint}${AGENT_RUN_PATH}`;
  }

  buildHeaders(credentials) {
    const accessToken = credentials.accessToken;
    const machineId = credentials.providerSpecificData?.machineId;
    const ghostMode = credentials.providerSpecificData?.ghostMode !== false;

    if (!machineId) {
      throw new Error("Machine ID is required for Cursor API");
    }

    return buildCursorHeaders(accessToken, machineId, ghostMode);
  }

  /**
   * AgentService (agent.api5.cursor.sh) is HTTP/2-only. Node's fetch/undici speaks
   * HTTP/1.1 and fails with HTTPParserError on the h2 preface — use http2 duplex.
   */
  openAgentHttp2Stream(url, headers, signal) {
    signal?.throwIfAborted();
    if (!http2) {
      throw new Error("HTTP/2 is required for Cursor AgentService (endpoint is h2-only)");
    }

    const urlObj = new URL(url);
    const client = http2.connect(urlObj.origin);
    let waiting = null;
    let waitingWrite = null;
    let ended = false;
    let closed = false;
    let streamError = null;
    let req = null;
    let settleHeaders = null;

    const wake = (result) => {
      if (!waiting) return;
      const resolve = waiting;
      waiting = null;
      resolve(result);
    };

    const close = () => {
      if (closed) return;
      closed = true;
      signal?.removeEventListener("abort", onAbort);
      req?.off("response", onResponse);
      req?.off("readable", onReadable);
      req?.off("drain", onDrain);
      waitingWrite?.reject(streamError || new Error("Cursor AgentService stream closed during write"));
      waitingWrite = null;
      settleHeaders?.(new Error("Cursor AgentService connection closed before response headers"));
      ended = true;
      wake({ value: undefined, done: true });
      try { req?.destroy(); } catch {}
      try { client.destroy(); } catch {}
    };

    const fail = (error) => {
      if (closed) return;
      streamError = error;
      settleHeaders?.(error);
      close();
    };
    const onAbort = () => fail(signal.reason);
    const onReadable = () => {
      if (!waiting || closed) return;
      const chunk = req.read();
      if (chunk !== null) wake({ value: chunk, done: false });
    };
    const onDrain = () => {
      waitingWrite?.resolve();
      waitingWrite = null;
    };
    const onResponse = (hdrs) => settleHeaders?.(null, hdrs);
    const onClose = () => {
      if (!ended) fail(new Error("Cursor AgentService stream closed unexpectedly"));
      else close();
    };

    client.on("error", fail);
    client.once("close", onClose);

    try {
      req = client.request({
        ":method": "POST",
        ":path": urlObj.pathname,
        ":authority": urlObj.host,
        ":scheme": urlObj.protocol.slice(0, -1),
        ...headers,
      });
    } catch (error) {
      close();
      throw error;
    }

    const responseHeaders = new Promise((resolve, reject) => {
      settleHeaders = (error, hdrs) => {
        settleHeaders = null;
        req.off("response", onResponse);
        if (error) reject(error);
        else resolve(hdrs);
      };
      req.once("response", onResponse);
    });

    req.on("error", fail);
    req.once("close", onClose);
    // Stay in paused mode: the socket's own readable high-water mark now
    // governs prefetch instead of an unbounded per-request JS chunk queue.
    req.on("readable", onReadable);
    req.on("drain", onDrain);
    req.once("aborted", onClose);
    req.once("end", () => {
      if (settleHeaders) {
        fail(new Error("Cursor AgentService stream ended before response headers"));
        return;
      }
      ended = true;
      wake({ value: undefined, done: true });
    });

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
    }

    return {
      responseHeaders,
      write(frame) {
        if (closed || req.destroyed) throw streamError || new Error("Cursor AgentService stream closed before write");
        // Don't block the header read on a large upload; an upstream can
        // reject it immediately. Wait for drain before any subsequent write.
        if (req.writableNeedDrain) {
          return new Promise((resolve, reject) => { waitingWrite = { resolve, reject }; })
            .then(() => {
              if (closed || req.destroyed) throw streamError || new Error("Cursor AgentService stream closed during write");
              req.write(frame);
            });
        }
        req.write(frame);
      },
      end() {
        try { if (req && !req.destroyed) req.end(); } catch {}
      },
      close,
      async read() {
        if (streamError) throw streamError;
        if (ended) return { value: undefined, done: true };
        const result = await new Promise(resolve => {
          waiting = resolve;
          onReadable();
        });
        if (streamError) throw streamError;
        return result;
      },
    };
  }

  async executeAgent({ model, body, stream = true, credentials, signal, proxyOptions = null, attemptBudget }) {
    checkAttemptWindow(attemptBudget, signal);
    validateAgentRequestControls(body, model);
    const tools = body.tool_choice === "none" ? [] : body.tools || [];
    const url = this.buildUrl();
    if (requiresNativeProxy(url, getAccountRoutingPolicy(credentials, proxyOptions))) {
      throw new Error("Cursor native HTTP/2 cannot honor the required proxy or relay policy; no direct connection was opened");
    }
    const headers = this.buildHeaders(credentials);
    const messages = await resolveAgentImages(body, signal);
    signal?.throwIfAborted();
    const declared = new Set(tools.map(tool => (tool.function ?? tool).name));
    const runFrame = buildAgentRunFrame(messages, model, tools);
    checkAttemptWindow(attemptBudget, signal);
    const run = openRun(this, url, headers, signal);
    run.deadline(STREAM_HEADERS_TIMEOUT_MS);
    let responseHeaders;
    try {
      responseHeaders = await run.start(runFrame);
    } catch {
      run.close();
      signal?.throwIfAborted();
      throw Object.assign(new Error("Cursor AgentService connection closed or timed out before response headers"),
        { code: UPSTREAM_DELIVERY_UNCONFIRMED });
    }

    const result = response => ({ response, url, headers, transformedBody: body, responseFormat: FORMATS.OPENAI });
    const retry = responseHeaders["retry-after"];
    const contentType = responseHeaders["content-type"];
    const status = Number(responseHeaders[":status"]);
    let streaming = false;
    try {
      if (status !== 200) {
        if (!Number.isInteger(status) || status < 400 || status > 599) throw cursorProtocolError("unexpected HTTP status");
        run.deadline(UPSTREAM_ERROR_BODY_TIMEOUT_MS);
        const failure = await readHttpError(run, status, contentType);
        signal?.throwIfAborted();
        return result(errorResponse(failure, retry));
      }
      if (contentType && !/^application\/connect\+proto(?:\s*;|$)/i.test(contentType)) {
        throw cursorProtocolError("unexpected Connect content type");
      }
      const encoding = responseHeaders["connect-content-encoding"];
      if (encoding && !/^(?:gzip|identity)$/i.test(encoding)) throw cursorProtocolError("unsupported Connect encoding");
      // The Claude translator strips chatcmpl- and requires a msg_ ID.
      const identity = { id: `chatcmpl-msg_${crypto.randomUUID()}`, created: Math.floor(Date.now() / 1000), model };
      run.deadline(stream ? STREAM_FIRST_CHUNK_TIMEOUT_MS : UPSTREAM_JSON_TIMEOUT_MS);
      const deltas = agentDeltas(run, declared, stream, encoding?.toLowerCase() === "gzip");
      if (stream) {
        const response = new Response(agentStream(run, deltas, identity, signal), { headers: SSE_HEADERS });
        streaming = true;
        return result(response);
      }
      const content = [];
      const calls = [];
      let argumentLength = 0;
      for await (const delta of deltas) {
        if (delta.content) content.push(delta.content);
        if (delta.tool_calls) for (const { id, type, function: fn } of delta.tool_calls) {
          calls.push({ id, type, function: fn });
          argumentLength += fn.arguments.length;
        }
      }
      signal?.throwIfAborted();
      const text = content.join("");
      const message = { role: ROLE.ASSISTANT, content: text || null, ...(calls.length ? { tool_calls: calls } : {}) };
      return result(Response.json({
        ...identity, object: "chat.completion",
        choices: [{ index: 0, message, finish_reason: calls.length ? OPENAI_FINISH.TOOL_CALLS : OPENAI_FINISH.STOP }],
        usage: estimateUsage(body, text.length + argumentLength, FORMATS.OPENAI),
      }));
    } catch (error) {
      signal?.throwIfAborted();
      return result(errorResponse(error, retry));
    } finally {
      if (!streaming) run.close();
    }
  }

  async execute({ model, body, stream, credentials, signal, proxyOptions = null, attemptBudget }) {
    signal?.throwIfAborted();
    if (isAgentCapableRequest(body)) {
      try {
        return await this.executeAgent({ model, body, stream, credentials, signal, proxyOptions, attemptBudget });
      } catch (error) {
        signal?.throwIfAborted();
        if (error.name === "AbortError" || error instanceof AttemptWindowExpired || error.code === UPSTREAM_DELIVERY_UNCONFIRMED) throw error;
        const invalid = error.code === "unsupported_parameter" || error.code === IMAGE_PREFETCH_FAILURE.code;
        return {
          response: Response.json({
            error: {
              message: invalid ? error.message : redactClientDiagnostic(error.message),
              type: invalid ? "invalid_request_error" : "connection_error",
              code: invalid ? error.code : "connection_error",
              ...(invalid && error.param ? { param: error.param } : {}),
            },
          }, { status: invalid ? HTTP_STATUS.BAD_REQUEST : HTTP_STATUS.SERVER_ERROR }),
          url: `${PROVIDER_OAUTH.cursor?.agentEndpoint || ""}${AGENT_RUN_PATH}`,
          headers: {},
          transformedBody: body,
        };
      }
    }

    return {
      response: Response.json({ error: { message: "This destination cannot represent the supplied message roles, content blocks or tool identities", type: "invalid_request_error", code: "unsupported_parameter", param: "messages" } }, { status: HTTP_STATUS.BAD_REQUEST }),
      url: `${PROVIDER_OAUTH.cursor?.agentEndpoint || ""}${AGENT_RUN_PATH}`,
      headers: {},
      transformedBody: body,
    };
  }

  transformProtobufToJSON(buffer, model, body) {
    return bufferedResponse(buffer, model, body, false);
  }

  transformProtobufToSSE(buffer, model, body) {
    return bufferedResponse(buffer, model, body, true);
  }

  canRefreshCredentials() {
    return false;
  }

  async refreshCredentials() {
    return null;
  }
}

export default CursorExecutor;
