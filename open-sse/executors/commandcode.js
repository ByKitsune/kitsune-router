import { setTimeout as delay, setImmediate as yieldToIO } from "node:timers/promises";
import { BaseExecutor } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import { buildCommandCodeHeaders, COMMAND_CODE_WORKING_DIR, createCommandCodeSessionId } from "../shared/commandCodeHeaders.js";
import { commandCodeToOpenAIResponse } from "../translator/response/commandcode-to-openai.js";
import { FORMATS } from "../translator/formats.js";
import { createSSEParser } from "../utils/sse.js";
import { SSE_DONE } from "../utils/sseConstants.js";
import { COMMANDCODE_MAX_OUTPUT_TOKENS, COMMANDCODE_PEEK_LIMITS } from "../config/runtimeConfig.js";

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
    // Defensive clamp: bodies that skip the translator (already in CommandCode
    // shape) must also respect the upstream 200k schema limit (#4691).
    if (body?.params && typeof body.params.max_tokens === "number" && body.params.max_tokens > COMMANDCODE_MAX_OUTPUT_TOKENS) {
      body.params.max_tokens = COMMANDCODE_MAX_OUTPUT_TOKENS;
    }
    return body;
  }

  buildHeaders(credentials, stream = true, url, model, transformedBody) {
    return buildCommandCodeHeaders({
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
    // HTTP normalizes surrounding whitespace; reject values that cannot be sent
    // verbatim rather than misaligning the session header and body.
    if (typeof threadId !== "string" || threadId !== threadId.trim() || !/^[\x20-\x7e\x80-\xff]+$/.test(threadId)) {
      throw new TypeError("CommandCode threadId must be a header-safe string");
    }
    // BaseExecutor mutates stream and params while preparing an attempt. Work on
    // a request-local envelope, and allocate its fallback ID once for all retries.
    const body = {
      ...input,
      threadId,
      config: { ...input.config, workingDir },
      ...(input.params && typeof input.params === "object" && !Array.isArray(input.params)
        ? { params: { ...input.params } } : {}),
    };
    const request = { ...opts, body };
    const maxRetries = 2;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      opts.signal?.throwIfAborted();
      const result = await super.execute(request);
      if (!result?.response?.ok || !result.response.body) return result;

      const wrappedResponse = await inspectAndWrapCommandCodeResponse(result.response, opts.model, opts.signal);
      opts.signal?.throwIfAborted();
      if (!wrappedResponse.ok && wrappedResponse.headers.get("x-should-retry") !== "false" && attempt < maxRetries) {
        const isRetryableStatus = wrappedResponse.status === 502 || wrappedResponse.status === 503 || wrappedResponse.status === 504;
        const waitMs = 1000 * (attempt + 1);
        const budget = opts.attemptBudget;
        if (isRetryableStatus && (!budget || (budget.canRetry(wrappedResponse.status) && !budget.expired(waitMs)))) {
          opts.log?.debug?.("RETRY", `CommandCode upstream returned status ${wrappedResponse.status}, retrying ${attempt + 1}/${maxRetries}...`);
          const discard = () => wrappedResponse.body?.cancel().catch(() => {});
          try {
            await delay(waitMs, undefined, { signal: opts.signal });
          } catch (error) {
            await discard();
            opts.signal?.throwIfAborted();
            throw error;
          }
          if (budget?.expired()) return { ...result, response: wrappedResponse, skipAccountRetry: true };
          await discard();
          continue;
        }
      }

      if ([502, 503, 504].includes(wrappedResponse.status)) result.skipAccountRetry = true;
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

  parseError(response, bodyText) {
    let parsed = null;
    try {
      parsed = JSON.parse(bodyText || "{}");
    } catch {
      parsed = null;
    }
    const errObj = parsed?.error || parsed;
    const msg = errObj?.message || parsed?.message || bodyText || response.statusText;
    const status = Number(errObj?.code || errObj?.statusCode || response.status) || response.status;
    return {
      status,
      message: msg || `CommandCode upstream error: ${response.status}`,
    };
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
  if (!event || typeof event !== "object") {
    return {
      statusCode: 503,
      message: "CommandCode upstream error",
      type: "server_error",
    };
  }

  const errVal = event.error ?? event.message ?? "unknown";
  let message = "";
  let statusCode = null;
  let type = "server_error";

  if (typeof errVal === "object" && errVal !== null) {
    message = errVal.message || errVal.error || JSON.stringify(errVal);
    if (errVal.statusCode && Number.isInteger(Number(errVal.statusCode))) {
      statusCode = Number(errVal.statusCode);
    } else if (errVal.status && Number.isInteger(Number(errVal.status))) {
      statusCode = Number(errVal.status);
    }
    if (errVal.type) type = errVal.type;
  } else if (typeof errVal === "string") {
    message = errVal;
  } else {
    message = JSON.stringify(errVal);
  }

  if (event.statusCode && Number.isInteger(Number(event.statusCode))) {
    statusCode = Number(event.statusCode);
  }

  if (!statusCode || statusCode < 400 || statusCode > 599) {
    const lower = message.toLowerCase();
    if (lower.includes("rate limit") || lower.includes("too many requests")) {
      statusCode = 429;
      type = "rate_limit_error";
    } else if (lower.includes("unauthorized") || lower.includes("invalid api key") || lower.includes("authentication")) {
      statusCode = 401;
      type = "authentication_error";
    } else if (lower.includes("payment required") || lower.includes("billing")) {
      statusCode = 402;
      type = "billing_error";
    } else if (lower.includes("quota") || lower.includes("forbidden") || lower.includes("permission")) {
      statusCode = 403;
      type = "permission_error";
    } else if (lower.includes("not found")) {
      statusCode = 404;
      type = "invalid_request_error";
    } else if (lower.includes("unavailable") || lower.includes("overloaded") || lower.includes("server error")) {
      statusCode = 503;
      type = "server_error";
    } else {
      statusCode = 503;
    }
  }

  return { statusCode, message, type };
}

const ACCEPTED_EVENTS = new Set(["text-delta", "reasoning-delta", "tool-input-start", "tool-call", "finish", "finish-step"]);

function cancelReader(reader, reason) {
  // The local read settles on cancellation even if transport cleanup hangs.
  void reader.cancel(reason).catch(() => {});
  reader.releaseLock();
}

async function inspectPreamble(reader, cursor, signal) {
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
        const line = frame.value.data.trim();
        const data = line.startsWith("data:") ? line.slice(5).trim() : line;
        if (!data || data === "[DONE]") return;
        let event;
        try { event = JSON.parse(data); } catch { continue; }
        if (event?.type === "error") return event;
        if (ACCEPTED_EVENTS.has(event?.type)) {
          cursor.first = event;
          return;
        }
      }
      if (cursor.eof || cursor.frames) return;
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

export async function inspectAndWrapCommandCodeResponse(originalResponse, model, signal) {
  const reader = originalResponse.body.getReader();
  const cursor = { parser: createSSEParser({ mode: "ndjson" }), frames: null, first: null, tail: null, pendingRead: null, eof: false };
  let detectedError;
  try {
    detectedError = await inspectPreamble(reader, cursor, signal);
    signal?.throwIfAborted();
  } catch (error) {
    cancelReader(reader, signal?.reason ?? error);
    signal?.throwIfAborted();
    // An interrupted successful HTTP response is not an explicit rejection.
    return Response.json({ error: { type: "server_error", message: "CommandCode stream interrupted" } },
      { status: 502, headers: { "x-should-retry": "false" } });
  }

  if (detectedError) {
    cancelReader(reader);
    const { statusCode, message, type } = parseCommandCodeError(detectedError);
    // The first error frame can itself report a billable generation. Use
    // the same measured-counter normalization as a late stream failure.
    const usage = detectedError.usage || detectedError.totalUsage
      ? commandCodeToOpenAIResponse(detectedError, { model })?.[0]?.usage : null;
    const terminal = usage || originalResponse.headers.get("x-should-retry") === "false";
    return new Response(
      JSON.stringify({
        error: {
          message: `[CommandCode error: ${message}]`,
          type,
          code: statusCode,
        },
        ...(usage ? { usage } : {}),
      }),
      {
        status: statusCode,
        statusText: statusCode === 503 ? "Service Unavailable" : (statusCode === 429 ? "Too Many Requests" : "Bad Gateway"),
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
          ...(terminal ? { "x-should-retry": "false" } : {}),
        },
      }
    );
  }

  const headers = new Headers(originalResponse.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.set("content-type", "text/event-stream");
  headers.set("cache-control", "no-cache");
  // A peek limit is neither EOF nor permission to replay a paid generation.
  if (cursor.first || cursor.frames || !cursor.eof) headers.set("x-should-retry", "false");
  return new Response(commandCodeStream(reader, cursor, model, signal), {
    status: originalResponse.status, statusText: originalResponse.statusText, headers,
  });
}

function commandCodeStream(reader, cursor, model, signal) {
  const encoder = new TextEncoder();
  const state = { model };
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
          let event = cursor.first;
          cursor.first = null;
          if (!event && cursor.frames) {
            const frame = cursor.frames.next();
            if (!frame.done) event = frame.value.data;
            else cursor.frames = null;
          }
          if (event) {
            const chunks = commandCodeToOpenAIResponse(event, state);
            if (!chunks) continue;
            for (const chunk of Array.isArray(chunks) ? chunks : [chunks]) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
            }
            return;
          }
          if (cursor.eof) {
            close();
            controller.enqueue(encoder.encode(SSE_DONE));
            controller.close();
            return;
          }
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
      } catch (error) {
        if (closed) return;
        close(error);
        controller.error(error);
      }
    },
    cancel: close,
  }, { highWaterMark: 0 });
}

export default CommandCodeExecutor;
