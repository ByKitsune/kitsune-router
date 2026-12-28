import { lowerResponsesNamespaces, attachNamespaceMetadata } from "./concerns/responsesNamespaces.js";
import { FORMATS, isGoogleFormat } from "./formats.js";
import { ensureToolCallIds, fixMissingToolResponses } from "./concerns/toolCall.js";
import { clampClaudeOutputTokens, prepareClaudeRequest, ensureTrailingUserTurn, usesCallerClaudeCache } from "./formats/claude.js";
import { decloakStreamChunk } from "../utils/claudeCloaking.js";
import { compressToolNames, decloakOpenAIChunk } from "../utils/toolCompressor.js";
import { filterToOpenAIFormat } from "./formats/openai.js";
import { limitTranslatedOpenAIOutput, stripUnsupportedChatExtensions, validateSupportedParams } from "./concerns/paramSupport.js";
import { applyThinking, captureThinking, normalizeTurnEffort, parseSuffix, stripThinkingSuffix } from "./concerns/thinkingUnified.js";
import { normalizeOpenAIOutputCap } from "./formats/maxTokens.js";
import { getThinkingContext, setThinkingContext } from "./concerns/thinking.js";
import { captureSessionId } from "../utils/sessionManager.js";
import { PROVIDERS } from "../providers/index.js";
import { ROLE, GEMINI_ROLE } from "./schema/roles.js";
import { CLAUDE_BLOCK } from "./schema/index.js";
import { extractResponseError, responseErrorToClient } from "./concerns/responseError.js";
import { geminiGenerationFailure } from "./concerns/finishReason.js";
import { normalizeGeminiFrame } from "./concerns/googleResponse.js";
import { lowerKimiDeferredTools } from "./concerns/deferredTools.js";
import { ownRequestBody } from "./concerns/requestOwnership.js";
import { captureGatewayReasoning, restoreGatewayReasoning } from "./concerns/gatewayReasoning.js";
import { rejectUnsupportedTranslationMedia } from "./concerns/requestMedia.js";
import { unsupportedResponseMedia } from "./concerns/responseMedia.js";
import { compressGeminiToolNames } from "./concerns/geminiToolNames.js";
import { normalizeGoogleRequestAliases } from "./formats/gemini.js";
import { normalizeGoogleThinkingAliases } from "./concerns/googleThinking.js";
import { getModelUpstreamId } from "../config/providerModels.js";
import { canonicalizeProviderId } from "../providers/identity.js";
import { assertClaudeAllowlist, hasClaudeToolAllowlist, narrowClaudeToolAllowlist } from "./concerns/claudeToolAllowlist.js";
import { stageClaudeInlineTools } from "./concerns/claudeInlineTools.js";

// Registry for translators. Lazy-init guards against circular-import order:
// translator modules call register() (side-effect) before this module's body runs.
// var (not let): hoisted as undefined so register() can run during circular import (no TDZ).
var requestRegistry;
var responseRegistry;

// Register translator
export function register(from, to, requestFn, responseFn) {
  requestRegistry ??= new Map();
  responseRegistry ??= new Map();
  const key = `${from}:${to}`;
  if (requestFn) {
    requestRegistry.set(key, requestFn);
  }
  if (responseFn) {
    responseRegistry.set(key, responseFn);
  }
}

// No-op: translators self-register via the static imports at the bottom of this file.
function ensureInitialized() {}

// Strip specific content types from messages (explicit opt-in via strip[] in PROVIDER_MODELS)
function stripContentTypes(body, stripList = []) {
  if (!stripList.length || !body.messages || !Array.isArray(body.messages)) return;
  const imageTypes = new Set(["image_url", "image"]);
  const audioTypes = new Set(["audio_url", "input_audio"]);
  const shouldStrip = (type) => {
    if (imageTypes.has(type)) return stripList.includes("image");
    if (audioTypes.has(type)) return stripList.includes("audio");
    return false;
  };
  for (const msg of body.messages) {
    if (!Array.isArray(msg?.content)) continue;
    msg.content = msg.content.filter(part => !shouldStrip(part?.type));
    if (msg.content.length === 0) msg.content = "";
  }
}

// Role the client's conversation actually ended on, in the source format's own
// shape — not every source uses messages[] (Gemini/Antigravity: contents[],
// Responses/Codex: input[]). Only an explicit trailing model/assistant turn is
// real prefill and must reach ensureTrailingUserTurn as ROLE.ASSISTANT; every
// other tail (including no role, e.g. a function output) stays undefined so
// the emptied-turn fix still applies.
function detectClientLastRole(body) {
  if (Array.isArray(body?.messages)) return body.messages[body.messages.length - 1]?.role;
  const items = Array.isArray(body?.contents) ? body.contents : Array.isArray(body?.input) ? body.input : null;
  if (!items) return undefined;
  const role = items[items.length - 1]?.role;
  return role === ROLE.ASSISTANT || role === GEMINI_ROLE.MODEL ? ROLE.ASSISTANT : undefined;
}

export function isGoKimiDeferredToolRoute(provider, model) {
  return canonicalizeProviderId(provider) === "opencode-go" && typeof model === "string" &&
    stripThinkingSuffix(getModelUpstreamId("opencode-go", model)) === "kimi-k3.1-pro";
}

// Inspect only protocol content, never examples in tool arguments or results.
export function findClaudeToolAddition(body) {
  // A misplaced addition in the initial system content is invalid too; the
  // OpenAI bridge otherwise silently drops it while collecting system text.
  if (Array.isArray(body?.system)) {
    const index = body.system.findIndex(block => block?.type === CLAUDE_BLOCK.TOOL_ADDITION);
    if (index !== -1) return `system.${index}`;
  } else if (body?.system?.type === CLAUDE_BLOCK.TOOL_ADDITION) return "system";
  if (!Array.isArray(body?.messages)) return null;
  for (const [messageIndex, message] of body.messages.entries()) {
    const content = message?.content;
    if (Array.isArray(content)) {
      for (const [blockIndex, block] of content.entries()) {
        if (block?.type !== CLAUDE_BLOCK.TOOL_ADDITION) continue;
        return `messages.${messageIndex}.content.${blockIndex}`;
      }
    } else if (content?.type === CLAUDE_BLOCK.TOOL_ADDITION) {
      return `messages.${messageIndex}.content`;
    }
  }
  return null;
}

// Hoisting changes a tool's activation point and cannot represent references or
// redefinitions. Until those semantics can be carried on this exact Chat route,
// reject every top-level addition rather than replace it with omitted-block text.
export function rejectGoKimiDeferredTools(sourceFormat, targetFormat, provider, model, body) {
  if (sourceFormat !== FORMATS.CLAUDE || targetFormat !== FORMATS.OPENAI || !isGoKimiDeferredToolRoute(provider, model)) return;
  const param = findClaudeToolAddition(body);
  if (!param) return;
  const error = new Error("This destination cannot preserve tool_addition semantics; remove the block or select a route that supports mid-conversation tool changes.");
  error.code = "unsupported_parameter";
  error.param = param;
  throw error;
}

// Borrowed input is isolated before preparation; owned input is a private mutable attempt.
export function translateRequest(sourceFormat, targetFormat, model, body, stream = true, credentials = null, provider = null, reqLogger = null, stripList = [], connectionId = null, clientTool = null, capabilities = null, requestContext = null) {
  ensureInitialized();
  rejectGoKimiDeferredTools(sourceFormat, targetFormat, provider, model, body);
  body = ownRequestBody(body, requestContext);
  normalizeTurnEffort(body, sourceFormat, targetFormat);
  const googleSource = isGoogleFormat(sourceFormat);
  if (!requestContext?.googleNormalized) {
    if (googleSource || isGoogleFormat(targetFormat)) normalizeGoogleThinkingAliases(body);
    if (googleSource) body = normalizeGoogleRequestAliases(body, targetFormat);
  }
  const preserveCallerCache = requestContext?.preserveCallerCache ?? usesCallerClaudeCache(sourceFormat, targetFormat, provider, body);
  validateSupportedParams(provider, model, body, targetFormat, null, { sourceFormat });
  rejectUnsupportedTranslationMedia(body, sourceFormat, targetFormat, provider, model, capabilities, credentials);
  const responsesSource = sourceFormat === FORMATS.OPENAI_RESPONSES || sourceFormat === FORMATS.CODEX;
  const responsesTarget = targetFormat === FORMATS.OPENAI_RESPONSES || targetFormat === FORMATS.CODEX;
  if (responsesSource && !responsesTarget) {
    for (const param of ["previous_response_id", "conversation"]) {
      if (body?.[param] == null) continue;
      const error = new Error(`This destination cannot use ${param}; resend the complete conversation or select a Responses-compatible route.`);
      error.code = "unsupported_parameter";
      error.param = param;
      throw error;
    }
  }
  if (targetFormat === FORMATS.CLAUDE && PROVIDERS[provider]?.quirks?.dropOutputConfig) {
    let param;
    if (body?.response_format?.type === "json_schema") param = "response_format";
    else if (body?.text?.format?.type === "json_schema") param = "text.format";
    else if (body?.output_config?.format != null) param = "output_config.format";
    else {
      const request = body?.request || body;
      if (request?.generationConfig?.responseJsonSchema != null) param = "generationConfig.responseJsonSchema";
      else if (request?.generationConfig?.responseSchema != null) param = "generationConfig.responseSchema";
      if (param && body?.request) param = `request.${param}`;
    }
    if (param) {
      const error = new Error(`This destination does not support ${param}; select a destination with structured-output support.`);
      error.code = "unsupported_parameter";
      error.param = param;
      throw error;
    }
  }
  // Resolve aliases before Claude restricts declarations, while selectors
  // and incremental tools still carry their original function/custom kinds.
  const responsesBridge = sourceFormat === FORMATS.OPENAI_RESPONSES &&
    (targetFormat === FORMATS.OPENAI || targetFormat === FORMATS.CLAUDE ||
      targetFormat === FORMATS.OLLAMA || targetFormat === FORMATS.COMMANDCODE || isGoogleFormat(targetFormat));
  const scoped = responsesBridge ? lowerResponsesNamespaces(body) : null;
  const claudeAllowlist = hasClaudeToolAllowlist(sourceFormat, targetFormat, body)
    ? narrowClaudeToolAllowlist(body, sourceFormat, provider) : null;
  const clientLastRole = detectClientLastRole(body);
  let result = provider === "kimi" && targetFormat === FORMATS.CLAUDE
    ? lowerKimiDeferredTools(body, { ownership: "owned" }) : body;
  // Capture thinking intent from the original (pre-translation) body, before any
  // format conversion strips/renames the fields. Applied after translation.
  const thinkingIntent = captureThinking(result);
  const gatewayReasoning = targetFormat === FORMATS.OPENAI && PROVIDERS[provider]?.quirks?.preserveReasoningControls
    ? captureGatewayReasoning(result) : null;
  const sourceThinkingContext = getThinkingContext(result);

  // Keep wire aliases coupled to the destination's declaration rules.
  const { body: compressedBody, toolNameMap: compressedMap } = googleSource
    ? compressGeminiToolNames(result) : compressToolNames(sourceFormat, result, targetFormat);
  result = compressedBody;
  if (sourceFormat === FORMATS.OPENAI_RESPONSES && targetFormat === FORMATS.CLAUDE) {
    stageClaudeInlineTools(result, provider, credentials?.rawHeaders);
  }
  if (compressedMap?.size > 0) {
    result._toolNameMap = compressedMap;
  }

  // Strip explicit content types (opt-in via strip[] in PROVIDER_MODELS entry)
  stripContentTypes(result, stripList);

  // Fill missing IDs without applying a foreign alphabet before source conversion.
  ensureToolCallIds(result, { sanitizeIds: false, sourceFormat, targetFormat });

  // Let source-aware converters pair actual results, including interleaved
  // parallel replies. A placeholder inserted here can mask a real failure.
  const claudeToolBridge = sourceFormat === FORMATS.CLAUDE &&
    (targetFormat === FORMATS.OPENAI || targetFormat === FORMATS.CLAUDE || responsesTarget)
    || sourceFormat === FORMATS.OPENAI && targetFormat === FORMATS.CLAUDE;
  if (!claudeToolBridge && targetFormat !== FORMATS.KIRO && targetFormat !== FORMATS.CURSOR) {
    fixMissingToolResponses(result, {
      preserveInterleavedReplies: sourceFormat === FORMATS.OPENAI && responsesTarget && provider === "codex",
    });
  }


  // Capture session id from the original body (envelope still intact, e.g. antigravity request.sessionId)
  const clientSessionId = captureSessionId(result, credentials, connectionId, targetFormat);
  // Expose to downstream translators (gemini-cli/antigravity envelopes) that run after envelope is stripped
  if (credentials) credentials._clientSessionId = clientSessionId;

  // If same format, skip translation steps
  if (sourceFormat !== targetFormat) {
    // Direct route: if a translator is registered for this exact source:target
    // pair, use it instead of pivoting through OpenAI. This is lossless for
    // pairs like claude:kiro (avoids the claude->openai->kiro double-hop).
    const directFn = requestRegistry.get(`${sourceFormat}:${targetFormat}`);
    if (directFn) {
      result = directFn(model, result, stream, credentials, provider, capabilities);
    } else {
      // Step 1: source -> openai (if source is not openai)
      if (sourceFormat !== FORMATS.OPENAI) {
        const toOpenAI = requestRegistry.get(`${sourceFormat}:${FORMATS.OPENAI}`);
        if (toOpenAI) {
          result = toOpenAI(model, result, stream, credentials, provider, capabilities, preserveCallerCache);
          // Log OpenAI intermediate format
          reqLogger?.logOpenAIRequest?.(result);
        }
      }

      // Kiro consumes intent inside its request builder, before a KAS body exists.
      if (targetFormat === FORMATS.KIRO && sourceFormat !== FORMATS.OPENAI && thinkingIntent?.mode) {
        delete result.reasoning;
        delete result.reasoning_effort;
        delete result.output_config;
        delete result.thinking;
        if (thinkingIntent.mode === "level") result.reasoning_effort = thinkingIntent.level;
        if (thinkingIntent.mode !== "level" || thinkingIntent.display) {
          result.thinking = {
            type: thinkingIntent.mode === "none" ? "disabled" : thinkingIntent.mode === "budget" ? "enabled" : "adaptive",
            ...(thinkingIntent.mode === "budget" ? { budget_tokens: thinkingIntent.budget } : {}),
            ...(thinkingIntent.display ? { display: thinkingIntent.display } : {}),
          };
        }
      } else if (targetFormat === FORMATS.KIRO && sourceFormat !== FORMATS.OPENAI && thinkingIntent?.includeThoughts === false) {
        // Hiding reasoning is not a request to enable adaptive reasoning.
        result.thinking = { display: "omitted" };
      }

      // Step 2: openai -> target (if target is not openai)
      if (targetFormat !== FORMATS.OPENAI) {
        const fromOpenAI = requestRegistry.get(`${FORMATS.OPENAI}:${targetFormat}`);
        if (fromOpenAI) {
          // The next converter builds a new envelope. Keep the freeform
          // declarations local for both JSON and streaming responses.
          const customNames = responsesBridge && result._customToolNames;
          result = fromOpenAI(model, result, stream, credentials, provider);
          if (customNames) result._customToolNames = customNames;
        }
      }
    }
  }

  // Normalize thinking to the target provider-native format (config-driven, capability-aware).
  // Kiro's GenerateAssistantResponse request does not accept the generic top-level
  // `thinking` field; its translators map thinking intent to KAS-compatible
  // systemPrompt/additionalModelRequestFields instead.
  if (targetFormat === FORMATS.CLAUDE) clampClaudeOutputTokens(result, capabilities?.maxOutput);
  const kiroThinkingMappedByTranslator = targetFormat === FORMATS.KIRO;
  if (sourceThinkingContext) setThinkingContext(result, sourceThinkingContext);
  if (gatewayReasoning) {
    restoreGatewayReasoning(result, gatewayReasoning, model);
  } else if (!kiroThinkingMappedByTranslator) {
    applyThinking(targetFormat, model, result, provider, thinkingIntent, capabilities);
    if (provider === "qoder" && targetFormat === FORMATS.OPENAI) {
      // Qoder's own parameter is an effort, even when a catalog model's
      // direct API would reduce that level to a boolean or a token budget.
      const intent = parseSuffix(model).override || thinkingIntent;
      if (intent?.mode === "level") result.reasoning_effort = intent.level;
      else if (intent?.mode === "auto") delete result.reasoning_effort;
    }
  }
  limitTranslatedOpenAIOutput(provider, sourceFormat, model, result);
  normalizeOpenAIOutputCap(targetFormat, model, result);
  const thinkingContext = getThinkingContext(result);

  // Always normalize to clean OpenAI format when target is OpenAI
  // This handles hybrid requests (e.g., OpenAI messages + Claude tools)
  if (targetFormat === FORMATS.OPENAI) {
    result = filterToOpenAIFormat(result, {
      preserveToolResultErrors: provider === "zed",
      preserveGoogleErrorStruct: googleSource,
      preserveCacheControl: !!PROVIDERS[provider]?.quirks?.preserveCacheControl,
      preserveDeveloperRole: provider === "openai" || !!PROVIDERS[provider]?.quirks?.preserveDeveloperRole,
    });
    // Chat clients have always had prompt_cache_key forwarded verbatim (executors such
    // as opencode read it post-translation for session affinity). Only the
    // Responses→Chat hop newly exposes the field, so scope the strict-endpoint guard
    // to that direction; providers opt in via the preservePromptCacheKey quirk.
    if (sourceFormat === FORMATS.OPENAI_RESPONSES) {
      stripUnsupportedChatExtensions(provider, result);
    }
  }

  // Final step: prepare request for Claude format endpoints
  if (targetFormat === FORMATS.CLAUDE) {
    ensureToolCallIds(result, { sanitizeIds: true });
    result = prepareClaudeRequest(result, provider, credentials?.rawHeaders, preserveCallerCache, model);
    assertClaudeAllowlist(result, claudeAllowlist);
    if (Array.isArray(result?.messages)) result.messages = ensureTrailingUserTurn(result.messages, clientLastRole);
  }

  // Converters may rebuild the body and add their own wire-name aliases.
  if (compressedMap?.size > 0) {
    const aliases = result._toolNameMap;
    if (aliases instanceof Map && aliases !== compressedMap && aliases.size > 0) {
      const merged = new Map(compressedMap);
      for (const [wireName, original] of aliases) merged.set(wireName, compressedMap.get(original) || original);
      result._toolNameMap = merged;
    } else {
      result._toolNameMap = compressedMap;
    }
  }

  attachNamespaceMetadata(result, scoped, credentials?.rawHeaders);
  if (thinkingContext) setThinkingContext(result, thinkingContext);
  return result;
}

// Translate response chunk: target -> openai -> source
export function translateResponse(targetFormat, sourceFormat, chunk, state = initState(sourceFormat)) {
  ensureInitialized();
  const restore = value => sourceFormat === FORMATS.CLAUDE
    ? decloakStreamChunk(value, state?.toolNameMap) : decloakOpenAIChunk(value, state?.toolNameMap);
  const google = isGoogleFormat(targetFormat);
  const native = sourceFormat === targetFormat;
  // A translator's failure latch must not suppress native opaque terminals.
  if (native && (!google || state?.responseErrorSent)) return [restore(chunk)];
  if (state?.responseErrorSent) return [];
  state.targetFormat ??= targetFormat;
  state.sourceFormat ??= sourceFormat;
  if (google && chunk != null) chunk = normalizeGeminiFrame(chunk);
  const failure = extractResponseError(chunk, state.provider)
    || (google && geminiGenerationFailure(chunk, state.provider))
    || (!native && unsupportedResponseMedia(targetFormat, sourceFormat, chunk));
  if (failure) {
    state.responseErrorSent = true;
    return [responseErrorToClient(sourceFormat, failure, state)];
  }
  if (native) return [restore(chunk)];
  const list = converted => converted ? (Array.isArray(converted) ? converted : [converted]) : [];
  const direct = responseRegistry.get(`${targetFormat}:${sourceFormat}`);
  if (direct) {
    const results = list(direct(chunk, state));
    return state.toolNameMap?.size ? results.map(restore) : results;
  }

  const toOpenAI = responseRegistry.get(`${targetFormat}:${FORMATS.OPENAI}`);
  const fromOpenAI = responseRegistry.get(`${FORMATS.OPENAI}:${sourceFormat}`);
  const intermediate = toOpenAI ? list(toOpenAI(chunk, state)) : [chunk];
  let results = intermediate;
  if (fromOpenAI) {
    results = [];
    for (const value of intermediate) results.push(...list(fromOpenAI(value, state)));
    if (chunk === null) results.push(...list(fromOpenAI(null, state)));
  }
  if (state?.toolNameMap?.size) results = results.map(restore);
  if (toOpenAI && fromOpenAI && intermediate.length) results._openaiIntermediate = intermediate;
  return results;
}

// Check if translation needed
export function needsTranslation(sourceFormat, targetFormat) {
  return sourceFormat !== targetFormat;
}

// Initialize state for streaming response based on format
export function initState(sourceFormat) {
  // Base state for all formats
  const base = {
    messageId: null,
    model: null,
    textBlockStarted: false,
    thinkingBlockStarted: false,
    inThinkingBlock: false,
    currentBlockIndex: null,
    toolCalls: new Map(),
    finishReason: null,
    finishReasonSent: false,
    usage: null,
    contentBlockIndex: -1
  };

  // Add openai-responses specific fields
  if (sourceFormat === FORMATS.OPENAI_RESPONSES) {
    return {
      ...base,
      seq: 0,
      responseId: `resp_${Date.now()}`,
      created: Math.floor(Date.now() / 1000),
      started: false,
      msgTextBuf: {},
      msgItemAdded: {},
      msgContentAdded: {},
      msgItemDone: {},
      reasoningId: "",
      reasoningIndex: -1,
      reasoningBuf: [],
      reasoningPartAdded: false,
      reasoningDone: false,
      inThinking: false,
      customToolNames: new Set(),
      // Chat Completions usage for response.completed. Not state.usage: other translators in
      // the same pipeline overwrite that in their own shapes.
      responsesUsage: null,
      // finish_reason arrived before usage; response.completed waits for the usage chunk.
      completionPending: false,
      completedSent: false
    };
  }

  return base;
}

// Kept for backward compatibility; translators are already registered at import time.
export function initTranslators() {
  ensureInitialized();
}

// Static side-effect imports: each module calls register() at load (works in ESM + bundler).
import "./request/claude-to-openai.js";
import "./request/openai-to-claude.js";
import "./request/gemini-to-openai.js";
import "./request/openai-to-gemini.js";
import "./request/openai-to-vertex.js";
import "./request/antigravity-to-openai.js";
import "./request/openai-responses.js";
import "./request/openai-to-kiro.js";
import "./request/openai-to-cursor.js";
import "./request/openai-to-ollama.js";
import "./request/openai-to-commandcode.js";
import "./request/claude-to-kiro.js";
import "./response/claude-to-openai.js";
import "./response/openai-to-claude.js";
import "./response/gemini-to-openai.js";
import "./response/openai-to-antigravity.js";
import "./response/openai-responses.js";
import "./response/kiro-to-openai.js";
import "./response/cursor-to-openai.js";
import "./response/ollama-to-openai.js";
import "./response/commandcode-to-openai.js";
import "./response/kiro-to-claude.js";
