import crypto from "node:crypto";
import { BaseExecutor, DEFER_RETRY_TO_ROUTER } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import {
  refreshProviderCredentials,
  shouldRefreshCredentials,
} from "../services/oauthCredentialManager.js";
import { agentMessageContent, normalizeResponsesInput } from "../translator/formats/responsesApi.js";
import { normalizeFunctionArguments } from "../translator/concerns/responsesCallId.js";
import { validateSupportedParams } from "../translator/concerns/paramSupport.js";
import { parseChatToolInput } from "../utils/chatToolCalls.js";
import { finalizeGrokCliTools, grokCliHostedTool, grokCliParameters, unsupportedGrokInput } from "../translator/request/grok-cli.js";
import { ERROR_TYPES } from "../config/errorConfig.js";
import { openaiToOpenAIResponsesRequest } from "../translator/request/openai-responses.js";
import { readOutputTokenCap } from "../translator/formats/maxTokens.js";
import { responseToolCollector } from "../translator/concerns/responsesNamespaces.js";
import { translateOpenAIToolChoice } from "../translator/concerns/openAIToolChoice.js";
import { FORMATS } from "../translator/formats.js";
import { RESPONSES_ITEM, RESPONSES_TOOL, ROLE, TOOL_ERROR_PREFIX } from "../translator/schema/index.js";
import { retryAfterDateMs } from "../services/accountFallback.js";
import { getModelUpstreamId } from "../config/providerModels.js";
import {
  GROK_CLI_CLIENT_IDENTIFIER,
  GROK_CLI_VERSION,
} from "../config/clientVersions.js";
import { supportsGrokCliReasoningEffort } from "../config/grokCli.js";
import { MEMORY_CONFIG } from "../config/runtimeConfig.js";
import { retryVetoResponses } from "../config/accountTransport.js";
import { resolveSessionId } from "../utils/sessionManager.js";

// Server-generated item id prefixes that /responses cannot resolve when store=false
const SERVER_ID_PATTERN = /^(rs|fc|resp|msg)_/;

// Hosted tool types executed server-side by Grok CLI backend
const HOSTED_TOOL_TYPES = new Set([
  "web_search",
  "x_search",
  "web_search_preview",
  "file_search",
  "image_generation",
  "code_interpreter",
  "mcp",
  "local_shell",
]);

// Fields accepted by cli-chat-proxy Responses API (mirrors Codex allowlist + Grok extras)
const RESPONSES_API_ALLOWLIST = new Set([
  "model",
  "input",
  "instructions",
  "tools",
  "tool_choice",
  "stream",
  "store",
  "reasoning",
  "include",
  "temperature",
  "top_p",
  "max_output_tokens",
  "parallel_tool_calls",
  "text",
  "prompt_cache_key",
]);

const EFFORT_LEVELS = ["low", "medium", "high", "xhigh"];
const GROK_CLI_TURN_STORE_MAX = 5000;
const GROK_CLI_NATIVE_ITEM_ID = /^(?:rs|msg|fc)_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GROK_CLI_FREEFORM_TOOL_PARAMETERS = {
  type: "object",
  properties: { input: { type: "string" } },
  required: ["input"],
};

// The executor singleton can serve concurrent callers. Only the exact wire
// copy returned by BaseExecutor owns a response name mapping.
const wireAliases = new WeakMap();

// Per-session last turn index so multi-turn headers never go backwards within this process
const sessionTurnStore = new Map();
let requestTurnStore = new WeakMap();

/**
 * Count user turns in a Responses `input` array.
 * Official CLI sets x-grok-turn-idx to the 1-based conversation turn (≈ user messages).
 * HAR: first chat turn → "1".
 */
export function countGrokCliUserTurns(input) {
  if (!Array.isArray(input)) return 1;
  let n = 0;
  for (const item of input) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const type = typeof item.type === "string" ? item.type : "";
    // Responses message items (type omitted or "message") with role user
    if (item.role === "user" && (!type || type === "message")) n += 1;
  }
  return Math.max(1, n);
}

/**
 * Resolve monotonic turn index for a session.
 * Prefers user-message count from the payload (full history clients), but never
 * decreases vs the last index observed for the same sessionId in this process.
 */
export function resolveGrokCliTurnIdx(sessionId, input, requestKey = null) {
  const fromInput = countGrokCliUserTurns(input);
  if (!sessionId) return fromInput;

  const prior = requestKey && requestTurnStore.get(requestKey);
  if (prior?.sessionId === sessionId) return prior.turn;

  const now = Date.now();
  const existing = sessionTurnStore.get(sessionId);
  const prev = existing && now - existing.lastUsed <= MEMORY_CONFIG.sessionTtlMs
    ? existing.turn
    : 0;
  if (existing) sessionTurnStore.delete(sessionId);

  // A new delta-style request advances the turn; retries reuse requestKey.
  const turn = prev > 0 ? Math.max(fromInput, prev + (requestKey ? 1 : 0)) : fromInput;
  while (sessionTurnStore.size >= GROK_CLI_TURN_STORE_MAX) {
    sessionTurnStore.delete(sessionTurnStore.keys().next().value);
  }
  sessionTurnStore.set(sessionId, { turn, lastUsed: now });
  if (requestKey) requestTurnStore.set(requestKey, { sessionId, turn });
  return turn;
}

/** Test helper — clear in-memory turn counters */
export function _resetGrokCliTurnStore() {
  sessionTurnStore.clear();
  requestTurnStore = new WeakMap();
}

export function _getGrokCliTurnStoreSize() {
  return sessionTurnStore.size;
}

export function normalizeGrokCliEffort(value) {
  const effort = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (effort === "max") return "xhigh";
  if (EFFORT_LEVELS.includes(effort)) return effort;
  return "high";
}

export { supportsGrokCliReasoningEffort } from "../config/grokCli.js";

export function resolveGrokCliSessionId(credentials, body) {
  // ponytail: clients without stable thread metadata share one connection session;
  // split further when their wire format exposes a durable conversation id.
  const explicitSessionBody = {
    prompt_cache_key: body?.prompt_cache_key,
    session_id: body?.session_id,
    conversation_id: body?.conversation_id,
    metadata: body?.metadata,
  };
  return resolveSessionId({
    headers: credentials?.rawHeaders,
    body: explicitSessionBody,
    connectionId: credentials?.connectionId || credentials?.id,
    workspaceId: credentials?.providerSpecificData?.workspaceId,
    scope: "grok-cli",
  });
}

function stringifyGrokCliToolOutput(output) {
  if (typeof output === "string") return output;
  if (output === undefined) return "";
  return JSON.stringify(output);
}

function isNativeGrokCliItemId(id) {
  return typeof id === "string" && GROK_CLI_NATIVE_ITEM_ID.test(id);
}

function normalizeGrokCliInputItem(item, index) {
  if (typeof item === "string" && SERVER_ID_PATTERN.test(item)) return null;
  if (!item || typeof item !== "object" || Array.isArray(item)) unsupportedGrokInput(`input.${index}`);
  if (item.type === RESPONSES_ITEM.AGENT_MESSAGE) {
    const content = agentMessageContent(item);
    if (!content) unsupportedGrokInput(`input.${index}.content`, "Supply visible subagent content or use a compatible native route.");
    return openaiToOpenAIResponsesRequest(null, { messages: [{ role: ROLE.USER, content }] }, true, null, "grok-cli").input[0];
  }
  const { internal_chat_message_metadata_passthrough: _metadata, ...clean } = item;

  // A hosted search trace is not a replayable ModelInput, even when its
  // original declaration remains available for this turn.
  if (item.type === RESPONSES_ITEM.WEB_SEARCH_CALL) return null;

  if (item.type === RESPONSES_ITEM.REASONING) {
    if (!isNativeGrokCliItemId(item.id) || typeof item.encrypted_content !== "string") return null;
    return clean;
  }

  if (item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL) {
    const callId = item.call_id || item.id;
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!callId || !name) return null;
    if (item.status != null && item.status !== "completed") unsupportedGrokInput(`input.${index}.status`);
    // Only `arguments` can already be a wrapped replay. Freeform input may
    // itself be JSON-looking text and must remain byte-for-byte unchanged.
    const wrapped = item.input == null ? parseChatToolInput(item.arguments) : null;
    const input = item.input ?? (wrapped && Object.keys(wrapped).length === 1 ? wrapped.input : item.arguments);
    if (typeof input !== "string") unsupportedGrokInput(`input.${index}.input`);
    return {
      type: RESPONSES_ITEM.FUNCTION_CALL,
      call_id: callId,
      name,
      arguments: JSON.stringify({ input }),
    };
  }

  if (item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT || item.type === RESPONSES_ITEM.FUNCTION_CALL_OUTPUT) {
    const callId = item.call_id || item.id;
    if (!callId) return null;
    const output = stringifyGrokCliToolOutput(item.output);
    if (item.status === "in_progress") unsupportedGrokInput(`input.${index}.status`);
    const failed = item.is_error === true || item.status === "error" || item.status === "failed" || item.status === "incomplete";
    return {
      type: RESPONSES_ITEM.FUNCTION_CALL_OUTPUT,
      call_id: callId,
      output: failed && !output.startsWith(TOOL_ERROR_PREFIX) ? TOOL_ERROR_PREFIX + output : output,
    };
  }

  if (item.type === RESPONSES_ITEM.FUNCTION_CALL) {
    const callId = item.call_id || item.id;
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!callId || !name) return null;
    if (item.status != null && item.status !== "completed") unsupportedGrokInput(`input.${index}.status`);
    const args = normalizeFunctionArguments(item.arguments, item.status) ?? {};
    if (!parseChatToolInput(args)) {
      unsupportedGrokInput(`input.${index}.arguments`, "A completed function call requires arguments containing a JSON object.");
    }
    return {
      type: RESPONSES_ITEM.FUNCTION_CALL,
      ...(isNativeGrokCliItemId(item.id) ? { id: item.id } : {}),
      call_id: callId,
      name,
      arguments: typeof args === "string" ? args : JSON.stringify(args),
      ...(typeof item.status === "string" ? { status: item.status } : {}),
    };
  }

  return clean;
}

export function normalizeGrokCliInput(body) {
  if (!Array.isArray(body?.input)) return body;
  const normalized = [];
  const calls = new Set();
  let collect;
  let media;
  const flushMedia = () => {
    if (!media) return;
    normalized.push({ type: RESPONSES_ITEM.MESSAGE, role: ROLE.USER, content: media });
    media = null;
  };
  for (const [index, item] of body.input.entries()) {
    if (item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS) {
      if (!Array.isArray(item.tools)) unsupportedGrokInput(`input.${index}.tools`);
      if (!collect) {
        collect = responseToolCollector();
        const declarations = body.tools;
        body.tools = [];
        if (Array.isArray(declarations)) for (const tool of declarations) collect(body.tools, tool, "tools");
      }
      for (const tool of item.tools) collect(body.tools, tool, `input.${index}.tools`);
      continue;
    }
    if (item?.namespace != null) unsupportedGrokInput(`input.${index}.namespace`);
    const output = item?.type === RESPONSES_ITEM.FUNCTION_CALL_OUTPUT || item?.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT;
    if (output && !calls.delete(item.call_id || item.id)) continue;
    if (!output) flushMedia();
    let source = item;
    // The subscription endpoint only accepts string outputs. Keep images out
    // of stringified tool data and behind the complete parallel reply run.
    if (output && Array.isArray(item.output)) {
      let text;
      for (const [partIndex, part] of item.output.entries()) {
        if (part?.type === RESPONSES_ITEM.INPUT_FILE) unsupportedGrokInput(`input.${index}.output.${partIndex}`);
        if (part?.type !== RESPONSES_ITEM.INPUT_IMAGE) {
          if (text) text.push(part);
          continue;
        }
        if (typeof part.image_url !== "string" || !part.image_url) unsupportedGrokInput(`input.${index}.output.${partIndex}`);
        text ??= item.output.slice(0, partIndex);
        (media ??= []).push(part);
      }
      if (text) source = { ...item, output: text.length ? text : "" };
    }
    const converted = normalizeGrokCliInputItem(source, index);
    if (!converted) continue;
    if (converted.type === RESPONSES_ITEM.FUNCTION_CALL) {
      if (typeof converted.call_id !== "string" || !converted.call_id.trim() || calls.has(converted.call_id)) {
        unsupportedGrokInput(`input.${index}.call_id`);
      }
      calls.add(converted.call_id);
    }
    normalized.push(converted);
  }
  flushMedia();
  body.input = normalized;
  return body;
}

function stripStoredItemReferences(body) {
  if (!Array.isArray(body.input)) return;
  body.input = body.input.filter((item) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      if (item.type === "item_reference") return false;
      if (
        typeof item.id === "string" &&
        SERVER_ID_PATTERN.test(item.id) &&
        !isNativeGrokCliItemId(item.id)
      ) delete item.id;
    }
    return true;
  });
}

/**
 * Flatten Chat Completions tool shape → Responses flat format.
 * Keep hosted tools (web_search / x_search) passthrough.
 */
function normalizeGrokCliTools(body) {
  let allowed;
  if (body.tool_choice?.type === RESPONSES_TOOL.ALLOWED_TOOLS) {
    const selector = body.tool_choice;
    const hosted = Array.isArray(selector.tools) && selector.tools.length === 1 && selector.tools[0];
    if (hosted && [RESPONSES_TOOL.WEB_SEARCH, "image_generation"].includes(hosted.type) && selector.mode === "required" &&
        Object.keys(selector).length === 3 && Object.keys(hosted).length === 1) {
      // A forced hosted subset has no function name. It is validated and
      // narrowed to its actual declaration below, never injected by name.
      body.tool_choice = hosted;
    } else {
      const choice = translateOpenAIToolChoice(selector, body.tools, FORMATS.OPENAI_RESPONSES);
      // Do not discard a restriction and expose every declared tool.
      allowed = new Set(choice.tools?.map(tool => tool.name));
      body.tool_choice = choice.mode || choice;
    }
  }
  const validNames = new Map();
  const hostedTypes = new Set();
  const tools = [];
  for (const [index, tool] of (Array.isArray(body.tools) ? body.tools : []).entries()) {
    if (!tool || typeof tool !== "object" || Array.isArray(tool)) continue;
    const type = typeof tool.type === "string" ? tool.type : "";
    if (type === RESPONSES_TOOL.NAMESPACE || tool.namespace != null || tool.function?.namespace != null) {
      unsupportedGrokInput("tools");
    }
    if (HOSTED_TOOL_TYPES.has(type)) {
      if (!allowed) {
        hostedTypes.add(type);
        tools.push(grokCliHostedTool(tool, index));
      }
      continue;
    }
    if (type && type !== RESPONSES_TOOL.FUNCTION && type !== RESPONSES_TOOL.CUSTOM) continue;

    const fn =
      tool.function && typeof tool.function === "object" && !Array.isArray(tool.function)
        ? tool.function
        : null;
    const rawName =
      typeof tool.name === "string" ? tool.name : typeof fn?.name === "string" ? fn.name : "";
    const name = rawName.trim();
    if (!name || (allowed && !allowed.has(name))) continue;
    if (name.length > 128 || validNames.has(name) || (fn?.name != null && fn.name !== rawName)) unsupportedGrokInput(`tools.${index}.name`);

    const description =
      typeof tool.description === "string"
        ? tool.description
        : typeof fn?.description === "string"
          ? fn.description
          : "";
    const parameters = type === RESPONSES_TOOL.CUSTOM ? GROK_CLI_FREEFORM_TOOL_PARAMETERS
      : tool.parameters ?? tool.parametersJsonSchema ?? fn?.parameters ?? fn?.parametersJsonSchema ?? { type: "object", properties: {} };
    const param = `tools.${index}.parameters`;
    if (typeof parameters !== "object" || Array.isArray(parameters)) unsupportedGrokInput(param);

    const strict = Object.hasOwn(tool, "strict") ? tool.strict : fn?.strict;
    const declaration = { type: RESPONSES_TOOL.FUNCTION, name, parameters: grokCliParameters(parameters, param) };
    if (description) declaration.description = description;
    if (type !== RESPONSES_TOOL.CUSTOM && (typeof strict === "boolean" || strict === null)) declaration.strict = strict;
    validNames.set(name, type || RESPONSES_TOOL.FUNCTION);
    tools.push(declaration);
  }

  if (tools.length === 0) {
    if (body.tool_choice != null && !["auto", "none"].includes(body.tool_choice?.type ?? body.tool_choice)) unsupportedGrokInput("tool_choice");
    delete body.tools;
    delete body.tool_choice;
    delete body.parallel_tool_calls;
    return;
  }
  body.tools = tools;

  if (body.tool_choice && typeof body.tool_choice === "object" && !Array.isArray(body.tool_choice)) {
    const choiceType = typeof body.tool_choice.type === "string" ? body.tool_choice.type : "";
    if (choiceType === RESPONSES_TOOL.FUNCTION || choiceType === RESPONSES_TOOL.CUSTOM) {
      const rawName = body.tool_choice.name ?? body.tool_choice.function?.name;
      const name = typeof rawName === "string" ? rawName.trim() : "";
      if (!name || validNames.get(name) !== choiceType || body.tool_choice.namespace != null ||
          body.tool_choice.function?.namespace != null ||
          (body.tool_choice.function != null && (choiceType !== RESPONSES_TOOL.FUNCTION || body.tool_choice.function.name !== rawName))) {
        unsupportedGrokInput("tool_choice");
      }
      body.tool_choice = { type: RESPONSES_TOOL.FUNCTION, name };
    } else if (!hostedTypes.has(choiceType)) {
      if (!["none", "auto", "required"].includes(choiceType)) unsupportedGrokInput("tool_choice");
      body.tool_choice = translateOpenAIToolChoice(body.tool_choice, tools, FORMATS.OPENAI_RESPONSES);
    }
  } else if (body.tool_choice != null && !["auto", "none", "required"].includes(body.tool_choice)) {
    unsupportedGrokInput("tool_choice");
  }
  const aliases = finalizeGrokCliTools(body);
  if (aliases) wireAliases.set(body, aliases);
}

function resolveEffortFromModel(modelId) {
  if (!modelId || typeof modelId !== "string") return null;
  for (const level of EFFORT_LEVELS) {
    if (modelId.endsWith(`-${level}`)) return level;
  }
  return null;
}

/**
 * Grok CLI Executor — OpenAI Responses API on cli-chat-proxy.grok.com
 * Auth: OAuth device-code access token (xai-grok-cli).
 */
export class GrokCliExecutor extends BaseExecutor {
  constructor() {
    super("grok-cli", PROVIDERS["grok-cli"]);
    this._currentSessionId = null;
    this._currentReqId = null;
    this._currentTurnIdx = 1;
    this._agentId = null;
  }

  buildUrl() {
    return this.config.baseUrl;
  }

  async refreshCredentials(credentials, log, proxyOptions = null, signal = null) {
    signal?.throwIfAborted();
    if (!credentials?.refreshToken) return null;
    return refreshProviderCredentials("grok-cli", credentials, log, proxyOptions, signal);
  }

  needsRefresh(credentials) {
    return shouldRefreshCredentials("grok-cli", credentials);
  }

  buildHeaders(credentials, stream = true) {
    const headers = super.buildHeaders(credentials, stream);

    // Static fingerprint from registry
    const staticHeaders = this.config.headers || {};
    for (const [k, v] of Object.entries(staticHeaders)) {
      if (v != null && headers[k] === undefined) headers[k] = v;
    }

    headers["x-grok-client-identifier"] =
      this.config.clientIdentifier || headers["x-grok-client-identifier"] || GROK_CLI_CLIENT_IDENTIFIER;
    headers["x-grok-client-version"] =
      this.config.clientVersion || headers["x-grok-client-version"] || GROK_CLI_VERSION;

    const sessionId = this._currentSessionId || credentials?.connectionId || crypto.randomUUID();
    const reqId = this._currentReqId || crypto.randomUUID();
    headers["x-grok-session-id"] = sessionId;
    // CLI uses the same id for conv + session on chat turns
    headers["x-grok-conv-id"] = sessionId;
    headers["x-grok-req-id"] = reqId;
    headers["x-grok-turn-idx"] = String(this._currentTurnIdx || 1);

    if (this._agentId) headers["x-grok-agent-id"] = this._agentId;

    // Surface model override (CLI always sets this)
    if (this._currentModel) headers["x-grok-model-override"] = this._currentModel;

    // Identity: mapTokens stores email top-level AND in providerSpecificData;
    // fall back either way so OAuth connections always fingerprint like the CLI.
    const psd = credentials?.providerSpecificData || {};
    const email = psd.email || credentials?.email;
    const userId = psd.userId || credentials?.userId || credentials?.providerUserId;
    if (email) headers["x-email"] = email;
    if (userId) headers["x-userid"] = userId;

    return headers;
  }

  parseError(response, bodyText, generic) {
    const parsed = super.parseError(response, bodyText, generic);
    if (response.status === 502 && !bodyText && retryVetoResponses.has(response) &&
        (!response.body || response.headers.get("content-length") === "0")) {
      return { ...parsed, code: "empty_stream", message: "The upstream returned an empty response stream." };
    }
    // Grok can return just {type:"error",code:"invalid-argument"} or
    // a bare 400. Preserve specific billing/auth evidence when supplied.
    if ((response.status === 400 || response.status === 422) &&
        (!parsed.code || ["400", "422", "invalid-argument", "invalid_request", "invalid_request_error", "bad_request"].includes(parsed.code)) &&
        !["quota_error", "rate_limit_error", "billing_error", "authentication_error"].includes(parsed.type)) {
      return { ...parsed, type: ERROR_TYPES[400].type, code: "invalid_argument" };
    }
    return parsed;
  }

  transformRequest(model, body, stream, credentials) {
    // Session / request ids for headers — stable per client conversation when possible
    const requestKey = body;
    this._currentSessionId = resolveGrokCliSessionId(credentials, body);
    this._currentReqId = crypto.randomUUID();
    this._agentId =
      credentials?.providerSpecificData?.deviceId ||
      credentials?.providerSpecificData?.agentId ||
      null;

    // Session metadata belongs to the caller. The subscription endpoint
    // rejects even metadata:{}, but nested schema properties remain valid.
    body = { ...body };
    if (body.prompt_cache_options != null || body.prompt_cache_retention != null) validateSupportedParams(this.provider, model, body);
    if (!Object.hasOwn(body, "input") && Array.isArray(body.messages)) {
      Object.assign(body, openaiToOpenAIResponsesRequest(model, body, true, credentials, this.provider));
    }
    if (typeof body.input === "string" && body.input.trim()) body.input = normalizeResponsesInput(body.input);
    if (!Array.isArray(body.input)) unsupportedGrokInput("input");
    const cap = readOutputTokenCap(body, ["max_output_tokens", "max_completion_tokens", "max_tokens"]);
    if (cap !== undefined) body.max_output_tokens = cap;

    // Keep role:"system" as-is — official grok-pager HAR sends system, not developer
    // (Codex converts system→developer; Grok CLI does not).
    normalizeGrokCliInput(body);
    stripStoredItemReferences(body);
    if (!body.input.length) unsupportedGrokInput("input");
    normalizeGrokCliTools(body);

    // Turn index after input is finalized (user-message count, monotonic per session)
    const account = credentials?.connectionId ?? credentials?.id;
    const turnKey = account ? JSON.stringify([account, this._currentSessionId]) : this._currentSessionId;
    this._currentTurnIdx = resolveGrokCliTurnIdx(turnKey, body.input, requestKey);

    body.stream = true;
    body.store = false;

    // Resolve upstream model id (strip effort suffix virtual models)
    let modelEffort = resolveEffortFromModel(body.model || model);
    let resolvedModel = body.model || model;
    if (modelEffort) {
      resolvedModel = resolvedModel.replace(new RegExp(`-${modelEffort}$`), "");
    }
    resolvedModel = getModelUpstreamId("gcli", resolvedModel) || resolvedModel;
    // Also try provider id key
    if (resolvedModel === (body.model || model)) {
      resolvedModel = getModelUpstreamId("grok-cli", resolvedModel) || resolvedModel;
    }
    body.model = resolvedModel;
    this._currentModel = resolvedModel;

    // Reasoning effort priority: explicit > reasoning_effort > model suffix > default high.
    // grok-build and Composer reject reasoningEffort but still accept summary/encrypted continuity.
    const supportsReasoningEffort = supportsGrokCliReasoningEffort(resolvedModel);
    if (!body.reasoning || typeof body.reasoning !== "object") {
      body.reasoning = { summary: "concise" };
      if (supportsReasoningEffort) {
        body.reasoning.effort = normalizeGrokCliEffort(body.reasoning_effort || modelEffort);
      }
    } else {
      body.reasoning = { ...body.reasoning };
      if (supportsReasoningEffort) {
        body.reasoning.effort = normalizeGrokCliEffort(
          body.reasoning.effort || body.reasoning_effort || modelEffort,
        );
      } else {
        delete body.reasoning.effort;
      }
      if (!body.reasoning.summary) body.reasoning.summary = "concise";
    }
    delete body.reasoning_effort;

    // Encrypted reasoning for multi-turn continuity (CLI always requests this)
    if (body.reasoning && body.reasoning.effort !== "none") {
      const include = Array.isArray(body.include) ? body.include : [];
      body.include = include.includes("reasoning.encrypted_content") ? include : [...include, "reasoning.encrypted_content"];
    }

    // Drop Chat Completions leftovers that Responses rejects
    delete body.messages;
    delete body.max_tokens;
    delete body.max_completion_tokens;
    delete body.n;
    delete body.seed;
    delete body.logprobs;
    delete body.top_logprobs;
    delete body.frequency_penalty;
    delete body.presence_penalty;
    delete body.logit_bias;
    delete body.user;
    delete body.stream_options;
    delete body.safety_identifier;
    delete body.previous_response_id; // store=false → cannot resolve

    for (const k of Object.keys(body)) {
      if (!RESPONSES_API_ALLOWLIST.has(k)) delete body[k];
    }

    return body;
  }

  async execute(args) {
    const result = await super.execute(args);
    const aliases = wireAliases.get(result.transformedBody);
    if (aliases) result.grokToolNames = aliases;
    // A 2xx stream can still fail after its first generated token.
    if (result.response.ok) retryVetoResponses.add(result.response);
    return result;
  }

  computeRetryDelay(response) {
    // A server-supplied deadline belongs to account selection, not a fixed
    // retry sleep that may replay the POST ahead of Retry-After.
    return retryAfterDateMs(response.headers.get("retry-after")) ? DEFER_RETRY_TO_ROUTER : null;
  }
}

export default GrokCliExecutor;
