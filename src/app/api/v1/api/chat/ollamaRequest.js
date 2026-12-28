import { Buffer } from "node:buffer";
import { RequestBodyError } from "@/shared/utils/requestJson.js";
import { IMAGE_BASE64_PATTERN } from "open-sse/config/mediaConfig.js";
import { detectImageMime, encodeDataUri } from "open-sse/translator/concerns/image.js";
import { ROLE, OPENAI_BLOCK } from "open-sse/translator/schema/index.js";
import { parseChatToolInput } from "open-sse/utils/chatToolCalls.js";
import { isValidStreamIndex } from "open-sse/utils/sse.js";

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const roles = new Set(Object.values(ROLE));
const options = new Map([
  ["temperature", Number.isFinite], ["top_p", Number.isFinite], ["top_k", Number.isSafeInteger], ["seed", Number.isSafeInteger],
  ["num_predict", value => Number.isSafeInteger(value) && value > 0],
  ["stop", value => typeof value === "string" || (Array.isArray(value) && value.every(item => typeof item === "string"))],
]);

function invalid(param, message) {
  throw new RequestBodyError(400, message, "unsupported_parameter", param);
}

function prepareMessage(message, position) {
  const path = `messages.${position}`;
  if (!record(message) || !roles.has(message.role)) invalid(path, "Supply a chat message with a supported role.");
  if (message.content != null && typeof message.content !== "string" && !Array.isArray(message.content)) {
    invalid(`${path}.content`, "Supply message text or a list of content blocks.");
  }
  if (message.images != null) {
    if (!Array.isArray(message.images)) invalid(`${path}.images`, "Supply an array of base64 images.");
    if (message.images.length) {
      const content = Array.isArray(message.content) ? message.content : message.content ? [{ type: OPENAI_BLOCK.TEXT, text: message.content }] : [];
      for (const [index, data] of message.images.entries()) {
        // Native images are bare base64, not URLs. Inspect only the signature;
        // retain the original bytes in the typed part through media admission.
        const mime = typeof data === "string" && data.length % 4 === 0 && IMAGE_BASE64_PATTERN.test(data) &&
          detectImageMime(Buffer.from(data.slice(0, 24), "base64"));
        if (!mime) invalid(`${path}.images.${index}`, "Supply a supported base64 image.");
        content.push({ type: OPENAI_BLOCK.IMAGE_URL, image_url: { url: encodeDataUri(mime, data) } });
      }
      message.content = content;
    }
    delete message.images;
  }
  if (message.content == null && !(message.role === ROLE.ASSISTANT && message.tool_calls?.length)) {
    invalid(`${path}.content`, "Supply message content.");
  }
  if (message.thinking != null) {
    if (message.role !== ROLE.ASSISTANT || typeof message.thinking !== "string" ||
        (message.reasoning_content != null && message.reasoning_content !== message.thinking)) {
      invalid(`${path}.thinking`, "Supply one consistent assistant thinking string.");
    }
    message.reasoning_content = message.thinking;
    delete message.thinking;
  }
  if (message.tool_name != null) {
    if (message.role !== ROLE.TOOL || typeof message.tool_name !== "string" || !message.tool_name.trim() ||
        (message.name != null && message.name !== message.tool_name)) invalid(`${path}.tool_name`, "Supply one consistent tool result name.");
    message.name = message.tool_name;
    delete message.tool_name;
  }
  if (message.tool_calls == null) return;
  if (message.role !== ROLE.ASSISTANT || !Array.isArray(message.tool_calls)) invalid(`${path}.tool_calls`, "Supply an array of assistant tool calls.");
  for (const [index, call] of message.tool_calls.entries()) {
    const fn = call?.function;
    const param = `${path}.tool_calls.${index}`;
    if (!record(fn) || typeof fn.name !== "string" || !fn.name.trim() || (call.type != null && call.type !== OPENAI_BLOCK.FUNCTION) ||
        !parseChatToolInput(fn.arguments)) invalid(param, "Supply a named function call with complete object arguments.");
    if (call.index != null && !isValidStreamIndex(call.index)) invalid(param, "Supply one valid tool index.");
    if (fn.index != null) {
      if (!isValidStreamIndex(fn.index) || (call.index != null && call.index !== fn.index)) invalid(param, "Supply one valid tool index.");
      if (fn.index !== index) call.index = fn.index;
      delete fn.index;
    }
    call.type = OPENAI_BLOCK.FUNCTION;
    if (typeof fn.arguments !== "string") fn.arguments = JSON.stringify(fn.arguments);
  }
}

// The decoder owns this object. Normalize only the versioned chat adapter's
// dialect; shared translation pairs tool replies and applies destination rules.
export function prepareOllamaChat(body) {
  if (!Array.isArray(body.messages) || !body.messages.length) invalid("messages", "Supply at least one chat message. Model loading is not supported.");
  for (const field of ["input", "contents", "request", "system", "anthropic_version", "keep_alive"]) {
    if (body[field] != null) invalid(field, `This chat endpoint does not support ${field}.`);
  }
  if (body.n != null && body.n !== 1) invalid("n", "This chat endpoint returns one answer per request.");
  if (body.stream === undefined) body.stream = true;
  if (typeof body.stream !== "boolean") invalid("stream", "stream must be a boolean.");
  if (body.stream_options != null && (!record(body.stream_options) ||
      (body.stream_options.include_usage != null && typeof body.stream_options.include_usage !== "boolean"))) {
    invalid("stream_options", "Supply streaming options with a boolean include_usage value.");
  }
  // Ask Chat for the actual trailer, not the gateway's private estimate. A
  // non-streaming client gets usage on its single JSON object instead.
  if (body.stream) (body.stream_options ??= {}).include_usage ??= true;
  else delete body.stream_options;

  if (body.options != null) {
    if (!record(body.options)) invalid("options", "Supply a generation options object.");
    for (const key of Object.keys(body.options)) {
      const valid = options.get(key);
      if (!valid) invalid("options", "Supported options are temperature, top_p, top_k, seed, stop and num_predict.");
      const field = key === "num_predict" ? "max_tokens" : key;
      const value = body.options[key];
      if (body[field] != null || (key === "num_predict" && (body.max_completion_tokens != null || body.max_output_tokens != null))) {
        invalid(`options.${key}`, "Supply each generation control only once.");
      }
      if (!valid(value)) invalid(`options.${key}`, `Invalid value for options.${key}.`);
      body[field] = value;
    }
  }
  delete body.options;
  if (body.format != null) {
    if (body.response_format != null || (body.format !== "json" && !record(body.format))) invalid("format", "Supply one JSON format or schema.");
    body.response_format = body.format === "json" ? { type: "json_object" }
      : { type: "json_schema", json_schema: { name: "response", schema: body.format } };
  }
  delete body.format;
  if (body.think != null) {
    if (body.thinking != null || body.reasoning != null || body.reasoning_effort != null ||
        (typeof body.think !== "boolean" && !["low", "medium", "high"].includes(body.think))) {
      invalid("think", "Supply one thinking control: true, false, low, medium or high.");
    }
    body.reasoning = typeof body.think === "boolean" ? { enabled: body.think, exclude: !body.think } : { effort: body.think, exclude: false };
  }
  delete body.think;
  body.messages.forEach(prepareMessage);
}
