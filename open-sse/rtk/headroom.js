import { isDeepStrictEqual } from "node:util";
import { fetchPublic, fetchTrustedLocal } from "@/shared/utils/ssrfGuard.js";
import { readMediaBody } from "../utils/mediaBody.js";
import { ROLE, OPENAI_BLOCK, CLAUDE_BLOCK, RESPONSES_ITEM } from "../translator/schema/index.js";
import { COMMANDCODE_BLOCK, MAX_HEADROOM_BYTES } from "./constants.js";
import { parseHeadroomUrl } from "./headroomUrl.js";
import { commitTextChanges, visitProviderText } from "./textTargets.js";

const DEFAULT_TIMEOUT_MS = 3000;
const MAX_TIMEOUT_MS = 120_000;
const NETWORK_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);
const TOOL_ITEMS = new Set([RESPONSES_ITEM.FUNCTION_CALL, RESPONSES_ITEM.FUNCTION_CALL_OUTPUT,
  RESPONSES_ITEM.CUSTOM_TOOL_CALL, RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT]);
const TOOL_BLOCKS = new Set([CLAUDE_BLOCK.TOOL_USE, CLAUDE_BLOCK.TOOL_RESULT,
  CLAUDE_BLOCK.WEB_SEARCH_TOOL_RESULT, COMMANDCODE_BLOCK.TOOL_CALL, COMMANDCODE_BLOCK.TOOL_RESULT]);

function jsonBytes(value) {
  return Buffer.byteLength(JSON.stringify(value));
}

function isToolHistory(message) {
  return message?.role === ROLE.TOOL || message?.role === OPENAI_BLOCK.FUNCTION
    || message?.tool_calls?.length || TOOL_ITEMS.has(message?.type)
    || (Array.isArray(message?.content) && message.content.some(part => TOOL_BLOCKS.has(part?.type)))
    || (Array.isArray(message?.parts) && message.parts.some(part => part?.functionCall || part?.functionResponse
      || part?.function_call || part?.function_response))
    || message?.assistantResponseMessage?.toolUses?.length
    || message?.userInputMessage?.userInputMessageContext?.toolResults?.length;
}

function sizeSnapshot(body, changes) {
  const state = body.conversationState;
  const source = body.params?.messages ? body.params : body.request?.contents ? body.request : body;
  const messages = state ? [...(state.history || []), state.currentMessage] : source.messages || source.input || source.contents;
  const tools = source.tools ?? state?.currentMessage?.userInputMessage?.userInputMessageContext?.tools ?? [];
  const history = messages.filter(isToolHistory);
  const before = {
    bodyBytes: jsonBytes(body), messageBytes: jsonBytes(messages),
    toolSchemaBytes: jsonBytes(tools), toolHistoryBytes: jsonBytes(history),
  };
  // Every write is a string leaf. Schema bytes are unchanged; there is no
  // need to serialize the entire provider body a second time after mutation.
  const saved = changes.reduce((total, change) => total + change.saved, 0);
  return { before, messages, history, saved };
}

function reject(diagnostics, reason) {
  if (diagnostics) diagnostics.reason = reason;
  return null;
}

function project(body, format) {
  const messages = [];
  const targets = [];
  const identities = new Set();
  const label = visitProviderText(body, format, (object, key, role, _shape, id, extra) => {
    const message = { role, content: object[key], ...extra };
    if (role === ROLE.TOOL) message.tool_call_id = typeof id === "string" && id ? id : `hr_tool_${messages.length}`;
    // Several Parts of the same tool response (or two adjacent user turns)
    // otherwise have indistinguishable roles/IDs. Tag only duplicate slots;
    // projection names are never written back into the caller's history.
    let identity = JSON.stringify([role, message.tool_call_id, message.name]);
    if (identities.has(identity)) {
      let n = messages.length;
      do {
        message.name = `hr_part_${n++}`;
        identity = JSON.stringify([role, message.tool_call_id, message.name]);
      } while (identities.has(identity));
    }
    identities.add(identity);
    messages.push(message);
    targets.push({ object, key });
  });
  return { messages, targets, label };
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content) || !content.length) return null;
  const parts = [];
  for (const part of content) {
    if (typeof part === "string") parts.push(part);
    else if (part?.type === OPENAI_BLOCK.TEXT && typeof part.text === "string") parts.push(part.text);
    else return null;
  }
  return parts.join("\n");
}

function proposedChanges(projection, returned, compressUserMessages, diagnostics) {
  const { messages, targets, label } = projection;
  if (!Array.isArray(returned) || returned.length !== messages.length) {
    return reject(diagnostics, `proxy response did not match ${label} message count`);
  }
  const changes = [];
  for (let i = 0; i < messages.length; i++) {
    const expected = messages[i];
    const actual = returned[i];
    if (actual?.role !== expected.role) return reject(diagnostics, `proxy response did not preserve ${label} message order`);
    if ((actual.tool_call_id ?? undefined) !== expected.tool_call_id || (actual.name ?? undefined) !== expected.name
      || !isDeepStrictEqual(actual.tool_calls ?? undefined, expected.tool_calls) || actual.function_call != null) {
      return reject(diagnostics, `proxy response did not preserve ${label} tool identity/order`);
    }
    const before = expected.content;
    const after = contentText(actual.content);
    if (after === before) continue;
    if (!after?.trim() || /<<\s*ccr\s*:/i.test(after) || (expected.role === ROLE.USER && !compressUserMessages)) {
      return reject(diagnostics, `proxy response contained unusable ${label} text`);
    }
    const saved = jsonBytes(before) - jsonBytes(after);
    if (saved <= 0 || Buffer.byteLength(after) >= Buffer.byteLength(before)) {
      return reject(diagnostics, `proxy response did not shorten ${label} text`);
    }
    changes.push({ ...targets[i], before, after, saved });
  }
  return changes;
}

function tokenCounts(data) {
  const before = data.tokens_before ?? data.original_tokens ?? data.stats?.original_tokens ?? data.stats?.tokens_before;
  const after = data.tokens_after ?? data.compressed_tokens ?? data.stats?.compressed_tokens ?? data.stats?.tokens_after;
  const delta = data.tokens_saved ?? data.saved_tokens ?? data.stats?.saved_tokens ?? data.stats?.tokens_saved
    ?? (before != null && after != null ? before - after : undefined);
  if (![before, after, delta].every(value => value == null || (Number.isSafeInteger(value) && value >= 0))) return null;
  if (before != null && ((after != null && before - after !== delta) || delta > before)) return null;
  return { tokens_before: before, tokens_after: after, tokens_saved: delta };
}

function hasRetrievalPointers(data) {
  for (const item of [data, data.stats, data.metadata]) {
    for (const hash of [item?.ccr_hashes, item?.ccr_hash]) {
      if (hash && (!Array.isArray(hash) || hash.length)) return true;
    }
  }
  return false;
}

// One pinned request, one deadline through DNS and complete bounded body read.
// Neither a redirect nor a proxy-controlled error may disclose prompt data.
async function callCompress(endpoint, payload, trustedLocal, signal, timeoutMs, diagnostics) {
  const fetcher = trustedLocal === true ? fetchTrustedLocal : fetchPublic;
  let response;
  try {
    response = await fetcher(endpoint.href, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: payload, signal,
    }, { maxRedirects: 0 });
  } catch (error) {
    const code = error?.cause?.code || error?.code;
    return reject(diagnostics, NETWORK_CODES.has(code) ? `request failed: ${code}` : "request failed");
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    return reject(diagnostics, `proxy returned HTTP ${response.status}`);
  }
  const bytes = await readMediaBody(response, { signal, timeoutMs, maxBytes: MAX_HEADROOM_BYTES });
  signal.throwIfAborted();
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

export async function compressWithHeadroom(body, {
  enabled, url, model, format, compressUserMessages = false, timeoutMs = DEFAULT_TIMEOUT_MS,
  diagnostics = null, trustedLocal = false, signal: callerSignal,
} = {}) {
  if (!enabled) return reject(diagnostics, "disabled");
  if (!body) return reject(diagnostics, "missing request body");
  if (callerSignal?.aborted) return reject(diagnostics, "cancelled");
  const endpoint = parseHeadroomUrl(url);
  if (!endpoint) return reject(diagnostics, "invalid proxy URL");
  endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, "")}/v1/compress`;
  if (diagnostics) diagnostics.endpoint = `${endpoint.origin}/v1/compress`;
  const budget = Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), budget);
  timer.unref?.();
  try {
    const signal = callerSignal ? AbortSignal.any([callerSignal, deadline.signal]) : deadline.signal;
    const projection = project(body, format);
    if (!projection.messages.length) return reject(diagnostics, "no eligible message text");
    const allowUser = compressUserMessages === true;
    const payload = JSON.stringify({ messages: projection.messages, model, config: { compress_user_messages: allowUser } });
    if (Buffer.byteLength(payload) > MAX_HEADROOM_BYTES) return reject(diagnostics, "compression payload exceeds size limit");
    const data = await callCompress(endpoint, payload, trustedLocal, signal, budget, diagnostics);
    if (signal.aborted) return reject(diagnostics, callerSignal?.aborted ? "cancelled" : "compression timed out");
    if (!data) return diagnostics?.reason ? null : reject(diagnostics, "invalid proxy response");
    if (data.error != null || hasRetrievalPointers(data)) return reject(diagnostics, "invalid proxy response");
    if (data.compression_skipped || data.compressed === false) return { compression_skipped: true };
    const changes = proposedChanges(projection, data.messages, allowUser, diagnostics);
    if (!changes) return null;
    if (!changes.length) return { compression_skipped: true };
    const stats = tokenCounts(data);
    if (!stats || stats.tokens_saved === 0) return reject(diagnostics, "invalid or non-positive proxy token delta");
    const sizes = diagnostics && sizeSnapshot(body, changes);
    if (!commitTextChanges(changes)) return reject(diagnostics, "message text is no longer writable");
    if (sizes) {
      const { before, saved, messages, history } = sizes;
      diagnostics.before = before;
      diagnostics.after = { ...before, bodyBytes: before.bodyBytes - saved,
        messageBytes: jsonBytes(messages), toolHistoryBytes: jsonBytes(history) };
    }
    return stats;
  } catch {
    return reject(diagnostics, callerSignal?.aborted ? "cancelled" : deadline.signal.aborted ? "compression timed out" : "invalid proxy response");
  } finally {
    clearTimeout(timer);
  }
}

export function formatHeadroomLog(stats) {
  if (!stats) return null;
  if (stats.compression_skipped) return "compression skipped: no change";
  const counts = tokenCounts(stats);
  if (!counts) return null;
  const { tokens_before: before, tokens_after: after, tokens_saved: delta } = counts;
  if (delta == null) return "compressed text; token delta not reported";
  const pct = before > 0 ? ` (${((delta / before) * 100).toFixed(1)}%)` : "";
  return `reported token delta=${delta}${before != null ? ` before=${before}` : ""}${after != null ? ` after=${after}` : ""}${pct}`;
}

export function formatHeadroomSizeLog(diagnostics) {
  const before = diagnostics?.before;
  const after = diagnostics?.after;
  if (!before || !after) return "";
  const effective = before.bodyBytes > 0
    ? (((before.bodyBytes - after.bodyBytes) / before.bodyBytes) * 100).toFixed(1)
    : "0.0";
  return `body=${before.bodyBytes}B→${after.bodyBytes}B messages=${before.messageBytes}B→${after.messageBytes}B tools=${before.toolSchemaBytes || 0}B→${after.toolSchemaBytes || 0}B toolHistory=${before.toolHistoryBytes || 0}B→${after.toolHistoryBytes || 0}B effective=${effective}%`;
}

export function isHeadroomPhantomSavings(stats, diagnostics, minShrinkRatio = 0.05) {
  if (!stats || !(tokenCounts(stats)?.tokens_saved > 0)) return false;
  const { before, after } = diagnostics || {};
  if (!(before?.bodyBytes > 0) || !(after?.bodyBytes > 0)) return false;
  // A large unchanged tool schema can dwarf a legitimately compressed history.
  return after.bodyBytes >= before.bodyBytes * (1 - minShrinkRatio)
    && !(before.messageBytes > 0 && after.messageBytes < before.messageBytes * (1 - minShrinkRatio));
}
