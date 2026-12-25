import { FORMATS } from "../formats.js";
import { isValidStreamIndex, SSE_LIMITS } from "../../utils/sse.js";
import { collectGeminiGrounding, normalizeGroundingSource } from "./googleGrounding.js";
import { geminiFinishReason } from "./finishReason.js";
import { geminiUsageMetadata, mergeGeminiUsageMetadata } from "./usage.js";

const envelopeFields = ["responseId", "modelVersion", "createTime", "promptFeedback", "modelStatus"];
const wrappedFields = [...envelopeFields, "candidates"];
const candidateFields = ["finishReason", "finishMessage", "groundingMetadata", "citationMetadata", "safetyRatings", "avgLogprobs", "logprobsResult", "urlContextMetadata"];
const partFields = ["thoughtSignature", "thoughtText", "inlineData", "fileData", "functionCall", "functionResponse", "executableCode", "codeExecutionResult"];
const blobFields = ["mimeType", "fileUri", "displayName"];
const callFields = ["thoughtSignature", "partialArgs", "willContinue"];
const feedbackFields = ["blockReason", "blockReasonMessage", "safetyRatings"];
const groundingFields = ["groundingChunks", "groundingSupports", "webSearchQueries", "searchEntryPoint", "retrievalMetadata", "retrievalQueries"];
const supportFields = ["groundingChunkIndices", "confidenceScores"];
const segmentFields = ["partIndex", "startIndex", "endIndex"];
const snake = new Map([...envelopeFields, ...candidateFields, ...partFields, ...blobFields, ...callFields,
  ...feedbackFields, ...groundingFields, ...supportFields, ...segmentFields]
  .map(key => [key, key.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`)]));
const object = value => value && typeof value === "object" && !Array.isArray(value);

// Normalize only the protocol's own fields. In particular, function arguments,
// provider extensions and application data must retain their exact keys.
function fields(value, names) {
  let result = value;
  for (const key of names) {
    const alias = snake.get(key);
    if (value[alias] === undefined && value[key] !== null) continue;
    if (result === value) result = { ...value };
    const selected = value[key] ?? value[alias];
    if (selected == null) delete result[key];
    else result[key] = selected;
    delete result[alias];
  }
  return result;
}

function normalizedList(values, normalize, preserveSlots = false) {
  if (!Array.isArray(values)) return values;
  let result;
  for (let index = 0; index < values.length; index++) {
    const source = values[index];
    const item = object(source) ? normalize(source) : preserveSlots ? {} : null;
    if (!result && (item === null || item !== source)) result = values.slice(0, index);
    if (result && item !== null) result.push(item);
  }
  return result || values;
}

export function googleThoughtSignature(value) {
  const google = value?.extra_content?.google;
  const signature = value?.thoughtSignature || value?.thought_signature || google?.thoughtSignature || google?.thought_signature;
  return typeof signature === "string" && signature ? signature : undefined;
}

function normalizePart(part) {
  let result = fields(part, partFields);
  for (const key of ["inlineData", "fileData"]) {
    if (!object(result[key])) continue;
    const blob = fields(result[key], blobFields);
    if (blob !== result[key]) result = { ...result, [key]: blob };
  }
  const call = object(result.functionCall) && fields(result.functionCall, callFields);
  const signature = googleThoughtSignature(result) || googleThoughtSignature(call);
  if (signature && signature !== result.thoughtSignature) result = { ...result, thoughtSignature: signature };
  if (call) {
    let normalized = call;
    if (call.thoughtSignature !== undefined || call.args === null) {
      normalized = { ...call };
      delete normalized.thoughtSignature;
      if (call.args === null) normalized.args = {};
    }
    if (normalized !== result.functionCall) result = { ...result, functionCall: normalized };
  }
  if (result.thoughtText && !result.text) {
    result = { ...result, text: result.thoughtText, thought: true };
    delete result.thoughtText;
  }
  if (result.text === null) {
    result = { ...result };
    delete result.text;
  }
  // A blank prefill must not hide the first real answer from single-part
  // clients. Never drop a detached signature, a tool, media or a typed block.
  if (result.thought === true && !result.text && Object.keys(result).every(key => key === "thought" || key === "text")) return null;
  return result;
}

function normalizeSupport(value) {
  const support = fields(value, supportFields);
  if (!object(support.segment)) return support;
  const segment = fields(support.segment, segmentFields);
  return segment === support.segment ? support : { ...support, segment };
}

function normalizeCandidate(value) {
  let result = fields(value, candidateFields);
  const reason = geminiFinishReason(value);
  if (reason && reason !== result.finishReason) result = { ...result, finishReason: reason };
  if (value.content === null) {
    result = { ...result };
    delete result.content;
  }
  if (Array.isArray(value.content?.parts)) {
    const parts = normalizedList(value.content.parts, normalizePart);
    if (parts !== value.content.parts) result = { ...result, content: { ...value.content, parts } };
  }
  if (object(result.groundingMetadata)) {
    let metadata = fields(result.groundingMetadata, groundingFields);
    const sources = normalizedList(metadata.groundingChunks, normalizeGroundingSource, true);
    if (sources !== metadata.groundingChunks) metadata = { ...metadata, groundingChunks: sources };
    const supports = normalizedList(metadata.groundingSupports, normalizeSupport);
    if (supports !== metadata.groundingSupports) metadata = { ...metadata, groundingSupports: supports };
    if (metadata !== result.groundingMetadata) result = { ...result, groundingMetadata: metadata };
  }
  return result;
}

// ProtoJSON null means unset. Keep the RPC wrapper and its own metadata, but
// put all generation fields on one response object even for split envelopes.
export function normalizeGeminiFrame(chunk) {
  if (!object(chunk) || Array.isArray(chunk.data) || Array.isArray(chunk.choices)) return chunk;
  const wrapped = object(chunk.response);
  let root = fields(chunk, envelopeFields);
  let response = wrapped ? fields(chunk.response, envelopeFields) : root;
  if (wrapped) {
    for (const key of wrappedFields) {
      if (root[key] === undefined) continue;
      if ((response[key] == null || (key === "candidates" && !Array.isArray(response.candidates))) && root[key] != null) {
        response = { ...response, [key]: root[key] };
      }
      if (root === chunk) root = { ...root };
      delete root[key];
    }
  }
  const candidates = normalizedList(response.candidates, normalizeCandidate);
  if (candidates !== response.candidates) response = { ...response, candidates };
  if (object(response.promptFeedback)) {
    const feedback = fields(response.promptFeedback, feedbackFields);
    if (feedback !== response.promptFeedback) response = { ...response, promptFeedback: feedback };
  }
  const inner = geminiUsageMetadata(response);
  const outer = wrapped && geminiUsageMetadata(root);
  const metadata = mergeGeminiUsageMetadata(outer ? inner : null, outer || inner);
  if (metadata !== (response.usageMetadata ?? null) || response.usageMetadata === null || response.usage_metadata !== undefined ||
      response.cpaUsageMetadata !== undefined || response.cpa_usage_metadata !== undefined) {
    response = { ...response };
    if (metadata) response.usageMetadata = metadata;
    else delete response.usageMetadata;
    delete response.usage_metadata;
    delete response.cpaUsageMetadata;
    delete response.cpa_usage_metadata;
  }
  if (!wrapped) {
    if (response.response !== null) return response;
    const { response: _unset, ...unwrapped } = response;
    return unwrapped;
  }
  if (outer || root.usageMetadata === null || root.usage_metadata === null) {
    if (root === chunk) root = { ...root };
    delete root.usageMetadata;
    delete root.usage_metadata;
    delete root.cpaUsageMetadata;
    delete root.cpa_usage_metadata;
  }
  return response === root.response ? root : { ...root, response };
}

// A candidate can finish before a sibling. Unset metadata shells do not
// create an outstanding answer, but any observed generated part does.
export function observeGeminiFinish(open, candidates) {
  let finished = false;
  if (!Array.isArray(candidates)) return false;
  for (const [position, candidate] of candidates.entries()) {
    const index = candidate.index ?? position;
    if (!isValidStreamIndex(index)) throw new RangeError("Invalid upstream candidate index");
    if (geminiFinishReason(candidate)) {
      open.delete(index);
      finished = true;
    } else if (candidate.content?.parts?.some(part => part.text || part.functionCall || part.inlineData ||
        part.fileData || part.executableCode || part.codeExecutionResult)) open.add(index);
  }
  return finished && !open.size;
}

export function googleResponseEnvelope(chunk, format) {
  if (format === FORMATS.ANTIGRAVITY || format === FORMATS.GEMINI_CLI) {
    return chunk.response ? chunk : { response: chunk };
  }
  return chunk.response || chunk;
}

// Native GenerateContent timestamps are optional. Never convert a synthetic
// Chat timestamp into provider evidence when the source omitted creation time.
export function googleTimestamp(seconds) {
  if (!Number.isSafeInteger(seconds) || seconds < 0) return undefined;
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

export function googleCreationTime(value) {
  const time = typeof value === "string" && value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? Math.floor(time / 1000) : Math.floor(Date.now() / 1000);
}

// Keep native candidates, their opaque fields and their part ordering intact.
// A late usage-only frame can be unwrapped even on an otherwise wrapped RPC.
export function collectGeminiResponse(state, chunk, metadata) {
  const response = chunk.response || chunk;
  const previous = state.nativeResponse?.response || state.nativeResponse;
  const candidates = previous?.candidates || [];
  const native = { ...previous, ...response, candidates };
  if (metadata) native.usageMetadata = metadata;
  for (const [position, incoming] of (response.candidates || []).entries()) {
    const index = incoming.index ?? position;
    const entries = state.nativeGeminiCandidates ??= new Map();
    let entry = entries.get(index);
    if (!entry) {
      entry = { candidate: {} };
      entries.set(index, entry);
      candidates.push(entry.candidate);
    }
    const candidate = entry.candidate;
    const settled = geminiFinishReason(candidate);
    const { content, groundingMetadata, ...fields } = incoming;
    for (const [key, value] of Object.entries(fields)) {
      if (value == null || (settled && key === "finishReason")) continue;
      Object.defineProperty(candidate, key, { value, enumerable: true, configurable: true });
    }
    if (content && !settled) {
      const parts = candidate.content?.parts || [];
      if (Array.isArray(content.parts)) {
        if (parts.length + content.parts.length > SSE_LIMITS.outputItems) throw new RangeError("Upstream Gemini parts exceed limit");
        for (const part of content.parts) parts.push(part);
      }
      candidate.content = { ...candidate.content, ...content, parts };
    }
    if (groundingMetadata) {
      candidate.groundingMetadata = collectGeminiGrounding(entry.grounding ??= {}, groundingMetadata);
    }
  }
  state.nativeResponse = chunk.response || state.nativeResponse?.response
    ? { ...(state.nativeResponse?.response && state.nativeResponse), ...(chunk.response && chunk), response: native }
    : native;
}
