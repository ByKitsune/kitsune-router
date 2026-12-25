/** Convert chat messages to the lossless input consumed by Cursor AgentService. */
import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { ROLE, OPENAI_BLOCK } from "../schema/index.js";
import { isExplicitToolMediaPart, normalizeMediaPart } from "../concerns/multimodal.js";
import { expandToolResultMessages } from "../concerns/toolCall.js";
import { cloneRequestBody } from "../../utils/requestBody.js";
import { validateAgentRequestControls } from "../../utils/cursorProtobuf.js";

function normalizeContent(content, toolResult = false) {
  if (typeof content === "string" || content == null) return content;
  const parts = Array.isArray(content) ? content : [content];
  return parts.flatMap((part) => {
    if (part == null) return [];
    if (typeof part === "string") return [{ type: OPENAI_BLOCK.TEXT, text: part }];
    if (toolResult && part.type !== OPENAI_BLOCK.TEXT && (!isExplicitToolMediaPart(part)
        || !part.type && !part.inlineData && !part.inline_data && !part.fileData && !part.file_data)) {
      // Tool data may itself have "text" or "fileData" keys. Only an explicit
      // typed part belongs on the media path.
      return [{ type: OPENAI_BLOCK.TEXT, text: JSON.stringify(part) }];
    }
    return [normalizeMediaPart(part) || part];
  });
}

function convertMessages(messages) {
  const result = [];
  for (const message of expandToolResultMessages(messages, true)) {
    const tool = message.role === ROLE.TOOL;
    result.push({
      ...message,
      content: normalizeContent(message.content, tool),
      ...(tool && message.status === "error" ? { is_error: true } : {}),
    });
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
