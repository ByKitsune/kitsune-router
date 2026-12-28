// PXPIPE: render bulky Claude-format context as dense PNGs via pxpipe-proxy's
// library API (transformAnthropicMessages). Fail-open like every token saver:
// any error/timeout returns { body: null, summary } and leaves the request untouched.
import { isDeepStrictEqual } from "node:util";
import { IMAGE_BASE64_PATTERN, MAX_IMAGE_BYTES, MAX_IMAGE_RESPONSE_BYTES } from "../config/mediaConfig.js";
import { detectImageMime } from "../translator/concerns/image.js";
import { FORMATS } from "../translator/formats.js";
import { CLAUDE_BLOCK, ROLE } from "../translator/schema/index.js";
import { MIN_COMPRESS_SIZE } from "./constants.js";
import { opaque, protectedText } from "./textTargets.js";

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MIN_CHARS = 25000;
// pxpipe's own profitability gate assumes ~4 chars/token; reuse it for the
// estimated before/after numbers surfaced in stats (marked "estimated" in UI).
const EST_CHARS_PER_TOKEN = 4;

function plainText(part) {
  if (typeof part === "string") return part;
  if (part?.type !== CLAUDE_BLOCK.TEXT || typeof part.text !== "string") return null;
  // Signed/cited text and caller-owned cache breakpoints are anchors, not
  // text that can be removed or moved to a neighbouring image.
  return Object.keys(part).every(key => key === "type" || key === "text") ? part.text : null;
}

function renderableResult(block) {
  return block?.type === CLAUDE_BLOCK.TOOL_RESULT && typeof block.tool_use_id === "string" && block.tool_use_id.trim()
    && !opaque(block) && !protectedText(block.content)
    && (!Array.isArray(block.content) || !block.content.some(part => opaque(part) || protectedText(plainText(part))));
}

function renderableText(part) {
  const text = plainText(part);
  return text && text.length >= MIN_COMPRESS_SIZE && text.trim() && !protectedText(text) ? text : null;
}

function eligibleChars(content, nested = false) {
  if (typeof content === "string") return renderableText(content)?.length ?? 0;
  if (!Array.isArray(content)) return 0;
  let chars = 0;
  for (const part of content) {
    if (!nested && renderableResult(part)) chars += eligibleChars(part.content, true);
    else chars += renderableText(part)?.length ?? 0;
  }
  return chars;
}

function sameEnvelope(source, target) {
  if (!target || typeof target !== "object" || Array.isArray(target)) return false;
  for (const key of Object.keys(source)) {
    if (key !== "content" && !isDeepStrictEqual(source[key], target[key])) return false;
  }
  return Object.keys(target).every(key => Object.hasOwn(source, key));
}

// The library renders local PNGs, not URLs. Inspect the fixed-size PNG header
// and count binary bytes without decoding or copying the entire image.
function countImage(part, totals) {
  const { source } = part;
  if (source?.type !== "base64" || source.media_type !== "image/png"
    || Object.keys(source).some(key => key !== "type" && key !== "media_type" && key !== "data")
    || Object.keys(part).some(key => key !== "type" && key !== "source" && key !== "cache_control")) return false;
  const data = source.data;
  if (typeof data !== "string" || data.length % 4 || data.length < 76 || data.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3)
    || !IMAGE_BASE64_PATTERN.test(data)) return false;
  const bytes = data.length / 4 * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
  const header = Buffer.from(data.slice(0, 32), "base64");
  const tail = Buffer.from(data.slice(-16), "base64");
  if (bytes > MAX_IMAGE_BYTES || detectImageMime(header) !== "image/png" || header.toString("ascii", 12, 16) !== "IHDR"
    || tail.toString("hex", tail.length - 8) !== "49454e44ae426082") return false;
  const pixels = header.readUInt32BE(16) * header.readUInt32BE(20);
  if (!Number.isSafeInteger(pixels) || !pixels) return false;
  totals.imageCount++;
  totals.imageBytes += bytes;
  totals.imageTokens += Math.max(1, Math.round(pixels / 750));
  return true;
}

// Match immutable blocks in order. Only a contiguous run of bulky plain text
// may become text + PNGs, in that same run. An image elsewhere in the request
// cannot justify dropping a separate instruction, tool reply or failure trace.
function preservesBlocks(source, target, totals, nested = false) {
  if (isDeepStrictEqual(source, target)) return true;
  const original = typeof source === "string" ? [source] : source;
  if (!Array.isArray(original) || !Array.isArray(target)) return false;
  let position = 0;
  for (let i = 0; i < original.length;) {
    const part = original[i];
    const next = target[position];
    if (isDeepStrictEqual(part, next)) {
      position++;
      i++;
      continue;
    }
    if (!nested && renderableResult(part) && sameEnvelope(part, next)
      && preservesBlocks(part.content, next.content, totals, true)) {
      position++;
      i++;
      continue;
    }
    if (!renderableText(part)) return false;
    let before = 0;
    let after = 0;
    while (i < original.length) {
      const text = renderableText(original[i]);
      if (!text) break;
      before += text.length;
      i++;
    }
    const previousCount = totals.imageCount;
    while (position < target.length) {
      const replacement = target[position];
      if (i < original.length && isDeepStrictEqual(replacement, original[i])) break;
      if (replacement?.type === CLAUDE_BLOCK.IMAGE) {
        if (!countImage(replacement, totals)) return false;
      } else {
        const text = plainText(replacement);
        if (typeof replacement === "string" || !text?.trim() || !text.isWellFormed() || protectedText(text)) break;
        after += text.length;
      }
      position++;
    }
    if (totals.imageCount === previousCount || after >= before) return false;
    totals.imagedChars += before - after;
  }
  return position === target.length;
}

function measureTransform(body, candidate) {
  if (!Array.isArray(candidate?.messages) || candidate.messages.length !== body.messages.length
    || (candidate.system !== undefined && !isDeepStrictEqual(body.system, candidate.system))) return null;
  const totals = { imageCount: 0, imageBytes: 0, imageTokens: 0, imagedChars: 0 };
  for (let i = 0; i < body.messages.length; i++) {
    const source = body.messages[i];
    const target = candidate.messages[i];
    if (source?.role !== ROLE.USER || opaque(source)) {
      if (!isDeepStrictEqual(source, target)) return null;
    } else if (!sameEnvelope(source, target) || !preservesBlocks(source.content, target.content, totals)) return null;
  }
  return totals;
}

function estTokens(chars) {
  return Math.round(chars / EST_CHARS_PER_TOKEN);
}

function skipped(reason, extra = {}) {
  return { body: null, summary: { applied: false, reason, ...extra } };
}

// Transform a Claude-format request body through pxpipe. Returns
// { body: <new body object> | null, summary } — body is null when nothing changed.
// opts.transform is injected by the host (src side) so open-sse stays free of
// filesystem/install concerns and remains usable standalone.
export async function compressWithPxpipe(body, { enabled, format, model, minChars, timeoutMs, transform, signal } = {}) {
  if (!enabled) return skipped("disabled");
  if (typeof transform !== "function") return skipped("not_installed");
  if (!body) return skipped("missing_body");
  if (format !== FORMATS.CLAUDE) return skipped("unsupported_format", { detail: format });

  if (signal?.aborted) return skipped("cancelled");
  const startedAt = performance.now();
  const duration = () => Math.round(performance.now() - startedAt);
  const budget = Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 120_000) : DEFAULT_TIMEOUT_MS;
  const threshold = Number.isSafeInteger(minChars) && minChars > 0 ? minChars : DEFAULT_MIN_CHARS;
  const deadline = new AbortController();
  const combined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  let timer;
  let onAbort;
  let originalChars;
  const failure = reason => {
    if (signal?.aborted) reason = "cancelled";
    else if (deadline.signal.aborted || performance.now() - startedAt >= budget) reason = "timeout";
    return skipped(reason, { originalChars, durationMs: duration() });
  };
  try {
    if (!Array.isArray(body.messages)) return skipped("invalid_history");
    let eligible = 0;
    for (const message of body.messages) {
      if (message?.role === ROLE.USER && !opaque(message)) eligible += eligibleChars(message.content);
    }
    if (eligible < threshold) return skipped("below_threshold", { eligibleChars: eligible, threshold });
    const serialized = JSON.stringify(body);
    originalChars = serialized.length;
    const encoded = new TextEncoder().encode(serialized);
    const remaining = budget - (performance.now() - startedAt);
    if (remaining <= 0 || combined.aborted) return failure("timeout");

    // The transformer receives private bytes and a cancellation signal. Do not
    // depend on an optional library actually observing that signal.
    const cancelled = new Promise(resolve => {
      onAbort = () => resolve(null);
      combined.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => deadline.abort(), remaining);
      timer.unref?.();
    });
    const result = await Promise.race([
      transform({ body: encoded, model, options: { minCompressChars: threshold }, signal: combined }),
      cancelled,
    ]);
    if (combined.aborted || performance.now() - startedAt >= budget) return failure("timeout");
    if (!result || typeof result.applied !== "boolean") return failure("transform_error");
    if (!result.applied) {
      const reason = typeof result.reason === "string" && /^[a-z_]{1,48}$/.test(result.reason) ? result.reason : "passthrough";
      return failure(reason);
    }
    if (!(result.body instanceof Uint8Array) || result.body.byteLength > MAX_IMAGE_RESPONSE_BYTES) return failure("invalid_history");
    if (JSON.stringify(body) !== serialized) return failure("invalid_history");
    const candidate = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(result.body));
    const totals = measureTransform(body, candidate);
    if (!totals) return failure("invalid_history");
    if (!totals.imageCount) return failure("passthrough");
    if (result.info?.imageCount != null && result.info.imageCount !== totals.imageCount) return failure("invalid_history");

    // Estimates cover renderable text and the actual new images. Existing
    // media bytes, schemas and flags never become artificial token savings.
    const tokensBeforeEst = estTokens(eligible);
    const tokensAfterEst = estTokens(eligible - totals.imagedChars) + totals.imageTokens;
    if (tokensAfterEst >= tokensBeforeEst) return failure("not_profitable");
    const newBody = { ...body, messages: candidate.messages };
    const compressedBodyChars = JSON.stringify(newBody).length;
    if (combined.aborted || performance.now() - startedAt >= budget) return failure("timeout");
    const tokensSavedEst = tokensBeforeEst - tokensAfterEst;
    return { body: newBody, summary: {
      applied: true, reason: "applied", originalChars, compressedBodyChars,
      imagedChars: totals.imagedChars, imageCount: totals.imageCount, imageBytes: totals.imageBytes,
      tokensBeforeEst, tokensAfterEst, tokensSavedEst, savedPct: +((tokensSavedEst / tokensBeforeEst) * 100).toFixed(2),
      durationMs: duration(), cacheOwnsControl: result.cache?.ownsCacheControl === true,
    } };
  } catch {
    return failure("transform_error");
  } finally {
    clearTimeout(timer);
    if (onAbort) combined.removeEventListener("abort", onAbort);
  }
}

export function formatPxpipeLog(summary) {
  if (!summary) return null;
  if (!summary.applied) return null;
  return `imaged ${summary.imagedChars}ch → ${summary.imageCount} image(s) | est ${summary.tokensBeforeEst}→${summary.tokensAfterEst} tokens (-${summary.savedPct}%) | ${summary.durationMs}ms`;
}
