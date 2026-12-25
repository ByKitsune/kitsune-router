import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { adjustMaxTokens, requiresMaxCompletionTokens } from "../formats/maxTokens.js";
import { visibleResponseContent } from "../formats/responsesApi.js";
import { encodeDataUri } from "../concerns/image.js";
import { ROLE, OPENAI_BLOCK, CLAUDE_BLOCK, RESPONSES_ITEM, TOOL_ERROR_PREFIX } from "../schema/index.js";
import { collapseTextParts } from "../concerns/message.js";
import { splitToolResultContent } from "../concerns/multimodal.js";
import { cleanClaudeBlocks, claudeToolInput } from "../concerns/claudeContent.js";
import { bridgeToolResult, claudeToolBatch } from "../concerns/toolCall.js";
import { claudeToolChoice, normalizeClaudeToolSchema } from "../concerns/claudeToolSchema.js";
import { getCapabilitiesForModel } from "../../providers/capabilities.js";
import { PROVIDERS } from "../../providers/index.js";

function unsupported(param, message) {
  throw Object.assign(new Error(message), { code: "unsupported_parameter", param });
}

function stripAnthropicBillingHeader(text) {
  if (typeof text !== "string") return "";
  return text.replace(/^x-anthropic-billing-header:[^\n]*(?:\r?\n)?/i, "");
}

function collapseClaudeTextParts(parts, preserveCacheControl) {
  return preserveCacheControl && parts.some(part => Object.hasOwn(part, "cache_control"))
    ? parts : collapseTextParts(parts);
}

function instructionContent(content, preserveCache) {
  if (typeof content === "string") return stripAnthropicBillingHeader(content);
  const parts = [];
  for (const block of Array.isArray(content) ? content : [content]) {
    if (block?.type !== CLAUDE_BLOCK.TEXT) continue;
    const text = stripAnthropicBillingHeader(block.text);
    if (!text) continue;
    parts.push({ type: OPENAI_BLOCK.TEXT, text,
      ...(preserveCache && Object.hasOwn(block, "cache_control") ? { cache_control: block.cache_control } : {}),
    });
  }
  return collapseClaudeTextParts(parts, preserveCache);
}

// Convert Claude request to OpenAI format
export function claudeToOpenAIRequest(model, body, stream, _credentials = null, provider = null, capabilities = null) {
  const preserveCacheControl = PROVIDERS[provider]?.quirks?.preserveCacheControl === true;
  const result = {
    model: model,
    messages: [],
    stream: stream
  };

  // Max tokens (gpt-5/o-series Chat Completions only accept max_completion_tokens)
  if (body.max_tokens !== undefined || body.max_completion_tokens !== undefined) {
    const tokenParam = requiresMaxCompletionTokens(model) ? "max_completion_tokens" : "max_tokens";
    const ceiling = (capabilities ?? getCapabilitiesForModel(provider, model)).maxOutput;
    result[tokenParam] = adjustMaxTokens(body, ceiling, { sourceFormat: "claude" });
  }

  // Temperature
  if (body.temperature !== undefined) {
    result.temperature = body.temperature;
  }

  // Sampling / stop / attribution parameters.
  //
  // `stop_sequences` had no `stop` counterpart, so a Claude client that asked
  // for deterministic truncation silently received untruncated output when the
  // request was served through an OpenAI-format upstream. `top_p` and
  // `metadata.user_id` were dropped the same way.
  if (body.top_p !== undefined) {
    result.top_p = body.top_p;
  }
  if (body.top_k !== undefined) result.top_k = body.top_k;
  if (body.output_config?.format?.type === "json_schema") {
    result.response_format = { type: "json_schema", json_schema: { name: "response", strict: true, schema: body.output_config.format.schema } };
  }
  // Anthropic `stop_sequences` (array) ⇄ OpenAI `stop` (string or array).
  if (Array.isArray(body.stop_sequences)) {
    const cleaned = body.stop_sequences.filter((s) => typeof s === "string" && s.length > 0);
    if (cleaned.length > 0) result.stop = cleaned;
  } else if (typeof body.stop_sequences === "string" && body.stop_sequences) {
    result.stop = body.stop_sequences;
  }
  // Anthropic metadata.user_id is an abuse-tracking/attribution field. OpenAI
  // Chat Completions has `user` for the same purpose, so it is carried over
  // rather than dropped.
  if (typeof body.metadata?.user_id === "string" || body.metadata?.user_id === null) {
    result.user = body.metadata.user_id;
  }

  if (body.system) {
    const content = instructionContent(body.system, preserveCacheControl);
    if (content.length) result.messages.push({ role: ROLE.SYSTEM, content });
  }

  // A parallel batch can be split across mixed result/prose messages and
  // instruction updates. Chat requires adjacent replies before that context.
  if (Array.isArray(body.messages)) {
    const batch = claudeToolBatch();
    const append = (msg, param) => {
      let followups;
      if (msg.role === ROLE.ASSISTANT) batch.start(msg, param);
      else if (msg.role === ROLE.TOOL) followups = batch.reply(msg.tool_call_id, param);
      else if (batch.defer(msg)) return;
      result.messages.push(msg);
      if (followups) for (const followup of followups) result.messages.push(followup);
    };
    for (const [index, msg] of body.messages.entries()) {
      const converted = convertClaudeMessage(msg, preserveCacheControl, index);
      const param = `messages.${index}`;
      if (Array.isArray(converted)) for (const item of converted) append(item, param);
      else if (converted) append(converted, param);
      else if (msg.role === ROLE.ASSISTANT) batch.start(msg, param);
    }
    batch.finish();
  }

  if (Array.isArray(body.tools)) {
    result.tools = body.tools.map((raw, index) => {
      const tool = normalizeClaudeToolSchema(raw, index);
      return {
        type: OPENAI_BLOCK.FUNCTION,
        function: {
          name: tool.name, description: String(tool.description || ""),
          parameters: tool.input_schema ?? { type: "object", properties: {} },
          ...(typeof tool.strict === "boolean" ? { strict: tool.strict } : {}),
        },
      };
    });
  }

  if (body.tool_choice != null || body.parallel_tool_calls != null) {
    const choice = claudeToolChoice(body.tool_choice, body.parallel_tool_calls, result);
    result.tool_choice = choice.type === "tool" ? { type: OPENAI_BLOCK.FUNCTION, function: { name: choice.name } }
      : choice.type === "any" ? "required" : choice.type;
    if (choice.disable_parallel_tool_use !== undefined) result.parallel_tool_calls = !choice.disable_parallel_tool_use;
  }

  if (body.reasoning_effort !== undefined) {
    result.reasoning_effort = body.reasoning_effort;
  } else if (body.reasoning?.effort !== undefined) {
    result.reasoning_effort = body.reasoning.effort;
  }

  if (body.reasoning !== undefined) {
    result.reasoning = body.reasoning;
  }

  // Claude Code auto-mode safeguards passthrough (#4173)
  if (body.safeguards !== undefined) {
    result.safeguards = body.safeguards;
  }

  return result;
}

function toolReply(block, id, param) {
  const { content, is_error: failed } = bridgeToolResult(block, param);
  const { text, media } = splitToolResultContent(content);
  const output = failed && !text.startsWith(TOOL_ERROR_PREFIX) ? `${TOOL_ERROR_PREFIX}${text}` : text;
  return {
    role: ROLE.TOOL, tool_call_id: id,
    // Keep media on its own result until the destination lowers the batch.
    content: media.length ? [{ type: OPENAI_BLOCK.TEXT, text: output }, ...media] : output,
    ...(failed || block.is_error === false ? { is_error: failed } : {}),
  };
}

function assistantMessage(parts, calls, reasoning, preserveCache) {
  const message = { role: ROLE.ASSISTANT };
  if (parts.length) message.content = collapseClaudeTextParts(parts, preserveCache);
  else if (!calls.length) message.content = "";
  if (calls.length) message.tool_calls = calls;
  if (reasoning.length) message.reasoning_content = reasoning.join("");
  return message;
}

function convertClaudeMessage(msg, preserveCacheControl, messageIndex) {
  const role = msg?.role;
  const path = `messages.${messageIndex}`;
  if (msg?.tool_calls?.length) {
    unsupported(`${path}.tool_calls`, "Use assistant tool_use content blocks in Messages history, or send tool_calls to Chat Completions.");
  }
  if (role === ROLE.SYSTEM || role === ROLE.DEVELOPER) {
    if (msg.clear_at != null && msg.clear_at !== "never") {
      unsupported(`${path}.clear_at`, "This route cannot preserve turn-scoped system instructions. Use native Messages.");
    }
    const content = instructionContent(msg.content, preserveCacheControl);
    return content.length ? { role, content } : null;
  }
  if (role === ROLE.TOOL) return toolReply(msg, msg.tool_call_id, path);
  if (role !== ROLE.USER && role !== ROLE.ASSISTANT) {
    unsupported(`${path}.role`, "Supply a supported conversation role.");
  }
  if (msg.content && typeof msg.content === "object" && !Array.isArray(msg.content)) {
    msg = { ...msg, content: [msg.content] };
  }
  
  // Simple string content
  if (typeof msg.content === "string") {
    return { role, content: msg.content };
  }

  // Array content
  if (Array.isArray(msg.content)) {
    let parts = [];
    let toolCalls = [];
    let toolResults = [];
    let reasoningChunks = [];
    let serverCalls;
    let history;

    const param = `messages.${messageIndex}.content`;
    for (const [index, block] of cleanClaudeBlocks(msg.content, param).entries()) {
      switch (block.type) {
        case CLAUDE_BLOCK.TEXT:
          parts.push({ type: OPENAI_BLOCK.TEXT, text: block.text,
            ...(preserveCacheControl && Object.hasOwn(block, "cache_control") ? { cache_control: block.cache_control } : {}),
          });
          break;

        case CLAUDE_BLOCK.IMAGE:
          if (block.source?.type === "base64" && block.source.data) {
            parts.push({
              type: OPENAI_BLOCK.IMAGE_URL,
              image_url: {
                url: encodeDataUri(block.source.media_type, block.source.data)
              }
            });
          } else if (block.source?.type === "url" && block.source.url) {
            parts.push({
              type: OPENAI_BLOCK.IMAGE_URL,
              image_url: {
                url: block.source.url
              }
            });
          }
          break;

        case CLAUDE_BLOCK.DOCUMENT:
          if (block.source?.type === "base64") {
            parts.push({
              type: OPENAI_BLOCK.FILE,
              file: {
                file_data: encodeDataUri(block.source.media_type, block.source.data)
              }
            });
          }
          break;

        case CLAUDE_BLOCK.TOOL_USE:
        case CLAUDE_BLOCK.SERVER_TOOL_USE:
          if (role !== ROLE.ASSISTANT) unsupported(`${param}.${index}`, "Only an assistant can supply a tool call.");
          if (typeof block.id !== "string" || !block.id.trim() || typeof block.name !== "string" || !block.name.trim()) {
            unsupported(`${param}.${index}`, "A Claude tool call requires an identifier and name.");
          }
          if (block.type === CLAUDE_BLOCK.SERVER_TOOL_USE) (serverCalls ??= new Set()).add(block.id);
          toolCalls.push({
            id: block.id,
            type: OPENAI_BLOCK.FUNCTION,
            function: {
              name: block.name,
              arguments: JSON.stringify(claudeToolInput(block.input, `${param}.${index}.input`))
            }
          });
          break;

        case CLAUDE_BLOCK.WEB_SEARCH_TOOL_RESULT:
        case CLAUDE_BLOCK.TOOL_SEARCH_TOOL_RESULT: {
          if (!serverCalls?.delete(block.tool_use_id)) unsupported(`${param}.${index}`, "A server tool result requires its original server call.");
          const content = visibleResponseContent(block.content);
          toolResults.push(toolReply(content === block.content ? block : { ...block, content }, block.tool_use_id, `${param}.${index}`));
          // A complete server-side step can be followed by another call or
          // an assistant summary in the very same Messages content list.
          if (!serverCalls.size && toolCalls.length === toolResults.length) {
            (history ??= []).push(assistantMessage(parts, toolCalls, reasoningChunks, preserveCacheControl));
            for (const result of toolResults) history.push(result);
            parts = [];
            toolCalls = [];
            toolResults = [];
            reasoningChunks = [];
          }
          break;
        }

        case CLAUDE_BLOCK.TOOL_RESULT:
          if (role !== ROLE.USER) unsupported(`${param}.${index}`, "Only a user can supply a client tool result.");
          toolResults.push(toolReply(block, block.tool_use_id, `${param}.${index}`));
          break;

        case CLAUDE_BLOCK.THINKING:
          if (role === ROLE.ASSISTANT && block.thinking && typeof block.thinking === "string") {
            reasoningChunks.push(block.thinking);
          }
          break;

        case CLAUDE_BLOCK.REDACTED_THINKING:
        case RESPONSES_ITEM.ENCRYPTED_CONTENT:
        case RESPONSES_ITEM.REASONING:
        case RESPONSES_ITEM.REASONING_TEXT:
          // Opaque continuity is not visible assistant or tool text.
          break;

        case RESPONSES_ITEM.REFUSAL:
          if (role === ROLE.ASSISTANT && typeof block.refusal === "string" && block.refusal) {
            parts.push({ type: OPENAI_BLOCK.TEXT, text: block.refusal });
          }
          break;

        default:
          // Block types not handled by this translator (e.g. container_upload, file).
          // OpenAI Chat Completions has no equivalent, so we cannot forward the block.
          // However, silently dropping the entire user message (returning null) is worse:
          // it sends messages:[] to the provider with no indication to the caller.
          // Instead, keep the message alive with a text notice so the turn is preserved
          // and the provider can still respond meaningfully.
          if (block.type) {
            parts.push({
              type: OPENAI_BLOCK.TEXT,
              text: `[${block.type} block omitted: not supported on this route]`
            });
          }
          break;
      }
    }
    if (serverCalls?.size) unsupported(param, "This route requires each server call's original assistant-side result.");
    if (role === ROLE.ASSISTANT) {
      if (!parts.length && !toolCalls.length && !reasoningChunks.length && msg.content.length) return history ?? null;
      const message = assistantMessage(parts, toolCalls, reasoningChunks, preserveCacheControl);
      if (!history && !toolResults.length) return message;
      (history ??= []).push(message);
      for (const result of toolResults) history.push(result);
      return history;
    }
    if (parts.length || !msg.content.length) {
      const followup = { role, content: parts.length ? collapseClaudeTextParts(parts, preserveCacheControl) : "" };
      if (!toolResults.length) return followup;
      toolResults.push(followup);
    }
    return toolResults;
  }

  return null;
}

// Register
register(FORMATS.CLAUDE, FORMATS.OPENAI, claudeToOpenAIRequest, null);
