/** Kiro native events, or the already validated Chat stream from KiroExecutor. */
import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { ROLE, OPENAI_BLOCK, OPENAI_FINISH, CLAUDE_STOP } from "../schema/index.js";
import { KIRO_REPAIR_BUFFER_MAX_BYTES } from "../../config/kiroConstants.js";
import { buildChunk } from "../concerns/chunk.js";
import {
  appendKiroToolInput, captureKiroUsage, createKiroTextFilter, finishKiroToolInput, finishKiroUsage,
} from "../concerns/kiroEvents.js";

const KIRO_EVENTS = [
  "assistantResponseEvent", "codeEvent", "reasoningContentEvent", "toolUseEvent",
  "usageEvent", "metricsEvent", "meteringEvent", "contextUsageEvent", "messageStopEvent", "metadataEvent", "MetadataEvent",
];

function parseEvent(chunk) {
  if (typeof chunk !== "string") return chunk;
  let eventType;
  const lines = [];
  for (const line of chunk.split("\n")) {
    if (line.startsWith("event:")) eventType = line.slice(6).trim();
    else if (line.startsWith(":event-type:")) eventType = line.slice(12).trim();
    else if (line.startsWith("data:")) lines.push(line.slice(5).trimStart());
    else if (line.trim() && !line.startsWith(":")) lines.push(line);
  }
  if (!lines.length) return null;
  const text = lines.join("\n");
  let data;
  try { data = JSON.parse(text); } catch { return null; }
  return eventType ? { _eventType: eventType, [eventType]: data?.[eventType] ?? data } : data;
}

export function kiroToOpenAIResponse(chunk, state) {
  const data = parseEvent(chunk);
  if (data?.object === "chat.completion.chunk" && data.choices) {
    const finish = data.choices[0]?.finish_reason;
    if (finish) state.finishReason = finish;
    if (data.usage) state.usage = data.usage;
    return data;
  }
  if (!data && !(chunk === null && (state.kiroText || state.kiroStopReason || state.kiroCalls?.size))) return null;

  state.responseId ||= `chatcmpl-${Date.now()}`;
  state.created ??= Math.floor(Date.now() / 1000);
  state.chunkIndex ??= 0;
  const meta = { id: state.responseId, created: state.created, model: state.model || FORMATS.KIRO };
  const delta = value => buildChunk(meta, state.chunkIndex++ === 0 ? { role: ROLE.ASSISTANT, ...value } : value);
  const eventType = data?._eventType || data?.event || data?.type || KIRO_EVENTS.find(key => data?.[key] !== undefined);
  const value = data?.[eventType] ?? data;
  const accounting = state.kiroAccounting ??= { totalContentLength: 0 };

  const fail = (code, message) => {
    state.kiroStopped = true;
    state.kiroCalls?.clear();
    const usage = finishKiroUsage(accounting);
    return { error: { type: "upstream_error", code, message }, ...(usage && { usage }) };
  };
  const metadataEvent = eventType === "metadataEvent" || eventType === "MetadataEvent";
  if (metadataEvent || eventType === "metricsEvent" || eventType === "usageEvent" || eventType === "meteringEvent" || eventType === "contextUsageEvent") {
    captureKiroUsage(accounting, eventType, value);
    if (metadataEvent && !state.kiroStopped) {
      const metadata = value?.metadataEvent ?? value?.metadata ?? value;
      state.kiroStopReason = metadata?.stopReason ?? metadata?.stop_reason ?? state.kiroStopReason;
    }
    if (state.kiroStopped) {
      const usage = finishKiroUsage(accounting);
      if (usage) {
        state.usage = usage;
        return { ...meta, object: "chat.completion.chunk", choices: [], usage };
      }
    }
    return null;
  }
  if (state.kiroStopped) return null;
  if (eventType === "assistantResponseEvent" || eventType === "codeEvent") {
    if (typeof value?.content !== "string") return null;
    state.kiroText ??= createKiroTextFilter();
    const content = state.kiroText(value.content);
    accounting.totalContentLength += content.length;
    return content ? delta({ content }) : null;
  }
  if (eventType === "reasoningContentEvent") {
    const text = typeof value === "string" ? value : value?.text ?? value?.content;
    if (typeof text !== "string" || !text) return null;
    accounting.totalContentLength += text.length;
    return delta({ reasoning_content: text });
  }
  if (eventType === "toolUseEvent") {
    const calls = state.kiroCalls ??= new Map();
    const toolCalls = [];
    for (const tool of Array.isArray(value) ? value : [value]) {
      const id = tool?.toolUseId;
      let known = calls.get(id);
      const name = tool?.name ?? known?.name;
      if (typeof id !== "string" || !id.trim() || typeof name !== "string" || !name.trim() || (known && name !== known.name)) {
        return fail("invalid_kiro_tool_call", "Kiro returned an invalid tool identity");
      }
      if (!known) {
        known = { index: calls.size, name };
        calls.set(id, known);
        state.kiroToolBytes = (state.kiroToolBytes || 0) + Buffer.byteLength(id) + Buffer.byteLength(name) + 32;
        toolCalls.push({ index: known.index, id, type: OPENAI_BLOCK.FUNCTION,
          function: { name: state.toolNameMap?.get(name) ?? name, arguments: "" } });
      }
      try {
        state.kiroToolBytes += appendKiroToolInput(known, tool.input);
      } catch {
        return fail("invalid_kiro_tool_call", "Kiro returned an invalid tool input");
      }
      if (state.kiroToolBytes > KIRO_REPAIR_BUFFER_MAX_BYTES / 2) {
        return fail("kiro_integrity_buffer_exceeded", "Kiro buffered tool input exceeded the integrity memory bound");
      }
    }
    return toolCalls.length ? delta({ tool_calls: toolCalls }) : null;
  }
  if (eventType === "messageStopEvent" || eventType === "done" || chunk === null) {
    if (eventType === "messageStopEvent") captureKiroUsage(accounting, eventType, value);
    const content = state.kiroText?.(null);
    if (content) accounting.totalContentLength += content.length;
    if (chunk === null && !state.kiroStopReason && !state.kiroCalls?.size) return content ? delta({ content }) : null;
    state.kiroStopped = true;
    const reason = String(value?.stopReason ?? value?.stop_reason ?? state.kiroStopReason ?? "").toLowerCase();
    const length = [CLAUDE_STOP.MAX_TOKENS, CLAUDE_STOP.CONTEXT_LIMIT, OPENAI_FINISH.LENGTH].includes(reason);
    const toolStop = reason === CLAUDE_STOP.TOOL_USE || reason === OPENAI_FINISH.TOOL_CALLS;
    if (!length && !toolStop && reason && ![CLAUDE_STOP.END_TURN, CLAUDE_STOP.STOP_SEQUENCE, OPENAI_FINISH.STOP].includes(reason)) {
      return fail("kiro_terminal_incomplete", "Kiro ended without a successful stop");
    }
    if (toolStop && !state.kiroCalls?.size) return fail("invalid_kiro_tool_call", "Kiro returned no complete tool call");
    const chunks = [];
    if (!length && state.kiroCalls?.size) {
      const calls = [];
      try {
        for (const tool of state.kiroCalls.values()) {
          const args = finishKiroToolInput(tool);
          accounting.totalContentLength += tool.name.length + args.length;
          calls.push({ index: tool.index, function: { arguments: args } });
        }
      } catch {
        return fail("invalid_kiro_tool_call", "Kiro returned an incomplete or conflicting tool input");
      }
      chunks.push(delta({ tool_calls: calls }));
    }
    state.finishReason = length ? OPENAI_FINISH.LENGTH : state.kiroCalls?.size ? OPENAI_FINISH.TOOL_CALLS : OPENAI_FINISH.STOP;
    state.kiroCalls?.clear();
    if (content) chunks.push(delta({ content }));
    const terminal = buildChunk(meta, {}, state.finishReason);
    const usage = finishKiroUsage(accounting) || state.usage;
    if (usage) state.usage = terminal.usage = usage;
    return chunks.length ? [...chunks, terminal] : terminal;
  }
  return null;
}

register(FORMATS.KIRO, FORMATS.OPENAI, null, kiroToOpenAIResponse);
