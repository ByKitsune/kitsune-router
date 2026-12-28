import { ROLE, CLAUDE_BLOCK, OPENAI_BLOCK, RESPONSES_ITEM } from "../schema/index.js";
import { normalizeMediaPart, isExplicitToolMediaPart, isGoogleInlineTextPart } from "./multimodal.js";
import { FORMATS } from "../formats.js";
import { encodeDataUri, parseDataUri } from "./image.js";
import { isGpt63AstraModel } from "../../config/models.js";
import { stripThinkingSuffix } from "./thinkingUnified.js";
import { isOpenAICompatible, resolveOpenAICompatibleApiType } from "../../services/provider.js";
import { normalizeProviderNodeBaseUrl } from "../../utils/providerNodeUrl.js";

// Only protocol content containers are traversed. Tool arguments, JSON results,
// annotations and strings are data, even when they look like media blocks.
export function visitRequestMedia(body, visit) {
  const parts = (content, path, struct = false, toolResult = false, message = null) => {
    if (!Array.isArray(content)) {
      if (content && typeof content === "object") parts([content], path, struct, toolResult);
      return;
    }
    for (const [index, part] of content.entries()) {
      if (!part || typeof part !== "object" || (struct && !isExplicitToolMediaPart(part))) continue;
      const location = `${path}.${index}`;
      visit(part, location, toolResult, message);
      if (part.type === CLAUDE_BLOCK.TOOL_RESULT) parts(part.content, `${location}.content`, false, true);
      if (part.type === RESPONSES_ITEM.FUNCTION_CALL_OUTPUT || part.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT) {
        parts(part.output, `${location}.output`, false, true);
      }
      const result = part.functionResponse;
      if (result) {
        parts(result.parts, `${location}.functionResponse.parts`, false, true);
        if (Array.isArray(result.response)) parts(result.response, `${location}.functionResponse.response`, true, true);
        else for (const key of ["parts", "content", "result", "output"]) {
          if (Array.isArray(result.response?.[key])) parts(result.response[key], `${location}.functionResponse.response.${key}`, true, true);
        }
      }
    }
  };
  for (const key of ["messages", "input"]) {
    if (!Array.isArray(body?.[key])) continue;
    for (const [index, message] of body[key].entries()) {
      parts(message?.content, `${key}.${index}.content`, false, message?.role === ROLE.TOOL, message);
      if (message?.type === RESPONSES_ITEM.FUNCTION_CALL_OUTPUT || message?.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT) {
        parts(message.output, `${key}.${index}.output`, false, true);
      }
    }
  }
  const request = body?.request || body;
  if (Array.isArray(request?.contents)) {
    for (const [index, content] of request.contents.entries()) {
      parts(content?.parts, `${body?.request ? "request." : ""}contents.${index}.parts`);
    }
  }
}

// Refuse before capability stripping or format conversion can replace an
// unsupported document with prose. Literal tool JSON is never traversed.
export function rejectUnsupportedDocuments(body, capabilities) {
  let hasDocuments = false;
  visitRequestMedia(body, (part, path) => {
    const fileType = [OPENAI_BLOCK.FILE, CLAUDE_BLOCK.DOCUMENT, RESPONSES_ITEM.INPUT_FILE].includes(part.type);
    const native = part.inlineData || part.inline_data || part.fileData || part.file_data;
    const mime = native?.mimeType || native?.mime_type;
    if (!fileType && !(typeof mime === "string" && mime.toLowerCase() === "application/pdf")) return;
    // Some clients carry an actual image in a generic file block. It belongs
    // to the image admission policy, not the document capability.
    if (normalizeMediaPart(part)?.type === OPENAI_BLOCK.IMAGE_URL) return;
    hasDocuments = true;
    if (capabilities?.pdf !== false) return;
    const error = new Error("This route does not support PDF or document input. Select a document-capable route or send extracted text instead; the request was not sent upstream.");
    error.code = "unsupported_parameter";
    error.param = path;
    throw error;
  });
  return hasDocuments;
}

export function rejectClaudeAudio(body) {
  visitRequestMedia(body, (part, path) => {
    const native = part.inlineData || part.inline_data || part.fileData || part.file_data;
    const mime = native?.mimeType || native?.mime_type;
    const audio = part.type === OPENAI_BLOCK.INPUT_AUDIO || part.type === OPENAI_BLOCK.AUDIO_URL;
    if (!audio && !(typeof mime === "string" && mime.toLowerCase().startsWith("audio/"))) return;
    const error = new Error("unsupported_parameter: This destination's Messages wire has no supported audio input block; use an audio-capable destination or transcribe the audio first.");
    error.code = "unsupported_parameter";
    error.param = audio ? `${path}.${part.type}` : path;
    throw error;
  });
}

// This is a wire-shape check, not a grant or a change of destination. For a
// compatible node inspect the configured endpoint, never a field in the prompt.
const publicAudioBase = /^https:\/\/(?:(?:us|eu|au|ca|in|jp|sg|kr|ae|gb)\.)?api\.openai\.com\/v1$/;

export function isResponsesAudioRoute(provider, model, credentials) {
  if (!isGpt63AstraModel(stripThinkingSuffix(model))) return false;
  if (provider === "codex" || provider === "cx") return true;
  if (provider !== "openai" && !isOpenAICompatible(provider)) return false;
  const runtime = credentials?.runtimeTransport;
  if (runtime?.baseUrl) {
    return runtime.format === FORMATS.OPENAI_RESPONSES && !runtime.urlSuffix &&
      runtime.baseUrl.endsWith("/responses") && publicAudioBase.test(runtime.baseUrl.slice(0, -"/responses".length));
  }
  const base = credentials?.providerSpecificData?.baseUrl;
  if (provider === "openai" && base == null) return true;
  if (provider !== "openai" && resolveOpenAICompatibleApiType(provider, credentials) !== "responses") return false;
  return publicAudioBase.test(normalizeProviderNodeBaseUrl(base, "/responses"));
}

function isBase64Data(data) {
  return typeof data === "string" && data.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(data);
}

// A raw Responses attachment has no MIME header. Only recognize the PDF
// signature itself, never a filename or arbitrary tool-result JSON.
export function responsesFileData(part) {
  const data = part?.file_data;
  return part?.type === RESPONSES_ITEM.INPUT_FILE && typeof data === "string" &&
    data.startsWith("JVBERi0") && isBase64Data(data) ? encodeDataUri("application/pdf", data) : data;
}

// Only this Chat shape has an evidenced Responses mapping. In particular a URL,
// file ID or malformed payload must not be silently replaced by another field.
export function isInlineChatWav(part) {
  const audio = part?.input_audio;
  return part?.type === OPENAI_BLOCK.INPUT_AUDIO && audio?.format === "wav"
    && Object.keys(part).every(key => key === "type" || key === "input_audio")
    && Object.keys(audio).every(key => key === "data" || key === "format")
    && isBase64Data(audio.data);
}

export function rejectUnsupportedTranslationMedia(body, sourceFormat, targetFormat, provider, model, capabilities, credentials) {
  const google = [FORMATS.GEMINI, FORMATS.GEMINI_CLI, FORMATS.VERTEX, FORMATS.ANTIGRAVITY];
  const responses = [FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI_RESPONSE, FORMATS.CODEX];
  const codex = (provider === "codex" || provider === "cx") && responses.includes(targetFormat);
  const nativeCodex = codex && responses.includes(sourceFormat);
  if (!nativeCodex && sourceFormat === targetFormat && targetFormat !== FORMATS.OPENAI) return;
  visitRequestMedia(body, (part, path, toolResult, message) => {
    if (!toolResult && sourceFormat !== FORMATS.VERTEX && google.includes(sourceFormat) && isGoogleInlineTextPart(part)) return;
    const native = part.inlineData || part.inline_data || part.fileData || part.file_data;
    const mime = native?.mimeType || native?.mime_type;
    let unsupported = typeof mime === "string" && !mime.toLowerCase().startsWith("image/") && google.includes(sourceFormat);
    const audio = [OPENAI_BLOCK.INPUT_AUDIO, OPENAI_BLOCK.AUDIO_URL].includes(part.type);
    const video = [OPENAI_BLOCK.INPUT_VIDEO, OPENAI_BLOCK.VIDEO_URL].includes(part.type);
    if (nativeCodex && !video && !(audio && capabilities?.audioInput === false)) return;
    if ((audio || video) && (targetFormat === FORMATS.CLAUDE || responses.includes(targetFormat))) {
      unsupported = !(responses.includes(targetFormat) && sourceFormat === FORMATS.OPENAI && !Object.hasOwn(body, "input")
        && message?.role === ROLE.USER && capabilities?.audioInput !== false
        && isResponsesAudioRoute(provider, model, credentials) && isInlineChatWav(part));
    }
    if ((audio || video) && toolResult) unsupported = true;
    // Single typed results and handoffs don't pass through the array filter.
    if (responses.includes(sourceFormat) && capabilities?.vision === false &&
        normalizeMediaPart(part)?.type === OPENAI_BLOCK.IMAGE_URL) unsupported = true;
    if ((google.includes(targetFormat) || targetFormat === FORMATS.CLAUDE) && (part.file?.file_id || (part.type === RESPONSES_ITEM.INPUT_FILE && part.file_id))) unsupported = true;
    if (targetFormat === FORMATS.CLAUDE && [OPENAI_BLOCK.FILE, RESPONSES_ITEM.INPUT_FILE].includes(part.type)) {
      const file = part.file || part;
      const parsed = parseDataUri(sourceFormat === FORMATS.OPENAI_RESPONSES ? responsesFileData(file) : file.file_data);
      if (!parsed || (parsed.mimeType !== "application/pdf" && !parsed.mimeType.toLowerCase().startsWith("image/"))) unsupported = true;
    }
    if (targetFormat === FORMATS.GEMINI && audio && part.type === OPENAI_BLOCK.AUDIO_URL && !parseDataUri(part.audio_url?.url)) unsupported = true;
    if (targetFormat === FORMATS.OPENAI && native && !normalizeMediaPart(part)) unsupported = true;
    if (!unsupported) return;
    const error = new Error("unsupported_parameter: This media input has no supported lossless mapping on the selected protocol route; use its native endpoint or supply a supported typed image/document. No media bytes were converted to prose or discarded.");
    error.code = "unsupported_parameter";
    error.param = path;
    throw error;
  });
}

export function rejectUnresolvedKiroImages(body) {
  visitRequestMedia(body, (part, path) => {
    const media = normalizeMediaPart(part);
    const url = media?.type === OPENAI_BLOCK.IMAGE_URL && media.image_url?.url;
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return;
    const error = new Error("unsupported_parameter: This destination requires inline image bytes; the remote image could not be safely fetched. Supply a supported base64 image instead.");
    error.code = "unsupported_parameter";
    error.param = `${path}.${part.source ? "source.url" : "image_url"}`;
    throw error;
  });
}
