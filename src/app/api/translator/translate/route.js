import { Buffer } from "node:buffer";
import { getProviderNodes } from "@/lib/db/index.js";
import { readRequestJson, RequestBodyError } from "@/shared/utils/requestJson.js";
import { getModelInfo } from "@/sse/services/model.js";
import { PUBLIC_API_ORIGINS } from "open-sse/config/clientVersions.js";
import { translateNonStreamingResponse } from "open-sse/handlers/chatCore/nonStreamingHandler.js";
import { PROVIDERS, isCustomCompatibleProvider } from "open-sse/providers/index.js";
import { requiresOfficialAgent } from "open-sse/services/antigravityAccess.js";
import { compatibleModelApi, detectFormat, getTargetFormat } from "open-sse/services/provider.js";
import { getDeclaredModelCaps } from "open-sse/providers/declaredCaps.js";
import { parseSuffix } from "open-sse/translator/concerns/thinkingUnified.js";
import { unsupportedResponseMedia } from "open-sse/translator/concerns/responseMedia.js";
import { detectFormatByEndpoint, FORMATS } from "open-sse/translator/formats.js";
import { initState, translateRequest, translateResponse } from "open-sse/translator/index.js";
import { CLAUDE_BLOCK, CLAUDE_STOP, GEMINI_FINISH, OPENAI_BLOCK, OPENAI_FINISH, RESPONSES_ITEM, ROLE } from "open-sse/translator/schema/index.js";
import { blocksChatToolFinish, chatToolSnapshot, createChatToolCollector, isCompleteChatTool } from "open-sse/utils/chatToolCalls.js";
import { identifier, DIAGNOSTIC_BYTES as MAX_BYTES } from "../contract.js";
import { createSSEParser, isValidStreamIndex, parseSSEEvent } from "open-sse/utils/sse.js";
import { formatSSE, hasChatDeltaText } from "open-sse/utils/streamHelpers.js";
import { unwrapChatEnvelope } from "open-sse/utils/compatibleChat.js";


const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const RESPONSE_FORMATS = new Set([FORMATS.OPENAI, FORMATS.CLAUDE, FORMATS.OPENAI_RESPONSES, FORMATS.GEMINI]);
const TARGET_FORMATS = new Set([...RESPONSE_FORMATS, FORMATS.GEMINI_CLI, FORMATS.ANTIGRAVITY,
  FORMATS.VERTEX, FORMATS.CURSOR, FORMATS.OLLAMA, FORMATS.COMMANDCODE]);
const CHAT_ROLES = new Set(Object.values(ROLE));
const CLAUDE_STOPS = new Set([CLAUDE_STOP.END_TURN, CLAUDE_STOP.TOOL_USE, CLAUDE_STOP.STOP_SEQUENCE]);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

const failure = (status, error) => Response.json({ success: false, error }, { status, headers: HEADERS });
const tooLarge = () => failure(413, "The preview exceeds 4 MiB.");

function validate(condition) {
  if (!condition) throw new TypeError("Invalid preview data");
}

async function targetFor(provider, model, sourceFormat) {
  validate(identifier(provider) && identifier(model));
  if (isCustomCompatibleProvider(provider)) {
    // A node can change dialect without changing its ID. Only the enum is
    // relevant here, never its endpoint, headers or account configuration.
    const node = (await getProviderNodes()).find(row => row.id === provider);
    validate(node && /^[a-z0-9_-]+$/i.test(provider));
    if (node.type === "openai-compatible") {
      const caps = await getDeclaredModelCaps(provider, parseSuffix(model).cleanModel);
      const apiType = compatibleModelApi(caps?.upstreamApi, sourceFormat) ?? node.apiType;
      return getTargetFormat(provider, { providerSpecificData: { apiType } });
    }
  } else {
    validate(Object.hasOwn(PROVIDERS, provider));
  }
  return getTargetFormat(provider);
}

function validateRequest(body, format) {
  validate(body.stream === undefined || typeof body.stream === "boolean");
  if (format === FORMATS.OPENAI_RESPONSES) {
    validate((typeof body.input === "string" && body.input.length) || (Array.isArray(body.input) && body.input.length && body.input.every(record)));
  } else if (format === FORMATS.GEMINI || format === FORMATS.ANTIGRAVITY) {
    const contents = format === FORMATS.GEMINI ? body.contents : body.request?.contents;
    validate(Array.isArray(contents) && contents.length && contents.every(turn =>
      Array.isArray(turn?.parts) && turn.parts.length && turn.parts.every(record)));
  } else {
    validate(Array.isArray(body.messages) && body.messages.length && body.messages.every(message =>
      CHAT_ROLES.has(message?.role) && (typeof message.content === "string" ||
        (Array.isArray(message.content) && message.content.every(record)) ||
        (message.role === ROLE.ASSISTANT && Array.isArray(message.tool_calls) && message.tool_calls.length))));
  }
}

async function requestPreview(step, envelope, signal) {
  const input = Object.hasOwn(envelope, "body") ? envelope.body : envelope;
  validate(record(input));
  const target = step === 3;
  if (!target) validate(identifier(input.model));
  const { provider, model } = target ? envelope : await getModelInfo(input.model);
  signal?.throwIfAborted();
  const sourceFormat = target ? FORMATS.OPENAI :
    (typeof envelope.endpoint === "string" && detectFormatByEndpoint(envelope.endpoint, input)) || detectFormat(input);
  const targetFormat = await targetFor(provider, model, target ? envelope.sourceFormat ?? sourceFormat : sourceFormat);
  signal?.throwIfAborted();
  validateRequest(input, sourceFormat);
  const meta = { provider, model, sourceFormat, targetFormat };
  if (step === 1) return meta;
  if (target && requiresOfficialAgent(provider)) return failure(403, "Google Code Assist requires the official client.");
  // Kiro's session replay can retain or substitute earlier prompts. It is not
  // a stateless preview; never feed the workbench into that shared cache.
  if (target && !TARGET_FORMATS.has(targetFormat)) return failure(422, "Stateful or unsupported provider format.");

  // Old files may include a complete HTTP envelope. Keep routing controls
  // outside the payload, without inspecting arbitrary message/tool data.
  const body = { ...input, model };
  if (typeof body.provider === "string") delete body.provider;
  for (const key of Object.keys(body)) {
    if (/^(?:_|headers$|url$|baseUrl$|endpoint$|credentials$|providerSpecificData$|project(?:Id)?$|authorization$|cookie$|(?:x-)?api[-_]?key$|(?:access|refresh|copilot|id)[-_]?token$)/i.test(key)) delete body[key];
  }
  const stream = body.stream !== false;
  const result = translateRequest(sourceFormat, target ? targetFormat : FORMATS.OPENAI, model, body, stream, null, provider);
  validate(record(result));
  delete result._toolNameMap;
  delete result._customToolNames;
  if (!target || targetFormat === FORMATS.OPENAI) validateRequest(result, FORMATS.OPENAI);
  if (!target) return { meta, body: result };

  // This is the input to Send, not a captured wire request. Only Send may
  // select credentials and run executor transforms, exactly once at dispatch.
  return {
    provider, model, url: PUBLIC_API_ORIGINS[provider] ?? null,
    // Some native bodies select streaming in the HTTP method, not JSON.
    ...(result.stream === undefined ? { stream } : {}),
    headers: { "Content-Type": "application/json", Accept: (result.stream ?? stream) ? "text/event-stream" : "application/json" },
    body: result,
  };
}

// A finished sibling or a [DONE] marker alone is not a completed generation.
// Keep tool fragments and choice completion scoped to one preview invocation.
function chatValidation(singleChoice) {
  const choices = new Map();
  const collect = createChatToolCollector();
  return {
    accept(chunk, streaming) {
      validate(!chunk.error && Array.isArray(chunk.choices) && (chunk.choices.length || record(chunk.usage)));
      for (const choice of chunk.choices) {
        const index = choice.index ?? 0;
        const message = streaming ? choice.delta : choice.message;
        validate(isValidStreamIndex(index) && (!singleChoice || index === 0) && record(message) &&
          (!message.role || message.role === ROLE.ASSISTANT) && !blocksChatToolFinish(choice));
        let entry = choices.get(index);
        if (!entry) choices.set(index, entry = { tools: new Map(), text: false, finished: false });
        validate(!entry.finished);
        if (Array.isArray(message.content)) {
          for (const part of message.content) {
            validate((part?.type === OPENAI_BLOCK.TEXT || part?.type === RESPONSES_ITEM.OUTPUT_TEXT) && typeof part.text === "string");
            entry.text ||= part.text.length > 0;
          }
        } else validate(message.content == null || typeof message.content === "string");
        entry.text ||= hasChatDeltaText(message);
        if (message.tool_calls != null) {
          validate(Array.isArray(message.tool_calls));
          for (const [position, call] of message.tool_calls.entries()) {
            validate(record(call) && !call.custom);
            if (streaming) validate(isValidStreamIndex(call.index ?? 0) && !collect(entry.tools, call).invalid);
            else {
              validate(isCompleteChatTool(call));
              entry.tools.set(position, call);
            }
          }
        }
        if (choice.finish_reason != null) {
          validate(choice.finish_reason === (entry.tools.size ? OPENAI_FINISH.TOOL_CALLS : OPENAI_FINISH.STOP));
          entry.finished = true;
        }
      }
    },
    finish(streaming) {
      validate(choices.size);
      for (const entry of choices.values()) {
        validate(entry.finished && (entry.text || entry.tools.size));
        if (streaming) for (const tool of entry.tools.values()) validate(isCompleteChatTool(chatToolSnapshot(tool)));
      }
    },
  };
}

function claudeBlock(block) {
  if (block?.type === CLAUDE_BLOCK.TEXT) return typeof block.text === "string";
  if (block?.type === CLAUDE_BLOCK.THINKING) return typeof block.thinking === "string";
  return block?.type === CLAUDE_BLOCK.TOOL_USE && identifier(block.id) && identifier(block.name) && record(block.input);
}

function responseJson(text, from, to) {
  const parsed = JSON.parse(text);
  const value = from === FORMATS.OPENAI ? unwrapChatEnvelope(parsed) : parsed;
  validate(record(value) && !value.error && !unsupportedResponseMedia(from, to, value));
  if (from !== FORMATS.OPENAI) validate(!value.choices);
  if (from === FORMATS.CLAUDE) validate(value.type === "message" && CLAUDE_STOPS.has(value.stop_reason) &&
    Array.isArray(value.content) && value.content.every(claudeBlock));
  if (from === FORMATS.OPENAI_RESPONSES) validate(value.object === "response" && value.status === "completed" && Array.isArray(value.output));
  if (from === FORMATS.GEMINI) validate(Array.isArray(value.candidates) && value.candidates.every(c => c?.finishReason === GEMINI_FINISH.STOP));
  const chat = chatValidation(to !== FORMATS.OPENAI);
  if (from === FORMATS.OPENAI) chat.accept(value, false);
  const body = from === to ? value : translateNonStreamingResponse(value, from, to);
  if (from !== FORMATS.OPENAI) chat.accept(body, false);
  chat.finish(false);
  return { body };
}

function responseStream(text, from, to, model) {
  const parser = createSSEParser({ maxEventChars: MAX_BYTES, responses: from === FORMATS.OPENAI_RESPONSES });
  const state = initState(to);
  state.model = model;
  const chat = chatValidation(to !== FORMATS.OPENAI);
  const output = [];
  const blocks = new Set();
  let bytes = 0, done = false, terminal = false, wrapped = false;
  function writeFrame(frame, index = output.length) {
    bytes += Buffer.byteLength(frame);
    if (bytes > MAX_BYTES) throw new RequestBodyError(413, "The preview exceeds 4 MiB.", "preview_too_large");
    output[index] = frame;
  }
  function append(chunk) {
    validate(!state.responseErrorSent && !chunk.error);
    if (to === FORMATS.OPENAI) chat.accept(chunk, true);
    writeFrame(formatSSE(chunk, to));
  }
  function accept(event) {
    validate(!done && event.event !== "error");
    if (event.data.trim() === "[DONE]") {
      done = true;
      return;
    }
    validate(!terminal);
    const parsed = parseSSEEvent(event);
    const chunk = from === FORMATS.OPENAI ? unwrapChatEnvelope(parsed, event) : parsed;
    validate(!chunk.error && !chunk.done && (!chunk.type || !event.event || chunk.type === event.event));
    if (from === FORMATS.OPENAI) {
      chat.accept(chunk, true);
      if (from === to) {
        if (chunk !== parsed) wrapped = true;
        // Keep raw event data without reserializing every plain Chat frame.
        output.push(chunk === parsed ? event.data : JSON.stringify(chunk));
        return;
      }
    } else if (from === FORMATS.CLAUDE) {
      chunk.type ??= event.event;
      if (chunk.type === "ping") return;
      if (chunk.type === "message_start") validate(!state.messageId && record(chunk.message));
      else {
        validate(state.messageId);
        if (chunk.type === "content_block_start") {
          validate(isValidStreamIndex(chunk.index) && !blocks.has(chunk.index) && claudeBlock(chunk.content_block));
          blocks.add(chunk.index);
        } else if (chunk.type === "content_block_delta") validate(blocks.has(chunk.index) && record(chunk.delta));
        else if (chunk.type === "content_block_stop") validate(blocks.delete(chunk.index));
        else if (chunk.type === "message_delta") validate(!blocks.size && CLAUDE_STOPS.has(chunk.delta?.stop_reason));
        else {
          // message_delta supplies the reason; translating message_stop emits it.
          validate(chunk.type === "message_stop" && !blocks.size && state.finishReason);
          terminal = true;
        }
      }
    } else if (from === FORMATS.OPENAI_RESPONSES) {
      chunk.type ??= event.event;
      validate(chunk.type?.startsWith("response.") && chunk.type !== "response.incomplete");
      if (chunk.type === "response.completed" || chunk.type === "response.done") {
        validate(chunk.response?.status === "completed" && !chunk.response.error);
        terminal = true;
      }
    } else {
      validate((Array.isArray(chunk.candidates) || record(chunk.usageMetadata)) && !chunk.promptFeedback?.blockReason);
      for (const candidate of chunk.candidates || []) {
        const finish = candidate.finishReason ?? candidate.finish_reason;
        validate(finish == null || finish === GEMINI_FINISH.STOP);
      }
    }
    for (const part of translateResponse(from, to, chunk, state)) append(part);
  }
  for (const event of parser.feed(text)) accept(event);
  for (const event of parser.end()) accept(event);
  if (from === FORMATS.OPENAI) validate(done);
  else if (from === FORMATS.GEMINI) validate(!state.geminiOpenCandidates?.size);
  else validate(terminal);
  if (from !== to) for (const part of translateResponse(from, to, null, state)) append(part);
  chat.finish(true);
  if (from === to) {
    if (!wrapped) return { text };
    for (let i = 0; i < output.length; i++) writeFrame(`data: ${output[i].replaceAll("\n", "\ndata: ")}\n\n`, i);
    writeFrame(formatSSE({ done: true }, to));
    return { text: output.join("") };
  }
  validate(output.length);
  if (to === FORMATS.OPENAI || to === FORMATS.OPENAI_RESPONSES) output.push(formatSSE({ done: true }, to));
  return { text: output.join("") };
}

function responsePreview(step, { format, text, model }) {
  validate(RESPONSE_FORMATS.has(format) && typeof text === "string" && (model === undefined || identifier(model)));
  const from = step === 5 ? format : FORMATS.OPENAI;
  const to = step === 6 ? format : FORMATS.OPENAI;
  return text.trimStart().startsWith("{") ? responseJson(text, from, to) : responseStream(text, from, to, model);
}

export async function POST(request) {
  let step;
  try {
    const payload = await readRequestJson(request, MAX_BYTES);
    step = payload?.step;
    if (![1, 2, 3, 5, 6].includes(step) || !record(payload?.body)) return failure(400, "Invalid preview step or body.");
    const result = step < 4 ? await requestPreview(step, payload.body, request.signal) : responsePreview(step, payload.body);
    if (result instanceof Response) return result;
    const json = JSON.stringify({ success: true, result });
    if (Buffer.byteLength(json) > MAX_BYTES) return tooLarge();
    return new Response(json, { headers: { ...HEADERS, "Content-Type": "application/json" } });
  } catch (error) {
    if (error instanceof RequestBodyError) return error.status === 413 ? tooLarge() : failure(error.status, error.message);
    if (request.signal?.aborted) return failure(499, "Preview cancelled.");
    return step >= 5 ? failure(422, "Unsupported, failed or incomplete response.") : failure(400, "Invalid or unsupported request preview.");
  }
}
