/** Convert chat messages to the lossless input consumed by Cursor AgentService. */
import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { ROLE, OPENAI_BLOCK, CLAUDE_BLOCK } from "../schema/index.js";
import { isExplicitToolMediaPart, normalizeMediaPart } from "../concerns/multimodal.js";
import { bridgeToolResult, expandToolResultMessages } from "../concerns/toolCall.js";
import { cloneRequestBody } from "../../utils/requestBody.js";
import { validateAgentRequestControls } from "../../utils/cursorProtobuf.js";

function normalizeContent(content, toolResult = false) {
  if (typeof content === "string" || content == null) return content;
  const parts = Array.isArray(content) ? content : [content];
  return parts.flatMap((part) => {
    if (part == null) return [];
    if (typeof part === "string") return [{ type: OPENAI_BLOCK.TEXT, text: part }];
    if (toolResult && part.type !== OPENAI_BLOCK.TEXT && !isExplicitToolMediaPart(part)) {
      return [{ type: OPENAI_BLOCK.TEXT, text: JSON.stringify(part) }];
    }
    return [normalizeMediaPart(part) || part];
  });
}

// Google-style image parts have no `type`. Give them one on the detached
// request before the tool bridge serializes untyped records as JSON.
function prepareToolImages(result, path) {
  const content = result.content;
  if (!content || typeof content !== "object") return;
  const parts = Array.isArray(content) ? content : [content];
  for (const [i, part] of parts.entries()) {
    if (part?.type || !(part?.inlineData || part?.inline_data || part?.fileData || part?.file_data)
        || !isExplicitToolMediaPart(part)) continue;
    const image = normalizeMediaPart(part);
    if (!image) {
      throw Object.assign(new Error("Cursor tool media must be a supported image."), {
        code: "unsupported_parameter", param: `${path}.content.${i}`,
      });
    }
    if (Array.isArray(content)) content[i] = image;
    else result.content = image;
  }
}

function convertMessages(messages) {
  for (const [index, message] of messages.entries()) {
    if (message?.role === ROLE.TOOL && message.content != null && typeof message.content !== "string") {
      // Match hybrid tool_result expansion: a list of application records is
      // one JSON value, not a sequence of separate text blocks.
      const path = `messages.${index}`;
      prepareToolImages(message, path);
      message.content = bridgeToolResult(message, path).content;
    } else if (message?.role === ROLE.USER && typeof message.content === "object") {
      const parts = Array.isArray(message.content) ? message.content : [message.content];
      for (const [position, part] of parts.entries()) {
        if (part?.type === CLAUDE_BLOCK.TOOL_RESULT) prepareToolImages(part, `messages.${index}.content.${position}`);
      }
    }
  }
  const result = [];
  for (const message of expandToolResultMessages(messages, true)) {
    message.content = normalizeContent(message.content, message.role === ROLE.TOOL);
    result.push(message);
  }
  return result;
}

export function openaiToCursorRequest(model, body, stream, credentials) {
  validateAgentRequestControls(body, model);
  const copied = cloneRequestBody(body);
  const messages = convertMessages(copied.messages || []);
  if (copied.system) messages.unshift({ role: ROLE.SYSTEM, content: normalizeContent(copied.system) });
  const { user, metadata, stream_options, system, ...rest } = copied;
  return { ...rest, messages };
}

register(FORMATS.OPENAI, FORMATS.CURSOR, openaiToCursorRequest, null);
