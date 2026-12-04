import { CLAUDE_BLOCK, OPENAI_BLOCK, REASONING_DETAIL, RESPONSES_ITEM } from "../schema/index.js";
import { extractReasoningText } from "./reasoning.js";
import { splitToolCallId } from "./thoughtSignature.js";
import { normalizeMediaPart } from "./multimodal.js";
import { parseDataUri } from "./image.js";

function openAIImagesToGeminiParts(images) {
  const parts = [];
  for (const image of Array.isArray(images) ? images : []) {
    const normalized = normalizeMediaPart(image);
    const url = normalized?.image_url?.url;
    if (!url) continue;
    const thoughtSignature = image.extra_content?.google?.thought_signature;
    const signature = typeof thoughtSignature === "string" && thoughtSignature ? { thoughtSignature } : {};
    const parsed = parseDataUri(url);
    if (parsed?.mimeType.toLowerCase().startsWith("image/")) {
      parts.push({ inlineData: { mimeType: parsed.mimeType, data: parsed.base64 }, ...signature });
    } else if (/^https?:\/\//i.test(url)) {
      const mimeType = normalized.image_url.mime_type || normalized.image_url.mimeType;
      parts.push({ fileData: { fileUri: url, ...(mimeType ? { mimeType } : {}) }, ...signature });
    }
  }
  return parts;
}

const thoughtTypes = new Set([
  CLAUDE_BLOCK.THINKING, "thought", "reasoning", REASONING_DETAIL.TEXT, REASONING_DETAIL.SUMMARY,
  RESPONSES_ITEM.REASONING_TEXT, RESPONSES_ITEM.SUMMARY_TEXT,
]);

function typedThoughtText(part) {
  if (typeof part.thinking === "string" && part.thinking) return part.thinking;
  if (Array.isArray(part.thinking)) {
    const text = [];
    for (const fragment of part.thinking) {
      if (typeof fragment === "string") text.push(fragment);
      else if (fragment?.type === OPENAI_BLOCK.TEXT && typeof fragment.text === "string") text.push(fragment.text);
    }
    if (text.length) return text.join("");
  }
  const reasoning = extractReasoningText(part);
  if (reasoning) return reasoning;
  if (part.type === REASONING_DETAIL.SUMMARY && typeof part.summary === "string" && part.summary) return part.summary;
  return part.text;
}

export function openAIContentToGeminiParts(message) {
  const parts = [];
  const appendText = (text, thought = false) => {
    if (typeof text === "string" && text) parts.push(thought ? { thought: true, text } : { text });
  };
  appendText(extractReasoningText(message), true);
  for (const part of Array.isArray(message.content) ? message.content : [message.content]) {
    if (typeof part === "string") {
      appendText(part);
    } else if (thoughtTypes.has(part?.type)) {
      appendText(typedThoughtText(part), true);
    } else if (part?.type === RESPONSES_ITEM.REFUSAL) {
      appendText(typeof part.refusal === "string" && part.refusal ? part.refusal : part.text);
    } else if (part?.type == null || part.type === OPENAI_BLOCK.TEXT || part.type === RESPONSES_ITEM.OUTPUT_TEXT) {
      appendText(part?.text);
    } else if (part.type === OPENAI_BLOCK.IMAGE_URL || part.type === OPENAI_BLOCK.IMAGE || part.type === RESPONSES_ITEM.INPUT_IMAGE) {
      parts.push(...openAIImagesToGeminiParts([part]));
    }
  }
  appendText(message.refusal);
  parts.push(...openAIImagesToGeminiParts(message.images));
  return parts;
}

export function openAIToolCallToGeminiPart(call, toolNameMap = null) {
  const fn = call.function || {};
  let args = fn.arguments || {};
  if (typeof args === "string") {
    try { args = JSON.parse(args); } catch { args = {}; }
  }
  const { rawId, thoughtSignature } = splitToolCallId(call.id);
  const id = thoughtSignature ? rawId : call.id;
  return { functionCall: { ...(id ? { id } : {}),
    name: toolNameMap?.get(fn.name) || fn.name || call.name || "", args },
    ...(thoughtSignature ? { thoughtSignature } : {}) };
}
