import { getModelUpstreamId } from "../config/providerModels.js";
import { prepareServiceTierRequest } from "../providers/serviceTiers.js";
import { FORMATS } from "../translator/formats.js";
import { RESPONSES_ITEM as ITEM, RESPONSES_TOOL as TOOL } from "../translator/schema/index.js";
import { providerNodeEndpoint } from "../utils/providerNodeUrl.js";
import { isOpenAICompatible, resolveOpenAICompatibleApiType } from "./provider.js";

const nonempty = value => typeof value === "string" && !!value.trim();
const responses = format => format === FORMATS.OPENAI_RESPONSES || format === FORMATS.CODEX;
const historyItem = item => item?.type === ITEM.COMPACTION || item?.type === ITEM.COMPACTION_TRIGGER ||
  item?.type === ITEM.COMPACTION_SUMMARY || item?.type === ITEM.CONTEXT_COMPACTION;

// Only the route sets _compact. A final trigger instead asks for a normal
// Responses exchange, including SSE. Neither tool JSON nor client metadata
// is a request to compact, and prior opaque state is not a new trigger.
export function hasCompactionTrigger(body) {
  return Array.isArray(body?.input) && body.input.at(-1)?.type === ITEM.COMPACTION_TRIGGER;
}

export function compactionParameter(body, sourceFormat) {
  if (body._compact === true) return "model";
  if (!responses(sourceFormat)) return null;
  if (Array.isArray(body.input)) {
    const index = body.input.findIndex(historyItem);
    if (index >= 0) return `input.${index}.type`;
  }
  return body.context_management != null ? "context_management" : null;
}

export const COMPACTION_UNSUPPORTED = "This destination cannot preserve Responses compaction. Select a native Responses route or resend the full conversation without remote compaction.";

export function supportsCompactEndpoint(provider) {
  return provider === "codex" || provider === "openai" || provider === "xai" || isOpenAICompatible(provider);
}

function unsupported(param, message) {
  throw Object.assign(new Error(message), { code: "unsupported_parameter", param });
}

export function validateCompactEnvelope(body) {
  if (body.stream != null && body.stream !== false) unsupported("stream", "Compact responses are JSON only. Omit stream or set it to false.");
  if (body.stream_options != null) unsupported("stream_options", "Compact responses are JSON only. Omit stream_options.");
  if (body.messages != null) unsupported("messages", "Use Responses input for compaction, not Chat messages.");
  if (body.instructions != null && typeof body.instructions !== "string") unsupported("instructions", "Supply instructions as a string.");
  if (body.tools != null && !Array.isArray(body.tools)) unsupported("tools", "Supply tools as an array of declarations.");
  if (body.response_format != null) unsupported("response_format", "Chat response_format cannot be applied to a compaction transcript.");
  if (body.background != null && body.background !== false) unsupported("background", "Compaction requires a complete response, not a background job.");
  if (body.input == null && nonempty(body.previous_response_id)) return;
  if (!(Array.isArray(body.input) ? body.input.length : nonempty(body.input))) {
    unsupported("input", "Provide nonempty Responses input to compact.");
  }
}

// Run before the stateless executor could turn missing history into a
// placeholder or remove a reference that was the only source of that turn.
export function validateCodexCompactInput(body) {
  validateCompactEnvelope(body);
  if (!Array.isArray(body.input)) return;
  for (const [index, item] of body.input.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item) || item.type === ITEM.ITEM_REFERENCE) {
      unsupported(`input.${index}`, "Resend the full conversation as Responses input items, not stored item references.");
    }
  }
}

const codexCompactFields = new Set([
  "model", "input", "instructions", "tools", "tool_choice", "parallel_tool_calls", "reasoning", "text", "include",
  "service_tier", "prompt_cache_key", "prompt_cache_options", "client_metadata", "store",
]);

// Called on the executor's private, normalized wire copy. Do not add the
// generation endpoint's stream, store, default reasoning or include fields.
export function prepareCodexCompact(body, model, credentials) {
  delete body._compact;
  delete body.stream;
  if (body.store != null && body.store !== false) unsupported("store", "This compact endpoint does not support stored responses.");
  for (const key of Object.keys(body)) {
    if (codexCompactFields.has(key)) continue;
    if (body[key] != null) unsupported(key, "This control is not supported on the compact endpoint. Remove it or use ordinary Responses generation.");
    delete body[key];
  }
  const requestedModel = body.model || model;
  const tier = prepareServiceTierRequest("codex", requestedModel, body, null, credentials);
  if (tier.wireServiceTier == null) delete body.service_tier;
  else body.service_tier = tier.wireServiceTier;
  body.model = getModelUpstreamId("cx", requestedModel);
  body.instructions ??= "";
  return body;
}

function validateDeferredTools(tools) {
  if (!Array.isArray(tools) || tools.some(tool => tool?.type === TOOL.TOOL_SEARCH)) return;
  for (const [index, tool] of tools.entries()) {
    const child = tool?.type === TOOL.NAMESPACE && Array.isArray(tool.tools)
      ? tool.tools.findIndex(entry => entry?.defer_loading === true) : -1;
    if (tool?.defer_loading !== true && child < 0) continue;
    unsupported(`tools.${index}${child < 0 ? "" : `.tools.${child}`}.defer_loading`,
      "Deferred tools require a tool_search declaration. Supply that declaration or remove defer_loading.");
  }
}

function prepareCodexHistory(body, operation) {
  if (!Array.isArray(body.input)) return;
  let hostedSearch = false, inlineTools = false;
  for (let index = 0; index < body.input.length; index++) {
    const item = body.input[index];
    if (item?.type === ITEM.WEB_SEARCH_CALL) hostedSearch = true;
    if (item?.type === ITEM.ADDITIONAL_TOOLS || item?.type === ITEM.TOOL_SEARCH_OUTPUT) inlineTools = true;
    if (item?.type === ITEM.CONTEXT_COMPACTION || item?.type === ITEM.COMPACTION_SUMMARY) {
      unsupported(`input.${index}.type`, "Use the original encrypted compaction item or resend the complete conversation.");
    }
    if (item?.type !== ITEM.REASONING || !Array.isArray(item.content) || !item.content.length) continue;
    // The display-only reasoning_text replay is not accepted by the stateless
    // backend. Its encrypted state and summary must remain exactly in place.
    if (nonempty(item.encrypted_content) && item.content.every(part => part?.type === ITEM.REASONING_TEXT &&
        typeof part.text === "string" && Object.keys(part).length === 2)) {
      delete item.content;
    } else if (operation) {
      unsupported(`input.${index}.content`, "Resend reasoning history with its original encrypted state, without display-only reasoning content.");
    }
  }
  // A tool-free local summary can be an ordinary /responses request. Restore
  // the hosted declaration only when we can also prohibit *all* new tool use.
  if (hostedSearch && ((Array.isArray(body.tools) && !body.tools.length) || (operation && body.tools == null))
      && ((body.tool_choice == null && !inlineTools) || body.tool_choice === "none")) {
    body.tools = [{ type: TOOL.WEB_SEARCH }];
    body.tool_choice = "none";
  }
}

// The account, model and transport have been resolved. Never infer a wire
// from a client URL, model substring, or an endpoint embedded in the body.
export function prepareResponsesCompaction(body, sourceFormat, targetFormat, provider, credentials, param) {
  if (!responses(sourceFormat)) {
    if (body._compact === true) unsupported("input", COMPACTION_UNSUPPORTED);
    return;
  }
  const dedicated = body._compact === true;
  const operation = dedicated || hasCompactionTrigger(body);
  if (param && (!responses(targetFormat) || provider === "grok-cli" || (dedicated && !supportsCompactEndpoint(provider)))) {
    unsupported(param, COMPACTION_UNSUPPORTED);
  }
  if (dedicated) {
    validateCompactEnvelope(body);
    // The generation serializer can drop these fields for particular models.
    // None controls the size or sampling of a first-party compact transcript.
    if (provider === "codex" || provider === "openai") {
      for (const key of ["max_tokens", "max_completion_tokens", "max_output_tokens", "temperature", "top_k", "top_p", "logprobs", "top_logprobs"]) {
        if (body[key] != null) unsupported(key, "Generation budgets, sampling and log probabilities are not supported on this compact endpoint.");
      }
      if (Array.isArray(body.include) && body.include.includes("message.output_text.logprobs")) {
        unsupported("include", "A compact transcript does not provide output text log probabilities.");
      }
    }
  } else if (param && body.messages != null) {
    unsupported("messages", "Send the complete Responses history in input, not Chat messages.");
  }
  if (param && Array.isArray(body.input)) {
    if (operation && !dedicated && body.input.length === 1 && !nonempty(body.previous_response_id)
        && !nonempty(body.conversation?.id ?? body.conversation)) {
      unsupported("input", "Provide conversation history before the final compaction_trigger.");
    }
    for (const [index, item] of body.input.entries()) {
      if (!item || typeof item !== "object" || Array.isArray(item) || (provider === "codex" && item.type === ITEM.ITEM_REFERENCE)) {
        unsupported(`input.${index}`, "Resend the full conversation as Responses input items.");
      }
      if (item?.type === ITEM.COMPACTION_TRIGGER && (dedicated || index !== body.input.length - 1)) {
        unsupported(`input.${index}.type`, "Use one compaction_trigger as the final input item on /v1/responses, not on /v1/responses/compact.");
      }
      if (item.type === ITEM.COMPACTION) {
        if (!nonempty(item.encrypted_content)) {
          unsupported(`input.${index}.encrypted_content`, "Replay the original encrypted compaction item or resend the full conversation.");
        }
        if (item.status != null && item.status !== "completed") {
          unsupported(`input.${index}.status`, "Replay only completed compaction items or resend the full conversation.");
        }
      }
    }
  }
  if (provider === "codex") {
    for (const key of ["context_management", "truncation"]) {
      if (body[key] != null) unsupported(key, "This route does not support that context control. Use explicit compaction or resend the full conversation.");
    }
    if (operation) validateDeferredTools(body.tools);
    prepareCodexHistory(body, operation);
    return;
  }
  if (!dedicated) return;
  const transport = credentials?.runtimeTransport;
  let baseUrl = transport?.baseUrl;
  if (isOpenAICompatible(provider)) {
    if (resolveOpenAICompatibleApiType(provider, credentials) !== "responses") unsupported(param, COMPACTION_UNSUPPORTED);
    baseUrl = providerNodeEndpoint(credentials?.providerSpecificData?.baseUrl, "/responses");
  }
  if (!baseUrl?.endsWith("/responses") || transport?.urlSuffix) unsupported(param, COMPACTION_UNSUPPORTED);
  credentials.runtimeTransport = { ...transport, format: targetFormat, baseUrl: `${baseUrl}/compact` };
}

// The dedicated endpoint returns a replacement transcript. V2 returns one
// new encrypted item on a completed Responses turn. Never invent one from text.
export function compactionFailure(response, dedicated = false) {
  const validEnvelope = response?.object == null || response.object === (dedicated ? "response.compaction" : "response");
  let count = 0;
  if (validEnvelope && Array.isArray(response?.output) && !response.choices && !response.error &&
      (response.status == null || response.status === "completed") && !response.incomplete_details) {
    for (const item of response.output) {
      if (!item || typeof item !== "object" || Array.isArray(item)) { count = 0; break; }
      if (item.type !== ITEM.COMPACTION) continue;
      if (!nonempty(item.encrypted_content) || (item.status != null && item.status !== "completed")) { count = 0; break; }
      count++;
    }
  }
  if (dedicated ? count > 0 : count === 1) return null;
  return { status: 502, requestScoped: true, noReplay: true, error: {
    type: "server_error", code: "invalid_compaction_response",
    message: "The upstream did not return a complete encrypted compaction result. Keep the original conversation and use a compatible route.",
  } };
}
