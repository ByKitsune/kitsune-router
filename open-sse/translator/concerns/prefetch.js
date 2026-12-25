// Pre-fetch remote image URLs into base64 BEFORE translation, for target
// formats whose upstream providers cannot fetch remote URLs themselves
// (they require inline base64). Runs on the source-format body.
import { FORMATS, isGoogleFormat } from "../formats.js";
import { IMAGE_PREFETCH_FAILURE } from "../../config/errorConfig.js";
import { IMAGE_REFERENCE_CONCURRENCY, MAX_IMAGE_REFERENCES, MAX_IMAGE_REFERENCE_BYTES, MAX_IMAGE_BYTES } from "../../config/mediaConfig.js";
import { PUBLIC_API_ORIGINS } from "../../config/clientVersions.js";
import { fetchImageAsBase64, parseDataUri } from "./image.js";
import { CLAUDE_BLOCK, OPENAI_BLOCK, RESPONSES_ITEM } from "../schema/index.js";
import { visitRequestMedia } from "./requestMedia.js";

// Targets that require inline base64 images (cannot accept remote URLs).
const TARGETS_NEED_BASE64 = new Set([
  FORMATS.CLAUDE,
  FORMATS.CODEX,
  FORMATS.GEMINI, FORMATS.GEMINI_CLI, FORMATS.VERTEX,
  FORMATS.ANTIGRAVITY, FORMATS.OLLAMA, FORMATS.KIRO,
]);

function imageUrl(part, nativeGemini) {
  if (part.type === OPENAI_BLOCK.IMAGE_URL || part.type === RESPONSES_ITEM.INPUT_IMAGE) {
    return typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
  }
  if (part.type === CLAUDE_BLOCK.IMAGE) return part.source?.type === "url" ? part.source.url : null;
  const file = part.fileData || part.file_data;
  const mime = file?.mimeType || file?.mime_type;
  if (typeof mime !== "string" || !mime.toLowerCase().startsWith("image/")) return null;
  const uri = file.fileUri || file.file_uri;
  // A native Gemini Files API reference is an authenticated resource name,
  // not an image to download anonymously (or with the provider's credential).
  if (nativeGemini && typeof uri === "string" && uri.startsWith(PUBLIC_API_ORIGINS.gemini) &&
      /^\/v1(?:beta)?\/files\/[a-z0-9-]+$/.test(uri.slice(PUBLIC_API_ORIGINS.gemini.length))) return null;
  return uri;
}

function inlineImage(part, { url, mimeType, base64 }, canonicalChat) {
  if (canonicalChat) {
    // These direct Chat serializers expect image_url.url, even when a client
    // embeds a Responses, Claude or Google image inside a Chat message.
    if (part.type === CLAUDE_BLOCK.IMAGE) delete part.source;
    else if (part.fileData || part.file_data) {
      delete part.fileData;
      delete part.file_data;
    }
    part.type = OPENAI_BLOCK.IMAGE_URL;
    part.image_url = typeof part.image_url === "object" ? { ...part.image_url, url } : { url };
  } else if (part.type === OPENAI_BLOCK.IMAGE_URL || part.type === RESPONSES_ITEM.INPUT_IMAGE) {
    part.image_url = typeof part.image_url === "string" ? url : { ...part.image_url, url };
  } else if (part.type === CLAUDE_BLOCK.IMAGE) {
    part.source = { type: "base64", media_type: mimeType, data: base64 };
  } else {
    delete part.fileData;
    delete part.file_data;
    part.inlineData = { mimeType, data: base64 };
  }
}

function imageParam(part, path) {
  if (part.type === OPENAI_BLOCK.IMAGE_URL || part.type === RESPONSES_ITEM.INPUT_IMAGE) return `${path}.image_url`;
  if (part.type === CLAUDE_BLOCK.IMAGE) return `${path}.source.url`;
  const file = part.fileData ? "fileData" : "file_data";
  return `${path}.${file}.${part[file].fileUri ? "fileUri" : "file_uri"}`;
}

function prefetchFailure(param) {
  return Object.assign(new Error(IMAGE_PREFETCH_FAILURE.message), { code: IMAGE_PREFETCH_FAILURE.code, param });
}

/**
 * Replace remote image URLs with base64 data when the target needs inline data.
 * No-op when the target accepts remote URLs or the body has no remote images.
 * With required:true an unsafe or unavailable conversion rejects the whole
 * batch. Caller cancellation always leaves the attempt-local body untouched.
 * @returns {Promise<number>} count of occurrences converted
 */
export async function prefetchRemoteImages(body, sourceFormat, targetFormat, options = {}) {
  if (!TARGETS_NEED_BASE64.has(targetFormat)) return 0;
  return inlineRemoteImages(body, sourceFormat, targetFormat, options);
}

// Native transports such as Cursor must check their egress policy before
// fetching external assets. They call this on an admitted private snapshot.
export async function inlineRemoteImages(body, sourceFormat, targetFormat, options = {}) {
  const { signal: caller, required, timeoutMs, maxBytes = MAX_IMAGE_BYTES } = options;
  if (!body || caller?.aborted) return 0;

  const nativeGemini = sourceFormat === FORMATS.GEMINI && targetFormat === FORMATS.GEMINI;
  let occurrences = 0;
  let jobs;
  visitRequestMedia(body, (part, path) => {
    const raw = imageUrl(part, nativeGemini);
    if (typeof raw !== "string" || !/^\s*https?:\/\//i.test(raw)) return;
    const url = raw.trim();
    if (++occurrences > MAX_IMAGE_REFERENCES) {
      if (required) throw prefetchFailure(imageParam(part, path));
      return;
    }
    jobs ??= new Map();
    let job = jobs.get(url);
    if (!job) jobs.set(url, job = { url, param: imageParam(part, path), parts: [] });
    job.parts.push(part);
  });
  if (!jobs || occurrences > MAX_IMAGE_REFERENCES) return 0;

  const stop = required ? new AbortController() : null;
  const signal = stop ? (caller ? AbortSignal.any([caller, stop.signal]) : stop.signal) : caller;
  const queue = jobs.values();
  let remaining = MAX_IMAGE_REFERENCE_BYTES;
  async function download() {
    while (!signal?.aborted) {
      const job = queue.next().value;
      if (!job) return;
      // Even one download can expand into many copies when the request is
      // serialized. Limit that read up front, then recheck after sibling reads.
      const limit = Math.min(maxBytes, MAX_IMAGE_BYTES, Math.floor(remaining / job.parts.length));
      const fetched = limit > 0 && await fetchImageAsBase64(job.url, { signal, timeoutMs, maxBytes: limit });
      if (signal?.aborted) return;
      const data = fetched && parseDataUri(fetched.url);
      const bytes = data && Buffer.byteLength(data.base64, "base64") * job.parts.length;
      if (!bytes || bytes > remaining) {
        stop?.abort(prefetchFailure(job.param));
        continue;
      }
      remaining -= bytes;
      job.image = { url: fetched.url, ...data };
    }
  }
  await Promise.all(Array.from({ length: Math.min(IMAGE_REFERENCE_CONCURRENCY, jobs.size) }, download));
  if (caller?.aborted) return 0;
  stop?.signal.throwIfAborted();

  // No mutation before all workers have settled. A failed required conversion
  // cannot leak earlier successes into a later provider/account attempt.
  const canonicalChat = sourceFormat === FORMATS.OPENAI && (isGoogleFormat(targetFormat) || targetFormat === FORMATS.OLLAMA);
  let converted = 0;
  for (const job of jobs.values()) {
    if (!job.image) continue;
    for (const part of job.parts) inlineImage(part, job.image, canonicalChat);
    converted += job.parts.length;
  }
  return converted;
}
