import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { ROLE, OPENAI_BLOCK, OPENAI_FINISH, DEFAULT_IMAGE_MIME } from "../schema/index.js";
import { buildChunk } from "../concerns/chunk.js";
import { geminiUsageMetadata, preserveMeasuredWrappedGeminiUsage, toOpenAIUsage } from "../concerns/usage.js";
import { reasoningDelta } from "../concerns/reasoning.js";
import { encodeDataUri } from "../concerns/image.js";
import { geminiFinishReason, toOpenAIFinish } from "../concerns/finishReason.js";
import { claimGeminiToolCallId, geminiFunctionCall, reserveGeminiToolCallIds } from "../concerns/geminiToolIds.js";

// Build chunk meta for current gemini state
function chunkMeta(state) {
  return { id: `chatcmpl-${state.messageId}`, created: Math.floor(Date.now() / 1000), model: state.model };
}

// Build a tool_call chunk from a gemini functionCall part (shared by sig/non-sig branches)
function emitFunctionCall(functionCall, state, reservedIds, thoughtSignature) {
  const rawName = functionCall.name;
  // Restore original tool name from mapping (AG cloaking)
  const fcName = state.toolNameMap?.get(rawName) || rawName;
  const fcArgs = functionCall.args || {};
  const toolCallIndex = state.functionIndex++;
  const toolCall = {
    id: claimGeminiToolCallId(fcName, toolCallIndex, thoughtSignature, functionCall.id, state.geminiUsedToolCallIds ??= new Set(), reservedIds),
    index: toolCallIndex,
    type: OPENAI_BLOCK.FUNCTION,
    function: { name: fcName, arguments: JSON.stringify(fcArgs) },
  };
  // Keep Gemini bookkeeping separate from the shared translator state.toolCalls map.
  // The downstream OpenAI→Claude translator uses state.toolCalls for Claude block
  // metadata; pre-populating it here makes Anthropic tool deltas lose index.
  state.geminiToolCallCount = (state.geminiToolCallCount || 0) + 1;
  return buildChunk(chunkMeta(state), { tool_calls: [toolCall] }, null);
}

// Convert Gemini response chunk to OpenAI format
export function geminiToOpenAIResponse(chunk, state) {
  if (!chunk) return null;
  
  // Handle Antigravity wrapper
  const response = chunk.response || chunk;
  if (!response) return null;
  const usageMeta = geminiUsageMetadata(response) || geminiUsageMetadata(chunk);
  const reportedUsage = toOpenAIUsage(usageMeta, "gemini");
  const geminiUsage = chunk.response ? preserveMeasuredWrappedGeminiUsage(state.usage, reportedUsage) : reportedUsage;
  if (geminiUsage) state.usage = geminiUsage;
  const candidate = response.candidates?.[0];
  if (!candidate) {
    if (state.collectNativeResponse) {
      const previous = state.nativeResponse?.response || state.nativeResponse || {};
      const native = { ...previous, ...response };
      state.nativeResponse = chunk.response ? { ...state.nativeResponse, ...chunk, response: native } : native;
    }
    if (!geminiUsage) return null;
    const trailer = buildChunk(chunkMeta(state), {}, null);
    trailer.choices = [];
    trailer.usage = geminiUsage;
    return trailer;
  }

  const results = [];
  const content = candidate.content;
  if (state.collectNativeResponse) {
    const previous = state.nativeResponse?.response || state.nativeResponse || {};
    const previousCandidate = previous.candidates?.[0] || {};
    const parts = state.nativeGeminiParts ??= [];
    if (Array.isArray(content?.parts)) {
      for (const part of content.parts) parts.push(part);
    }
    const native = {
      ...previous, ...response,
      candidates: [{ ...previousCandidate, ...candidate, content: { ...previousCandidate.content, ...content, parts } }],
    };
    state.nativeResponse = chunk.response ? { ...state.nativeResponse, ...chunk, response: native } : native;
  }

  // Initialize state
  if (!state.messageId) {
    state.messageId = response.responseId || response.response_id || `msg_${Date.now()}`;
    state.model = response.modelVersion || response.model_version || "gemini";
    state.functionIndex = 0;
    state.geminiToolCallCount = 0;
    results.push(buildChunk(chunkMeta(state), { role: ROLE.ASSISTANT }, null));
  }

  // Process parts
  if (Array.isArray(content?.parts)) {
    const reservedIds = reserveGeminiToolCallIds(content.parts);
    for (const part of content.parts) {
      const hasThoughtSig = part.thoughtSignature || part.thought_signature;
      const isThought = part.thought === true;
      const inlineData = part.inlineData || part.inline_data;
      if (inlineData?.data) {
        const mimeType = inlineData.mimeType || inlineData.mime_type || DEFAULT_IMAGE_MIME;
        if (!mimeType.toLowerCase().startsWith("image/")) {
          const error = new Error("Unsupported non-image Gemini output on a Chat protocol route");
          error.code = "unsupported_response_media";
          throw error;
        }
        const image = { type: OPENAI_BLOCK.IMAGE_URL, index: state.geminiImageIndex ?? 0,
          image_url: { url: encodeDataUri(mimeType, inlineData.data) },
          ...(hasThoughtSig ? { extra_content: { google: { thought_signature: hasThoughtSig } } } : {}) };
        state.geminiImageIndex = image.index + 1;
        results.push(buildChunk(chunkMeta(state), { images: [image] }, null));
        continue;
      }
      
      // Text content. Gemini marks model-internal thinking with `thought: true`.
      // Some responses include a thoughtSignature, but Google AI Studio/Gemini API
      // can also stream thought parts without a signature; those must not be
      // surfaced as normal assistant content in OpenAI-compatible clients.
      if (part.text !== undefined && part.text !== "") {
        results.push(buildChunk(
          chunkMeta(state),
          isThought ? reasoningDelta(part.text) : { content: part.text },
          null
        ));
      }

      // Function call
      const functionCall = geminiFunctionCall(part);
      if (functionCall) {
        results.push(emitFunctionCall(functionCall, state, reservedIds, hasThoughtSig));
      }

    }
  }

  // Finish reason - include usage in final chunk
  const upstreamFinish = geminiFinishReason(candidate);
  if (upstreamFinish) {
    let finishReason = toOpenAIFinish(upstreamFinish, "gemini");
    if (finishReason === OPENAI_FINISH.STOP && state.geminiToolCallCount > 0) {
      finishReason = OPENAI_FINISH.TOOL_CALLS;
    }
    
    const finalChunk = buildChunk(chunkMeta(state), {}, finishReason);
    
    // Include usage in final chunk for downstream translators. When the
    // terminal chunk itself omits usageMetadata (early usage already
    // captured into state.usage), attach the cached snapshot instead of
    // letting downstream emit a zero-usage terminal
    // (router-for-me/CLIProxyAPI#9094).
    const finalUsage = geminiUsage || state.usage;
    if (finalUsage) {
      finalChunk.usage = finalUsage;
    }
    
    results.push(finalChunk);
    state.finishReason = finishReason;
  }

  return results.length > 0 ? results : null;
}

// Register
register(FORMATS.GEMINI, FORMATS.OPENAI, null, geminiToOpenAIResponse);
register(FORMATS.GEMINI_CLI, FORMATS.OPENAI, null, geminiToOpenAIResponse);
register(FORMATS.ANTIGRAVITY, FORMATS.OPENAI, null, geminiToOpenAIResponse);
register(FORMATS.VERTEX, FORMATS.OPENAI, null, geminiToOpenAIResponse);

