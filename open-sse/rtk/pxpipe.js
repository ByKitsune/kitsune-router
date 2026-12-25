// PXPIPE: render bulky Claude-format context as dense PNGs via pxpipe-proxy's
// library API (transformAnthropicMessages). Fail-open like every token saver:
// any error/timeout returns { body: null, summary } and leaves the request untouched.
import { isDeepStrictEqual } from "node:util";
import { CLAUDE_SYSTEM_PROMPT } from "../config/appConstants.js";
import { FORMATS } from "../translator/formats.js";
import { CLAUDE_BLOCK, TOOL_ERROR_PREFIX } from "../translator/schema/index.js";

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MIN_CHARS = 25000;
// pxpipe's own profitability gate assumes ~4 chars/token; reuse it for the
// estimated before/after numbers surfaced in stats (marked "estimated" in UI).
const EST_CHARS_PER_TOKEN = 4;

function errorResult(block) {
  return block.is_error === true || block.isError === true || block.status === "error" || block.error != null
    || (typeof block.content === "string" && block.content.trimStart().startsWith(TOOL_ERROR_PREFIX))
    || (Array.isArray(block.content) && block.content.some(part => part?.text?.trimStart?.().startsWith(TOOL_ERROR_PREFIX)));
}

function preservesBlocks(source, target, nested = false) {
  if (typeof target !== "string" && !Array.isArray(target)) return false;
  if (!target.length && source?.length) return false;
  const original = Array.isArray(source) ? source : [];
  const parts = Array.isArray(target) ? target : [];
  let position = 0;
  for (const block of original) {
    if (block?.type === CLAUDE_BLOCK.TEXT && !block.citations?.length) continue;
    // A renderer can add images and text, not new tool calls, server results
    // or signed thoughts. Those must match the original sequence.
    let found = false;
    while (position < parts.length) {
      const next = parts[position++];
      if (next?.type === CLAUDE_BLOCK.TEXT && !next.citations?.length) continue;
      if (isDeepStrictEqual(block, next)) { found = true; break; }
      if (next?.type === CLAUDE_BLOCK.IMAGE) continue;
      if (!nested && block?.type === CLAUDE_BLOCK.TOOL_RESULT && next?.type === block.type
        && next.tool_use_id === block.tool_use_id && !errorResult(block) && !errorResult(next)
        && preservesBlocks(block.content, next.content, true)) {
        found = true;
        break;
      }
      return false;
    }
    if (!found) return false;
  }
  for (; position < parts.length; position++) {
    const part = parts[position];
    if (part?.type !== CLAUDE_BLOCK.IMAGE && part?.type !== CLAUDE_BLOCK.TEXT) return false;
  }
  return true;
}

function preservesHistory(body, candidate) {
  if (!Array.isArray(body.messages) || !Array.isArray(candidate?.messages)
    || candidate.messages.length !== body.messages.length) return false;
  const source = body.system;
  const transformed = candidate.system;
  if (typeof source === "string" && source.startsWith(CLAUDE_SYSTEM_PROMPT) && transformed != null
    && !(typeof transformed === "string" ? transformed : transformed?.[0]?.text)?.startsWith(source)) return false;
  if (Array.isArray(source) && transformed != null) {
    for (let i = 0; i < source.length; i++) {
      const text = source[i]?.text;
      if (typeof text === "string" && (text.startsWith(CLAUDE_SYSTEM_PROMPT) || /^x-anthropic-billing-header:/i.test(text))
        && transformed[i]?.text !== text) return false;
    }
  }
  for (let i = 0; i < body.messages.length; i++) {
    const source = body.messages[i];
    const target = candidate.messages[i];
    if (!source || !target || source.role !== target.role || !preservesBlocks(source.content, target.content)) return false;
  }
  return true;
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
  const startedAt = Date.now();
  let timer;
  let onAbort;
  let originalChars;
  try {
    const serialized = JSON.stringify(body);
    originalChars = serialized.length;
    const threshold = Number(minChars) > 0 ? Number(minChars) : DEFAULT_MIN_CHARS;
    if (originalChars < threshold) return skipped("below_threshold", { originalChars, threshold });
    const encoded = new TextEncoder().encode(serialized);
    const budget = Number(timeoutMs) > 0 ? Number(timeoutMs) : DEFAULT_TIMEOUT_MS;
    // A local transform may finish late. Race cancellation and discard its
    // private encoded input rather than lending the caller's request to it.
    const deadline = new Promise(resolve => {
      onAbort = () => resolve(null);
      signal?.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(onAbort, budget);
      timer.unref?.();
    });
    const result = await Promise.race([
      transform({ body: encoded, model, options: { minCompressChars: threshold } }),
      deadline,
    ]);
    const durationMs = Date.now() - startedAt;
    if (signal?.aborted) return skipped("cancelled", { originalChars, durationMs });
    if (!result || durationMs >= budget) return skipped("timeout", { originalChars, durationMs });
    if (result.applied !== true) {
      const reason = typeof result.reason === "string" && /^[a-z_]{1,48}$/.test(result.reason) ? result.reason : "passthrough";
      return skipped(reason, { originalChars, durationMs });
    }

    const output = new TextDecoder("utf-8", { fatal: true }).decode(result.body);
    const candidate = JSON.parse(output);
    if (!preservesHistory(body, candidate)) return skipped("invalid_history", { originalChars, durationMs });
    const newBody = { ...body, messages: candidate.messages };
    if (candidate.system != null) newBody.system = candidate.system;
    const compressedBodyChars = JSON.stringify(newBody).length;
    const info = result.info || {};
    const imagedChars = info.compressedChars || 0;
    // The transformed body is BIGGER in bytes (base64 PNGs) but cheaper in tokens:
    // images bill by pixels (Anthropic: pixels/750), not by encoded length. So the
    // after-estimate is remaining-text tokens + image tokens — never chars/4 of the
    // new body. Provider-billed usage recorded per request stays the ground truth.
    const imageTokensEst = info.imageTokens
      || (info.imagePixels ? Math.round(info.imagePixels / 750) : (info.imageCount || 0) * 4761);
    const summary = {
      applied: true,
      reason: "applied",
      originalChars,
      compressedBodyChars,
      imagedChars,
      imageCount: info.imageCount || 0,
      imageBytes: info.imageBytes || 0,
      tokensBeforeEst: info.baselineTokens || estTokens(originalChars),
      tokensAfterEst: estTokens(Math.max(0, originalChars - imagedChars)) + imageTokensEst,
      durationMs: Date.now() - startedAt,
      cacheOwnsControl: result.cache?.ownsCacheControl === true,
    };
    summary.tokensSavedEst = Math.max(0, summary.tokensBeforeEst - summary.tokensAfterEst);
    summary.savedPct = summary.tokensBeforeEst > 0
      ? +((summary.tokensSavedEst / summary.tokensBeforeEst) * 100).toFixed(2)
      : 0;
    return { body: newBody, summary };
  } catch {
    return skipped("transform_error", { originalChars, durationMs: Date.now() - startedAt });
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

export function formatPxpipeLog(summary) {
  if (!summary) return null;
  if (!summary.applied) return null;
  return `imaged ${summary.imagedChars}ch → ${summary.imageCount} image(s) | est ${summary.tokensBeforeEst}→${summary.tokensAfterEst} tokens (-${summary.savedPct}%) | ${summary.durationMs}ms`;
}
