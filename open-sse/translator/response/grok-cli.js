import { DEFAULT_ERROR_MESSAGES, ERROR_TYPES } from "../../config/errorConfig.js";
import { parseChatToolInput } from "../../utils/chatToolCalls.js";
import { malformedFunctionCallFailure } from "../concerns/finishReason.js";
import { FORMATS } from "../formats.js";
import { CLAUDE_BLOCK, RESPONSES_ITEM as ITEM, RESPONSES_TOOL, ROLE } from "../schema/index.js";

// Only native diagnostic fields carry status. Never classify instructions,
// echoed tool arguments or a quoted error string as an account decision.
const statuses = new Map([
  ["invalid_argument", 400], ["invalid_request", 400], ["invalid_request_error", 400], ["bad_request", 400],
  ["invalid_client_tool_schema", 400], ["unsupported_parameter", 400], ["context_length_exceeded", 400],
  ["unauthenticated", 401], ["unauthenticated:bad_credentials", 401], ["authentication_error", 401], ["account_deactivated", 401],
  ["permission_denied", 403], ["permission_error", 403], ["model_not_found", 404],
  ["personal_team_blocked:spending_limit", 402], ["payment_required", 402], ["insufficient_credits", 402],
  ["resource_exhausted", 429], ["rate_limit_exceeded", 429], ["rate_limit_error", 429], ["quota_exceeded", 429],
  ["server_error", 500], ["internal", 500], ["internal_server_error", 500],
  ["unavailable", 503], ["service_unavailable", 503], ["overloaded_error", 503], ["deadline_exceeded", 504],
]);
const key = value => typeof value === "string" ? value.trim().toLowerCase().replaceAll("-", "_") : "";
const http = value => typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599 ? value
  : typeof value === "string" && /^[45]\d\d$/.test(value.trim()) ? Number(value) : null;
const record = value => value != null && typeof value === "object" && !Array.isArray(value);
const text = value => typeof value === "string" && !!value.trim();

// The JSON parser owns this envelope. Keep the original error code for
// same-read companion receipt matching and the original response identity.
export function normalizeGrokCliError(data, event) {
  const response = data.response;
  if (data.type === "response.incomplete" || response?.status === "incomplete" || data.status === "incomplete") return;
  const failed = data.type === "response.failed" || response?.status === "failed" || data.status === "failed" ||
    (!data.type && event === "response.failed");
  if (!failed && data.type !== "error" && !data.error && !(event === "error" && !data.type?.startsWith?.("response."))) return;
  const raw = response?.error ?? data.error;
  const source = record(raw) ? raw : {};
  const nested = source.code ?? source.error_code;
  const flat = data.code ?? data.error_code;
  const diagnostic = key(nested);
  const code = (diagnostic === "invalid_request" || diagnostic === "invalid_request_error") && statuses.get(key(flat)) > 400
    ? flat : nested ?? flat;
  const type = source.type ?? (data.type !== "error" && data.type !== "response.failed" ? data.type : null);
  const explicit = http(source.status) ?? http(source.status_code) ?? http(source.statusCode) ??
    http(data.status) ?? http(data.status_code) ?? http(data.statusCode);
  const mapped = http(code) ?? statuses.get(key(code)) ?? statuses.get(key(type));
  const status = explicit ?? mapped ?? 502;
  const validation = status === 400 || status === 422;
  const fallback = ERROR_TYPES[validation ? 400 : status] ?? ERROR_TYPES[502];
  const message = source.message ?? (typeof raw === "string" ? raw : data.message);
  const error = {
    status, type: validation ? ERROR_TYPES[400].type : fallback.type,
    code: text(code) && !/^\s*\d+\s*$/.test(code) ? code : validation ? "invalid_argument" : fallback.code,
    message: text(message) ? message : DEFAULT_ERROR_MESSAGES[status] ?? "The upstream request failed.",
    noReplay: true,
    ...(validation || (!explicit && !mapped) ? { requestScoped: true } : {}),
    ...(source.param != null || data.param != null ? { param: source.param ?? data.param } : {}),
    ...(source.response_id != null && { response_id: source.response_id }),
    ...(source.usage != null && { usage: source.usage }),
  };
  if (failed && record(response)) response.error = error;
  if (!failed || !record(response) || data.error != null) data.error = error;
  if (event === "error" && data.type !== "response.failed") data.type = "error";
}

export function grokCliStreamFailure(empty) {
  return { type: "stream_error", status: 502, requestScoped: true, noReplay: true,
    code: empty ? "empty_stream" : "stream_disconnected",
    message: empty ? "The upstream returned an empty response stream." : "The upstream stream closed before a terminal response." };
}

export function grokCliBudgetStop(response) {
  return response?.status === "incomplete" && response.incomplete_details?.reason === "max_output_tokens";
}

const isCall = item => item?.type === ITEM.FUNCTION_CALL || item?.type === ITEM.CUSTOM_TOOL_CALL;
const publicPart = part => (part?.type === ITEM.OUTPUT_TEXT && text(part.text)) || (part?.type === ITEM.REFUSAL && text(part.refusal));
function usableItem(item) {
  if (item?.type === ITEM.MESSAGE) return Array.isArray(item.content) && item.content.some(publicPart);
  return isCall(item) || (typeof item?.type === "string" && item.type.endsWith("_call") && item.status === "completed");
}

// The stream retains just current declaration names, prior execution IDs and
// outcome flags, never a prompt, credential, argument buffer or tool output.
export function grokCliContext(body, names, sourceFormat) {
  let custom, completed;
  const declare = tools => {
    if (!Array.isArray(tools)) return;
    for (const tool of tools) if (tool?.type === RESPONSES_TOOL.CUSTOM) {
      const name = tool.name ?? tool.custom?.name;
      if (text(name)) (custom ??= new Set()).add(name);
    }
  };
  const replied = id => { if (text(id) && id.length <= 64) (completed ??= new Set()).add(id); };
  // Claude custom tools have an ordinary object input_schema, not the
  // Responses freeform input contract, even when their names coincide.
  if (sourceFormat === FORMATS.OPENAI_RESPONSES || sourceFormat === FORMATS.OPENAI || sourceFormat === FORMATS.CODEX) declare(body?.tools);
  if (Array.isArray(body?.input)) for (const item of body.input) {
    if (item?.type === ITEM.ADDITIONAL_TOOLS) declare(item.tools);
    else if (item?.type === ITEM.FUNCTION_CALL_OUTPUT || item?.type === ITEM.CUSTOM_TOOL_CALL_OUTPUT) replied(item.call_id);
  }
  if (Array.isArray(body?.messages)) for (const message of body.messages) {
    if (message?.role === ROLE.TOOL) replied(message.tool_call_id);
    if (message?.role === ROLE.USER && Array.isArray(message.content)) {
      for (const part of message.content) if (part?.type === CLAUDE_BLOCK.TOOL_RESULT) replied(part.tool_use_id);
    }
  }
  return { custom, completed, names, visible: false, invalid: false };
}

function validCall(item, context) {
  if (!text(item.call_id) || !text(item.name) || context.completed?.has(item.call_id) ||
      (item.status != null && item.status !== "completed")) return false;
  if (item.type === ITEM.CUSTOM_TOOL_CALL) return typeof item.input === "string";
  const args = parseChatToolInput(item.arguments);
  if (!args) return false;
  // Freeform declarations alone require an {input:string} wrapper. A client
  // function with the same spelling (including apply_patch) owns its schema.
  return !context.custom?.has(context.names?.get(item.name) ?? item.name) ||
    (typeof args.input === "string" && Object.keys(args).length === 1);
}

// Reject an already answered call by execution identity, not by comparing
// argument strings: a new call with the same inputs can be intentional.
export function observeGrokCliOutput(context, data) {
  if (data.type === "response.output_item.added" && isCall(data.item) && context.completed?.has(data.item.call_id)) {
    context.invalid = true;
  } else if (data.type === "response.output_item.done") {
    if (isCall(data.item) && !validCall(data.item, context)) context.invalid = true;
    context.visible ||= usableItem(data.item);
  } else if (data.type === "response.output_text.delta" || data.type === "response.refusal.delta") {
    context.visible ||= text(data.delta);
  } else if (data.type === "response.content_part.done") context.visible ||= publicPart(data.part);
  return !context.invalid;
}

// Run at the terminal release boundary (after the usage-trailer grace), not
// when a provisional output item first arrives. Interrupted turns keep their
// native reason, including a cap fully spent on reasoning.
export function grokCliCompletionFailure(response, context) {
  if (response?.status === "incomplete") {
    // An interrupted function can be missing its native status or carry a
    // partial JSON string. It is not an executable call or a failed transport.
    if (Array.isArray(response.output)) for (const item of response.output) {
      if (isCall(item) && (item.status == null || item.status === "completed") && !validCall(item, context)) item.status = "incomplete";
    }
    return null;
  }
  if (response?.status === "failed" || response?.error) return null;
  let visible = context.visible;
  let ids;
  if (response?.status === "completed" && Array.isArray(response.output)) {
    for (const item of response.output) {
      if (isCall(item)) {
        if (!validCall(item, context) || ids?.has(item.call_id)) return malformedFunctionCallFailure();
        (ids ??= new Set()).add(item.call_id);
      }
      visible ||= usableItem(item);
    }
  }
  if (context.invalid) return malformedFunctionCallFailure();
  if (visible && response?.status === "completed") return null;
  return { status: 502, noReplay: true, requestScoped: true, error: {
    type: "stream_error", code: "empty_response", requestScoped: true,
    message: "The upstream completed without an answer or a tool call.",
  } };
}
