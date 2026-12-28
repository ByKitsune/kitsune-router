import {
  KIRO_AGENTIC_SYSTEM_PROMPT,
  KIRO_RESPONSE_POLICY,
  applyKiroThinkingOverride,
  buildKiroAdditionalModelRequestFieldsForModel,
  buildThinkingSystemPrefix,
  resolveDefaultProfileArn,
  resolveKiroModelIntent,
  resolveKiroThinkingBudget,
  usesKiroNativeGptEffort,
} from "../../config/kiroConstants.js";
import { applyKiroSessionReplay } from "../../utils/kiroSessionReplay.js";
import { resolveContinuationId, resolveSessionIdentity } from "../../utils/sessionManager.js";
import { FORMATS } from "../formats.js";
import { readOutputTokenCap } from "../formats/maxTokens.js";
import { CLAUDE_BLOCK, DEFAULT_IMAGE_MIME, OPENAI_BLOCK, RESPONSES_ITEM, RESPONSES_TOOL, ROLE } from "../schema/index.js";
import { parseDataUri } from "./image.js";
import { canonicalizeKiroConversation, kiroEmptyUserContent, normalizeKiroToolSpecs } from "./kiroConversation.js";
import { isExplicitToolMediaPart, normalizeMediaPart } from "./multimodal.js";
import { rejectUnresolvedKiroImages } from "./requestMedia.js";
import { captureThinking } from "./thinkingUnified.js";

function unsupported(param, detail) {
  throw Object.assign(new Error(`Kiro cannot preserve ${param}. ${detail}`), { code: "unsupported_parameter", param });
}

function toolPolicy(body) {
  const choice = body.tool_choice;
  const mode = typeof choice === "string" ? choice : choice?.type;
  if (mode === "none") return false;
  if (choice != null && mode !== "auto") {
    unsupported("tool_choice", "Use auto or none, or choose a destination with native tool selection.");
  }
  if (body.tools != null && !Array.isArray(body.tools)) unsupported("tools", "Send an array of client tools.");
  if (!body.tools?.length) return true;
  if (body.parallel_tool_calls === false || choice?.disable_parallel_tool_use === true) {
    unsupported(body.parallel_tool_calls === false ? "parallel_tool_calls" : "tool_choice.disable_parallel_tool_use",
      "Choose a destination that can enforce a single tool call.");
  }
  for (let i = 0; i < body.tools.length; i++) {
    const tool = body.tools[i];
    const name = tool?.function?.name ?? tool?.name;
    if (typeof name !== "string" || !name.trim() ||
        (tool.type != null && tool.type !== OPENAI_BLOCK.FUNCTION && tool.type !== RESPONSES_TOOL.CUSTOM)) {
      unsupported(`tools.${i}`, "Declare a named client function, not a provider-hosted tool.");
    }
    if (tool.function?.strict === true || tool.strict === true) {
      unsupported(`tools.${i}.${tool.function?.strict === true ? "function." : ""}strict`,
        "Choose a destination with strict tool-schema enforcement.");
    }
  }
  return true;
}

function instructions(text) {
  return `<instructions>\n${text}\n</instructions>`;
}

function mediaPart(part) {
  return isExplicitToolMediaPart(part) && (part.type || part.inlineData || part.inline_data || part.fileData || part.file_data);
}

function appendImage(images, part, path) {
  const parsed = part.type === CLAUDE_BLOCK.IMAGE && part.source?.type === "base64"
    ? { base64: part.source.data, mimeType: part.source.media_type || DEFAULT_IMAGE_MIME }
    : parseDataUri(normalizeMediaPart(part)?.image_url?.url);
  if (typeof parsed?.base64 !== "string" || !parsed.base64 || typeof parsed.mimeType !== "string" || !parsed.mimeType.toLowerCase().startsWith("image/")) {
    unsupported(path, "Use a supported image or remove the attachment.");
  }
  images.push({ format: parsed.mimeType.split("/")[1], source: { bytes: parsed.base64 } });
}

function addToolResult(results, images, id, result, path) {
  const content = result.content;
  const parts = Array.isArray(content) ? content : [content];
  const text = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part == null) continue;
    if (typeof part === "string") text.push(part);
    else if (part.type === CLAUDE_BLOCK.TOOL_REFERENCE) {
      unsupported(`${path}.content.${i}`, "Kiro requires tools to be declared before the conversation.");
    } else if (mediaPart(part)) {
      appendImage(images, part, `${path}.content.${i}`);
    } else if (typeof part.text === "string" && (part.type === OPENAI_BLOCK.TEXT || part.type === RESPONSES_ITEM.INPUT_TEXT || Object.keys(part).length === 1)) {
      text.push(part.text);
    } else {
      // Application objects with a field named `text` are still whole records.
      text.push(JSON.stringify(part));
    }
  }
  results.push({ toolUseId: id, status: result.is_error || result.status === "error" ? "error" : "success", content: [{ text: text.join("\n") }] });
}

// Both input formats have user/assistant turns, but their typed calls and
// results stay native here. Do not pivot Messages through a Chat transcript.
function convertMessages(messages, modelId, claude) {
  const history = [];
  let userText = [], images = [], results = [];
  let userPending = false;
  function flushUser() {
    if (!userPending) return;
    const content = userText.join("\n\n").trim() || kiroEmptyUserContent(results.length > 0, images.length > 0);
    const userInputMessage = { content, modelId };
    if (images.length) userInputMessage.images = images;
    if (results.length) userInputMessage.userInputMessageContext = { toolResults: results };
    history.push({ userInputMessage });
    userText = []; images = []; results = [];
    userPending = false;
  }

  for (const [index, message] of messages.entries()) {
    if (!message || typeof message !== "object") unsupported(`messages.${index}`, "Supply a message with a role and content.");
    const { role } = message;
    const content = message.content && typeof message.content === "object" && !Array.isArray(message.content)
      ? [message.content] : message.content;
    if (role === ROLE.ASSISTANT) {
      flushUser();
      const text = [];
      const calls = [];
      if (typeof content === "string") text.push(content);
      else if (Array.isArray(content)) {
        for (const [i, part] of content.entries()) {
          if (part?.type === CLAUDE_BLOCK.TOOL_USE) {
            if (claude || !message.tool_calls?.length) calls.push({ toolUseId: part.id, name: part.name, input: part.input });
          } else if (part?.type === OPENAI_BLOCK.TEXT || part?.type === RESPONSES_ITEM.OUTPUT_TEXT) {
            text.push(part.text);
          } else if (part?.type === CLAUDE_BLOCK.TOOL_ADDITION || part?.type === CLAUDE_BLOCK.SERVER_TOOL_USE ||
              part?.type === CLAUDE_BLOCK.WEB_SEARCH_TOOL_RESULT || part?.type === CLAUDE_BLOCK.TOOL_SEARCH_TOOL_RESULT) {
            unsupported(`messages.${index}.content.${i}`, "Kiro supports client tools declared before the conversation.");
          } else if (mediaPart(part)) {
            unsupported(`messages.${index}.content.${i}`, "Assistant media has no Kiro history mapping.");
          }
        }
      }
      if (!claude && message.tool_calls?.length) {
        for (const call of message.tool_calls) {
          calls.push({ toolUseId: call.id, name: call.function?.name ?? call.name, input: call.function ? call.function.arguments : call.input });
        }
      }
      const assistantResponseMessage = { content: text.join(claude ? "" : "\n").trim() };
      if (calls.length) assistantResponseMessage.toolUses = calls;
      history.push({ assistantResponseMessage });
      continue;
    }
    const system = role === ROLE.SYSTEM || role === ROLE.DEVELOPER;
    if (!system && role !== ROLE.USER && role !== ROLE.TOOL) {
      unsupported(`messages.${index}.role`, "Send a user, assistant, system, developer or tool message.");
    }
    userPending = true;
    if (role === ROLE.TOOL) {
      addToolResult(results, images, message.tool_call_id, message, `messages.${index}`);
      continue;
    }
    const text = [];
    if (typeof content === "string") text.push(content);
    else if (Array.isArray(content)) {
      for (const [i, part] of content.entries()) {
        if (typeof part === "string") text.push(part);
        else if (part?.type === CLAUDE_BLOCK.TOOL_RESULT && !system) {
          addToolResult(results, images, part.tool_use_id, part, `messages.${index}.content.${i}`);
        } else if (part?.type === CLAUDE_BLOCK.TOOL_ADDITION || part?.type === CLAUDE_BLOCK.TOOL_REFERENCE) {
          unsupported(`messages.${index}.content.${i}`, "Kiro requires tools to be declared before the conversation.");
        } else if (mediaPart(part)) {
          appendImage(images, part, `messages.${index}.content.${i}`);
        } else if (typeof part?.text === "string") text.push(part.text);
      }
    }
    const value = text.join(claude ? "\n\n" : "\n");
    if (value) userText.push(system ? instructions(value) : value);
  }
  flushUser();
  // An assistant prefill never moves the previous user/tool result out of history.
  const currentMessage = history.at(-1)?.userInputMessage ? history.pop()
    : { userInputMessage: { content: kiroEmptyUserContent(false), modelId } };
  return { history, currentMessage };
}

export function buildKiroRequest(model, body, credentials, sourceFormat) {
  rejectUnresolvedKiroImages(body);
  const claude = sourceFormat === FORMATS.CLAUDE;
  const maxTokens = (claude ? readOutputTokenCap(body, ["max_tokens"], { sourceFormat }) : readOutputTokenCap(body)) ?? 32000;
  if (!Array.isArray(body.messages) || !body.messages.length) unsupported("messages", "Provide conversation content before requesting a response.");
  if (body.n != null && body.n !== 1) unsupported("n", "Kiro produces one completion per request.");
  const toolsEnabled = toolPolicy(body);
  for (const [param, format] of [["response_format", body.response_format], ["output_config.format", body.output_config?.format]]) {
    if (format != null && format.type !== OPENAI_BLOCK.TEXT) unsupported(param, "Select a destination with structured output support.");
  }
  const modelIntent = resolveKiroModelIntent(model);
  const { upstream: modelId, agentic } = modelIntent;
  const thinkingBody = applyKiroThinkingOverride(body, modelIntent.thinkingOverride);
  const intent = captureThinking(thinkingBody);
  const budget = resolveKiroThinkingBudget(thinkingBody, credentials?.rawHeaders, modelIntent.model);
  const fields = buildKiroAdditionalModelRequestFieldsForModel(thinkingBody, modelId, budget);
  const system = Array.isArray(body.system) ? body.system.map((block, index) => {
    if (typeof block === "string") return block;
    if (block?.type === CLAUDE_BLOCK.TEXT && typeof block.text === "string") return block.text;
    unsupported(`system.${index}`, "Supply text instructions instead of an unsupported system block.");
  }).filter(Boolean).join("\n") : body.system;
  if (system != null && typeof system !== "string") unsupported("system", "Supply a string or an array of text blocks.");
  const prefix = [];
  if (budget !== null && !usesKiroNativeGptEffort(thinkingBody, modelId)) prefix.push(buildThinkingSystemPrefix(budget));
  if (agentic) prefix.push(KIRO_AGENTIC_SYSTEM_PROMPT);
  if (typeof system === "string" && system) prefix.push(instructions(system));
  const systemPrompt = prefix.join("\n\n");
  const currentTime = `[Context: Current time is ${new Date().toISOString()}]`;
  const { specs: toolSpecs, nameMap } = normalizeKiroToolSpecs(toolsEnabled ? body.tools : undefined);
  const turns = convertMessages(body.messages, modelId, claude);
  const connectionId = credentials?.connectionId;
  const { sessionId: conversationId, ephemeral } = resolveSessionIdentity({ headers: credentials?.rawHeaders, body, connectionId, scope: FORMATS.KIRO });
  const agentContinuationId = resolveContinuationId({ sessionId: conversationId, connectionId, scope: FORMATS.KIRO, ephemeral });
  const replay = applyKiroSessionReplay({
    conversationId: ephemeral ? null : conversationId, connectionId, modelId,
    credentialEpoch: credentials?.credentialEpoch, importRevision: credentials?._writeFence?.importRevision,
    systemPrompt, contentPrefix: systemPrompt ? `${systemPrompt}\n\n${currentTime}` : currentTime,
    currentContentPrefix: currentTime, ...turns,
  });
  const canonical = canonicalizeKiroConversation({ history: replay.history, currentMessage: replay.currentMessage, modelId, toolSpecs, nameMap });
  if (!canonical.valid) unsupported("messages", "The history could not be represented as alternating turns with paired tool calls and results.");
  canonical.currentMessage.userInputMessage.origin = "AI_EDITOR";
  const payload = {
    conversationState: {
      chatTriggerType: "MANUAL", conversationId, agentContinuationId, agentTaskType: "vibe",
      currentMessage: canonical.currentMessage, history: canonical.history,
    },
    agentMode: "vibe",
    inferenceConfig: { maxTokens, ...(body.temperature != null && { temperature: body.temperature }), ...(body.top_p != null && { topP: body.top_p }) },
  };
  const { authMethod, profileArn } = credentials?.providerSpecificData || {};
  const bound = authMethod === "api_key" || authMethod === "idc" || authMethod === "external_idp";
  if (profileArn || !bound) payload.profileArn = profileArn || resolveDefaultProfileArn(authMethod);
  if (fields) payload.additionalModelRequestFields = fields;
  for (const [raw, wire] of nameMap) {
    if (raw !== wire) (payload._toolNameMap ??= new Map()).set(wire, raw);
  }
  // Neither flag is a KAS field. An upstream that ignores a native visibility
  // hint (or a legacy model without one) still cannot publish hidden reasoning.
  const hideReasoning = intent?.includeThoughts === false || intent?.mode === "none";
  if (hideReasoning || !toolsEnabled) payload[KIRO_RESPONSE_POLICY] = { hideReasoning, toolsEnabled };
  return payload;
}
