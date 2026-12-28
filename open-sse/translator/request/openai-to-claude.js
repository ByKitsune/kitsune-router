import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { adjustMaxTokens } from "../formats/maxTokens.js";
import { claudeToolInput, cleanClaudeBlocks, mergeClaudeCacheMarkers } from "../concerns/claudeContent.js";
import { claudeToolChoice, claudeToolStrict, normalizeClaudeParameters, normalizeClaudeToolSchema } from "../concerns/claudeToolSchema.js";
import { bridgeToolResult, claudeToolBatch } from "../concerns/toolCall.js";
import { CLAUDE_INLINE_FUNCTION } from "../concerns/claudeInlineTools.js";
import { isDeferredTool, lastCacheableToolIndex, openAICacheMarker, preservesClaudeSystemMessages, usesCallerClaudeCache } from "../formats/claude.js";
import { parseDataUri } from "../concerns/image.js";
import { ROLE, OPENAI_BLOCK, CLAUDE_BLOCK, CLAUDE_TOOL_DEFINITION, RESPONSES_ITEM } from "../schema/index.js";
import { getCapabilitiesForModel } from "../../providers/capabilities.js";
import { normalizeMediaPart } from "../concerns/multimodal.js";
import { rejectClaudeAudio } from "../concerns/requestMedia.js";

function unsupported(param, message) {
  throw Object.assign(new Error(message), { code: "unsupported_parameter", param });
}

// A root property projection helps gateways that inspect only `properties`.
// Never add a key that would bypass the caller's additional-property policy.
export function normalizeClaudeInputSchema(rawSchema, param = "tools") {
  if (rawSchema == null) return { type: "object", properties: {}, required: [] };
  const schema = normalizeClaudeParameters(rawSchema, param);
  if ((schema.additionalProperties != null && schema.additionalProperties !== true) ||
      (schema.unevaluatedProperties != null && schema.unevaluatedProperties !== true)) return schema;

  const alternatives = schema.anyOf || schema.oneOf;
  const branches = alternatives || schema.allOf;
  const hasProperties = schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties);
  if (Array.isArray(branches) && (!hasProperties || Object.keys(schema.properties).length === 0)) {
    const propertySchemas = new Map();
    for (const branch of branches) {
      const properties = branch?.properties;
      if (!properties || typeof properties !== "object" || Array.isArray(properties)) continue;
      for (const [name, property] of Object.entries(properties)) {
        const schemas = propertySchemas.get(name);
        if (schemas) schemas.push(property);
        else propertySchemas.set(name, [property]);
      }
    }
    // The original composition remains authoritative. A synthesized property
    // must accept every value allowed by that composition.
    return { ...schema, properties: Object.fromEntries([...propertySchemas].map(([name, schemas]) => [
      name,
      alternatives && schemas.length !== branches.length ? {}
        : schemas.length === 1 ? schemas[0] : { [alternatives ? "anyOf" : "allOf"]: schemas },
    ])) };
  }

  return schema;
}

function instructionBlocks(message, preserveCache, param) {
  const parts = Array.isArray(message.content) ? message.content : [message.content];
  const blocks = [];
  for (const part of parts) {
    const inline = part?.[CLAUDE_INLINE_FUNCTION];
    if (inline) {
      const { tool, param } = inline;
      const strict = claudeToolStrict(tool, param.slice(0, param.lastIndexOf(".")));
      const definition = {
        name: tool.name, description: String(tool.description ?? ""),
        input_schema: normalizeClaudeInputSchema(tool.parameters, param),
        ...(strict !== undefined ? { strict } : {}),
      };
      const addition = { type: CLAUDE_BLOCK.TOOL_ADDITION, tool: { type: CLAUDE_TOOL_DEFINITION, definition } };
      if (preserveCache && part.cache_control != null) addition.cache_control = part.cache_control;
      blocks.push(addition);
      continue;
    }
    // Only explicitly authored instructions are eligible. Never extract text
    // from tool output or other nested objects into a system prompt.
    const text = typeof part === "string" ? part
      : part?.type === OPENAI_BLOCK.TEXT || part?.type === RESPONSES_ITEM.INPUT_TEXT ? part.text : null;
    if (text == null || text === "") continue;
    if (typeof text !== "string") unsupported(`${param}.content`, "Claude system text must be a string.");
    const block = { type: CLAUDE_BLOCK.TEXT, text };
    const marker = preserveCache ? openAICacheMarker(part) : null;
    if (marker != null) block.cache_control = marker;
    blocks.push(block);
  }
  if (preserveCache && message.cache_control != null && blocks.length) {
    const last = blocks.at(-1);
    last.cache_control = mergeClaudeCacheMarkers(last.cache_control, message.cache_control, param);
  }
  return blocks;
}

// Convert OpenAI request to Claude format
export function openaiToClaudeRequest(model, body, stream, credentials = null, provider = null) {
  rejectClaudeAudio(body);
  // Cap max_tokens at the model's real output ceiling (e.g. Opus 4.8 = 128000),
  // not the conservative 64000 default — otherwise a high-output model is
  // pre-clamped here before prepareClaudeRequest's model-aware step runs.
  const modelCeiling = getCapabilitiesForModel(provider, model).maxOutput;
  // Modern OpenAI caps take precedence; neither tools nor thinking may spend
  // beyond an explicit client limit. Defaults retain the shared helper policy.
  const result = {
    model: model,
    max_tokens: adjustMaxTokens(body, modelCeiling),
    stream: stream
  };

  // Temperature
  if (body.temperature != null) {
    result.temperature = body.temperature;
  }

  // Sampling / determinism parameters.
  //
  // These were previously dropped, which is the "succeeds but behaves
  // differently" class of bug: a client that sets `stop: ["</end>"]` for
  // deterministic truncation silently received untruncated output whenever the
  // gateway routed to Claude — including when a combo failed over mid-request.
  // Anthropic's Messages API accepts all of these, so they map directly.
  if (body.top_p != null) {
    result.top_p = body.top_p;
  }
  if (body.top_k != null) result.top_k = body.top_k;
  // OpenAI `stop` (string or array) ⇄ Anthropic `stop_sequences` (array).
  if (body.stop !== undefined) {
    const stops = Array.isArray(body.stop) ? body.stop : [body.stop];
    const cleaned = stops.filter((s) => typeof s === "string" && s.length > 0);
    if (cleaned.length > 0) result.stop_sequences = cleaned;
  }
  // Anthropic has no `seed`; determinism is approximated by temperature/top_p,
  // so it is deliberately not invented here.
  // `user` maps to Anthropic's abuse-tracking field metadata.user_id.
  if (typeof body.user === "string" || body.user === null) {
    result.metadata = { user_id: body.user };
  }
  // Anthropic has no presence/frequency penalty. Deliberately NOT invented:
  // dropping them is documented behavior, and fabricating an equivalent would
  // change sampling in an unverifiable way.

  // A caller marker selects a specific cached prefix, not a request-wide
  // billing tier. Do not move it onto later, unmarked conversation content.
  const preserveCache = usesCallerClaudeCache(FORMATS.OPENAI, FORMATS.CLAUDE, provider, body);
  if (preserveCache && body.cache_control != null) result.cache_control = body.cache_control;
  // The official adapters anchor once on the prepared body. A source marker
  // removed by tool selection must not turn into a fresh default breakpoint.
  const insertDefaults = !preserveCache && provider !== "claude" && provider !== "anthropic";
  const keepUpdates = preservesClaudeSystemMessages(credentials?.rawHeaders, provider, model);
  const systemParts = [];
  result.messages = [];
  if (Array.isArray(body.messages)) {
    const batch = claudeToolBatch();
    let pendingUpdates;
    const flushUpdates = () => {
      if (!pendingUpdates) return;
      // A native instruction group must follow a complete user turn and
      // precede an assistant (or the end). Never move it to the initial prefix.
      if (result.messages.at(-1)?.role !== ROLE.USER) {
        unsupported("messages", "A mid-conversation Claude instruction needs a user turn before it.");
      }
      for (const update of pendingUpdates) result.messages.push(update);
      pendingUpdates = null;
    };

    for (const [index, msg] of body.messages.entries()) {
      const param = `messages.${index}`;
      if (msg?.role === ROLE.SYSTEM || msg?.role === ROLE.DEVELOPER) {
        const content = instructionBlocks(msg, preserveCache, param);
        if (!content.length) continue;
        if (!keepUpdates || !result.messages.length) {
          for (const block of content) systemParts.push(block);
        } else {
          (pendingUpdates ??= []).push({ role: ROLE.SYSTEM, content });
        }
        continue;
      }
      if (msg?.role !== ROLE.USER && msg?.role !== ROLE.TOOL && msg?.role !== ROLE.ASSISTANT) {
        unsupported(`${param}.role`, "Supply a supported conversation role.");
      }
      const role = msg.role === ROLE.TOOL ? ROLE.USER : msg.role;
      const blocks = getContentBlocksFromMessage(msg, param, preserveCache);
      if (role === ROLE.ASSISTANT) {
        batch.start({ role, content: blocks }, param);
        flushUpdates();
      }
      if (!blocks.length) continue;
      if (preserveCache && msg.cache_control != null) {
        const tail = blocks.findLast(block => block.type !== CLAUDE_BLOCK.THINKING && block.type !== CLAUDE_BLOCK.REDACTED_THINKING);
        if (tail) tail.cache_control = mergeClaudeCacheMarkers(tail.cache_control, msg.cache_control, param);
      }
      let turn = result.messages.at(-1);
      if (turn?.role !== role) {
        turn = { role, content: [] };
        result.messages.push(turn);
      }
      for (const block of blocks) {
        if (block.type === CLAUDE_BLOCK.TOOL_RESULT) {
          const followups = batch.reply(block.tool_use_id, msg.role === ROLE.TOOL ? `${param}.tool_call_id` : `${param}.content`);
          turn.content.push(block);
          if (followups) for (const followup of followups) turn.content.push(followup);
        } else if (role !== ROLE.USER || !batch.defer(block)) turn.content.push(block);
      }
    }
    batch.finish();
    flushUpdates();

    if (insertDefaults) {
      for (let i = result.messages.length - 1; i >= 0; i--) {
        const message = result.messages[i];
        if (message.role !== ROLE.ASSISTANT) continue;
        const block = message.content.findLast(part => part.type !== CLAUDE_BLOCK.THINKING &&
          part.type !== CLAUDE_BLOCK.REDACTED_THINKING && (part.type !== CLAUDE_BLOCK.TEXT || part.text.trim()));
        if (block) block.cache_control = { type: "ephemeral" };
        break;
      }
    }
  }

  // Handle response_format for JSON mode
  if (body.response_format) {
    const responseFormat = body.response_format;
    if (responseFormat.type === "json_schema" && responseFormat.json_schema?.schema) {
      result.output_config = { format: { type: "json_schema", schema: responseFormat.json_schema.schema } };
    } else if (responseFormat.type === "json_object") {
      systemParts.push({ type: CLAUDE_BLOCK.TEXT, text: "You must respond with valid JSON. Respond ONLY with a JSON object, no other text." });
    }
  }

  // The transport does not grant permission to add instructions or claim the
  // caller is an official application. Only caller-authored prompts belong here.
  if (systemParts.length) {
    result.system = preserveCache || provider === "claude" || provider === "anthropic"
      ? systemParts : [{ type: CLAUDE_BLOCK.TEXT, text: systemParts.map(block => block.text).join("\n") }];
    if (insertDefaults) result.system.at(-1).cache_control = { type: "ephemeral", ttl: "1h" };
    if (!result.messages.length) unsupported("messages", "Send a conversation turn alongside the Claude system instructions.");
  }

  // Wire aliases are owned by the registry, not this format converter.
  if (body.functions != null && body.tools != null) unsupported("functions", "Supply either functions or tools, not both.");
  const declarations = body.tools ?? body.functions;
  if (declarations != null) {
    if (!Array.isArray(declarations)) unsupported("tools", "Supply an array of tool declarations.");
    result.tools = [];
    for (const [index, tool] of declarations.entries()) {
      if (body.functions != null && (tool?.type != null || tool?.function != null)) {
        unsupported(`functions.${index}`, "Legacy functions must be flat client function declarations.");
      }
      // Pass-through versioned server tools. Custom declarations still need
      // JSON Schema keyword normalization on direct (e.g. Zed) calls.
      const toolType = tool?.type;
      if (!tool || (toolType && toolType !== OPENAI_BLOCK.FUNCTION)) {
        result.tools.push({ ...normalizeClaudeToolSchema(tool, index) });
        continue;
      }

      // Function-shaped tools arrive in two flavors from real clients:
      //   (a) openai-spec: { type: "function", function: { name, ... } }
      //   (b) legacy/loose: { function: { name, ... } }   (no parent `type`)
      // Both must yield toolData.name = "echo". Treat the bare-function shape
      // as a function tool too — Anthropic-compatible gateways (notably
      // MiniMax M3 at api.minimaxi.com) reject payloads where this branch
      // falls through with `toolData.name === undefined`, returning their
      // upstream code (2013) "invalid tool type". See #2435.
      const toolData = tool.function ?? tool;
      if (typeof toolData.name !== "string" || !toolData.name.trim() || (tool.name != null && tool.name !== toolData.name)) {
        unsupported(`tools.${index}.${tool.function ? "function." : ""}name`, "A Claude tool declaration requires one unambiguous name.");
      }
      const claudeTool = {
        name: toolData.name,
        description: toolData.description || "",
        input_schema: normalizeClaudeInputSchema(toolData.parameters ?? toolData.input_schema, `tools.${index}.input_schema`),
      };
      if (isDeferredTool(tool) || isDeferredTool(toolData)) claudeTool.defer_loading = true;
      else if (preserveCache && (tool.cache_control != null || toolData.cache_control != null)) {
        claudeTool.cache_control = mergeClaudeCacheMarkers(tool.cache_control, toolData.cache_control, `tools.${index}`);
      }
      const strict = claudeToolStrict(tool, `tools.${index}`);
      if (strict !== undefined) claudeTool.strict = strict;
      result.tools.push(claudeTool);
    }

    if (insertDefaults) {
      const last = lastCacheableToolIndex(result.tools);
      if (last >= 0) result.tools[last].cache_control = { type: "ephemeral", ttl: "1h" };
    }
  }

  // Tool choice & parallel tool calls (#4171)
  if (body.tool_choice != null || body.parallel_tool_calls != null || body.function_call != null) {
    result.tool_choice = claudeToolChoice(body.tool_choice, body.parallel_tool_calls, result, body.function_call);
  }

  // Thinking is normalized centrally by applyThinking (thinkingUnified.js) after translation.

  // Claude Code auto-mode safeguards passthrough (#4173)
  if (body.safeguards !== undefined) {
    result.safeguards = body.safeguards;
  }

  return result;
}

// Native tool-result blocks (including documents, search results and tool
// references) must survive; only OpenAI image/file blocks need conversion.
function claudeResult(block, id, param) {
  const { content, is_error } = bridgeToolResult(block, param);
  const result = { type: CLAUDE_BLOCK.TOOL_RESULT, tool_use_id: id, content, is_error };
  if (block.toolset_name != null) result.toolset_name = block.toolset_name;
  if (!Array.isArray(content)) return result;
  for (const [index, part] of content.entries()) {
    if (part.type === CLAUDE_BLOCK.IMAGE || part.type === CLAUDE_BLOCK.DOCUMENT ||
        part.type === CLAUDE_BLOCK.TEXT || part.type === CLAUDE_BLOCK.TOOL_REFERENCE || part.type === CLAUDE_BLOCK.SEARCH_RESULT) continue;
    const converted = getContentBlocksFromMessage({ role: ROLE.USER, content: [part] }, param);
    if (!converted.length) unsupported(`${param}.content.${index}`, "This tool attachment cannot be represented in Claude Messages.");
    if (result.content === content) result.content = content.slice();
    result.content[index] = converted[0];
  }
  return result;
}

// Get content blocks from single message
function getContentBlocksFromMessage(msg, param, preserveCache = false) {
  const blocks = [];
  // A bare typed part is a one-element content list. A tool's bare JSON
  // object, on the other hand, belongs to the tool result serializer.
  if (msg.role !== ROLE.TOOL && msg.content && typeof msg.content === "object" && !Array.isArray(msg.content)) {
    msg = { ...msg, content: [msg.content] };
  }

  if (msg.role === ROLE.TOOL) {
    // `is_error` is optional in Anthropic's public API (defaults false) but
    // REQUIRED by strict Anthropic-wire consumers — Zed's hosted AI rejects
    // tool_result blocks without it ("failed to parse Anthropic request:
    // missing field `is_error`", 9router #4463). OpenAI `role:"tool"` messages
    // carry no error flag, so the honest default is false.
    blocks.push(claudeResult(msg, msg.tool_call_id, param));
  } else if (msg.role === ROLE.USER) {
    if (typeof msg.content === "string") {
      if (msg.content) {
        blocks.push({ type: CLAUDE_BLOCK.TEXT, text: msg.content });
      }
    } else if (Array.isArray(msg.content)) {
      for (const [index, rawPart] of cleanClaudeBlocks(msg.content, `${param}.content`).entries()) {
        const start = blocks.length;
        if (rawPart.type === CLAUDE_BLOCK.TOOL_USE || rawPart.type === CLAUDE_BLOCK.SERVER_TOOL_USE) {
          unsupported(`${param}.content.${index}`, "Tool calls belong to the assistant, not the user.");
        }
        const part = normalizeMediaPart(rawPart) || rawPart;
        if (part.type === OPENAI_BLOCK.TEXT && part.text) {
          blocks.push({ type: CLAUDE_BLOCK.TEXT, text: part.text });
        } else if (part.type === CLAUDE_BLOCK.TOOL_RESULT) {
          blocks.push(claudeResult(part, part.tool_use_id, `${param}.content.${index}`));
        } else if (part.type === OPENAI_BLOCK.IMAGE_URL) {
          const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
          const parsed = parseDataUri(url);
          if (parsed) {
            blocks.push({
              type: CLAUDE_BLOCK.IMAGE,
              source: { type: "base64", media_type: parsed.mimeType, data: parsed.base64 }
            });
          } else if (typeof url === "string" && (url.startsWith("http://") || url.startsWith("https://"))) {
            blocks.push({
              type: CLAUDE_BLOCK.IMAGE,
              source: { type: "url", url }
            });
          }
        } else if (part.type === OPENAI_BLOCK.IMAGE && part.source) {
          blocks.push({ type: CLAUDE_BLOCK.IMAGE, source: part.source });
        } else if (part.type === OPENAI_BLOCK.FILE && part.file) {
          // OpenAI file block -> Claude document (PDF only; Claude rejects other mimes).
          const fileData = part.file.file_data;
          const parsed = parseDataUri(fileData);
          if (parsed && parsed.mimeType === "application/pdf") {
            blocks.push({
              type: CLAUDE_BLOCK.DOCUMENT,
              source: { type: "base64", media_type: parsed.mimeType, data: parsed.base64 }
            });
          }
        }
        const marker = preserveCache ? openAICacheMarker(rawPart) : null;
        if (marker != null && blocks.length > start) blocks.at(-1).cache_control = marker;
      }
    }
  } else if (msg.role === ROLE.ASSISTANT) {
    if (msg.function_call != null) unsupported(`${param}.function_call`, "Use identified tool_calls and tool replies for Claude tool history.");
    if (typeof msg.reasoning_content === "string" && msg.reasoning_content &&
        !(Array.isArray(msg.content) && msg.content.some(part => part?.type === CLAUDE_BLOCK.THINKING))) {
      blocks.push({
        type: CLAUDE_BLOCK.THINKING,
        thinking: msg.reasoning_content
      });
    }
    if (Array.isArray(msg.content)) {
      for (const [index, part] of cleanClaudeBlocks(msg.content, `${param}.content`).entries()) {
        const start = blocks.length;
        if ((part.type === OPENAI_BLOCK.TEXT || part.type === RESPONSES_ITEM.OUTPUT_TEXT) && typeof part.text === "string" && part.text) {
          blocks.push({ type: CLAUDE_BLOCK.TEXT, text: part.text });
        } else if (part.type === RESPONSES_ITEM.REFUSAL && typeof part.refusal === "string" && part.refusal) {
          blocks.push({ type: CLAUDE_BLOCK.TEXT, text: part.refusal });
        } else if (part.type === CLAUDE_BLOCK.TOOL_RESULT) {
          unsupported(`${param}.content.${index}`, "Tool results cannot be supplied by an assistant.");
        } else if (part.type === CLAUDE_BLOCK.TOOL_USE) {
          if (typeof part.id !== "string" || !part.id.trim() || typeof part.name !== "string" || !part.name.trim()) {
            unsupported(`${param}.content.${index}`, "A Claude tool call requires an identifier and name.");
          }
          blocks.push({ type: CLAUDE_BLOCK.TOOL_USE, id: part.id, name: part.name,
            ...(part.toolset_name != null ? { toolset_name: part.toolset_name } : {}),
            input: claudeToolInput(part.input, `${param}.content.${index}.input`) });
        } else if (part.type === CLAUDE_BLOCK.THINKING || part.type === CLAUDE_BLOCK.REDACTED_THINKING) {
          // Include thinking block but strip cache_control (not allowed on thinking blocks)
          const { cache_control, ...thinkingBlock } = part;
          blocks.push(thinkingBlock);
          continue;
        } else {
          const media = normalizeMediaPart(part);
          if (media) blocks.push(...getContentBlocksFromMessage({ role: ROLE.USER, content: [media] }, param));
        }
        const marker = preserveCache ? openAICacheMarker(part) : null;
        if (marker != null && blocks.length > start) blocks.at(-1).cache_control = marker;
      }
    } else if (typeof msg.content === "string" && msg.content) {
      blocks.push({ type: CLAUDE_BLOCK.TEXT, text: msg.content });
    }

    if (typeof msg.refusal === "string" && msg.refusal &&
        !blocks.some(block => block.type === CLAUDE_BLOCK.TEXT && block.text === msg.refusal)) {
      blocks.push({ type: CLAUDE_BLOCK.TEXT, text: msg.refusal });
    }
    if (Array.isArray(msg.tool_calls)) {
      for (const [index, tc] of msg.tool_calls.entries()) {
        const path = `${param}.tool_calls.${index}`;
        if (tc?.type !== OPENAI_BLOCK.FUNCTION || typeof tc.id !== "string" || !tc.id.trim()) {
          unsupported(path, "This Claude route requires an identified function tool call.");
        }
        if (typeof tc.function?.name !== "string" || !tc.function.name.trim()) {
          unsupported(`${path}.function.name`, "A Claude tool call requires a function name.");
        }
        const block = {
          type: CLAUDE_BLOCK.TOOL_USE, id: tc.id, name: tc.function.name,
          input: claudeToolInput(tc.function.arguments, `${path}.function.arguments`)
        };
        if (preserveCache && (tc.cache_control != null || tc.function.cache_control != null)) {
          block.cache_control = mergeClaudeCacheMarkers(tc.cache_control, tc.function.cache_control, path);
        }
        if (tc.toolset_name != null) block.toolset_name = tc.toolset_name;
        blocks.push(block);
      }
    }
  }

  return blocks;
}

// Antigravity uses this converter directly before building its own envelope.
export function openaiToClaudeRequestForAntigravity(model, body, stream) {
  return openaiToClaudeRequest(model, body, stream, null, FORMATS.ANTIGRAVITY);
}

// Register
register(FORMATS.OPENAI, FORMATS.CLAUDE, openaiToClaudeRequest, null);
