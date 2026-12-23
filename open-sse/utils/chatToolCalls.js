import { CLAUDE_STOP, OPENAI_FINISH, RESPONSES_ITEM, RESPONSES_TOOL } from "../translator/schema/index.js";
import { SSE_LIMITS } from "./sse.js";

const successfulNativeStops = new Set([
  OPENAI_FINISH.STOP, OPENAI_FINISH.TOOL_CALLS, CLAUDE_STOP.END_TURN, CLAUDE_STOP.TOOL_USE,
]);

// A compatible gateway can report "stop" while its native reason still says
// the turn was cut short. Never infer tool execution across that boundary.
export function blocksChatToolFinish(choice) {
  const message = choice.delta || choice.message;
  const native = choice.native_finish_reason;
  return Boolean(choice.error || message?.error || message?.refusal || message?.function_call ||
    (Array.isArray(message?.content) && message.content.some(part => part?.type === RESPONSES_ITEM.REFUSAL)) ||
    (native && (typeof native !== "string" || !successfulNativeStops.has(native.toLowerCase()))));
}

export function parseChatToolInput(value) {
  if (typeof value === "string") {
    if (!value) return null;
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

const identified = value => typeof value === "string" && value.trim().length > 0;

export function isCompleteChatTool(call, input) {
  if (!identified(call?.id)) return false;
  if (call.custom) return !call.function && (call.type == null || call.type === RESPONSES_TOOL.CUSTOM) &&
    identified(call.custom.name) && typeof call.custom.input === "string";
  return (call.type == null || call.type === RESPONSES_TOOL.FUNCTION) && identified(call.function?.name) &&
    (input === undefined ? parseChatToolInput(call.function.arguments) : input) !== null;
}

// Retain each fragment once, shared by finish validation and the final tool
// snapshot. A stream-wide bound also covers many parallel, tiny fragments.
export function createChatToolCollector() {
  let chars = 0;
  let fragments = 0;
  const capture = (tool, parts, value) => {
    if (value == null) return;
    if (typeof value !== "string") { tool.invalid = true; return; }
    chars += value.length;
    if (value) parts.push(value);
  };
  return (tools, call) => {
    const index = call.index ?? 0;
    let tool = tools.get(index);
    if (!tool) {
      tool = { ids: [], names: [], arguments: [] };
      tools.set(index, tool);
    }
    const kind = call.type ?? (call.custom ? RESPONSES_TOOL.CUSTOM : call.function ? RESPONSES_TOOL.FUNCTION : undefined);
    if (kind !== undefined) {
      if ((kind !== RESPONSES_TOOL.FUNCTION && kind !== RESPONSES_TOOL.CUSTOM) || (tool.kind && tool.kind !== kind)) tool.invalid = true;
      else tool.kind = kind;
    }
    const custom = tool.kind === RESPONSES_TOOL.CUSTOM;
    const name = custom ? call.custom?.name : call.function?.name;
    const args = custom ? call.custom?.input : call.function?.arguments;
    if (custom ? call.function : call.custom) tool.invalid = true;
    capture(tool, tool.ids, call.id);
    capture(tool, tool.names, name);
    capture(tool, tool.arguments, args);
    if (custom && typeof args === "string") tool.hasInput = true;
    if (++fragments > SSE_LIMITS.outputItems || chars > SSE_LIMITS.eventChars) throw new RangeError("Upstream tool calls exceed limit");
    tool.snapshot = null;
    return tool;
  };
}

export function chatToolSnapshot(tool) {
  if (tool.snapshot) return tool.snapshot;
  const name = tool.names.join("");
  const args = tool.arguments.join("");
  const type = tool.kind ?? RESPONSES_TOOL.FUNCTION;
  tool.snapshot = { id: tool.ids.join(""), type,
    ...(type === RESPONSES_TOOL.CUSTOM ? { custom: { name, input: tool.hasInput ? args : undefined } }
      : { function: { name, arguments: args } }),
    ...(tool.extraContent ? { extra_content: tool.extraContent } : {}),
  };
  return tool.snapshot;
}
