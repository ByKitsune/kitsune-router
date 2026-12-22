import { setTimeout as delay } from "node:timers/promises";
import { BaseExecutor } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import { buildCommandCodeHeaders, COMMAND_CODE_WORKING_DIR, createCommandCodeSessionId } from "../shared/commandCodeHeaders.js";
import { commandCodeToOpenAIResponse } from "../translator/response/commandcode-to-openai.js";
import { FORMATS } from "../translator/formats.js";
import { SSE_DONE } from "../utils/sseConstants.js";
import { COMMANDCODE_MAX_OUTPUT_TOKENS } from "../config/runtimeConfig.js";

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

      const wrappedResponse = await inspectAndWrapCommandCodeResponse(result.response, opts.model);
      opts.signal?.throwIfAborted();
      if (!wrappedResponse.ok && attempt < maxRetries) {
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

export async function inspectAndWrapCommandCodeResponse(originalResponse, model) {
  const reader = originalResponse.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const rawChunks = [];
  let detectedError = null;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        const trimmed = buffer.trim();
        if (trimmed) {
          try {
            const jsonStr = trimmed.startsWith("data:") ? trimmed.slice(5).trim() : trimmed;
            const parsed = JSON.parse(jsonStr);
            if (parsed?.type === "error") {
              detectedError = parsed;
            }
          } catch {
            /* ignore */
          }
        }
        break;
      }

      rawChunks.push(value);
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      let stopLoop = false;
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const jsonStr = trimmed.startsWith("data:") ? trimmed.slice(5).trim() : trimmed;
        if (!jsonStr || jsonStr === "[DONE]") {
          stopLoop = true;
          break;
        }

        let event;
        try {
          event = JSON.parse(jsonStr);
        } catch {
          continue;
        }

        if (event?.type === "error") {
          detectedError = event;
          stopLoop = true;
          break;
        }

        if (
          event?.type === "text-delta" ||
          event?.type === "reasoning-delta" ||
          event?.type === "tool-input-start" ||
          event?.type === "tool-call" ||
          event?.type === "finish" ||
          event?.type === "finish-step"
        ) {
          stopLoop = true;
          break;
        }
      }

      if (stopLoop) break;
    }
  } catch {
    try { reader.releaseLock(); } catch { /* ignore */ }
    return originalResponse;
  }

  if (detectedError) {
    try { await reader.cancel(); } catch { /* ignore */ }
    const { statusCode, message, type } = parseCommandCodeError(detectedError);
    return new Response(
      JSON.stringify({
        error: {
          message: `[CommandCode error: ${message}]`,
          type,
          code: statusCode,
        },
      }),
      {
        status: statusCode,
        statusText: statusCode === 503 ? "Service Unavailable" : (statusCode === 429 ? "Too Many Requests" : "Bad Gateway"),
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      }
    );
  }

  const combinedStream = createRawReplayedStream(rawChunks, reader);
  return wrapNdjsonAsOpenAISse(combinedStream, model, originalResponse);
}

function createRawReplayedStream(rawChunks, reader) {
  let chunkIndex = 0;

  return new ReadableStream({
    async pull(controller) {
      if (chunkIndex < rawChunks.length) {
        controller.enqueue(rawChunks[chunkIndex++]);
        return;
      }

      try {
        const { value, done } = await reader.read();
        if (done) {
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } catch {
        /* ignore */
      }
    },
  });
}

function wrapNdjsonAsOpenAISse(streamBody, model, originalResponse = null) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  const state = { model };

  const emitChunks = (chunks, controller) => {
    if (!chunks) return;
    const list = Array.isArray(chunks) ? chunks : [chunks];
    for (const c of list) {
      if (c == null) continue;
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(c)}\n\n`));
    }
  };

  const transform = new TransformStream({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        emitChunks(commandCodeToOpenAIResponse(trimmed, state), controller);
      }
    },
    flush(controller) {
      const trimmed = buffer.trim();
      if (trimmed) {
        emitChunks(commandCodeToOpenAIResponse(trimmed, state), controller);
      }
      controller.enqueue(encoder.encode(SSE_DONE));
    },
  });

  const newBody = streamBody.pipeThrough(transform);
  return new Response(newBody, {
    status: originalResponse?.status || 200,
    statusText: originalResponse?.statusText || "OK",
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
      ...(originalResponse?.headers ? Object.fromEntries(originalResponse.headers.entries()) : {}),
      "content-type": "text/event-stream",
    },
  });
}

export default CommandCodeExecutor;
