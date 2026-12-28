import { fetchPublic, fetchTrustedLocal } from "@/shared/utils/ssrfGuard.js";
import { readMediaBody } from "../utils/mediaBody.js";
import { ROLE, OPENAI_BLOCK, CLAUDE_BLOCK, RESPONSES_ITEM } from "../translator/schema/index.js";
import { COMMANDCODE_BLOCK, MAX_HEADROOM_BYTES } from "./constants.js";
import { headroomApiPath, parseHeadroomUrl } from "./headroomUrl.js";
import { commitTextChanges, opaque, protectedText, visitProviderText } from "./textTargets.js";

const DEFAULT_TIMEOUT_MS = 3000;
const MAX_TIMEOUT_MS = 120_000;
const MAX_PROJECTED_MESSAGES = 8192;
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
    || TOOL_BLOCKS.has(message?.content?.type)
    || (Array.isArray(message?.content) && message.content.some(part => TOOL_BLOCKS.has(part?.type)))
    || (Array.isArray(message?.parts) && message.parts.some(part => part?.functionCall || part?.functionResponse
      || part?.function_call || part?.function_response))
    || message?.assistantResponseMessage?.toolUses?.length
    || message?.userInputMessage?.userInputMessageContext?.toolResults?.length;
}

function sizeSnapshot(body, changes, label) {
  const state = label === "Kiro" && body.conversationState;
  const source = label === "CommandCode" ? body.params : label === "Gemini" ? body.request ?? body : body;
  const messages = state ? state.history ?? [] : label === "Responses" ? source.input
    : label === "Gemini" ? source.contents : source.messages;
  const tools = source.tools ?? state?.currentMessage?.userInputMessage?.userInputMessageContext?.tools ?? [];
  // All projected leaves are in messages. Count each turn once, including
  // mixed tool/user turns, rather than re-encoding media after the commit.
  let messageBytes = 2;
  let toolHistoryBytes = 2;
  let count = 0;
  let toolCount = 0;
  const add = turn => {
    const bytes = jsonBytes(turn ?? null);
    messageBytes += bytes + (count++ ? 1 : 0);
    if (isToolHistory(turn)) toolHistoryBytes += bytes + (toolCount++ ? 1 : 0);
  };
  if (typeof messages === "string") messageBytes = jsonBytes(messages);
  else for (const turn of messages) add(turn);
  if (state?.currentMessage) add(state.currentMessage);
  const before = { bodyBytes: jsonBytes(body), messageBytes, toolHistoryBytes, toolSchemaBytes: jsonBytes(tools) };
  const after = { ...before };
  let owner;
  let history;
  for (const change of changes) {
    if (owner !== change.owner) {
      owner = change.owner;
      history = isToolHistory(owner);
    }
    after.bodyBytes -= change.saved;
    after.messageBytes -= change.saved;
    if (history) after.toolHistoryBytes -= change.saved;
  }
  return { before, after };
}

function diagnostic(diagnostics, key, value) {
  if (!diagnostics) return;
  try {
    if (value === undefined) delete diagnostics[key];
    else diagnostics[key] = value;
  } catch { /* Optional telemetry cannot invalidate or interrupt a commit. */ }
}

function reject(diagnostics, reason) {
  diagnostic(diagnostics, "reason", reason);
  return null;
}

function project(body, format) {
  const messages = [];
  const targets = [];
  const identities = new Set();
  let textBytes = 0;
  let oversized = false;
  let slot = 0;
  const label = visitProviderText(body, format, (object, key, role, shape, call, owner) => {
    if (oversized) return;
    const content = object[key];
    textBytes += Buffer.byteLength(content) + (call?.name?.length ?? 0) + (call?.id?.length ?? 0);
    if (messages.length >= MAX_PROJECTED_MESSAGES || textBytes > MAX_HEADROOM_BYTES) {
      oversized = true;
      return;
    }
    const message = { role, content };
    if (call?.name) message.name = call.name;
    if (role === ROLE.TOOL) message.tool_call_id = call.id ?? `hr_tool_${messages.length}`;
    // Several parts of the same result can have the same name and ID.
    // Preserve the tool name; disambiguate only the proxy's duplicate slot.
    let identity = JSON.stringify([role, message.tool_call_id, message.name]);
    if (identities.has(identity)) {
      do {
        if (role === ROLE.TOOL) message.tool_call_id = `hr_part_${slot++}`;
        else message.name = `hr_part_${slot++}`;
        identity = JSON.stringify([role, message.tool_call_id, message.name]);
      } while (identities.has(identity));
    }
    identities.add(identity);
    messages.push(message);
    targets.push({ object, key, owner, shape, id: call?.id, name: call?.name });
  });
  return { messages, targets, label, oversized };
}

// The proxy owns no references to provider objects. A detached target, changed
// call ID, new error status or different owner during the await voids the reply.
function currentProjection(body, format, projection) {
  let index = 0;
  let matches = true;
  const label = visitProviderText(body, format, (object, key, role, shape, call, owner) => {
    const target = projection.targets[index];
    const message = projection.messages[index++];
    if (target?.object !== object || target.key !== key || target.owner !== owner || target.shape !== shape
      || target.id !== call?.id || target.name !== call?.name || message.role !== role
      || message.content !== object[key]) matches = false;
  });
  return matches && label === projection.label && index === projection.targets.length;
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content) || content.length !== 1) return null;
  const part = content[0];
  if (typeof part === "string") return part;
  return part?.type === OPENAI_BLOCK.TEXT && typeof part.text === "string" && !opaque(part)
    && !hasRetrievalPointers(part) ? part.text : null;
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
      || actual.tool_calls != null || actual.function_call != null || opaque(actual) || hasRetrievalPointers(actual)) {
      return reject(diagnostics, `proxy response did not preserve ${label} tool identity/order`);
    }
    const before = expected.content;
    const after = contentText(actual.content);
    if (after === before) continue;
    if (!after?.trim() || !after.isWellFormed() || protectedText(after) || /<<\s*ccr\s*:/i.test(after)
      || (expected.role === ROLE.USER && !compressUserMessages)) {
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

function tokenCount(data, key, alias) {
  let count;
  for (const value of [data[key], data[alias], data.stats?.[key], data.stats?.[alias]]) {
    if (value == null) continue;
    if (count !== undefined && count !== value) return NaN;
    count = value;
  }
  return count;
}

function tokenCounts(data) {
  const before = tokenCount(data, "tokens_before", "original_tokens");
  const after = tokenCount(data, "tokens_after", "compressed_tokens");
  const delta = tokenCount(data, "tokens_saved", "saved_tokens")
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
  let onAbort;
  let request;
  try {
    const cancelled = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    request = fetcher(endpoint.href, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: payload, signal,
    }, { maxRedirects: 0 });
    response = await Promise.race([request, cancelled]);
  } catch (error) {
    if (signal.aborted) {
      // Do not wait for a late transport teardown or leave its body unowned.
      void request?.then(late => late.body?.cancel(signal.reason)).catch(() => {});
      throw signal.reason;
    }
    const code = error?.cause?.code || error?.code;
    return reject(diagnostics, NETWORK_CODES.has(code) ? `request failed: ${code}` : "request failed");
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    return reject(diagnostics, `proxy returned HTTP ${response.status}`);
  }
  const bytes = await readMediaBody(response, { signal, timeoutMs, maxBytes: MAX_HEADROOM_BYTES });
  signal.throwIfAborted();
  const length = response.headers.get("content-length");
  if (length !== null && !response.headers.get("content-encoding") && Number(length) !== bytes.byteLength) {
    return reject(diagnostics, "incomplete proxy response");
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

export async function compressWithHeadroom(body, {
  enabled, url, model, format, compressUserMessages = false, timeoutMs = DEFAULT_TIMEOUT_MS,
  diagnostics = null, trustedLocal = false, signal: callerSignal,
} = {}) {
  if (diagnostics) {
    for (const key of ["reason", "before", "after", "endpoint"]) diagnostic(diagnostics, key);
  }
  if (!enabled) return reject(diagnostics, "disabled");
  if (!body) return reject(diagnostics, "missing request body");
  if (callerSignal?.aborted) return reject(diagnostics, "cancelled");
  const endpoint = parseHeadroomUrl(url);
  if (!endpoint) return reject(diagnostics, "invalid proxy URL");
  endpoint.pathname = headroomApiPath(endpoint, "/v1/compress");
  diagnostic(diagnostics, "endpoint", `${endpoint.origin}/v1/compress`);
  const budget = Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
  const deadline = new AbortController();
  const expires = performance.now() + budget;
  const timer = setTimeout(() => deadline.abort(), budget);
  timer.unref?.();
  try {
    const signal = callerSignal ? AbortSignal.any([callerSignal, deadline.signal]) : deadline.signal;
    const checkDeadline = () => {
      if (performance.now() >= expires) deadline.abort();
      signal.throwIfAborted();
    };
    const projection = project(body, format);
    if (projection.oversized) return reject(diagnostics, "compression payload exceeds size limit");
    if (!projection.messages.length) return reject(diagnostics, "no eligible message text");
    const allowUser = compressUserMessages === true;
    if (!allowUser && projection.messages.every(message => message.role === ROLE.USER)) {
      return reject(diagnostics, "user text compression disabled");
    }
    const payload = JSON.stringify({ messages: projection.messages, model, config: { compress_user_messages: allowUser } });
    if (Buffer.byteLength(payload) > MAX_HEADROOM_BYTES) return reject(diagnostics, "compression payload exceeds size limit");
    checkDeadline();
    const data = await callCompress(endpoint, payload, trustedLocal, signal, budget, diagnostics);
    checkDeadline();
    if (!data) return diagnostics?.reason ? null : reject(diagnostics, "invalid proxy response");
    if (opaque(data) || hasRetrievalPointers(data)
      || (data.stats != null && (typeof data.stats !== "object" || Array.isArray(data.stats)))) {
      return reject(diagnostics, "invalid proxy response");
    }
    if (data.compression_skipped || data.compressed === false) return { compression_skipped: true };
    const changes = proposedChanges(projection, data.messages, allowUser, diagnostics);
    if (!changes) return null;
    if (!changes.length) return { compression_skipped: true };
    const stats = tokenCounts(data);
    if (!stats || stats.tokens_saved === 0) return reject(diagnostics, "invalid or non-positive proxy token delta");
    if (!currentProjection(body, format, projection)) return reject(diagnostics, "message history changed");
    const sizes = diagnostics && sizeSnapshot(body, changes, projection.label);
    checkDeadline();
    if (!commitTextChanges(changes, signal)) return reject(diagnostics, signal.aborted ? "cancelled" : "message text is no longer writable");
    if (sizes) {
      diagnostic(diagnostics, "before", sizes.before);
      diagnostic(diagnostics, "after", sizes.after);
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
