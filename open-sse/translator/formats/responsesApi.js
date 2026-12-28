import { ROLE, OPENAI_BLOCK, CLAUDE_BLOCK, RESPONSES_ITEM, RESPONSES_TOOL } from "../schema/index.js";
import { responseToolCollector } from "../concerns/responsesNamespaces.js";
import { CLAUDE_INLINE_FUNCTION } from "../concerns/claudeInlineTools.js";
import { retainGoogleCallMetadata } from "../concerns/thoughtSignature.js";
import { generateToolCallId, pairMissingToolReplies } from "../concerns/toolCall.js";
import { translateOpenAIToolChoice } from "../concerns/openAIToolChoice.js";
import { extractReasoningText, extractResponsesReasoningText } from "../concerns/reasoning.js";
import { normalizeFunctionArguments } from "../concerns/responsesCallId.js";
import { responsesFileData } from "../concerns/requestMedia.js";
import { FORMATS } from "../formats.js";
import { readOutputTokenCap, requiresMaxCompletionTokens } from "./maxTokens.js";

/**
 * Normalize Responses API input to array format.
 * Accepts string or array, returns array of message items.
 * An empty array is treated like an empty string — providers require at least one user
 * message, so we inject a placeholder rather than forwarding an empty messages[].
 * @param {string|Array} input - raw input from Responses API body
 * @returns {Array|null} normalized array or null if invalid
 */
export function normalizeResponsesInput(input) {
  if (typeof input === "string") {
    const text = input.trim() === "" ? "..." : input;
    return [{ type: RESPONSES_ITEM.MESSAGE, role: ROLE.USER, content: [{ type: RESPONSES_ITEM.INPUT_TEXT, text }] }];
  }
  if (Array.isArray(input)) {
    // Empty input[] would produce messages:[] which all providers reject (#389)
    if (input.length === 0) {
      return [{ type: RESPONSES_ITEM.MESSAGE, role: ROLE.USER, content: [{ type: RESPONSES_ITEM.INPUT_TEXT, text: "..." }] }];
    }
    return input;
  }
  return null;
}

// Opaque blocks are not display text, even if their contents look readable.
// Only native Responses may replay them; never stringify them as tool data.
function isVisibleResponsePart(part) {
  return part != null && part.type !== RESPONSES_ITEM.ENCRYPTED_CONTENT
    && part.type !== CLAUDE_BLOCK.REDACTED_THINKING;
}

function publicPart(part) {
  if (!isVisibleResponsePart(part)) return null;
  if (typeof part === "object" && (Object.hasOwn(part, "encrypted_content") || Object.hasOwn(part, "reasoning_encrypted_content"))) {
    const { encrypted_content, reasoning_encrypted_content, ...visible } = part;
    return visible;
  }
  return part;
}

// Most Chat history is already public; avoid copying its content arrays.
export function visibleResponseContent(content) {
  if (!Array.isArray(content)) return publicPart(content);
  let visible;
  for (let index = 0; index < content.length; index++) {
    const part = publicPart(content[index]);
    if (part == null || part !== content[index]) visible ??= content.slice(0, index);
    if (visible && part != null) visible.push(part);
  }
  return visible ?? content;
}

// Only the official Claude pivot opts into caller-selected cache boundaries.
// A nested tool result or an agent handoff cannot choose a billable breakpoint.
function cacheablePart(part) {
  return part.type === OPENAI_BLOCK.TEXT || part.type === OPENAI_BLOCK.IMAGE_URL || part.type === OPENAI_BLOCK.FILE;
}

function copyBreakpoint(target, source, preserve) {
  if (!preserve) return target;
  if (source.cache_control != null) target.cache_control = source.cache_control;
  else if (cacheablePart(target) && source.prompt_cache_breakpoint?.mode === "explicit") {
    target.cache_control = { type: "ephemeral" };
  }
  return target;
}

// Keep multimodal content structured across the Responses → Chat bridge.
export function normalizeResponsesContent(content, preserveClaudeCache = false) {
  if (!Array.isArray(content)) return publicPart(content);
  return visibleResponseContent(content).map((part) => {
    if (typeof part === "string") return { type: OPENAI_BLOCK.TEXT, text: part };
    if (part.type === RESPONSES_ITEM.INPUT_TEXT || part.type === RESPONSES_ITEM.OUTPUT_TEXT) {
      return copyBreakpoint({ type: OPENAI_BLOCK.TEXT, text: part.text }, part, preserveClaudeCache);
    }
    if (part.type === RESPONSES_ITEM.INPUT_IMAGE) {
      const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
      if (typeof url === "string" && url) return copyBreakpoint({
        type: OPENAI_BLOCK.IMAGE_URL, image_url: { url, detail: part.detail || part.image_url?.detail || "auto" },
      }, part, preserveClaudeCache);
      if (part.file_id) {
        const error = new Error("unsupported_parameter: Responses image file IDs cannot be resolved by this protocol route; supply inline image data or a supported image URL.");
        error.code = "unsupported_parameter";
        error.param = "input_image.file_id";
        throw error;
      }
      throw Object.assign(new Error("Supply a valid image URL or inline image in input_image."), {
        code: "unsupported_parameter", param: "input_image.image_url",
      });
    }
    if (part.type === RESPONSES_ITEM.INPUT_FILE) {
      if (typeof part.file_data === "string" && part.file_data) {
        return copyBreakpoint({
          type: OPENAI_BLOCK.FILE, file: { file_data: responsesFileData(part), ...(part.filename ? { filename: part.filename } : {}) },
        }, part, preserveClaudeCache);
      }
      if (part.file_id) return copyBreakpoint({ type: OPENAI_BLOCK.FILE, file: { file_id: part.file_id } }, part, preserveClaudeCache);
      const error = new Error("unsupported_parameter: Responses file input requires inline file_data or a supported file ID on this protocol route.");
      error.code = "unsupported_parameter";
      error.param = "input_file";
      throw error;
    }
    if (part.prompt_cache_breakpoint !== undefined && cacheablePart(part)) {
      const { prompt_cache_breakpoint, ...block } = part;
      return copyBreakpoint(block, part, preserveClaudeCache);
    }
    return part;
  });
}

// An agent handoff is untrusted user context, never a system instruction or
// a tool result. Preserve the caller's own header if already present.
export function agentMessageContent(item) {
  const parts = normalizeResponsesContent(Array.isArray(item.content) ? item.content : [item.content]);
  const content = parts.filter(part => part.type === OPENAI_BLOCK.TEXT && typeof part.text === "string"
    || part.type === OPENAI_BLOCK.IMAGE_URL || part.type === OPENAI_BLOCK.FILE);
  if (!content.some(part => part.type !== OPENAI_BLOCK.TEXT || part.text.trim())) return null;
  for (let i = 0; i < content.length; i++) {
    if (!content[i].cache_control) continue;
    const { cache_control, ...part } = content[i];
    content[i] = part;
  }
  const header = [];
  for (const [label, value] of [["Sender:", item.author], ["Recipient:", item.recipient]]) {
    if (typeof value !== "string" || !value.trim() || /[\r\n]/.test(value)) continue;
    if (content.some(part => typeof part.text === "string" && (part.text.startsWith(label) || part.text.includes("\n" + label)))) continue;
    header.push(`${label} ${value}`);
  }
  if (header.length) content.unshift({ type: OPENAI_BLOCK.TEXT, text: header.join("\n") });
  return content;
}

// Hosted search has no Chat function signature. Keep the declaration on
// this exact pivot for a destination with a native mapping, never on the wire.
export function isHostedWebSearchTool(tool) {
  return typeof tool?.type === "string" && /^web_search(?:_preview)?(?:_\d{4}_?\d{2}_?\d{2})?$/.test(tool.type);
}

const webSearchByPivot = new WeakMap();
export function responsesWebSearchTools(pivot) {
  return webSearchByPivot.get(pivot);
}

// A textual marker is model-visible context, not authority to flag an
// otherwise successful tool execution. Retain only the supplied typed signal.
function copyResultStatus(target, item, index) {
  if (item.status === "in_progress") {
    throw Object.assign(new Error("A pending tool result cannot be replayed as a completed result. Finish the call or use native Responses."),
      { code: "unsupported_parameter", param: `input.${index}.status` });
  }
  if (item.status === "error" || item.status === "incomplete" || item.status === "failed") target.is_error = true;
  else if (typeof item.is_error === "boolean") target.is_error = item.is_error;
}

const hasCallId = id => typeof id === "string" && !!id.trim();

function toolOutputContent(output) {
  // Only protocol parts are attachments. Literal strings and ordinary JSON
  // objects, even ones containing examples of attachments, remain tool data.
  if (typeof output === "string") return output;
  if (Array.isArray(output)) return normalizeResponsesContent(output);
  if (output?.type === RESPONSES_ITEM.INPUT_IMAGE || output?.type === RESPONSES_ITEM.INPUT_FILE ||
      output?.type === RESPONSES_ITEM.INPUT_TEXT) return normalizeResponsesContent([output]);
  return isVisibleResponsePart(output) ? JSON.stringify(publicPart(output)) : "";
}

// A developer notice may split a parallel tool batch. Move only such notices
// behind a complete, exactly matched run; never cross a user or assistant turn.
function groupParallelReplies(messages) {
  for (let start = 1; start < messages.length; start++) {
    const calls = messages[start - 1].tool_calls;
    if (!calls || calls.length < 2) continue;
    let end = start;
    let count = 0;
    let notices;
    while (end < messages.length && count < calls.length) {
      const message = messages[end];
      if (message.role === ROLE.TOOL) count++;
      else if ((message.role === ROLE.DEVELOPER || message.role === ROLE.SYSTEM) &&
          (typeof message.content === "string" || (Array.isArray(message.content) &&
            message.content.every(part => part.type === OPENAI_BLOCK.TEXT)))) {
        (notices ??= []).push(message);
      } else break;
      end++;
    }
    if (!notices || count !== calls.length) continue;
    const pending = new Set(calls.map(call => call.id));
    if (pending.size !== count) continue;
    for (let i = start; i < end; i++) {
      if (messages[i].role === ROLE.TOOL) pending.delete(messages[i].tool_call_id);
    }
    if (pending.size) continue;
    let next = start;
    for (let i = start; i < end; i++) if (messages[i].role === ROLE.TOOL) messages[next++] = messages[i];
    for (const notice of notices) messages[next++] = notice;
    start = end;
  }
}

/**
 * Convert OpenAI Responses API request to OpenAI Chat Completions format
 */
export function convertResponsesApiFormat(body, { model = body.model, stream = body.stream, preserveClaudeCache = false } = {}) {
  if (!Object.hasOwn(body, "input")) return body;

  const result = { ...body, model, stream };
  // A client-supplied JSON property cannot authorize a response alias.
  delete result._customToolNames;
  if (!(result._toolNameMap instanceof Map)) delete result._toolNameMap;
  result.messages = [];

  // Convert instructions to system message
  if (body.instructions) {
    result.messages.push({ role: ROLE.SYSTEM, content: body.instructions });
  }

  // Group items by conversation turn
  let currentAssistantMsg = null;
  let missing;
  let customKinds;
  const pendingReasoning = [];
  let pendingReasoningEncrypted = "";
  let parallelNotices = false;
  let reservedCallIds;
  const responseTools = [];
  let inlineTools;
  const collect = responseToolCollector();
  if (Array.isArray(body.tools)) for (const tool of body.tools) collect(responseTools, tool, "tools");
  const customToolNames = new Set();
  let toolCallSeq = 0;

  const inputItems = normalizeResponsesInput(body.input);
  if (!inputItems) return body;

  const attachPendingReasoning = msg => {
    if (pendingReasoning.length) {
      if (msg.reasoning_content) pendingReasoning.unshift(msg.reasoning_content);
      msg.reasoning_content = pendingReasoning.join("\n");
      pendingReasoning.length = 0;
    }
    if (pendingReasoningEncrypted) msg.encrypted_content ??= pendingReasoningEncrypted;
    pendingReasoningEncrypted = "";
  };

  for (const [index, item] of inputItems.entries()) {
    if (!item) continue;
    // Determine item type - Droid CLI sends role-based items without 'type' field
    // Fallback: if no type but has role property, treat as message
    const itemType = item.type || (item.role ? RESPONSES_ITEM.MESSAGE : null);

    if (itemType === RESPONSES_ITEM.MESSAGE || itemType === RESPONSES_ITEM.AGENT_MESSAGE) {
      // Flush any pending assistant message with tool calls
      if (currentAssistantMsg) {
        result.messages.push(currentAssistantMsg);
        currentAssistantMsg = null;
      }

      if (itemType === RESPONSES_ITEM.AGENT_MESSAGE) {
        pendingReasoning.length = 0;
        pendingReasoningEncrypted = "";
        const content = agentMessageContent(item);
        if (content) result.messages.push({ role: ROLE.USER, content });
        continue;
      }
      const preserveMarker = preserveClaudeCache && item.role !== ROLE.TOOL;
      const content = normalizeResponsesContent(item.content, preserveMarker);
      // Inline Claude declarations remain in history, not in the global
      // list. Only the trusted staging tag can satisfy a forced selection.
      if (item.role === ROLE.DEVELOPER && body.tool_choice?.type === RESPONSES_TOOL.FUNCTION && Array.isArray(content)) {
        for (const part of content) {
          const staged = part?.[CLAUDE_INLINE_FUNCTION];
          if (staged) (inlineTools ??= []).push(staged.tool);
        }
      }
      const msg = copyBreakpoint({ role: item.role, content }, item, preserveMarker);
      if (item.role === ROLE.TOOL) {
        if (hasCallId(item.tool_call_id)) msg.tool_call_id = item.tool_call_id;
        else (missing ??= []).push(result.messages.length);
        copyResultStatus(msg, item, index);
      }
      if (item.role === ROLE.ASSISTANT) {
        attachPendingReasoning(msg);
        const text = msg.reasoning_content || extractReasoningText(item);
        if (text) msg.reasoning_content = text;
        // A Responses preamble and its immediately following calls are
        // one Chat assistant turn. Do not detach the replayed reasoning.
        if (!msg.cache_control && item.phase !== "final_answer" && (text || item.phase === "commentary") &&
            (typeof content === "string" || content == null ||
              (Array.isArray(content) && content.every(part => part.type === OPENAI_BLOCK.TEXT)))) {
          currentAssistantMsg = msg;
          continue;
        }
      } else {
        pendingReasoning.length = 0;
        pendingReasoningEncrypted = "";
        if ((item.role === ROLE.DEVELOPER || item.role === ROLE.SYSTEM) &&
            (result.messages.at(-1)?.role === ROLE.TOOL || result.messages.at(-1)?.tool_calls?.length > 1)) {
          parallelNotices = true;
        }
      }
      result.messages.push(msg);
    }
    else if (itemType === RESPONSES_ITEM.FUNCTION_CALL || itemType === RESPONSES_ITEM.CUSTOM_TOOL_CALL) {
      // A skipped nameless call must not create an empty assistant turn.
      if (typeof item.name !== "string" || !item.name.trim()) continue;
      if (item.status === "incomplete" || item.status === "in_progress" || item.status === "failed") {
        throw Object.assign(new Error("This route cannot replay an unfinished tool call as a completed call."),
          { code: "unsupported_parameter", param: `input.${index}.status` });
      }
      currentAssistantMsg ??= { role: ROLE.ASSISTANT, content: null };
      currentAssistantMsg.tool_calls ??= [];
      attachPendingReasoning(currentAssistantMsg);
      // Keep the original call format here. Only current declarations below
      // can classify a future call as a freeform tool.
      const toolInput = itemType === RESPONSES_ITEM.CUSTOM_TOOL_CALL
        ? { input: typeof item.input === "string" ? item.input : JSON.stringify(item.input ?? "") }
        : normalizeFunctionArguments(item.arguments);
      let callId = item.call_id;
      if (!hasCallId(callId)) {
        // A generated ID must not collide with a later explicit call/reply
        // or borrow an output item's independent `id`.
        if (!reservedCallIds) {
          reservedCallIds = new Set();
          for (const entry of inputItems) {
            if (hasCallId(entry?.call_id)) reservedCallIds.add(entry.call_id);
            if (hasCallId(entry?.tool_call_id)) reservedCallIds.add(entry.tool_call_id);
          }
        }
        do {
          callId = generateToolCallId(toolCallSeq++, currentAssistantMsg.tool_calls.length, item.name);
        } while (reservedCallIds.has(callId));
      }
      const call = {
        id: callId,
        type: OPENAI_BLOCK.FUNCTION,
        function: {
          name: item.name,
          arguments: typeof toolInput === "string" ? toolInput : JSON.stringify(toolInput ?? {})
        }
      };
      if (itemType === RESPONSES_ITEM.FUNCTION_CALL) retainGoogleCallMetadata(call, item);
      currentAssistantMsg.tool_calls.push(call);
      if (itemType === RESPONSES_ITEM.CUSTOM_TOOL_CALL) (customKinds ??= new Map()).set(call, true);
    }
    else if (itemType === RESPONSES_ITEM.FUNCTION_CALL_OUTPUT || itemType === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT) {
      if (currentAssistantMsg) {
        result.messages.push(currentAssistantMsg);
        currentAssistantMsg = null;
      }
      pendingReasoning.length = 0;
      pendingReasoningEncrypted = "";
      const reply = copyBreakpoint({ role: ROLE.TOOL, content: toolOutputContent(item.output) }, item, preserveClaudeCache);
      copyResultStatus(reply, item, index);
      if (hasCallId(item.call_id)) reply.tool_call_id = item.call_id;
      else {
        (missing ??= []).push(result.messages.length);
        (customKinds ??= new Map()).set(reply, itemType === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT);
      }
      result.messages.push(reply);
    }
    else if (itemType === RESPONSES_ITEM.ADDITIONAL_TOOLS) {
      if (Array.isArray(item.tools)) for (const tool of item.tools) collect(responseTools, tool, "tools");
    }
    else if (itemType === RESPONSES_ITEM.REASONING) {
      // Buffer reasoning text; attached to next assistant message/function_call.
      // Also stash encrypted_content so a later openai→responses hop can restore
      // the store=false continuity blob (Grok CLI / Codex multi-turn).
      const txt = extractResponsesReasoningText(item);
      if (txt) pendingReasoning.push(txt);
      if (typeof item.encrypted_content === "string" && item.encrypted_content) {
        // Prefer attaching to the next assistant message we create
        pendingReasoningEncrypted = item.encrypted_content;
      }
      continue;
    }
  }

  if (currentAssistantMsg) result.messages.push(currentAssistantMsg);
  if (missing) {
    pairMissingToolReplies(result.messages, missing, customKinds);
    let orphans = false;
    for (const index of missing) {
      const msg = result.messages[index];
      if (msg.tool_call_id) continue;
      // Native orphan outputs are invalid. Retain a hybrid tool message
      // as user context, as before, but never bind it to a previous turn.
      if (customKinds?.has(msg)) { orphans = true; continue; }
      msg.role = ROLE.USER;
      delete msg.is_error;
      msg.content = typeof msg.content === "string"
        ? `[Tool result: ${msg.content}]`
        : [{ type: OPENAI_BLOCK.TEXT, text: "[Tool result]" }, ...(Array.isArray(msg.content) ? msg.content : [])];
    }
    if (orphans) result.messages = result.messages.filter(msg => msg.role !== ROLE.TOOL || msg.tool_call_id);
  }

  if (parallelNotices && !preserveClaudeCache) groupParallelReplies(result.messages);

  // Convert tools format.
  // Responses API supports "hosted" tools (e.g. { type: "request_user_input" }) that carry no
  // explicit `name` field and cannot be represented as Chat Completions function declarations.
  // Filter them out to avoid sending nameless functionDeclarations to downstream providers
  // such as Gemini, which strictly validates function names.
  if (responseTools.length > 0) {
    result.tools = responseTools
      .map((tool, index) => {
        if (!tool) return null;
        if (isHostedWebSearchTool(tool)) {
          const search = webSearchByPivot.get(result);
          if (search) search.push(tool);
          else webSearchByPivot.set(result, [tool]);
        }
        if (tool.type === RESPONSES_TOOL.NAMESPACE) {
          const error = new Error("This Chat Completions route cannot preserve Responses namespace tool wrappers. Use a native Responses-compatible route to keep the namespace and its tools unchanged.");
          error.code = "unsupported_parameter";
          error.param = `tools.${index}`;
          throw error;
        }
        // Already in Chat Completions format: { type: "function", function: { name, ... } }
        if (tool.function) {
          if (tool.function.strict !== null) return tool;
          const { strict, ...fn } = tool.function;
          return { ...tool, function: fn };
        }
        // Responses API function/custom tool: { type, name, description, parameters|format }.
        // Chat Completions has no freeform custom-tool declaration, so expose custom
        // tools as functions with one raw `input` string while retaining their names
        // in translator-only metadata for the response conversion.
        const name = tool.name;
        if (!name || typeof name !== "string" || name.trim() === "") return null;
        if (tool.type === RESPONSES_TOOL.CUSTOM) {
          customToolNames.add(name);
          const formatHint = [tool.format?.syntax, tool.format?.definition].filter(Boolean).join("\n");
          return copyBreakpoint({
            type: OPENAI_BLOCK.FUNCTION,
            function: {
              name,
              description: [String(tool.description || ""), formatHint].filter(Boolean).join("\n\n"),
              parameters: {
                type: "object",
                properties: {
                  input: {
                    type: "string",
                    description: "Raw freeform input for this custom tool"
                  }
                },
                required: ["input"],
                additionalProperties: false
              }
            }
          }, tool, preserveClaudeCache);
        }
        // Responses API function tool: { type: "function", name, description, parameters }
        // Only convert when a non-empty name is present; skip hosted tools without one.
        return copyBreakpoint({
          type: OPENAI_BLOCK.FUNCTION,
          function: {
            name,
            description: String(tool.description || ""),
            parameters: normalizeToolParameters(tool.parameters),
            ...(typeof tool.strict === "boolean" ? { strict: tool.strict } : {})
          }
        }, tool, preserveClaudeCache && tool.type === RESPONSES_TOOL.FUNCTION);
      })
      .filter(Boolean);
  }
  if (customToolNames.size > 0) {
    // Chat returns just a name. A function and a freeform tool with the
    // same wire name cannot be distinguished, even across additional_tools.
    if (responseTools.some(tool => tool && tool.type !== RESPONSES_TOOL.CUSTOM &&
        customToolNames.has(tool.function?.name ?? tool.name))) {
      throw Object.assign(new Error("A function and a custom tool share a name. Use distinct names or separate namespaces."), {
        code: "unsupported_parameter", param: "tools",
      });
    }
    // The Chat pivot retains all declarations, but only enabled tools may
    // turn a provider-supplied name back into a custom call.
    const choice = body.tool_choice;
    if (choice?.type === RESPONSES_TOOL.ALLOWED_TOOLS) {
      const allowed = (choice.allowed_tools ?? choice).tools;
      if (Array.isArray(allowed)) {
        const selected = new Set(allowed.map(tool => tool?.function?.name ?? tool?.name));
        for (const name of customToolNames) if (!selected.has(name)) customToolNames.delete(name);
      }
    } else if (choice?.type === RESPONSES_TOOL.CUSTOM) {
      for (const name of customToolNames) if (name !== choice.name) customToolNames.delete(name);
    } else if (choice === "none" || choice?.type === "none" || choice?.type === RESPONSES_TOOL.FUNCTION) {
      customToolNames.clear();
    }
    if (customToolNames.size) result._customToolNames = [...customToolNames];
  }

  // Cleanup Responses API specific fields
  const cap = readOutputTokenCap(result, ["max_output_tokens", "max_completion_tokens", "max_tokens"]);
  delete result.max_output_tokens;
  delete result.max_tokens;
  delete result.max_completion_tokens;
  if (cap !== undefined) result[requiresMaxCompletionTokens(model) ? "max_completion_tokens" : "max_tokens"] = cap;
  if (result.parallel_tool_calls === null) delete result.parallel_tool_calls;
  if (result.tool_choice === null) delete result.tool_choice;
  if (result.tool_choice !== undefined) {
    const declared = inlineTools ? responseTools.concat(inlineTools) : responseTools;
    result.tool_choice = translateOpenAIToolChoice(result.tool_choice, declared, FORMATS.OPENAI);
  }
  for (const key of ["background", "truncation", "max_tool_calls"]) delete result[key];
  // Non-null references are inherited input, not disposable output controls.
  // The target-aware entry guard rejects them for stateless destinations.
  for (const key of ["previous_response_id", "conversation"]) if (result[key] === null) delete result[key];

  delete result.input;
  delete result.instructions;
  delete result.include;
  // prompt_cache_key is intentionally kept: Chat Completions accepts it on
  // api.openai.com/Azure and it seeds the stable Codex/Grok cache id. Providers
  // that reject it are handled by the config-driven guard in translator/index.js.
  delete result.store;
  if (typeof result.reasoning?.effort === "string") {
    result.reasoning_effort = result.reasoning.effort;
  }
  delete result.reasoning;
  delete result.client_metadata;
  // `text` (verbosity + structured-output format) is a Responses-only control.
  // Every other Responses-only field is stripped above; leaving this one made
  // strict chat backends reject the whole body — OpenCode Go's glm-5.3-flash
  // answers HTTP 400 `unknown field "text"` (9router #4637). The structured
  // output survives as response_format via the dedicated mapping below.
  const textControl = result.text;
  delete result.text;
  if (textControl?.format && result.response_format === undefined) {
    const fmt = textControl.format;
    if (fmt.type === "json_schema" && fmt.schema) {
      const { type, ...schemaFormat } = fmt;
      result.response_format = { type, json_schema: { ...schemaFormat, name: fmt.name || "response" } };
    } else if (fmt.type === "json_object" || fmt.type === "text") {
      result.response_format = { type: fmt.type };
    }
  }

  return result;
}

// Responses requires a properties map even for parameterless function tools.
export function normalizeToolParameters(params) {
  if (!params) return { type: "object", properties: {} };
  if (params.type === "object" && !params.properties) return { ...params, properties: {} };
  return params;
}
