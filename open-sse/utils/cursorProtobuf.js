/**
 * Cursor Protobuf Encoder/Decoder
 * Implements ConnectRPC protobuf wire format for Cursor API
 */

import { v4 as uuidv4 } from "uuid";
import zlib from "zlib";
import { ROLE as MESSAGE_ROLE, OPENAI_BLOCK, CLAUDE_BLOCK } from "../translator/schema/index.js";
import { normalizeMediaPart } from "../translator/concerns/multimodal.js";
import { parseDataUri } from "../translator/concerns/image.js";
import { parseSuffix } from "../translator/concerns/thinkingUnified.js";
import { CURSOR_CONNECT_LIMITS, CURSOR_UNSUPPORTED_GENERATION_PARAMS } from "../config/cursorConstants.js";

const DEBUG = process.env.CURSOR_PROTOBUF_DEBUG === "1";
const log = (tag, ...args) => DEBUG && console.log(`[PROTOBUF:${tag}]`, ...args);
const textDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// ==================== SCHEMAS ====================

const WIRE_TYPE = { VARINT: 0, FIXED64: 1, LEN: 2, FIXED32: 5 };

const ROLE = { USER: 1, ASSISTANT: 2 };

const UNIFIED_MODE = { CHAT: 1, AGENT: 2 };

const THINKING_LEVEL = { UNSPECIFIED: 0, MEDIUM: 1, HIGH: 2 };
const CLIENT_SIDE_TOOL_V2 = { MCP: 19 };
const CLIENT_SIDE_TOOL_V2_MCP = 19;

const FIELD = {
  // StreamUnifiedChatRequestWithTools (top level)
  REQUEST: 1,

  // StreamUnifiedChatRequest
  MESSAGES: 1,
  UNKNOWN_2: 2,
  INSTRUCTION: 3,
  UNKNOWN_4: 4,
  MODEL: 5,
  WEB_TOOL: 8,
  UNKNOWN_13: 13,
  CURSOR_SETTING: 15,
  UNKNOWN_19: 19,
  CONVERSATION_ID: 23,
  METADATA: 26,
  IS_AGENTIC: 27,
  SUPPORTED_TOOLS: 29,
  MESSAGE_IDS: 30,
  MCP_TOOLS: 34,
  LARGE_CONTEXT: 35,
  UNKNOWN_38: 38,
  UNIFIED_MODE: 46,
  UNKNOWN_47: 47,
  SHOULD_DISABLE_TOOLS: 48,
  THINKING_LEVEL: 49,
  UNKNOWN_51: 51,
  UNKNOWN_53: 53,
  UNIFIED_MODE_NAME: 54,

  // ConversationMessage
  MSG_CONTENT: 1,
  MSG_ROLE: 2,
  MSG_ID: 13,
  MSG_TOOL_RESULTS: 18,
  MSG_IS_AGENTIC: 29,
  MSG_SERVER_BUBBLE_ID: 32,
  MSG_UNIFIED_MODE: 47,
  MSG_SUPPORTED_TOOLS: 51,

  // ConversationMessage.ToolResult
  TOOL_RESULT_CALL_ID: 1,
  TOOL_RESULT_NAME: 2,
  TOOL_RESULT_INDEX: 3,
  TOOL_RESULT_RAW_ARGS: 5,
  TOOL_RESULT_RESULT: 8,
  TOOL_RESULT_TOOL_CALL: 11,
  TOOL_RESULT_MODEL_CALL_ID: 12,

  // ClientSideToolV2Result (nested inside ToolResult.result)
  CLIENT_RESULT_TOOL: 1,
  CLIENT_RESULT_MCP_RESULT: 28,
  CLIENT_RESULT_TOOL_CALL_ID: 35,
  CLIENT_RESULT_MODEL_CALL_ID: 48,
  CLIENT_RESULT_TOOL_INDEX: 49,
  // Aliases used by encodeClientSideToolV2Result
  CV2R_TOOL: 1,
  CV2R_MCP_RESULT: 28,
  CV2R_CALL_ID: 35,
  CV2R_MODEL_CALL_ID: 48,
  CV2R_TOOL_INDEX: 49,

  // MCPResult (nested inside ClientSideToolV2Result.mcp_result)
  MCP_RESULT_SELECTED_TOOL: 1,
  MCP_RESULT_RESULT: 2,
  // Aliases used by encodeMcpResult
  MCPR_SELECTED_TOOL: 1,
  MCPR_RESULT: 2,

  // ClientSideToolV2Call (nested inside ToolResult.tool_call)
  CLIENT_CALL_TOOL: 1,
  CLIENT_CALL_MCP_PARAMS: 27,
  CLIENT_CALL_TOOL_CALL_ID: 3,
  CLIENT_CALL_NAME: 9,
  CLIENT_CALL_RAW_ARGS: 10,
  CLIENT_CALL_TOOL_INDEX: 48,
  CLIENT_CALL_MODEL_CALL_ID: 49,
  // Aliases used by encodeClientSideToolV2Call
  CV2C_TOOL: 1,
  CV2C_MCP_PARAMS: 27,
  CV2C_CALL_ID: 3,
  CV2C_NAME: 9,
  CV2C_RAW_ARGS: 10,
  CV2C_TOOL_INDEX: 48,
  CV2C_MODEL_CALL_ID: 49,

  // Model
  MODEL_NAME: 1,
  MODEL_EMPTY: 4,

  // Instruction
  INSTRUCTION_TEXT: 1,

  // CursorSetting
  SETTING_PATH: 1,
  SETTING_UNKNOWN_3: 3,
  SETTING_UNKNOWN_6: 6,
  SETTING_UNKNOWN_8: 8,
  SETTING_UNKNOWN_9: 9,

  // CursorSetting.Unknown6
  SETTING6_FIELD_1: 1,
  SETTING6_FIELD_2: 2,

  // Metadata
  META_PLATFORM: 1,
  META_ARCH: 2,
  META_VERSION: 3,
  META_CWD: 4,
  META_TIMESTAMP: 5,

  // MessageId
  MSGID_ID: 1,
  MSGID_SUMMARY: 2,
  MSGID_ROLE: 3,

  // MCPTool
  MCP_TOOL_NAME: 1,
  MCP_TOOL_DESC: 2,
  MCP_TOOL_PARAMS: 3,
  MCP_TOOL_SERVER: 4,

  // StreamUnifiedChatResponseWithTools (response)
  TOOL_CALL: 1,
  RESPONSE: 2,

  // ClientSideToolV2Call
  TOOL_ID: 3,
  TOOL_NAME: 9,
  TOOL_RAW_ARGS: 10,
  TOOL_IS_LAST: 11,
  TOOL_IS_LAST_ALT: 15,
  TOOL_MCP_PARAMS: 27,

  // MCPParams
  MCP_TOOLS_LIST: 1,

  // MCPParams.Tool (nested)
  MCP_NESTED_NAME: 1,
  MCP_NESTED_PARAMS: 3,

  // StreamUnifiedChatResponse
  RESPONSE_TEXT: 1,
  THINKING: 25,

  // Thinking
  THINKING_TEXT: 1
};

// ==================== PRIMITIVE ENCODING ====================

export function encodeVarint(value) {
  const bytes = [];
  while (value >= 0x80) {
    bytes.push((value & 0x7F) | 0x80);
    value >>>= 7;
  }
  bytes.push(value & 0x7F);
  return new Uint8Array(bytes);
}

export function encodeField(fieldNum, wireType, value) {
  const tag = (fieldNum << 3) | wireType;
  const tagBytes = encodeVarint(tag);

  if (wireType === WIRE_TYPE.VARINT) {
    const valueBytes = encodeVarint(value);
    return concatArrays(tagBytes, valueBytes);
  }

  if (wireType === WIRE_TYPE.LEN) {
    const dataBytes = typeof value === "string" 
      ? new TextEncoder().encode(value)
      : value instanceof Uint8Array ? value
      : Buffer.isBuffer(value) ? new Uint8Array(value)
      : new Uint8Array(0);
    
    const lengthBytes = encodeVarint(dataBytes.length);
    return concatArrays(tagBytes, lengthBytes, dataBytes);
  }

  return new Uint8Array(0);
}

function concatArrays(...arrays) {
  const totalLength = arrays.reduce((sum, arr) => sum + arr.length, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const arr of arrays) {
    result.set(arr, offset);
    offset += arr.length;
  }
  return result;
}

// ==================== MESSAGE ENCODING ====================

/**
 * Format tool name: "toolName" → "mcp_custom_toolName"
 * Also handles: "mcp__server__tool" → "mcp_server_tool"
 */
function formatToolName(name) {
  const base = typeof name === "string" && name.length > 0 ? name : "tool";

  if (base.startsWith("mcp__")) {
    const rest = base.slice("mcp__".length);
    const splitIdx = rest.indexOf("__");
    if (splitIdx >= 0) {
      const server = rest.slice(0, splitIdx) || "custom";
      const toolName = rest.slice(splitIdx + 2) || "tool";
      return `mcp_${server}_${toolName}`;
    }
    return `mcp_custom_${rest || "tool"}`;
  }

  if (base.startsWith("mcp_")) return base;
  return `mcp_custom_${base}`;
}

/**
 * Parse formatted tool name: "mcp_server_tool" → { serverName, selectedTool }
 */
function parseToolName(formattedName) {
  if (typeof formattedName !== "string" || !formattedName.startsWith("mcp_")) {
    return { serverName: "custom", selectedTool: formattedName || "tool" };
  }

  const tail = formattedName.slice("mcp_".length);
  const splitIdx = tail.indexOf("_");
  if (splitIdx < 0) {
    return { serverName: "custom", selectedTool: tail || "tool" };
  }

  return {
    serverName: tail.slice(0, splitIdx) || "custom",
    selectedTool: tail.slice(splitIdx + 1) || "tool"
  };
}

/**
 * Parse tool_call_id into { toolCallId, modelCallId }
 * Cursor uses "\nmc_" delimiter for model_call_id
 */
function parseToolId(id) {
  const delimiter = "\nmc_";
  const idx = id.indexOf(delimiter);
  if (idx >= 0) {
    return { toolCallId: id.slice(0, idx), modelCallId: id.slice(idx + delimiter.length) };
  }
  return { toolCallId: id, modelCallId: null };
}

/**
 * Encode MCPResult proto: { selected_tool, result }
 */
function encodeMcpResult(selectedTool, resultContent) {
  return concatArrays(
    encodeField(FIELD.MCPR_SELECTED_TOOL, WIRE_TYPE.LEN, selectedTool),
    encodeField(FIELD.MCPR_RESULT, WIRE_TYPE.LEN, resultContent)
  );
}

/**
 * Encode ClientSideToolV2Result proto: { tool, mcp_result, call_id, model_call_id, tool_index }
 * Represents the result of executing a tool
 */
function encodeClientSideToolV2Result(toolCallId, modelCallId, selectedTool, resultContent, toolIndex = 1) {
  return concatArrays(
    encodeField(FIELD.CV2R_TOOL, WIRE_TYPE.VARINT, CLIENT_SIDE_TOOL_V2_MCP),
    encodeField(FIELD.CV2R_MCP_RESULT, WIRE_TYPE.LEN, encodeMcpResult(selectedTool, resultContent)),
    encodeField(FIELD.CV2R_CALL_ID, WIRE_TYPE.LEN, toolCallId),
    ...(modelCallId ? [encodeField(FIELD.CV2R_MODEL_CALL_ID, WIRE_TYPE.LEN, modelCallId)] : []),
    encodeField(FIELD.CV2R_TOOL_INDEX, WIRE_TYPE.VARINT, toolIndex > 0 ? toolIndex : 1)
  );
}

/**
 * Encode MCPParams.Tool nested inside ClientSideToolV2Call
 */
function encodeMcpParamsForCall(toolName, rawArgs, serverName) {
  const tool = concatArrays(
    encodeField(FIELD.MCP_TOOL_NAME, WIRE_TYPE.LEN, toolName),
    encodeField(FIELD.MCP_TOOL_PARAMS, WIRE_TYPE.LEN, rawArgs),
    encodeField(FIELD.MCP_TOOL_SERVER, WIRE_TYPE.LEN, serverName)
  );
  return encodeField(FIELD.MCP_TOOLS_LIST, WIRE_TYPE.LEN, tool);
}

/**
 * Encode ClientSideToolV2Call proto: { tool, mcp_params, call_id, name, raw_args, tool_index, model_call_id }
 * Represents a tool call definition
 */
function encodeClientSideToolV2Call(toolCallId, toolName, selectedTool, serverName, rawArgs, modelCallId, toolIndex = 1) {
  return concatArrays(
    encodeField(FIELD.CV2C_TOOL, WIRE_TYPE.VARINT, CLIENT_SIDE_TOOL_V2_MCP),
    encodeField(FIELD.CV2C_MCP_PARAMS, WIRE_TYPE.LEN, encodeMcpParamsForCall(selectedTool, rawArgs, serverName)),
    encodeField(FIELD.CV2C_CALL_ID, WIRE_TYPE.LEN, toolCallId),
    encodeField(FIELD.CV2C_NAME, WIRE_TYPE.LEN, toolName),
    encodeField(FIELD.CV2C_RAW_ARGS, WIRE_TYPE.LEN, rawArgs),
    encodeField(FIELD.CV2C_TOOL_INDEX, WIRE_TYPE.VARINT, toolIndex > 0 ? toolIndex : 1),
    ...(modelCallId ? [encodeField(FIELD.CV2C_MODEL_CALL_ID, WIRE_TYPE.LEN, modelCallId)] : [])
  );
}

/**
 * Encode ConversationMessage.ToolResult with full structure
 * Matches Cursor proto: tool_call_id, tool_name, tool_index, raw_args, result, tool_call
 */
export function encodeToolResult(toolResult) {
  const originalName = toolResult.tool_name || toolResult.name || "";
  const toolName = formatToolName(originalName);
  const rawArgs = toolResult.raw_args || "{}";
  const resultContent = toolResult.result_content || toolResult.result || "";
  const { toolCallId, modelCallId } = parseToolId(toolResult.tool_call_id || "");
  const toolIndex = toolResult.tool_index || toolResult.index || 1;

  // Parse tool name to extract server and selected tool
  const { serverName, selectedTool } = parseToolName(toolName);

  return concatArrays(
    encodeField(FIELD.TOOL_RESULT_CALL_ID, WIRE_TYPE.LEN, toolCallId),
    encodeField(FIELD.TOOL_RESULT_NAME, WIRE_TYPE.LEN, toolName),
    encodeField(FIELD.TOOL_RESULT_INDEX, WIRE_TYPE.VARINT, toolIndex > 0 ? toolIndex : 1),
    ...(modelCallId ? [encodeField(FIELD.TOOL_RESULT_MODEL_CALL_ID, WIRE_TYPE.LEN, modelCallId)] : []),
    encodeField(FIELD.TOOL_RESULT_RAW_ARGS, WIRE_TYPE.LEN, rawArgs),
    encodeField(FIELD.TOOL_RESULT_RESULT, WIRE_TYPE.LEN,
      encodeClientSideToolV2Result(toolCallId, modelCallId, selectedTool, resultContent, toolIndex)
    ),
    encodeField(FIELD.TOOL_RESULT_TOOL_CALL, WIRE_TYPE.LEN,
      encodeClientSideToolV2Call(toolCallId, toolName, selectedTool, serverName, rawArgs, modelCallId, toolIndex)
    )
  );
}

export function encodeMessage(content, role, messageId, chatModeEnum = null, isLast = false, hasTools = false, toolResults = [], serverBubbleId = null) {
  const hasToolResults = toolResults.length > 0;
  return concatArrays(
    encodeField(FIELD.MSG_CONTENT, WIRE_TYPE.LEN, content),
    encodeField(FIELD.MSG_ROLE, WIRE_TYPE.VARINT, role),
    encodeField(FIELD.MSG_ID, WIRE_TYPE.LEN, messageId),
    // Only include server_bubble_id if explicitly provided (last assistant message only)
    ...(serverBubbleId ? [encodeField(FIELD.MSG_SERVER_BUBBLE_ID, WIRE_TYPE.LEN, serverBubbleId)] : []),
    ...(hasToolResults ? toolResults.map(tr =>
      encodeField(FIELD.MSG_TOOL_RESULTS, WIRE_TYPE.LEN, encodeToolResult(tr))
    ) : []),
    encodeField(FIELD.MSG_IS_AGENTIC, WIRE_TYPE.VARINT, hasTools ? 1 : 0),
    encodeField(FIELD.MSG_UNIFIED_MODE, WIRE_TYPE.VARINT, hasTools ? UNIFIED_MODE.AGENT : UNIFIED_MODE.CHAT),
    ...(isLast && hasTools ? [encodeField(FIELD.MSG_SUPPORTED_TOOLS, WIRE_TYPE.LEN, encodeVarint(1))] : [])
  );
}

export function encodeInstruction(text) {
  return text ? encodeField(FIELD.INSTRUCTION_TEXT, WIRE_TYPE.LEN, text) : new Uint8Array(0);
}

export function encodeModel(modelName) {
  return concatArrays(
    encodeField(FIELD.MODEL_NAME, WIRE_TYPE.LEN, modelName),
    encodeField(FIELD.MODEL_EMPTY, WIRE_TYPE.LEN, new Uint8Array(0))
  );
}

export function encodeCursorSetting() {
  const unknown6 = concatArrays(
    encodeField(FIELD.SETTING6_FIELD_1, WIRE_TYPE.LEN, new Uint8Array(0)),
    encodeField(FIELD.SETTING6_FIELD_2, WIRE_TYPE.LEN, new Uint8Array(0))
  );

  return concatArrays(
    encodeField(FIELD.SETTING_PATH, WIRE_TYPE.LEN, "cursor\\aisettings"),
    encodeField(FIELD.SETTING_UNKNOWN_3, WIRE_TYPE.LEN, new Uint8Array(0)),
    encodeField(FIELD.SETTING_UNKNOWN_6, WIRE_TYPE.LEN, unknown6),
    encodeField(FIELD.SETTING_UNKNOWN_8, WIRE_TYPE.VARINT, 1),
    encodeField(FIELD.SETTING_UNKNOWN_9, WIRE_TYPE.VARINT, 1)
  );
}

export function encodeMetadata() {
  return concatArrays(
    encodeField(FIELD.META_PLATFORM, WIRE_TYPE.LEN, process.platform || "linux"),
    encodeField(FIELD.META_ARCH, WIRE_TYPE.LEN, process.arch || "x64"),
    encodeField(FIELD.META_VERSION, WIRE_TYPE.LEN, process.version || "v20.0.0"),
    encodeField(FIELD.META_CWD, WIRE_TYPE.LEN, process.cwd?.() || "/"),
    encodeField(FIELD.META_TIMESTAMP, WIRE_TYPE.LEN, new Date().toISOString())
  );
}

export function encodeMessageId(messageId, role, summaryId = null) {
  return concatArrays(
    encodeField(FIELD.MSGID_ID, WIRE_TYPE.LEN, messageId),
    ...(summaryId ? [encodeField(FIELD.MSGID_SUMMARY, WIRE_TYPE.LEN, summaryId)] : []),
    encodeField(FIELD.MSGID_ROLE, WIRE_TYPE.VARINT, role)
  );
}

export function encodeMcpTool(tool) {
  const toolName = tool.function?.name || tool.name || "";
  const toolDesc = tool.function?.description || tool.description || "";
  const inputSchema = tool.function?.parameters || tool.input_schema || {};

  return concatArrays(
    ...(toolName ? [encodeField(FIELD.MCP_TOOL_NAME, WIRE_TYPE.LEN, toolName)] : []),
    ...(toolDesc ? [encodeField(FIELD.MCP_TOOL_DESC, WIRE_TYPE.LEN, toolDesc)] : []),
    ...(Object.keys(inputSchema).length > 0 ? [encodeField(FIELD.MCP_TOOL_PARAMS, WIRE_TYPE.LEN, JSON.stringify(inputSchema))] : []),
    encodeField(FIELD.MCP_TOOL_SERVER, WIRE_TYPE.LEN, "custom")
  );
}

// ==================== REQUEST BUILDING ====================

export function encodeRequest(messages, modelName, tools = [], reasoningEffort = null, forceAgentMode = false) {
  const hasTools = tools?.length > 0;
  const isAgentic = hasTools || forceAgentMode;
  const formattedMessages = [];
  const messageIds = [];
  const normalizedMessages = [];

  // Guardrail: split mixed assistant payload into separate assistant messages
  // This prevents protobuf encoding errors when tool calls and results are in same message
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const hasToolCalls = Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0;
    const hasToolResults = Array.isArray(msg?.tool_results) && msg.tool_results.length > 0;

    if (msg?.role === "assistant" && hasToolCalls && hasToolResults) {
      log(
        "ENCODE",
        `normalizing mixed assistant tool payload at msg[${i}] (calls=${msg.tool_calls.length}, results=${msg.tool_results.length})`
      );

      // Keep assistant tool call message without embedded results
      normalizedMessages.push({
        ...msg,
        tool_results: []
      });

      // Avoid inserting duplicate assistant tool-result message if next one already matches
      const nextMsg = messages[i + 1];
      const nextHasToolResults =
        nextMsg?.role === "assistant" &&
        Array.isArray(nextMsg?.tool_results) &&
        nextMsg.tool_results.length > 0;
      const currentIds = new Set(
        msg.tool_results.map(tr => tr?.tool_call_id).filter(id => typeof id === "string")
      );
      const nextIds = new Set(
        (nextMsg?.tool_results || [])
          .map(tr => tr?.tool_call_id)
          .filter(id => typeof id === "string")
      );
      let sameIds = currentIds.size > 0 && currentIds.size === nextIds.size;
      if (sameIds) {
        for (const id of currentIds) {
          if (!nextIds.has(id)) {
            sameIds = false;
            break;
          }
        }
      }

      if (!(nextHasToolResults && sameIds)) {
        normalizedMessages.push({
          role: "assistant",
          content: "",
          tool_results: msg.tool_results
        });
      }

      continue;
    }

    normalizedMessages.push(msg);
  }

  // Prepare messages
  for (let i = 0; i < normalizedMessages.length; i++) {
    const msg = normalizedMessages[i];
    const role = msg.role === "user" ? ROLE.USER : ROLE.ASSISTANT;
    const msgId = uuidv4();
    const isLast = i === normalizedMessages.length - 1;

    formattedMessages.push({
      content: msg.content,
      role,
      messageId: msgId,
      isLast,
      hasTools,
      toolResults: msg.tool_results || []
    });

    messageIds.push({ messageId: msgId, role });
  }

  // Map reasoning effort to thinking level
  let thinkingLevel = THINKING_LEVEL.UNSPECIFIED;
  if (reasoningEffort === "medium") thinkingLevel = THINKING_LEVEL.MEDIUM;
  else if (reasoningEffort === "high") thinkingLevel = THINKING_LEVEL.HIGH;

  // Build request
  return concatArrays(
    // Messages
    ...formattedMessages.map(fm => 
      encodeField(FIELD.MESSAGES, WIRE_TYPE.LEN, 
        encodeMessage(fm.content, fm.role, fm.messageId, null, fm.isLast, fm.hasTools, fm.toolResults)
      )
    ),
    
    // Static fields
    encodeField(FIELD.UNKNOWN_2, WIRE_TYPE.VARINT, 1),
    encodeField(FIELD.INSTRUCTION, WIRE_TYPE.LEN, encodeInstruction("")),
    encodeField(FIELD.UNKNOWN_4, WIRE_TYPE.VARINT, 1),
    encodeField(FIELD.MODEL, WIRE_TYPE.LEN, encodeModel(modelName)),
    encodeField(FIELD.WEB_TOOL, WIRE_TYPE.LEN, ""),
    encodeField(FIELD.UNKNOWN_13, WIRE_TYPE.VARINT, 1),
    encodeField(FIELD.CURSOR_SETTING, WIRE_TYPE.LEN, encodeCursorSetting()),
    encodeField(FIELD.UNKNOWN_19, WIRE_TYPE.VARINT, 1),
    encodeField(FIELD.CONVERSATION_ID, WIRE_TYPE.LEN, uuidv4()),
    encodeField(FIELD.METADATA, WIRE_TYPE.LEN, encodeMetadata()),

    // Tool-related fields
    encodeField(FIELD.IS_AGENTIC, WIRE_TYPE.VARINT, isAgentic ? 1 : 0),
    ...(isAgentic ? [encodeField(FIELD.SUPPORTED_TOOLS, WIRE_TYPE.LEN, encodeVarint(1))] : []),
    
    // Message IDs
    ...messageIds.map(mid => 
      encodeField(FIELD.MESSAGE_IDS, WIRE_TYPE.LEN, encodeMessageId(mid.messageId, mid.role))
    ),

    // MCP Tools
    ...(tools?.length > 0 ? tools.map(tool => 
      encodeField(FIELD.MCP_TOOLS, WIRE_TYPE.LEN, encodeMcpTool(tool))
    ) : []),

    // Mode fields
    encodeField(FIELD.LARGE_CONTEXT, WIRE_TYPE.VARINT, 0),
    encodeField(FIELD.UNKNOWN_38, WIRE_TYPE.VARINT, 0),
    encodeField(FIELD.UNIFIED_MODE, WIRE_TYPE.VARINT, isAgentic ? UNIFIED_MODE.AGENT : UNIFIED_MODE.CHAT),
    encodeField(FIELD.UNKNOWN_47, WIRE_TYPE.LEN, ""),
    encodeField(FIELD.SHOULD_DISABLE_TOOLS, WIRE_TYPE.VARINT, isAgentic ? 0 : 1),
    encodeField(FIELD.THINKING_LEVEL, WIRE_TYPE.VARINT, thinkingLevel),
    encodeField(FIELD.UNKNOWN_51, WIRE_TYPE.VARINT, 0),
    encodeField(FIELD.UNKNOWN_53, WIRE_TYPE.VARINT, 1),
    encodeField(FIELD.UNIFIED_MODE_NAME, WIRE_TYPE.LEN, isAgentic ? "Agent" : "Ask")
  );
}

export function buildChatRequest(messages, modelName, tools = [], reasoningEffort = null, forceAgentMode = false) {
  return encodeField(FIELD.REQUEST, WIRE_TYPE.LEN, encodeRequest(messages, modelName, tools, reasoningEffort, forceAgentMode));
}

/**
 * Encode a tool result as ClientSideToolV2Result (field 2 of StreamUnifiedChatRequestWithTools)
 * This is sent as a SEPARATE request frame, not inside conversation messages.
 * Proto: StreamUnifiedChatRequestWithTools.client_side_tool_v2_result = 2
 */
export function buildToolResultRequest(toolResult) {
  const { toolCallId, modelCallId } = parseToolId(toolResult.tool_call_id || "");
  const rawName = toolResult.tool_name || "";
  const resultContent = toolResult.result_content || "";

  // selected_tool = raw tool name (e.g. "Write", "Read") per cursor-api Rust source:
  // McpResult { selected_tool: tool_name, result } where tool_name is the mcpParams.tools[0].name
  // which is the name AFTER server prefix stripping (e.g. "custom_Write" -> name = "Write")
  // Actually cursor-api uses: name = tool_name.slice_unchecked(d+1..) → raw name without "custom_"
  // So selected_tool = raw tool name without any prefix
  const selectedTool = rawName.startsWith("mcp_custom_")
    ? rawName.slice("mcp_custom_".length)
    : rawName.startsWith("mcp_")
    ? rawName.slice(4)
    : rawName;

  // ClientSideToolV2Result per proto:
  //   field 1 (tool): varint = 19 (MCP)
  //   field 28 (mcp_result): LEN { field 1: selected_tool, field 2: result }
  //   field 35 (tool_call_id): string
  //   field 48 (model_call_id): string (optional)
  //   NO tool_index (None in Rust source: encode_tool_result sets tool_index: None)
  const cv2Result = concatArrays(
    encodeField(FIELD.CV2R_TOOL, WIRE_TYPE.VARINT, CLIENT_SIDE_TOOL_V2_MCP),
    encodeField(FIELD.CV2R_MCP_RESULT, WIRE_TYPE.LEN, encodeMcpResult(selectedTool, resultContent)),
    encodeField(FIELD.CV2R_CALL_ID, WIRE_TYPE.LEN, toolCallId),
    ...(modelCallId ? [encodeField(FIELD.CV2R_MODEL_CALL_ID, WIRE_TYPE.LEN, modelCallId)] : [])
    // tool_index intentionally omitted (None per Rust source)
  );

  // StreamUnifiedChatRequestWithTools: field 2 = client_side_tool_v2_result
  return encodeField(2, WIRE_TYPE.LEN, cv2Result);
}

export function wrapConnectRPCFrame(payload, compress = false) {
  let finalPayload = payload;
  let flags = 0x00;

  if (compress) {
    finalPayload = new Uint8Array(zlib.gzipSync(Buffer.from(payload)));
    flags = 0x01;
  }

  const frame = new Uint8Array(5 + finalPayload.length);
  frame[0] = flags;
  frame[1] = (finalPayload.length >> 24) & 0xFF;
  frame[2] = (finalPayload.length >> 16) & 0xFF;
  frame[3] = (finalPayload.length >> 8) & 0xFF;
  frame[4] = finalPayload.length & 0xFF;
  frame.set(finalPayload, 5);

  return frame;
}

export function generateCursorBody(messages, modelName, tools = [], reasoningEffort = null, forceAgentMode = false) {
  log("BODY", `Generating: ${messages.length} msgs, model=${modelName}, tools=${tools.length}, reasoning=${reasoningEffort || "none"}, forceAgentMode=${forceAgentMode}`);
  
  const protobuf = buildChatRequest(messages, modelName, tools, reasoningEffort, forceAgentMode);
  const framed = wrapConnectRPCFrame(protobuf, false); // Cursor doesn't support compressed requests
  
  log("BODY", `Protobuf=${protobuf.length}B, Framed=${framed.length}B`);
  return framed;
}

/**
 * Generate a framed tool result body to send as a separate request frame.
 * Uses field 2 (client_side_tool_v2_result) of StreamUnifiedChatRequestWithTools.
 */
export function generateToolResultBody(toolResult) {
  const protobuf = buildToolResultRequest(toolResult);
  return wrapConnectRPCFrame(protobuf, false);
}

// ==================== PRIMITIVE DECODING ====================

export function cursorProtocolError(message) {
  return Object.assign(new Error(`Cursor protocol error: ${message}`), { code: "protocol_error" });
}

// Raw HTTP/2 bodies have not gone through Fetch's content decoding. A
// parseable prefix cannot stand in for the advertised Connect representation.
export function completeCursorBody(headers, bytes) {
  const declared = headers["content-length"];
  return headers["content-range"] == null &&
    (declared == null || /^\d+$/.test(declared) && Number(declared) === bytes);
}

export function decodeVarint(buffer, offset) {
  let value = 0;
  let factor = 1;
  for (let i = 0; i < 10; i++) {
    const byte = buffer[offset + i];
    if (byte === undefined) throw cursorProtocolError("truncated protobuf varint");
    if (i === 9 && byte > 1) throw cursorProtocolError("invalid protobuf varint");
    // Tags, lengths and ordinary counters take the Number fast path. Do not
    // truncate an opaque uint64 to 32 bits or reinterpret it as a short length.
    if (i < 7) value += (byte & 127) * factor;
    else value = BigInt(value) | (BigInt(byte & 127) << BigInt(7 * i));
    if (!(byte & 128)) {
      if (typeof value === "bigint" && value <= Number.MAX_SAFE_INTEGER) value = Number(value);
      return [value, offset + i + 1];
    }
    factor *= 128;
  }
  throw cursorProtocolError("invalid protobuf varint");
}

export function decodeField(buffer, offset) {
  if (offset >= buffer.length) return [null, null, null, offset];
  const [tag, start] = decodeVarint(buffer, offset);
  if (tag < 8 || tag > 0xffffffff) throw cursorProtocolError("invalid protobuf field number");
  const field = tag >>> 3;
  const wire = tag & 7;
  if (wire === WIRE_TYPE.VARINT) {
    const [value, end] = decodeVarint(buffer, start);
    return [field, wire, value, end];
  }
  let pos = start;
  let size;
  if (wire === WIRE_TYPE.LEN) [size, pos] = decodeVarint(buffer, start);
  else if (wire === WIRE_TYPE.FIXED64) size = 8;
  else if (wire === WIRE_TYPE.FIXED32) size = 4;
  else throw cursorProtocolError("unsupported protobuf wire type");
  if (typeof size !== "number" || size > buffer.length - pos) throw cursorProtocolError("truncated protobuf field");
  return [field, wire, buffer.subarray(pos, pos + size), pos + size];
}

export function decodeMessage(data) {
  const fields = new Map();
  let pos = 0;
  let count = 0;
  while (pos < data.length) {
    if (++count > CURSOR_CONNECT_LIMITS.fieldsPerMessage) throw cursorProtocolError("protobuf field limit exceeded");
    const [fieldNum, wireType, value, newPos] = decodeField(data, pos);
    let entries = fields.get(fieldNum);
    if (!entries) fields.set(fieldNum, entries = []);
    entries.push({ wireType, value });
    pos = newPos;
  }
  return fields;
}

// Read a singular field only where its type is known. In particular, never
// try to decode an arbitrary unknown bytes field as JSON, text, or a tool.
export function cursorField(fields, number, wire = WIRE_TYPE.LEN) {
  const values = fields.get(number);
  if (!values) return undefined;
  if (values.length !== 1 || values[0].wireType !== wire) throw cursorProtocolError("invalid protobuf field");
  return values[0].value;
}

export function cursorString(fields, number) {
  const value = cursorField(fields, number);
  if (!value) return "";
  try {
    return textDecoder.decode(value);
  } catch {
    throw cursorProtocolError("invalid protobuf UTF-8");
  }
}

// ==================== RESPONSE PARSING ====================

// https://connectrpc.com/docs/protocol/#streaming-request
const HEADER_BYTES = 5;

function frameLength(buffer, gzip) {
  const flags = buffer[0];
  if ((flags & 1) && !gzip) throw cursorProtocolError("unexpected compressed envelope");
  if (flags & ~3) throw cursorProtocolError("unsupported envelope flags");
  const length = new DataView(buffer.buffer, buffer.byteOffset, HEADER_BYTES).getUint32(1);
  const limit = flags & 2 ? CURSOR_CONNECT_LIMITS.terminalBytes : CURSOR_CONNECT_LIMITS.frameBytes;
  if (length > limit) throw cursorProtocolError("Connect frame exceeds size limit");
  return length;
}

export function parseConnectRPCFrame(buffer, gzip = true) {
  if (buffer.length < HEADER_BYTES) return null;
  const flags = buffer[0];
  const length = frameLength(buffer, gzip);
  const consumed = HEADER_BYTES + length;
  if (buffer.length < consumed) return null;
  let payload = buffer.subarray(HEADER_BYTES, consumed);
  if (flags & 1) {
    const maxOutputLength = flags & 2 ? CURSOR_CONNECT_LIMITS.terminalBytes : CURSOR_CONNECT_LIMITS.frameBytes;
    try {
      payload = zlib.gunzipSync(payload, { maxOutputLength });
    } catch {
      throw cursorProtocolError("invalid or oversized gzip frame");
    }
  }
  return { flags, length, payload, consumed };
}

// Keep at most one incomplete envelope. Contiguous frames need no copy, and
// even a byte-at-a-time payload is copied once rather than on every read.
export class CursorFrameReader {
  pending = null;
  used = 0;

  constructor(gzip = true) {
    this.gzip = gzip;
  }

  *feed(bytes) {
    let offset = 0;
    while (offset < bytes.length) {
      if (!this.pending) {
        const tail = bytes.subarray(offset);
        const frame = parseConnectRPCFrame(tail, this.gzip);
        if (frame) {
          offset += frame.consumed;
          yield frame;
          continue;
        }
        this.pending = Buffer.allocUnsafe(HEADER_BYTES + (tail.length < HEADER_BYTES ? 0 : frameLength(tail, this.gzip)));
      }
      const count = Math.min(this.pending.length - this.used, bytes.length - offset);
      this.pending.set(bytes.subarray(offset, offset + count), this.used);
      this.used += count;
      offset += count;
      if (this.used !== this.pending.length) break;
      if (this.used === HEADER_BYTES) {
        const size = frameLength(this.pending, this.gzip);
        if (size) {
          const next = Buffer.allocUnsafe(HEADER_BYTES + size);
          next.set(this.pending);
          this.pending = next;
          continue;
        }
      }
      const frame = parseConnectRPCFrame(this.pending, this.gzip);
      this.used = 0;
      this.pending = null;
      yield frame;
    }
  }
}

function extractToolCall(data) {
  const fields = decodeMessage(data);
  const { toolCallId: id } = parseToolId(cursorString(fields, FIELD.TOOL_ID));
  let name = cursorString(fields, FIELD.TOOL_NAME);
  let args = cursorString(fields, FIELD.TOOL_RAW_ARGS);
  if (fields.has(FIELD.TOOL_MCP_PARAMS)) {
    const params = decodeMessage(cursorField(fields, FIELD.TOOL_MCP_PARAMS));
    if (params.has(FIELD.MCP_TOOLS_LIST)) {
      const tool = decodeMessage(cursorField(params, FIELD.MCP_TOOLS_LIST));
      name = cursorString(tool, FIELD.MCP_NESTED_NAME) || name;
      args = cursorString(tool, FIELD.MCP_NESTED_PARAMS) || args;
    }
  }
  if (!id.trim()) throw cursorProtocolError("missing tool-call ID");
  return {
    id, type: OPENAI_BLOCK.FUNCTION, function: { name, arguments: args },
    isLast: cursorField(fields, FIELD.TOOL_IS_LAST, WIRE_TYPE.VARINT) === 1,
  };
}

export function extractTextFromResponse(payload) {
  const fields = decodeMessage(payload);
  const toolCall = fields.has(FIELD.TOOL_CALL) ? extractToolCall(cursorField(fields, FIELD.TOOL_CALL)) : null;
  let text = null;
  let thinking = null;
  if (fields.has(FIELD.RESPONSE)) {
    const response = decodeMessage(cursorField(fields, FIELD.RESPONSE));
    text = cursorString(response, FIELD.RESPONSE_TEXT);
    if (response.has(FIELD.THINKING)) {
      thinking = cursorString(decodeMessage(cursorField(response, FIELD.THINKING)), FIELD.THINKING_TEXT);
    }
  }
  return { text, thinking, toolCall, error: null };
}

// ==================== AGENT SERVICE (agent.v1) — MCP TOOL PROTOCOL ====================
// Wire format verified against Cursor's agent.proto. Used by the AgentService
// RunRequest path (executors/cursor.js) to advertise MCP tools and to
// decode/answer server-initiated tool calls.

export const AGENT_TOOL_PROVIDER = "kitsunerouter";

function unsupportedParameter(param) {
  throw Object.assign(new Error(`This destination does not support ${param}; omit it or select a destination with a verified native mapping.`), {
    code: "unsupported_parameter", param,
  });
}

export function validateAgentRequestControls(body, model = body?.model) {
  if (parseSuffix(model).override) unsupportedParameter("model");
  if (body?.output_config?.effort != null) unsupportedParameter("output_config.effort");
  if (body?.enable_thinking != null) unsupportedParameter("enable_thinking");
  if (body?.thinking_budget != null) unsupportedParameter("thinking_budget");
  if (body?.budget_tokens != null) unsupportedParameter("budget_tokens");
  if (body?.function_call != null) unsupportedParameter("function_call");
  if (body?.functions?.length) unsupportedParameter("functions");
  const unsupported = CURSOR_UNSUPPORTED_GENERATION_PARAMS.find((param) => body?.[param] != null);
  if (unsupported) unsupportedParameter(unsupported);
  if (body?.tool_choice != null && !["auto", "none"].includes(body.tool_choice)) unsupportedParameter("tool_choice");
  if (body?.response_format != null && body.response_format.type !== OPENAI_BLOCK.TEXT) unsupportedParameter("response_format");
  if (body?.text?.format != null && body.text.format.type !== OPENAI_BLOCK.TEXT) unsupportedParameter("text.format");
  if (body?.tool_choice === "none" || body?.tools == null) return;
  if (!Array.isArray(body.tools) || body.tools.length > CURSOR_CONNECT_LIMITS.toolCalls) unsupportedParameter("tools");
  if (body.tools.length && body.parallel_tool_calls === false) unsupportedParameter("parallel_tool_calls");
  const names = new Set();
  for (const [index, tool] of body.tools.entries()) {
    const fn = tool?.function ?? tool;
    if (tool?.type != null && tool.type !== OPENAI_BLOCK.FUNCTION) unsupportedParameter(`tools.${index}.type`);
    if (fn?.strict === true) unsupportedParameter(`tools.${index}.${tool.function ? "function." : ""}strict`);
    if (typeof fn?.name !== "string" || !fn.name.trim() || !fn.name.isWellFormed() || names.has(fn.name)) unsupportedParameter(`tools.${index}`);
    names.add(fn.name);
  }
}

// Cursor CLI 2026.10.16-e3cb207, dist-package/index.js generated agent.v1
// descriptors. Current SelectedImage.data is bytes; history image.data is a
// string in the image oneof, never a text content item.
function cursorImageSource(part) {
  const media = normalizeMediaPart(part);
  if (media?.type !== OPENAI_BLOCK.IMAGE_URL) return null;
  const image = parseDataUri(media.image_url.url);
  if (!image || !image.mimeType.toLowerCase().startsWith("image/")) {
    throw new Error("Cursor images must be resolved to inline image data before protobuf encoding");
  }
  return image;
}

export function encodeAgentSelectedContext(content) {
  if (!Array.isArray(content)) return null;
  const images = [];
  for (const part of content) {
    const image = cursorImageSource(part);
    if (!image) continue;
    images.push(encodeField(1, WIRE_TYPE.LEN, concatArrays(
      encodeField(2, WIRE_TYPE.LEN, uuidv4()),
      encodeField(7, WIRE_TYPE.LEN, image.mimeType),
      encodeField(8, WIRE_TYPE.LEN, Buffer.from(image.base64, "base64")),
    )));
  }
  return images.length ? Buffer.concat(images) : null;
}

function historyCall(id, name, args) {
  const value = args == null || args === "" ? {} : args;
  let input = value;
  if (typeof input === "string") {
    try { input = JSON.parse(input); } catch { unsupportedParameter("messages"); }
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) unsupportedParameter("messages");
  return encodeField(4, WIRE_TYPE.LEN, concatArrays(
    encodeField(1, WIRE_TYPE.LEN, id),
    encodeField(2, WIRE_TYPE.LEN, name),
    encodeField(3, WIRE_TYPE.LEN, typeof value === "string" ? value : JSON.stringify(value)),
  ));
}

export function cursorToolResultError(result, param) {
  if (result.is_error != null && typeof result.is_error !== "boolean") unsupportedParameter(`${param}.is_error`);
  if (["running", "in_progress", "queued"].includes(result.status)) unsupportedParameter(`${param}.status`);
  return result.is_error === true || ["error", "failed", "incomplete"].includes(result.status);
}

function encodeAgentHistoryContent(content, assistant) {
  const parts = typeof content === "string" ? [{ type: OPENAI_BLOCK.TEXT, text: content }] : Array.isArray(content) ? content : [];
  if (parts.length > CURSOR_CONNECT_LIMITS.fieldsPerMessage) unsupportedParameter("messages");
  const encoded = [];
  for (const part of parts) {
    if (part?.type === OPENAI_BLOCK.TEXT && typeof part.text === "string") {
      encoded.push(encodeField(1, WIRE_TYPE.LEN, encodeField(1, WIRE_TYPE.LEN, part.text)));
      continue;
    }
    if (assistant && part?.type === CLAUDE_BLOCK.TOOL_USE) {
      encoded.push(historyCall(part.id, part.name, part.input));
      continue;
    }
    if (assistant && part?.type === CLAUDE_BLOCK.THINKING) {
      encoded.push(encodeField(2, WIRE_TYPE.LEN, concatArrays(
        encodeField(1, WIRE_TYPE.LEN, part.thinking || ""),
        ...(part.signature ? [encodeField(2, WIRE_TYPE.LEN, part.signature)] : []),
      )));
      continue;
    }
    if (assistant && part?.type === CLAUDE_BLOCK.REDACTED_THINKING) {
      encoded.push(encodeField(3, WIRE_TYPE.LEN, encodeField(1, WIRE_TYPE.LEN, part.data || "")));
      continue;
    }
    const image = cursorImageSource(part);
    if (image) {
      if (assistant) throw new Error("Cursor assistant history does not accept image content");
      encoded.push(encodeField(2, WIRE_TYPE.LEN, concatArrays(
        encodeField(1, WIRE_TYPE.LEN, image.base64),
        encodeField(2, WIRE_TYPE.LEN, image.mimeType),
      )));
    }
  }
  return encoded;
}

export function encodeAgentHistoryMessage(message, toolNames = new Map()) {
  const assistant = message.role === MESSAGE_ROLE.ASSISTANT;
  const content = encodeAgentHistoryContent(message.content, assistant);
  if (assistant) {
    if (typeof message.reasoning_content === "string" && message.reasoning_content) {
      content.unshift(encodeField(2, WIRE_TYPE.LEN, encodeField(1, WIRE_TYPE.LEN, message.reasoning_content)));
    }
    for (const call of message.tool_calls || []) {
      content.push(historyCall(call.id, call.function?.name, call.function?.arguments));
    }
  }
  if (message.role === MESSAGE_ROLE.TOOL) {
    const name = toolNames.get(message.tool_call_id);
    if (name && message.name && name !== message.name) unsupportedParameter("messages");
    const failed = cursorToolResultError(message, "messages");
    const fields = [
      encodeField(1, WIRE_TYPE.LEN, message.tool_call_id),
      encodeField(2, WIRE_TYPE.LEN, name || message.name || ""),
    ];
    for (const item of content) fields.push(encodeField(3, WIRE_TYPE.LEN, item));
    if (message.is_error !== undefined || failed) fields.push(encodeField(4, WIRE_TYPE.VARINT, failed ? 1 : 0));
    if (fields.length > CURSOR_CONNECT_LIMITS.fieldsPerMessage) unsupportedParameter("messages");
    return encodeField(3, WIRE_TYPE.LEN, Buffer.concat(fields));
  }
  if (content.length > CURSOR_CONNECT_LIMITS.fieldsPerMessage) unsupportedParameter("messages");
  return encodeField(assistant ? 2 : 1, WIRE_TYPE.LEN, Buffer.concat(content.map(item => encodeField(1, WIRE_TYPE.LEN, item))));
}

function encodeFixed64Double(value) {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, value, true);
  return new Uint8Array(buf);
}

function decodeFixed64Double(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(0, true);
}

// google.protobuf.Value — oneof kind:
//   null_value=1 (enum 0) | number_value=2 (double) | string_value=3 |
//   bool_value=4 | struct_value=5 (Struct{map<string,Value> fields=1}) |
//   list_value=6 (ListValue{repeated Value values=1})
// Share one byte/node budget across all tool declarations. Reserve each
// length prefix, then fill it after its children: a large enum or description
// is never re-copied through every enclosing schema level.
class McpEncoder {
  parts = [];
  size = 0;
  remaining = CURSOR_CONNECT_LIMITS.valueNodes;

  add(bytes, index = this.parts.length) {
    this.size += bytes.length;
    if (this.size > CURSOR_CONNECT_LIMITS.toolBytes) unsupportedParameter("tools");
    this.parts[index] = bytes;
  }

  message(field, write) {
    const index = this.parts.length;
    const start = this.size;
    this.parts.push(null);
    write();
    this.add(concatArrays(encodeVarint((field << 3) | WIRE_TYPE.LEN), encodeVarint(this.size - start)), index);
  }

  string(field, value) {
    if (typeof value !== "string" || !value.isWellFormed() ||
        Buffer.byteLength(value) > CURSOR_CONNECT_LIMITS.toolBytes - this.size) unsupportedParameter("tools");
    this.message(field, () => this.add(Buffer.from(value)));
  }

  value(value, depth = 0) {
    if (--this.remaining < 0 || depth > CURSOR_CONNECT_LIMITS.valueDepth) unsupportedParameter("tools");
    if (value === null || value === undefined) return this.add(encodeField(1, WIRE_TYPE.VARINT, 0));
    if (typeof value === "number") {
      if (!Number.isFinite(value)) unsupportedParameter("tools");
      return this.add(concatArrays(encodeVarint((2 << 3) | WIRE_TYPE.FIXED64), encodeFixed64Double(value)));
    }
    if (typeof value === "boolean") return this.add(encodeField(4, WIRE_TYPE.VARINT, value ? 1 : 0));
    if (typeof value === "string") return this.string(3, value);
    if (Array.isArray(value)) {
      if (value.length > this.remaining) unsupportedParameter("tools");
      return this.message(6, () => {
        for (const item of value) this.message(1, () => this.value(item, depth + 1));
      });
    }
    if (typeof value !== "object") unsupportedParameter("tools");
    this.message(5, () => {
      for (const key in value) if (Object.hasOwn(value, key)) {
        this.message(1, () => {
          this.string(1, key);
          this.message(2, () => this.value(value[key], depth + 1));
        });
      }
    });
  }

  definition(tool) {
    const fn = tool?.function ?? tool;
    this.string(1, fn?.name);
    if (fn.description != null) this.string(2, fn.description);
    this.message(3, () => this.value(fn.parameters ?? fn.inputSchema ?? fn.input_schema ?? {}));
    this.string(4, AGENT_TOOL_PROVIDER);
    this.string(5, fn.name);
  }

  finish() { return Buffer.concat(this.parts, this.size); }
}

export function encodeAgentValue(value, depth = 0) {
  const writer = new McpEncoder();
  writer.value(value, depth);
  return writer.finish();
}

function decodeValueMap(entries, depth, budget) {
  const out = Object.create(null);
  for (const entry of entries || []) {
    if (entry.wireType !== WIRE_TYPE.LEN) throw cursorProtocolError("invalid MCP map entry");
    const fields = decodeMessage(entry.value);
    const key = cursorString(fields, 1);
    if (Object.hasOwn(out, key)) throw cursorProtocolError("duplicate MCP map key");
    out[key] = decodeAgentValue(cursorField(fields, 2), depth, budget);
  }
  return out;
}

export function decodeAgentValue(data, depth = 0, budget = { remaining: CURSOR_CONNECT_LIMITS.valueNodes }) {
  if (--budget.remaining < 0) throw cursorProtocolError("MCP value limit exceeded");
  if (!data?.length || depth > CURSOR_CONNECT_LIMITS.valueDepth) throw cursorProtocolError("missing or too deeply nested MCP value");
  const msg = decodeMessage(data);
  let kind;
  for (const field of msg.keys()) {
    if (field > 6) continue;
    if (kind) throw cursorProtocolError("ambiguous MCP value");
    kind = field;
  }
  switch (kind) {
    case 1:
      if (cursorField(msg, 1, WIRE_TYPE.VARINT) === 0) return null;
      break;
    case 2: {
      const number = decodeFixed64Double(cursorField(msg, 2, WIRE_TYPE.FIXED64));
      if (Number.isFinite(number)) return number;
      break;
    }
    case 3: return cursorString(msg, 3);
    case 4: {
      const value = cursorField(msg, 4, WIRE_TYPE.VARINT);
      if (value === 0 || value === 1) return value === 1;
      break;
    }
    case 5: return decodeValueMap(decodeMessage(cursorField(msg, 5)).get(1), depth + 1, budget);
    case 6: {
      const items = decodeMessage(cursorField(msg, 6)).get(1) || [];
      return items.map((item) => {
        if (item.wireType !== WIRE_TYPE.LEN) throw cursorProtocolError("invalid MCP list entry");
        return decodeAgentValue(item.value, depth + 1, budget);
      });
    }
  }
  throw cursorProtocolError("invalid MCP value");
}

// McpToolDefinition: name=1, description=2, input_schema(Value)=3,
// provider=4, tool_name=5. Accepts the OpenAI tool shape ({function:{...}})
// and a flat shape ({name, description, inputSchema}).
export function encodeMcpToolDefinition(tool) {
  const writer = new McpEncoder();
  writer.definition(tool);
  return writer.finish();
}

// RunRequest.mcp_tools carries repeated McpToolDefinition on field 1.
export function encodeMcpTools(tools = []) {
  if (!Array.isArray(tools) || !tools.length) return new Uint8Array(0);
  if (tools.length > CURSOR_CONNECT_LIMITS.toolCalls) unsupportedParameter("tools");
  const writer = new McpEncoder();
  for (const tool of tools) writer.message(1, () => writer.definition(tool));
  return writer.finish();
}

// McpArgs: name=1, args(map<string,Value>)=2, tool_call_id=3, tool_name=5.
export function decodeMcpArgs(data) {
  const fields = decodeMessage(data);
  return {
    name: cursorString(fields, 1),
    toolName: cursorString(fields, 5),
    toolCallId: cursorString(fields, 3),
    providerIdentifier: fields.has(4) ? cursorString(fields, 4) : undefined,
    args: decodeValueMap(fields.get(2), 0, { remaining: CURSOR_CONNECT_LIMITS.valueNodes }),
  };
}

// ContentItem oneof: text=1 (TextContent.text=1) | image=2 (ImageContent.data=1, mime_type=2).
// McpSuccess: content(repeated)=1, is_error(varint)=2. McpResult oneof: success=1.
export function encodeMcpResultSuccess({ textItems = [], imageItems = [], isError = false } = {}) {
  const items = [];
  for (const text of textItems) {
    items.push(encodeField(1, WIRE_TYPE.LEN, encodeField(1, WIRE_TYPE.LEN, String(text))));
  }
  for (const image of imageItems) {
    items.push(encodeField(2, WIRE_TYPE.LEN, concatArrays(
      encodeField(1, WIRE_TYPE.LEN, image.data),
      encodeField(2, WIRE_TYPE.LEN, String(image.mimeType)),
    )));
  }
  const success = concatArrays(
    ...items.map((item) => encodeField(1, WIRE_TYPE.LEN, item)),
    encodeField(2, WIRE_TYPE.VARINT, isError ? 1 : 0),
  );
  return encodeField(1, WIRE_TYPE.LEN, success);
}

// McpResult oneof error=2 → ErrorResult.message=1.
export function encodeMcpResultError(message) {
  return encodeField(2, WIRE_TYPE.LEN, encodeField(1, WIRE_TYPE.LEN, String(message)));
}

// McpResult oneof tool_not_found=5 → ToolNotFoundResult.tool_name=1.
export function encodeMcpResultToolNotFound(toolName) {
  return encodeField(5, WIRE_TYPE.LEN, encodeField(1, WIRE_TYPE.LEN, String(toolName)));
}

// ==================== EXPORTS ====================

export default {
  encodeVarint,
  encodeField,
  encodeMessage,
  buildChatRequest,
  wrapConnectRPCFrame,
  generateCursorBody,
  decodeVarint,
  decodeField,
  decodeMessage,
  parseConnectRPCFrame,
  extractTextFromResponse
};
