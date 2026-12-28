import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { readOutputTokenCap } from "../formats/maxTokens.js";
import { parseDataUri } from "../concerns/image.js";
import { parseChatToolInput } from "../../utils/chatToolCalls.js";
import { translateOpenAIToolChoice } from "../concerns/openAIToolChoice.js";
import { ROLE, OPENAI_BLOCK, RESPONSES_TOOL, TOOL_ERROR_PREFIX } from "../schema/index.js";
import { expandToolResultMessages } from "../concerns/toolCall.js";
import { normalizeMediaPart, splitToolResultContent } from "../concerns/multimodal.js";
import { captureThinking, parseSuffix } from "../concerns/thinkingUnified.js";
import { normalizeChatReasoningAliases } from "../concerns/reasoningAliases.js";
import { isValidStreamIndex } from "../../utils/sse.js";

/**
 * Convert OpenAI request to Ollama format
 *
 * Ollama expects:
 * - model: string
 * - messages: Array<{role: string, content: string, images?: string[] }>
 * - stream: boolean
 * - options?: {temperature?: number, num_predict?: number}
 *
 * Key differences from OpenAI:
 * - Content must be string, not array
 * - Multimodal images should be mapped to `message.images[]` (raw base64, no data: prefix)
 * - tool role maps to tool (Ollama supports tool messages)
 */
export function openaiToOllamaRequest(model, body, stream) {
  const result = {
    model,
    messages: normalizeMessages(normalizeChatReasoningAliases(body).messages),
    stream
  };

  for (const key of ["temperature", "top_p", "top_k", "seed"]) {
    if (body[key] != null) (result.options ??= {})[key] = body[key];
  }
  const outputCap = readOutputTokenCap(body);
  if (outputCap !== undefined) (result.options ??= {}).num_predict = outputCap;
  if (body.stop != null) (result.options ??= {}).stop = typeof body.stop === "string" ? [body.stop] : body.stop;

  // Native /api/chat accepts `think`, not an OpenAI reasoning envelope.
  // Do not opt in to thinking merely because the model can reason.
  const intent = parseSuffix(model).override || captureThinking(body);
  if (body.think != null) result.think = body.think;
  else if (intent?.mode === "none") result.think = false;
  else if (intent?.mode === "level" && ["low", "medium", "high"].includes(intent.level)) result.think = intent.level;
  else if (intent?.mode) result.think = true;

  const format = body.response_format;
  if (format?.type === "json_object") result.format = "json";
  else if (format?.type === "json_schema" && format.json_schema?.schema && format.json_schema.strict !== true) {
    result.format = format.json_schema.schema;
  } else if (format != null && format.type !== "text") {
    throw Object.assign(new Error("This Ollama route cannot preserve the requested response format or guarantee a strict schema."),
      { code: "unsupported_parameter", param: "response_format" });
  }

  // Some native Ollama servers ignore tool_choice. Restrict declarations
  // too, without deleting past calls or tool results from the conversation.
  const forced = body.tool_choice?.type === RESPONSES_TOOL.FUNCTION;
  const selector = forced
    ? { type: RESPONSES_TOOL.ALLOWED_TOOLS, mode: "required", tools: [body.tool_choice] } : body.tool_choice;
  const choice = selector?.type === RESPONSES_TOOL.ALLOWED_TOOLS
    ? translateOpenAIToolChoice(selector, body.tools, FORMATS.OPENAI) : selector;
  if (choice) result.tool_choice = forced ? choice.allowed_tools.tools[0] : choice;
  if (Array.isArray(body.tools) && choice !== "none" && choice?.type !== "none") {
    if (choice?.type === RESPONSES_TOOL.ALLOWED_TOOLS) {
      const names = new Set(choice.allowed_tools.tools.map(tool => tool.function.name));
      result.tools = body.tools.filter(tool => names.has(tool?.function?.name ?? tool?.name));
    } else {
      result.tools = body.tools;
    }
  }

  return result;
}

/**
 * Normalize messages to Ollama format
 * - Content must be string
 * - tool messages: convert tool_call_id to tool_name
 * - assistant messages: keep tool_calls as-is
 */
function normalizeMessages(messages) {
  if (!Array.isArray(messages)) return messages;

  const result = [];
  const toolCallMap = new Map(); // Map tool_call_id -> tool_name
  let toolImages = [];
  const flushToolImages = () => {
    if (toolImages.length) result.push({ role: ROLE.USER, content: "", images: toolImages });
    toolImages = [];
  };

  // Resolve each reply against the preceding calls, not a future turn
  // that happens to reuse an ID.
  for (const msg of expandToolResultMessages(messages, true)) {
    if (msg.role !== ROLE.TOOL) flushToolImages();
    // Handle tool result messages (OpenAI format -> Ollama format)
    if (msg.role === ROLE.TOOL) {
      const split = splitToolResultContent(msg.content);
      const images = extractImagesFromContent(split.media);
      const toolResult = (msg.is_error === true || msg.status === "error") && !split.text.startsWith(TOOL_ERROR_PREFIX)
        ? TOOL_ERROR_PREFIX + split.text : split.text;
      for (const image of images) toolImages.push(image);

      const declared = toolCallMap.get(msg.tool_call_id);
      const supplied = msg.tool_name || msg.name;
      if (declared && supplied && supplied !== declared) {
        throw Object.assign(new Error("Tool result name does not match its tool call."), { code: "unsupported_parameter", param: "messages" });
      }
      const toolName = declared || supplied || "unknown_tool";
      toolCallMap.delete(msg.tool_call_id);

      result.push({
        role: ROLE.TOOL,
        ...(msg.tool_call_id ? { tool_call_id: msg.tool_call_id } : {}),
        tool_name: toolName,
        content: toolResult
      });
      continue;
    }

    const role = msg.role === ROLE.DEVELOPER ? ROLE.SYSTEM : msg.role;
    const content = normalizeContent(msg.content);
    const images = extractImagesFromContent(msg.content);
    if (!content && !images.length && role !== ROLE.ASSISTANT) continue;

    const out = { role, content };
    if (images.length) out.images = images;
    if (role === ROLE.ASSISTANT) {
      const thinking = msg.reasoning_content ?? msg.thinking;
      if (typeof thinking === "string" && thinking) out.thinking = thinking;
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
        out.tool_calls = msg.tool_calls.map((tc, position) => {
          const name = tc.function?.name || "";
          if (tc.id && toolCallMap.has(tc.id)) {
            throw Object.assign(new Error("Each pending tool call must have a distinct ID."), { code: "unsupported_parameter", param: "messages" });
          }
          if (tc.id && name) toolCallMap.set(tc.id, name);
          const args = tc.function?.arguments;
          const input = args === undefined ? {} : parseChatToolInput(args);
          if (!input) {
            throw Object.assign(new Error("Tool arguments must be a complete JSON object. Resend the original tool call."),
              { code: "unsupported_parameter", param: "messages" });
          }
          return {
            ...(tc.id ? { id: tc.id } : {}),
            type: OPENAI_BLOCK.FUNCTION,
            function: {
              index: isValidStreamIndex(tc.index) ? tc.index : position,
              name,
              arguments: input,
            },
          };
        });
      }
    }
    result.push(out);
  }

  flushToolImages();
  return result;
}

/**
 * Normalize content to string
 * Ollama only accepts string content
 */
function normalizeContent(content) {
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    // Extract text from content array
    const textParts = content
      .filter(block => block && block.type === OPENAI_BLOCK.TEXT && block.text)
      .map(block => block.text);

    return textParts.join("\n") || "";
  }

  return "";
}

/**
 * Extract base64 images from OpenAI multimodal content blocks.
 * OpenAI image block format:
 *   { type: "image_url", image_url: { url: "data:image/png;base64,..." } }
 * Ollama expects raw base64 strings in message.images[].
 */
function extractImagesFromContent(content) {
  if (!Array.isArray(content)) return [];

  const images = [];

  for (const part of content) {
    const block = normalizeMediaPart(part) || part;
    if (!block || block.type === OPENAI_BLOCK.TEXT) continue;
    if (![OPENAI_BLOCK.IMAGE_URL, OPENAI_BLOCK.IMAGE, OPENAI_BLOCK.FILE, OPENAI_BLOCK.INPUT_AUDIO,
      OPENAI_BLOCK.AUDIO_URL, OPENAI_BLOCK.INPUT_VIDEO, OPENAI_BLOCK.VIDEO_URL].includes(block.type)) continue;
    const parsed = parseDataUri(block.image_url?.url);
    if (!parsed?.mimeType?.toLowerCase().startsWith("image/")) {
      throw Object.assign(new Error("This Ollama route requires inline base64 image data. The attachment was not sent."),
        { code: "unsupported_parameter", param: "messages" });
    }

    images.push(parsed.base64);
  }

  return images;
}

// Register translator
register(FORMATS.OPENAI, FORMATS.OLLAMA, openaiToOllamaRequest, null);
