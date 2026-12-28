import { IMAGE_BASE64_PATTERN, MAX_IMAGE_RESPONSE_BYTES } from "../../config/mediaConfig.js";
import { detectImageMime } from "../../translator/concerns/image.js";

export function missingImage() {
  return Object.assign(new Error("Image provider did not return a completed image"), { code: "image_not_returned" });
}

// JSON clients do not need a second, fully decoded copy. Check the alphabet,
// padding (including unused bits) and the same signatures as the binary path.
export function imageResultMime(value, allowSvg = false) {
  if (typeof value !== "string" || !value || value.length % 4 || value.length > 4 * Math.ceil(MAX_IMAGE_RESPONSE_BYTES / 3) ||
      !IMAGE_BASE64_PATTERN.test(value) || Buffer.byteLength(value, "base64") > MAX_IMAGE_RESPONSE_BYTES ||
      (value.endsWith("=") && Buffer.from(value.slice(-4), "base64").toString("base64") !== value.slice(-4))) return null;
  const prefix = Buffer.from(value.slice(0, 16), "base64");
  const mime = prefix.length >= 12 && detectImageMime(prefix);
  if (mime) return mime;
  // Vector results remain encoded data in JSON, never an inline SVG response.
  if (allowSvg && /^\s*(?:<\?xml\s[^>]*>\s*)?<svg(?:\s|\/?>)/i.test(Buffer.from(value.slice(0, 1024), "base64").toString("utf8"))) {
    return "image/svg+xml";
  }
  return null;
}

function validUrl(value) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value) || /[\s\\]/.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password && !!url.hostname;
  } catch { return false; }
}

export function failedImageState(value) {
  return value?.success === false || value?.error != null ||
    ["error", "response.failed", "response.incomplete", "response.cancelled", "response.canceled"].includes(value?.type) ||
    (Array.isArray(value?.errors) && value.errors.length > 0) ||
    (typeof value?.status === "string" && /^(?:failed|failure|error|cancelled|canceled|incomplete|pending|queued|processing|running|in_progress|generating)$/i.test(value.status));
}

// Distinct native generation IDs can legitimately carry the same bytes. A
// repeated ID, or a repeated item without an identity, is not another result.
export function validateImageResult(value, { native = false, allowSvg = false, responseFormat } = {}) {
  if (failedImageState(value) || failedImageState(value?.response) || !Array.isArray(value?.data) || !value.data.length ||
      ((native || value.created != null) && (!Number.isSafeInteger(value.created) || value.created < 0))) throw missingImage();
  const seen = value.data.length > 1 ? new Map() : null;
  const ids = seen && new Set();
  let mime;
  for (const item of value.data) {
    if (!item || failedImageState(item)) throw missingImage();
    const id = item.generation_id;
    if (id != null && (typeof id !== "string" || !id.trim() || ids?.has(id))) throw missingImage();
    if (item.b64_json != null) {
      mime = imageResultMime(item.b64_json, allowSvg);
      if (!mime || item.url != null || responseFormat === "url") throw missingImage();
    } else if (native || responseFormat === "b64_json" || !validUrl(item.url)) throw missingImage();
    if (seen) {
      const key = item.b64_json ?? item.url;
      if (seen.has(key) && (!id || !seen.get(key))) throw missingImage();
      if (id) ids.add(id);
      seen.set(key, id);
    }
  }
  return mime;
}

// Google can return an internal draft raster in a thought before the final
// answer. Neither that draft nor audio/video inline data is a generated image.
export function googleImageData(parts) {
  const images = [];
  for (const part of parts) {
    if (!part || part.thought === true) continue;
    const image = part.inlineData ?? part.inline_data;
    if (!image) continue;
    const mime = image.mimeType ?? image.mime_type;
    if (mime != null && (typeof mime !== "string" || !/^image\//i.test(mime))) continue;
    images.push({ b64_json: image.data });
  }
  return images;
}
