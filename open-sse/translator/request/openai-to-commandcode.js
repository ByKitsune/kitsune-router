/**
 * OpenAI → CommandCode request translator
 *
 * Upstream `/alpha/generate` schema (verified live with curl 2026-05-07):
 *  - params.system: STRING at top level (Anthropic-style; system messages NOT allowed in messages[])
 *  - params.messages[*].role ∈ {"user","assistant","tool"}
 *  - params.messages[*].content: Array of content blocks (NEVER a string)
 *  - tool_use blocks (assistant): {type:"tool-call", toolCallId, toolName, input}
 *  - tool_result blocks (role=tool): {type:"tool-result", toolCallId, toolName, output}
 *  - tools[*]: Anthropic plain {name, description, input_schema}
 */
import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { readOutputTokenCap } from "../formats/maxTokens.js";
import { ROLE, OPENAI_BLOCK, TOOL_ERROR_PREFIX } from "../schema/index.js";
import { DEFAULT_MAX_TOKENS, COMMANDCODE_MAX_OUTPUT_TOKENS } from "../../config/runtimeConfig.js";
import { PROVIDER_MODELS } from "../../config/providerModels.js";
import { COMMAND_CODE_WORKING_DIR, createCommandCodeSessionId } from "../../shared/commandCodeHeaders.js";
import { parseDataUri } from "../concerns/image.js";
import { expandToolResultMessages } from "../concerns/toolCall.js";
import { isExplicitToolMediaPart, normalizeMediaPart, splitToolResultContent } from "../concerns/multimodal.js";
import { normalizeChatReasoningAliases } from "../concerns/reasoningAliases.js";
import { parseChatToolInput } from "../../utils/chatToolCalls.js";

function unsupported(param, message) {
  throw Object.assign(new Error(message), { code: "unsupported_parameter", param });
}

function flattenText(content) {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = [];
    for (const p of content) {
      if (typeof p === "string") parts.push(p);
      else if (p && typeof p === "object" && typeof p.text === "string") parts.push(p.text);
    }
    return parts.join("\n");
  }
  return String(content);
}

// OpenAI image block -> CommandCode (Anthropic-style) image block.
// Accepts OpenAI `image_url` ({url}) and AI SDK `image` ({image}) shapes.
function toImageBlock(part) {
  const url = normalizeMediaPart(part)?.image_url?.url ||
    (part.type === OPENAI_BLOCK.IMAGE && ((typeof part.image === "string" ? part.image : part.image?.url) || part.url));
  const parsed = parseDataUri(url);
  if (parsed?.mimeType.toLowerCase().startsWith("image/")) {
    return {
      type: OPENAI_BLOCK.IMAGE,
      source: { type: "base64", media_type: parsed.mimeType, data: parsed.base64 },
    };
  }
  if (typeof url === "string" && /^https?:\/\//i.test(url)) {
    const remote = URL.parse(url);
    if (remote && !remote.username && !remote.password) {
      return { type: OPENAI_BLOCK.IMAGE, source: { type: "url", url } };
    }
  }
  unsupported("messages", "This route requires an inline image or an HTTP(S) image URL without credentials.");
}

function toContentBlocks(content) {
  if (content == null) return [{ type: OPENAI_BLOCK.TEXT, text: "" }];
  if (typeof content === "string") return [{ type: OPENAI_BLOCK.TEXT, text: content }];
  if (Array.isArray(content)) {
    const blocks = [];
    for (const part of content) {
      if (typeof part === "string") {
        blocks.push({ type: OPENAI_BLOCK.TEXT, text: part });
      } else if (part && typeof part === "object") {
        if (part.type === OPENAI_BLOCK.TEXT && typeof part.text === "string") {
          blocks.push({ type: OPENAI_BLOCK.TEXT, text: part.text });
        } else if (isExplicitToolMediaPart(part)) {
          blocks.push(toImageBlock(part));
        } else if (typeof part.text === "string") {
          blocks.push({ type: OPENAI_BLOCK.TEXT, text: part.text });
        }
      }
    }
    return blocks.length ? blocks : [{ type: OPENAI_BLOCK.TEXT, text: "" }];
  }
  return [{ type: OPENAI_BLOCK.TEXT, text: String(content) }];
}

function toolArguments(input) {
  if (input == null) return {};
  const parsed = parseChatToolInput(input);
  if (!parsed) unsupported("messages", "Tool arguments must be a complete JSON object. Resend the original tool call.");
  return parsed;
}

function convertMessages(messages = []) {
  const out = [];
  const toolNames = new Map();
  const systemTexts = [];
  let toolMedia = [];
  const flushToolMedia = () => {
    if (toolMedia.length) out.push({ role: ROLE.USER, content: toContentBlocks(toolMedia) });
    toolMedia = [];
  };

  for (const m of expandToolResultMessages(messages, true)) {
    if (!m) continue;
    const role = m.role;
    if (role !== ROLE.TOOL) flushToolMedia();

    if (role === ROLE.SYSTEM || role === ROLE.DEVELOPER) {
      const t = flattenText(m.content);
      if (t) systemTexts.push(t);
      continue;
    }

    if (role === ROLE.TOOL) {
      const split = splitToolResultContent(m.content);
      const value = (m.is_error === true || m.status === "error") && !split.text.startsWith(TOOL_ERROR_PREFIX)
        ? TOOL_ERROR_PREFIX + split.text : split.text;
      const declared = toolNames.get(m.tool_call_id);
      if (declared && m.name && declared !== m.name) unsupported("messages", "Tool result name does not match its tool call.");
      toolNames.delete(m.tool_call_id);
      toolMedia.push(...split.media);
      out.push({
        role: ROLE.TOOL,
        content: [{
          type: "tool-result",
          toolCallId: m.tool_call_id || "",
          toolName: declared || m.name || "",
          output: { type: "text", value },
        }],
      });
      continue;
    }

    if (role === ROLE.ASSISTANT) {
      const blocks = [];
      const rc = m.reasoning_content || m.thought || m.reasoning;
      if (rc || (Array.isArray(m.tool_calls) && m.tool_calls.length > 0)) {
        blocks.push({ type: "reasoning", text: rc || " " });
      }
      const text = flattenText(m.content);
      if (text) blocks.push({ type: OPENAI_BLOCK.TEXT, text });
      if (Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) {
          const fn = tc.function || {};
          if (tc.id && fn.name) {
            if (toolNames.has(tc.id)) unsupported("messages", "Each pending tool call must have a distinct ID.");
            toolNames.set(tc.id, fn.name);
          }
          blocks.push({
            type: "tool-call",
            toolCallId: tc.id || "",
            toolName: fn.name || "",
            input: toolArguments(fn.arguments),
          });
        }
      }
      out.push({ role: ROLE.ASSISTANT, content: blocks.length ? blocks : [{ type: OPENAI_BLOCK.TEXT, text: "" }] });
      continue;
    }

    out.push({ role: ROLE.USER, content: toContentBlocks(m.content) });
  }

  flushToolMedia();
  return { messages: out, system: systemTexts.join("\n\n") };
}

function convertTools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return undefined;
  const result = [];
  for (const t of tools) {
    if (!t) continue;
    if (t.type === OPENAI_BLOCK.FUNCTION && t.function) {
      result.push({
        name: t.function.name,
        description: t.function.description,
        input_schema: t.function.parameters || { type: "object" },
      });
    } else if (t.name && (t.input_schema || t.parameters)) {
      result.push({
        name: t.name,
        description: t.description,
        input_schema: t.input_schema || t.parameters,
      });
    }
  }
  return result.length ? result : undefined;
}

// The generation schema is a ceiling, not a promise that every individual
// model supports that many tokens. Never borrow limits from a sibling route.
export function commandCodeOutputCap(model, requested) {
  const declared = PROVIDER_MODELS[FORMATS.COMMANDCODE].find(row => row.id === model)?.maxOutputTokens;
  return Math.min(requested, COMMANDCODE_MAX_OUTPUT_TOKENS, declared ?? Infinity);
}

export function openaiToCommandCodeRequest(model, body) {
  const { messages, system } = convertMessages(normalizeChatReasoningAliases(body).messages);
  // CommandCode's upstream schema rejects max_tokens above 200000 with a 400
  // (9router #4691). Clients send the advertised model ceiling (e.g. 384000
  // for deepseek-v4-pro), so clamp every output-cap spelling to the limit.
  const rawMaxTokens = readOutputTokenCap(body, ["max_completion_tokens", "max_tokens", "max_output_tokens"]) ?? DEFAULT_MAX_TOKENS;
  const params = {
    model,
    messages,
    // This flag describes the upstream NDJSON transport, not the client's
    // desired format. Core buffers the stream for a JSON client.
    stream: true,
    max_tokens: commandCodeOutputCap(model, rawMaxTokens),
    temperature: body.temperature ?? 0.3,
  };

  if (system) params.system = system;

  const choice = body.tool_choice?.type ?? body.tool_choice;
  if (choice != null && choice !== "auto" && choice !== "none") {
    unsupported("tool_choice", "This route supports only automatic tool selection or no tools.");
  }
  if (choice !== "none") {
    const tools = convertTools(body.tools);
    if (tools) params.tools = tools;
  }
  if (body.top_p != null) params.top_p = body.top_p;

  const today = new Date().toISOString().slice(0, 10);

  return {
    // _clientSessionId may be a connection/history fallback or an unscoped
    // caller value. This translator does not receive a verified client/tenant
    // identity, and raw Authorization can be unvalidated in local mode. Never
    // infer continuity until a trusted client scope is passed through the stack.
    threadId: createCommandCodeSessionId(),
    memory: "",
    config: {
      workingDir: COMMAND_CODE_WORKING_DIR,
      date: today,
      environment: process.platform,
      structure: [],
      isGitRepo: false,
      currentBranch: "",
      mainBranch: "",
      gitStatus: "",
      recentCommits: [],
    },
    params,
  };
}

register(FORMATS.OPENAI, FORMATS.COMMANDCODE, openaiToCommandCodeRequest, null);
