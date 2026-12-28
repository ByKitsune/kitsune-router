import { CLAUDE_BLOCK, GEMINI_ROLE, OPENAI_BLOCK, REASONING_DETAIL, RESPONSES_ITEM } from "../schema/index.js";
import { FORMATS } from "../formats.js";
import { fromOpenAIFinish } from "./finishReason.js";
import { extractReasoningText } from "./reasoning.js";
import { splitToolCallId } from "./thoughtSignature.js";
import { normalizeMediaPart } from "./multimodal.js";
import { parseDataUri } from "./image.js";
import { googleThoughtSignature } from "./googleResponse.js";
import { malformedGeminiCall } from "./googleFunctionCalls.js";
import { parseChatToolInput } from "../../utils/chatToolCalls.js";

function openAIImagesToGeminiParts(images) {
  const parts = [];
  for (const image of Array.isArray(images) ? images : []) {
    const normalized = normalizeMediaPart(image);
    const url = normalized?.image_url?.url;
    if (!url) continue;
    const thoughtSignature = googleThoughtSignature(image);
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
  const appendText = (text, thought = false, part = null) => {
    if (typeof text !== "string" || !text) return;
    const thoughtSignature = googleThoughtSignature(part);
    parts.push({ ...(thought ? { thought: true } : {}), text, ...(thoughtSignature ? { thoughtSignature } : {}) });
  };
  appendText(extractReasoningText(message), true);
  for (const part of Array.isArray(message.content) ? message.content : [message.content]) {
    if (typeof part === "string") {
      appendText(part);
    } else if (thoughtTypes.has(part?.type)) {
      appendText(typedThoughtText(part), true, part);
    } else if (part?.type === RESPONSES_ITEM.REFUSAL) {
      appendText(typeof part.refusal === "string" && part.refusal ? part.refusal : part.text);
    } else if (part?.type == null || part.type === OPENAI_BLOCK.TEXT || part.type === RESPONSES_ITEM.OUTPUT_TEXT) {
      appendText(part?.text, false, part);
    } else if (part.type === OPENAI_BLOCK.IMAGE_URL || part.type === OPENAI_BLOCK.IMAGE || part.type === RESPONSES_ITEM.INPUT_IMAGE) {
      parts.push(...openAIImagesToGeminiParts([part]));
    }
  }
  appendText(message.refusal);
  parts.push(...openAIImagesToGeminiParts(message.images));
  return parts;
}

export function openAIToolCallToGeminiPart(call, toolNameMap = null) {
  if (!call || (call.id != null && typeof call.id !== "string") || (call.function && call.custom)) throw malformedGeminiCall();
  const fn = call.function || call.custom || call;
  const name = toolNameMap?.get(fn.name) || fn.name;
  const args = call.custom ? (typeof fn.input === "string" ? { input: fn.input } : null)
    : fn.arguments == null || fn.arguments === "" ? {} : parseChatToolInput(fn.arguments);
  if (!args || typeof name !== "string" || !name.trim()) throw malformedGeminiCall();
  const { rawId, thoughtSignature: encoded } = splitToolCallId(call.id);
  const id = encoded ? rawId : call.id;
  const supplied = googleThoughtSignature(call, true);
  if (encoded && supplied && encoded !== supplied) throw malformedGeminiCall();
  const thoughtSignature = encoded || supplied;
  return { functionCall: { ...(id ? { id } : {}), name, args }, ...(thoughtSignature ? { thoughtSignature } : {}) };
}

// An ordered Chat stream can resume visible text after opening a tool. Keep
// its position private until the complete, validated arguments are available.
export const GOOGLE_TOOL_POSITION = Symbol("googleToolPosition");

// A signature can arrive with a later fragment (including a name-less one).
// Keep exactly one on the owning collector entry, never on the next tool.
export function observeGoogleToolSignature(tool, call) {
  const signature = googleThoughtSignature(call, true);
  if (!signature) return 0;
  const saved = tool.extraContent?.google?.thought_signature;
  if (saved && saved !== signature) throw malformedGeminiCall();
  if (saved) return 0;
  tool.extraContent = { google: { thought_signature: signature } };
  return signature.length;
}

export function googleCandidate(index, parts, reason, orderedTools, toolNameMap) {
  if (orderedTools) {
    let next = 0;
    for (let i = 0; i < parts.length; i++) {
      if (parts[i] === GOOGLE_TOOL_POSITION) parts[i] = openAIToolCallToGeminiPart(orderedTools[next++], toolNameMap);
    }
    if (next !== orderedTools.length) throw malformedGeminiCall();
  }
  return { index, content: { role: GEMINI_ROLE.MODEL, parts },
    ...(reason ? { finishReason: fromOpenAIFinish(reason, FORMATS.GEMINI) } : {}) };
}
