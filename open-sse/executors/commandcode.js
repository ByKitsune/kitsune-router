import { setTimeout as delay, setImmediate as yieldToIO } from "node:timers/promises";
import { BaseExecutor } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import { buildCommandCodeHeaders, COMMAND_CODE_WORKING_DIR, createCommandCodeSessionId } from "../shared/commandCodeHeaders.js";
import { commandCodeToOpenAIResponse, interruptedCommandCodeResponse, parseCommandCodeFrame, recordCommandCodeUsage } from "../translator/response/commandcode-to-openai.js";
import { commandCodeOutputCap } from "../translator/request/openai-to-commandcode.js";
import { hasExplicitVeto, retryVetoed, retryVetoResponses } from "../config/accountTransport.js";
import { discardAccountResponse, getAccountRoutingPolicy } from "../utils/accountTransport.js";
import { completeErrorFraming } from "../utils/error.js";
import { hasResponseWork } from "../utils/incurredUsage.js";
import { FORMATS } from "../translator/formats.js";
import { createSSEParser } from "../utils/sse.js";
import { SSE_DONE } from "../utils/sseConstants.js";
import { COMMANDCODE_PEEK_LIMITS } from "../config/runtimeConfig.js";

/**
 * CommandCodeExecutor — talks to https://api.commandcode.ai/alpha/generate
 *
 * Auth: Bearer <user_xxx> API key (stored as the connection's apiKey).
 * Sends the CLI identity; the session and project headers match the wire body.
 *
 * Upstream returns AI SDK v5 NDJSON (one JSON event per line, no `data:` prefix).
 * We translate each event to an OpenAI chat.completion.chunk and emit it as SSE so
 * both the streaming and non-streaming (forced SSE → JSON) downstream handlers in
 * Kitsune Router can consume it without further format translation.
 */
export class CommandCodeExecutor extends BaseExecutor {
  constructor() {
    super("commandcode", PROVIDERS.commandcode);
  }

  transformRequest(model, body, stream, credentials) {
    body.stream = true;
    if (body.params) {
      body.params.stream = true;
      if (typeof body.params.max_tokens === "number") {
        body.params.max_tokens = commandCodeOutputCap(body.params.model ?? model, body.params.max_tokens);
      }
    }
    return body;
  }

  buildHeaders(credentials, stream = true, url = this.config.baseUrl, model, transformedBody) {
    return buildCommandCodeHeaders({
      url,
      apiKey: credentials?.apiKey || credentials?.accessToken,
      sessionId: transformedBody?.threadId,
      workingDir: transformedBody?.config?.workingDir,
      headers: this.config.headers,
      accept: stream ? "text/event-stream" : null,
    });
  }

  async execute(opts) {
    opts.signal?.throwIfAborted();
    const input = opts.body;
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError("CommandCode request body must be an object");
    }
    if (input.config != null && (typeof input.config !== "object" || Array.isArray(input.config))) {
      throw new TypeError("CommandCode config must be an object");
    }
    const workingDir = input.config?.workingDir ?? COMMAND_CODE_WORKING_DIR;
    if (typeof workingDir !== "string") throw new TypeError("CommandCode workingDir must be a string");
    const threadId = input.threadId == null || input.threadId === ""
      ? createCommandCodeSessionId() : input.threadId;
    // BaseExecutor mutates stream and params while preparing an attempt. Work on
    // a request-local envelope, and allocate its fallback ID once for all retries.
    const body = {
      ...input,
      threadId,
      config: { ...input.config, workingDir },
      ...(input.params && typeof input.params === "object" && !Array.isArray(input.params)
        ? { params: { ...input.params } } : {}),
    };
    // Restoration metadata belongs to the client-facing translator only.
    delete body._customToolNames;
    delete body._toolNameMap;
    const proxyOptions = opts.proxyOptions ?? (opts.credentials?.providerSpecificData ? getAccountRoutingPolicy(opts.credentials) : null);
    const request = { ...opts, body, proxyOptions };
    const maxRetries = 2;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      opts.signal?.throwIfAborted();
      const result = await super.execute(request);
      if (!result.response.ok) {
        // Keep the unconsumed body and its private transport provenance for
        // the shared access classifier and native HTTP error accounting.
        if ([400, 401, 402, 403, 429].includes(result.response.status)) {
          retryVetoResponses.add(result.response);
          result.skipAccountRetry = true;
        }
        return result;
      }

      const wrappedResponse = await inspectAndWrapCommandCodeResponse(result.response, opts.model, opts.signal);
      opts.signal?.throwIfAborted();
      if (!wrappedResponse.ok && !retryVetoed(wrappedResponse) && attempt < maxRetries) {
        const waitMs = 1000 * (attempt + 1);
        const budget = opts.attemptBudget;
        if (!budget || (budget.canRetry(wrappedResponse.status) && !budget.expired(waitMs))) {
          opts.log?.debug?.("RETRY", `CommandCode upstream returned status ${wrappedResponse.status}, retrying ${attempt + 1}/${maxRetries}...`);
          try {
            await delay(waitMs, undefined, { signal: opts.signal });
            opts.signal?.throwIfAborted();
          } catch (error) {
            discardAccountResponse(wrappedResponse);
            opts.signal?.throwIfAborted();
            throw error;
          }
          if (budget?.expired()) return { ...result, response: wrappedResponse, skipAccountRetry: true };
          discardAccountResponse(wrappedResponse);
          continue;
        }
      }

      if (!wrappedResponse.ok) result.skipAccountRetry = true;
      result.response = wrappedResponse;
      // inspectAndWrapCommandCodeResponse() has ALREADY decoded the upstream
      // NDJSON into OpenAI chat.completion.chunk SSE and appended the
      // `data: [DONE]` sentinel. Declaring that here stops handleChatCore from
      // treating the body as raw commandcode and running it through the SSE
      // translator a second time — which parsed `[DONE]` into `{done:true}` and
      // dropped it, so OpenAI-compatible clients saw the stream end on the
      // finish chunk and reported truncation (9router #4461).
      result.responseFormat = FORMATS.OPENAI;
      return result;
    }
  }
}

export const __test__ = {
  peekFirstCommandCodeFrame: async (response) => {
    const res = await inspectAndWrapCommandCodeResponse(response, "test-model");
    await res.body?.cancel();
    return { isError: !res.ok, status: res.status };
  }
};

export function parseCommandCodeError(event) {
  const error = event?.error && typeof event.error === "object" ? event.error : event;
  const status = error?.statusCode ?? error?.status ?? event?.statusCode;
  let statusCode = (typeof status === "number" || typeof status === "string") && /^[45]\d{2}$/.test(status) ? Number(status) : null;
  let type = typeof error?.type === "string" && error.type !== "error" ? error.type : "server_error";
  const message = typeof error?.message === "string" ? error.message :
    typeof event?.error === "string" ? event.error : "The upstream service failed to complete the request.";
  // Do not harvest status hints from a quoted rejected request or tool input.
  if (!statusCode) {
    if (/^(?:rate limit exceeded|too many requests)\b/i.test(message) || type === "rate_limit_error") {
      statusCode = 429;
      type = "rate_limit_error";
    } else if (/^(?:unauthorized|invalid api key)\b/i.test(message) || type === "authentication_error") {
      statusCode = 401;
      type = "authentication_error";
    } else if (/^payment required\b/i.test(message) || type === "billing_error") {
      statusCode = 402;
      type = "billing_error";
    } else if (/^forbidden\b/i.test(message) || type === "permission_error") {
      statusCode = 403;
      type = "permission_error";
    } else if (type === "invalid_request_error") statusCode = 400;
    else statusCode = 503;
  }
  return { statusCode, message, type };
}

function failureResponse(failure, upstream, mayRetry = false) {
  const { statusCode, message, type } = parseCommandCodeError(failure);
  const headers = new Headers();
  for (const field of ["retry-after", "retry-after-ms", "x-request-id"]) {
    if (statusCode === 400 && field !== "x-request-id") continue;
    const value = upstream.headers.get(field);
    if (value) headers.set(field, value);
  }
  if (!mayRetry || retryVetoed(upstream) || failure.usage || headers.has("retry-after") || headers.has("retry-after-ms")) {
    headers.set("x-should-retry", "false");
  }
  return Response.json({
    error: { ...failure.error, message, type, code: failure.error.code ?? statusCode },
    ...(failure.usage && { usage: failure.usage }),
  }, { status: statusCode, headers });
}

function cancelReader(reader, reason) {
  // The local read settles on cancellation even if transport cleanup hangs.
  void reader.cancel(reason).catch(() => {});
  reader.releaseLock();
}

// Forward observed step usage before another read can stall or get cancelled.
// Consumers merge snapshots, so the eventual native total is not double-counted.
function translateFrame(event, state) {
  const previous = state.commandCode?.usage;
  const chunks = commandCodeToOpenAIResponse(event, state);
  const current = state.commandCode;
  if (!current?.usage || current.usage === previous || state.responseErrorSent || current.finished) return chunks;
  if (chunks) {
    if (Array.isArray(chunks)) chunks[0].usage = current.usage;
    return chunks;
  }
  return [{ id: current.id, object: "chat.completion.chunk", created: current.created, model: current.model, choices: [], usage: current.usage }];
}

function retryableServiceRejection(event) {
  const error = event.error;
  if (event.type !== "error" || !error || hasExplicitVeto(event) || hasResponseWork(event) ||
      event.totalUsage || event.usage || error.usage || error.totalUsage ||
      !(error.isRetryable === true || event.isRetryable === true || error.retryable === true)) return false;
  if (error.code != null) return error.code === "service_unavailable" && (!error.type || error.type === "server_error" || error.type === "overloaded_error");
  // The older wire supplied the specific service rejection without a code.
  // An arbitrary retryable server_error (e.g. a lost connection) is ambiguous.
  return error.type === "overloaded_error" || (error.type === "server_error" &&
    error.message === "Service temporarily unavailable. Please try again shortly.");
}

async function inspectPreamble(reader, cursor, signal, response) {
  const { timeoutMs, bytes, chunks } = COMMANDCODE_PEEK_LIMITS;
  const until = performance.now() + timeoutMs;
  let timer;
  let stop;
  const deadline = new Promise(resolve => {
    stop = () => resolve(null);
    timer = setTimeout(stop, timeoutMs);
  });
  signal?.addEventListener("abort", stop, { once: true });
  try {
    signal?.throwIfAborted();
    let remaining = bytes;
    for (let i = 0; i < chunks && remaining > 0 && performance.now() < until; i++) {
      cursor.pendingRead = reader.read();
      const packet = await Promise.race([cursor.pendingRead, deadline]);
      signal?.throwIfAborted();
      if (!packet) return;
      cursor.pendingRead = null;
      cursor.eof = packet.done;
      if (packet.done) {
        cursor.frames = cursor.parser.end();
      } else {
        const { value } = packet;
        const oversized = value.byteLength > remaining;
        if (oversized) cursor.tail = value.subarray(remaining);
        cursor.frames = cursor.parser.feed(oversized ? value.subarray(0, remaining) : value);
        remaining -= value.byteLength;
      }

      // Do not close the generator on handoff. Its unconsumed lines, pending
      // UTF-8 bytes and partial last line all belong to the same decoder.
      while (performance.now() < until) {
        const frame = cursor.frames.next();
        if (frame.done) { cursor.frames = null; break; }
        const event = parseCommandCodeFrame(frame.value.data);
        if (!event) continue;
        if (cursor.failure) {
          // A contradictory trailer is not evidence for a fresh submission.
          // Preserve any accounting without emitting post-error content.
          cursor.veto = true;
          recordCommandCodeUsage(event, cursor.state.commandCode);
          if (cursor.state.commandCode.usage) cursor.failure.usage = cursor.state.commandCode.usage;
          continue;
        }
        const chunks = translateFrame(event, cursor.state);
        if (cursor.state.responseErrorSent) {
          cursor.failure = chunks[0];
          if (cursor.veto || chunks[0].error.statusCode !== 503 || !retryableServiceRejection(event)) return false;
          // Require the whole bounded rejection, not just a retryable prefix.
          continue;
        }
        if (chunks) {
          cursor.first = chunks;
          return;
        }
        if (hasExplicitVeto(event) || event.usage || event.totalUsage || hasResponseWork(event) ||
            !["start", "start-step", "provider-metadata", "message-metadata", "ping"].includes(event.type)) cursor.veto = true;
      }
      if (cursor.frames) return false;
      if (cursor.eof) return !!cursor.failure && !cursor.veto && completeErrorFraming(response, bytes - remaining);
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

export async function inspectAndWrapCommandCodeResponse(originalResponse, model, signal) {
  const state = { model };
  if (!originalResponse.body || originalResponse.status === 206 || originalResponse.headers.has("content-range")) {
    discardAccountResponse(originalResponse);
    signal?.throwIfAborted();
    return failureResponse(interruptedCommandCodeResponse(state)[0], originalResponse);
  }
  const reader = originalResponse.body.getReader();
  const cursor = { state, parser: createSSEParser({ mode: "ndjson" }), frames: null, first: null, tail: null, pendingRead: null, eof: false };
  let mayRetry;
  try {
    mayRetry = await inspectPreamble(reader, cursor, signal, originalResponse);
    signal?.throwIfAborted();
  } catch (error) {
    cancelReader(reader, signal?.reason ?? error);
    signal?.throwIfAborted();
    return failureResponse(cursor.failure ?? interruptedCommandCodeResponse(state)[0], originalResponse);
  }

  if (cursor.failure || (cursor.eof && !cursor.first && !cursor.frames)) {
    cancelReader(reader);
    return failureResponse(cursor.failure ?? interruptedCommandCodeResponse(state)[0], originalResponse, mayRetry);
  }

  const headers = new Headers(originalResponse.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.set("content-type", "text/event-stream");
  headers.set("cache-control", "no-cache");
  // A peek limit is neither EOF nor permission to replay a paid generation.
  headers.set("x-should-retry", "false");
  return new Response(commandCodeStream(reader, cursor, signal), {
    status: originalResponse.status, statusText: originalResponse.statusText, headers,
  });
}

function commandCodeStream(reader, cursor, signal) {
  const encoder = new TextEncoder();
  const { state } = cursor;
  let closed = false;
  let onAbort;
  const close = reason => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", onAbort);
    cursor.parser.reset();
    cursor.first = cursor.tail = cursor.frames = cursor.pendingRead = null;
    if (cursor.eof) reader.releaseLock();
    else cancelReader(reader, reason);
  };

  const emit = (controller, chunks) => {
    for (const chunk of Array.isArray(chunks) ? chunks : [chunks]) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
    }
    if (state.commandCode?.finished || state.responseErrorSent) {
      close();
      controller.enqueue(encoder.encode(SSE_DONE));
      controller.close();
    }
  };
  return new ReadableStream({
    start(controller) {
      onAbort = () => {
        controller.error(signal.reason);
        close(signal.reason);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
    },
    async pull(controller) {
      try {
        let silentSteps = 0;
        while (!closed) {
          // A synchronous source can produce metadata or zero-byte packets
          // forever. Give the outer first-token watchdog and abort events a turn.
          if (++silentSteps > 64) {
            silentSteps = 0;
            await yieldToIO();
            continue;
          }
          let chunks = cursor.first;
          cursor.first = null;
          if (!chunks && cursor.frames) {
            const frame = cursor.frames.next();
            if (!frame.done) {
              chunks = translateFrame(frame.value.data, state);
              if (!chunks) continue;
            } else cursor.frames = null;
          }
          if (chunks) return emit(controller, chunks);
          if (cursor.eof) return emit(controller, interruptedCommandCodeResponse(state));
          if (cursor.tail) {
            cursor.frames = cursor.parser.feed(cursor.tail);
            cursor.tail = null;
            continue;
          }
          const read = cursor.pendingRead || reader.read();
          cursor.pendingRead = null;
          const packet = await read;
          if (closed) return;
          cursor.eof = packet.done;
          cursor.frames = packet.done ? cursor.parser.end() : cursor.parser.feed(packet.value);
        }
      } catch {
        if (!closed) emit(controller, interruptedCommandCodeResponse(state));
      }
    },
    cancel: close,
  }, { highWaterMark: 0 });
}

export default CommandCodeExecutor;
