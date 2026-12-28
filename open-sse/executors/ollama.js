import { DEFER_RETRY_TO_ROUTER } from "./base.js";
import { DefaultExecutor } from "./default.js";
import { HTTP_STATUS, STREAM_FIRST_CHUNK_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { retryVetoResponses } from "../config/accountTransport.js";
import { readMediaBody } from "../utils/mediaBody.js";
import { completeErrorFraming } from "../utils/error.js";
import { mergeOpenAIUsage } from "../translator/concerns/usage.js";
import { SSE_LIMITS } from "../utils/sse.js";
import { chatJsonResponse } from "./chatEnvelopeStream.js";
import { FORMATS } from "../translator/formats.js";
import { ollamaJsonFailure } from "../translator/response/ollama-to-openai.js";
import { ollamaUsage } from "../translator/concerns/ollamaUsage.js";
import { extractResponseError } from "../translator/concerns/responseError.js";
import { retryAfterDateMs } from "../services/accountFallback.js";

function invalidResponse(failure, usage) {
  const error = failure?.error ?? { code: "malformed_response", message: "Ollama returned an invalid chat response." };
  return Response.json({ error, ...(usage ? { usage } : {}) }, {
    status: failure?.status || HTTP_STATUS.BAD_GATEWAY, headers: { "x-should-retry": "false" },
  });
}

// Some local frontends answer stream:true with a complete JSON document.
// Reframe only this bounded fallback. Real NDJSON stays a pull-driven stream.
async function streamJsonResponse(result, signal) {
  let record;
  try {
    const bytes = await readMediaBody(result.response, {
      signal, maxBytes: SSE_LIMITS.eventChars, timeoutMs: STREAM_FIRST_CHUNK_TIMEOUT_MS,
    });
    if (!completeErrorFraming(result.response, bytes.byteLength)) return invalidResponse();
    record = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    signal?.throwIfAborted();
    return invalidResponse();
  }
  signal?.throwIfAborted();
  const failure = extractResponseError(record) || ollamaJsonFailure(record);
  if (failure) return invalidResponse(failure, record && mergeOpenAIUsage(ollamaUsage(record), record.usage));
  if (Array.isArray(record.choices)) {
    result.responseFormat = FORMATS.OPENAI;
    return chatJsonResponse(record, true);
  }
  return new Response(JSON.stringify(record) + "\n", { headers: { "content-type": "application/x-ndjson" } });
}

export class OllamaExecutor extends DefaultExecutor {
  constructor(provider = "ollama") {
    super(provider);
  }

  transformRequest(model, body, stream, credentials) {
    const result = super.transformRequest(model, body, stream, credentials);
    // applyThinking can reintroduce another provider's controls after the
    // native translator has already captured the caller's `think` intent.
    if (result.thinking == null && result.reasoning_effort == null && result.reasoning == null && result.enable_thinking == null) return result;
    const { thinking, reasoning_effort, reasoning, enable_thinking, ...native } = result;
    return native;
  }

  incompleteSuccessResponse() {
    return invalidResponse();
  }

  async execute(args) {
    const result = await super.execute(args);
    const response = result.response;
    if (!response.ok) return result;
    const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    if (type === "application/ndjson" || type === "application/jsonl") {
      const headers = new Headers(response.headers);
      headers.set("content-type", "application/x-ndjson");
      result.response = new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    } else if (type === "application/json" && args.stream) {
      result.response = await streamJsonResponse(result, args.signal);
    } else if (type === "text/event-stream") {
      result.responseFormat = FORMATS.OPENAI;
    }
    // A malformed/truncated accepted generation is not a rejected POST.
    retryVetoResponses.add(result.response);
    return result;
  }

  computeRetryDelay(response) {
    // Keep Ollama's definitive service rejection available for scoped retry
    // handling. The normal executor delay could replay ahead of Retry-After.
    if (retryAfterDateMs(response.headers.get("retry-after"))) {
      return DEFER_RETRY_TO_ROUTER;
    }
    return null;
  }
}
