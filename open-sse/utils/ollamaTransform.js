import { filteredHeaders } from "@/shared/utils/forwardedHeaders.js";
import { UPSTREAM_JSON_MAX_BYTES, UPSTREAM_JSON_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { ROLE, OPENAI_BLOCK, OPENAI_FINISH } from "../translator/schema/index.js";
import { extractReasoningText } from "../translator/concerns/reasoning.js";
import { chatChoiceFailure, extractResponseError } from "../translator/concerns/responseError.js";
import { mergeOpenAIUsage, toOpenAIUsage } from "../translator/concerns/usage.js";
import { blocksChatToolFinish, chatToolSnapshot, createChatToolCollector, parseChatToolInput } from "./chatToolCalls.js";
import { publicRequestId, sanitizeClientError } from "./clientErrors.js";
import { mediaBodyChunks } from "./mediaBody.js";
import { consumeSSEStream, createSSEParser, isValidStreamIndex, SSE_LIMITS, streamEventPayload } from "./sse.js";
import { createUtf8Text } from "./utf8Text.js";

const DEFAULT_OLLAMA_MODEL = "llama3.2";
const FINISH_REASONS = new Set([OPENAI_FINISH.STOP, OPENAI_FINISH.LENGTH, OPENAI_FINISH.TOOL_CALLS, OPENAI_FINISH.CONTENT_FILTER]);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const identified = value => typeof value === "string" && value.trim().length > 0;
const encoder = new TextEncoder();

class OutputFailure extends Error {
  constructor(message, status = 502, details = null) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function failure(error, requestId, counts, status, signal) {
  // Parser and transport exceptions can contain raw prompts or tool input.
  // Only intentional diagnostics and sanitized public error fields go out.
  let details;
  if (error?.code === "usage_acceptance_failed") {
    status = 503;
    details = { code: error.code, message: "Usage accounting could not be accepted" };
  } else if (signal?.aborted || error?.name === "AbortError" || status === 499) {
    status = 499;
    details = { code: "client_aborted", message: "Client Closed Request" };
  } else if (error instanceof OutputFailure) {
    status ??= error.status;
    details = error.details ?? { message: error.message, code: "invalid_model_output" };
  } else if (error?.code === "media_body_timeout" || error?.name === "TimeoutError") {
    status ??= 504;
    details = { message: "Model response timed out." };
  } else {
    status ??= 502;
    details = { message: "Invalid or incomplete model response." };
  }
  const { message, ...diagnostics } = sanitizeClientError(details, { status, requestId });
  return { status, body: { error: message, ...diagnostics, ...counts } };
}

function toolCall(call, index, ids) {
  const fn = call?.function;
  if (!identified(fn?.name) || (call.type != null && call.type !== OPENAI_BLOCK.FUNCTION) || call.custom != null ||
      (call.id != null && (!identified(call.id) || ids.has(call.id)))) {
    throw new OutputFailure("Invalid or duplicate tool identity in model output.");
  }
  const args = parseChatToolInput(fn.arguments);
  if (!args) throw new OutputFailure("Invalid tool arguments in model output; an object is required.");
  if (call.id) ids.add(call.id);
  return { ...(call.id && { id: call.id }), type: OPENAI_BLOCK.FUNCTION, function: { index, name: fn.name, arguments: args } };
}

// A tool is actionable only on a successful finish. Keep the fragments off
// the wire until the terminal AND any late error/usage frames have arrived.
function pendingTools() {
  const slots = new Map();
  const collect = createChatToolCollector();
  let next = 0;
  return {
    add(calls, streamed) {
      for (const [position, call] of calls.entries()) {
        const fn = call?.function;
        // Empty values on continuation deltas do not replace a prior ID.
        if (streamed && call?.id === "") delete call.id;
        if (!record(call) || (fn != null && !record(fn)) || call.custom != null ||
            (call.status != null && call.status !== "completed") ||
            (call.type != null && call.type !== OPENAI_BLOCK.FUNCTION) || (call.id != null && !identified(call.id))) {
          throw new OutputFailure("Unsupported tool call in model output.");
        }
        let index = call.index ?? fn?.index;
        if (index == null && !streamed) index = position;
        if (index == null) {
          // A complete index-less call can own a new slot. Never guess which
          // of several pending calls an unidentified fragment belongs to.
          if (!identified(call.id) || !identified(fn?.name) || !parseChatToolInput(fn.arguments)) {
            throw new OutputFailure("Missing tool index in model output stream.");
          }
          while (slots.has(next)) next++;
          index = next++;
        }
        if (!isValidStreamIndex(index) || (fn?.index != null && fn.index !== index)) throw new OutputFailure("Invalid tool index in model output.");
        const prior = slots.get(index);
        if (!streamed) {
          if (prior) throw new OutputFailure("Duplicate tool index in model output.");
          slots.set(index, call);
          continue;
        }
        if (call.id && prior?.ids.length && prior.ids[0] !== call.id) throw new OutputFailure("Conflicting tool identities in model output stream.");
        if (call.index == null) call.index = index;
        if (prior?.ids.length) delete call.id;
        if (record(fn?.arguments)) fn.arguments = JSON.stringify(fn.arguments);
        if (collect(slots, call).invalid) throw new OutputFailure("Invalid tool fragment in model output stream.");
      }
    },
    finish(streamed) {
      const ids = new Set();
      return [...slots.keys()].sort((a, b) => a - b).map(index => {
        const tool = slots.get(index);
        const call = streamed ? chatToolSnapshot(tool) : tool;
        if (streamed && !tool.ids.length) delete call.id;
        return toolCall(call, index, ids);
      });
    },
  };
}

function projection(fallbackModel, streaming) {
  let model = fallbackModel;
  let created, createdAt, usage, tools, finishReason;
  let blocked = false;
  let sawOutput = false;
  let bufferedChars = 0;
  const text = streaming ? null : [];
  const thoughts = streaming ? null : [];

  const captureUsage = body => {
    const report = toOpenAIUsage(body?.usage, "openai");
    if (report) usage = mergeOpenAIUsage(usage, report);
  };
  const counts = () => {
    const report = {};
    if (!usage || usage.estimated) return report;
    const { prompt_tokens: input, completion_tokens: output, total_tokens: total, prompt_tokens_details: details } = usage;
    if (input != null) report.prompt_eval_count = input;
    if (output != null) report.eval_count = output;
    if (details?.cached_tokens != null && (input == null || details.cached_tokens <= input)) report.prompt_eval_cached_count = details.cached_tokens;
    // A total alone does not establish either native leg.
    if (total != null && (input == null || output == null)) report.total_tokens = total;
    return report;
  };
  const packet = (content, thinking, calls) => ({
    model, ...(createdAt && { created_at: createdAt }),
    message: { role: ROLE.ASSISTANT, content, ...(thinking && { thinking }), ...(calls?.length && { tool_calls: calls }) },
  });
  const complete = (streamed = true) => {
    if (!finishReason) throw new OutputFailure("Model output ended without a supported completion.");
    const interrupted = blocked || finishReason === OPENAI_FINISH.LENGTH || finishReason === OPENAI_FINISH.CONTENT_FILTER;
    const calls = interrupted ? null : tools?.finish(streamed);
    if (finishReason === OPENAI_FINISH.TOOL_CALLS && !calls?.length) throw new OutputFailure("Model output finished without usable tool calls.");
    if (!sawOutput && !calls?.length) throw new OutputFailure("Model output ended without a message.");
    return { ...packet(text?.join("") ?? "", thoughts?.join(""), calls), done: true, done_reason: finishReason, ...counts() };
  };
  const consume = (body, streamed, eventName) => {
    if (!record(body)) throw new OutputFailure("Unrecognized model output.");
    captureUsage(body);
    const failed = extractResponseError(eventName ? streamEventPayload({ event: eventName }, body) : body) || chatChoiceFailure(body);
    if (failed) throw new OutputFailure("Model response failed.", failed.status, failed.error);
    if (eventName === "error") throw new OutputFailure("Model response failed.", 502, body);
    if (streamed && record(body.usage) && (body.choices === undefined || (Array.isArray(body.choices) && !body.choices.length))) return null;
    if (!Array.isArray(body.choices) || body.choices.length !== 1 || (body.choices[0]?.index ?? 0) !== 0) {
      throw new OutputFailure("Expected a single model completion.");
    }
    const choice = body.choices[0];
    const reason = choice.finish_reason;
    const message = streamed ? choice.delta ?? (reason && !choice.message ? {} : null) : choice.message;
    if (!record(message) || (message.role != null && message.role !== ROLE.ASSISTANT) ||
        (message.content != null && typeof message.content !== "string") || message.images != null || message.audio != null ||
        (message.refusal != null && typeof message.refusal !== "string") || message.function_call != null ||
        (message.tool_calls != null && !Array.isArray(message.tool_calls))) {
      throw new OutputFailure("Unsupported model output; this adapter supports assistant text, thinking and function tools only.");
    }
    if (reason != null && reason !== "" && (!FINISH_REASONS.has(reason) || (finishReason && reason !== finishReason))) {
      throw new OutputFailure("Unsupported or conflicting completion finish reason.");
    }
    if (identified(body.model)) model = body.model;
    if (body.created !== created && Number.isSafeInteger(body.created) && body.created >= 0 && body.created <= 8.64e12) {
      created = body.created;
      createdAt = new Date(created * 1000).toISOString();
    }
    const content = (message.content ?? "") + (message.refusal ?? "");
    const thinking = extractReasoningText(message);
    if (finishReason && (content || thinking || message.tool_calls?.length)) throw new OutputFailure("Output arrived after the completion finish reason.");
    blocked ||= blocksChatToolFinish(choice);
    if (reason) finishReason = reason;
    if (message.tool_calls?.length) (tools ??= pendingTools()).add(message.tool_calls, streamed);
    if (!content && !thinking) return null;
    sawOutput = true;
    if (streaming) return { ...packet(content, thinking), done: false };
    if (content) text.push(content);
    if (thinking) thoughts.push(thinking);
    return null;
  };
  const event = frame => {
    const data = frame.data.trim();
    if (!data && frame.event !== "error") return null;
    if (data === "[DONE]" && frame.event !== "error") return complete();
    if (!streaming && (bufferedChars += frame.data.length) > SSE_LIMITS.eventChars) throw new OutputFailure("Model output exceeds limit.");
    return consume(JSON.parse(data), true, frame.event);
  };
  return { event, complete, counts, captureUsage, json(body) { consume(body, false); return complete(false); } };
}

// Pull one output at a time, including when a single upstream chunk contains
// many events. Closing an Ollama client must cancel the actual Chat reader.
function ndjson(source, state, requestId, signal) {
  const reader = source.getReader();
  const parser = createSSEParser();
  let events, output;
  let eof = false;
  let closed = false;
  const stop = reason => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", abort);
    events = null;
    parser.reset();
    const cleanup = eof ? undefined : reader.cancel(reason);
    reader.releaseLock();
    return cleanup;
  };
  const abort = () => {
    stop(signal.reason)?.catch(reportCleanupError);
    output.error(signal.reason);
  };
  return new ReadableStream({
    start(controller) {
      output = controller;
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort, { once: true });
    },
    async pull(controller) {
      let reading = false;
      try {
        while (!closed) {
          const item = events?.next();
          if ((!item || item.done) && !eof) {
            reading = true;
            const chunk = await reader.read();
            reading = false;
            if (closed) return;
            eof = chunk.done;
            events = eof ? parser.end() : parser.feed(chunk.value);
            continue;
          }
          const value = item.done ? state.complete() : state.event(item.value);
          if (!value) continue;
          controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
          if (value.done) {
            stop()?.catch(reportCleanupError);
            controller.close();
          }
          return;
        }
      } catch (error) {
        if (closed) return;
        // A rejected read already ended the stream. Cancelling it again
        // would report the same receipt failure as a second abort failure.
        if (reading) eof = true;
        stop(error)?.catch(reportCleanupError);
        const { body } = failure(error, requestId, state.counts());
        controller.enqueue(encoder.encode(`${JSON.stringify(body)}\n`));
        controller.close();
      }
    },
    // Let a rejected abort receipt reach the downstream cancellation promise.
    cancel: stop,
  });
}

function reportCleanupError(error) {
  if (error?.code === "usage_acceptance_failed") console.error("[OLLAMA] Usage accounting could not be accepted after cancellation");
}

async function readJson(response, signal) {
  const text = createUtf8Text(64 * 1024, Number(response.headers.get("content-length")));
  for await (const chunk of mediaBodyChunks(response, { signal, maxBytes: UPSTREAM_JSON_MAX_BYTES, timeoutMs: UPSTREAM_JSON_TIMEOUT_MS })) text.append(chunk);
  return JSON.parse(text.finish());
}

// Adapt the already-admitted handler result. A protocol failure after a
// successful Chat dispatch is never permission to submit another generation.
export async function transformToOllama(response, model = DEFAULT_OLLAMA_MODEL, { stream, signal } = {}) {
  const headers = filteredHeaders(response.headers, { rewritten: true });
  const requestId = publicRequestId(headers.get("x-request-id"));
  headers.set("x-request-id", requestId);
  const contentType = (response.headers.get("content-type") || "").split(";", 1)[0].trim().toLowerCase();
  const sse = contentType === "text/event-stream";
  const streaming = stream ?? sse;
  const state = projection(identified(model) ? model : DEFAULT_OLLAMA_MODEL, sse && streaming);
  const init = { status: response.status, statusText: response.statusText, headers };
  try {
    if (!response.body || response.status === 206 || response.headers.has("content-range")) throw new OutputFailure("Missing or incomplete model response body.");
    if (response.ok) signal?.throwIfAborted();
    headers.set("content-type", streaming ? "application/x-ndjson" : "application/json");
    if (response.ok && sse && streaming) return new Response(ndjson(response.body, state, requestId, signal), init);
    let result;
    if (response.ok && sse) {
      const deadline = AbortSignal.timeout(UPSTREAM_JSON_TIMEOUT_MS);
      await consumeSSEStream(response.body, event => {
        result = state.event(event);
        return result == null;
      }, { signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
      result ??= state.complete();
    } else {
      if (contentType !== "application/json" && !contentType.endsWith("+json")) throw new OutputFailure("Unsupported model response content type.");
      const body = await readJson(response, signal);
      if (!response.ok) {
        state.captureUsage(body);
        throw new OutputFailure("Chat request failed.", response.status, body?.error ?? body);
      }
      result = state.json(body);
    }
    signal?.throwIfAborted();
    return new Response(JSON.stringify(result) + (streaming ? "\n" : ""), init);
  } catch (error) {
    if (!response.bodyUsed) response.body?.cancel(signal?.reason).catch(reportCleanupError);
    const problem = failure(error, requestId, state.counts(), response.ok ? undefined : response.status, signal);
    headers.set("content-type", "application/json");
    if (response.ok || problem.status === 499) headers.set("x-should-retry", "false");
    return new Response(JSON.stringify(problem.body), { headers, status: problem.status,
      ...(problem.status === response.status && { statusText: response.statusText }) });
  }
}
