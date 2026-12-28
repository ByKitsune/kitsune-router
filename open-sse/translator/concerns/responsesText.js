import { OPENAI_BLOCK, RESPONSES_ITEM } from "../schema/index.js";
import { SSE_LIMITS } from "../../utils/sse.js";

// Chat gateways can return refusal parts alongside text rather than in the
// scalar refusal field. Never coerce unrecognized/opaque parts into prose.
export function chatTextFields(message) {
  if (!Array.isArray(message.content)) return message;
  const text = [];
  const refusals = [];
  for (const part of message.content) {
    if (typeof part === "string") text.push(part);
    else if (part?.type === RESPONSES_ITEM.REFUSAL) {
      const value = part.refusal ?? part.text;
      if (typeof value === "string") refusals.push(value);
    } else if ((part?.type === OPENAI_BLOCK.TEXT || part?.type === RESPONSES_ITEM.OUTPUT_TEXT) && typeof part.text === "string") {
      text.push(part.text);
    }
  }
  return { content: text.join(""), refusal: message.refusal || refusals.join("") };
}

// Compatible Chat streams can split either delimiter at any token boundary.
// Carry at most one possible delimiter, never the hidden text itself. Only
// exact tags change channels; a literal "<thinking_mode>" remains text.
export function splitChatThinking(state, text, final, append) {
  if (state.thinkingTail) {
    text = state.thinkingTail + text;
    state.thinkingTail = "";
  }
  let start = 0;
  let end = text.length;
  let close = state.thinkingClose;
  for (let i = text.indexOf("<"); i >= 0; i = text.indexOf("<", i + 1)) {
    const tag = close || (text.startsWith("<thinking>", i) ? "<thinking>" : "<think>");
    if (!text.startsWith(tag, i)) {
      if (!final && end - i < "</thinking>".length) {
        const tail = text.slice(i);
        if (close ? close.startsWith(tail) : "<think>".startsWith(tail) || "<thinking>".startsWith(tail)) {
          state.thinkingTail = tail;
          end = i;
          break;
        }
      }
      continue;
    }
    if (start < i) append(text.slice(start, i), Boolean(close), start);
    start = i + tag.length;
    close = close ? null : tag === "<think>" ? "</think>" : "</thinking>";
  }
  if (start < end) append(text.slice(start, end), Boolean(close), start);
  state.thinkingClose = final ? null : close;
}

// Text and reasoning have independent item spaces. A compatible upstream can
// announce an item with both keys, then omit one or both on later deltas.
export function responsesItemParts(lane, value, action) {
  const byId = lane.byId ??= new Map();
  const byIndex = lane.byIndex ??= new Map();
  const unindexed = lane.unindexed ??= new Set();
  const open = lane.open ??= new Set();
  const id = value.item?.id ?? value.item_id;
  const index = value.output_index;
  let item;
  if (id == null && index == null) {
    if (open.size === 1 && action !== "start") item = open.values().next().value;
    else if (open.size > 1) return lane.unattributed ??= new Map();
  }
  if (id != null) {
    item = byId.get(id);
    if (!item && index == null && open.size === 1 && action !== "start") {
      const only = open.values().next().value;
      if (only.id == null) item = only;
    }
  }
  if (!item && index != null) {
    const indexed = byIndex.get(index);
    // A compacted terminal array can reuse a sparse index from another item.
    if (indexed && (id == null || indexed.id == null || indexed.id === id)) item = indexed;
    if (!item && action !== "start" && unindexed.size === 1) {
      const only = unindexed.values().next().value;
      if (id == null || only.id == null) item = only;
    }
  }
  // An unkeyed prefix does not implicitly own output index zero. Its first
  // keyed snapshot can instead belong to a later slot after a reasoning item.
  if (!item && open.size === 1 && action !== "start") {
    const only = open.values().next().value;
    if (only.index == null && only.id == null) item = only;
  }
  if (!item) {
    if ((lane.count ?? 0) >= SSE_LIMITS.outputItems) throw new RangeError("Upstream Responses output exceeds limit");
    lane.count = (lane.count ?? 0) + 1;
    item = { parts: new Map() };
  }
  if (id != null && item.id == null) {
    item.id = id;
    byId.set(id, item);
    if (item.index == null && index == null) unindexed.add(item);
  }
  if (index != null && item.index == null) {
    item.index = index;
    byIndex.set(index, item);
    unindexed.delete(item);
  }
  if (action === "done") {
    open.delete(item);
    if (item.index == null) unindexed.add(item);
  } else open.add(item);
  return item.parts;
}

// A part opener can be the only frame carrying its index. Keep separate
// fallback lanes for text, refusal, summary and raw reasoning. Never guess an
// owner while several parts are open.
export function captureResponsePart(parts, lane, index, text, snapshot, action, separator) {
  const openKey = `open:${lane}`;
  let open = parts.get(openKey);
  if (action === "start") {
    if (!open) parts.set(openKey, open = new Set());
    index ??= parts.get(`next:${lane}`) ?? 0;
    if (index >= SSE_LIMITS.outputItems) throw new RangeError("Upstream Responses parts exceed limit");
    parts.set(`next:${lane}`, index + 1);
    open.add(index);
  }
  if (index == null && open?.size) index = open.size === 1 ? open.values().next().value : "unattributed";
  const announced = separator && open?.has(index ?? 0);
  if (action === "done") open?.delete(index ?? 0);
  if (typeof text !== "string" || !text) return "";
  const key = `${lane}:${index ?? 0}`;
  const length = parts.get(key) || 0;
  if (snapshot && text.length <= length) return "";
  parts.set(key, snapshot ? text.length : length + text.length);
  // Separators belong to the projected display, not the native offsets used
  // to subtract already delivered text from a later snapshot.
  if (separator && !length) {
    if (announced && parts.has(`seen:${lane}`)) return separator + text;
    parts.set(`seen:${lane}`, true);
  }
  return snapshot ? text.slice(length) : text;
}

// Done frames repeat full text; only their unseen suffix belongs on a delta wire.
// Keep ownership per item and part, not by text value (equal text can be distinct).
export function captureResponsesText(chunk, state) {
  const data = chunk?.data || chunk;
  const type = data?.type || chunk?.event;
  const output = [];
  const partsFor = (value, action) => responsesItemParts(state.responsesText ??= {}, value, action);
  const capture = (parts, kind, index, text, snapshot, action) => {
    const suffix = captureResponsePart(parts, kind, index, text, snapshot, action);
    if (suffix) output.push({ type: kind, text: suffix });
  };
  const capturePart = (parts, part, index, action) => {
    if (part?.type === RESPONSES_ITEM.OUTPUT_TEXT) capture(parts, part.type, index, part.text, true, action);
    else if (part?.type === RESPONSES_ITEM.REFUSAL) capture(parts, part.type, index, part.refusal, true, action);
  };
  const captureItem = (value, action = "done") => {
    const { item } = value;
    if (item?.type !== RESPONSES_ITEM.MESSAGE) return;
    const parts = partsFor(value, action);
    for (const [index, part] of (Array.isArray(item.content) ? item.content : []).entries()) capturePart(parts, part, index);
  };
  if (type === "response.output_item.added") {
    captureItem(data, "start");
  } else if (type === "response.content_part.added" &&
      (data.part?.type === RESPONSES_ITEM.OUTPUT_TEXT || data.part?.type === RESPONSES_ITEM.REFUSAL)) {
    capturePart(partsFor(data), data.part, data.content_index, "start");
  } else if (type === "response.output_text.delta" || type === "response.refusal.delta") {
    const parts = partsFor(data);
    capture(parts, type === "response.refusal.delta" ? RESPONSES_ITEM.REFUSAL : RESPONSES_ITEM.OUTPUT_TEXT, data.content_index, data.delta, false);
  } else if (type === "response.output_text.done" || type === "response.refusal.done") {
    const refusal = type === "response.refusal.done";
    capture(partsFor(data), refusal ? RESPONSES_ITEM.REFUSAL : RESPONSES_ITEM.OUTPUT_TEXT, data.content_index, refusal ? data.refusal : data.text, true);
  } else if (type === "response.content_part.done" &&
      (data.part?.type === RESPONSES_ITEM.OUTPUT_TEXT || data.part?.type === RESPONSES_ITEM.REFUSAL)) {
    capturePart(partsFor(data), data.part, data.content_index, "done");
  } else if (type === "response.output_item.done") {
    captureItem(data);
  } else if (["response.completed", "response.done", "response.incomplete"].includes(type)) {
    for (const [index, item] of (Array.isArray(data.response?.output) ? data.response.output : []).entries()) captureItem({ item, output_index: index });
  }
  return output;
}
