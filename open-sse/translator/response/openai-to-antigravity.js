import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { OPENAI_FINISH } from "../schema/index.js";
import { toGeminiUsage } from "../concerns/usage.js";
import { GOOGLE_TOOL_POSITION, googleCandidate, observeGoogleToolSignature, openAIContentToGeminiParts, openAIToolCallToGeminiPart } from "../concerns/googleResponseParts.js";
import { mergeUsageSnapshot } from "../../utils/usageTracking.js";
import { isValidStreamIndex, SSE_LIMITS } from "../../utils/sse.js";
import { googleResponseEnvelope, googleTimestamp } from "../concerns/googleResponse.js";
import { malformedGeminiCall } from "../concerns/googleFunctionCalls.js";
import { chatToolSnapshot, createChatToolCollector } from "../../utils/chatToolCalls.js";

export { openAIContentToGeminiParts, openAIToolCallToGeminiPart };

function collectChoice(state, entry, choice) {
  const delta = choice.delta || {};
  const parts = openAIContentToGeminiParts(delta);
  if (parts.length) {
    if (entry.tail) {
      for (const part of parts) {
        state.googleTailChars = (state.googleTailChars || 0) + (part.thoughtSignature?.length || 0) +
          (part.text?.length || part.inlineData?.data?.length || part.fileData?.fileUri?.length || 0);
        if (state.googleTailChars > SSE_LIMITS.eventChars || entry.tail.length >= SSE_LIMITS.outputItems) {
          throw new RangeError("Upstream Gemini parts exceed limit");
        }
        entry.tail.push(part);
      }
    } else entry.parts = parts;
  }
  if (Array.isArray(delta.tool_calls)) {
    const collect = state.googleCollectTool ??= createChatToolCollector();
    const tools = entry.tools ??= new Map();
    for (const call of delta.tool_calls) {
      const index = call.index ?? 0;
      if (!isValidStreamIndex(index)) throw malformedGeminiCall();
      if (!tools.has(index)) {
        if (entry.tail?.length >= SSE_LIMITS.outputItems) throw malformedGeminiCall();
        (entry.tail ??= []).push(GOOGLE_TOOL_POSITION);
      }
      const tool = collect(tools, call);
      if (tool.invalid) throw malformedGeminiCall();
      state.googleTailChars = (state.googleTailChars || 0) + observeGoogleToolSignature(tool, call);
      if (state.googleTailChars > SSE_LIMITS.eventChars) throw malformedGeminiCall();
    }
  }
  const reason = choice.finish_reason;
  if (reason && (!entry.reason || reason === OPENAI_FINISH.CONTENT_FILTER ||
      (reason === OPENAI_FINISH.LENGTH && entry.reason !== OPENAI_FINISH.CONTENT_FILTER))) {
    if (!entry.reason) state.googlePendingChoices--;
    entry.reason = reason;
  }
}

// A Chat finish is provisional until the usage trailer or stream boundary.
// Keep each choice's calls, text order and terminal independent, and release
// all final candidates together so a slower sibling cannot lose its results.
export function openaiToAntigravityResponse(chunk, state) {
  if (state.geminiTerminalEmitted) return null;
  if (chunk?.id) state.googleResponseId ||= chunk.id;
  if (chunk?.model) state.googleModelVersion ||= chunk.model;
  if (state.targetFormat === FORMATS.OPENAI) state.googleCreateTime ??= googleTimestamp(chunk?.created);
  const report = chunk?.usage || chunk?.x_groq?.usage;
  if (report) state.googleChatUsage = mergeUsageSnapshot(state.googleChatUsage, chunk);
  const choices = state.googleChoices ??= new Map();
  state.googlePendingChoices ??= 0;
  const candidates = [];
  for (const [position, choice] of (chunk?.choices || []).entries()) {
    const index = choice.index ?? position;
    if (!isValidStreamIndex(index)) throw new RangeError("Invalid upstream choice index");
    let entry = choices.get(index);
    if (!entry) {
      entry = {};
      choices.set(index, entry);
      state.googlePendingChoices++;
    }
    collectChoice(state, entry, choice);
    if (entry.parts && state.deferGeminiTools) {
      candidates.push(googleCandidate(index, entry.parts));
      entry.parts = null;
      entry.sent = true;
    }
  }
  const completeUsage = (report?.prompt_tokens ?? report?.input_tokens) != null &&
    (report?.completion_tokens ?? report?.output_tokens) != null;
  const finish = choices.size && !state.googlePendingChoices &&
    (!chunk || (completeUsage && (!state.deferGeminiTools || !chunk.choices?.length)));
  if (finish || !state.deferGeminiTools) {
    for (const [index, entry] of choices) {
      if (!entry.parts && !finish) continue;
      const parts = entry.parts || entry.tail || [];
      if (finish && entry.parts && entry.tail) for (const part of entry.tail) parts.push(part);
      if (!parts.length && !entry.sent) parts.push({ text: "" });
      const tools = finish && entry.tools ? Array.from(entry.tools.values(), chatToolSnapshot) : null;
      candidates.push(googleCandidate(index, parts, finish && entry.reason, tools, state.toolNameMap));
      entry.parts = null;
      entry.sent = true;
    }
  }
  if (!candidates.length) return null;
  if (candidates.length > 1) candidates.sort((a, b) => a.index - b.index);
  if (finish) {
    state.geminiTerminalEmitted = true;
    state.finishReason = choices.get(0)?.reason || choices.values().next().value.reason;
    choices.clear();
  }
  const response = {
    candidates,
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
