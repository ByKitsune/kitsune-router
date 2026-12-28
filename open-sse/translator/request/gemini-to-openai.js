import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { adjustMaxTokens, requiresMaxCompletionTokens } from "../formats/maxTokens.js";
import { normalizeMediaPart, normalizeGoogleInlineText } from "../concerns/multimodal.js";
import { convertGeminiFunctionResponseContent, copyGeminiRequestControls, geminiSchemaToJSONSchema, collapseGeminiParts, normalizeGoogleRequestAliases } from "../formats/gemini.js";
import { ROLE, GEMINI_ROLE, OPENAI_BLOCK } from "../schema/index.js";
import { geminiToolHistory } from "../concerns/geminiToolHistory.js";

// Convert Gemini request to OpenAI format
export function geminiToOpenAIRequest(model, body, stream) {
  body = normalizeGoogleRequestAliases(body, FORMATS.OPENAI);
  const contentsPath = body.request ? "request.contents" : "contents";
  body = body.request || body;
  const result = {
    model: model,
    messages: [],
    stream: stream
  };

  // Generation config
  if (body.generationConfig) {
    const config = body.generationConfig;
    if (config.maxOutputTokens !== undefined) {
      const tempBody = { max_tokens: config.maxOutputTokens, tools: body.tools };
      const tokenParam = requiresMaxCompletionTokens(model) ? "max_completion_tokens" : "max_tokens";
      result[tokenParam] = adjustMaxTokens(tempBody, null, { sourceFormat: "gemini" });
    }
    if (config.temperature !== undefined) {
      result.temperature = config.temperature;
    }
    if (config.topP !== undefined) {
      result.top_p = config.topP;
    }
  }
  copyGeminiRequestControls(result, body);

  // System instruction
  if (body.systemInstruction) {
    const systemText = extractGeminiText(body.systemInstruction);
    if (systemText) {
      result.messages.push({
        role: ROLE.SYSTEM,
        content: systemText
      });
    }
  }

  // Convert contents to messages
  if (body.contents && Array.isArray(body.contents)) {
    const toolIds = geminiToolHistory(body.contents);
    for (const [contentIndex, content] of body.contents.entries()) {
      const converted = convertGeminiContent(content, toolIds, `${contentsPath}.${contentIndex}.parts`);
      if (converted) {
        result.messages.push(...(Array.isArray(converted) ? converted : [converted]));
      }
    }
  }

  // Tools
  if (body.tools && Array.isArray(body.tools)) {
    result.tools = [];
    for (const tool of body.tools) {
      if (tool.functionDeclarations) {
        for (const func of tool.functionDeclarations) {
          result.tools.push({
            type: OPENAI_BLOCK.FUNCTION,
            function: {
              name: func.name,
              description: func.description || "",
              parameters: func.parametersJsonSchema ?? geminiSchemaToJSONSchema(func.parameters) ?? { type: "object", properties: {} }
            }
          });
        }
      }
    }
  }

  return result;
}

// Convert Gemini content to OpenAI message
function convertGeminiContent(content, toolIds, partsPath) {
  const { role: nativeRole, parts: nativeParts } = content;
  if (!Array.isArray(nativeParts)) {
    return null;
  }

  // Gemini permits an omitted role on input prompts. Thought parts and
  // call blocks identify model output independently of that default.
  const modelThought = !nativeRole && nativeParts.some(part => part?.thought === true);
  const userRole = !nativeRole || nativeRole === GEMINI_ROLE.USER ||
    nativeRole === ROLE.TOOL || nativeRole === OPENAI_BLOCK.FUNCTION;
  const role = userRole && !modelThought ? ROLE.USER : ROLE.ASSISTANT;
  const parts = [];
  const toolCalls = [];
  const toolResults = [];
  const reasoningChunks = [];

  for (const [partIndex, part] of nativeParts.entries()) {
    if (part.toolCall || part.toolResponse) {
      throw Object.assign(new Error("Google server tool history needs a native Google route. It cannot be replayed as a client function."), {
        code: "unsupported_parameter", param: `${partsPath}.${partIndex}.${part.toolCall ? "toolCall" : "toolResponse"}`,
      });
    }
    if (typeof part.text === "string" && part.text !== "") {
      if (part.thought === true) {
        if (role === ROLE.ASSISTANT && typeof part.text === "string") reasoningChunks.push(part.text);
      } else {
        const signature = part.thoughtSignature ?? part.thought_signature;
        parts.push({ type: OPENAI_BLOCK.TEXT, text: part.text,
          ...(typeof signature === "string" ? { extra_content: { google: { thought_signature: signature } } } : {}) });
      }
    }

    const inlineText = (part.inlineData || part.inline_data) && normalizeGoogleInlineText(part, `${partsPath}.${partIndex}`);
    if (inlineText) {
      parts.push(inlineText);
    } else {
      const media = normalizeMediaPart(part);
      const signature = part.thoughtSignature ?? part.thought_signature;
      if (media) parts.push(typeof signature === "string" ? { ...media, extra_content: { google: { thought_signature: signature } } } : media);
    }

    if (part.functionCall) {
      toolCalls.push({
        id: toolIds.get(part),
        type: OPENAI_BLOCK.FUNCTION,
        function: {
          name: part.functionCall.name,
          arguments: JSON.stringify(part.functionCall.args || {})
        }
      });
    }

    if (part.functionResponse) {
      toolResults.push({
        role: ROLE.TOOL,
        tool_call_id: toolIds.get(part),
        content: convertGeminiFunctionResponseContent(part.functionResponse),
        ...(Object.hasOwn(part.functionResponse.response || {}, "error") ? { is_error: part.functionResponse.response.error != null && part.functionResponse.response.error !== false } : {})
      });
    }
  }
  const reasoningContent = reasoningChunks.join("");

  if (toolCalls.length > 0) {
    const result = { role: ROLE.ASSISTANT };
    if (parts.length > 0) {
      result.content = collapseGeminiParts(parts);
    }
    result.tool_calls = toolCalls;
    if (reasoningContent) result.reasoning_content = reasoningContent;
    return toolResults.length ? [...toolResults, result] : result;
  }

  if (parts.length > 0 || reasoningContent) {
    const result = {
      role,
      content: parts.length > 0 ? collapseGeminiParts(parts) : ""
    };
    if (reasoningContent) result.reasoning_content = reasoningContent;
    return toolResults.length ? [...toolResults, result] : result;
  }

  return toolResults.length ? toolResults : null;
}

// Extract text from Gemini content
function extractGeminiText(content) {
  if (typeof content === "string") return content;
  if (content.parts && Array.isArray(content.parts)) {
    return content.parts.map(p => p.text || "").join("");
  }
  return "";
}

// Register
register(FORMATS.GEMINI, FORMATS.OPENAI, geminiToOpenAIRequest, null);
register(FORMATS.GEMINI_CLI, FORMATS.OPENAI, geminiToOpenAIRequest, null);
register(FORMATS.VERTEX, FORMATS.OPENAI, geminiToOpenAIRequest, null);

