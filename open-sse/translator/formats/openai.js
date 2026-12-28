// OpenAI helper functions for translator
import { ROLE, OPENAI_BLOCK, CLAUDE_BLOCK, RESPONSES_TOOL, TOOL_ERROR_PREFIX, VALID_OPENAI_CONTENT_TYPES, VALID_OPENAI_MESSAGE_TYPES } from "../schema/index.js";
import { extractReasoningText } from "../concerns/reasoning.js";
import { normalizeMediaPart, splitToolResultContent } from "../concerns/multimodal.js";
import { safeParseJSON } from "../concerns/json.js";
import { bridgeToolResult, expandToolResultMessages } from "../concerns/toolCall.js";
import { claudeToolChoice, claudeToolStrict } from "../concerns/claudeToolSchema.js";
import { normalizeChatReasoningAliases } from "../concerns/reasoningAliases.js";

// Re-export valid-type lists (moved to schema/blocks.js) to keep existing importers working.
export { VALID_OPENAI_CONTENT_TYPES, VALID_OPENAI_MESSAGE_TYPES };

function invalid(param, message) {
  throw Object.assign(new Error(message), { code: "unsupported_parameter", param });
}

// Chat requires all the answers immediately after a parallel call. Keep
// contextual messages in their original relative order after those receipts.
function* chatHistory(messages, intermediate) {
  let pending, context;
  for (const msg of expandToolResultMessages(messages, intermediate)) {
    if (msg.role === ROLE.ASSISTANT) {
      if (context) { yield* context; context = null; }
      pending = null;
      if (msg.tool_calls != null && !Array.isArray(msg.tool_calls)) invalid("messages.tool_calls", "Supply an array of tool calls.");
      if (msg.tool_calls?.length) {
        pending = new Set();
        for (const call of msg.tool_calls) {
          if (typeof call?.id !== "string" || !call.id.trim() || pending.has(call.id)) {
            invalid("messages.tool_calls", "Parallel tool calls must have distinct nonempty identifiers.");
          }
          pending.add(call.id);
        }
      }
    } else if (msg.role === ROLE.TOOL && pending) {
      if (!pending.delete(msg.tool_call_id)) {
        invalid("messages.tool_call_id", "Each tool result must identify one unanswered call in this assistant turn.");
      }
    } else if (pending?.size) {
      (context ??= []).push(msg);
      continue;
    }
    yield msg;
    if (!pending?.size && context) { yield* context; context = null; }
  }
  if (context) yield* context;
}

function chatDeclaration(tool, path) {
  const fn = tool?.function ?? tool;
  if (typeof fn?.name !== "string" || !fn.name.trim() || (tool.name != null && tool.name !== fn.name)) {
    invalid(`${path}.name`, "A function declaration requires one nonempty name.");
  }
  const strict = claudeToolStrict(tool, path);
  if (tool.function) {
    if (tool.type === OPENAI_BLOCK.FUNCTION && tool.strict == null && tool.name == null) return tool;
    const { name, strict: outer, ...rest } = tool;
    return { ...rest, type: OPENAI_BLOCK.FUNCTION,
      function: strict != null && strict !== fn.strict ? { ...fn, strict } : fn };
  }
  return { type: OPENAI_BLOCK.FUNCTION, function: {
    name: fn.name, description: String(fn.description ?? ""),
    parameters: fn.input_schema ?? fn.parametersJsonSchema ?? fn.parameters ?? { type: "object", properties: {} },
    ...(strict != null && { strict }),
  } };
}

function normalizeChatChoice(body) {
  const choice = body.tool_choice;
  const parallel = body.parallel_tool_calls;
  if (parallel != null && typeof parallel !== "boolean") invalid("parallel_tool_calls", "parallel_tool_calls must be a boolean.");
  if (!choice || typeof choice !== "object") return;
  if (choice.type === RESPONSES_TOOL.ALLOWED_TOOLS) {
    const group = choice.allowed_tools ?? choice;
    const disable = choice.disable_parallel_tool_use;
    if ((group !== choice && (choice.tools !== undefined || choice.mode !== undefined)) ||
        group.namespace != null || choice.namespace != null || !Array.isArray(group.tools) || !["auto", "required"].includes(group.mode) ||
        (disable != null && (typeof disable !== "boolean" || disable === parallel))) {
      invalid("tool_choice", "Supply one allowed tool subset and consistent parallel tool settings.");
    }
    if (disable != null) body.parallel_tool_calls = !disable;
    if (!group.tools.length) {
      if (group.mode === "required") invalid("tool_choice", "A required tool subset must not be empty.");
      body.tool_choice = "none";
    } else if (group === choice) {
      body.tool_choice = { type: choice.type, allowed_tools: { mode: group.mode, tools: group.tools.map(selector => {
        if ((selector?.type !== OPENAI_BLOCK.FUNCTION && selector?.type !== RESPONSES_TOOL.CUSTOM) ||
            selector.namespace != null || typeof selector.name !== "string" || !selector.name.trim() ||
            selector.function != null || selector.custom != null) invalid("tool_choice", "Supply an unambiguous named tool selector.");
        return { type: selector.type, [selector.type]: { name: selector.name } };
      }) } };
    } else if (disable !== undefined) {
      const { disable_parallel_tool_use, ...rest } = choice;
      body.tool_choice = rest;
    }
    return;
  }
  // Keep native Chat selectors intact. Only lower explicit hybrid controls,
  // including the inverse spelling of the parallel-call veto.
  if (!["auto", "any", "required", "none", ROLE.TOOL].includes(choice.type) &&
      !(choice.type === OPENAI_BLOCK.FUNCTION && (!choice.function || choice.disable_parallel_tool_use != null))) return;
  const normalized = claudeToolChoice(choice, parallel, body, body.function_call);
  body.tool_choice = normalized.type === ROLE.TOOL ? { type: OPENAI_BLOCK.FUNCTION, function: { name: normalized.name } }
    : normalized.type === "any" ? "required" : normalized.type;
  if (normalized.disable_parallel_tool_use != null) body.parallel_tool_calls = !normalized.disable_parallel_tool_use;
}

// Normalize hybrid Chat input without replacing canonical message/tool arrays.
export function filterToOpenAIFormat(body, opts = {}) {
  body = normalizeChatReasoningAliases(body);
  if (!Array.isArray(body.messages)) return body;
  const keepCache = !!opts.preserveCacheControl;
  const keepDev = !!opts.preserveDeveloperRole;

  function stripBlock(block) {
    let result = normalizeMediaPart(block) || block;
    if (Object.hasOwn(result, "signature") || (!keepCache && Object.hasOwn(result, "cache_control"))) {
      result = { ...result };
      delete result.signature;
      if (!keepCache) delete result.cache_control;
    }
    if (result.type === OPENAI_BLOCK.IMAGE_URL && typeof result.image_url?.url !== "string") {
      invalid("messages.content.image_url", "Supply an image URL.");
    }
    if (result.type === OPENAI_BLOCK.IMAGE_URL && (Object.hasOwn(result.image_url, "mime_type") || Object.hasOwn(result.image_url, "mimeType"))) {
      const { mime_type, mimeType, ...image_url } = result.image_url;
      result = { ...result, image_url };
    }
    return result;
  }

  function normalizeMessage(message) {
    let msg = message;
    if (msg.role === ROLE.DEVELOPER && !keepDev) msg = { ...msg, role: ROLE.SYSTEM };
    if (msg.role === ROLE.TOOL) return msg;
    if (Array.isArray(msg.content)) {
      const content = [];
      const reasoning = [];
      const collectThinking = msg.role === ROLE.ASSISTANT && !Object.hasOwn(msg, "reasoning_content");
      for (const block of msg.content) {
        if (typeof block === "string") {
          content.push({ type: OPENAI_BLOCK.TEXT, text: block });
        } else if (!block || typeof block !== "object" || Array.isArray(block)) {
          invalid("messages.content", "Supply a content block or text.");
        } else if (block.type === OPENAI_BLOCK.TEXT && typeof block.text !== "string") {
          invalid("messages.content.text", "Text content must be a string.");
        } else if (block.type === CLAUDE_BLOCK.THINKING) {
          if (collectThinking && typeof block.thinking === "string") reasoning.push(block.thinking);
        } else if (VALID_OPENAI_CONTENT_TYPES.includes(block.type) || block.type === CLAUDE_BLOCK.TOOL_RESULT || normalizeMediaPart(block)) {
          content.push(stripBlock(block));
        }
      }
      if (reasoning.length) msg = { ...msg, reasoning_content: reasoning.join("") };
      const plainText = content.every(block => block.type === OPENAI_BLOCK.TEXT && Object.keys(block).every(key => key === "type" || key === "text"));
      if (plainText) msg = { ...msg, content: content.map(block => block.text ?? "").join("\n") };
      else if (content.length !== msg.content.length || content.some((block, index) => block !== msg.content[index])) msg = { ...msg, content };
    }
    if (msg.role === ROLE.ASSISTANT && (msg.tool_calls || extractReasoningText(msg))) return msg;
    if (typeof msg.content === "string" && !msg.content.trim()) return null;
    if (Array.isArray(msg.content) && !msg.content.some(block => block.type !== OPENAI_BLOCK.TEXT || block.text?.trim())) return null;
    return msg;
  }

  let messages;
  let count = 0;
  const append = message => {
    const normalized = normalizeMessage(message);
    if (!normalized) {
      messages ??= body.messages.slice(0, count);
      return;
    }
    if (!messages && normalized !== body.messages[count]) messages = body.messages.slice(0, count);
    if (messages) messages.push(normalized);
    count++;
  };
  let toolImages = [];
  const flushToolImages = () => {
    if (!toolImages.length) return;
    append({ role: ROLE.USER, content: toolImages });
    toolImages = [];
  };
  // Zed chooses the actual wire from its live catalog after this pivot.
  // Keep typed errors and media attached until that serializer is known.
  const intermediate = opts.preserveToolResultErrors === true;
  for (let msg of chatHistory(body.messages, intermediate)) {
    if (msg.role === ROLE.ASSISTANT && Array.isArray(msg.content)) {
      const content = [];
      const media = [];
      for (const part of msg.content) {
        const normalized = normalizeMediaPart(part);
        if (normalized) media.push(stripBlock(normalized));
        else content.push(part);
      }
      if (media.length) {
        flushToolImages();
        append({ ...msg, content: content.length ? content : "" });
        toolImages.push(...media);
        continue;
      }
    }
    if (msg.role !== ROLE.TOOL) flushToolImages();
    else if (!intermediate) {
      const isError = msg.is_error === true || msg.status === "error";
      if (Object.hasOwn(msg, "is_error") || Object.hasOwn(msg, "status")) {
        const { is_error, status, ...rest } = msg;
        msg = rest;
      }
      if (typeof msg.content !== "string") {
        const { content } = bridgeToolResult(msg, `messages.${count}`);
        const { text, media } = splitToolResultContent(content);
        for (const part of media) toolImages.push(stripBlock(part));
        msg = { ...msg, content: text };
      }
      if (isError && typeof msg.content === "string" && !msg.content.startsWith(TOOL_ERROR_PREFIX)) {
        // A Gemini FunctionResponse already describes its failure in the Struct.
        // Prefixing that JSON would turn it into literal text on a Chat replay.
        const result = opts.preserveGoogleErrorStruct && safeParseJSON(msg.content, null);
        if (!result || !Object.hasOwn(result, "error") || result.error == null || result.error === false) {
          msg = { ...msg, content: `${TOOL_ERROR_PREFIX}${msg.content}` };
        }
      }
    }
    append(msg);
  }
  flushToolImages();
  if (messages) body.messages = messages;
  else if (count !== body.messages.length) body.messages = body.messages.slice(0, count);

  if (Array.isArray(body.tools)) {
    if (!body.tools.length) delete body.tools;
    else {
      let tools;
      for (let index = 0; index < body.tools.length; index++) {
        const tool = body.tools[index];
        if (!tool || typeof tool !== "object" || Array.isArray(tool)) invalid(`tools.${index}`, "Supply a tool declaration object.");
        if (Array.isArray(tool.functionDeclarations)) {
          tools ??= body.tools.slice(0, index);
          for (const [i, fn] of tool.functionDeclarations.entries()) tools.push(chatDeclaration(fn, `tools.${index}.functionDeclarations.${i}`));
        } else {
          const local = tool.type === OPENAI_BLOCK.FUNCTION || (tool.type == null && (tool.function != null || tool.name != null)) ||
            (tool.type === RESPONSES_TOOL.CUSTOM && tool.input_schema != null);
          const converted = local ? chatDeclaration(tool, `tools.${index}`) : tool;
          if (converted !== tool) tools ??= body.tools.slice(0, index);
          if (tools) tools.push(converted);
        }
      }
      if (tools) body.tools = tools;
    }
  }

  normalizeChatChoice(body);
  return body;
}
