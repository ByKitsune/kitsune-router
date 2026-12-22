import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { readOutputTokenCap } from "../formats/maxTokens.js";
import { parseDataUri } from "../concerns/image.js";
import { safeParseJSON } from "../concerns/json.js";
import { translateOpenAIToolChoice } from "../concerns/openAIToolChoice.js";
import { ROLE, OPENAI_BLOCK, RESPONSES_TOOL, TOOL_ERROR_PREFIX } from "../schema/index.js";
import { expandToolResultMessages } from "../concerns/toolCall.js";
import { splitToolResultContent } from "../concerns/multimodal.js";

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
    model: model,
    messages: normalizeMessages(body.messages),
    stream: stream
  };

  // Temperature
  if (body.temperature !== undefined) {
    result.options = result.options || {};
    result.options.temperature = body.temperature;
  }

  // Max tokens (Ollama uses num_predict)
  const outputCap = readOutputTokenCap(body);
  if (outputCap !== undefined) {
    result.options = result.options || {};
    result.options.num_predict = outputCap;
  }

  // Top_p
  if (body.top_p !== undefined) {
    result.options = result.options || {};
    result.options.top_p = body.top_p;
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

  // First pass: build tool_call_id -> tool_name map from assistant messages
  for (const msg of messages) {
    if (msg.role === ROLE.ASSISTANT && msg.tool_calls) {
      for (const tc of msg.tool_calls) {
        if (tc.id && tc.function?.name) {
          toolCallMap.set(tc.id, tc.function.name);
        }
      }
    }
  }

  // Second pass: convert messages
  for (const msg of expandToolResultMessages(messages)) {
    if (msg.role !== ROLE.TOOL) flushToolImages();
    // Handle tool result messages (OpenAI format -> Ollama format)
    if (msg.role === ROLE.TOOL) {
      const split = splitToolResultContent(msg.content);
      const images = extractImagesFromContent(split.media);
      const toolResult = msg.is_error && !split.text.startsWith(TOOL_ERROR_PREFIX)
        ? TOOL_ERROR_PREFIX + split.text : split.text;
      if (!toolResult && !images.length) continue;
      toolImages.push(...images);

      // Get tool_name from map or use msg.name as fallback
      const toolName = toolCallMap.get(msg.tool_call_id) || msg.name || "unknown_tool";

      result.push({
        role: ROLE.TOOL,
        tool_name: toolName,
        content: toolResult
      });
      continue;
    }

    // Handle assistant messages with tool_calls
    if (msg.role === ROLE.ASSISTANT && msg.tool_calls) {
      const content = normalizeContent(msg.content) || "";
      
      // Convert OpenAI tool_calls format to Ollama format
      const ollamaToolCalls = msg.tool_calls.map(tc => ({
        type: OPENAI_BLOCK.FUNCTION,
        function: {
          index: tc.index || 0,
          name: tc.function?.name || "",
          arguments: typeof tc.function?.arguments === "string" 
            ? safeParseJSON(tc.function.arguments || "{}", {})
            : tc.function?.arguments || {}
        }
      }));

      result.push({
        role: ROLE.ASSISTANT,
        content: content,
        tool_calls: ollamaToolCalls
      });
      continue;
    }

    // Normal messages
    const role = msg.role;
    const content = normalizeContent(msg.content);
    const images = extractImagesFromContent(msg.content);

    // Skip empty messages (except assistant)
    if (!content && !images.length && role !== ROLE.ASSISTANT) continue;

    const out = {
      role: role,
      content: content
    };

    if (images.length > 0) {
      out.images = images;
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

  for (const block of content) {
    if (!block || block.type !== OPENAI_BLOCK.IMAGE_URL) continue;

    const url = typeof block.image_url === "string" ? block.image_url : block.image_url?.url;
    if (typeof url !== "string" || !url) continue;

    const parsed = parseDataUri(url);
    if (!parsed) continue;

    images.push(parsed.base64);
  }

  return images;
}

// Register translator
register(FORMATS.OPENAI, FORMATS.OLLAMA, openaiToOllamaRequest, null);
