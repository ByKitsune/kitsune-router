import { CLAUDE_BLOCK, OPENAI_BLOCK, RESPONSES_ITEM, DEFAULT_IMAGE_MIME } from "../schema/index.js";
import { encodeDataUri, parseDataUri } from "./image.js";
import { MAX_INLINE_TEXT_BYTES } from "../../config/mediaConfig.js";

const TOOL_MEDIA_TYPES = new Set([
  OPENAI_BLOCK.IMAGE_URL, CLAUDE_BLOCK.IMAGE, CLAUDE_BLOCK.DOCUMENT,
  OPENAI_BLOCK.FILE, RESPONSES_ITEM.INPUT_IMAGE, RESPONSES_ITEM.INPUT_FILE,
  OPENAI_BLOCK.INPUT_AUDIO, OPENAI_BLOCK.AUDIO_URL, OPENAI_BLOCK.INPUT_VIDEO, OPENAI_BLOCK.VIDEO_URL,
]);
const NATIVE_MEDIA_PART_KEYS = new Set([
  "inlineData", "inline_data", "fileData", "file_data", "thought", "thoughtSignature", "thought_signature",
]);

const GOOGLE_INLINE_TEXT = new WeakMap();
const MAX_INLINE_TEXT_BASE64 = 4 * Math.ceil(MAX_INLINE_TEXT_BYTES / 3);
const TEXTUAL_APPLICATION_MIME = new Set(["application/json", "application/xml", "application/yaml", "application/x-yaml"]);

export function isGoogleInlineTextPart(part) {
  const blob = part?.inlineData || part?.inline_data;
  const declared = blob?.mimeType ?? blob?.mime_type;
  if (typeof declared !== "string" || declared.length > 255) return false;
  const type = declared.split(";", 1)[0].trim().toLowerCase();
  return type.startsWith("text/") || TEXTUAL_APPLICATION_MIME.has(type)
    || /^application\/[a-z0-9.+_-]+\+(?:json|xml)$/.test(type);
}

export function googleInlineTextBlob(part) {
  return GOOGLE_INLINE_TEXT.get(part);
}

export function normalizeGoogleInlineText(part, param) {
  if (!isGoogleInlineTextPart(part)) return null;
  const blob = part.inlineData || part.inline_data;
  const mimeType = blob.mimeType ?? blob.mime_type;
  const reject = message => { throw Object.assign(new Error(message), { code: "unsupported_parameter", param }); };
  if (typeof blob.data !== "string" || blob.data.length > MAX_INLINE_TEXT_BASE64) {
    reject("Inline text requires Base64 data no larger than 1 MiB when decoded.");
  }
  const base64 = blob.data.replaceAll("-", "+").replaceAll("_", "/");
  const bytes = Buffer.from(base64, "base64");
  const canonical = bytes.toString("base64");
  if (base64 !== canonical && base64 !== canonical.replace(/=+$/, "")) {
    reject("Inline text contains invalid Base64 data.");
  }
  if (bytes.length > MAX_INLINE_TEXT_BYTES) reject("An inline text attachment may contain at most 1 MiB.");

  const parameters = mimeType.split(";").slice(1).map(value => value.trim());
  const charsets = parameters.filter(value => /^charset\b/i.test(value));
  const declaration = charsets[0]?.match(/^charset\s*=\s*(?:"([^";]+)"|([^\s";]+))$/i);
  if (charsets.length > 1 || (charsets.length && !declaration)) reject("Inline text requires a valid UTF-8 charset declaration.");
  const label = declaration?.[1] || declaration?.[2] || "utf-8";
  let decoder;
  try { decoder = new TextDecoder(label, { fatal: true, ignoreBOM: true }); } catch { /* Invalid charset */ }
  if (decoder?.encoding !== "utf-8") reject("Only UTF-8 inline text can be translated on this route.");
  let text;
  try { text = decoder.decode(bytes); } catch { reject("Inline text contains invalid UTF-8 data."); }
  const signature = part.thoughtSignature ?? part.thought_signature;
  const block = { type: OPENAI_BLOCK.TEXT, text,
    ...(typeof signature === "string" ? { extra_content: { google: { thought_signature: signature } } } : {}) };
  // The pivot exposes only plain text to other protocols. A Google-shaped
  // destination can restore the original MIME association and exact bytes.
  GOOGLE_INLINE_TEXT.set(block, { mimeType, data: blob.data });
  return block;
}

// Legacy Gemini Struct arrays also hold ordinary application records.
export function isExplicitToolMediaPart(part) {
  return Boolean(part && typeof part === "object" && !Array.isArray(part) &&
    (TOOL_MEDIA_TYPES.has(part.type) || (!part.type && Object.keys(part).every(key => NATIVE_MEDIA_PART_KEYS.has(key)))));
}

// Normalize recognized media only. Ordinary tool JSON is not inspected as media.
export function normalizeMediaPart(part) {
  if (!part || typeof part !== "object") return null;
  const type = part.type;
  if (type === OPENAI_BLOCK.IMAGE_URL || type === RESPONSES_ITEM.INPUT_IMAGE) {
    const source = part.image_url;
    const url = typeof source === "string" ? source : source?.url;
    if (typeof url !== "string" || !url) return null;
    if (type === OPENAI_BLOCK.IMAGE_URL && source && typeof source === "object" && !part.detail) return part;
    const { detail, ...rest } = part;
    return {
      ...rest,
      type: OPENAI_BLOCK.IMAGE_URL,
      image_url: { ...(typeof source === "object" ? source : {}), url, ...(detail ? { detail } : {}) },
    };
  }
  if (type === CLAUDE_BLOCK.IMAGE) {
    const source = part.source;
    if (source?.type === "url" && source.url) {
      return { type: OPENAI_BLOCK.IMAGE_URL, image_url: { url: source.url } };
    }
    const data = source?.type === "base64" ? source.data : part.data;
    if (typeof data === "string" && data) {
      return { type: OPENAI_BLOCK.IMAGE_URL, image_url: { url: encodeDataUri(source?.media_type || part.mimeType || part.mime_type || DEFAULT_IMAGE_MIME, data) } };
    }
  }
  const inline = part.inlineData || part.inline_data;
  if (inline && typeof inline.data === "string") {
    const mime = inline.mimeType || inline.mime_type;
    if (typeof mime === "string" && mime.toLowerCase().startsWith("image/")) {
      return { type: OPENAI_BLOCK.IMAGE_URL, image_url: { url: encodeDataUri(mime, inline.data) } };
    }
  }
  const remote = part.fileData || part.file_data;
  if (remote) {
    const mime = remote.mimeType || remote.mime_type;
    const url = remote.fileUri || remote.file_uri;
    if (typeof mime === "string" && mime.toLowerCase().startsWith("image/") && typeof url === "string") {
      return { type: OPENAI_BLOCK.IMAGE_URL, image_url: { url, mime_type: mime } };
    }
  }
  if (type === OPENAI_BLOCK.FILE || type === RESPONSES_ITEM.INPUT_FILE || type === CLAUDE_BLOCK.DOCUMENT) {
    const file = part.file || part;
    const data = file.file_data || (part.source?.type === "base64" && encodeDataUri(part.source.media_type, part.source.data));
    if (typeof data === "string" && data) {
      const parsed = parseDataUri(data);
      if (parsed?.mimeType.toLowerCase().startsWith("image/")) {
        return { type: OPENAI_BLOCK.IMAGE_URL, image_url: { url: data } };
      }
      return { type: OPENAI_BLOCK.FILE, file: { file_data: data, ...(file.filename ? { filename: file.filename } : {}) } };
    }
    if (file.file_id) return { type: OPENAI_BLOCK.FILE, file: { file_id: file.file_id } };
  }
  return null;
}

// Binary blocks belong to the vision channel, never to a JSON/text fallback.
export function splitToolResultContent(content) {
  const text = [];
  const media = [];
  for (const part of Array.isArray(content) ? content : [content]) {
    if (part == null) continue;
    if (typeof part === "string") {
      text.push(part);
      continue;
    }
    const normalized = normalizeMediaPart(part);
    if (normalized) {
      media.push(normalized);
    } else if (typeof part.text === "string") {
      text.push(part.text);
    } else if ([OPENAI_BLOCK.IMAGE_URL, CLAUDE_BLOCK.IMAGE, CLAUDE_BLOCK.DOCUMENT, OPENAI_BLOCK.FILE, RESPONSES_ITEM.INPUT_IMAGE, RESPONSES_ITEM.INPUT_FILE].includes(part.type)) {
      text.push(`[${part.type} block unavailable]`);
    } else {
      text.push(JSON.stringify(part));
    }
  }
  return { text: text.join("\n"), media };
}
