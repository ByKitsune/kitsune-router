/** Kiro native events, or the already validated Chat stream from KiroExecutor. */
import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { ROLE, OPENAI_BLOCK, CLAUDE_STOP } from "../schema/index.js";
import { buildChunk } from "../concerns/chunk.js";
import { fallbackToolCallId } from "../concerns/toolCall.js";
import { toOpenAIFinish } from "../concerns/finishReason.js";
import { captureKiroUsage, createKiroTextFilter, finishKiroUsage } from "../concerns/kiroEvents.js";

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
  if (!data && !(chunk === null && (state.kiroText || state.kiroStopReason))) return null;

  state.responseId ||= `chatcmpl-${Date.now()}`;
  state.created ??= Math.floor(Date.now() / 1000);
  state.chunkIndex ??= 0;
  const meta = { id: state.responseId, created: state.created, model: state.model || FORMATS.KIRO };
  const delta = value => buildChunk(meta, state.chunkIndex++ === 0 ? { role: ROLE.ASSISTANT, ...value } : value);
  const eventType = data?._eventType || data?.event || data?.type || KIRO_EVENTS.find(key => data?.[key] !== undefined);
  const value = data?.[eventType] ?? data;
  const accounting = state.kiroAccounting ??= { totalContentLength: 0 };

  if (eventType === "metricsEvent" || eventType === "usageEvent" || eventType === "meteringEvent" || eventType === "contextUsageEvent") {
    captureKiroUsage(accounting, eventType, value);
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
  if (eventType === "metadataEvent" || eventType === "MetadataEvent") {
    const metadata = value?.metadataEvent ?? value?.metadata ?? value;
    if (metadata?.usage) captureKiroUsage(accounting, "usageEvent", metadata.usage);
    if (metadata?.metrics) captureKiroUsage(accounting, "metricsEvent", metadata.metrics);
    state.kiroStopReason = metadata?.stopReason ?? metadata?.stop_reason ?? state.kiroStopReason;
    return null;
  }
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
      const id = tool?.toolUseId ?? fallbackToolCallId(calls.size);
      const known = calls.get(id);
      if (!known && !tool?.name) continue;
      const name = known?.name ?? state.toolNameMap?.get(tool.name) ?? tool.name;
      const index = known?.index ?? calls.size;
      if (!known) calls.set(id, { index, name });
      const args = typeof tool.input === "string" ? tool.input : tool.input == null ? "" : JSON.stringify(tool.input);
      if (known && !args) continue;
      accounting.totalContentLength += (known ? 0 : name.length) + args.length;
      toolCalls.push({ index, ...(!known ? { id, type: OPENAI_BLOCK.FUNCTION } : {}),
        function: { ...(!known ? { name } : {}), arguments: args } });
    }
    return toolCalls.length ? delta({ tool_calls: toolCalls }) : null;
  }
  if (eventType === "messageStopEvent" || eventType === "done" || chunk === null) {
    const content = state.kiroText?.(null);
    if (content) accounting.totalContentLength += content.length;
    if (chunk === null && !state.kiroStopReason) return content ? delta({ content }) : null;
    state.kiroStopped = true;
    const reason = String(value?.stopReason ?? value?.stop_reason ?? state.kiroStopReason ?? "").toLowerCase();
    const normal = !reason || reason === CLAUDE_STOP.END_TURN || reason === "stop";
    state.finishReason = toOpenAIFinish(normal && state.kiroCalls?.size ? CLAUDE_STOP.TOOL_USE : reason, FORMATS.KIRO);
    const terminal = buildChunk(meta, {}, state.finishReason);
    const usage = finishKiroUsage(accounting) || state.usage;
    if (usage) state.usage = terminal.usage = usage;
    return content ? [delta({ content }), terminal] : terminal;
  }
  return null;
}

register(FORMATS.KIRO, FORMATS.OPENAI, null, kiroToOpenAIResponse);
