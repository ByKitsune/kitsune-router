import { SSE_LIMITS } from "../../utils/sse.js";

function append(items, item) {
  if (items.length >= SSE_LIMITS.outputItems) throw new RangeError("Upstream grounding metadata exceeds limit");
  items.push(item);
}

function appendSupport(supports, support, slots) {
  const indices = support?.groundingChunkIndices;
  if (!Array.isArray(indices)) return;
  const mapped = [];
  const scores = Array.isArray(support.confidenceScores) ? [] : null;
  for (const [position, index] of indices.entries()) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= slots.length) continue;
    append(mapped, slots[index]);
    if (scores) scores.push(support.confidenceScores[position]);
  }
  if (mapped.length) append(supports, { ...support, groundingChunkIndices: mapped, ...(scores ? { confidenceScores: scores } : {}) });
}

// Grounding can arrive before/after text and in separate source/support frames.
// A later empty shell must not erase the citations or change their source indices.
export function collectGeminiGrounding(state, metadata) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return state.metadata;
  const result = state.metadata ??= {};
  if (Array.isArray(metadata.groundingChunks) && metadata.groundingChunks.length) {
    const chunks = result.groundingChunks ??= [];
    const known = state.sources ??= new Map();
    // A support-only frame still addresses the original provider slots,
    // not the compacted URL table (duplicates need not be adjacent).
    const slots = state.sourceSlots = [];
    for (const chunk of metadata.groundingChunks) {
      const url = chunk?.web?.uri;
      let index = known.get(url);
      if (index === undefined || chunks[index].web.title !== chunk.web.title) {
        index = chunks.length;
        append(chunks, chunk);
        if (typeof url === "string" && url) known.set(url, index);
      }
      append(slots, index);
    }
    if (state.pendingSupports) {
      const supports = result.groundingSupports = [];
      for (const support of state.pendingSupports) appendSupport(supports, support, slots);
      state.pendingSupports = null;
    }
  }
  if (Array.isArray(metadata.groundingSupports)) {
    const supports = result.groundingSupports ??= [];
    for (const support of metadata.groundingSupports) {
      if (state.sourceSlots) appendSupport(supports, support, state.sourceSlots);
      else append(state.pendingSupports ??= supports, support);
    }
  }
  for (const [key, value] of Object.entries(metadata)) {
    if (value == null || key === "groundingChunks" || key === "groundingSupports") continue;
    if ((key === "webSearchQueries" || key === "retrievalQueries") && Array.isArray(value)) {
      const queries = result[key] ??= [];
      const seen = state[key] ??= new Set();
      for (const query of value) {
        if (seen.has(query)) continue;
        seen.add(query);
        append(queries, query);
      }
    } else Object.defineProperty(result, key, { value, enumerable: true, configurable: true });
  }
  return result;
}

function citationSource(url, title) {
  if (typeof url !== "string" || !/^https?:\/\/[^/]/i.test(url) || /[\s\\\p{Cc}]/u.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return null;
    return { url, title: typeof title === "string" && title ? title : parsed.hostname };
  } catch { return null; }
}

// Preserve source slots when a malformed web location is withheld: dropping
// the array entry would silently reassign every subsequent citation.
export function normalizeGroundingSource(source) {
  if (source.web == null || citationSource(source.web.uri, source.web.title)) return source;
  const { web: _unsafe, ...rest } = source;
  return rest;
}

// Gemini Segment offsets count UTF-8 bytes. Chat and Responses index into
// the delivered text, never into the concatenation of thoughts and answers.
export function geminiAnnotations(metadata, textParts) {
  if (!Array.isArray(metadata?.groundingChunks) || !metadata.groundingChunks.length ||
      !Array.isArray(metadata.groundingSupports) || !textParts?.length) return [];
  const offsets = [];
  let bytes = 0;
  for (const text of textParts) {
    offsets.push(bytes);
    bytes += Buffer.byteLength(text);
  }
  const segments = [];
  const positions = new Map();
  for (const support of metadata.groundingSupports) {
    const segment = support?.segment;
    if (!segment || !Array.isArray(support.groundingChunkIndices)) continue;
    const { partIndex, startIndex = 0, endIndex } = segment;
    if (partIndex != null && (!Number.isSafeInteger(partIndex) || partIndex < 0 || partIndex >= offsets.length)) continue;
    const base = partIndex == null ? 0 : offsets[partIndex];
    if ((segment.text != null && typeof segment.text !== "string") ||
        !Number.isSafeInteger(startIndex) || !Number.isSafeInteger(endIndex) || startIndex < 0 || startIndex >= endIndex ||
        base + endIndex > (partIndex == null ? bytes : offsets[partIndex + 1] ?? bytes)) continue;
    positions.set(base + startIndex, null);
    positions.set(base + endIndex, null);
    append(segments, { start: base + startIndex, end: base + endIndex, support });
  }
  if (!segments.length) return [];
  const text = textParts.join("");
  let byte = 0, character = 0;
  for (const point of text) {
    if (positions.has(byte)) positions.set(byte, character);
    byte += Buffer.byteLength(point);
    character += point.length;
  }
  positions.set(byte, character);
  const annotations = [];
  const seen = new Set();
  const sources = new Map();
  for (const { start, end, support } of segments) {
    const from = positions.get(start), to = positions.get(end);
    if (from == null || to == null || (typeof support.segment.text === "string" && support.segment.text !== text.slice(from, to))) continue;
    for (const index of support.groundingChunkIndices) {
      if (!Number.isSafeInteger(index) || index < 0 || index >= metadata.groundingChunks.length) continue;
      const key = `${from}:${to}:${index}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!sources.has(index)) {
        const web = metadata.groundingChunks[index]?.web;
        sources.set(index, citationSource(web?.uri, web?.title));
      }
      const source = sources.get(index);
      if (source) append(annotations, { type: "url_citation", url_citation: { ...source, start_index: from, end_index: to } });
    }
  }
  return annotations;
}

export function responsesAnnotations(annotations, start, length) {
  const result = [];
  if (!Array.isArray(annotations)) return result;
  for (const annotation of annotations) {
    const source = annotation?.url_citation;
    if (annotation?.type !== "url_citation" || !Number.isSafeInteger(source?.start_index) || !Number.isSafeInteger(source.end_index) ||
        source.start_index < start || source.end_index <= source.start_index || source.end_index > start + length) continue;
    const safe = citationSource(source.url, source.title);
    if (safe) append(result, { type: "url_citation", ...safe, start_index: source.start_index - start, end_index: source.end_index - start });
  }
  return result;
}
