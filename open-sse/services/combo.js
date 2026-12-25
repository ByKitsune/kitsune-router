/**
 * Shared combo (model combo) handling with fallback support
 */

import { checkFallbackError, classifyAvailabilityError, extractResetsAtMs, retryAfterDateMs } from "./accountFallback.js";
import { FALLBACK_SCOPE, MIXED_COOLDOWN_MESSAGE, NON_RETRYABLE_ROUTER_CODES, NONFINAL_CHAT_FINISH_REASONS, UPSTREAM_ERROR_BODY_TIMEOUT_MS } from "../config/errorConfig.js";
import { RETRY_INSPECTION, retryVetoed, hasExplicitVeto, UPSTREAM_DELIVERY_UNCONFIRMED } from "../config/accountTransport.js";
import { createErrorResult, errorResponse, MAX_UPSTREAM_ACCOUNTING_BYTES, modelRetiredResponse, parseErrorJson, unavailableResponse } from "../utils/error.js";
import { publicMessage } from "../utils/clientErrors.js";
import { hasIncurredUsage, hasResponseWork } from "../utils/incurredUsage.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { getCapabilitiesForModel } from "../providers/capabilities.js";
import { extractTextContent } from "../translator/formats/gemini.js";
import { getOpenAIResponsesEventName, isOpenAIResponsesTerminalEvent } from "../utils/responsesStreamHelpers.js";
import { extractReasoningText } from "../translator/concerns/reasoning.js";
import { hasInvalidUsageCounters } from "../translator/concerns/usage.js";
import { isExplicitToolMediaPart, isGoogleInlineTextPart } from "../translator/concerns/multimodal.js";
import { CLAUDE_BLOCK, CLAUDE_STOP, GEMINI_FINISH, GEMINI_ROLE, OPENAI_FINISH, RESPONSES_ITEM, ROLE } from "../translator/schema/index.js";
import { cloneRequestBody } from "../utils/requestBody.js";
import { createSSEParser, SSE_LIMITS } from "../utils/sse.js";
import { CACHE_LIMITS, setBounded } from "../utils/boundedCache.js";

// Hard capabilities = input modalities; missing one drops request data (e.g. image
// stripped). Must be prioritized. Soft (e.g. search) only degrades a feature.
const HARD_CAPS = new Set(["vision", "pdf", "audioInput", "videoInput"]);

// Prefixes used when flattening tool turns into plain prose for panel models.
const TOOL_CALL_PREFIX = "[Called tools: ";
const TOOL_RESULT_PREFIX = "[Tool result: ";

// Flatten tool turns into prose so panel models keep the context but can't loop
// on tools: drop the request's tools, turn tool/function results into assistant
// text, and inline assistant tool_calls names instead of the structured field.
function flattenToolMessage(msg) {
  if (msg.role === "tool" || msg.role === "function") {
    return { role: "assistant", content: `${TOOL_RESULT_PREFIX}${extractTextContent(msg.content) || String(msg.content ?? "")}]` };
  }
  if (msg.role === "assistant" && Array.isArray(msg.tool_calls)) {
    const { tool_calls, ...rest } = msg;
    const names = tool_calls.map((c) => c?.function?.name || c?.name || "tool").join(", ");
    const base = extractTextContent(rest.content) || (typeof rest.content === "string" ? rest.content : "");
    return { ...rest, content: `${base}${base ? "\n" : ""}${TOOL_CALL_PREFIX}${names}]` };
  }
  if (!Array.isArray(msg.content) || !msg.content.some(c => c.type === "tool_use" || c.type === "tool_result")) return msg;
  const textParts = [];
  const toolNames = [];
  const toolResults = [];
  for (const block of msg.content) {
    if (block.type === "text" && block.text) textParts.push(block.text);
    if (block.type === "tool_use") toolNames.push(block.name || "tool");
    if (block.type === "tool_result") toolResults.push(extractTextContent(block.content) || String(block.content ?? ""));
  }
  if (toolNames.length) textParts.push(`${TOOL_CALL_PREFIX}${toolNames.join(", ")}]`);
  if (toolResults.length) textParts.push(`${TOOL_RESULT_PREFIX}${toolResults.join("\n")}]`);
  return { ...msg, content: textParts.join("\n") };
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
    if (Array.isArray(b.functionResponse?.parts)) scanContent(b.functionResponse.parts);
    if (b.functionResponse?.response) {
      const resp = b.functionResponse.response;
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
    tool?.type === "function" || tool?.function || tool?.functionDeclarations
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

function cancelledResponse() {
  return errorResponse(499, "Client Closed Request", { code: "client_aborted" });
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
  if (!signal?.aborted || (panelSeat && !result.ok && retryVetoed(result))) return result;
  discardResponse(result, signal.reason);
  return CALLER_ABORTED;
}

function terminalException(error) {
  const code = error?.code;
  if (code === "client_aborted" || Number(error?.status) === 499) return cancelledResponse();
  if (typeof code === "string" && NON_RETRYABLE_ROUTER_CODES.has(code)) {
    return errorResponse(503, publicMessage("upstream_failed"), { code });
  }
  if (code === UPSTREAM_DELIVERY_UNCONFIRMED || hasExplicitVeto(error) || hasResponseWork(error) || hasScopedUsage(error?.message)) {
    return terminalResponse(errorResponse(503, publicMessage("upstream_failed")));
  }
  return null;
}

// Error bodies are normally small, locally generated JSON. Read one bounded
// copy instead of teeing the upstream: cancelling just one tee branch leaves
// the source and the clone's JSON reader alive after a caller disconnect.
async function readMemberBody(response, signal, panel = false) {
  if (!response.body) return "";
  const maxBytes = response.ok ? SSE_LIMITS.eventChars : MAX_UPSTREAM_ACCOUNTING_BYTES;
  const maxChunks = response.ok ? SSE_LIMITS.outputItems : RETRY_INSPECTION.maxChunks;
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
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
  const timer = panel ? null : setTimeout(cancel, UPSTREAM_ERROR_BODY_TIMEOUT_MS);
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    signal?.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (cancellation) throw new Error("Combo error body timed out");
      if (done) {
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
  const body = wire ? parseErrorJson(wire) : null;
  const error = body?.error;
  const rawCode = error?.code ?? body?.code;
  const code = typeof rawCode === "string" ? rawCode.trim().toLowerCase() : "";
  const type = error?.type ?? (body?.type !== "error" ? body?.type : null);
  const value = error?.message ?? body?.message ?? error;
  const message = typeof value === "string" ? value : response.statusText || "";
  const evidence = { message, code, type };
  const uncertain = body === undefined && wire.trim() && (/json|event-stream/i.test(response.headers.get("content-type"))
    || /^\s*(?:[\[{]|upstream error:|data:|event:)/i.test(wire));
  const forbidden = NON_RETRYABLE_ROUTER_CODES.has(code) || hasExplicitVeto(body) || hasResponseWork(body)
    || hasScopedUsage(body?.message) || hasResponseWork(body?.data?.response) || uncertain || Array.isArray(body);
  const original = () => new Response(wire || null, response);
  if (forbidden || noRetry) return { terminal: terminalResponse(original(), { removeRetryAfter: forbidden }) };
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
  const neutral = code === "service_unavailable" && message.startsWith(publicMessage("all_accounts_unavailable"))
    && /^ \(retry after \d+s\)$/.test(message.slice(publicMessage("all_accounts_unavailable").length));
  return { response: result, kind, code, disabled, neutral, reset: reset || null, cooldownMs: kind || reset || resetsAtMs ? 0 : cooldownMs };
}

// Keep only the earliest useful response plus the last failure, never the
// entire panel. A reset belongs to its own reason, not to a disabled route or
// to an unrelated validation error. An ordinary transport 503 is not quota.
function cooldownSummary() {
  let quota = false;
  let capacity = false;
  let earliest = null;
  let deadline = null;
  return {
    add(failure) {
      const { kind, reset } = failure;
      quota ||= kind === "quota" || kind === "mixed";
      capacity ||= kind === "capacity" || kind === "mixed";
      if (reset && (!deadline || reset < deadline)) {
        deadline = reset;
        earliest = failure;
      }
    },
    response(last) {
      const status = last.response.status;
      if (last.code === "attempt_budget_exhausted") return last.response;
      if (quota && capacity && (status === 429 || status === 503)) {
        return unavailableResponse(503, MIXED_COOLDOWN_MESSAGE, deadline ? new Date(deadline).toISOString() : null, true);
      }
      if (status !== 429 && status !== 503) return last.response;
      const opening = earliest && earliest.kind === last.kind && earliest.response.status === status ? earliest : last;
      if (opening.neutral && opening.reset !== deadline) {
        return unavailableResponse(status, publicMessage("all_accounts_unavailable"), new Date(deadline).toISOString(), true);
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
  if (event.event === "error") return "content";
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
  if (isOpenAIResponsesTerminalEvent(type, parsed) || hasFailureOrRefusal(parsed) || hasMemberUsage(parsed)) return "content";

  let emptyTerminal = type === "message_stop";
  for (const choice of Array.isArray(parsed.choices) ? parsed.choices : []) {
    if (choice?.finish_reason === OPENAI_FINISH.STOP) emptyTerminal = true;
    if (hasChatOutput(choice?.delta) || hasChatOutput(choice?.message) || nonEmptyString(choice?.text)) return "content";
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
    if (nonEmptyString(block?.text) || block?.type === CLAUDE_BLOCK.TOOL_USE || block?.type === CLAUDE_BLOCK.SERVER_TOOL_USE) return "content";
    if (block?.type === CLAUDE_BLOCK.REDACTED_THINKING && nonEmptyString(block.data)) return "content";
    if (block?.type === CLAUDE_BLOCK.THINKING && (nonEmptyString(block.thinking) || nonEmptyString(block.signature))) return "content";
  }

  if (type === "response.output_item.done" || type === "response.content_part.done" || type === "response.output_text.done") return "content";
  if (type === "response.output_item.added" && parsed.item?.type !== RESPONSES_ITEM.MESSAGE) return "content";
  if (parsed.item?.content?.length || parsed.response?.output?.length || parsed.output?.length) return "content";
  if (typeof type === "string" && type.endsWith(".delta") && nonEmptyString(parsed.delta)) return "content";

  const candidates = parsed.candidates || parsed.response?.candidates;
  if (Array.isArray(candidates) && candidates.some(candidate =>
    candidate?.finishReason || candidate?.finish_reason || candidate?.content?.parts?.length)) return "content";

  if (hasChatOutput(parsed.message) || parsed.content?.length || nonEmptyString(parsed.response) || nonEmptyString(parsed.text)) return "content";
  if (hasExplicitVeto(parsed) || (typeof parsed.message === "string" && parsed.message)) return "content";

  return emptyTerminal ? "empty-terminal" : null;
}

function nonEmptyString(v) {
  return typeof v === "string" && v.length > 0;
}

function hasChatOutput(message) {
  return message && (message.content?.length || extractReasoningText(message) || nonEmptyString(message.refusal)
    || message.reasoning_details?.length || message.provider_specific_fields?.reasoning_details?.length
    || message.tool_calls?.length || message.function_call || message.images?.length || message.audio);
}

function hasFailureOrRefusal(frame) {
  const candidates = frame?.response?.candidates ?? frame?.candidates;
  return frame?.error || frame?.response?.error || frame?.data?.error || frame?.type === "error"
    || frame?.status === "failed" || frame?.status === "cancelled" || frame?.response?.status === "failed" || frame?.type === "response.failed"
    || (Array.isArray(frame?.output) && frame.output.some(item => Array.isArray(item?.content)
      && item.content.some(part => part?.type === RESPONSES_ITEM.REFUSAL)))
    || frame?.stop_reason === CLAUDE_STOP.REFUSAL || frame?.delta?.stop_reason === CLAUDE_STOP.REFUSAL
    || frame?.promptFeedback?.blockReason || frame?.response?.promptFeedback?.blockReason
    || (Array.isArray(candidates) && candidates.some(c => {
      const reason = c?.finishReason ?? c?.finish_reason;
      return reason && reason !== GEMINI_FINISH.STOP && reason !== GEMINI_FINISH.MAX_TOKENS;
    }))
    || (Array.isArray(frame?.choices) && frame.choices.some(c => c?.error || c?.delta?.error || c?.message?.error
      || c?.message?.refusal || c?.delta?.refusal || c?.finish_reason === OPENAI_FINISH.CONTENT_FILTER
      || c?.native_finish_reason === OPENAI_FINISH.CONTENT_FILTER));
}

// Inspect only known accounting containers: echoed request/token limits and
// numbers in tool arguments or provider diagnostics are not usage evidence.
function hasScopedUsage(source) {
  if (!source || typeof source !== "object") return false;
  const usage = source.usage;
  return hasIncurredUsage(usage) || hasInvalidUsageCounters(usage)
    || hasIncurredUsage(source.usageMetadata) || hasIncurredUsage(source.usage_metadata)
    || hasIncurredUsage(source.cpaUsageMetadata) || hasIncurredUsage(source.cpa_usage_metadata)
    || hasIncurredUsage(source.x_groq?.usage);
}

function hasMemberUsage(frame) {
  return hasScopedUsage(frame) || hasScopedUsage(frame?.response) || hasScopedUsage(frame?.message)
    || hasScopedUsage(frame?.error) || hasScopedUsage(frame?.data) || hasScopedUsage(frame?.data?.response);
}

export async function peekStreamForContent(response, timeoutMs = PEEK_TIMEOUT_MS, { signal } = {}) {
  const contentType = (response?.headers?.get?.("content-type") || "").toLowerCase();
  if (!contentType.includes(SSE_CONTENT_TYPE) || !response?.body) {
    return { hasContent: true, body: response?.body };
  }

  if (selectedStreams.has(response.body)) {
    if (selectedStreams.get(response.body) === signal || !signal) return { hasContent: true, body: response.body };
    timeoutMs = 0; // A new cancellation owner still needs a wrapper, not another peek.
  }
  const reader = response.body.getReader();
  const parser = createSSEParser({ maxEventChars: PEEK_MAX_BYTES });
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
    let work;
    try { work = reader.cancel(reason); } catch (error) { work = Promise.reject(error); }
    // Cancelling resolves pending reads before its underlying cleanup settles.
    // Release the lock now; do not let a broken source hold the caller forever.
    releaseReader();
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
        inspect(parser.end());
        break;
      }
      bufferedChunks.push(result.value);
      const remaining = PEEK_MAX_BYTES - bufferedBytes;
      bufferedBytes += result.value.byteLength;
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
    parser.reset();
  }

  if (signal?.aborted) {
    void cancelReader(signal.reason).catch(reportCancellationError);
    return { aborted: true, body: null };
  }

  // A deadline, byte limit or read error is not evidence of an empty answer.
  // Keep the outstanding read and replay the exact bytes with downstream demand.
  let index = 0;
  let finished = false;
  let onReplayAbort;
  const finish = () => {
    finished = true;
    signal?.removeEventListener("abort", onReplayAbort);
    releaseReader();
  };
  const replayedStream = new ReadableStream({
    start(controller) {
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
        if (readError) throw readError;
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
      signal?.removeEventListener("abort", onReplayAbort);
      return cancelReader(reason);
    }
  }, { highWaterMark: 0 });

  // An unmarked EOF may be a client disconnect; do not retry paid work on a
  // guess. A completed empty stream remains eligible for normal fallback.
  const selected = hasContent || !ended || !emptyTerminal || !!readError;
  if (selected) selectedStreams.set(replayedStream, signal);
  return { hasContent: selected, body: replayedStream };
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
    const profile = required?.size ? [...required].sort().join(",") : "";
    groups[first] = getRotatedModels(groups[first], comboName, comboStrategy, comboStickyLimit, profile);
  }
  const ordered = groups[first]?.length === models.length ? groups[first] : groups.flat();
  let lastFailure = null;
  const cooldowns = cooldownSummary();

  // While compatible models run, nested combos may append their remaining
  // branches. Try them in arrival order before this combo's own last choices.
  const attemptCount = () => ordered.length + (deferredAttempts?.length || 0);
  for (let i = 0; i < attemptCount(); i++) {
    if (signal?.aborted) return cancelledResponse();
    const delayed = i >= compatibleCount && deferredAttempts?.[i - compatibleCount];
    const offset = i >= compatibleCount ? (deferredAttempts?.length || 0) : 0;
    const modelStr = delayed ? delayed.model : ordered[i - offset];
    const run = delayed ? delayed.run : handleSingleModel;
    log.info("COMBO", `Trying model ${i + 1}/${attemptCount()}: ${modelStr}`);

    try {
      // Clone body so in-place mutations in downstream handlers/translators
      // don't corrupt the request for subsequent fallback models (#3619).
      const modelBody = cloneRequestBody(body);
      let result = await runAttempt(() => run(modelBody, modelStr), signal, panelSeat);
      if (result === CALLER_ABORTED) return cancelledResponse();
      if (panelSeat && signal?.aborted && !result.ok && retryVetoed(result)) return result;

      // A successful but explicitly terminal stream is not a replay candidate.
      if (result.ok) {
        const noRetry = retryVetoed(result);
        // Empty-stream guard (#3463): verify the stream actually carries content before returning success
        const peek = await peekStreamForContent(result, noRetry ? 0 : PEEK_TIMEOUT_MS, { signal });
        if (peek.aborted || signal?.aborted) {
          discardResponse(peek.body ? { body: peek.body } : null, signal?.reason);
          return cancelledResponse();
        }
        if (peek.hasContent || noRetry) {
          if (peek.hasContent && result.headers?.get("content-type")?.toLowerCase().includes(SSE_CONTENT_TYPE)) {
            log.info("COMBO", `Model ${modelStr} stream selected`);
          } else if (peek.hasContent) log.info("COMBO", `Model ${modelStr} succeeded`);
          else log.warn("COMBO", `Model ${modelStr} returned a terminal empty stream`);
          const response = new Response(peek.body, {
            status: result.status,
            statusText: result.statusText,
            headers: result.headers,
          });
          return noRetry ? terminalResponse(response) : response;
        }
        log.warn("COMBO", `Model ${modelStr} returned empty stream (no content frames) -> trying next model`);
        try { await peek.body?.cancel?.(new Error("combo empty stream")); }
        catch (error) {
          if (error?.code === "usage_acceptance_failed") {
            return errorResponse(503, error.message, { code: error.code });
          }
        }
        if (signal?.aborted) return cancelledResponse();
        // Preserve the existing empty-stream diagnostic and normal fallback rules.
        result = errorResponse(503, "Upstream returned an empty stream", { code: "empty_stream" });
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
      if (!failure.disabled || !lastFailure) lastFailure = failure;
      log.warn("COMBO", `Model ${modelStr} failed`, { status, reason: failure.kind || "unavailable" });
    } catch (error) {
      const terminal = terminalException(error);
      if (terminal && panelSeat) return terminal;
      if (signal?.aborted) return cancelledResponse();
      if (terminal) return terminal;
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
  const choice = json.choices?.[0];
  if (choice) {
    const msg = choice.message ?? choice.delta ?? {};
    const t = extractTextContent(msg.content);
    if (t.trim()) return t;
    if (typeof choice.text === "string" && choice.text.trim()) return choice.text;
  }

  // Claude messages (text blocks share OpenAI's {type:"text"} shape)
  const claudeText = extractTextContent(json.content);
  if (claudeText.trim()) return claudeText;

  // Gemini (parts carry .text without a type discriminator)
  const parts = (json.response ?? json).candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    const t = parts.map(p => p?.thought === true ? "" : p?.text || "").join("");
    if (t.trim()) return t;
  }

  // OpenAI Responses API
  if (Array.isArray(json.output)) {
    const t = json.output
      .flatMap(o => o?.type !== RESPONSES_ITEM.REASONING && Array.isArray(o?.content) ? o.content.map(c => c?.text || "") : [])
      .join("");
    if (t.trim()) return t;
  }

  return "";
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

    const finish = terminal => {
      finished = true;
      clearTimeout(settlementTimer);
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
              return stop(response);
            }
            if (closed || Date.now() >= deadline) {
              discardResponse(response, controller.signal.reason);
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
                const modelRetired = status === HTTP_STATUS.GONE && failure.code === "model_retired";
                result = { ok: false, status, modelRetired, disabled: failure.disabled };
                cooldowns.add(failure);
                if (!failure.disabled && !modelRetired && index > failureIndex) {
                  failureIndex = index;
                  lastFailure = failure;
                }
              }
            } else {
              // Do not keep a tee or a second complete response for each seat.
              // A rejected, charged or refused answer cannot become judge prose.
              const wire = response.body ? await readMemberBody(response, controller.signal, true) : null;
              const payload = wire === null ? await response.json() : parseErrorJson(wire);
              if (closed || Date.now() >= deadline) {
                active.delete(controller);
                return stop();
              }
              if (payload === undefined && wire?.trim()) {
                active.delete(controller);
                return stop(terminalResponse(errorResponse(502, "The upstream service returned an unreadable panel response.")));
              }
              const charged = hasMemberUsage(payload);
              incurred ||= charged;
              const text = extractPanelText(payload);
              if (hasExplicitVeto(payload) || hasFailureOrRefusal(payload) || (charged && !text)) {
                active.delete(controller);
                const original = wire === null ? response : new Response(wire, response);
                return stop(terminalResponse(original, { removeRetryAfter: charged }));
              }
              result = { ok: !!text, status: response.status, text };
              if (canReuse && text && !answers && wire !== null) candidate = { wire, response };
            }
          }
        } catch (error) {
          // Losing an accepted body (read failure, malformed UTF-8 or size
          // limit) is not a definitive, uncharged model rejection.
          const terminal = terminalException(error) || (!closed && response?.ok && response.body
            ? terminalResponse(errorResponse(502, "The upstream panel response was interrupted.")) : null);
          if (terminal && (!closed || error?.code === "usage_acceptance_failed")) {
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
    if (b.functionResponse) {
      const result = { ...b.functionResponse };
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
      return { ...b, functionResponse: result };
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
        item.output = filtered.length ? filtered : [{ type: "input_text", text: "[media omitted]" }];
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
    try {
      const result = await runAttempt(() => handleSingleModel(request, model, undefined, signal), signal, panelSlots !== undefined);
      if (result === CALLER_ABORTED) return cancelledResponse();
      // The panel was already billed. An enclosing fallback must not replay
      // it because its judge failed or returned an empty live stream.
      if (incurred && (!result.ok || result.headers?.get("content-type")?.includes(SSE_CONTENT_TYPE))) {
        return terminalResponse(result, { removeRetryAfter: true });
      }
      return result;
    } catch (error) {
      if (signal?.aborted && panelSlots === undefined) return cancelledResponse();
      const terminal = terminalException(error);
      if (terminal) return terminal;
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
  const { tools, tool_choice, stream_options, toolConfig, tool_config, ...rest } = body;
  // Fusion runs panel models non-streaming; drop stream_options too, or providers
  // like DeepSeek reject it with "stream_options should be set along with stream = true".
  // See issue #3024.
  const panelBody = { ...rest, stream: false };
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

  const t0 = Date.now();
  const nonStreaming = body.stream === false || (body.stream == null && (Array.isArray(body.messages) || body.input != null));
  const canReuse = nonStreaming && tools === undefined && tool_choice === undefined && stream_options === undefined
    && panelBody.messages === body.messages && panelBody.input === body.input
    && toolConfig === undefined && tool_config === undefined && panelBody.request === body.request;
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
  // Strip multimodal content from judgeBody so text-only judge models (like deepseek, qwen-coder)
  // do not crash with HTTP 400 'this model does not support image input' (Issue #3375).
  const judgeBody = stripMultimodalContent(appendUserTurn(body, buildJudgePrompt(answers)));
  // Use panel order, not completion order. A failed or timed-out first member
  // must not be asked again unless the operator explicitly chose it as judge.
  const judge = configuredJudge || answers[0].model;
  log.info("FUSION", `Judging ${answers.length} answers with ${judge}`);
  return finalTurn(judgeBody, judge, incurred);
}
