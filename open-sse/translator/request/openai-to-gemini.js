import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { readOutputTokenCap } from "../formats/maxTokens.js";
import { readCloudCodeProjectId } from "../../utils/cloudCodeProject.js";
import { openaiToClaudeRequestForAntigravity } from "./openai-to-claude.js";
import { geminiToOpenAIRequest } from "./gemini-to-openai.js";
import { antigravityToOpenAIRequest } from "./antigravity-to-openai.js";
import { isHostedWebSearchTool, responsesWebSearchTools } from "../formats/responsesApi.js";
import { renameGeminiToolReferences } from "../concerns/geminiToolNames.js";
function generateUUID() {
  return crypto.randomUUID();
}

function shortHash(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

import {
  DEFAULT_SAFETY_SETTINGS,
  convertOpenAIContentToParts,
  convertToolResultToGemini,
  normalizeGeminiContents,
  normalizeGeminiToolResultMedia,
  extractTextContent,
  tryParseJSON,
  generateRequestId,
  generateSessionId,
  createCloudCodeToolProjector,
  cloudCodeToolConfig,
  googleSearchTools,
} from "../formats/gemini.js";
import { deriveSessionId, toNumericSessionId } from "../../utils/sessionManager.js";
import { ROLE, GEMINI_ROLE, OPENAI_BLOCK, CLAUDE_BLOCK, RESPONSES_TOOL } from "../schema/index.js";
import { splitToolCallId, googleCallSignature, thoughtSignatureError, validateGoogleThoughtSignatures } from "../concerns/thoughtSignature.js";
import { expandToolResultMessages } from "../concerns/toolCall.js";
import { antigravityOutputConfig, geminiOutputConfig } from "../concerns/structuredOutput.js";
import { translateOpenAIToolChoice } from "../concerns/openAIToolChoice.js";
import { assertClaudeAllowlist, narrowClaudeToolAllowlist } from "../concerns/claudeToolAllowlist.js";

// Sanitize function names for Gemini API.
// Gemini requires: starts with [a-zA-Z_], followed by [a-zA-Z0-9_.:\-], max 64 chars.
// Replace any invalid character with '_' and disambiguate with hash suffix on collision or truncation.
function sanitizeGeminiFunctionName(name, existingNames = new Set(), toolNameMap = null) {
  if (typeof name !== "string" || !name.trim()) {
    throw Object.assign(new Error("Google functions require a nonempty name."), { code: "unsupported_parameter", param: "tools" });
  }
  if (toolNameMap && toolNameMap.has(name)) {
    return toolNameMap.get(name);
  }

  // Replace any char not in [a-zA-Z0-9_.:\-] with '_'
  let sanitized = name.replace(/[^a-zA-Z0-9_.:\-]/g, "_");
  // First char must be letter or underscore
  if (!/^[a-zA-Z_]/.test(sanitized)) {
    sanitized = "_" + sanitized;
  }
  // Truncate to 64 chars max
  if (sanitized.length <= 64 && !existingNames.has(sanitized)) {
    existingNames.add(sanitized);
    if (toolNameMap) toolNameMap.set(name, sanitized);
    return sanitized;
  }

  // Disambiguate with deterministic hash suffix on collision or truncation
  const hash = shortHash(name);
  const base = sanitized.substring(0, 55);
  let finalName = `${base}_${hash}`;
  let counter = 1;
  while (existingNames.has(finalName)) {
    finalName = `${sanitized.substring(0, 50)}_${hash}_${counter++}`;
  }
  existingNames.add(finalName);
  if (toolNameMap) toolNameMap.set(name, finalName);
  return finalName;
}

export function sanitizeAntigravitySystemPrompt(text) {
  if (typeof text !== "string") return text;
  return text.replace(
    "You are Hermes Agent, an intelligent AI assistant created by Nous Research.",
    "You are Hermes Agent. You are an intelligent AI assistant created by Nous Research."
  );
}

// Google call IDs are unique across the entire history, but OpenAI clients may
// reuse them. Keep wire IDs and results on call occurrences, never on the source
// messages: the same body can be retried against another provider.
function normalizeGeminiToolCalls(messages) {
  const reservedIds = new Set();
  const callsByMessage = new Map();
  const pendingById = new Map();
  let ambiguous;
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role === ROLE.ASSISTANT && Array.isArray(msg.tool_calls)) {
      const calls = [];
      for (const tc of msg.tool_calls) {
        if (tc === null || typeof tc !== "object" || Array.isArray(tc)) {
          throw Object.assign(new Error("Expected a Chat tool call object."), {
            code: "unsupported_parameter", param: "messages.tool_calls",
          });
        }
        if (tc.toolCall != null || tc.tool_call != null || tc.toolResponse != null || tc.tool_response != null) {
          throw Object.assign(new Error("Google server tools require native history, not a Chat tool call."), {
            code: "unsupported_parameter", param: "messages.tool_calls",
          });
        }
        if (tc.type !== OPENAI_BLOCK.FUNCTION) continue;
        if (typeof tc.function?.name !== "string" || !tc.function.name.trim()) {
          throw Object.assign(new Error("Google function calls require a nonempty name."), {
            code: "unsupported_parameter", param: "messages.tool_calls.function.name",
          });
        }
        const { rawId, thoughtSignature: encoded } = splitToolCallId(tc.id, null, { strict: true });
        const thoughtSignature = googleCallSignature(tc, encoded, "messages.tool_calls");
        const call = { toolCall: tc, wireId: rawId, thoughtSignature, args: googleCallArguments(tc.function.arguments) };
        calls.push(call);
        reservedIds.add(rawId);
        let group = pendingById.get(rawId);
        if (group?.turn !== i) pendingById.set(rawId, group = { turn: i, calls: [] });
        group.calls.push(call);
      }
      callsByMessage.set(i, calls);
    } else if (msg.role === ROLE.TOOL && msg.tool_call_id) {
      const param = `messages.${i}.tool_call_id`;
      const { rawId, thoughtSignature } = splitToolCallId(msg.tool_call_id, null, { strict: true, param });
      const group = pendingById.get(rawId);
      if (!group) continue;
      if (group.calls.length === 1) {
        const call = group.calls[0];
        if (thoughtSignature && call.thoughtSignature !== thoughtSignature) throw thoughtSignatureError(param);
        call.responseIndex ??= i;
      } else if (thoughtSignature) {
        if (!group.signed) {
          group.signed = new Map();
          for (const call of group.calls) {
            if (!call.thoughtSignature) continue;
            let queue = group.signed.get(call.thoughtSignature);
            if (!queue) group.signed.set(call.thoughtSignature, queue = { calls: [], next: 0 });
            queue.calls.push(call);
          }
        }
        const queue = group.signed.get(thoughtSignature);
        if (!queue || queue.next === queue.calls.length) throw thoughtSignatureError(param);
        queue.calls[queue.next++].responseIndex = i;
      } else {
        // Reserve signed replies first, even if a raw-ID reply arrived
        // earlier. Only indistinguishable remaining occurrences pair FIFO.
        if (!group.rawReplies) {
          group.rawReplies = [];
          (ambiguous ??= []).push(group);
        }
        group.rawReplies.push(i);
      }
    }
  }
  if (ambiguous) for (const group of ambiguous) {
    let index = 0;
    for (const call of group.calls) {
      if (index === group.rawReplies.length) break;
      call.responseIndex ??= group.rawReplies[index++];
    }
  }
  const usedIds = new Set();
  const nextSuffixById = new Map();
  for (const calls of callsByMessage.values()) {
    for (const call of calls) {
      const rawId = call.wireId;
      if (usedIds.has(rawId)) {
        let suffix = nextSuffixById.get(rawId) || 2;
        do {
          call.wireId = `${rawId}_d${suffix++}`;
        } while (reservedIds.has(call.wireId) || usedIds.has(call.wireId));
        nextSuffixById.set(rawId, suffix);
      }
      usedIds.add(call.wireId);
      if (call.responseIndex === undefined) continue;
      const reply = messages[call.responseIndex];
      call.response = reply.content;
      call.isError = reply.is_error === true || reply.status === "error";
    }
  }
  return callsByMessage;
}

// Normalize before the Claude bridge so its global name map sees unique IDs,
// and retain original tool content for MIME metadata that Claude cannot carry.
function normalizeAntigravityClaudeHistory(body) {
  const messages = Array.isArray(body.messages) ? [...expandToolResultMessages(body.messages)] : [];
  const callsByMessage = normalizeGeminiToolCalls(messages);
  const responseIds = new Map();
  const toolResponses = new Map();
  const toolSignatures = new Map();
  for (const [index, calls] of callsByMessage) {
    // The Claude bridge keeps result-message order. Reorder only a complete
    // contiguous parallel run, moving the original typed content with its ID.
    const contiguous = calls.every(call => call.responseIndex > index && call.responseIndex <= index + calls.length);
    let destination = index;
    for (const call of calls) {
      if (call.thoughtSignature) toolSignatures.set(call.wireId, call.thoughtSignature);
      if (call.responseIndex !== undefined) {
        responseIds.set(contiguous ? ++destination : call.responseIndex, call.wireId);
        toolResponses.set(call.wireId, messages[call.responseIndex]);
      }
    }
  }
  const normalized = messages.map((message, index) => {
    const calls = callsByMessage.get(index);
    if (calls) {
      let callIndex = 0;
      return { ...message, tool_calls: message.tool_calls.map(call => {
        if (call.type !== OPENAI_BLOCK.FUNCTION) return call;
        const normalized = calls[callIndex++];
        return { ...call, id: normalized.wireId, function: { ...call.function, arguments: normalized.args } };
      }) };
    }
    if (responseIds.has(index)) {
      const id = responseIds.get(index);
      return { ...toolResponses.get(id), tool_call_id: id };
    }
    return message;
  });
  return { body: { ...body, messages: normalized }, toolResponses, toolSignatures };
}

// Web-search intent in client tool shapes that must become Gemini native
// grounding instead of being dropped (decolua/9router#6060). Function-typed
// tools keep their declaration semantics even when named web_search.
function isWebSearchTool(t) {
  if (!t || typeof t !== "object") return false;
  if (isHostedWebSearchTool(t)) return true;
  if (t.type || t.input_schema || t.function || t.parameters) return false;
  if (t.googleSearch != null || t.google_search != null) return true;
  const name = t.name || "";
  return /^(web_search|webSearch|googleSearch|google_search)$/.test(name);
}

function excludesSearch(choice) {
  const type = choice?.type ?? choice;
  return type === "none" || type === OPENAI_BLOCK.FUNCTION || type === RESPONSES_TOOL.ALLOWED_TOOLS || type === "tool";
}

function chatSearch(tool) {
  const explicit = tool.googleSearch ?? tool.google_search;
  if (explicit != null) {
    if (typeof explicit !== "object" || Array.isArray(explicit) ||
        Object.keys(tool).some(key => key !== "googleSearch" && key !== "google_search") ||
        (tool.googleSearch != null && tool.google_search != null)) {
      throw Object.assign(new Error("Supply one Google Search settings object."), { code: "unsupported_parameter", param: "tools" });
    }
    return { googleSearch: explicit };
  }
  if (Object.keys(tool).some(key => key !== "type" && key !== "name") ||
      (tool.name != null && !/^(web_search|webSearch|googleSearch|google_search)$/.test(tool.name))) {
    throw Object.assign(new Error("This route cannot preserve the requested search options."), {
      code: "unsupported_parameter", param: "tools",
    });
  }
  return { googleSearch: {} };
}

function hostedSearch(body, target, model) {
  const tools = responsesWebSearchTools(body);
  if (!tools) return;
  const choice = body.tool_choice?.type ?? body.tool_choice;
  if (excludesSearch(choice)) return;
  // Do not silently widen domain filters, location or an offline-only
  // request. Neither API can express a forced hosted search via function mode.
  if (choice != null && choice !== "auto") {
    throw Object.assign(new Error("This Google route cannot enforce the hosted search choice."), {
      code: "unsupported_parameter", param: "tool_choice",
    });
  }
  if (tools.length !== 1 || Object.keys(tools[0]).some(key => key !== "type") || isClaudeModel(model) ||
      (target === FORMATS.GEMINI_CLI && body.tools?.length)) {
    throw Object.assign(new Error("This route cannot preserve the requested hosted search options or tool combination."), {
      code: "unsupported_parameter", param: "tools",
    });
  }
  return [{ googleSearch: {} }];
}

function googleCallArguments(value) {
  if (value == null || value === "") return {};
  const parsed = tryParseJSON(value);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw Object.assign(new Error("Google function arguments must be a JSON object."), {
      code: "unsupported_parameter", param: "messages.tool_calls.function.arguments",
    });
  }
  return parsed;
}

function toolSchema(fn, project) {
  const schema = fn.parameters ?? fn.input_schema ?? { type: "object", properties: {} };
  if (typeof schema !== "object" || Array.isArray(schema) ||
      (fn.strict != null && typeof fn.strict !== "boolean") || (project && fn.strict === true)) {
    throw Object.assign(new Error("This destination requires an object schema and cannot preserve unsupported strict tool constraints."), {
      code: "unsupported_parameter", param: "tools",
    });
  }
  return project ? { parameters: project(schema) } : { parametersJsonSchema: schema };
}

function geminiToolChoice(choice, rename) {
  if (choice === "none" || choice?.type === "none") return { mode: "NONE" };
  if (choice === "auto" || choice?.type === "auto") return { mode: "AUTO" };
  if (choice === "required" || choice?.type === "required" || choice?.type === "any") return { mode: "ANY" };
  const name = choice?.function?.name || ((choice?.type === OPENAI_BLOCK.FUNCTION || choice?.type === "tool") && choice.name);
  if (name) return { mode: "ANY", allowedFunctionNames: [rename(name)] };
  if (choice?.type === RESPONSES_TOOL.ALLOWED_TOOLS && choice.allowed_tools) {
    return {
      mode: choice.allowed_tools.mode === "required" ? "ANY" : "VALIDATED",
      allowedFunctionNames: choice.allowed_tools.tools.map(tool => rename(tool.function?.name || tool.name)),
    };
  }
  return undefined;
}

// Core: Convert OpenAI request to Gemini format (base for all variants)
export function openaiToGeminiBase(model, body, stream, target) {
  const useJSONSchema = target === FORMATS.GEMINI || target === FORMATS.VERTEX;
  const result = {
    model: model,
    contents: [],
    generationConfig: {},
    safetySettings: DEFAULT_SAFETY_SETTINGS.map(setting => ({ ...setting }))
  };

  const existingToolNames = new Set();
  const toolNameMap = new Map();

  // Generation config
  if (body.temperature !== undefined) {
    result.generationConfig.temperature = body.temperature;
  }
  if (body.top_p !== undefined) {
    result.generationConfig.topP = body.top_p;
  }
  if (body.top_k !== undefined) {
    result.generationConfig.topK = body.top_k;
  }
  // OpenAI `stop` (string or array) ⇄ Gemini `stopSequences` (array, max 5).
  // Previously dropped, so a client asking for deterministic truncation got
  // untruncated output whenever the request was served by a Gemini upstream.
  if (body.stop !== undefined) {
    const stops = (Array.isArray(body.stop) ? body.stop : [body.stop])
      .filter((s) => typeof s === "string" && s.length > 0)
      .slice(0, 5);
    if (stops.length > 0) result.generationConfig.stopSequences = stops;
  }
  // `seed` maps to Gemini's deterministic-sampling seed. Carried over so a
  // reproducibility request is not silently ignored.
  if (Number.isFinite(body.seed)) {
    result.generationConfig.seed = body.seed;
  }
  const outputCap = readOutputTokenCap(body);
  if (outputCap !== undefined) {
    result.generationConfig.maxOutputTokens = outputCap;
  }
  if (useJSONSchema && body.response_format != null) {
    Object.assign(result.generationConfig, geminiOutputConfig(body.response_format));
  }

  const messages = Array.isArray(body.messages) ? [...expandToolResultMessages(body.messages)] : [];
  const callsByMessage = normalizeGeminiToolCalls(messages);

  // Convert messages
  if (messages.length) {
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      const role = msg.role;
      const content = msg.content;

      if (role === ROLE.SYSTEM || role === ROLE.DEVELOPER) {
        const text = sanitizeAntigravitySystemPrompt(typeof content === "string" ? content : extractTextContent(content));
        if (text) {
          if (!result.systemInstruction) {
            result.systemInstruction = {
              role: GEMINI_ROLE.USER,
              parts: [{ text }]
            };
          } else {
            result.systemInstruction.parts.push({ text });
          }
        }
      } else if (role === ROLE.USER) {
        const parts = convertOpenAIContentToParts(content);
        if (parts.length > 0) {
          result.contents.push({ role: GEMINI_ROLE.USER, parts });
        }
      } else if (role === ROLE.ASSISTANT) {
        const parts = [];

        // OpenAI reasoning has no Google signature; preserve it without inventing one.
        if (msg.reasoning_content) {
          parts.push({
            thought: true,
            text: msg.reasoning_content
          });
        }

        if (content) {
          parts.push(...convertOpenAIContentToParts(content));
        }

        if (msg.tool_calls && Array.isArray(msg.tool_calls)) {
          const toolCalls = callsByMessage.get(i);
          for (const call of toolCalls) {
            const tc = call.toolCall;
            const args = call.args;
            parts.push({
              ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {}),
              functionCall: {
                id: call.wireId,
                name: sanitizeGeminiFunctionName(tc.function.name, existingToolNames, toolNameMap),
                args: args
              }
            });
          }

          if (parts.length > 0) {
            result.contents.push({ role: GEMINI_ROLE.MODEL, parts });
          }

          // Emit each result next to its own call, in the original call order.
          if (toolCalls.some(call => call.response !== undefined)) {
            const toolParts = [];
            for (const call of toolCalls) {
              if (call.response === undefined) continue;
              const name = call.toolCall.function.name;
              const converted = convertToolResultToGemini(call.response, call.isError);

              toolParts.push({
                functionResponse: {
                  id: call.wireId,
                  name: sanitizeGeminiFunctionName(name, existingToolNames, toolNameMap),
                  response: converted.response
                }
              });
              toolParts.push(...converted.parts);
            }
            if (toolParts.length > 0) {
              result.contents.push({ role: GEMINI_ROLE.USER, parts: toolParts });
            }
          }
        } else if (parts.length > 0) {
          result.contents.push({ role: GEMINI_ROLE.MODEL, parts });
        }
      }
    }
  }

  // Convert tools
  const functionDeclarations = [];
  let project;
  let grounding = googleSearchTools(body) ?? hostedSearch(body, target, model);
  if (Array.isArray(body.tools)) {
    for (const tool of body.tools) {
      if (isWebSearchTool(tool)) {
        if (!excludesSearch(body.tool_choice)) {
          if (grounding) throw Object.assign(new Error("Supply one search declaration."), { code: "unsupported_parameter", param: "tools" });
          grounding = [chatSearch(tool)];
        }
        continue;
      }
      const fn = tool?.input_schema && tool.name ? tool
        : tool?.type === OPENAI_BLOCK.FUNCTION || tool?.type == null ? tool?.function : null;
      if (!fn) continue;
      functionDeclarations.push({
        name: sanitizeGeminiFunctionName(fn.name, existingToolNames, toolNameMap),
        description: fn.description || "",
        ...toolSchema(fn, useJSONSchema ? null : (project ??= createCloudCodeToolProjector())),
      });
    }
  }
  if (functionDeclarations.length || grounding) {
    result.tools = functionDeclarations.length ? [{ functionDeclarations }] : [];
    if (grounding) result.tools.push(...grounding);
  }
  // functionCallingConfig requires function declarations; a search-only
  // request must not be forced into an invalid function-calling mode.
  const selector = body.tool_choice?.type === RESPONSES_TOOL.ALLOWED_TOOLS
    ? translateOpenAIToolChoice(body.tool_choice, body.tools, FORMATS.OPENAI) : body.tool_choice;
  const choice = geminiToolChoice(selector, name => sanitizeGeminiFunctionName(name, existingToolNames, toolNameMap));
  if (grounding && ((selector != null && !choice) || (!functionDeclarations.length && choice?.mode === "ANY"))) {
    throw Object.assign(new Error("This route cannot enforce the requested hosted search choice."), {
      code: "unsupported_parameter", param: "tool_choice",
    });
  }
  if (choice?.allowedFunctionNames?.length) {
    const declared = new Set(functionDeclarations.map(fn => fn.name));
    if (choice.allowedFunctionNames.some(name => !declared.has(name))) {
      throw Object.assign(new Error("Select a declared Google function."), { code: "unsupported_parameter", param: "tool_choice" });
    }
  }
  if (choice && functionDeclarations.length) result.toolConfig = { functionCallingConfig: choice };
  // The Developer API needs this opt-in for mixed tools. Do not infer
  // support for the same field on Vertex or Cloud Code.
  if (target === FORMATS.GEMINI && functionDeclarations.length && grounding?.some(tool => tool.googleSearch)) {
    (result.toolConfig ??= {}).includeServerSideToolInvocations = true;
  }

  result.contents = validateGoogleThoughtSignatures(result.contents, model, "contents", target);
  result.contents = normalizeGeminiContents(result.contents, model);

  // Expose toolNameMap (sanitizedName -> originalName) for response decloaking
  if (toolNameMap.size > 0) {
    const reverseMap = new Map();
    for (const [orig, sanitized] of toolNameMap.entries()) {
      reverseMap.set(sanitized, orig);
    }
    result._toolNameMap = reverseMap;
  }

  return result;
}

// OpenAI -> Gemini (standard API)
export function openaiToGeminiRequest(model, body, stream) {
  return openaiToGeminiBase(model, body, stream, FORMATS.GEMINI);
}

// OpenAI -> Gemini CLI (Cloud Code Assist)
export function openaiToGeminiCLIRequest(model, body, stream) {
  const result = openaiToGeminiBase(model, body, stream, FORMATS.GEMINI_CLI);
  const outputConfig = antigravityOutputConfig(body, model);
  if (outputConfig) Object.assign(result.generationConfig, outputConfig);
  return result;
}

// Wrap Gemini CLI format in Cloud Code wrapper
function wrapInCloudCodeEnvelope(model, geminiCLI, credentials = null, isAntigravity = false) {
  const projectId = readCloudCodeProjectId(credentials);

  const envelope = {
    project: projectId,
    model: model,
    userAgent: isAntigravity ? "antigravity" : "gemini-cli",
    requestId: isAntigravity ? `agent-${generateUUID()}` : generateRequestId(),
    request: {
      sessionId: toNumericSessionId(credentials?._clientSessionId) || (isAntigravity ? deriveSessionId(credentials?.email || credentials?.connectionId) : generateSessionId()),
      contents: geminiCLI.contents,
      systemInstruction: geminiCLI.systemInstruction,
      generationConfig: geminiCLI.generationConfig,
      tools: geminiCLI.tools,
    }
  };

  // Antigravity specific fields: omit requestType="agent" to prevent false upstream 429 quota exhaustion (#3986)
  if (!isAntigravity) {
    // Keep safetySettings for Gemini CLI
    envelope.request.safetySettings = geminiCLI.safetySettings;
  }

  const toolConfig = cloudCodeToolConfig(geminiCLI.tools, geminiCLI.toolConfig);
  if (toolConfig) envelope.request.toolConfig = toolConfig;

  if (geminiCLI._toolNameMap) {
    envelope._toolNameMap = geminiCLI._toolNameMap;
  }

  return envelope;
}

// Wrap Claude format in Cloud Code envelope for Antigravity
function wrapInCloudCodeEnvelopeForClaude(model, claudeRequest, credentials, toolResponses, toolSignatures, grounding) {
  const projectId = readCloudCodeProjectId(credentials);
  const existingToolNames = new Set();
  const toolNameMap = new Map();

  const envelope = {
    project: projectId,
    model: model,
    userAgent: "antigravity",
    requestId: `agent-${generateUUID()}`,
    request: {
      sessionId: toNumericSessionId(credentials?._clientSessionId) || deriveSessionId(credentials?.email || credentials?.connectionId),
      contents: [],
      generationConfig: {
        temperature: claudeRequest.temperature ?? 1,
        maxOutputTokens: claudeRequest.max_tokens ?? 4096
      }
    }
  };
  if (claudeRequest.top_p !== undefined) envelope.request.generationConfig.topP = claudeRequest.top_p;
  if (claudeRequest.top_k !== undefined) envelope.request.generationConfig.topK = claudeRequest.top_k;
  if (claudeRequest.stop_sequences !== undefined) envelope.request.generationConfig.stopSequences = [...claudeRequest.stop_sequences];

  // Build tool_use id -> name map so functionResponse can use the correct name
  const toolUseIdToName = new Map();
  if (claudeRequest.messages && Array.isArray(claudeRequest.messages)) {
    for (const msg of claudeRequest.messages) {
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block.type === CLAUDE_BLOCK.TOOL_USE && block.id && block.name) {
            toolUseIdToName.set(block.id, block.name);
          }
        }
      }
    }
  }

  // Convert Claude messages to Gemini contents
  if (claudeRequest.messages && Array.isArray(claudeRequest.messages)) {
    for (const msg of claudeRequest.messages) {
      const parts = [];

      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block.type === CLAUDE_BLOCK.TEXT) {
            parts.push({ text: block.text });
          } else if (block.type === CLAUDE_BLOCK.IMAGE) {
            if (block.source?.type === "base64" && block.source.data) {
              parts.push({
                inlineData: {
                  mimeType: block.source.media_type,
                  data: block.source.data
                }
              });
            } else if (block.source?.type === "url" && block.source.url) {
              parts.push({
                fileData: {
                  fileUri: block.source.url,
                  mimeType: "image/*"
                }
              });
            }
          } else if (block.type === CLAUDE_BLOCK.DOCUMENT) {
            if (block.source?.type === "base64" && block.source.data) {
              parts.push({
                inlineData: {
                  mimeType: block.source.media_type,
                  data: block.source.data
                }
              });
            }
          } else if (block.type === CLAUDE_BLOCK.TOOL_USE) {
            parts.push({
              ...(toolSignatures.has(block.id) ? { thoughtSignature: toolSignatures.get(block.id) } : {}),
              functionCall: {
                id: block.id,
                name: sanitizeGeminiFunctionName(block.name, existingToolNames, toolNameMap),
                args: googleCallArguments(block.input)
              }
            });
          } else if (block.type === CLAUDE_BLOCK.TOOL_RESULT) {
            const original = toolResponses.get(block.tool_use_id);
            const converted = convertToolResultToGemini(original ? original.content : block.content, block.is_error === true);
            // Resolve the original tool name from the id — Gemini requires it to match the functionCall name
            const resolvedName = toolUseIdToName.has(block.tool_use_id)
              ? sanitizeGeminiFunctionName(toolUseIdToName.get(block.tool_use_id), existingToolNames, toolNameMap)
              : "tool";
            parts.push({
              functionResponse: {
                id: block.tool_use_id,
                name: resolvedName,
                response: converted.response
              }
            });
            parts.push(...converted.parts);
          }
        }
      } else if (typeof msg.content === "string") {
        parts.push({ text: msg.content });
      }

      if (parts.length > 0) {
        envelope.request.contents.push({
          role: msg.role === ROLE.ASSISTANT ? GEMINI_ROLE.MODEL : GEMINI_ROLE.USER,
          parts
        });
      }
    }
  }

  // Convert Claude tools to Gemini functionDeclarations (+ native grounding
  // for Anthropic web_search built-ins, decolua/9router#6060)
  const functionDeclarations = [];
  let project;
  for (const tool of claudeRequest.tools || []) {
    if (isWebSearchTool(tool)) {
      if (claudeRequest.tool_choice?.type !== "none") grounding ??= [{ googleSearch: {} }];
      continue;
    }
    if (tool.name && tool.input_schema) {
      functionDeclarations.push({
        name: sanitizeGeminiFunctionName(tool.name, existingToolNames, toolNameMap),
        description: tool.description || "",
        ...toolSchema(tool, project ??= createCloudCodeToolProjector()),
      });
    }
  }
  if (functionDeclarations.length || grounding) {
    envelope.request.tools = functionDeclarations.length ? [{ functionDeclarations }] : [];
    if (grounding) envelope.request.tools.push(...grounding);
  }
  const choice = geminiToolChoice(claudeRequest.tool_choice, name => sanitizeGeminiFunctionName(name, existingToolNames, toolNameMap));
  const toolConfig = cloudCodeToolConfig(envelope.request.tools, choice && functionDeclarations.length ? { functionCallingConfig: choice } : null);
  if (toolConfig) envelope.request.toolConfig = toolConfig;

  const systemParts = [];
  // Merge user system prompt from claudeRequest
  if (claudeRequest.system) {
    if (Array.isArray(claudeRequest.system)) {
      for (const block of claudeRequest.system) {
        if (block.text) systemParts.push({ text: block.text });
      }
    } else if (typeof claudeRequest.system === "string") {
      systemParts.push({ text: claudeRequest.system });
    }
  }

  if (systemParts.length > 0) {
    envelope.request.systemInstruction = { role: GEMINI_ROLE.USER, parts: systemParts };
  }

  validateGoogleThoughtSignatures(envelope.request.contents, model);
  envelope.request.contents = normalizeGeminiContents(envelope.request.contents, model);

  if (toolNameMap.size > 0) {
    const reverseMap = new Map();
    for (const [orig, sanitized] of toolNameMap.entries()) {
      reverseMap.set(sanitized, orig);
    }
    envelope._toolNameMap = reverseMap;
  }

  return envelope;
}

// Detect if model should use Claude backend in Antigravity
// Claude models have specific ID patterns — more reliable than caps at routing level
function isClaudeModel(model) {
  return model.toLowerCase().includes("claude");
}

// OpenAI -> Antigravity (Sandbox Cloud Code with wrapper)
export function openaiToAntigravityRequest(model, body, stream, credentials = null) {
  if (isClaudeModel(model)) {
    antigravityOutputConfig(body, model);
    // Validate before the Claude bridge can coerce an invalid cap or replace zero.
    readOutputTokenCap(body);
    const normalized = normalizeAntigravityClaudeHistory(body);
    // Claude accepts a tool mode but has no subset field. Restrict the
    // declarations before this bridge can turn allowed_tools into auto.
    const bridge = { ...normalized.body };
    const subset = bridge.tool_choice?.type === RESPONSES_TOOL.ALLOWED_TOOLS
      ? narrowClaudeToolAllowlist(bridge, FORMATS.OPENAI, FORMATS.ANTIGRAVITY) : null;
    const claudeRequest = openaiToClaudeRequestForAntigravity(model, bridge, stream);
    assertClaudeAllowlist(claudeRequest, subset);
    return wrapInCloudCodeEnvelopeForClaude(model, claudeRequest, credentials, normalized.toolResponses, normalized.toolSignatures,
      googleSearchTools(body) ?? hostedSearch(body, FORMATS.ANTIGRAVITY, model));
  }

  const geminiCLI = openaiToGeminiCLIRequest(model, body, stream);
  return wrapInCloudCodeEnvelope(model, geminiCLI, credentials, true);
}

// The Chat declaration omits Google response constraints and maps VALIDATED
// to auto. Recover only the original normalized controls, matching declarations
// by name rather than position (a Cloud Code allowlist can narrow the list).
function restoreGoogleTools(request, wire, reverseNames, target) {
  let aliases;
  if (reverseNames) {
    for (const [name, original] of reverseNames) {
      if (name !== original) (aliases ??= new Map()).set(original, name);
    }
  }
  let metadata;
  for (const group of request.tools ?? []) {
    const declarations = group.functionDeclarations ?? group.function_declarations;
    if (!declarations) continue;
    for (const fn of declarations) {
      if (fn.response == null && fn.responseJsonSchema == null && fn.response_json_schema == null && fn.behavior == null) continue;
      (metadata ??= new Map()).set(fn.name, fn);
    }
  }
  if (metadata) for (const group of wire.tools ?? []) {
    if (!group.functionDeclarations) continue;
    for (const fn of group.functionDeclarations) {
      const original = metadata.get(reverseNames?.get(fn.name) ?? fn.name);
      if (!original) continue;
      const schema = original.responseJsonSchema ?? original.response_json_schema;
      if (schema != null) fn.responseJsonSchema = schema;
      else if (original.response != null) fn.response = original.response;
      if (original.behavior != null) fn.behavior = original.behavior;
    }
  }
  const renamed = aliases ? renameGeminiToolReferences(request, aliases) : request;
  const config = renamed.toolConfig;
  if (config?.includeServerSideToolInvocations != null) {
    (wire.toolConfig ??= {}).includeServerSideToolInvocations = config.includeServerSideToolInvocations;
  }
  const selection = config?.functionCallingConfig;
  if (selection && wire.tools?.some(group => group.functionDeclarations?.length)) {
    const choice = (wire.toolConfig ??= {}).functionCallingConfig ??= {};
    if (selection.mode != null) choice.mode = selection.mode;
    if (selection.allowedFunctionNames) choice.allowedFunctionNames = selection.allowedFunctionNames;
    if (target === FORMATS.VERTEX && selection.streamFunctionCallArguments != null) {
      choice.streamFunctionCallArguments = selection.streamFunctionCallArguments;
    }
  }
  return renamed.contents;
}

// Project declarations and generation controls through the existing target
// codec, but not GenerateContent history. Chat cannot represent server tools,
// signed reasoning, detached Parts or the order of calls among those Parts.
export function translateGoogleBridge(source, target, fromChat, model, body, stream, credentials) {
  const controls = source === FORMATS.ANTIGRAVITY ? antigravityToOpenAIRequest : geminiToOpenAIRequest;
  const request = body.request ?? body;
  const { generationConfig, systemInstruction, tools, toolConfig } = request;
  const pivot = controls(model, { generationConfig, systemInstruction, tools, toolConfig }, stream);
  const result = fromChat(model, pivot, stream, credentials);
  const wire = result.request ?? result;
  // The registry owns this private snapshot. Do not import credentials,
  // session bindings or unrecognized request options from the source.
  if (request.contents) normalizeGeminiToolResultMedia(request);
  const contents = restoreGoogleTools(request, wire, result._toolNameMap, target);
  const path = body.request ? "request.contents" : "contents";
  if (contents) wire.contents = validateGoogleThoughtSignatures(contents, model, path, target);
  return result;
}

function registerGoogleDestination(target, fromChat) {
  register(FORMATS.OPENAI, target, fromChat, null);
  for (const source of [FORMATS.GEMINI, FORMATS.GEMINI_CLI, FORMATS.ANTIGRAVITY, FORMATS.VERTEX]) {
    if (source !== target) register(source, target, translateGoogleBridge.bind(null, source, target, fromChat), null);
  }
}

registerGoogleDestination(FORMATS.GEMINI, openaiToGeminiRequest);
registerGoogleDestination(FORMATS.GEMINI_CLI, (model, body, stream, credentials) => wrapInCloudCodeEnvelope(model, openaiToGeminiCLIRequest(model, body, stream), credentials));
registerGoogleDestination(FORMATS.ANTIGRAVITY, openaiToAntigravityRequest);
