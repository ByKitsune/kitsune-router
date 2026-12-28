import { countPreflight, countResponse, withTokenCount } from "@/sse/utils/tokenCount.js";
import { isExplicitToolMediaPart } from "open-sse/translator/concerns/multimodal.js";
import { visibleResponseContent } from "open-sse/translator/formats/responsesApi.js";
import { CLAUDE_BLOCK, RESPONSES_ITEM } from "open-sse/translator/schema/index.js";
import { errorResponse } from "open-sse/utils/error.js";
import { estimateInputTokens } from "open-sse/utils/usageTracking.js";

export function OPTIONS() {
  return countPreflight();
}

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const textLength = value => typeof value === "string" ? value.length : 0;

const hasCacheMarker = block => Object.hasOwn(block, "cache_control") || Object.hasOwn(block, "prompt_cache_breakpoint");

function withoutCacheControl(block) {
  if (!hasCacheMarker(block)) return block;
  const { cache_control, prompt_cache_breakpoint, ...content } = block;
  return content;
}

// Only a typed media slot makes data opaque. URLs in ordinary prose, tool
// inputs and JSON examples are literal context, even if they look like files.
function mediaTextLength(part) {
  const ref = part.source?.url ?? part.image_url ?? part.audio_url ?? part.video_url ?? part.file_url
    ?? part.file?.file_url ?? part.fileData?.fileUri ?? part.file_data?.file_uri;
  const url = typeof ref === "string" ? ref : ref?.url;
  return textLength(part.text) + textLength(part.title) + textLength(part.context)
    + textLength(part.filename ?? part.file?.filename ?? part.source?.filename)
    + (typeof url === "string" && !/^\s*data:/i.test(url) ? url.length : 0);
}

// Preserve the plain-text chars/4 convention, rounding once across all turns.
// Structured inputs use the shared JSON estimator (including keys and escapes).
// Neither media charges nor the eventual cache split are knowable locally.
export function estimateAnthropicInputTokens({ messages = [], system = "", tools = [] } = {}) {
  if (!Array.isArray(messages) || !Array.isArray(tools) || !tools.every(record)) return null;
  let tokens = 0;
  if (tools.length) {
    const definitions = tools.some(hasCacheMarker) ? tools.map(withoutCacheControl) : tools;
    tokens = estimateInputTokens({ tools: definitions });
    if (!tokens) return null; // Unrepresentable structure, not an empty prompt.
  }

  let chars = 0;
  const pending = [];
  for (let i = -1; i < messages.length || pending.length;) {
    // Walk only protocol-owned content lists. Ordinary JSON is counted in
    // literal scope, not recursively reinterpreted as more Messages blocks.
    const nested = pending.length > 0;
    const content = nested ? pending.pop() : i < 0 ? system : messages[i]?.content;
    if (!nested) i++;
    if (typeof content === "string") { chars += content.length; continue; }
    for (const block of Array.isArray(content) ? content : [content]) {
      if (typeof block === "string") { chars += block.length; continue; }
      if (!record(block)) {
        if (!nested) return null;
        const literal = estimateInputTokens({ json: block });
        if (!literal) return null;
        tokens += literal;
        continue;
      }
      switch (block.type) {
        case CLAUDE_BLOCK.TEXT:
        case RESPONSES_ITEM.INPUT_TEXT:
        case RESPONSES_ITEM.OUTPUT_TEXT:
          if (typeof block.text !== "string") return null;
          chars += block.text.length;
          break;
        case CLAUDE_BLOCK.THINKING:
          chars += textLength(block.thinking);
          break;
        case CLAUDE_BLOCK.REDACTED_THINKING:
        case RESPONSES_ITEM.ENCRYPTED_CONTENT:
          break;
        case CLAUDE_BLOCK.WEB_SEARCH_TOOL_RESULT:
        case CLAUDE_BLOCK.TOOL_SEARCH_TOOL_RESULT: {
          const visible = visibleResponseContent(block.content);
          if (visible != null) pending.push(visible);
          break;
        }
        case CLAUDE_BLOCK.TOOL_RESULT:
          if (block.content != null) pending.push(block.content);
          break;
        case CLAUDE_BLOCK.SEARCH_RESULT:
          chars += textLength(block.title) + textLength(block.source);
          if (block.content != null) pending.push(block.content);
          break;
        default: {
          if ((block.type || block.inlineData || block.inline_data || block.fileData || block.file_data) && isExplicitToolMediaPart(block)) {
            chars += mediaTextLength(block);
            if (block.type === CLAUDE_BLOCK.DOCUMENT) {
              if (block.source?.type === "text") chars += textLength(block.source.data);
              if (block.source?.type === "content") pending.push(block.source.content);
            }
            break;
          }
          const call = block.type === CLAUDE_BLOCK.TOOL_USE || block.type === CLAUDE_BLOCK.SERVER_TOOL_USE;
          const count = estimateInputTokens(call ? withoutCacheControl(block) : { json: block });
          if (!count) return null;
          tokens += count;
        }
      }
    }
  }
  return tokens + Math.ceil(chars / 4);
}

/** POST /v1/messages/count_tokens — local estimate, never provider dispatch. */
export function POST(request) {
  return withTokenCount(request, body => {
    const count = estimateAnthropicInputTokens(body);
    if (count === null) return errorResponse(400, "Invalid message content, system prompt or tools", { code: "bad_request" });
    return countResponse({ input_tokens: count }, "local-text-estimate");
  });
}
