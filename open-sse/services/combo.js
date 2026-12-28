/**
 * Shared combo (model combo) handling with fallback support
 */

import { checkFallbackError, classifyAvailabilityError, extractResetsAtMs, retryAfterDateMs } from "./accountFallback.js";
import { FALLBACK_SCOPE, MIXED_COOLDOWN_MESSAGE, NON_RETRYABLE_ROUTER_CODES, NONFINAL_CHAT_FINISH_REASONS, UPSTREAM_ERROR_BODY_TIMEOUT_MS } from "../config/errorConfig.js";
import { RETRY_INSPECTION, retryVetoed, hasExplicitVeto, UPSTREAM_DELIVERY_UNCONFIRMED } from "../config/accountTransport.js";
import { completeErrorFraming, createErrorResult, errorResponse, MAX_UPSTREAM_ACCOUNTING_BYTES, modelRetiredResponse, parseErrorJson, unavailableResponse } from "../utils/error.js";
import { publicMessage } from "../utils/clientErrors.js";
import { hasIncurredUsage, hasResponseWork } from "../utils/incurredUsage.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { getCapabilitiesForModel } from "../providers/capabilities.js";
import { extractTextContent } from "../translator/formats/gemini.js";
import { getOpenAIResponsesEventName, isOpenAIResponsesTerminalEvent } from "../utils/responsesStreamHelpers.js";
import { extractReasoningText } from "../translator/concerns/reasoning.js";
import { extractResponseError } from "../translator/concerns/responseError.js";
import { hasInvalidUsageCounters } from "../translator/concerns/usage.js";
import { isExplicitToolMediaPart, isGoogleInlineTextPart } from "../translator/concerns/multimodal.js";
import { CLAUDE_BLOCK, CLAUDE_STOP, GEMINI_FINISH, GEMINI_ROLE, OPENAI_BLOCK, OPENAI_FINISH, RESPONSES_ITEM, ROLE } from "../translator/schema/index.js";
import { cloneRequestBody } from "../utils/requestBody.js";
import { createSSEParser, SSE_LIMITS } from "../utils/sse.js";
import { CACHE_LIMITS, setBounded } from "../utils/boundedCache.js";

// Hard capabilities = input modalities; missing one drops request data (e.g. image
// stripped). Must be prioritized. Soft (e.g. search) only degrades a feature.
const HARD_CAPS = new Set(["vision", "pdf", "audioInput", "videoInput"]);

// Prefixes used when flattening tool turns into plain prose for panel models.
const TOOL_CALL_PREFIX = "[Called tools: ";
const TOOL_RESULT_PREFIX = "[Tool result: ";

// Prose-only panels get no executable tool history. Keep attachments in
// their source format, not stringified as "[object Object]" or base64 prose.
function panelToolResult(value, textType = OPENAI_BLOCK.TEXT) {
  const parts = Array.isArray(value) ? value : [value];
  const media = [];
  const text = [];
  for (const part of parts) {
    if (typeof part === "string") text.push(part);
    else if (part?.type === OPENAI_BLOCK.TEXT || part?.type === RESPONSES_ITEM.INPUT_TEXT) text.push(part.text);
    else if (isExplicitToolMediaPart(part) && (part.type || part.inlineData || part.inline_data || part.fileData || part.file_data)) media.push(part);
    else if (part != null) text.push(JSON.stringify(part));
  }
  const summary = `${TOOL_RESULT_PREFIX}${text.join("\n")}]`;
  return media.length ? [{ type: textType, text: summary }, ...media] : summary;
}

function flattenToolMessage(msg) {
  if (msg.type === RESPONSES_ITEM.FUNCTION_CALL || msg.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL) {
    return { role: ROLE.ASSISTANT, content: `${TOOL_CALL_PREFIX}${msg.name || "tool"}]` };
  }
  if (msg.type === RESPONSES_ITEM.FUNCTION_CALL_OUTPUT || msg.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT) {
    return { role: ROLE.USER, content: panelToolResult(msg.output, RESPONSES_ITEM.INPUT_TEXT) };
  }
  if (msg.role === ROLE.TOOL || msg.role === "function") {
    const content = panelToolResult(msg.content);
    if (msg.images?.length) return { role: ROLE.USER, content, images: msg.images };
    return { role: Array.isArray(content) ? ROLE.USER : ROLE.ASSISTANT, content };
  }
  if (msg.role === ROLE.ASSISTANT && (Array.isArray(msg.tool_calls) || msg.function_call)) {
    const { tool_calls, function_call, ...rest } = msg;
    const names = (tool_calls || [function_call]).map(c => c?.function?.name || c?.name || "tool").join(", ");
    const summary = `${TOOL_CALL_PREFIX}${names}]`;
    if (Array.isArray(rest.content)) return { ...rest, content: [...rest.content, { type: OPENAI_BLOCK.TEXT, text: summary }] };
    return { ...rest, content: rest.content ? `${rest.content}\n${summary}` : summary };
  }
  if (!Array.isArray(msg.content) || !msg.content.some(c => c?.type === CLAUDE_BLOCK.TOOL_USE || c?.type === CLAUDE_BLOCK.TOOL_RESULT)) return msg;
  const parts = [];
  for (const block of msg.content) {
    if (block?.type === CLAUDE_BLOCK.TOOL_USE) parts.push({ type: CLAUDE_BLOCK.TEXT, text: `${TOOL_CALL_PREFIX}${block.name || "tool"}]` });
    else if (block?.type === CLAUDE_BLOCK.TOOL_RESULT) {
      const content = panelToolResult(block.content);
      if (Array.isArray(content)) {
        for (const part of content) parts.push(part);
      } else parts.push({ type: CLAUDE_BLOCK.TEXT, text: content });
    } else parts.push(block);
  }
  return { ...msg, content: parts.every(part => part?.type === CLAUDE_BLOCK.TEXT) ? extractTextContent(parts, "\n") : parts };
}

// Keep the original reference when no panel-only rewrite was necessary.
function flattenToolHistory(messages) {
  let flattened;
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const next = msg && flattenToolMessage(msg);
    if (!next || next !== msg) flattened ??= messages.slice(0, i);
    if (next && flattened) flattened.push(next);
  }
  return flattened ?? messages;
}

function capabilitiesForMember(id, modelCapabilities) {
  const slash = typeof id === "string" ? id.indexOf("/") : -1;
  const provider = slash > 0 ? id.slice(0, slash) : "";
  const model = slash > 0 ? id.slice(slash + 1) : id;
  return modelCapabilities?.get(id) || getCapabilitiesForModel(provider, model);
}

// An empty set leaves ordinary text dispatch untouched. The server resolves
// nested combos to the best single reachable leaf for this exact request.
export function mediaCompatibleModels(models, required, modelCapabilities) {
  const hard = [...required].filter(cap => HARD_CAPS.has(cap));
  if (!hard.length) return [];
  return models.filter(id => {
    const caps = capabilitiesForMember(id, modelCapabilities);
    return hard.every(cap => caps[cap] === true);
  });
}

// Stable by construction. A model missing only an optional capability such as
// search still takes precedence over a model that would drop input media.
function capabilityGroups(models, required, modelCapabilities) {
  if (!required?.size) return [models, [], []];
  const hard = [...required].filter(cap => HARD_CAPS.has(cap));
  const needs = [...required];
  const groups = [[], [], []];
  for (const id of models) {
    const caps = capabilitiesForMember(id, modelCapabilities);
    const tier = !hard.every(cap => caps[cap] === true) ? 2 : needs.every(cap => caps[cap] === true) ? 0 : 1;
    groups[tier].push(id);
  }
  return groups;
}

export function reorderByCapabilities(models, required, modelCapabilities = null) {
  if (!required?.size || !Array.isArray(models) || models.length <= 1) return models;
  const ordered = capabilityGroups(models, required, modelCapabilities).flat();
  return ordered.every((model, index) => model === models[index]) ? models : ordered;
}

// One cursor per combo and input profile. Profiles come only from the fixed
// capability vocabulary, never a user-provided model list or session id.
const comboRotationState = new Map();

// Detect which capabilities a request needs. Modalities (vision/pdf/audioInput/videoInput)
// are scanned across the entire conversation history (user & tool turns); "search"/"tools"
// are request-wide. Returns a Set of: "vision" | "pdf" | "audioInput" | "videoInput" | "tools" | "search".
export function detectRequiredCapabilities(body) {
  const required = new Set();
  if (!body || typeof body !== "object") return required;

  const addByMime = (mime) => {
    if (typeof mime !== "string") return;
    mime = mime.split(";", 1)[0].trim().toLowerCase();
    if (mime.startsWith("image/")) required.add("vision");
    else if (mime === "application/pdf") required.add("pdf");
    else if (mime.startsWith("audio/")) required.add("audioInput");
    else if (mime.startsWith("video/")) required.add("videoInput");
  };

  // A tool can return several attachments in one string. Require every
  // detected input type on the same model, regardless of their order.
  const scanDataUris = text => {
    if (typeof text !== "string" || !text.includes("data:")) return;
    if (text.includes("data:image/")) required.add("vision");
    if (text.includes("data:audio/")) required.add("audioInput");
    if (text.includes("data:video/")) required.add("videoInput");
    if (text.includes("data:application/pdf")) required.add("pdf");
  };

  const scanBlock = (b) => {
    if (!b || typeof b !== "object") return;
    const t = b.type;
    if (t === "image_url" || t === "image" || t === "input_image") required.add("vision");
    if (t === "input_audio" || t === "audio_url" || t === "audio") required.add("audioInput");
    if (t === "input_video" || t === "video_url" || t === "video") required.add("videoInput");
    if (t === "file" || t === "document" || t === "input_file") {
      // Infer modality from embedded mime when available; fall back to pdf for generic files.
      let fmime = null;
      if (b.input_audio?.format) fmime = `audio/${b.input_audio.format}`;
      else if (typeof (b.file || b).file_data === "string") fmime = (b.file || b).file_data.match(/^data:([^;,]+)/i)?.[1];
      else if (b.source?.media_type) fmime = b.source.media_type;
      else if (b.source?.data) fmime = String(b.source.data).match(/^data:([^;,]+)/)?.[1];
      if (fmime) addByMime(fmime);
      else required.add("pdf");
    }
    if (t === "tool_result") {
      if (Array.isArray(b.content)) scanContent(b.content);
      else scanDataUris(b.content);
    }
    const result = b.functionResponse ?? b.function_response;
    if (Array.isArray(result?.parts)) scanContent(result.parts);
    if (result?.response) {
      const resp = result.response;
      if (typeof resp === "string") {
        scanDataUris(resp);
      } else if (Array.isArray(resp)) {
        scanContent(resp, true);
      } else if (typeof resp === "object") {
        for (const key of ["parts", "content", "result", "output"]) scanContent(resp[key], true);
      }
    }
    // gemini parts: inlineData/fileData carry a mime
    const inline = b.inlineData || b.inline_data;
    const file = b.fileData || b.file_data;
    addByMime(inline?.mimeType || inline?.mime_type || file?.mimeType || file?.mime_type);
  };

  const scanContent = (content, struct = false) => {
    if (Array.isArray(content)) for (const b of content) {
      if (!struct || isExplicitToolMediaPart(b)) scanBlock(b);
    }
  };

  const scanMessage = (m) => {
    if (!m || typeof m !== "object") return;

    // Ollama / Hermes images array (strings or objects)
    if (Array.isArray(m.images) && m.images.length > 0) {
      required.add("vision");
    }

    // Vercel AI SDK / Hermes attachments / experimental_attachments
    const attachments = m.experimental_attachments || m.attachments;
    if (Array.isArray(attachments)) {
      for (const att of attachments) {
        if (!att) continue;
        const mime = att.contentType || att.mediaType || (typeof att.url === "string" && att.url.match(/^data:([^;,]+)/)?.[1]);
        if (mime) addByMime(mime);
        else if (att.url || att.data) required.add("vision");
      }
    }

    // Direct message-level modality properties
    if (m.image_url || m.image) required.add("vision");
    if (m.audio_url || m.audio) required.add("audioInput");
    if (m.video_url || m.video) required.add("videoInput");

    // Scan array content blocks
    scanContent(m.content);

    // Scan output (Responses API function_call_output)
    if (Array.isArray(m.output)) scanContent(m.output);
    else scanDataUris(m.output);
    scanDataUris(m.content);
  };

  const isAssistantOrSystemRole = (r) => (
    r === "assistant" || r === "system" || r === "developer" || r === "model"
  );

  // Scan ALL user messages and tool result messages across the entire conversation history.
  // 1. body.messages (openai / claude / hermes / ollama)
  if (Array.isArray(body.messages)) {
    for (const m of body.messages) {
      if (!m || typeof m !== "object") continue;
      if (m.type === "tool_result" || m.type === "function_call_output") {
        scanMessage(m);
      } else if (!isAssistantOrSystemRole(m.role)) {
        scanMessage(m);
      }
    }
  }

  // 2. body.input (responses API / grok-cli / codex)
  if (Array.isArray(body.input)) {
    for (const it of body.input) {
      if (!it || typeof it !== "object") continue;
      if (it.type === "function_call") continue;
      if (it.type === "tool_result" || it.type === "function_call_output") {
        scanMessage(it);
      } else if (!isAssistantOrSystemRole(it.role)) {
        scanMessage(it);
      }
    }
  } else if (typeof body.input === "string") {
    scanDataUris(body.input);
  }

  // 3. body.contents / body.request.contents (gemini / antigravity)
  const contents = body.contents || body.request?.contents;
  if (Array.isArray(contents)) {
    for (const c of contents) {
      if (!c || typeof c !== "object") continue;
      if (c.role === "model") continue;
      scanContent(c.parts);
    }
  }

  // search: a declared web-search tool on the request means this turn needs
  // server-side grounding — prefer combo entries that declare search support.
  // Matches OpenAI-style {type:"web_search"} and Gemini googleSearch shapes.
  const tools = body.tools ?? body.request?.tools;
  const declaredTools = Array.isArray(tools) ? tools : [];
  if (declaredTools.some((tool) => (
    tool?.type === OPENAI_BLOCK.FUNCTION || tool?.function || tool?.functionDeclarations || tool?.function_declarations
  ))) {
    required.add("tools");
  }
  for (const tool of declaredTools) {
    const name = typeof tool === "string"
      ? tool
      : tool?.type || tool?.function?.name || tool?.name || "";
    if (tool?.googleSearch || tool?.google_search || /^(web_search|webSearch|googleSearch|google_search)$/.test(String(name))) {
      required.add("search");
      break;
    }
  }

  return required;
}

function normalizeStickyLimit(stickyLimit) {
  const parsed = Number.parseInt(stickyLimit, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

/**
 * Get rotated model list based on strategy
 * @param {string[]} models - Array of model strings
 * @param {string} comboName - Name of the combo
 * @param {string} strategy - "fallback" or "round-robin"
 * @param {number|string} [stickyLimit=1] - Requests per combo model before switching
 * @param {string} [profile] - Sorted capabilities of the incoming request
 * @returns {string[]} Rotated models array
 */
export function getRotatedModels(models, comboName, strategy, stickyLimit = 1, profile = "") {
  if (!models || models.length <= 1 || strategy !== "round-robin") {
    return models;
  }

  const rotationKey = comboName || "__default__";
  const normalizedStickyLimit = normalizeStickyLimit(stickyLimit);
  const cursors = comboRotationState.get(rotationKey) || new Map();
  setBounded(comboRotationState, rotationKey, cursors, CACHE_LIMITS.comboRotation);
  const state = cursors.get(profile) || { index: 0, consecutiveUseCount: 0 };
  const currentIndex = state.index % models.length;
  const rotatedModels = [...models.slice(currentIndex), ...models.slice(0, currentIndex)];
  const nextUseCount = state.consecutiveUseCount + 1;
  const advance = nextUseCount >= normalizedStickyLimit;
  cursors.set(profile, {
    index: advance ? (currentIndex + 1) % models.length : currentIndex,
    consecutiveUseCount: advance ? 0 : nextUseCount,
  });
  return rotatedModels;
}

/**
 * Reset in-memory rotation state when combo/settings change
 * @param {string} [comboName] - Combo name to reset; omit to clear all
 */
export function resetComboRotation(comboName) {
  if (comboName) comboRotationState.delete(comboName);
  else comboRotationState.clear();
}

/**
 * Get combo models from combos data
 * @param {string} modelStr - Model string to check
 * @param {Array|Object} combosData - Array of combos or object with combos
 * @returns {string[]|null} Array of models or null if not a combo
 */
export function getComboModelsFromData(modelStr, combosData) {
  // Don't check if it's in provider/model format
  if (modelStr.includes("/")) return null;
  
  // Handle both array and object formats
  const combos = Array.isArray(combosData) ? combosData : (combosData?.combos || []);
  
  const combo = combos.find(c => c.name === modelStr);
  if (combo && combo.models && combo.models.length > 0) {
    return combo.models;
  }
  return null;
}

/**
 * Handle combo chat with fallback
 * @param {Object} options
 * @param {Object} options.body - Request body
 * @param {string[]} options.models - Array of model strings to try
 * @param {Function} options.handleSingleModel - Function to handle a model: (body, modelStr) => Promise<Response>
 * @param {Object} options.log - Logger object
 * @param {string} [options.comboName] - Name of the combo (for round-robin tracking)
 * @param {string} [options.comboStrategy] - Strategy: "fallback" or "round-robin"
 * @param {number|string} [options.comboStickyLimit=1] - Requests per combo model before switching
 * @param {AbortSignal} [options.signal] - Caller cancellation; attempts must also observe the caller's signal
 * @returns {Promise<Response>}
 */

const SSE_CONTENT_TYPE = "text/event-stream";
const PEEK_MAX_BYTES = 256 * 1024;
const PEEK_MAX_CHUNKS = 1024;
const PEEK_TIMEOUT_MS = 150;
const PEEK_CANCEL_GRACE_MS = 150;
const CALLER_ABORTED = Symbol("combo caller aborted");
// Wrapping a response at an outer combo boundary preserves its body. Inspect
// each stream once, even when a chain of nested names selects the same leaf.
const selectedStreams = new WeakMap();
// A successful judge must remain usable as another panel's input. Its own
// usage alone, however, cannot authorize replaying work done by its panel.
const panelWork = new WeakSet();
const DATALESS_TERMINALS = new Set(["error", "response.failed", "response.cancelled", "message_stop"]);
const UNCERTAIN_DELIVERY = new Set([UPSTREAM_DELIVERY_UNCONFIRMED, "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UPSTREAM_HEADER_TIMEOUT", "upstream_outcome_unknown"]);

function cancelledResponse() {
  return terminalResponse(errorResponse(499, "Client Closed Request", { code: "client_aborted" }));
}

function reportCancellationError(error) {
  if (error?.code === "usage_acceptance_failed") {
    console.error("[COMBO] Cancellation accounting could not be accepted");
  }
}

async function waitForCaller(promise, signal) {
  if (!signal) return promise;
  let onAbort;
  const aborted = new Promise(resolve => {
    onAbort = () => resolve(CALLER_ABORTED);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  try { return await Promise.race([promise, aborted]); }
  finally { signal.removeEventListener("abort", onAbort); }
}

function discardResponse(response, reason) {
  try { void response?.body?.cancel(reason).catch(reportCancellationError); }
  catch (error) { reportCancellationError(error); }
}

function terminalResponse(response, { removeRetryAfter = false } = {}) {
  const headers = new Headers(response.headers);
  headers.set("x-should-retry", "false");
  if (removeRetryAfter) {
    headers.delete("retry-after");
    headers.delete("retry-after-ms");
  }
  const exposed = headers.get("access-control-expose-headers");
  // Fetch treats "*" as a literal name on credentialed CORS requests, so the
  // terminal header must be listed explicitly even alongside a wildcard.
  if (!exposed?.split(",").some(value => value.trim().toLowerCase() === "x-should-retry")) {
    headers.set("access-control-expose-headers", exposed ? `${exposed}, x-should-retry` : "x-should-retry");
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// A Fusion parent already has a bounded settlement barrier. Returning early
// from its nested attempt would hide a late accounting failure. Other callers
// can leave immediately, even when a transport ignores cancellation.
async function runAttempt(run, signal, panelSeat) {
  const attempt = Promise.resolve().then(() => signal?.aborted ? CALLER_ABORTED : run());
  const result = await (panelSeat ? attempt : waitForCaller(attempt, signal));
  if (result === CALLER_ABORTED) {
    void attempt.then(response => discardResponse(response, signal.reason)).catch(reportCancellationError);
    return CALLER_ABORTED;
  }
  if (!signal?.aborted || (panelSeat && !result.ok)) return result;
  if (panelSeat) await result.body?.cancel(signal.reason);
  else discardResponse(result, signal.reason);
  return CALLER_ABORTED;
}

function terminalException(error) {
  const code = error?.code;
  if (code === "client_aborted" || Number(error?.status) === 499) return cancelledResponse();
  if (typeof code === "string" && NON_RETRYABLE_ROUTER_CODES.has(code)) {
    return errorResponse(503, publicMessage("upstream_failed"), { code });
  }
  if (UNCERTAIN_DELIVERY.has(code) || UNCERTAIN_DELIVERY.has(error?.cause?.code) ||
      hasMemberVeto(error) || hasResponseWork(error) || hasMemberUsage(error)) {
    return terminalResponse(errorResponse(503, publicMessage("upstream_failed")));
  }
  return null;
}

// Error bodies are normally small, locally generated JSON. Read one bounded
// copy instead of teeing the upstream: cancelling just one tee branch leaves
// the source and the clone's JSON reader alive after a caller disconnect.
async function readMemberBody(response, signal, panel = false) {
  if (!response.body) {
    if (!completeErrorFraming(response, 0)) throw new TypeError("Incomplete combo response");
    return "";
  }
  const maxBytes = response.ok ? SSE_LIMITS.eventChars : MAX_UPSTREAM_ACCOUNTING_BYTES;
  const maxChunks = response.ok ? SSE_LIMITS.outputItems : RETRY_INSPECTION.maxChunks;
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const parts = [];
  let bytes = 0;
  let complete = false;
  let cancellation;
  const cancel = () => {
    cancellation ??= reader.cancel(signal?.reason);
    // Settlement of a panel seat is observed by the bounded panel barrier.
    // A disconnected direct caller must never wait for transport cleanup.
    if (!panel) void cancellation.catch(reportCancellationError);
  };
  const deadline = panel ? Infinity : Date.now() + UPSTREAM_ERROR_BODY_TIMEOUT_MS;
  const timer = panel ? null : setTimeout(cancel, UPSTREAM_ERROR_BODY_TIMEOUT_MS);
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    signal?.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (cancellation || Date.now() >= deadline) throw new Error("Combo error body timed out");
      if (done) {
        if (!completeErrorFraming(response, bytes)) throw new TypeError("Incomplete combo response");
        complete = true;
        parts.push(decoder.decode());
        return parts.join("");
      }
      bytes += value.byteLength;
      if (bytes > maxBytes || parts.length >= maxChunks) throw new RangeError("Combo response exceeds limit");
      parts.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    if (!complete && !cancellation) cancel();
    reader.releaseLock();
    if (panel && cancellation) await cancellation;
  }
}

async function inspectFailure(response, signal, panel = false) {
  const noRetry = retryVetoed(response);
  let wire;
  try {
    wire = await readMemberBody(response, signal, panel);
  } catch (error) {
    if (signal?.aborted) throw error;
    // Incomplete error evidence cannot prove that the first attempt was free.
    return { terminal: terminalException(error) || terminalResponse(errorResponse(response.status, publicMessage("upstream_failed"))) };
  }
  const body = wire ? parseErrorJson(wire.trimStart()) : null;
  const error = body?.error ?? body?.response?.error ?? body?.data?.error ?? body?.data?.response?.error;
  const rawCode = error?.code ?? body?.code;
  const code = typeof rawCode === "string" ? rawCode.trim().toLowerCase() : "";
  const type = error?.type ?? error?.status ?? (body?.type !== "error" ? body?.type : null);
  const value = error?.message ?? body?.message ?? error;
  const message = typeof value === "string" ? value : response.statusText || "";
  const evidence = { message, code, type, request_id: error?.request_id ?? response.headers?.get("x-request-id") };
  const uncertain = (body === undefined && /^\s*(?:[\[{]|upstream error:|data:|event:)/i.test(wire))
    || ((!body || typeof body !== "object") && /json|event-stream/i.test(response.headers?.get("content-type")));
  const forbidden = NON_RETRYABLE_ROUTER_CODES.has(code) || UNCERTAIN_DELIVERY.has(rawCode)
    || hasMemberVeto(body) || hasResponseWork(body) || hasResponseWork(body?.data) || hasMemberUsage(body)
    || hasChatOutput(body) || hasChatOutput(body?.response) || hasChatOutput(body?.data?.response)
    || uncertain || Array.isArray(body) || Array.isArray(body?.data);
  const original = () => new Response(wire || null, response);
  if (forbidden || noRetry) return { terminal: terminalResponse(original(), { removeRetryAfter: forbidden }), forbidden: true };
  const availability = classifyAvailabilityError(response.status, message, evidence);
  const status = availability.statusCode;
  const locked = (status === 503 && code !== "attempt_budget_exhausted") || availability.kind;
  const reset = locked && (extractResetsAtMs(response, message)
    || (typeof body?.retryAfter === "string" && /^\d{4}-\d{2}-\d{2}T/.test(body.retryAfter) && retryAfterDateMs(body.retryAfter)));
  const result = status === response.status ? original() : createErrorResult(response.status, message, reset, evidence).response;
  const { shouldFallback, cooldownMs, resetsAtMs } = checkFallbackError(status, evidence, 0, result, FALLBACK_SCOPE.COMBO);
  if (!shouldFallback) return { terminal: result };

  let kind = availability.kind;
  if (status === 503 && !kind) {
    // Do not infer a mixed cooldown from an upstream sentence mentioning
    // quotas. Accept only the exact locally generated unavailable envelope.
    const suffix = message.slice(MIXED_COOLDOWN_MESSAGE.length);
    if (code === "service_unavailable" && error?.request_id && error.request_id === response.headers.get("x-request-id")
        && message.startsWith(MIXED_COOLDOWN_MESSAGE) && (!suffix || /^ \(retry after \d+s\)$/.test(suffix))) kind = "mixed";
    else if (code === "server_is_overloaded" || code === "model_capacity_exhausted" || type === "overloaded_error") kind = "capacity";
  }
  const disabled = status === 403 && (code === "model_disabled" || message === publicMessage("model_disabled"));
  const modelRetired = status === HTTP_STATUS.GONE && code === "model_retired";
  const neutral = code === "service_unavailable" && message.startsWith(publicMessage("all_accounts_unavailable"))
    && /^ \(retry after \d+s\)$/.test(message.slice(publicMessage("all_accounts_unavailable").length));
  return { response: result, kind, code, disabled, modelRetired, neutral, reset: reset || null, cooldownMs: kind || reset || resetsAtMs ? 0 : cooldownMs };
}

// Keep the earliest response per reason. Mixing a credit or transport wait
// into a quota/capacity diagnosis would advise retrying at the wrong time.
function cooldownSummary() {
  const openings = new Map();
  let quota = false;
  let capacity = false;
  let earliest = null;
  let mixedDeadline = null;
  return {
    add(failure) {
      const { kind, reset } = failure;
      quota ||= kind === "quota" || kind === "mixed";
      capacity ||= kind === "capacity" || kind === "mixed";
      if (!reset) return;
      if (reset < (openings.get(kind)?.reset ?? Infinity)) openings.set(kind, failure);
      if (reset < (earliest ?? Infinity)) earliest = reset;
      if (kind && kind !== "billing" && reset < (mixedDeadline ?? Infinity)) mixedDeadline = reset;
    },
    response(last) {
      const status = last.response.status;
      if (last.code === "attempt_budget_exhausted") return last.response;
      if (status !== 429 && status !== 503) return last.response;
      if (quota && capacity && last.kind !== "billing") {
        return unavailableResponse(503, MIXED_COOLDOWN_MESSAGE, mixedDeadline ? new Date(mixedDeadline).toISOString() : null, true);
      }
      const opening = openings.get(last.kind) || last;
      const deadline = last.kind ? opening.reset : earliest;
      if (opening.neutral && (opening.reset !== deadline || !deadline || deadline <= Date.now())) {
        return unavailableResponse(status, publicMessage("all_accounts_unavailable"), deadline ? new Date(deadline).toISOString() : null, true);
      }
      const selected = opening.response;
      if (!deadline && !selected.headers.has("retry-after") && !selected.headers.has("retry-after-ms")) return selected;
      const headers = new Headers(selected.headers);
      headers.delete("retry-after-ms");
      const seconds = Math.ceil((deadline - Date.now()) / 1000);
      if (seconds > 0) headers.set("retry-after", String(seconds));
      else headers.delete("retry-after");
      return new Response(selected.body, { status, statusText: selected.statusText, headers });
    },
  };
}

function waitForComboDelay(ms, signal) {
  return new Promise(resolve => {
    const finish = result => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(true), ms);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

function classifyPeekFrame(event) {
  const payload = event.data.trim();
  if (DATALESS_TERMINALS.has(event.event) && event.event !== "message_stop") return "content";
  if (payload === "[DONE]") return "empty-terminal";
  if (!payload) return event.event === "message_stop" ? "empty-terminal" : null;

  let parsed;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return "content"; // Unknown data must reach the client, not trigger a retry.
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "content";

  const type = getOpenAIResponsesEventName(event.event, parsed);
  if (isOpenAIResponsesTerminalEvent(type, parsed) || hasFailureOrRefusal(parsed) || hasMemberUsage(parsed) || hasMemberVeto(parsed)) return "content";
  if (type === "message_start" || type === "ping" || parsed.status === "incomplete") return "content";

  let emptyTerminal = type === "message_stop";
  for (const choice of Array.isArray(parsed.choices) ? parsed.choices : []) {
    if (!choice || typeof choice !== "object" || Array.isArray(choice)) return "content";
    if (choice.finish_reason === OPENAI_FINISH.STOP) emptyTerminal = true;
    if (!emptyChatChoice(choice)) return "content";
    if (!NONFINAL_CHAT_FINISH_REASONS.has(choice?.finish_reason) && choice.finish_reason !== OPENAI_FINISH.STOP) return "content";
    if (!NONFINAL_CHAT_FINISH_REASONS.has(choice?.native_finish_reason) && choice.native_finish_reason !== OPENAI_FINISH.STOP) return "content";
  }
  if (parsed.delta?.stop_reason && parsed.delta.stop_reason !== CLAUDE_STOP.END_TURN) return "content";

  if (type === "content_block_delta") {
    const d = parsed.delta;
    if (nonEmptyString(d?.text) || nonEmptyString(d?.partial_json) || nonEmptyString(d?.thinking) || nonEmptyString(d?.signature)) return "content";
  }
  if (type === "content_block_start") {
    const block = parsed.content_block;
    if (block?.type !== CLAUDE_BLOCK.TEXT || nonEmptyString(block.text)) return "content";
  }

  if (type === "response.output_item.done" || type === "response.content_part.done" || type === "response.output_text.done") return "content";
  if (type === "response.output_item.added" && parsed.item?.type !== RESPONSES_ITEM.MESSAGE) return "content";
  if (parsed.item?.content?.length || parsed.response?.output?.length || parsed.output?.length) return "content";
  if (typeof type === "string" && type.endsWith(".delta") && nonEmptyString(parsed.delta)) return "content";

  const candidates = parsed.candidates || parsed.response?.candidates;
  if (Array.isArray(candidates) && candidates.some(candidate =>
    candidate?.finishReason || candidate?.finish_reason || candidate?.content?.parts?.length)) return "content";

  if (hasChatOutput(parsed.message) || hasChatOutput(parsed.delta) || hasChatOutput(parsed)
      || nonEmptyString(parsed.response) || nonEmptyString(parsed.text) || nonEmptyString(parsed.message)
      || nonEmptyString(parsed.part?.text) || parsed.part?.refusal) return "content";

  // Only known provisional frames can safely precede an empty stop. A
  // provider extension or an opaque native event may itself be the answer.
  if (emptyTerminal) return "empty-terminal";
  if (Array.isArray(parsed.choices) || type === "response.created" || type === "response.in_progress" ||
      type === "response.output_item.added" || type === "content_block_stop" || type === "message_delta" ||
      type === "content_block_start" || type === "content_block_delta" || parsed.usage || parsed.usageMetadata) return null;
  return "content";
}

function nonEmptyString(v) {
  return typeof v === "string" && v.length > 0;
}

function hasChatOutput(message) {
  return message && (message.content?.length || nonEmptyString(message.output_text) || extractReasoningText(message)
    || message.thinking?.length || message.thinking_signature || message.thought_signature || message.encrypted_content
    || nonEmptyString(message.refusal) || message.reasoning_details?.length || message.provider_specific_fields?.reasoning_details?.length
    || message.tool_calls?.length || message.function_call || message.images?.length || message.audio);
}

function provisionalPart(message) {
  if (message == null) return true;
  if (typeof message !== "object" || Array.isArray(message)) return false;
  // Empty strings/arrays and the assistant role are the only known no-op
  // values. In particular an unrecognized object might be opaque reasoning.
  for (const key in message) {
    const value = message[key];
    if (key === "role" && value === ROLE.ASSISTANT) continue;
    if (value != null && value !== "" && !(Array.isArray(value) && !value.length)) return false;
  }
  return true;
}

function emptyChatChoice(choice) {
  return provisionalPart(choice.message) && provisionalPart(choice.delta) &&
    (choice.text == null || choice.text === "") && !hasMemberUsage(choice) && !hasMemberVeto(choice)
    && !hasChatOutput(choice) && !choice.logprobs;
}

function hasRefusalBlock(items) {
  return Array.isArray(items) && items.some(item => item?.type === RESPONSES_ITEM.REFUSAL);
}

function hasFailureOrRefusal(frame) {
  const candidates = frame?.response?.candidates ?? frame?.candidates;
  const output = frame?.response?.output ?? frame?.output;
  return frame?.error || frame?.response?.error || frame?.data?.error || frame?.data?.response?.error || frame?.type === "error"
    || (Array.isArray(frame?.errors) && frame.errors.length > 0)
    || frame?.status === "failed" || frame?.status === "cancelled" || frame?.response?.status === "failed"
    || frame?.response?.status === "cancelled" || frame?.type === "response.failed" || frame?.type === "response.cancelled"
    || frame?.incomplete_details?.reason === OPENAI_FINISH.CONTENT_FILTER || frame?.response?.incomplete_details?.reason === OPENAI_FINISH.CONTENT_FILTER
    || (Array.isArray(output) && output.some(item => hasRefusalBlock(item?.content)))
    || frame?.stop_reason === CLAUDE_STOP.REFUSAL || frame?.delta?.stop_reason === CLAUDE_STOP.REFUSAL
    || frame?.promptFeedback?.blockReason || frame?.response?.promptFeedback?.blockReason
    || (Array.isArray(candidates) && candidates.some(c => {
      const reason = c?.finishReason ?? c?.finish_reason;
      return reason && reason !== GEMINI_FINISH.STOP && reason !== GEMINI_FINISH.MAX_TOKENS;
    }))
    || (Array.isArray(frame?.choices) && frame.choices.some(c => c?.error || c?.delta?.error || c?.message?.error
      || c?.message?.refusal || c?.delta?.refusal || hasRefusalBlock(c?.message?.content) || hasRefusalBlock(c?.delta?.content)
      || c?.finish_reason === OPENAI_FINISH.CONTENT_FILTER
      || c?.native_finish_reason === OPENAI_FINISH.CONTENT_FILTER));
}

// Inspect only known accounting containers: echoed request/token limits and
// numbers in tool arguments or provider diagnostics are not usage evidence.
function meteredOrUncertain(usage, kind) {
  return usage != null && (typeof usage !== "object" || Array.isArray(usage)
    || hasIncurredUsage(usage) || hasInvalidUsageCounters(usage, kind)
    || usage.token_counts_missing === true || usage.token_counts_partial === true
    || (usage.cost !== undefined && usage.cost !== 0));
}

function hasScopedUsage(source) {
  if (!source || typeof source !== "object") return false;
  return meteredOrUncertain(source.usage, "commandcode") || meteredOrUncertain(source.totalUsage, "commandcode")
    || meteredOrUncertain(source.usageMetadata, "gemini") || meteredOrUncertain(source.usage_metadata, "gemini")
    || meteredOrUncertain(source.cpaUsageMetadata, "gemini") || meteredOrUncertain(source.cpa_usage_metadata, "gemini")
    || meteredOrUncertain(source.x_groq?.usage)
    || ((source.prompt_eval_count != null || source.eval_count != null || source.prompt_eval_cached_count != null)
      && meteredOrUncertain(source, "ollama"));
}

function hasMemberUsage(frame) {
  return hasScopedUsage(frame) || hasScopedUsage(frame?.response) || hasScopedUsage(frame?.message)
    || hasScopedUsage(frame?.error) || hasScopedUsage(frame?.response?.error)
    || hasScopedUsage(frame?.data) || hasScopedUsage(frame?.data?.response) || hasScopedUsage(frame?.data?.error)
    || hasScopedUsage(frame?.data?.response?.error) || hasScopedUsage(frame?.event) || hasScopedUsage(frame?.event?.message)
    || hasScopedUsage(frame?.event?.response);
}

function terminalCode(code) {
  return typeof code === "string" && (NON_RETRYABLE_ROUTER_CODES.has(code.toLowerCase()) || UNCERTAIN_DELIVERY.has(code));
}

function hasMemberVeto(frame) {
  return hasExplicitVeto(frame) || hasExplicitVeto(frame?.data) || hasExplicitVeto(frame?.event)
    || terminalCode(frame?.code) || terminalCode(frame?.error?.code) || terminalCode(frame?.response?.error?.code)
    || terminalCode(frame?.data?.error?.code) || terminalCode(frame?.data?.response?.error?.code);
}

function unreadableMember() {
  return terminalResponse(errorResponse(502, publicMessage("upstream_failed"), { code: "invalid_upstream_response" }));
}

// An explicit stop can be a valid no-op. Only an uncharged, recognized
// nonfinal Chat shell or an empty text-only reply can advance a JSON seat.
function emptyJsonCandidate(payload) {
  if (hasMemberUsage(payload) || hasMemberVeto(payload) || hasFailureOrRefusal(payload)
      || hasChatOutput(payload) || nonEmptyString(payload.text) || payload.message || payload.output || payload.candidates || payload.response
      || payload.data || payload.event || payload.status || payload.stop_reason) return false;
  if (Array.isArray(payload.choices)) {
    return payload.choices.every(choice => choice && typeof choice === "object" &&
      NONFINAL_CHAT_FINISH_REASONS.has(choice.finish_reason) && NONFINAL_CHAT_FINISH_REASONS.has(choice.native_finish_reason)
      && (choice.message || choice.delta || choice.text === "") && emptyChatChoice(choice));
  }
  return payload.text === "" && Object.keys(payload).every(key => key === "text" || key === "usage");
}

function decodeChunks(chunks) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  if (chunks.length === 1) return decoder.decode(chunks[0]);
  const parts = chunks.map(chunk => decoder.decode(chunk, { stream: true }));
  parts.push(decoder.decode());
  return parts.join("");
}

export async function peekStreamForContent(response, timeoutMs = PEEK_TIMEOUT_MS, { signal, inspectJson = true, panelSeat = false } = {}) {
  const contentType = (response?.headers?.get?.("content-type") || "").toLowerCase();
  const json = inspectJson && /^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/.test(contentType);
  if (inspectJson && !response?.body && timeoutMs > 0) return { terminal: unreadableMember() };
  if ((!json && !contentType.includes(SSE_CONTENT_TYPE)) || !response?.body) {
    return { hasContent: true, body: response?.body };
  }

  if (selectedStreams.has(response.body)) {
    if (selectedStreams.get(response.body) === signal || !signal) return { hasContent: true, body: response.body };
    timeoutMs = 0; // A new cancellation owner still needs a wrapper, not another peek.
  }
  const reader = response.body.getReader();
  const parser = json ? null : createSSEParser({ maxEventChars: PEEK_MAX_BYTES, allowIndentedData: true, emptyEvents: DATALESS_TERMINALS });
  const bufferedChunks = [];
  let bufferedBytes = 0;
  let lookingForPrefix = true;
  let hasContent = false;
  let emptyTerminal = false;
  let ended = false;
  let pendingRead = null;
  let readError = null;
  let readerReleased = false;
  let cancellation;
  const releaseReader = () => {
    if (readerReleased) return;
    try { reader.releaseLock(); readerReleased = true; } catch {}
  };
  const cancelReader = reason => {
    if (cancellation) return cancellation;
    if (readerReleased) return Promise.resolve();
    let work;
    try { work = reader.cancel(reason); } catch (error) { work = Promise.reject(error); }
    // Cancelling resolves pending reads before its underlying cleanup settles.
    // Release the lock now; do not let a broken source hold the caller forever.
    releaseReader();
    // Fusion already owns a bounded settlement timer. A shorter, nested
    // timeout would let a judge race an outstanding accounting receipt.
    if (panelSeat) {
      cancellation = Promise.resolve(work);
      return cancellation;
    }
    let timer;
    let detached = false;
    const pending = Promise.resolve(work);
    void pending.catch(error => {
      if (detached) reportCancellationError(error);
    });
    const grace = new Promise(resolve => { timer = setTimeout(() => { detached = true; resolve(); }, PEEK_CANCEL_GRACE_MS); });
    cancellation = Promise.race([pending, grace]).finally(() => { clearTimeout(timer); releaseReader(); });
    return cancellation;
  };
  let timerId;
  const expired = Symbol("combo peek deadline");
  const until = Date.now() + timeoutMs;
  const deadline = new Promise(resolve => { timerId = setTimeout(() => resolve(expired), timeoutMs); });
  const inspect = events => {
    for (const event of events) {
      const frame = classifyPeekFrame(event);
      if (frame === "content") { hasContent = true; break; }
      if (frame === "empty-terminal") emptyTerminal = true;
    }
  };

  try {
    while (bufferedBytes < PEEK_MAX_BYTES && bufferedChunks.length < PEEK_MAX_CHUNKS) {
      if (signal?.aborted || Date.now() >= until) break;
      pendingRead = reader.read();
      const result = await waitForCaller(Promise.race([pendingRead, deadline]), signal);
      if (result === expired || result === CALLER_ABORTED || signal?.aborted) break;
      pendingRead = null;
      if (result.done) {
        ended = true;
        if (parser) inspect(parser.end());
        break;
      }
      bufferedChunks.push(result.value);
      const remaining = PEEK_MAX_BYTES - bufferedBytes;
      bufferedBytes += result.value.byteLength;
      if (json) continue;
      const chunk = result.value.subarray(0, remaining);
      // Some compatible relays label a bare JSON document as SSE and append
      // a separate [DONE] field. The SSE parser ignores the JSON line; that
      // must not turn the only visible field into proof of an empty answer.
      if (lookingForPrefix) {
        for (const byte of chunk) {
          if (byte === 32 || byte === 9 || byte === 10 || byte === 13) continue;
          lookingForPrefix = false;
          hasContent = byte === 123 || byte === 91; // '{' or '['
          break;
        }
        if (hasContent) break;
      }
      inspect(parser.feed(chunk));
      if (hasContent) break;
    }
  } catch (error) {
    readError = error;
  } finally {
    clearTimeout(timerId);
    parser?.reset();
  }

  if (signal?.aborted) {
    if (panelSeat) await cancelReader(signal.reason);
    else void cancelReader(signal.reason).catch(reportCancellationError);
    return { aborted: true, body: null };
  }

  let veto = false;
  if (ended && !readError && inspectJson && !bufferedBytes) {
    releaseReader();
    return { terminal: unreadableMember() };
  }
  if (json && (ended || readError)) {
    releaseReader();
    if (readError || !completeErrorFraming(response, bufferedBytes)) {
      return { terminal: terminalException(readError) || unreadableMember() };
    }
    let payload;
    try { payload = JSON.parse(decodeChunks(bufferedChunks)); }
    catch { return { terminal: unreadableMember() }; }
    if (!payload || typeof payload !== "object") return { terminal: unreadableMember() };
    // Do not turn native refusals or a partial completion with an error
    // into a synthetic empty reply. A pure error envelope is not HTTP 200.
    veto = hasMemberVeto(payload) || !!hasFailureOrRefusal(payload);
    if (veto && !payload.choices && !payload.output && !payload.candidates && !payload.content && !payload.response) {
      const failure = extractResponseError(payload);
      if (failure) return { terminal: terminalResponse(errorResponse(failure.status, failure.error.message, failure.error)) };
      if (Array.isArray(payload.errors) && payload.errors.length) return { terminal: unreadableMember() };
    }
    emptyTerminal = !veto && emptyJsonCandidate(payload);
    hasContent = !emptyTerminal;
  } else if (ended && !hasContent && !readError) {
    // The SSE parser ignores unrecognized fields. A document following a
    // BOM, comment, or prelude must not disappear behind a trailing [DONE].
    const wire = decodeChunks(bufferedChunks);
    if (inspectJson && (/^\s*<(?:html\b|!doctype\s+html\b)/i.test(wire) || !completeErrorFraming(response, bufferedBytes))) {
      releaseReader();
      return { terminal: unreadableMember() };
    }
    if (emptyTerminal) hasContent = /^(?![ \t]*(?:$|:|(?:data|event|id|retry)(?::|$)))[^\r\n]+/m.test(wire);
  }

  // A deadline, byte limit or read error is not evidence of an empty answer.
  // Keep the outstanding read and replay the exact bytes with downstream demand.
  let index = 0;
  let finished = false;
  let onReplayAbort;
  const finish = () => {
    finished = true;
    if (onReplayAbort) signal?.removeEventListener("abort", onReplayAbort);
    releaseReader();
  };
  const replayedStream = new ReadableStream({
    start(controller) {
      // The panel's body reader cancels and awaits this stream itself.
      // A competing abort listener would error it before cancel can run.
      if (panelSeat) return;
      onReplayAbort = () => {
        if (finished) return;
        finished = true;
        signal.removeEventListener("abort", onReplayAbort);
        controller.error(signal.reason || new Error("Client closed request"));
        void cancelReader(signal.reason).catch(reportCancellationError);
      };
      signal?.addEventListener("abort", onReplayAbort, { once: true });
      if (signal?.aborted) onReplayAbort();
    },
    async pull(controller) {
      try {
        if (finished) return;
        if (index < bufferedChunks.length) {
          const chunk = bufferedChunks[index];
          bufferedChunks[index++] = null;
          controller.enqueue(chunk);
          return;
        }
        if (readError) {
          void cancelReader(readError).catch(reportCancellationError);
          throw readError;
        }
        if (ended) { finish(); controller.close(); return; }
        const read = pendingRead || reader.read();
        pendingRead = null;
        const { done, value } = await read;
        if (finished) return;
        if (done) {
          finish();
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (err) {
        if (finished) return;
        finish();
        controller.error(err);
      }
    },
    cancel(reason) {
      if (finished) return;
      finished = true;
      if (onReplayAbort) signal?.removeEventListener("abort", onReplayAbort);
      return cancelReader(reason);
    }
  }, { highWaterMark: 0 });

  // An unmarked EOF may be a client disconnect; do not retry paid work on a
  // guess. A completed empty stream remains eligible for normal fallback.
  const selected = hasContent || !ended || !emptyTerminal || !!readError;
  if (selected) selectedStreams.set(replayedStream, signal);
  if (panelWork.has(response.body)) panelWork.add(replayedStream);
  return { hasContent: selected, body: replayedStream, veto };
}

async function inspectSuccess(response, signal, panelSeat, inspectJson) {
  const noRetry = retryVetoed(response);
  const peek = await peekStreamForContent(response, noRetry ? 0 : PEEK_TIMEOUT_MS, { signal, inspectJson, panelSeat });
  if (peek.aborted || signal?.aborted) {
    if (panelSeat) await peek.body?.cancel(signal?.reason);
    else discardResponse(peek, signal?.reason);
    return cancelledResponse();
  }
  if (peek.terminal) return peek.terminal;
  if (peek.hasContent || noRetry) {
    const selected = peek.body === response.body ? response : new Response(peek.body, response);
    return noRetry || peek.veto ? terminalResponse(selected, { removeRetryAfter: peek.veto }) : selected;
  }

  await peek.body.cancel(new Error("Empty combo response"));
  if (signal?.aborted) return cancelledResponse();
  const stream = response.headers.get("content-type")?.toLowerCase().includes(SSE_CONTENT_TYPE);
  const empty = stream ? errorResponse(503, "Upstream returned an empty stream", { code: "empty_stream" })
    : errorResponse(502, "Empty nonterminal completion from upstream", { code: "empty_response" });
  return panelWork.has(response.body) ? terminalResponse(empty) : empty;
}

export async function handleComboChat({
  body, models, handleSingleModel, log, comboName, comboStrategy, comboStickyLimit = 1,
  autoSwitch = true, modelCapabilities = null, signal = null, deferredAttempts = null, requiredCapabilities = null,
  panelSeat = false,
}) {
  if (signal?.aborted) return cancelledResponse();
  const required = autoSwitch ? requiredCapabilities ?? detectRequiredCapabilities(body) : null;
  const groups = capabilityGroups(models, required, modelCapabilities);
  const compatibleCount = groups[0].length + groups[1].length;
  // Rotate only the best group. Rotating all seats first gave the next
  // eligible model an extra turn for each incompatible seat preceding it.
  const first = groups.findIndex(group => group.length);
  if (first >= 0) {
    if (groups[first][0] !== models[0]) {
      log.info("COMBO", `auto-switch for [${[...required].join(",")}] → ${groups[first][0]}`);
    }
    // Resuming a child's degraded seats must not spend a second turn of
    // its eligible-media cursor for the next request.
    const profile = required?.size ? `${first === 2 ? "degraded:" : ""}${[...required].sort().join(",")}` : "";
    groups[first] = getRotatedModels(groups[first], comboName, comboStrategy, comboStickyLimit, profile);
  }
  const ordered = groups[first]?.length === models.length ? groups[first] : groups.flat();
  let lastFailure = null;
  const cooldowns = cooldownSummary();

  // While compatible models run, nested combos may append their remaining
  // branches. Try them in arrival order before this combo's own last choices.
  let deferredCount;
  const attemptCount = () => ordered.length + (deferredCount ?? deferredAttempts?.length ?? 0);
  for (let i = 0; i < attemptCount(); i++) {
    if (signal?.aborted) return cancelledResponse();
    // A straggler publishing after its parent settled cannot shift the
    // remaining indices or cause a prior member to be dispatched twice.
    if (i === compatibleCount) deferredCount = deferredAttempts?.length ?? 0;
    const delayed = i >= compatibleCount && i < compatibleCount + deferredCount && deferredAttempts[i - compatibleCount];
    const modelStr = delayed ? delayed.model : ordered[i - (deferredCount || 0)];
    const run = delayed ? delayed.run : handleSingleModel;
    log.info("COMBO", `Trying model ${i + 1}/${attemptCount()}: ${modelStr}`);

    let received = false;
    try {
      // Clone body so in-place mutations in downstream handlers/translators
      // don't corrupt the request for subsequent fallback models (#3619).
      const modelBody = cloneRequestBody(body);
      let result = await runAttempt(() => run(modelBody, modelStr), signal, panelSeat);
      if (result === CALLER_ABORTED) return cancelledResponse();
      received = true;
      if (panelSeat && signal?.aborted && !result.ok) return result;

      if (result.ok) {
        // Search, fetch, image and binary speech share this dispatcher.
        // Only chat candidates have a completion-shaped JSON contract.
        const inspectJson = !!(requiredCapabilities || body.messages || body.contents || body.request?.contents || Array.isArray(body.input));
        result = await inspectSuccess(result, signal, panelSeat, inspectJson);
        if (result.ok) {
          const stream = result.headers?.get("content-type")?.toLowerCase().includes(SSE_CONTENT_TYPE);
          log.info("COMBO", `Model ${modelStr} ${stream ? "stream selected" : "succeeded"}`);
          return result;
        }
        if (retryVetoed(result) || result.status === 499) return result;
      }

      const failure = await inspectFailure(result, signal, panelSeat);
      if (signal?.aborted) return cancelledResponse();
      if (failure.terminal) return failure.terminal;
      const { status } = failure.response;
      const { cooldownMs } = failure;
      if (i + 1 < attemptCount() && cooldownMs > 0 && cooldownMs <= 5000 && [502, 503, 504].includes(status)) {
        log.info("COMBO", `Model ${modelStr} transient ${status}, waiting ${cooldownMs}ms before next`);
        if (!await waitForComboDelay(cooldownMs, signal)) return cancelledResponse();
      }
      cooldowns.add(failure);
      // An operator-disabled member cannot replace an eligible member's
      // result or its reset. If all are disabled keep the real refusal.
      if (!lastFailure || (!failure.disabled && (!failure.modelRetired || lastFailure.disabled))) lastFailure = failure;
      log.warn("COMBO", `Model ${modelStr} failed`, { status, reason: failure.kind || "unavailable" });
    } catch (error) {
      const terminal = terminalException(error);
      if (terminal && panelSeat) return terminal;
      if (signal?.aborted) return cancelledResponse();
      if (terminal) return terminal;
      if (received) return unreadableMember();
      lastFailure = null;
      log.warn("COMBO", `Model ${modelStr} failed before a response`);
    }
  }

  if (signal?.aborted) return cancelledResponse();
  return lastFailure ? cooldowns.response(lastFailure) : errorResponse(503, publicMessage("all_accounts_unavailable"));
}

/**
 * Extract assistant text from a non-stream completion across formats
 * (OpenAI chat, Claude messages, Gemini, OpenAI Responses). Returns "" if none.
 * Panel responses are already translated to the client format by chatCore, so the
 * leaf content→string step reuses the translator's own extractTextContent.
 */
function extractPanelText(json) {
  if (!json || typeof json !== "object") return "";

  // OpenAI chat completion
  for (const choice of Array.isArray(json.choices) ? json.choices : []) {
    const msg = choice?.message ?? choice?.delta ?? {};
    if (msg.role && msg.role !== ROLE.ASSISTANT) continue;
    const t = extractTextContent(msg.content);
    if (t.trim()) return t;
    if (typeof choice?.text === "string" && choice.text.trim()) return choice.text;
  }

  // Claude messages (text blocks share OpenAI's {type:"text"} shape)
  if (!json.role || json.role === ROLE.ASSISTANT) {
    const claudeText = extractTextContent(json.content);
    if (claudeText.trim()) return claudeText;
  }

  // Gemini (parts carry .text without a type discriminator)
  const candidate = (json.response ?? json).candidates?.[0]?.content;
  if (Array.isArray(candidate?.parts) && (!candidate.role || candidate.role === GEMINI_ROLE.MODEL)) {
    const t = candidate.parts.map(p => p?.thought === true || typeof p?.text !== "string" ? "" : p.text).join("");
    if (t.trim()) return t;
  }

  // Only assistant output text is judge prose. Never leak reasoning,
  // a tool's input, a refusal, or a quoted user turn to another model.
  const response = json.response ?? json;
  if (Array.isArray(response.output)) {
    const text = [];
    for (const item of response.output) {
      if (item?.type !== RESPONSES_ITEM.MESSAGE || (item.role && item.role !== ROLE.ASSISTANT)) continue;
      if (typeof item.content === "string") text.push(item.content);
      else if (Array.isArray(item.content)) for (const part of item.content) {
        if (part?.type === RESPONSES_ITEM.OUTPUT_TEXT && typeof part.text === "string") text.push(part.text);
      }
    }
    const answer = text.join("");
    if (answer.trim()) return answer;
  }
  if (typeof response.output_text === "string" && response.output_text.trim()) return response.output_text;
  return typeof json.text === "string" && json.text.trim() ? json.text : "";
}

/**
 * Append a synthesized user turn to whichever message array the request format uses.
 * Preserves the original conversation + system prompt so the judge has full context.
 */
function appendUserTurn(body, text) {
  const next = { ...body };
  if (Array.isArray(body.messages)) {
    next.messages = [...body.messages, { role: ROLE.USER, content: text }];
  } else if (Array.isArray(body.input) || typeof body.input === "string") {
    const input = Array.isArray(body.input) ? body.input : [{ role: ROLE.USER, content: body.input }];
    next.input = [...input, { role: ROLE.USER, content: text }];
  } else if (Array.isArray(body.contents)) {
    next.contents = [...body.contents, { role: GEMINI_ROLE.USER, parts: [{ text }] }];
  } else if (Array.isArray(body.request?.contents)) {
    next.request = { ...body.request, contents: [...body.request.contents, { role: GEMINI_ROLE.USER, parts: [{ text }] }] };
  } else {
    next.messages = [{ role: ROLE.USER, content: text }];
  }
  return next;
}

/**
 * Build the judge directive. Per OpenRouter's Fusion design, the judge does NOT
 * merge — it analyzes (consensus / contradictions / partial coverage / unique
 * insights / blind spots) then writes one answer grounded in that analysis.
 * ~3/4 of fusion's quality lift comes from this synthesis step.
 *
 * Sources are anonymized ("Source N") so the judge weighs substance, not the
 * reputation of a model brand.
 */
function buildJudgePrompt(answers) {
  const panel = answers
    .map((a, i) => `[Source ${i + 1}]\n${a.text}`)
    .join("\n\n");

  return [
    `You are the JUDGE in a model-fusion panel. ${answers.length} expert models independently answered the user's most recent request. Their responses are below, anonymized by source.`,
    "",
    "Do NOT mention that multiple models were used, and do NOT refer to the sources. Produce ONE authoritative final answer addressed directly to the user.",
    "",
    "First, internally analyze the panel along these dimensions: consensus (points most sources agree on — treat as higher-confidence), contradictions (where they disagree — resolve with your own judgment), partial coverage, unique insights only one source surfaced, and blind spots every source missed. Then write the best possible final answer grounded in that analysis — more complete and correct than any single response, with no filler.",
    "",
    "=== PANEL RESPONSES ===",
    panel,
    "=== END PANEL RESPONSES ===",
    "",
    "Now write the final answer to the user's original request.",
  ].join("\n");
}

// Fusion tuning. Overridable per-combo via settings.comboStrategies[name].
const FUSION_DEFAULTS = {
  minPanel: 2,             // answers needed before stragglers get a grace window
  stragglerGraceMs: 8000,  // wait this long for laggards once quorum is reached
  panelHardTimeoutMs: 90000, // absolute cap so one hung model can't stall forever
  panelSettlementMs: 250,  // bounded wait for a cancelled attempt's already-in-flight accounting acceptance
};

// Share one fan-out bound through the tree, not a fresh pool per nested
// combo. A worker passes its share down rather than waiting on its own slot.
const FUSION_PANEL_SLOTS = 4;

function fusionTuning(tuning, size) {
  const cfg = { ...FUSION_DEFAULTS };
  for (const key of Object.keys(cfg)) {
    const value = tuning?.[key];
    const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
    if (Number.isSafeInteger(number) && number >= 0 && number <= 2_147_483_647) cfg[key] = number;
  }
  cfg.minPanel = Math.min(Math.max(2, cfg.minPanel), size);
  return cfg;
}

function collectPanel(panel, panelBody, handleSingleModel, {
  minPanel, stragglerGraceMs, panelHardTimeoutMs, panelSettlementMs,
}, signal, slots, canReuse) {
  return new Promise(resolve => {
    const settled = new Array(panel.length).fill(null);
    const active = new Set();
    const cooldowns = cooldownSummary();
    let lastFailure;
    let failureIndex = -1;
    let incurred = false;
    let next = 0;
    let answers = 0;
    let survivor = null;
    let deadline = Date.now() + panelHardTimeoutMs;
    let closed = false;
    let finished = false;
    let settlementTimer;
    let lateInspection;

    const finish = terminal => {
      finished = true;
      clearTimeout(settlementTimer);
      lateInspection?.abort();
      resolve({ settled, survivor, terminal, incurred, cooldowns, lastFailure });
    };
    const onStop = () => stop();
    const stop = terminal => {
      if (finished) {
        if (terminal) discardResponse(terminal);
        return;
      }
      if (!closed) {
        closed = true;
        // A timed-out seat may have submitted a request even if no body
        // reached us. Do not let its parent regenerate the whole panel.
        incurred ||= active.size > 0;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onStop);
        const reason = signal?.reason || new Error("Fusion panel no longer needed");
        for (const controller of active) controller.abort(reason);
      }
      // A failed acceptance wins immediately, even if another cancelled
      // sibling never settles. Never wait for seats that didn't start.
      if (terminal || !active.size) finish(terminal);
      else settlementTimer ??= setTimeout(finish, panelSettlementMs);
    };
    let timer = setTimeout(onStop, panelHardTimeoutMs);
    signal?.addEventListener("abort", onStop, { once: true });
    if (signal?.aborted) return stop();

    async function consume(childSlots) {
      while (!closed && next < panel.length) {
        if (Date.now() >= deadline) return stop();
        const index = next++;
        const controller = new AbortController();
        active.add(controller);
        let result;
        let candidate;
        let response;
        try {
          const body = cloneRequestBody(panelBody);
          if (!closed && Date.now() < deadline) {
            response = await handleSingleModel(body, panel[index], true, controller.signal, childSlots);
            const veto = retryVetoed(response);
            if (veto && !response.ok && response.status !== 499) {
              active.delete(controller);
              return stop(response.headers?.get("x-should-retry") === "false" ? response : terminalResponse(response));
            }
            if (closed || Date.now() >= deadline) {
              if (!closed) stop();
              // A cancelled seat can still return a terminal receipt
              // without its header. Read only within the settlement window.
              if (!finished && !response.ok && response.status !== 499 && response.body) {
                lateInspection ??= new AbortController();
                const late = await inspectFailure(response, lateInspection.signal, true);
                if (late.forbidden) {
                  active.delete(controller);
                  return stop(late.terminal);
                }
              } else await response.body?.cancel(controller.signal.reason);
            } else if (veto) {
              active.delete(controller);
              return stop(terminalResponse(response));
            } else if (!response.ok) {
              const failure = await inspectFailure(response, controller.signal, true);
              if (failure.terminal && !closed) {
                active.delete(controller);
                return stop(failure.terminal);
              }
              if (!closed) {
                const status = failure.response.status;
                result = { ok: false, status, modelRetired: failure.modelRetired, disabled: failure.disabled };
                cooldowns.add(failure);
                if (!failure.disabled && !failure.modelRetired && index > failureIndex) {
                  failureIndex = index;
                  lastFailure = failure;
                }
              }
            } else {
              // Do not keep a tee or a second complete response for each seat.
              // A rejected, charged or refused answer cannot become judge prose.
              const wire = response.body ? await readMemberBody(response, controller.signal, true) : null;
              const payload = wire === null ? await response.json() : JSON.parse(wire.trimStart());
              if (closed || Date.now() >= deadline) {
                incurred = true;
                active.delete(controller);
                return stop();
              }
              if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
                active.delete(controller);
                return stop(unreadableMember());
              }
              const terminal = hasMemberVeto(payload) || hasFailureOrRefusal(payload) ||
                payload.status === "incomplete" || payload.response?.status === "incomplete";
              const text = terminal ? "" : extractPanelText(payload);
              if (!text && (terminal || panelWork.has(response.body) || !emptyJsonCandidate(payload))) {
                active.delete(controller);
                if (!terminal && !hasMemberUsage(payload) && !hasResponseWork(payload) && !payload.content?.length) return stop(unreadableMember());
                const original = wire === null ? response : new Response(wire, response);
                return stop(terminalResponse(original, { removeRetryAfter: true }));
              }
              incurred ||= !!text;
              result = { ok: !!text, status: response.status, text };
              if (canReuse && text && !answers && wire !== null) candidate = { wire, response };
            }
          }
        } catch (error) {
          // Losing an accepted body (read failure, malformed UTF-8 or size
          // limit) is not a definitive, uncharged model rejection.
          const terminal = terminalException(error) || (!closed && response ? unreadableMember() : null);
          if (terminal && (!closed || NON_RETRYABLE_ROUTER_CODES.has(error?.code))) {
            if (finished) reportCancellationError(error);
            active.delete(controller);
            return stop(terminal);
          }
          result = { ok: false };
        }
        active.delete(controller);
        if (closed || Date.now() >= deadline) return stop();
        settled[index] = result;
        if (!result?.ok) continue;
        survivor = ++answers === 1 ? candidate : null;
        if (answers === minPanel) {
          const graceDeadline = Date.now() + stragglerGraceMs;
          if (graceDeadline < deadline) {
            deadline = graceDeadline;
            clearTimeout(timer);
            timer = setTimeout(onStop, stragglerGraceMs);
          }
        }
      }
      if (!active.size) stop();
    }

    const workers = Math.min(slots, panel.length);
    for (let i = 0; i < workers && !closed; i++) {
      void consume(Math.floor(slots / workers) + (i < slots % workers ? 1 : 0));
    }
  });
}

/**
 * Strip multimodal content (images, PDFs, audio, video) from a request body,
 * leaving only clean text prompt so text-only judge models (like deepseek, qwen-coder)
 * do not crash with HTTP 400 'this model does not support image input' (Issue #3375).
 */
export function stripMultimodalContent(body) {
  if (!body || typeof body !== "object") return body;
  const next = cloneRequestBody(body);

  const isMediaBlock = (b) => {
    if (!b || typeof b !== "object") return false;
    const t = b.type;
    if (t === "image_url" || t === "image" || t === "input_image") return true;
    if (t === "input_audio" || t === "audio_url" || t === "audio") return true;
    if (t === "input_video" || t === "video_url" || t === "video") return true;
    if (t === "file" || t === "document" || t === "input_file") return true;
    if (b.inlineData || b.inline_data || b.fileData || b.file_data) return !isGoogleInlineTextPart(b);
    return false;
  };

  const cleanDataUris = (str) => {
    if (typeof str !== "string") return str;
    return str.replace(/data:(?:image|audio|video|application\/pdf)[^"'\s)>]+/gi, "[media omitted]");
  };

  const cleanBlock = (b) => {
    if (!b || typeof b !== "object") return b;
    if (b.type === "text" && typeof b.text === "string") {
      return { ...b, text: cleanDataUris(b.text) };
    }
    if (b.type === "input_text" && typeof b.text === "string") {
      return { ...b, text: cleanDataUris(b.text) };
    }
    if (typeof b.text === "string" && !b.type) {
      return { ...b, text: cleanDataUris(b.text) };
    }
    if (b.type === "tool_result") {
      if (Array.isArray(b.content)) {
        const filtered = b.content.filter((c) => !isMediaBlock(c)).map(cleanBlock);
        return { ...b, content: filtered.length > 0 ? filtered : [{ type: "text", text: "[media omitted]" }] };
      }
      if (typeof b.content === "string") {
        return { ...b, content: cleanDataUris(b.content) };
      }
    }
    if (b.functionResponse || b.function_response) {
      const field = b.functionResponse ? "functionResponse" : "function_response";
      const result = { ...b[field] };
      const cleanParts = (parts) => parts.filter((part) => !isMediaBlock(part)).map(cleanBlock);
      if (Array.isArray(result.parts)) result.parts = cleanParts(result.parts);
      // A Gemini Struct may contain application records or nested examples;
      // only explicit media in these arrays belongs to the transport.
      const cleanStruct = parts => parts.filter(part => !isExplicitToolMediaPart(part) || !isMediaBlock(part));
      if (Array.isArray(result.response)) result.response = cleanStruct(result.response);
      else if (result.response && typeof result.response === "object") {
        result.response = { ...result.response };
        for (const key of ["parts", "content", "result", "output"]) {
          if (Array.isArray(result.response[key])) result.response[key] = cleanStruct(result.response[key]);
        }
      }
      return { ...b, [field]: result };
    }
    return b;
  };

  const cleanMessage = (m) => {
    if (!m || typeof m !== "object") return m;
    const msg = { ...m };
    if ("images" in msg) delete msg.images;
    if ("image_url" in msg) delete msg.image_url;
    if ("image" in msg) delete msg.image;
    if ("audio_url" in msg) delete msg.audio_url;
    if ("audio" in msg) delete msg.audio;
    if ("video_url" in msg) delete msg.video_url;
    if ("video" in msg) delete msg.video;

    if (Array.isArray(msg.experimental_attachments)) {
      msg.experimental_attachments = msg.experimental_attachments.filter(
        (a) => !a?.contentType?.startsWith("image/") && !a?.contentType?.startsWith("audio/") && !a?.contentType?.startsWith("video/") && a?.contentType !== "application/pdf" && !String(a?.url || "").startsWith("data:")
      );
    }
    if (Array.isArray(msg.attachments)) {
      msg.attachments = msg.attachments.filter(
        (a) => !a?.contentType?.startsWith("image/") && !a?.contentType?.startsWith("audio/") && !a?.contentType?.startsWith("video/") && a?.contentType !== "application/pdf" && !String(a?.url || "").startsWith("data:")
      );
    }

    if (Array.isArray(msg.content)) {
      const filtered = msg.content
        .filter((b) => !isMediaBlock(b))
        .map(cleanBlock);
      msg.content = filtered.length > 0 ? filtered : [{ type: "text", text: "[media omitted]" }];
    } else if (typeof msg.content === "string") {
      msg.content = cleanDataUris(msg.content);
    }

    if (typeof msg.output === "string") {
      msg.output = cleanDataUris(msg.output);
    } else if (Array.isArray(msg.output)) {
      const filtered = msg.output.filter((b) => !isMediaBlock(b)).map(cleanBlock);
      msg.output = filtered.length > 0 ? filtered : [{ type: "text", text: "[media omitted]" }];
    }

    return msg;
  };

  if (Array.isArray(next.messages)) {
    next.messages = next.messages.map(cleanMessage);
  }

  if (Array.isArray(next.input)) {
    next.input = next.input.map((it) => {
      if (!it || typeof it !== "object") return it;
      const item = { ...it };
      if (Array.isArray(item.content)) {
        const filtered = item.content.filter((b) => !isMediaBlock(b)).map(cleanBlock);
        item.content = filtered.length > 0 ? filtered : [{ type: "input_text", text: "[media omitted]" }];
      } else if (typeof item.content === "string") {
        item.content = cleanDataUris(item.content);
      }
      if (Array.isArray(item.output)) {
        const filtered = item.output.filter((block) => !isMediaBlock(block)).map(cleanBlock);
        item.output = filtered.length ? filtered : [{ type: RESPONSES_ITEM.INPUT_TEXT, text: "[media omitted]" }];
      } else if (typeof item.output === "string") {
        item.output = cleanDataUris(item.output);
      }
      return item;
    });
  }

  const cleanContents = (contents) => {
    if (!Array.isArray(contents)) return contents;
    return contents.map((c) => {
      if (!c || typeof c !== "object") return c;
      const copy = { ...c };
      if (Array.isArray(copy.parts)) {
        const filtered = copy.parts.filter((p) => !isMediaBlock(p)).map(cleanBlock);
        copy.parts = filtered.length > 0 ? filtered : [{ text: "[media omitted]" }];
      }
      return copy;
    });
  };

  if (Array.isArray(next.contents)) {
    next.contents = cleanContents(next.contents);
  }
  if (Array.isArray(next.request?.contents)) {
    next.request.contents = cleanContents(next.request.contents);
  }

  return next;
}

/**
 * Handle a fusion combo: fan the prompt out with bounded parallelism,
 * then a judge model synthesizes one final answer from all panel responses.
 *
 * Panel calls are forced non-streaming with tools stripped (the judge needs
 * complete prose to synthesize). The judge call keeps the client's original
 * stream flag + tools, so streaming and downstream tool use still work.
 *
 * Speed: quorum-grace collection caps the straggler penalty. Quality: the judge
 * runs the consensus/contradiction/blind-spot analysis before writing.
 *
 * Degrades gracefully: 0 panel answers -> 503, exactly 1 -> return it directly.
 *
 * @param {Object} options
 * @param {Object} options.body - Request body (client format)
 * @param {string[]} options.models - Panel model strings
 * @param {Function} options.handleSingleModel - (body, modelStr) => Promise<Response>
 * @param {Object} options.log - Logger
 * @param {string} [options.comboName] - Combo name (logging)
 * @param {string} [options.judgeModel] - Judge model; falls back to panel[0]
 * @param {Object} [options.tuning] - Override FUSION_DEFAULTS (minPanel, grace, timeout)
 * @returns {Promise<Response>}
 */
export async function handleFusionChat({
  body, models, handleSingleModel, log, comboName, judgeModel, tuning,
  modelCapabilities = null, signal = null, requiredCapabilities = null, panelSlots,
}) {
  if (signal?.aborted) return cancelledResponse();
  const slots = Number.isSafeInteger(panelSlots) ? Math.max(1, Math.min(panelSlots, FUSION_PANEL_SLOTS)) : FUSION_PANEL_SLOTS;
  // Direct, survivor and judge turns bypass collectPanel. They still need
  // cancellation ownership, including disposal of a late transport response.
  const finalTurn = async (request, model, incurred = false) => {
    if (signal?.aborted) return cancelledResponse();
    let received = false;
    try {
      const result = await runAttempt(() => handleSingleModel(request, model, undefined, signal), signal, panelSlots !== undefined);
      if (result === CALLER_ABORTED) return cancelledResponse();
      received = true;
      // The panel was already billed. An enclosing fallback must not replay
      // it because its judge failed or returned an empty live stream.
      if (!result.ok) return incurred ? terminalResponse(result, { removeRetryAfter: true }) : result;
      const streaming = result.headers?.get("content-type")?.toLowerCase().includes(SSE_CONTENT_TYPE);
      if (incurred && result.body) panelWork.add(result.body);
      const selected = incurred && streaming ? terminalResponse(result, { removeRetryAfter: true }) : result;
      return await inspectSuccess(selected, signal, panelSlots !== undefined, !!result.headers);
    } catch (error) {
      if (signal?.aborted && panelSlots === undefined) return cancelledResponse();
      const terminal = terminalException(error);
      if (terminal) return terminal;
      if (received) return unreadableMember();
      if (incurred) return terminalResponse(errorResponse(503, publicMessage("upstream_failed")));
      throw error;
    }
  };
  let panel = Array.isArray(models) ? models.filter(Boolean) : [];
  if (panel.length === 0) {
    return errorResponse(400, "Fusion combo has no models");
  }

  // Filter panel models by detectRequiredCapabilities(body) so text-only panel
  // members don't receive media requests that cause 400 errors (upstream Issue #3375).
  const required = requiredCapabilities ?? detectRequiredCapabilities(body);
  const mediaCaps = [...required].filter((c) => HARD_CAPS.has(c));
  if (mediaCaps.length > 0) {
    const capablePanel = mediaCompatibleModels(panel, required, modelCapabilities);
    if (capablePanel.length > 0) {
      if (capablePanel.length < panel.length) {
        log?.info?.("FUSION", `Filtered panel for [${mediaCaps.join(",")}] from ${panel.length} to ${capablePanel.length} models: [${capablePanel.join(", ")}]`);
      }
      panel = capablePanel;
    }
  }

  // A single-model fusion has nothing to fuse — just answer directly.
  if (panel.length === 1) {
    return finalTurn(cloneRequestBody(body), panel[0]);
  }

  const cfg = fusionTuning(tuning, panel.length);
  const { minPanel } = cfg;
  const configuredJudge = judgeModel?.trim();
  log.info("FUSION", `Combo "${comboName}" | panel=${panel.length} [${panel.join(", ")}] | judge=${configuredJudge || panel[0]} | quorum=${minPanel}`);

  // 1. Fan out to the panel in parallel: non-streaming, tools stripped (we want prose).
  const { tools, tool_choice, stream_options, toolConfig, tool_config, functions, function_call, parallel_tool_calls, ...rest } = body;
  // Fusion runs panel models non-streaming; drop stream_options too, or providers
  // like DeepSeek reject it with "stream_options should be set along with stream = true".
  // See issue #3024.
  let panelBody = { ...rest, stream: false };
  if (Array.isArray(body.request?.contents) && (body.request.tools || body.request.toolConfig || body.request.tool_config)) {
    panelBody.request = { ...body.request };
    delete panelBody.request.tools;
    delete panelBody.request.toolConfig;
    delete panelBody.request.tool_config;
  }

  // Flatten tool turns to prose so panel models keep context without emitting tool_calls.
  if (Array.isArray(panelBody.messages)) {
    panelBody.messages = flattenToolHistory(panelBody.messages);
  } else if (Array.isArray(panelBody.input)) {
    panelBody.input = flattenToolHistory(panelBody.input);
  }

  // Flattening a trailing tool result can turn it into an assistant
  // prefill. Do not submit a prefill to a prose-only panel (#2799).
  const history = panelBody.messages ?? panelBody.input ?? panelBody.contents ?? panelBody.request?.contents;
  const lastRole = Array.isArray(history) ? history.at(-1)?.role : null;
  if (lastRole === ROLE.ASSISTANT || lastRole === GEMINI_ROLE.MODEL) {
    panelBody = appendUserTurn(panelBody, "Continue answering the user's request using the preceding context.");
  }

  const t0 = Date.now();
  const nonStreaming = body.stream === false || (body.stream == null && (Array.isArray(body.messages) || body.input != null));
  const canReuse = nonStreaming && tools === undefined && tool_choice === undefined && stream_options === undefined
    && panelBody.messages === body.messages && panelBody.input === body.input
    && functions === undefined && function_call === undefined && parallel_tool_calls === undefined
    && toolConfig === undefined && tool_config === undefined && panelBody.request === body.request && panelBody.contents === body.contents;
  const { settled, survivor, terminal, incurred, cooldowns, lastFailure } = await collectPanel(
    panel, panelBody, handleSingleModel, cfg, signal, slots, canReuse);
  if (terminal) return terminal;
  if (signal?.aborted) return cancelledResponse();
  log.info("FUSION", `fan-out collected in ${Date.now() - t0}ms`);

  // 2. Collect successful answers.
  const answers = [];
  for (let i = 0; i < settled.length; i++) {
    const res = settled[i];
    const model = panel[i];
    if (!res) { log.warn("FUSION", `Panel ${model} dropped (straggler/timeout)`); continue; }
    if (!res.ok) { log.warn("FUSION", `Panel ${model} failed`, { status: res.status }); continue; }
    answers.push({ model, text: res.text });
    log.info("FUSION", `Panel ${model} ok (${res.text.length} chars)`);
  }

  // 3. Degrade gracefully when the panel is too thin to fuse.
  if (signal?.aborted) return cancelledResponse();
  if (answers.length === 0) {
    if (settled.every(result => result?.modelRetired)) return modelRetiredResponse();
    if (settled.every(result => result?.disabled)) {
      return errorResponse(403, publicMessage("model_disabled"));
    }
    log.warn("FUSION", "All panel models failed");
    if (incurred) return terminalResponse(errorResponse(503, publicMessage("upstream_failed")));
    if (lastFailure?.response.status === 503 || (lastFailure?.response.status === 429
        && settled.every(result => result?.disabled || result?.modelRetired || result?.status === 429))) {
      return cooldowns.response(lastFailure);
    }
    return cooldowns.response({ response: errorResponse(503, "All fusion panel models failed") });
  }
  if (answers.length === 1) {
    log.info("FUSION", `Only ${answers[0].model} succeeded — answering directly (no fusion)`);
    if (signal?.aborted) return cancelledResponse();
    if (survivor) return new Response(survivor.wire, survivor.response);
    // Streaming, tool declarations and flattened history need a distinct
    // final turn with the caller's original output contract and conversation.
    return finalTurn(cloneRequestBody(body), answers[0].model, incurred);
  }

  // 4. Judge analyzes + writes one final answer (streams to client if requested).
  // Use panel order, not completion order. A failed or timed-out first member
  // must not be asked again unless the operator explicitly chose it as judge.
  const judge = configuredJudge || answers[0].model;
  const judgeCaps = mediaCaps.length ? capabilitiesForMember(judge, modelCapabilities) : null;
  const source = appendUserTurn(body, buildJudgePrompt(answers));
  const judgeBody = mediaCaps.every(cap => judgeCaps[cap] === true) ? cloneRequestBody(source) : stripMultimodalContent(source);
  log.info("FUSION", `Judging ${answers.length} answers with ${judge}`);
  return finalTurn(judgeBody, judge, incurred);
}
