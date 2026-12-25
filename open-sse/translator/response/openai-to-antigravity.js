import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { GEMINI_ROLE, OPENAI_FINISH } from "../schema/index.js";
import { toGeminiUsage } from "../concerns/usage.js";
import { fromOpenAIFinish } from "../concerns/finishReason.js";
import { openAIContentToGeminiParts, openAIToolCallToGeminiPart } from "../concerns/googleResponseParts.js";
import { googleResponseEnvelope, googleThoughtSignature, googleTimestamp } from "../concerns/googleResponse.js";
import { malformedGeminiCall } from "../concerns/googleFunctionCalls.js";
import { chatToolSnapshot, createChatToolCollector } from "../../utils/chatToolCalls.js";

export { openAIContentToGeminiParts, openAIToolCallToGeminiPart };

function observeUsage(state, usage) {
  if (!usage) return false;
  const input = usage.prompt_tokens ?? usage.input_tokens;
  const output = usage.completion_tokens ?? usage.output_tokens;
  const complete = input !== undefined && output !== undefined;
  if (complete || !state.googleChatUsage) state.googleChatUsage = usage;
  else {
    state.googleChatUsage = { ...state.googleChatUsage, ...usage };
    if (usage.total_tokens == null && (input !== undefined || output !== undefined)) delete state.googleChatUsage.total_tokens;
  }
  return complete;
}

// Chat sends incremental arguments and sometimes a separate usage trailer.
// Emit each native call exactly once, after an actual choice finish.
export function openaiToAntigravityResponse(chunk, state) {
  if (state.geminiTerminalEmitted) return null;
  const completeUsage = observeUsage(state, chunk?.usage);
  const choice = chunk?.choices?.find(item => (item.index ?? 0) === 0);
  if (chunk && !choice && !state.geminiFinishPending) return null;
  if (chunk?.id) state.googleResponseId ||= chunk.id;
  if (chunk?.model) state.googleModelVersion ||= chunk.model;
  if (state.targetFormat === FORMATS.OPENAI) state.googleCreateTime ??= googleTimestamp(chunk?.created);
  const delta = choice?.delta || {};
  const parts = openAIContentToGeminiParts(delta);
  if (Array.isArray(delta.tool_calls)) {
    const collect = state.googleCollectTool ??= createChatToolCollector();
    const tools = state.googleChatTools ??= new Map();
    for (const call of delta.tool_calls) {
      const tool = collect(tools, call);
      if (tool.invalid) throw malformedGeminiCall();
      const signature = googleThoughtSignature(call);
      if (signature) {
        if (tool.signature && tool.signature !== signature) throw malformedGeminiCall();
        tool.signature = signature;
      }
    }
  }
  const reason = choice?.finish_reason;
  if (reason && (!state.geminiFinishPending || reason === OPENAI_FINISH.LENGTH || reason === OPENAI_FINISH.CONTENT_FILTER)) {
    state.geminiFinishPending = reason;
  }
  // Chat can report an early finish on a partial call, then supply the last
  // arguments before its usage trailer or sentinel. The stream owner already
  // waits for that boundary; keep the same tool identity until it arrives.
  const waitForTools = state.deferGeminiTools && choice && state.googleChatTools?.size;
  const finish = state.geminiFinishPending && (!chunk || (completeUsage && !waitForTools)) ? state.geminiFinishPending : null;
  if (!parts.length && !finish) return null;
  if (finish) {
    for (const tool of state.googleChatTools?.values() || []) {
      const call = chatToolSnapshot(tool);
      if (tool.signature) call.thoughtSignature = tool.signature;
      parts.push(openAIToolCallToGeminiPart(call, state.toolNameMap));
    }
    state.googleChatTools = null;
    state.geminiTerminalEmitted = true;
    state.finishReason = finish;
    if (!parts.length) parts.push({ text: "" });
  }
  const candidate = { content: { role: GEMINI_ROLE.MODEL, parts } };
  if (finish) candidate.finishReason = fromOpenAIFinish(finish, FORMATS.GEMINI);
  const response = {
    candidates: [candidate],
    modelVersion: state.responseModel || state.googleModelVersion || state.model || "",
    responseId: state.googleResponseId ||= `resp_${crypto.randomUUID()}`,
    ...(state.googleCreateTime ? { createTime: state.googleCreateTime } : {}),
  };
  if (finish && state.googleChatUsage) response.usageMetadata = toGeminiUsage(state.googleChatUsage);
  return googleResponseEnvelope(response, state.sourceFormat);
}

register(FORMATS.OPENAI, FORMATS.ANTIGRAVITY, null, openaiToAntigravityResponse);
register(FORMATS.OPENAI, FORMATS.GEMINI, null, openaiToAntigravityResponse);
register(FORMATS.OPENAI, FORMATS.GEMINI_CLI, null, openaiToAntigravityResponse);
register(FORMATS.OPENAI, FORMATS.VERTEX, null, openaiToAntigravityResponse);
