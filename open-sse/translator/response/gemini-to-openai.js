import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { ROLE, OPENAI_BLOCK, OPENAI_FINISH } from "../schema/index.js";
import { buildChunk } from "../concerns/chunk.js";
import { mergeGeminiUsageMetadata, toOpenAIUsage } from "../concerns/usage.js";
import { reasoningDelta } from "../concerns/reasoning.js";
import { normalizeMediaPart } from "../concerns/multimodal.js";
import { geminiFinishReason, geminiGenerationFailure, toOpenAIFinish } from "../concerns/finishReason.js";
import { extractResponseError, responseErrorToClient } from "../concerns/responseError.js";
import { claimGeminiToolCallId, geminiFunctionCall, reserveGeminiToolCallIds } from "../concerns/geminiToolIds.js";
import { collectGeminiResponse, googleCreationTime, googleResponseEnvelope, normalizeGeminiFrame, observeGeminiFinish } from "../concerns/googleResponse.js";
import { collectGeminiGrounding, geminiAnnotations } from "../concerns/googleGrounding.js";
import { assembleGeminiCalls } from "../concerns/googleFunctionCalls.js";
import { SSE_LIMITS } from "../../utils/sse.js";

function functionCallDelta(call, part, state, choice, reservedIds, stream, fragment) {
  if (stream?.index != null) return { tool_calls: [{ index: stream.index, function: { arguments: fragment } }] };
  const name = state.toolNameMap?.get(call.name) || call.name;
  const index = choice.toolCount++;
  if (index >= SSE_LIMITS.outputItems) throw new RangeError("Upstream Gemini calls exceed limit");
  if (stream) stream.index = index;
  const id = claimGeminiToolCallId(name, index, part.thoughtSignature, call.id, choice.ids ??= new Set(), reservedIds);
  return { tool_calls: [{ id, index, type: OPENAI_BLOCK.FUNCTION,
    function: { name, arguments: fragment ?? JSON.stringify(call.args ?? {}) } }] };
}

// Native Google formats can exchange generation frames without a lossy Chat
// pivot. Preserve the provider's original parts, candidate fields and IDs.
function googleToGoogle(chunk, state) {
  if (!chunk) return null;
  const response = chunk.response || chunk;
  const metadata = mergeGeminiUsageMetadata(state.geminiUsageMetadata, response.usageMetadata);
  state.geminiUsageMetadata = metadata;
  if (metadata && metadata !== response.usageMetadata && (response.usageMetadata || response.candidates?.some(geminiFinishReason))) {
    const result = { ...response, usageMetadata: metadata };
    chunk = chunk.response ? { ...chunk, response: result } : result;
  }
  return googleResponseEnvelope(chunk, state.sourceFormat);
}

function translateGoogle(chunk, state) {
  if (!chunk) return null;
  let response = chunk.response || chunk;
  if (response.usageMetadata) {
    state.geminiUsageMetadata = mergeGeminiUsageMetadata(state.geminiUsageMetadata, response.usageMetadata);
    // The second translator can overwrite state.usage with a Messages shape.
    // Retain the Google snapshot independently across this request's frames.
    state.geminiUsage = toOpenAIUsage(state.geminiUsageMetadata, "gemini");
    if (state.geminiUsage) state.usage = state.geminiUsage;
  }
  state.geminiId ||= response.responseId;
  state.geminiModel ||= response.modelVersion;
  state.geminiTime ||= response.createTime;
  const results = [];
  const candidates = response.candidates || [];
  if (state.googleStreamPending === undefined) observeGeminiFinish(state.geminiOpenCandidates ??= new Set(), candidates);
  const pending = state.googleStreamPending ?? Boolean(state.geminiOpenCandidates?.size);
  const client = state.clientFormat || state.sourceFormat;
  const single = client === FORMATS.CLAUDE || client === FORMATS.OPENAI_RESPONSES;
  let nativeCandidates, terminal;
  for (const [position, incoming] of candidates.entries()) {
    const index = incoming.index ?? position;
    // Messages and Responses carry one answer. Never splice in a sibling's
    // text, reasoning, tool arguments or finish reason.
    if (single && index !== 0) continue;
    const choices = state.geminiChoices ??= new Map();
    let choice = choices.get(index);
    if (!choice) {
      choice = { toolCount: 0, imageCount: 0, deferWholeCalls: Boolean(state.sourceFormat) };
      choices.set(index, choice);
    }
    if (choice.finished) continue;
    const finish = geminiFinishReason(incoming);
    const parts = incoming.content?.parts;
    const citations = !state.collectNativeResponse && client !== FORMATS.CLAUDE;
    if (citations && incoming.groundingMetadata) collectGeminiGrounding(choice.grounding ??= {}, incoming.groundingMetadata);
    if (!finish && !parts?.length) continue;
    const meta = state.geminiMeta ??= {
      id: `chatcmpl-${state.geminiId || crypto.randomUUID()}`,
      created: googleCreationTime(state.geminiTime), model: state.geminiModel || state.model || FORMATS.GEMINI,
    };
    const emit = (delta, reason = null) => {
      const result = buildChunk(meta, delta, reason);
      result.choices[0].index = index;
      results.push(result);
      return result;
    };
    const start = results.length;
    let reservedIds;
    let closesText = false;
    const emitPart = (part, stream, fragment) => {
      const call = geminiFunctionCall(part);
      if (stream?.index == null) {
        const text = typeof part.text === "string" ? part.text : "";
        if (citations) {
          const visible = choice.visible ??= [];
          if (visible.length >= SSE_LIMITS.outputItems) throw new RangeError("Upstream Gemini parts exceed limit");
          visible.push(part.thought === true ? "" : text);
          if (text && part.thought !== true) choice.hasOpenText = true;
          if ((part.thought && text || call) && choice.hasOpenText) {
            closesText = true;
            choice.hasOpenText = false;
          }
        }
        if (text) emit(part.thought === true ? reasoningDelta(text) : { content: text });
        if (part.inlineData?.data) {
          const image = normalizeMediaPart(part);
          if (!image?.image_url) throw Object.assign(new Error("Unsupported Gemini response media"), { code: "unsupported_response_media" });
          image.index = choice.imageCount++;
          if (part.thoughtSignature) image.extra_content = { google: { thought_signature: part.thoughtSignature } };
          emit({ images: [image] });
        }
      }
      if (call) emit(functionCallDelta(call, part, state, choice, reservedIds, stream, fragment));
    };
    if (state.collectNativeResponse || state.clientFormat) {
      const candidate = assembleGeminiCalls(incoming, choice);
      if (state.collectNativeResponse) {
        if (candidate !== incoming) {
          nativeCandidates ??= candidates.slice();
          nativeCandidates[position] = candidate;
        }
      } else {
        const complete = candidate.content?.parts;
        reservedIds = reserveGeminiToolCallIds(complete);
        for (const part of complete || []) emitPart(part);
      }
    } else {
      reservedIds = reserveGeminiToolCallIds(parts);
      assembleGeminiCalls(incoming, choice, emitPart);
    }
    if (finish || (closesText && state.sourceFormat === FORMATS.OPENAI_RESPONSES)) {
      const annotations = geminiAnnotations(choice.grounding?.metadata, choice.visible);
      if (annotations.length) {
        // Responses closes the previous message on a reasoning/tool opener.
        // Send any already-backed citations before that irrevocable boundary.
        if (state.sourceFormat === FORMATS.OPENAI_RESPONSES && results[start]) results[start].choices[0].delta.annotations = annotations;
        else emit({ annotations });
      }
    }
    if (finish) {
      let reason = toOpenAIFinish(finish, FORMATS.GEMINI);
      if (reason === OPENAI_FINISH.STOP && choice.toolCount) reason = OPENAI_FINISH.TOOL_CALLS;
      terminal = emit({}, reason);
      if (single && pending) state.geminiPendingTerminal = results.pop();
      choice.finished = true;
      choice.visible = null;
      choice.grounding = null;
    }
    if (!choice.started && results.length > start && !state.collectNativeResponse) {
      const role = buildChunk(meta, { role: ROLE.ASSISTANT });
      role.choices[0].index = index;
      results.splice(start, 0, role);
      choice.started = true;
    }
  }
  if (state.collectNativeResponse) {
    if (nativeCandidates) {
      response = { ...response, candidates: nativeCandidates };
      chunk = chunk.response ? { ...chunk, response } : response;
    }
    collectGeminiResponse(state, chunk, state.geminiUsageMetadata);
  }
  if (!pending && state.geminiPendingTerminal) {
    terminal = state.geminiPendingTerminal;
    state.geminiPendingTerminal = null;
    results.push(terminal);
  }
  if (terminal && !pending) {
    state.finishReason = terminal.choices[0].finish_reason;
    if (state.geminiUsage) terminal.usage = state.geminiUsage;
  }
  // Early usage is accounting evidence, not a generated choice or a trailer.
  if (!results.length && response.usageMetadata && state.finishReason && state.geminiUsage) {
    const trailer = buildChunk(state.geminiMeta, {});
    trailer.choices = [];
    trailer.usage = state.geminiUsage;
    return trailer;
  }
  return results.length ? results : null;
}

// Zed dispatches provider events directly rather than through the registry.
export function geminiToOpenAIResponse(chunk, state) {
  if (!chunk || state.responseErrorSent) return null;
  const frame = normalizeGeminiFrame(chunk);
  const failure = extractResponseError(frame, state.provider) || geminiGenerationFailure(frame, state.provider);
  if (failure) {
    state.responseErrorSent = true;
    return responseErrorToClient(FORMATS.OPENAI, failure, state);
  }
  return translateGoogle(frame, state);
}

const googleFormats = [FORMATS.GEMINI, FORMATS.GEMINI_CLI, FORMATS.ANTIGRAVITY, FORMATS.VERTEX];
for (const from of googleFormats) {
  register(from, FORMATS.OPENAI, null, translateGoogle);
  for (const to of googleFormats) if (from !== to) register(from, to, null, googleToGoogle);
}
